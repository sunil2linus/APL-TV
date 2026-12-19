package com.knikt.apltv;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.UnsupportedEncodingException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletionService;
import java.util.concurrent.ExecutorCompletionService;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Future;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.Semaphore;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.GZIPInputStream;

/**
 * Parallel public torrent scraper emitting Stremio-compatible stream JSON for Real-Debrid and TorBox.
 */
final class Scraper {
    private static final int THREAD_COUNT = 8;
    private static final Semaphore SCRAPE_GATE = new Semaphore(4);
    private static final ExecutorService SCRAPE_POOL = createScrapePool();

    private static ExecutorService createScrapePool() {
        ThreadPoolExecutor exec = new ThreadPoolExecutor(
                THREAD_COUNT,
                THREAD_COUNT * 2,
                30L,
                TimeUnit.SECONDS,
                new LinkedBlockingQueue<Runnable>(32),
                new ThreadFactory() {
                    private int n = 1;
                    @Override
                    public Thread newThread(Runnable r) {
                        Thread t = new Thread(r, "aura-scraper-" + (n++));
                        t.setDaemon(true);
                        return t;
                    }
                },
                new ThreadPoolExecutor.CallerRunsPolicy()
        );
        exec.allowCoreThreadTimeOut(true);
        return exec;
    }
    private static final int CONNECT_TIMEOUT_MS = 2000;
    private static final int READ_TIMEOUT_MS = 2500;
    private static final long DEADLINE_MS = 2600L;
    private static final long FAST_EXIT_MIN_MS = 600L;
    private static final long CACHE_TTL_MS = 10L * 60L * 1000L;
    private static final long EMPTY_CACHE_TTL_MS = 2L * 60L * 1000L;
    private static final int CACHE_MAX = 64;
    private static volatile long credentialGeneration;
    static synchronized void credentialsChanged() {
        credentialGeneration++;
        SCRAPE_CACHE.clear();
    }
    private static final Map<String, CacheEntry> SCRAPE_CACHE = Collections.synchronizedMap(
            new LinkedHashMap<String, CacheEntry>(32, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, CacheEntry> eldest) {
                    return size() > CACHE_MAX;
                }
            });

    private static final class CacheEntry {
        final ScrapeResult result;
        final long at;
        final long ttl;
        CacheEntry(ScrapeResult result, long at, long ttl) { this.result = result; this.at = at; this.ttl = ttl; }
    }

    static final class ScrapeResult {
        final JSONArray streams;
        final boolean incomplete;
        final long retryAt;
        final String holdHost;

        ScrapeResult(JSONArray streams, boolean incomplete, long retryAt, String holdHost) {
            this.streams = streams;
            this.incomplete = incomplete;
            this.retryAt = retryAt;
            this.holdHost = holdHost == null ? "" : holdHost;
        }

        String statusJson() {
            return "{\"streams\":" + streams + ",\"incomplete\":" + incomplete + ",\"retryAt\":" + retryAt
                    + ",\"holdHost\":" + JSONObject.quote(holdHost) + "}";
        }
    }

    // Multiple provider workers contribute to one scrape result.
    private static final class ScrapeProgress {
        private boolean incomplete;
        private boolean hostErr;    // one scraper host failed (HTTP error, timeout, no network): not a cooldown
        private boolean hard;       // the scrape itself failed (TorBox cache check, gate, crash): never a clean miss
        private int succeeded;
        private long retryAt;
        private String holdHost = "";

        synchronized void ok() {
            succeeded++;
        }

        synchronized void fail(long until) {
            fail(until, "");
        }

        synchronized void fail(long until, String host) {
            incomplete = true;
            if (until <= 0) hostErr = true;
            if (until > 0 && (retryAt == 0 || until < retryAt)) {
                retryAt = until;
                if (host != null && !host.isEmpty()) holdHost = host;
            }
        }

        synchronized void hardFail() {
            incomplete = true;
            hard = true;
        }

        synchronized ScrapeResult result(JSONArray streams) {
            // One scraper host that is down or rate-limited (apibay 429) does not turn every miss into "did not answer"
            // when another host answered cleanly. A failed TorBox cache check still does: its "no" is not a real miss.
            boolean effIncomplete = hard || (incomplete && succeeded == 0);
            // The hold time is passed on (JS slows every native scrape until then) only when cooldowns alone stopped
            // this scrape; a network error (Android blocking a backgrounded app) or a TorBox failure is retried by JS.
            boolean onlyHolds = effIncomplete && !hard && !hostErr && retryAt > 0;
            return new ScrapeResult(streams, effIncomplete, onlyHolds ? retryAt : 0, onlyHolds ? holdHost : "");
        }
    }
    // Hits a background "does it play?" check asks TorBox about at a time (it only needs one).
    private static final int MAX_HITS = 15;
    // Play / Versions keep a few streams per size tier (remux ~60 GB+, ~40, ~20, ~10, ~5, smaller), so the player's
    // step-down on buffering (js/osd.js offerStepDown) always has a smaller copy to go to. Was the top 15 overall, which
    // were mostly 4K remuxes of the same size. TIER_CHECK candidates per tier go to the TorBox cache check,
    // TIER_KEEP per tier are listed (Real-Debrid, with no cache check: TIER_KEEP_RD).
    private static final long GB = 1024L * 1024L * 1024L;
    private static final long[] TIER_MIN = {60L * GB, 30L * GB, 15L * GB, 7L * GB, 3L * GB, 0L};
    private static final int TIER_CHECK = 15;
    private static final int TIER_KEEP = 5;
    private static final int TIER_KEEP_RD = 3;
    private static final int MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
    private static final long MIN_MOVIE_BYTES = 50L * 1024L * 1024L;
    private static final String ZERO_HASH = "0000000000000000000000000000000000000000";
    private static final String UA =
            "Mozilla/5.0 (Linux; Android 13; AuraTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

    private static final Pattern IMDB_PATTERN = Pattern.compile("^tt\\d+$");
    private static final Pattern HEX40_PATTERN = Pattern.compile("^[0-9a-f]{40}$");
    private static final Pattern RES_2160 = Pattern.compile("(?i)(?<![A-Za-z0-9])(?:2160p|4k|uhd)(?![A-Za-z0-9])");
    private static final Pattern RES_1080 = Pattern.compile("(?i)(?<![A-Za-z0-9])1080p(?![A-Za-z0-9])");
    private static final Pattern RES_720 = Pattern.compile("(?i)(?<![A-Za-z0-9])720p(?![A-Za-z0-9])");
    // Same camera / screener / betting-ad copies as stremio.js isCam (CAM), for the background early return.
    private static final Pattern CAM_PATTERN = Pattern.compile(
            "(?i)(?:^|[^a-z])((?:hd|hq|new|clean|pro)?[-_.]?cam(?:[-_.]?(?:rip|hd|v\\d))?|(?:hd|hq)?[-_.]?(?:ts|tc)(?:[-_.]?rip)?|hdts\\w*|hdtc\\w*|hqts\\w*|hqtc\\w*|telesync|tele(?:sync|cine|scr(?:een)?)|pre[-_.]?(?:dvd|hd)(?:rip)?|pdvd|hq[-_.]?(?:hdrip|dvdscr|s[-_.]?print|print|line)|s[-_.]?print|hall[-_.]?print|theat(?:er|re)[-_. ]?print|(?:dvd|hd|web|bd)?scr(?:eener)?|workprint|1x[-_.]?bet|melbet|linebet|mic[-_.]?dub(?:bed)?)(?:$|[^a-z])");
    private static final Pattern TS_EXT_PATTERN = Pattern.compile("(?i)\\.(m2)?ts(?=\\s|$)");
    private static final Pattern SE_PATTERN = Pattern.compile(
            "(?i)(?<![A-Za-z0-9])(?:S(\\d{1,2})E(\\d{1,3})(?:-?E(\\d{1,3}))?|(\\d{1,2})x(\\d{1,3}))(?![A-Za-z0-9])");
    private static final Pattern SEASON_ONLY_PATTERN = Pattern.compile(
            "(?i)(?<![A-Za-z0-9])(?:S(\\d{1,2})(?!E?\\d)|Season[ ._-]*(\\d{1,2}))(?![A-Za-z0-9])");

    private Scraper() {}

    private static final class Hit {
        final String hash;
        final String title;
        final long sizeBytes;
        final int seeders;
        final String source;

        Hit(String hash, String title, long sizeBytes, int seeders, String source) {
            this.hash = hash;
            this.title = title;
            this.sizeBytes = sizeBytes;
            this.seeders = seeders;
            this.source = source;
        }
    }

    private static final String HOLD_PREFS = "aura_scraper_holds";
    private static volatile Context appCtx = null;
    private static boolean holdsLoaded = false;
    private static final Map<String, Long> HOST_HOLDS = new java.util.HashMap<>();

    private static String hostOf(String urlStr) {
        try {
            String h = new URL(urlStr).getHost();
            return h == null ? "" : h.toLowerCase(Locale.US);
        } catch (Throwable ignored) {
            return "";
        }
    }

    private static void ensureHoldsLoaded() {
        if (holdsLoaded || appCtx == null) return;
        holdsLoaded = true;
        try {
            android.content.SharedPreferences sp = appCtx.getSharedPreferences(HOLD_PREFS, Context.MODE_PRIVATE);
            long now = System.currentTimeMillis();
            for (Map.Entry<String, ?> e : sp.getAll().entrySet()) {
                if (e.getValue() instanceof Long) {
                    long until = (Long) e.getValue();
                    if (until > now) HOST_HOLDS.put(e.getKey(), until);
                }
            }
        } catch (Throwable ignored) {}
    }

    private static long hostHeldUntil(String urlStr) {
        String h = hostOf(urlStr);
        if (h.isEmpty()) return 0;
        synchronized (HOST_HOLDS) {
            ensureHoldsLoaded();
            Long until = HOST_HOLDS.get(h);
            if (until == null) return 0;
            if (until <= System.currentTimeMillis()) {
                HOST_HOLDS.remove(h);
                return 0;
            }
            return until;
        }
    }

    private static final Map<String, Integer> HOST_FAIL_CYCLES = new java.util.HashMap<>();

    private static void noteHostOk(String urlStr) {
        String h = hostOf(urlStr);
        if (h.isEmpty()) return;
        synchronized (HOST_HOLDS) {
            HOST_FAIL_CYCLES.remove(h);
        }
    }

    private static long noteHostCooldown(String urlStr, int code, String retryAfter) {
        String h = hostOf(urlStr);
        if (h.isEmpty()) return 0;
        long now = System.currentTimeMillis();
        long until = 0L;
        if (retryAfter != null) {
            String ra = retryAfter.trim();
            if (!ra.isEmpty()) {
                if (ra.matches("^\\d+$")) {
                    try { until = now + Long.parseLong(ra) * 1000L; } catch (NumberFormatException ignored) {}
                } else {
                    try {
                        java.text.SimpleDateFormat fmt = new java.text.SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss zzz", Locale.US);
                        java.util.Date d = fmt.parse(ra);
                        if (d != null) until = d.getTime();
                    } catch (Throwable ignored) {}
                }
            }
        }
        int cyc;
        synchronized (HOST_HOLDS) {
            Integer prevC = HOST_FAIL_CYCLES.get(h);
            cyc = (prevC == null ? 0 : prevC) + 1;
            HOST_FAIL_CYCLES.put(h, cyc);
        }
        long backoffMs = cyc <= 1 ? 180000L : cyc == 2 ? 900000L : 3600000L;
        long minMs = (until > now) ? 30000L : (code == 503 ? 60000L : backoffMs);
        long target = (until > now) ? Math.max(until, now + minMs) : (now + minMs);
        synchronized (HOST_HOLDS) {
            ensureHoldsLoaded();
            Long prev = HOST_HOLDS.get(h);
            if (prev != null && prev > target) target = prev;
            HOST_HOLDS.put(h, target);
            if (appCtx != null) {
                try {
                    appCtx.getSharedPreferences(HOLD_PREFS, Context.MODE_PRIVATE).edit().putLong(h, target).apply();
                } catch (Throwable ignored) {}
            }
        }
        return target;
    }

    static ScrapeResult scrape(Context ctx, String type, String imdb, String title, int year, int season, int episode) {
        return scrape(ctx, type, imdb, title, year, season, episode, false);
    }

    /**
     * background = true: the Home "does it play?" check (stremio.js checkHas). As each scraper finishes, its qualifying hits
     * (no camera copy; 1080p+ for a movie, 720p+ for a series) are checked (TorBox /checkcached; any such hit with
     * Real-Debrid), and the first confirmed one returns at once, cancelling the slower scrapers. That early result is never
     * kept in SCRAPE_CACHE, so Play / Versions (background = false) still waits for every scraper.
     */
    static ScrapeResult scrape(Context ctx, String type, String imdb, String title, int year, int season, int episode, boolean background) {
        ScrapeProgress progress = new ScrapeProgress();
        try {
            if (ctx != null && appCtx == null) {
                appCtx = ctx.getApplicationContext() != null ? ctx.getApplicationContext() : ctx;
            }
            if (ctx == null || !Debrid.scrapersEnabled(ctx) || !Debrid.hasAny(ctx)) {
                return progress.result(new JSONArray());
            }

            final String cleanImdb = imdb == null ? "" : imdb.trim();
            final String cleanTitle = title == null ? "" : title.trim().replaceAll("\\s+", " ");
            final boolean isSeries = "series".equalsIgnoreCase(type)
                    || "tv".equalsIgnoreCase(type)
                    || (season > 0 && episode > 0);
            final boolean validImdb = IMDB_PATTERN.matcher(cleanImdb).matches();

            final String cacheKey = credentialGeneration + "|" + (isSeries ? "s|" : "m|") + cleanImdb + "|" + cleanTitle.toLowerCase(Locale.US)
                    + "|" + year + "|" + season + "|" + episode + "|" + (Debrid.hasTb(ctx) ? "1" : "0") + (Debrid.hasRd(ctx) ? "1" : "0");
            CacheEntry cached = SCRAPE_CACHE.get(cacheKey);
            if (cached != null && (System.currentTimeMillis() - cached.at) < cached.ttl) {
                return cached.result;
            }

            // Don't contact any indexes for a TorBox-only background job that cannot be verified.
            if (background && !Debrid.hasRd(ctx)) {
                long retry = Debrid.tbRetryAt(ctx, true);
                if (retry > 0) return new ScrapeResult(new JSONArray(), true, retry, "api.torbox.app");
            }
            final String primaryQuery;
            final String seasonPackQuery;
            if (isSeries) {
                if (cleanTitle.isEmpty()) {
                    primaryQuery = "";
                    seasonPackQuery = "";
                } else if (season > 0 && episode > 0) {
                    primaryQuery = cleanTitle + " S" + pad2(season) + "E" + pad2(episode);
                    seasonPackQuery = cleanTitle + " S" + pad2(season);
                } else if (season > 0) {
                    primaryQuery = cleanTitle + " S" + pad2(season);
                    seasonPackQuery = "";
                } else {
                    primaryQuery = cleanTitle;
                    seasonPackQuery = "";
                }
            } else {
                if (cleanTitle.isEmpty()) {
                    primaryQuery = "";
                } else {
                    primaryQuery = cleanTitle + (year > 0 ? " " + year : "");
                }
                seasonPackQuery = "";
            }

            final long deadlineAt = System.currentTimeMillis() + DEADLINE_MS;
            List<Callable<List<Hit>>> tasks = new ArrayList<>();

            // Public Zilean (ElfHosted 404 retired) and yts.mx (NXDOMAIN) were removed so dead endpoints
            // never poison every miss into incomplete/did-not-answer retries. TPB (apibay.org) rate-limits
            // background volume within seconds (429 -> 1h lockout), so it runs for Play / Versions only.
            if (!primaryQuery.isEmpty()) {
                tasks.add(() -> scrapeKnaben(primaryQuery, seasonPackQuery, cleanTitle, year, isSeries, season, episode, deadlineAt, progress));
                if (!background) {
                    tasks.add(() -> scrapeTpb(primaryQuery, seasonPackQuery, cleanTitle, year, isSeries, season, episode, deadlineAt, progress));
                }
            }
            if (isSeries && validImdb) {
                tasks.add(() -> scrapeEztv(cleanImdb, season, episode, progress));
            }
            // Torrentio-style indexes (IMDb-mapped torrent databases, asked without any debrid key: the key never leaves
            // this device; Debrid.java checks the cache and resolves). One task per index, all merged and deduped by hash
            // below, like AIOStreams does across addons.
            if (validImdb && (!isSeries || (season > 0 && episode > 0))) {
                for (final String[] idx : indexes(ctx)) {
                    // "bg":false indexes (TorrentsDB rate-limits hard) are asked only for Play / Versions
                    if (background && "0".equals(idx[2])) continue;
                    tasks.add(() -> scrapeIndex(idx[0], idx[1], cleanImdb, isSeries, season, episode, progress));
                }
            }

            if (tasks.isEmpty()) {
                return progress.result(new JSONArray());
            }

            Map<String, Hit> deduped = new LinkedHashMap<>();
            final boolean hasTb = Debrid.hasTb(ctx);
            final boolean hasRd = Debrid.hasRd(ctx);
            final Set<String> tbChecked = new HashSet<>();
            final Set<String> tbCachedSoFar = new HashSet<>();
            boolean earlyHit = false;
            boolean tbFailed = false;
            boolean acquired = false;
            List<Future<List<Hit>>> submitted = new ArrayList<>(tasks.size());
            final long startedAt = System.currentTimeMillis();
            try {
                acquired = SCRAPE_GATE.tryAcquire(DEADLINE_MS, TimeUnit.MILLISECONDS);
                if (!acquired) {
                    progress.hardFail();
                    return progress.result(new JSONArray());
                }
                CompletionService<List<Hit>> cs = new ExecutorCompletionService<>(SCRAPE_POOL);
                for (Callable<List<Hit>> task : tasks) {
                    submitted.add(cs.submit(task));
                }
                int completed = 0;
                int total = submitted.size();
                while (completed < total) {
                    long elapsed = System.currentTimeMillis() - startedAt;
                    long remaining = DEADLINE_MS - elapsed;
                    if (remaining <= 0) break;
                    // A fast page of HD results says nothing about slower UHD indexes.
                    // TorBox eligibility is known only after its cache check.
                    boolean enough = !background && hasRd && !hasTb && enoughForEarlyExit(deduped);
                    if (elapsed >= FAST_EXIT_MIN_MS && enough) {
                        break;
                    }
                    long pollMs = enough
                            ? Math.min(remaining, Math.max(50L, FAST_EXIT_MIN_MS - elapsed))
                            : remaining;
                    Future<List<Hit>> f = cs.poll(pollMs, TimeUnit.MILLISECONDS);
                    if (f == null) {
                        if (enough) break;
                        continue;
                    }
                    completed++;
                    try {
                        List<Hit> part = f.get();
                        if (part != null) {
                            mergeHits(deduped, part, isSeries);
                        }
                    } catch (Throwable ignored) {
                        progress.fail(0);
                    }
                    if (background && !tbFailed) {
                        try {
                            if (hasQualifyingHit(ctx, deduped, isSeries, hasTb, hasRd, tbChecked, tbCachedSoFar)) {
                                earlyHit = true;
                                break;
                            }
                        } catch (java.io.IOException err) {
                            if (err instanceof ProviderTraffic.Partial) tbCachedSoFar.addAll(((ProviderTraffic.Partial)err).hits);
                            tbFailed = true;
                            progress.hardFail();
                            if (!hasRd) break;
                        }
                    }
                }
                if (completed < total && !earlyHit) {
                    // Preserve Home's partial-success semantics. A truncated foreground list
                    // needs the short cache lifetime in both the native and JS caches.
                    if (background) progress.fail(0);
                    else progress.hardFail();
                    VodTrace.log("SCRAPE", "partial imdb=" + cleanImdb + " completed=" + completed + "/" + total
                            + " uhd=" + countUhd(deduped.values()) + " ms=" + (System.currentTimeMillis() - startedAt));
                }
            } catch (InterruptedException ie) {
                progress.hardFail();
                Thread.currentThread().interrupt();
            } finally {
                for (Future<List<Hit>> f : submitted) {
                    if (!f.isDone()) f.cancel(true);
                }
                if (acquired) {
                    SCRAPE_GATE.release();
                }
            }

            if (deduped.isEmpty() && !earlyHit) {
                ScrapeResult result = progress.result(new JSONArray());
                if (!background && !result.incomplete) SCRAPE_CACHE.put(cacheKey, new CacheEntry(result, System.currentTimeMillis(), EMPTY_CACHE_TTL_MS));
                return result;
            }

            List<Hit> sorted = new ArrayList<>(deduped.values());
            final boolean preferKnownTb = background && earlyHit && hasTb && !tbCachedSoFar.isEmpty();
            Collections.sort(sorted, new Comparator<Hit>() {
                @Override
                public int compare(Hit a, Hit b) {
                    int camCmp = Boolean.compare(isCam(a.title), isCam(b.title));
                    if (camCmp != 0) return camCmp;
                    if (preferKnownTb) {
                        int tbCmp = Boolean.compare(tbCachedSoFar.contains(b.hash), tbCachedSoFar.contains(a.hash));
                        if (tbCmp != 0) return tbCmp;
                    }
                    int resCmp = Integer.compare(resolutionRank(b.title), resolutionRank(a.title));
                    if (resCmp != 0) return resCmp;
                    int seedCmp = Integer.compare(b.seeders, a.seeders);
                    if (seedCmp != 0) return seedCmp;
                    return Long.compare(b.sizeBytes, a.sizeBytes);
                }
            });

            // best TIER_CHECK of each size tier, in the order above (non-CAM, resolution, seeders, size)
            List<List<Hit>> tiers = new ArrayList<>();
            for (int t = 0; t < TIER_MIN.length; t++) tiers.add(new ArrayList<Hit>());
            for (Hit h : sorted) {
                List<Hit> tier = tiers.get(tierOf(h.sizeBytes));
                if (tier.size() < TIER_CHECK) tier.add(h);
            }
            sorted = new ArrayList<>();
            for (List<Hit> tier : tiers) sorted.addAll(tier);

            Set<String> tbCached = new HashSet<>(tbCachedSoFar);
            if (hasTb && !tbFailed && !(background && earlyHit)) {
                List<String> hashes = new ArrayList<>(sorted.size());
                for (Hit h : sorted) {
                    if (!tbChecked.contains(h.hash)) hashes.add(h.hash);   // the background check already asked about these
                }
                if (!hashes.isEmpty()) {
                    try {
                        Set<String> res = Debrid.checkTorBoxCached(ctx, hashes, background);
                        if (res != null) {
                            tbCached.addAll(res);
                        }
                    } catch (java.io.IOException err) {
                        if (err instanceof ProviderTraffic.Partial) tbCached.addAll(((ProviderTraffic.Partial)err).hits);
                        tbFailed = true;
                        if (!earlyHit) progress.hardFail();
                        VodTrace.log("SCRAPE", "tb check failed imdb=" + cleanImdb);
                    }
                }
            }

            JSONArray out = new JSONArray();
            if (hasTb && !tbCached.isEmpty()) {
                int[] kept = new int[TIER_MIN.length];
                for (Hit h : sorted) {
                    int t = tierOf(h.sizeBytes);
                    if (kept[t] >= TIER_KEEP || !tbCached.contains(h.hash)) continue;
                    out.put(buildStream(h, "[TB ⚡] ", "tb", season, episode));
                    kept[t]++;
                }
            }
            if (hasRd) {
                // Real-Debrid has no cache check: only the best few of each tier
                int[] kept = new int[TIER_MIN.length];
                for (Hit h : sorted) {
                    int t = tierOf(h.sizeBytes);
                    if (kept[t] >= TIER_KEEP_RD) continue;
                    out.put(buildStream(h, "[RD] ", "rd", season, episode));
                    kept[t]++;
                }
            }

            if (earlyHit) {
                VodTrace.log("SCRAPE", "done imdb=" + cleanImdb + " bg=" + background + " early=true hits=" + deduped.size() + " out=" + out.length() + " ms=" + (System.currentTimeMillis() - startedAt));
                // Early background answer: complete for "does it play?", not for Play / Versions, so not cached.
                return new ScrapeResult(out, false, 0, "");
            }
            if (background && tbFailed && !hasRd) {
                long retry = Debrid.tbRetryAt(ctx, true);
                if (retry > 0) return new ScrapeResult(out, true, retry, "api.torbox.app");
            }
            ScrapeResult result = progress.result(out);
            VodTrace.log("SCRAPE", "done imdb=" + cleanImdb + " bg=" + background + " early=false hits=" + deduped.size() + " out=" + out.length()
                    + " incomplete=" + result.incomplete + (result.holdHost.isEmpty() ? "" : " hold=" + result.holdHost) + " ms=" + (System.currentTimeMillis() - startedAt));
            if (!background && (out.length() > 0 || !result.incomplete)) {
                SCRAPE_CACHE.put(cacheKey, new CacheEntry(result, System.currentTimeMillis(), result.incomplete ? 60000L : (out.length() > 0 ? CACHE_TTL_MS : EMPTY_CACHE_TTL_MS)));
            }
            return result;
        } catch (Throwable ignored) {
            progress.hardFail();
            return progress.result(new JSONArray());
        }
    }

    private static int countUhd(Iterable<Hit> hits) {
        int count = 0;
        for (Hit h : hits) if (resolutionRank(h.title) >= 3 && !isCam(h.title)) count++;
        return count;
    }

    private static boolean enoughForEarlyExit(Map<String, Hit> hits) {
        return hits.size() >= 2 && countUhd(hits.values()) > 0;
    }

    private static int tierOf(long sizeBytes) {
        for (int t = 0; t < TIER_MIN.length; t++) {
            if (sizeBytes >= TIER_MIN[t]) return t;
        }
        return TIER_MIN.length - 1;
    }

    private static boolean isCam(String title) {
        if (title == null) return false;
        return CAM_PATTERN.matcher(TS_EXT_PATTERN.matcher(title).replaceAll(" ")).find();
    }

    /** A hit the Home check would accept: no camera copy, 1080p+ (a movie) or 720p+ (a series). */
    private static boolean qualifies(Hit h, boolean isSeries) {
        return h != null && !isCam(h.title) && resolutionRank(h.title) >= (isSeries ? 1 : 2);
    }

    /**
     * Background early return: true once a qualifying hit is confirmed playable (Real-Debrid: any qualifying hit, as the
     * full scrape lists every hit for RD; TorBox: cached). Only hashes not asked about yet go to /checkcached.
     */
    private static boolean hasQualifyingHit(Context ctx, Map<String, Hit> deduped, boolean isSeries, boolean hasTb, boolean hasRd,
                                            Set<String> tbChecked, Set<String> tbCachedSoFar) throws java.io.IOException {
        List<String> fresh = new ArrayList<>();
        boolean any = false;
        for (Hit h : deduped.values()) {
            if (!qualifies(h, isSeries)) continue;
            any = true;
            if (tbCachedSoFar.contains(h.hash)) return true;
            if (!tbChecked.contains(h.hash) && fresh.size() < MAX_HITS) fresh.add(h.hash);
        }
        if (!any) return false;
        if (hasRd) return true;
        if (!hasTb || fresh.isEmpty()) return false;
        Set<String> res = Debrid.checkTorBoxCached(ctx, fresh, true);
        tbChecked.addAll(fresh);
        tbCachedSoFar.addAll(res);
        if (!res.isEmpty()) return true;
        return false;
    }

    private static JSONObject buildStream(Hit hit, String prefix, String provider, int season, int episode) {
        JSONObject stream = new JSONObject();
        try {
            stream.put("name", prefix + hit.source);
            StringBuilder titleSb = new StringBuilder();
            titleSb.append(hit.title).append("\n💾 ").append(formatSize(hit.sizeBytes));
            if (hit.seeders > 0) {
                titleSb.append(" · 👤 ").append(hit.seeders);
            }
            stream.put("title", titleSb.toString());
            stream.put("url", "debrid://" + provider + "/" + hit.hash + "?s=" + season + "&e=" + episode);

            JSONObject hints = new JSONObject();
            hints.put("filename", hit.title);
            stream.put("behaviorHints", hints);
        } catch (Throwable ignored) {
        }
        return stream;
    }

    private static void mergeHits(Map<String, Hit> deduped, List<Hit> incoming, boolean isSeries) {
        for (Hit h : incoming) {
            if (h == null || h.hash == null) continue;
            String normHash = h.hash.trim().toLowerCase(Locale.US);
            if (normHash.isEmpty() || ZERO_HASH.equals(normHash) || !HEX40_PATTERN.matcher(normHash).matches()) {
                continue;
            }
            String normTitle = h.title == null ? "" : h.title.trim();
            if (normTitle.isEmpty()) continue;
            if (!isSeries && h.sizeBytes > 0 && h.sizeBytes < MIN_MOVIE_BYTES) {
                continue;
            }

            long size = Math.max(0L, h.sizeBytes);
            int seeders = Math.max(0, h.seeders);
            String source = (h.source == null || h.source.trim().isEmpty()) ? "Torrent" : h.source.trim();

            Hit existing = deduped.get(normHash);
            if (existing == null) {
                deduped.put(normHash, new Hit(normHash, normTitle, size, seeders, source));
            } else {
                long bestSize = Math.max(existing.sizeBytes, size);
                int bestSeeders = Math.max(existing.seeders, seeders);
                // A second index may omit the resolution for the very same hash.
                int quality = resolutionRank(normTitle) - resolutionRank(existing.title);
                boolean preferNew = quality > 0 || (quality == 0 && (seeders > existing.seeders
                        || (seeders == existing.seeders && size > existing.sizeBytes)));
                String bestTitle = preferNew ? normTitle : existing.title;
                String bestSource = preferNew ? source : existing.source;
                deduped.put(normHash, new Hit(normHash, bestTitle, bestSize, bestSeeders, bestSource));
            }
        }
    }

    private static final Object ZILEAN_BG_LOCK = new Object();
    private static long lastZileanBgAt = 0L;

    private static List<Hit> scrapeZilean(String imdb, boolean isSeries, int season, int episode, ScrapeProgress progress, boolean background) {
        List<Hit> hits = new ArrayList<>();
        try {
            if (background) {
                // Give Knaben/TPB/YTS/EZTV a head start so early-return hits cancel Zilean before touching ElfHosted,
                // and pace background Zilean misses to <= 1 req / 6 s to avoid ElfHosted 429 cooldowns.
                long waitMs;
                synchronized (ZILEAN_BG_LOCK) {
                    long now = System.currentTimeMillis();
                    waitMs = Math.max(1200L, lastZileanBgAt + 6000L - now);
                }
                try {
                    Thread.sleep(waitMs);
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    return hits;
                }
                if (Thread.currentThread().isInterrupted()) return hits;
                synchronized (ZILEAN_BG_LOCK) {
                    lastZileanBgAt = System.currentTimeMillis();
                }
            }
            StringBuilder url = new StringBuilder("https://zilean.elfhosted.com/dmm/filtered?ImdbId=")
                    .append(urlEncode(imdb));
            if (isSeries && season > 0) {
                url.append("&Season=").append(season);
                if (episode > 0) {
                    url.append("&Episode=").append(episode);
                }
            }
            String body = httpGet(url.toString(), progress);
            if (body == null || body.isEmpty()) return hits;

            JSONArray arr = new JSONArray(body);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.optJSONObject(i);
                if (obj == null) continue;
                String hash = obj.optString("info_hash", "");
                String name = obj.optString("raw_title", "");
                if (name.isEmpty()) name = obj.optString("title", "");
                long size = parseLong(obj, "size");
                hits.add(new Hit(hash, name, size, 0, "Zilean"));
            }
        } catch (Throwable ignored) {
            progress.fail(0);
        }
        return hits;
    }

    private static final Pattern YEAR_PATTERN = Pattern.compile("(?:^|[^0-9])(19\\d{2}|20\\d{2})(?:$|[^0-9])");

    private static boolean isAcceptableMovieHit(String name, String expectedTitle, int expectedYear) {
        if (name == null || name.isEmpty()) return false;
        if (SE_PATTERN.matcher(name).find() || SEASON_ONLY_PATTERN.matcher(name).find()) return false;
        if (expectedYear > 0) {
            Matcher ym = YEAR_PATTERN.matcher(name);
            boolean sawYear = false, matchedYear = false;
            while (ym.find()) {
                int y = Integer.parseInt(ym.group(1));
                if (y >= 1920 && y <= 2035) {
                    sawYear = true;
                    if (Math.abs(y - expectedYear) <= 1) { matchedYear = true; break; }
                }
            }
            if (sawYear && !matchedYear) return false;
        }
        if (expectedTitle == null || expectedTitle.isEmpty()) return true;
        String normName = " " + name.toLowerCase(Locale.US).replaceAll("[^a-z0-9]+", " ").trim() + " ";
        String[] rawTokens = expectedTitle.toLowerCase(Locale.US).replaceAll("[^a-z0-9]+", " ").trim().split("\\s+");
        List<String> tokens = new ArrayList<>();
        for (String tok : rawTokens) {
            if (tok.length() >= 3) tokens.add(tok);
        }
        if (tokens.isEmpty()) {
            for (String tok : rawTokens) {
                if (!tok.isEmpty()) tokens.add(tok);
            }
        }
        if (tokens.isEmpty()) return true;
        int hits = 0;
        for (String tok : tokens) {
            if (normName.contains(" " + tok + " ")) hits++;
        }
        int needed = tokens.size() <= 2 ? tokens.size() : (int) Math.ceil(tokens.size() * 0.75);
        return hits >= needed;
    }

    private static List<Hit> scrapeKnaben(
            String query, String seasonPackQuery, String cleanTitle, int year, boolean isSeries, int season, int episode, long deadlineAt, ScrapeProgress progress) {
        List<Hit> hits = new ArrayList<>();
        queryKnabenOnce(query, cleanTitle, year, isSeries, season, episode, hits, progress);
        if (!seasonPackQuery.isEmpty() && System.currentTimeMillis() < deadlineAt - 2000L) {
            queryKnabenOnce(seasonPackQuery, cleanTitle, year, true, season, episode, hits, progress);
        }
        VodTrace.log("SCRAPE_SRC", "src=Knaben q=" + query + " hits=" + hits.size());
        return hits;
    }

    private static void queryKnabenOnce(String query, String cleanTitle, int year, boolean isSeries, int season, int episode, List<Hit> out, ScrapeProgress progress) {
        try {
            JSONObject req = new JSONObject();
            req.put("search_type", "100%");
            req.put("search_field", "title");
            req.put("query", query);
            req.put("order_by", "seeders");
            req.put("order_direction", "desc");
            req.put("from", 0);
            req.put("size", 40);
            req.put("hide_unsafe", true);
            req.put("hide_xxx", true);

            String body = httpPostJson("https://api.knaben.org/v1", req.toString(), progress);
            if (body == null || body.isEmpty()) return;

            JSONObject root = new JSONObject(body);
            JSONArray arr = root.optJSONArray("hits");
            if (arr == null) return;

            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.optJSONObject(i);
                if (obj == null) continue;
                String hash = obj.optString("hash", "");
                String name = obj.optString("title", "");
                if (isSeries ? !isAcceptableSeriesHit(name, season, episode) : !isAcceptableMovieHit(name, cleanTitle, year)) {
                    continue;
                }
                long size = parseLong(obj, "bytes");
                int seeders = parseInt(obj, "seeders");
                String tracker = obj.optString("tracker", "").trim();
                String source = tracker.isEmpty() ? "Knaben" : tracker;
                out.add(new Hit(hash, name, size, seeders, source));
            }
        } catch (Throwable ignored) {
            progress.fail(0);
        }
    }

    private static List<Hit> scrapeTpb(
            String query, String seasonPackQuery, String cleanTitle, int year, boolean isSeries, int season, int episode, long deadlineAt, ScrapeProgress progress) {
        List<Hit> hits = new ArrayList<>();
        queryTpbOnce(query, cleanTitle, year, isSeries, season, episode, hits, progress);
        if (!seasonPackQuery.isEmpty() && System.currentTimeMillis() < deadlineAt - 2000L) {
            queryTpbOnce(seasonPackQuery, cleanTitle, year, true, season, episode, hits, progress);
        }
        VodTrace.log("SCRAPE_SRC", "src=TPB q=" + query + " hits=" + hits.size());
        return hits;
    }

    private static void queryTpbOnce(String query, String cleanTitle, int year, boolean isSeries, int season, int episode, List<Hit> out, ScrapeProgress progress) {
        try {
            String url = "https://apibay.org/q.php?q=" + urlEncode(query) + "&cat=200";
            String body = httpGet(url, progress);
            if (body == null || body.isEmpty()) return;

            JSONArray arr = new JSONArray(body);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.optJSONObject(i);
                if (obj == null) continue;
                String hash = obj.optString("info_hash", "");
                if (ZERO_HASH.equals(hash.trim())) continue;
                String name = obj.optString("name", "");
                if (isSeries ? !isAcceptableSeriesHit(name, season, episode) : !isAcceptableMovieHit(name, cleanTitle, year)) {
                    continue;
                }
                long size = parseLong(obj, "size");
                int seeders = parseInt(obj, "seeders");
                out.add(new Hit(hash, name, size, seeders, "TPB"));
            }
        } catch (Throwable ignored) {
            progress.fail(0);
        }
    }

    private static List<Hit> scrapeEztv(String imdb, int season, int episode, ScrapeProgress progress) {
        List<Hit> hits = new ArrayList<>();
        try {
            String numericImdb = imdb.substring(2).replaceFirst("^0+", "");
            if (numericImdb.isEmpty()) numericImdb = "0";
            String url = "https://eztvx.to/api/get-torrents?imdb_id=" + urlEncode(numericImdb) + "&limit=60";
            String body = httpGet(url, progress);
            if (body == null || body.isEmpty()) return hits;

            JSONObject root = new JSONObject(body);
            JSONArray arr = root.optJSONArray("torrents");
            if (arr == null) return hits;

            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.optJSONObject(i);
                if (obj == null) continue;
                String hash = obj.optString("hash", "");
                String name = obj.optString("filename", "");
                if (name.isEmpty()) name = obj.optString("title", "");

                int s = parseInt(obj, "season");
                int e = parseInt(obj, "episode");
                if (season > 0) {
                    if (s > 0 && s != season) continue;
                    if (episode > 0) {
                        if (e > 0 && e != episode) continue;
                        if ((s <= 0 || e <= 0) && !isAcceptableSeriesHit(name, season, episode)) continue;
                    } else if (s <= 0 && !isAcceptableSeriesHit(name, season, 0)) {
                        continue;
                    }
                }

                long size = parseLong(obj, "size_bytes");
                int seeders = parseInt(obj, "seeds");
                hits.add(new Hit(hash, name, size, seeders, "EZTV"));
            }
        } catch (Throwable ignored) {
            progress.fail(0);
        }
        return hits;
    }

    private static List<Hit> scrapeYts(String imdb, String fallbackTitle, ScrapeProgress progress) {
        List<Hit> hits = new ArrayList<>();
        try {
            String url = "https://yts.mx/api/v2/list_movies.json?query_term=" + urlEncode(imdb);
            String body = httpGet(url, progress);
            if (body == null || body.isEmpty()) return hits;

            JSONObject root = new JSONObject(body);
            JSONObject data = root.optJSONObject("data");
            if (data == null) return hits;
            JSONArray movies = data.optJSONArray("movies");
            if (movies == null || movies.length() == 0) return hits;

            JSONObject movie = movies.optJSONObject(0);
            if (movie == null) return hits;

            String movieTitle = movie.optString("title_long", "");
            if (movieTitle.isEmpty()) movieTitle = movie.optString("title", fallbackTitle);
            JSONArray torrents = movie.optJSONArray("torrents");
            if (torrents == null) return hits;

            for (int i = 0; i < torrents.length(); i++) {
                JSONObject t = torrents.optJSONObject(i);
                if (t == null) continue;
                String hash = t.optString("hash", "");
                String quality = t.optString("quality", "").trim();
                String tType = t.optString("type", "").trim();
                StringBuilder titleSb = new StringBuilder(movieTitle);
                if (!quality.isEmpty()) titleSb.append(' ').append(quality);
                if (!tType.isEmpty()) titleSb.append(' ').append(tType);
                long size = parseLong(t, "size_bytes");
                int seeders = parseInt(t, "seeds");
                hits.add(new Hit(hash, titleSb.toString().trim(), size, seeders, "YTS"));
            }
        } catch (Throwable ignored) {
            progress.fail(0);
        }
        return hits;
    }

    /* ---------- Torrentio-style indexes (Stremio stream JSON, no debrid config) ----------
       Each is {name, base URL}. The list is set from JS (js/stremio.js NATIVE_INDEXES, so an OTA can add, drop or
       reconfigure one, e.g. a Torrentio providers/filter path) and kept in prefs; DEFAULT_INDEXES until JS sets it. */
    private static final String INDEX_PREFS = "aura_scraper_indexes";
    private static final String[][] DEFAULT_INDEXES = {
            {"Torrentio", "https://torrentio.strem.fun", "1"},
            {"TorrentsDB", "https://torrentsdb.com", "0"}
    };
    private static volatile List<String[]> indexList = null;
    private static final Pattern IDX_SEEDS = Pattern.compile("(?:\uD83D\uDC64|\uD83D\uDC65)\\s*(\\d+)");   // 👤 / 👥
    private static final Pattern IDX_SIZE = Pattern.compile("(?:\uD83D\uDCBE|\uD83D\uDCE6)\\s*([0-9]+(?:[.,][0-9]+)?)\\s*([KMGT])i?B", Pattern.CASE_INSENSITIVE);
    private static final Pattern IDX_SOURCE = Pattern.compile("(?:\u2699\uFE0F?|\uD83D\uDD17)\\s*([^\\n]+)");   // ⚙️ Torrentio, 🔗 MediaFusion
    private static final Pattern IDX_RES = Pattern.compile("(?i)(?<![A-Za-z0-9])(2160p|4k|uhd|1080p|720p)(?![A-Za-z0-9])");

    private static List<String[]> parseIndexes(String json) {
        List<String[]> out = new ArrayList<>();
        try {
            JSONArray arr = new JSONArray(json);
            for (int i = 0; i < arr.length() && out.size() < 6; i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                String name = o.optString("name", "").trim();
                String url = o.optString("url", "").trim().replaceAll("/manifest\\.json$", "").replaceAll("/+$", "");
                if (name.isEmpty() || !url.startsWith("https://")) continue;
                out.add(new String[]{name, url, o.optBoolean("bg", true) ? "1" : "0"});
            }
        } catch (Throwable ignored) {
            return null;
        }
        return out;
    }

    static List<String[]> indexes(Context ctx) {
        List<String[]> cur = indexList;
        if (cur != null) return cur;
        List<String[]> parsed = null;
        try {
            if (ctx != null) {
                String raw = ctx.getSharedPreferences(INDEX_PREFS, Context.MODE_PRIVATE).getString("list", null);
                if (raw != null) parsed = parseIndexes(raw);
            }
        } catch (Throwable ignored) {
        }
        if (parsed == null) {
            parsed = new ArrayList<>();
            for (String[] d : DEFAULT_INDEXES) parsed.add(d);
        }
        indexList = parsed;
        return parsed;
    }

    /** From JS: [{"name":"Torrentio","url":"https://torrentio.strem.fun"}, ...]; an empty array turns them all off. */
    static void setIndexes(Context ctx, String json) {
        List<String[]> parsed = parseIndexes(json == null ? "" : json);
        if (parsed == null) return;
        indexList = parsed;
        SCRAPE_CACHE.clear();
        try {
            if (ctx != null) ctx.getSharedPreferences(INDEX_PREFS, Context.MODE_PRIVATE).edit().putString("list", json).apply();
        } catch (Throwable ignored) {
        }
    }

    /**
     * The torrent's name in an index stream's text. Torrentio: the first line. MediaFusion (P2P): a "📂 name" line
     * (a pack's file after " ┈➤ "), the other lines being stats (👤 💾 ⚙️ 🔗 …), languages or quality tags.
     */
    private static String indexTorrentName(String[] lines) {
        for (String raw : lines) {
            String line = raw == null ? "" : raw.trim();
            if (line.startsWith("\uD83D\uDCC2") || line.startsWith("\uD83D\uDCC1")) {   // 📂 / 📁
                String name = line.substring(2).trim();
                int arrow = name.indexOf("\u2508\u27A4");   // ┈➤ folder ┈➤ file
                if (arrow >= 0) name = name.substring(arrow + 2).trim();
                if (!name.isEmpty()) return name;
            }
        }
        String first = lines.length > 0 && lines[0] != null ? lines[0].trim() : "";
        // a first line that starts with an emoji is a stats or tag line, not a name
        if (first.isEmpty() || Character.isSurrogate(first.charAt(0)) || first.charAt(0) == '\u2699') return "";
        return first;
    }

    /* MediaFusion has no open stream address: each one carries a settings code its server makes ("D-…", from
       POST /encrypt-user-data). An index URL holding {mf} gets one made once with the default settings (no debrid
       service: P2P, torrents with their info hashes) and kept in prefs, so no one has to configure anything. */
    static final String MF_SECRET = "{mf}";
    private static final Object MF_LOCK = new Object();
    private static long mfFailedAt = 0L;

    private static String mediaFusionSecret(String base) {
        String origin = base.substring(0, base.indexOf(MF_SECRET)).replaceAll("/+$", "");
        String key = "mf|" + origin;
        synchronized (MF_LOCK) {
            try {
                if (appCtx != null) {
                    String saved = appCtx.getSharedPreferences(INDEX_PREFS, Context.MODE_PRIVATE).getString(key, "");
                    if (saved != null && !saved.isEmpty()) return saved;
                }
                if (System.currentTimeMillis() - mfFailedAt < 30L * 60L * 1000L) return "";
                String body = httpPostJson(origin + "/encrypt-user-data", "{}", new ScrapeProgress());
                String secret = body == null ? "" : new JSONObject(body).optString("encrypted_str", "").trim();
                VodTrace.log("SCRAPE_IDX", "mediafusion secret " + (secret.isEmpty() ? "failed" : "made"));
                if (secret.isEmpty()) { mfFailedAt = System.currentTimeMillis(); return ""; }
                if (appCtx != null) appCtx.getSharedPreferences(INDEX_PREFS, Context.MODE_PRIVATE).edit().putString(key, secret).apply();
                return secret;
            } catch (Throwable e) {
                mfFailedAt = System.currentTimeMillis();
                return "";
            }
        }
    }

    private static long parseIndexSize(String text) {
        Matcher m = IDX_SIZE.matcher(text);
        if (!m.find()) return 0L;
        try {
            double v = Double.parseDouble(m.group(1).replace(',', '.'));
            char u = Character.toUpperCase(m.group(2).charAt(0));
            double mul = u == 'T' ? 1099511627776.0 : u == 'G' ? 1073741824.0 : u == 'M' ? 1048576.0 : 1024.0;
            return (long) (v * mul);
        } catch (Throwable e) {
            return 0L;
        }
    }

    /**
     * One Torrentio-style index: GET {base}/stream/{movie|series}/{imdb[:s:e]}.json. Its streams carry infoHash and a
     * title of "torrent name\n[file name\n]👤 seeders 💾 size ⚙️ tracker". The index maps torrents to the IMDb id itself,
     * so no title matching is done; Debrid.java picks the episode's file in a season pack.
     */
    private static List<Hit> scrapeIndex(String name, String base, String imdb, boolean isSeries, int season, int episode, ScrapeProgress progress) {
        List<Hit> hits = new ArrayList<>();
        int rows = -1, hashed = 0;
        try {
            if (base.contains(MF_SECRET)) {
                String secret = mediaFusionSecret(base);
                if (secret.isEmpty()) return hits;
                base = base.replace(MF_SECRET, secret);
            }
            String id = isSeries ? imdb + ":" + season + ":" + episode : imdb;
            String body = httpGet(base + "/stream/" + (isSeries ? "series" : "movie") + "/" + id + ".json", progress);
            if (body == null || body.isEmpty()) return hits;
            JSONArray arr = new JSONObject(body).optJSONArray("streams");
            if (arr == null) return hits;
            rows = arr.length();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject st = arr.optJSONObject(i);
                if (st == null) continue;
                String hash = st.optString("infoHash", "").trim().toLowerCase(Locale.US);
                if (!HEX40_PATTERN.matcher(hash).matches()) continue;
                hashed++;
                String text = st.optString("title", "");
                if (text.isEmpty()) text = st.optString("description", "");
                String label = st.optString("name", "");
                String[] lines = text.split("\n");
                JSONObject hints = st.optJSONObject("behaviorHints");
                String file = hints != null ? hints.optString("filename", "").trim() : "";
                String torrent = indexTorrentName(lines);
                if (torrent.isEmpty()) torrent = file;
                if (torrent.isEmpty()) continue;
                // the quality may only be in the addon's name line ("Torrentio\n4k") or in the episode's file name
                if (resolutionRank(torrent) == 0) {
                    Matcher rm = IDX_RES.matcher(file + " " + label);
                    if (rm.find()) torrent = torrent + " " + rm.group(1);
                }
                Matcher sm = IDX_SEEDS.matcher(text);
                int seeders = sm.find() ? safeInt(sm.group(1)) : 0;
                long size = parseIndexSize(text);
                Matcher srcm = IDX_SOURCE.matcher(text);
                String tracker = srcm.find() ? srcm.group(1).trim() : "";
                hits.add(new Hit(hash, torrent, size, seeders, tracker.isEmpty() ? name : name + "/" + tracker));
            }
        } catch (Throwable ignored) {
            progress.fail(0);
        } finally {
            VodTrace.log("SCRAPE_IDX", "index=" + name + " imdb=" + imdb + " rows=" + rows
                    + " hashes=" + hashed + " hits=" + hits.size() + " uhd=" + countUhd(hits));
        }
        return hits;
    }

    private static boolean isAcceptableSeriesHit(String title, int season, int episode) {
        if (season <= 0 || title == null || title.isEmpty()) return true;

        Matcher m = SE_PATTERN.matcher(title);
        boolean foundAnySe = false;
        while (m.find()) {
            foundAnySe = true;
            int s;
            int eStart;
            int eEnd;
            if (m.group(1) != null) {
                s = safeInt(m.group(1));
                eStart = safeInt(m.group(2));
                eEnd = m.group(3) != null ? safeInt(m.group(3)) : eStart;
            } else {
                s = safeInt(m.group(4));
                eStart = safeInt(m.group(5));
                eEnd = eStart;
            }
            if (s == season) {
                if (episode <= 0) return true;
                if (episode >= eStart && episode <= Math.max(eStart, eEnd)) return true;
            }
        }
        if (foundAnySe) {
            return false;
        }

        Matcher sm = SEASON_ONLY_PATTERN.matcher(title);
        boolean foundSeason = false;
        while (sm.find()) {
            foundSeason = true;
            String g = sm.group(1) != null ? sm.group(1) : sm.group(2);
            if (safeInt(g) == season) return true;
        }
        return !foundSeason;
    }

    private static int resolutionRank(String title) {
        if (title == null) return 0;
        if (RES_2160.matcher(title).find()) return 3;
        if (RES_1080.matcher(title).find()) return 2;
        if (RES_720.matcher(title).find()) return 1;
        return 0;
    }

    private static boolean canScrape(String url, ScrapeProgress progress) {
        long until = hostHeldUntil(url);
        if (until == 0) return true;
        progress.fail(until, hostOf(url));
        return false;
    }

    private static boolean acceptResponse(String url, HttpURLConnection conn, ScrapeProgress progress) throws IOException {
        int code = conn.getResponseCode();
        if (code == 429 || code == 503) {
            String ra = conn.getHeaderField("Retry-After");
            long until = noteHostCooldown(url, code, ra);
            VodTrace.log("SCRAPE_HTTP", "host=" + hostOf(url) + " code=" + code + " retryAfter=" + (ra == null ? "" : ra) + " holdSec=" + Math.max(0, (until - System.currentTimeMillis()) / 1000));
            progress.fail(until, hostOf(url));
        } else if (code == 401 || code == 403 || code == 408 || code >= 500) {
            VodTrace.log("SCRAPE_HTTP", "host=" + hostOf(url) + " code=" + code);
            progress.fail(0);
        } else if (code >= 200 && code < 300) {
            noteHostOk(url);
            progress.ok();
        }
        return code >= 200 && code < 300;
    }

    private static String httpGet(String urlStr, ScrapeProgress progress) throws IOException {
        if (!canScrape(urlStr, progress)) return null;
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        try {
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", UA);
            conn.setRequestProperty("Accept", "application/json");
            return acceptResponse(urlStr, conn, progress) ? readBody(conn) : null;
        } finally {
            conn.disconnect();
        }
    }

    private static String httpPostJson(String urlStr, String jsonBody, ScrapeProgress progress) throws IOException {
        if (!canScrape(urlStr, progress)) return null;
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        try {
            byte[] payload = jsonBody.getBytes(StandardCharsets.UTF_8);
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setInstanceFollowRedirects(true);
            conn.setDoOutput(true);
            conn.setFixedLengthStreamingMode(payload.length);
            conn.setRequestProperty("User-Agent", UA);
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            try (OutputStream os = conn.getOutputStream()) {
                os.write(payload);
            }
            return acceptResponse(urlStr, conn, progress) ? readBody(conn) : null;
        } finally {
            conn.disconnect();
        }
    }

    private static String readBody(HttpURLConnection conn) throws IOException {
        InputStream raw = conn.getInputStream();
        if (raw == null) return null;
        InputStream in = "gzip".equalsIgnoreCase(conn.getContentEncoding())
                ? new GZIPInputStream(raw)
                : raw;
        try (InputStream is = in; ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int total = 0;
            int n;
            while ((n = is.read(buf)) != -1) {
                total += n;
                if (total > MAX_RESPONSE_BYTES) break;
                baos.write(buf, 0, n);
            }
            return new String(baos.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static String pad2(int n) {
        return (n >= 0 && n < 10) ? "0" + n : String.valueOf(n);
    }

    private static String urlEncode(String s) {
        try {
            return URLEncoder.encode(s, "UTF-8");
        } catch (UnsupportedEncodingException e) {
            return s;
        }
    }

    private static long parseLong(JSONObject obj, String key) {
        Object v = obj.opt(key);
        if (v instanceof Number) return ((Number) v).longValue();
        if (v instanceof String) {
            try {
                return Long.parseLong(((String) v).trim());
            } catch (NumberFormatException ignored) {
            }
        }
        return 0L;
    }

    private static int parseInt(JSONObject obj, String key) {
        Object v = obj.opt(key);
        if (v instanceof Number) return ((Number) v).intValue();
        if (v instanceof String) {
            try {
                return Integer.parseInt(((String) v).trim());
            } catch (NumberFormatException ignored) {
            }
        }
        return 0;
    }

    private static int safeInt(String s) {
        if (s == null) return 0;
        try {
            return Integer.parseInt(s.trim());
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    private static String formatSize(long bytes) {
        if (bytes <= 0) return "0 B";
        final String[] units = {"B", "KB", "MB", "GB", "TB"};
        double val = bytes;
        int idx = 0;
        while (val >= 1024.0 && idx < units.length - 1) {
            val /= 1024.0;
            idx++;
        }
        if (idx == 0) {
            return bytes + " B";
        }
        if (idx <= 2) {
            return String.format(Locale.US, "%.1f %s", val, units[idx]);
        }
        return String.format(Locale.US, "%.2f %s", val, units[idx]);
    }
}
