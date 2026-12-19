package com.knikt.apltv;

import java.io.IOException;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.function.LongSupplier;

/** One provider/account in this process. No disk writes and no lock held across HTTP. */
final class ProviderTraffic {
    static final int BATCH = 45;
    private static final int BACKGROUND_PER_MINUTE = 72;
    static final class Blocked extends IOException {
        final long until;
        Blocked(String reason, long until) { super(reason); this.until = until; }
    }
    static final class Partial extends IOException {
        final Set<String> hits;
        Partial(Set<String> hits, IOException cause) {
            super("Incomplete availability check", cause);
            this.hits = hits;
        }
    }
    interface Check { Set<String> fetch(List<String> hashes) throws IOException; }
    interface Read { String fetch() throws IOException; }
    private static final class Answer {
        final boolean hit;
        final long until;
        Answer(boolean hit, long now) {
            this.hit = hit;
            this.until = now + (hit ? 180000L : 30000L);
        }
    }

    private final String provider;
    private final LongSupplier clock;
    private final ArrayDeque<Long> starts = new ArrayDeque<>();
    private final Map<String,Answer> answers = new LinkedHashMap<String,Answer>(256,0.75f,true) {
        @Override protected boolean removeEldestEntry(Map.Entry<String,Answer> e) { return size() > 4096; }
    };
    private final Map<String,CompletableFuture<Set<String>>> checking = new LinkedHashMap<>();
    private CompletableFuture<String> reading;
    private long libraryUntil;
    private String library;
    private long hold;
    private String reason;
    private int requests, savedHashes, joined, skipped, limited, libraryHits;

    ProviderTraffic(String name, LongSupplier clock) { this.provider = name; this.clock = clock; }

    synchronized long retryAt(boolean background) {
        long now = clock.getAsLong();
        while (!starts.isEmpty() && starts.peekFirst() <= now - 60000L) starts.removeFirst();
        long budget = background && starts.size() >= BACKGROUND_PER_MINUTE ? starts.peekFirst() + 60000L : 0;
        return Math.max(hold > now ? hold : 0, budget);
    }

    private synchronized void allow(boolean background) throws Blocked {
        long until = retryAt(background);
        if (until > 0) {
            skipped++;
            throw new Blocked(hold > clock.getAsLong() ? reason : provider + " background checks paused", until);
        }
        if (background) starts.addLast(clock.getAsLong());
    }
    synchronized void start() throws Blocked { allow(false); requests++; }

    synchronized void response(int code, String after, boolean denied) throws Blocked {
        if (code != 401 && code != 429 && code != 503 && !denied) return;
        long now = clock.getAsLong(), until = 0;
        String delay = after == null ? "" : after.trim();
        try {
            until = delay.matches("[0-9]+") ? Math.addExact(now, Math.multiplyExact(1000L, Long.parseLong(delay)))
                    : ZonedDateTime.parse(delay, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toEpochMilli();
        } catch (RuntimeException ignored) {}
        if (until <= now) until = now + 60000L;
        if (until >= hold) {
            hold = until;
            reason = denied ? "TorBox API access denied by plan" : provider + " API cooling down";
        }
        limited++;
        throw new Blocked(reason, hold);
    }

    private static <T> T await(CompletableFuture<T> f) throws IOException {
        try { return f.get(); }
        catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new IOException("Interrupted", e); }
        catch (ExecutionException e) {
            if (e.getCause() instanceof IOException) throw (IOException)e.getCause();
            throw new IOException("Provider request failed", e.getCause());
        }
    }

    // The list is used to reuse an existing download. Never reuse per-item polling responses.
    String library(Read read) throws IOException {
        CompletableFuture<String> f;
        boolean owner;
        synchronized (this) {
            if (library != null && clock.getAsLong() < libraryUntil) { libraryHits++; return library; }
            owner = reading == null;
            if (owner) reading = new CompletableFuture<>(); else joined++;
            f = reading;
        }
        if (!owner) return await(f);
        try {
            String value = read.fetch();
            synchronized (this) {
                if (reading == f && value != null && value.length() <= 524288) {
                    library = value;
                    libraryUntil = clock.getAsLong() + 5000L;
                }
            }
            f.complete(value);
            return value;
        } catch (IOException | RuntimeException e) {
            f.completeExceptionally(e);
            throw e;
        } finally {
            synchronized (this) { if (reading == f) reading = null; }
        }
    }

    synchronized void invalidateLibrary() { library = null; reading = null; }

    // Reuse cache answers across titles, Home and Versions. Foreground checks ignore old misses.
    Set<String> cached(List<String> unique, boolean background, Check check) throws IOException {
        Set<String> out = new HashSet<>();
        try {
            collect(unique, background, check, out);
        } catch (IOException e) {
            if (!out.isEmpty()) throw new Partial(out, e);
            throw e;
        }
        return out;
    }

    private void collect(List<String> unique, boolean background, Check check, Set<String> out) throws IOException {
        Map<CompletableFuture<Set<String>>, List<String>> waiting = new LinkedHashMap<>();
        int i = 0;
        while (i < unique.size()) {
            List<String> batch = new ArrayList<>();
            CompletableFuture<Set<String>> mine = new CompletableFuture<>();
            synchronized (this) {
                long now = clock.getAsLong();
                while (i < unique.size() && batch.size() < BATCH) {
                    String h = unique.get(i++);
                    Answer a = answers.get(h);
                    if (a != null && a.until > now && (a.hit || background)) {
                        savedHashes++;
                        if (a.hit) out.add(h);
                    } else if (checking.containsKey(h)) {
                        joined++;
                        waiting.computeIfAbsent(checking.get(h), f -> new ArrayList<>()).add(h);
                    } else batch.add(h);
                }
                if (batch.isEmpty()) continue;
                allow(background);
                for (String h : batch) checking.put(h, mine);
            }
            try {
                Set<String> hits = check.fetch(batch);
                synchronized (this) {
                    long now = clock.getAsLong();
                    for (String h : batch) {
                        answers.put(h, new Answer(hits.contains(h), now));
                        if (hits.contains(h)) out.add(h);
                    }
                }
                mine.complete(hits);
            } catch (IOException | RuntimeException e) {
                mine.completeExceptionally(e);
                throw e;
            } finally {
                synchronized (this) { for (String h : batch) checking.remove(h); }
            }
        }
        for (Map.Entry<CompletableFuture<Set<String>>,List<String>> entry : waiting.entrySet()) {
            Set<String> hits = await(entry.getKey());
            for (String h : entry.getValue()) if (hits.contains(h)) out.add(h);
        }
    }

    synchronized String stats() {
        return provider + " attempts=" + requests + " reusedHashes=" + savedHashes + " shared=" + joined
                + " libraryHits=" + libraryHits + " limited=" + limited + " skipped=" + skipped
                + " holdMs=" + Math.max(0,hold-clock.getAsLong());
    }
}
