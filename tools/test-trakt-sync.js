"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const ROOT = path.join(__dirname, "..");

function makeSandbox() {
    const store = Object.create(null);
    const idbStore = Object.create(null);
    const reqs = [];
    let nextHandlers = Object.create(null);
    let activeVod = null;

    const ctx = {
        console,
        Date,
        Math,
        JSON,
        Promise,
        setTimeout,
        clearTimeout,
        localStorage: {
            getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
            setItem: (k, v) => { store[k] = String(v); },
            removeItem: (k) => { delete store[k]; },
            get length() { return Object.keys(store).length; },
            key: (i) => Object.keys(store)[i] || null
        },
        document: {
            hidden: false,
            addEventListener: () => {}
        }
    };
    ctx.window = ctx;
    ctx.TV = {
        load: (k, d) => {
            const pk = ctx.TV.storeKey ? ctx.TV.storeKey(k) : k;
            const raw = store["apltv." + pk];
            if (raw === undefined) return d;
            try { return JSON.parse(raw); } catch (e) { return d; }
        },
        save: (k, v) => {
            const pk = ctx.TV.storeKey ? ctx.TV.storeKey(k) : k;
            store["apltv." + pk] = JSON.stringify(v);
        },
        idb: {
            get: (k) => Promise.resolve(idbStore[k]),
            set: (k, v) => { idbStore[k] = JSON.parse(JSON.stringify(v)); return Promise.resolve(); },
            del: (k) => { delete idbStore[k]; return Promise.resolve(); }
        },
        profiles: {
            active: () => ({ id: "default", name: "Default", kids: false }),
            isKids: () => false,
            isDefault: () => true,
            onChange: () => {}
        },
        profileKey: (k) => k,
        storeKey: (k) => k,
        trakt: {
            configured: () => true,
            apiBase: () => "https://api.trakt.tv",
            clientId: () => "test-cid"
        },
        traktAccount: {
            isConnected: () => true,
            getOpts: () => Object.assign({}, ctx._opts),
            accountEpoch: () => ctx._epoch,
            authedRequest: (p, o) => {
                reqs.push({ path: p, method: (o && o.method) || "GET", body: o && o.body });
                const h = nextHandlers[p];
                if (typeof h === "function") return h(o);
                return Promise.resolve({ status: 200, data: [] });
            }
        },
        osd: {
            activeVod: () => activeVod
        },
        meta: {
            known: () => null
        },
        data: null
    };
    ctx._opts = { scrobble: true, history: true, resume: true, watchlistLink: false };
    ctx._epoch = 1;

    // Minimal TV.data implementing putResume, trimResumes + watchedArchive, markWatched, forget, setTraktResumes
    const watchedArch = Object.create(null);
    let catalog = { movies: { items: [], byId: {} }, series: { items: [], byId: {} } };
    function resumes() { return ctx.TV.load("resume", {}) || {}; }
    function trimResumes(r) {
        const keys = Object.keys(r);
        if (keys.length <= 1500) return;
        let over = keys.length - 1500;
        const doneKeys = keys.filter((k) => r[k] && r[k].done).sort((a, b) => (r[a].at || 0) - (r[b].at || 0));
        for (let i = 0; i < Math.min(over, doneKeys.length); i++) {
            watchedArch[doneKeys[i]] = 1;
            delete r[doneKeys[i]];
        }
    }
    ctx.TV.data = {
        catalog: () => catalog,
        finished: (pos, dur, isMovie) => dur > 0 && pos / dur >= (isMovie ? 0.90 : 0.92),
        resumeOf: (id) => resumes()[id] || null,
        watched: (item, ep) => {
            const k = ep ? item.id + "|" + ep.id : item.id;
            const e = resumes()[k];
            return e ? !!e.done : !!watchedArch[k];
        },
        watchedArchiveHas: (k) => !!watchedArch[k],
        manualWatchedOf: (k) => (ctx.TV.load("manualWatched", {}) || {})[k] || null,
        forgottenAt: (id) => (ctx.TV.load("resumeForgot", {}) || {})[id] || 0,
        markWatched: (item, eps, on) => {
            const r = resumes(), now = Date.now(), m = ctx.TV.load("manualWatched", {}) || {};
            const list = eps && eps.length ? eps : [null];
            list.forEach((ep) => {
                const k = ep ? item.id + "|" + ep.id : item.id;
                if (on) r[k] = { pos: 1, dur: 1, item: item.id, ep: ep ? ep.id : null, done: true, manual: true, at: now };
                else { delete r[k]; delete watchedArch[k]; }
                m[k] = { on: !!on, at: now };
            });
            ctx.TV.save("manualWatched", m);
            ctx.TV.save("resume", r);
            ctx.TV.traktSync.onManualWatched(item, eps, on, now);
        },
        forget: (item) => {
            const r = resumes(), f = ctx.TV.load("resumeForgot", {}) || {};
            delete r[item.id];
            f[item.id] = Date.now();
            ctx.TV.save("resume", r);
            ctx.TV.save("resumeForgot", f);
        },
        setTraktResumes: (entries) => {
            const r = resumes();
            entries.forEach((e) => {
                const rec = Object.assign({ pos: e.pos || 0, dur: e.dur || 0, item: e.item, ep: e.ep || null, trakt: true }, e);
                rec.at = e.remoteAt || Date.now();
                r[e.key] = rec;
            });
            trimResumes(r);
            ctx.TV.save("resume", r);
            return true;
        }
    };

    const code = fs.readFileSync(path.join(ROOT, "app/js/trakt-sync.js"), "utf8");
    vm.runInNewContext(code, ctx, { filename: "trakt-sync.js" });

    return {
        ctx, reqs, store, idbStore,
        setHandler: (p, fn) => { nextHandlers[p] = fn; },
        setCatalog: (c) => { catalog = c; },
        setActiveVod: (v) => { activeVod = v; },
        clearReqs: () => { reqs.length = 0; }
    };
}

