package com.knikt.apltv;

import java.io.IOException;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;

/** Offline tests using synthetic time and no provider credentials. */
public final class ProviderTrafficChecks {
    private static long now = 1_700_000_000_000L;
    private static ProviderTraffic fresh() { return new ProviderTraffic("TorBox", () -> now); }
    private static void check(boolean yes) { if (!yes) throw new AssertionError(); }
    private static void held(ProviderTraffic t, int code, String after, long delay) throws Exception {
        try { t.response(code, after, code == 403); throw new AssertionError(); }
        catch (ProviderTraffic.Blocked e) { check(e.until == now + delay); }
        try { t.start(); throw new AssertionError(); }
        catch (ProviderTraffic.Blocked e) { check(e.until == now + delay); }
        now += delay;
        t.start();
    }
    public static void main(String[] args) throws Exception {
        ProviderTraffic t = fresh();
        AtomicInteger calls = new AtomicInteger();
        List<String> both = List.of("a","b");
        ProviderTraffic.Check net = batch -> {
            calls.incrementAndGet();
            return batch.contains("a") ? Set.of("a") : Set.of();
        };
        for (int i = 0; i < 100; i++) check(t.cached(both, true, net).equals(Set.of("a")));
        check(calls.get() == 1);
        check(t.cached(both, false, batch -> {
            check(batch.equals(List.of("b"))); return net.fetch(batch);
        }).equals(Set.of("a")));
        check(calls.get() == 2);
        now += 30000;
        t.cached(both, true, net);
        check(calls.get() == 3);
        now += 180000;
        t.cached(both, false, net);
        check(calls.get() == 4);
        fresh().cached(both, true, net);
        check(calls.get() == 5);
        try { t.cached(List.of("failed"), true, xs -> { throw new IOException(); }); throw new AssertionError(); }
        catch (IOException expected) {}
        check(t.cached(List.of("failed"), true, HashSet::new).contains("failed"));
        List<String> large = new ArrayList<>();
        for (int i=0; i<90; i++) large.add("hash" + i);
        try {
            t.cached(large, false, xs -> {
                check(xs.size() == 45);
                if (xs.contains("hash45")) throw new IOException();
                return new HashSet<>(xs);
            });
            throw new AssertionError();
        } catch (ProviderTraffic.Partial e) { check(e.hits.size() == 45); }
        check(t.cached(large, false, xs -> {
            check(xs.size() == 45 && xs.contains("hash45")); return new HashSet<>(xs);
        }).size() == 90);
        CountDownLatch ready = new CountDownLatch(1), release = new CountDownLatch(1);
        ExecutorService worker = Executors.newSingleThreadExecutor();
        ProviderTraffic shared = fresh();
        try {
            Future<Set<String>> first = worker.submit(() -> shared.cached(both, true, xs -> {
                ready.countDown();
                try { check(release.await(5, TimeUnit.SECONDS)); }
                catch (InterruptedException e) { throw new IOException(e); }
                return new HashSet<>(xs);
            }));
            check(ready.await(5, TimeUnit.SECONDS));
            Set<String> next = shared.cached(List.of("b","c"), false, xs -> {
                check(xs.equals(List.of("c")));
                release.countDown();
                return new HashSet<>(xs);
            });
            check(next.equals(Set.of("b","c")) && first.get().equals(Set.of("a","b")));
        } finally { release.countDown(); worker.shutdownNow(); }
        ProviderTraffic capped = fresh();
        for (int i=0;i<72;i++) capped.cached(List.of("id"+i), true, HashSet::new);
        check(capped.retryAt(true) == now + 60000 && capped.retryAt(false) == 0);
        try { capped.cached(List.of("next"), true, HashSet::new); throw new AssertionError(); }
        catch (ProviderTraffic.Blocked e) { check(e.until == now + 60000); }
        check(capped.cached(List.of("next"), false, HashSet::new).contains("next"));
        now += 60000;
        check(capped.retryAt(true) == 0);
        held(capped,429,"91",91000);
        String date = java.time.format.DateTimeFormatter.RFC_1123_DATE_TIME.format(
            java.time.Instant.ofEpochMilli(now+120000).atZone(java.time.ZoneOffset.UTC));
        held(capped,503,date,120000);
        held(capped,403,null,60000);
        held(capped,401,"invalid",60000);
        check(t.library(() -> "one").equals("one"));
        check(t.library(() -> "two").equals("one"));
        now += 5000;
        check(t.library(() -> "two").equals("two"));
        t.invalidateLibrary();
        try { t.library(() -> { throw new IOException(); }); throw new AssertionError(); }
        catch (IOException expected) {}
        check(t.library(() -> "three").equals("three"));
        System.out.println("Provider checks passed. 100 repeated background lookups used 1 batch. Overlap, expiry, partial failure, holds, isolation and library invalidation passed.");
    }
}
