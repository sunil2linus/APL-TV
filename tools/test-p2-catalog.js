// Tests & benchmarks P2 (data.js): P2.1 hotRefresh membership map, P2.2 cooperative loadXtream + cancellation,
// P2.3 async pack/unpack + atomic generation-staged saves + mixed-version reads + quota fallback + manual watched save.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { performance } = require("node:perf_hooks");

const smartSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "smart.js"), "utf8");
const dataSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "data.js"), "utf8");

function makeHarness(opts = {}) {
    const store = Object.create(null);
    const idb = Object.create(null);
    const idbLog = [];
    let failWritesRemaining = 0;
    let stopAfterWrites = 0;
    let writeCount = 0;

    const TV = {
        SMALL: !!opts.small,
        keyAt: 0,
        log: () => {},
        toast: () => {},
        locale: "en-US",
        load: (k, def) => (Object.prototype.hasOwnProperty.call(store, k) ? JSON.parse(store[k]) : def),
        save: (k, v) => { store[k] = JSON.stringify(v); },
        pref: () => null,
        setPref: () => {},
        on: () => {},
        emit: () => {},
        t: (s) => s,
        uid: (() => { let n = 1; return () => "src" + (n++); })(),
        idb: {
            get: (k) => Promise.resolve(Object.prototype.hasOwnProperty.call(idb, k) ? JSON.parse(JSON.stringify(idb[k])) : null),
            set: (k, v) => {
                idbLog.push({ op: "set", key: k });
                if (stopAfterWrites > 0 && writeCount >= stopAfterWrites) {
                    return Promise.reject(new Error("simulated forced exit"));
                }
                writeCount++;
                if (failWritesRemaining > 0) {
                    failWritesRemaining--;
                    return Promise.resolve(false);
                }
                idb[k] = JSON.parse(JSON.stringify(v));
                return Promise.resolve(true);
            },
            del: (k) => {
                idbLog.push({ op: "del", key: k });
                delete idb[k];
                return Promise.resolve(true);
            }
        },
        fetchJSON: opts.fetchJSON || (() => Promise.resolve([])),
        homeCategories: opts.homeCategories || (() => []),
        player: { current: () => null, isBuffering: () => false },
        epg: { prune: () => Promise.resolve(), busy: () => false }
    };

    const windowObj = { TV, performance, T: (s) => s };
    const ctx = {
        window: windowObj,
        TV,
        T: (s) => s,
        document: { hidden: false },
        performance,
        setTimeout,
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        console
    };
    vm.runInNewContext(smartSrc, ctx);
    // Expose internal functions for direct unit/crash testing without polluting production API
    const probeTail = "\nTV._p2 = { pack: pack, unpack: unpack, packAsync: packAsync, unpackAsync: unpackAsync, saveNow: saveNow, saveTitles: saveTitles, readCatalog: readCatalog, loadXtream: loadXtream, hotRefresh: hotRefresh, cats: cats, catGen: catGen };";
    const patchedData = dataSrc.replace(/\}\)\(window\);\s*$/, probeTail + "\n})(window);");
    vm.runInNewContext(patchedData, ctx);

    return {
        TV: windowObj.TV,
        p2: windowObj.TV._p2,
        idb,
        idbLog,
        store,
        setFailWrites: (n) => { failWritesRemaining = n; },
        setStopAfterWrites: (n) => { writeCount = 0; stopAfterWrites = n; }
    };
}

function makeRawMovies(n, catId = "10") {
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
        out[i] = {
            stream_id: i + 1,
            name: i === 0 ? "Blade Runner 2049 (2017) 4K" : `Movie ${i + 1} (2024)`,
            category_id: catId,
            stream_icon: `https://img.example.com/posters/m${i + 1}.jpg`,
            rating: "7.5",
            added: String(1700000000 + i),
            container_extension: "mp4",
            tmdb: String(10000 + i),
            plot: "Short plot"
        };
    }
    return out;
}