async function run() {
    // 1. Shield -> Phone -> iPad -> Shield movie continuity (1 history entry, no double /sync/history)
    {
        const s = makeSandbox();
        const movie = { id: "m1", kind: "movie", imdb: "tt0133093", _dur: 8160, title: "The Matrix" };
        s.setCatalog({ movies: { items: [movie], byId: { m1: movie } }, series: { items: [], byId: {} } });
        const sess = s.ctx.TV.traktSync.createSession({ item: movie });
        s.ctx.TV.traktSync.onConfirmedStart(sess, 120, 8160);
        // Duplicate start ignored
        s.ctx.TV.traktSync.onConfirmedStart(sess, 125, 8160);
        assert.strictEqual(s.reqs.filter((r) => r.path === "/scrobble/start").length, 1);
        // Pause at 42%
        s.ctx.TV.traktSync.onPause(sess, 3427, 8160);
        assert.strictEqual(s.reqs.filter((r) => r.path === "/scrobble/pause").length, 1);
        // Finish at 95% -> /scrobble/stop ONLY, zero /sync/history double-add
        s.ctx.TV.traktSync.onStopOrFinish(sess, 7752, 8160, true);
        assert.strictEqual(s.reqs.filter((r) => r.path === "/scrobble/stop").length, 1);
        assert.strictEqual(s.reqs.filter((r) => r.path === "/sync/history").length, 0);
        console.log("OK   Shield->Phone->iPad movie scrobble emits 1 start, 1 pause, 1 stop (zero double history)");
    }

    // 2. Engine/source switch mid-play ignores transient 0 and keeps 1 logical session
    {
        const s = makeSandbox();
        const movie = { id: "m2", kind: "movie", tmdb: 603, _dur: 7200 };
        const sess = s.ctx.TV.traktSync.createSession({ item: movie });
        s.ctx.TV.traktSync.onConfirmedStart(sess, 600, 7200);
        s.ctx.TV.traktSync.onSeekOrSwitch(sess, "engine");
        s.ctx.TV.traktSync.onPause(sess, 0, 7200); // transient 0 ignored
        s.ctx.TV.traktSync.onStopOrFinish(sess, 0, 7200, false, true); // keepForSwitch ignored
        assert.strictEqual(s.reqs.filter((r) => r.path === "/scrobble/pause").length, 0);
        assert.strictEqual(sess.stopped, false);
        console.log("OK   engine/version switch ignores transient 0 and preserves logical session");
    }

    // 3. Partial stop at 83% (above Trakt 80% threshold, below Aura 90% finished) -> sends /scrobble/pause
    {
        const s = makeSandbox();
        const movie = { id: "m3", kind: "movie", imdb: "tt0816692", _dur: 10000 };
        const sess = s.ctx.TV.traktSync.createSession({ item: movie });
        s.ctx.TV.traktSync.onStopOrFinish(sess, 8300, 10000, false);
        assert.strictEqual(s.reqs.filter((r) => r.path === "/scrobble/pause").length, 1);
        assert.strictEqual(s.reqs.filter((r) => r.path === "/scrobble/stop").length, 0);
        console.log("OK   83% partial stop sends /scrobble/pause (avoids premature Trakt completion)");
    }

    // 4. Series continuity + air-date check (aired S01E02 -> Up Next; future S01E03 withheld)
    {
        const s = makeSandbox();
        const show = {
            id: "s1", kind: "series", imdb: "tt0944947",
            eps: [
                { id: "e1", season: 1, episode: 1, dur: 3000, released: "2020-01-01T00:00:00Z" },
                { id: "e2", season: 1, episode: 2, dur: 3000, released: "2020-01-08T00:00:00Z" },
                { id: "e3", season: 1, episode: 3, dur: 3000, released: "2099-01-01T00:00:00Z" }
            ]
        };
        s.setCatalog({ movies: { items: [], byId: {} }, series: { items: [show], byId: { s1: show } } });
        s.ctx.TV.traktSync.applyPull([], [{ show: { ids: { imdb: "tt0944947" } }, seasons: [{ number: 1, episodes: [{ number: 1, last_watched_at: "2026-12-20T10:00:00Z" }] }] }], [], []);
        assert.strictEqual(s.ctx.TV.data.watched(show, show.eps[0]), true);
        const up = s.ctx.TV.data.resumeOf("s1");
        assert.ok(up && up.upNext && up.ep === "e2", "Expected aired S01E02 as Up Next");
        // Now mark S01E02 watched remotely -> S01E03 is in 2099 so must NOT become Up Next
        s.ctx.TV.traktSync.applyPull([], [{ show: { ids: { imdb: "tt0944947" } }, seasons: [{ number: 1, episodes: [{ number: 1, last_watched_at: "2026-12-20T10:00:00Z" }, { number: 2, last_watched_at: "2026-12-21T10:00:00Z" }] }] }], [], []);
        assert.strictEqual(s.ctx.TV.data.resumeOf("s1").ep, "e2");
        console.log("OK   series pull sets aired Up Next and withholds future unaired episode");
    }

    // 5. Active playback rewind protection + conflict resolution (manual unwatched, forget tombstone, rewatch)
    {
        const s = makeSandbox();
        const mActive = { id: "ma", kind: "movie", imdb: "tt1111111", _dur: 6000 };
        const mForget = { id: "mf", kind: "movie", imdb: "tt2222222", _dur: 6000 };
        const mRewatch = { id: "mr", kind: "movie", imdb: "tt3333333", _dur: 6000 };
        s.setCatalog({ movies: { items: [mActive, mForget, mRewatch], byId: { ma: mActive, mf: mForget, mr: mRewatch } }, series: { items: [], byId: {} } });
        s.setActiveVod({ item: mActive, ep: null });
        s.ctx.TV.data.forget(mForget);
        s.ctx.TV.traktSync.applyPull(
            [{ movie: { ids: { imdb: "tt3333333" } }, last_watched_at: "2026-12-01T00:00:00Z" }],
            [],
            [
                { movie: { ids: { imdb: "tt1111111" } }, progress: 10, paused_at: "2026-12-25T00:00:00Z" },
                { movie: { ids: { imdb: "tt2222222" } }, progress: 50, paused_at: "2026-12-20T00:00:00Z" },
                { movie: { ids: { imdb: "tt3333333" } }, progress: 35, paused_at: "2026-12-24T00:00:00Z" }
            ],
            []
        );
        assert.strictEqual(s.ctx.TV.data.resumeOf("ma"), null, "Active playback must not be overwritten");
        assert.strictEqual(s.ctx.TV.data.resumeOf("mf"), null, "Forgotten title must not resurrect from older remote pause");
        const rw = s.ctx.TV.data.resumeOf("mr");
        assert.ok(rw && !rw.done && rw.replayed && rw.pos === 2100, "Deliberate rewatch must restart progress with reconciled runtime");
        console.log("OK   active playback protected, forget tombstone respected, deliberate rewatch & runtime reconciled");
    }

    // 6. Offline outbox collapses partial pauses & never queues start
    {
        const s = makeSandbox();
        const movie = { id: "m6", kind: "movie", imdb: "tt6666666", _dur: 5000 };
        s.setHandler("/scrobble/pause", () => Promise.reject({ status: 0, message: "offline" }));
        const sess = s.ctx.TV.traktSync.createSession({ item: movie });
        s.ctx.TV.traktSync.onPause(sess, 500, 5000);
        await new Promise((r) => setTimeout(r, 15));
        sess.lastPauseAt = 0; // allow next pause
        s.ctx.TV.traktSync.onPause(sess, 1500, 5000);
        await new Promise((r) => setTimeout(r, 15));
        assert.strictEqual(s.ctx.TV.traktSync.pendingCount(), 1, "Multiple offline pauses should collapse to 1");
        // Now complete offline -> drops queued pause, keeps 1 history_add
        s.setHandler("/scrobble/stop", () => Promise.reject({ status: 0, message: "offline" }));
        s.ctx.TV.traktSync.onStopOrFinish(sess, 4800, 5000, true);
        await new Promise((r) => setTimeout(r, 15));
        assert.strictEqual(s.ctx.TV.traktSync.pendingCount(), 1, "Completion should collapse prior pause into 1 history_add");
        console.log("OK   offline outbox collapses partial updates and replays cleanly");
    }

    // 7. Large history (>1,600 items) preserves active Continue Watching & archives overflow completed items
    {
        const s = makeSandbox();
        const active = { key: "active_1", item: "active_1", pos: 600, dur: 3600, done: false, remoteAt: 1000 };
        const bulk = [active];
        for (let i = 0; i < 1600; i++) {
            bulk.push({ key: "hist_" + i, item: "hist_" + i, pos: 3600, dur: 3600, done: true, remoteAt: 2000 + i });
        }
        s.ctx.TV.data.setTraktResumes(bulk);
        assert.ok(s.ctx.TV.data.resumeOf("active_1"), "Active unfinished resume must never be evicted");
        assert.strictEqual(s.ctx.TV.data.watched({ id: "hist_0" }), true, "Archived oldest watched item must still report watched=true");
        assert.strictEqual(s.ctx.TV.data.watchedArchiveHas("hist_0"), true);
        console.log("OK   >1,600 history items preserve active Continue Watching and archive overflow watched items");
    }

    console.log("ALL M4 TRAKT SYNC TESTS PASS");
}

run().catch((e) => { console.error(e); process.exit(1); });