(async () => {
    // 1. P2.1 hotRefresh: cached membership map across 1, 5, 20 categories + dedup + catalog swap
    {
        const existingCount = 30000;
        for (const catCount of [1, 5, 20]) {
            const catJobs = [];
            for (let c = 1; c <= catCount; c++) catJobs.push({ id: "s1:c" + c, count: 200 });
            const h = makeHarness({
                homeCategories: (kind) => (kind === "movies" ? catJobs : []),
                fetchJSON: (url) => {
                    const m = /category_id=([^&]+)/.exec(url);
                    const cid = m ? decodeURIComponent(m[1]) : "c1";
                    // Return 50 existing + 2 new (with 1 intra-category duplicate!)
                    const rows = [];
                    for (let i = 1; i <= 50; i++) rows.push({ stream_id: i, name: `Existing ${i}`, category_id: cid });
                    rows.push({ stream_id: 900000 + Number(cid.slice(1)) * 10 + 1, name: `New ${cid} A (2025)`, category_id: cid });
                    rows.push({ stream_id: 900000 + Number(cid.slice(1)) * 10 + 1, name: `New ${cid} A dup (2025)`, category_id: cid });
                    rows.push({ stream_id: 900000 + Number(cid.slice(1)) * 10 + 2, name: `New ${cid} B (2025)`, category_id: cid });
                    return Promise.resolve(rows);
                }
            });
            const src = h.TV.data.addSource({ type: "xtream", name: "X", server: "http://x", user: "u", pass: "p" });
            // Rename src.id to s1 for clean job matching
            src.id = "s1";
            h.TV.save("sources", [src]);
            const existing = new Array(existingCount);
            for (let i = 0; i < existingCount; i++) {
                existing[i] = { id: "s1|m" + (i + 1), src: "s1", kind: "movie", sid: i + 1, name: "Existing " + (i + 1), title: "Existing " + (i + 1), year: 2024, cat: "s1:c1" };
            }
            h.p2.cats.s1 = { id: "s1", v: 8, at: Date.now(), vodAt: Date.now(), type: "xtream", live: { cats: [], chans: [] }, movies: { cats: [], items: existing }, series: { cats: [], items: [] } };

            const t0 = performance.now();
            await h.p2.hotRefresh(src);
            const ms = performance.now() - t0;
            assert.equal(h.p2.cats.s1.movies.items.length, existingCount + catCount * 2, `hotRefresh (${catCount} cats) adds exact 2 unique new movies per category`);
            console.log(`OK   P2.1 hotRefresh (${catCount} cats over ${existingCount} movies): ${ms.toFixed(2)} ms`);
        }
    }

    // 2. P2.2 loadXtream: cooperative batching, year boundary, active-input budget, stale-job cancellation
    {
        const rawMovies = makeRawMovies(25000);
        const h = makeHarness({
            fetchJSON: (url) => {
                if (!url.includes("action=")) return Promise.resolve({ user_info: { auth: 1, status: "Active" }, server_info: {} });
                if (url.includes("get_live_categories")) return Promise.resolve([{ category_id: "1", category_name: "News" }]);
                if (url.includes("get_live_streams")) return Promise.resolve([{ stream_id: 1, name: "BBC HD", category_id: "1" }]);
                if (url.includes("get_vod_categories")) return Promise.resolve([{ category_id: "10", category_name: "EN Movies" }]);
                if (url.includes("get_vod_streams")) return Promise.resolve(rawMovies);
                if (url.includes("get_series_categories")) return Promise.resolve([]);
                if (url.includes("get_series")) return Promise.resolve([]);
                return Promise.resolve([]);
            }
        });
        const src = h.TV.data.addSource({ type: "xtream", name: "Big", server: "http://x", user: "u", pass: "p" });
        // Simulate active user key press to exercise 8ms budget
        h.TV.keyAt = Date.now();
        const t0 = performance.now();
        const out = await h.p2.loadXtream(src, () => {}, false);
        const ms = performance.now() - t0;
        assert.equal(out.movies.items.length, 25000);
        assert.equal(out.movies.items[0].title, "Blade Runner 2049");
        assert.equal(out.movies.items[0].year, 2017);
        console.log(`OK   P2.2 loadXtream (25,000 movies, active-input budget): ${ms.toFixed(2)} ms`);

        // Stale-job cancellation when source is removed mid-load
        let cancelled = false;
        const loadP = h.p2.loadXtream(src, () => {}, false).catch((e) => { cancelled = !!(e && e.cancelled); });
        h.TV.data.removeSource(src.id);
        await loadP;
        assert.equal(cancelled, true, "loadXtream cancels cleanly when source removed mid-load");
        console.log("OK   P2.2 loadXtream stale-job cancellation on source removal");
    }

    // 3. P2.3 packAsync/unpackAsync equivalence + atomic staged save crash recovery + legacy read + quota fallback + manual watched save
    {
        const h = makeHarness();
        const src = h.TV.data.addSource({ type: "xtream", name: "Persist", server: "http://x", user: "u", pass: "p" });
        const id = src.id;
        const movies = [];
        for (let i = 0; i < 6000; i++) {
            movies.push({ id: `${id}|m${i}`, src: id, kind: "movie", sid: i, url: "", name: `Film ${i}`, title: `Film ${i}`, year: 2024, poster: `https://img.example.com/p/${i}.jpg`, cat: `${id}:10`, rating: 7.2, added: 1000 + i, ext: "mp4", srvDone: i === 0 });
        }
        const part = { cats: [{ id: `${id}:10`, name: "Movies" }], items: movies };

        // Byte-for-byte equivalence between sync pack/unpack and async packAsync/unpackAsync
        const syncPacked = h.p2.pack(part, "movies", id);
        const asyncPacked = await h.p2.packAsync(part, "movies", id);
        assert.equal(JSON.stringify(asyncPacked), JSON.stringify(syncPacked), "packAsync output matches pack identically");
        const syncUnpacked = h.p2.unpack(syncPacked, "movies", id);
        const asyncUnpacked = await h.p2.unpackAsync(asyncPacked, "movies", id);
        assert.equal(JSON.stringify(asyncUnpacked), JSON.stringify(syncUnpacked), "unpackAsync output matches unpack identically");
        console.log("OK   P2.3 packAsync / unpackAsync exact equivalence (6,000 movies)");

        // Commit generation 1
        const cat1 = { id, v: 8, at: 1000, vodAt: 1000, type: "xtream", live: { cats: [{ id: `${id}:1`, name: "Live" }], chans: [] }, movies: part, series: { cats: [], items: [] } };
        await h.p2.saveNow(cat1, false);
        assert.equal(h.p2.catGen[id], 1, "first save commits gen 1");
        assert.ok(h.idb[`catm:${id}:g1`], "gen 1 movies stored");

        // Forced exit during gen 2 save (after catm:g2 write, BEFORE cat:<id> commit)
        const cat2 = { id, v: 8, at: 2000, vodAt: 2000, type: "xtream", live: { cats: [{ id: `${id}:1`, name: "Live" }], chans: [] }, movies: { cats: part.cats, items: movies.slice(0, 10) }, series: { cats: [], items: [] } };
        h.setStopAfterWrites(1); // fails on 2nd write (cats:g2)
        await h.p2.saveNow(cat2, false).catch(() => {});
        h.setStopAfterWrites(0);
        const recovered = await h.p2.readCatalog(id);
        assert.equal(recovered.at, 1000, "forced exit mid-save preserves gen 1 header");
        assert.equal(recovered.movies.items.length, 6000, "forced exit mid-save preserves complete gen 1 movies");
        console.log("OK   P2.3 forced exit mid-save preserves previous committed generation");

        // Complete gen 2 save cleans up gen 1
        await h.p2.saveNow(cat2, false);
        assert.equal(h.p2.catGen[id], 2, "second save commits gen 2");
        assert.equal(h.idb[`catm:${id}:g1`], undefined, "gen 1 cleaned up after gen 2 commit");
        const r2 = await h.p2.readCatalog(id);
        assert.equal(r2.movies.items.length, 10);
        assert.equal(h.p2.catGen[id], 2);
        console.log("OK   P2.3 gen 2 commit atomically switches and cleans up gen 1");

        // Manual watched-state write updates active gen 2 slot
        h.p2.cats[id] = r2;
        h.TV.data.markWatched(r2.movies.items[0], null, false);
        await new Promise((r) => setTimeout(r, 30));
        const r2After = await h.p2.readCatalog(id);
        assert.equal(!!r2After.movies.items[0].srvDone, false, "manual unwatched persists into active gen 2 slot");
        console.log("OK   P2.3 manual watched-state write persists to active generation slot");

        // Mixed-version legacy catalog read (no gen field)
        h.idb[`cat:${id}`] = { id, v: 8, at: 500, vodAt: 500, type: "xtream", live: h.p2.pack(cat1.live, "live", id), parts: 3, saved: { movies: true, series: true } };
        h.idb[`catm:${id}`] = h.p2.pack({ cats: part.cats, items: movies.slice(0, 3) }, "movies", id);
        h.idb[`cats:${id}`] = h.p2.pack({ cats: [], items: [] }, "series", id);
        const leg = await h.p2.readCatalog(id);
        assert.equal(leg.movies.items.length, 3, "legacy un-staged catalog reads cleanly");
        console.log("OK   P2.3 mixed-version legacy catalog read");

        // Quota failure fallback frees old slot and retries
        h.setFailWrites(1); // first write fails (quota), fallback deletes old slot & succeeds on retry
        const cat3 = { id, v: 8, at: 3000, vodAt: 3000, type: "xtream", _gen: 2, live: cat1.live, movies: { cats: part.cats, items: movies.slice(0, 5) }, series: { cats: [], items: [] } };
        await h.p2.saveNow(cat3, false);
        const r3 = await h.p2.readCatalog(id);
        assert.equal(r3.movies.items.length, 5, "quota failure fallback frees superseded slot and commits cleanly");
        console.log("OK   P2.3 quota failure fallback");
    }

    console.log("ALL P2 CATALOG RESPONSIVENESS & INTEGRITY TESTS PASS");
})().catch((e) => {
    console.error(e);
    process.exit(1);
});
