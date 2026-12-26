/* Background discovery (js/stremio.js pumpHas), run on a clock of its own with the answer times and limits of the Shield
   logs of 2026-12-22: Torrentio refuses after 160 questions in 5 minutes, AIOStreams takes one per 6 s. No network. */
"use strict";
const assert = require("node:assert/strict"), fs = require("node:fs"), vm = require("node:vm");
const src = f => fs.readFileSync(__dirname + "/../app/js/" + f, "utf8");
const TORRENTIO = "https://torrentio.strem.fun/realdebrid=x", AIO = "https://aiostreams.elfhosted.com/x";

/* what(i): { index, scraped, aio } says where title i has a stream; o.rd: Real-Debrid on the device too */
function world(what, o) {
    o = o || {};
    let now = 1e12, seq = 0, timers = [];
    const seen = { torrentio: [], aio: [], native: [], refused: 0 }, holds = {}, found = {}, store = {};
    const later = (f, ms) => { timers.push({ at: now + Math.max(0, ms || 0), f, id: ++seq }); return seq; };
    const cancel = id => { timers = timers.filter(t => t.id !== id); };
    class Clock extends Date { constructor(...a) { if (a.length) super(...a); else super(now); } static now() { return now; } }
    const host = u => new URL(u).hostname, idOf = s => +/tt(\d+)/.exec(s)[1] - 1e6;
    const good = i => [{ name: "1080p", title: "Film" + i + ".2025.1080p.WEB-DL", url: "https://cdn.invalid/" + i }];
    function askTorrentio(i) {
        seen.torrentio.push([i, now]);
        const ok = seen.torrentio.filter(x => x[1] > now - 3e5).length <= 160;
        if (!ok) seen.refused++;
        return ok;
    }
    const TV = { ANDROID: true, smart: {}, t: s => s, lang: "en", load: (k, d) => k in store ? store[k] : d, save: (k, v) => { store[k] = v; },
        debounce: () => () => {}, log() {}, toast() {}, fetchJSON: () => Promise.reject(new Error("offline")),
        http: u => new Promise(done => {
            const i = idOf(u), t = what(i), tor = /torrentio/.test(u);
            if (!tor) seen.aio.push([i, now]);
            const ok = !tor || askTorrentio(i), hit = tor ? t.index && !o.rdOnly : t.aio;
            later(() => done(ok ? { status: 200, text: JSON.stringify({ streams: hit ? good(i) : [] }) } : { status: 429, text: "" }), tor ? 190 : 1800);
        }),
        vodBudget: { wait: u => Math.max(0, (holds[host(u)] || 0) - now), note(u, r) { if (r && r.status === 429) holds[host(u)] = now + 18e4; }, reserve: () => 0, delay: () => 0, activeHolds: () => [] },
        data: { sources: () => [{ id: "s", type: "stremio", authKey: "k", addons: [[o.url || TORRENTIO, "Torrentio RD"], [AIO, "AIOStreams"]].map(([url, name]) => ({ url, m: { name, resources: ["stream"], types: ["movie", "series"] } })) }], onChange() {} },
        meta: { enabled: () => false } };
    const window = { TV, APLAndroid: {
        debridStatus: () => JSON.stringify({ rd: !!o.rd, tb: true, scrapers: true }),
        setScraperIndexes() {},
        scrapeWithStatusAsync(id, type, imdb) {
            const i = idOf(imdb), t = what(i);
            seen.native.push([i, now]);
            const hit = (askTorrentio(i) && t.index) || t.scraped;
            later(() => window.__auraCb(id, JSON.stringify({ streams: hit ? good(i) : [], incomplete: false, retryAt: 0 })), hit ? 200 : 700);
        } } };
    window.window = window;
    vm.runInNewContext(src("stremio.js"), { window, console, setTimeout: later, clearTimeout: cancel, Promise, Date: Clock, URL });
    const t0 = now;
    return { TV, S: TV.stremio, seen, found, minutes: () => (now - t0) / 6e4, clock: () => now,
        want(from, to) { for (let i = from; i <= to; i++) this.S.rememberTmdb("movie", i, "Film" + i, 2025, "", "en"), this.S.wantHas("movie", i, v => { found[i] = v; }, false, "tt" + (1e6 + i)); },
        async run(min) {
            const end = now + min * 6e4;
            for (;;) {
                for (let k = 0; k < 6; k++) await new Promise(r => setImmediate(r));
                timers.sort((a, b) => a.at - b.at || a.id - b.id);
                if (!timers.length || timers[0].at > end) { now = end; return; }
                const t = timers.shift(); now = Math.max(now, t.at); t.f();
            }
        } };
}
const count = (w, v) => Object.values(w.found).filter(x => x === v).length;

async function playback() {
    const w = world(() => ({ index: true }), { rd: true });
    let state = "PLAYING", buffering = false, page = false;
    w.TV.player = { state: () => state, isBuffering: () => buffering, current: () => ({ opts: { live: false } }) };
    w.TV.detail = { isOpen: () => page };
    w.want(1, 10); await w.run(1); assert.equal(count(w, true), 10, "checks run behind a film that plays");
    state = "PAUSED"; w.want(11, 20); await w.run(1); assert.equal(count(w, true), 20, "and while it is paused");
    buffering = true; w.want(21, 30); await w.run(1); assert.equal(count(w, true), 20, "not while it buffers");
    buffering = false; await w.run(1); assert.equal(count(w, true), 30);
    // the title page behind a stopped film: its first 5 seconds are its own, then the checks go on
    state = "NONE"; w.TV.player.current = () => null; page = true; w.TV.keyAt = w.clock();
    w.want(31, 40); await w.run(4 / 60); assert.equal(count(w, true), 30, "a title page just opened is left alone");
    await w.run(1); assert.equal(count(w, true), 40, "a title page left open does not stop the checks");
}
async function slowSource() {
    // 40 titles nobody has, then 20 the scrapers find at once: those do not wait for 40 slow AIOStreams answers (4 minutes)
    const w = world(i => ({ index: i > 40 }), { rd: true });
    w.want(1, 60); await w.run(2);
    assert.equal(count(w, true), 20, "found while AIOStreams is still asked about the others");
    assert.ok(w.seen.aio.length <= 21, "AIOStreams keeps its pace: " + w.seen.aio.length);
    const gaps = w.seen.aio.slice(1).map((x, n) => x[1] - w.seen.aio[n][1]); assert.ok(Math.min(...gaps) >= 6000);
    await w.run(10); assert.equal(count(w, false), 40, "every other title still gets its answer"); assert.equal(w.S.hasStats().queue, 0);
    assert.equal(new Set(w.seen.aio.map(x => x[0])).size, 40, "after AIOStreams was asked for it");
}
async function limit() {
    const w = world(i => ({ index: i % 2 === 0, aio: i % 6 === 1 }), { rd: true });
    w.want(1, 330); await w.run(15);
    assert.equal(w.seen.refused, 0, "Torrentio never refuses"); assert.ok(count(w, true) > 190, "found in 15 minutes: " + count(w, true));
    await w.run(30); assert.equal(count(w, true), 220); assert.equal(count(w, false), 110);
    const asks = w.seen.torrentio;
    for (let i = 140; i < asks.length; i++) {
        assert.ok(asks[i][1] - asks[i - 140][1] >= 300000, "rolling five-minute ceiling");
    }
    assert.ok(asks[120][1] - asks[119][1] >= 4000, "slow after burst");
    const times = {}; w.seen.torrentio.forEach(x => { times[x[0]] = (times[x[0]] || 0) + 1; });
    assert.equal(Math.max(...Object.values(times)), 1, "with Real-Debrid, one Torrentio question per title");
}
async function configurations() {
    for (const opts of [{rd: false}, {rd: true, url: TORRENTIO.replace("realdebrid", "providers=yts%7Crealdebrid")}]) {
        const w = world(i => ({ index: i === 1, scraped: i === 2, aio: i === 3 }), opts);
        w.want(1, 4); await w.run(1);
        assert.equal(count(w, true), 3);
        assert.equal(count(w, false), 1);
        assert.deepEqual(w.seen.native.map(x => x[0]), [2, 3, 4], "distinct linked addon kept");
        assert.deepEqual(w.seen.aio.map(x => x[0]), [3, 4]);
    }
    const w = world(i => ({ index: i % 3 !== 0 }), { rd: true });
    w.want(1, 330); await w.run(15);
    assert.equal(count(w, true), 220);
    assert.equal(count(w, false), 110, "full pass under 15 min with 110 paced fallbacks");
    assert.equal(w.seen.refused, 0);
}
async function interrupt() {
    const w = world(() => ({ aio: true }), {rd:true});
    w.want(1, 3);
    await w.run(4 / 60);
    w.TV.player = {state: () => "OPENING"};
    await w.run(10 / 60);
    assert.equal(w.seen.aio.length, 1, "no delayed dispatch during loading");
    w.TV.player = {state: () => "PLAYING"};
    await w.run(1);
    assert.equal(count(w, true), 3, "interrupted callbacks survive");
    assert.equal(w.S.hasStats().running, 0);
}
function storage() {
    const core = src("core.js"), updater = src("updater.js");
    const kept = { "apltv.bundle": "b".repeat(50), aura_cache_v1_x: "c".repeat(40),
        "apltv.stremioHas": "hits!", "apltv.stremioImdb": "imdb!", "apltv.resume": "r".repeat(10) };
    const ls = { get length() { return Object.keys(kept).length; }, key: i => Object.keys(kept)[i],
        removeItem: k => { delete kept[k]; },
        setItem(k, v) {
            let n = v.length;
            for (const x in kept) if (x !== k) n += kept[x].length;
            if (n > 110) throw new Error("QuotaExceededError");
            kept[k] = v;
        } };
    const TV = { storeKey: k => k, log() {} };
    const ctx = { global: {localStorage: ls}, TV, PFX: "apltv.", memo: {}, U: {KEY:"apltv.bundle"}, T:s=>s };
    vm.runInNewContext(core.slice(core.indexOf("    TV.writeLocal = "), core.indexOf("    TV.drop = ")), ctx);
    vm.runInNewContext(updater.slice(updater.indexOf("    function save(bundle)"), updater.indexOf("    function notifyUi")), ctx);
    ctx.save("n".repeat(78));
    assert.equal(kept["apltv.bundle"].length, 80);
    assert.ok(!kept.aura_cache_v1_x);
    assert.throws(() => ctx.save("a".repeat(95)), /not enough space/);
    assert.equal(kept["apltv.bundle"], JSON.stringify("n".repeat(78)));
    kept.telugu_olang_v2 = "x".repeat(10);
    assert.equal(TV.save("prefs", "abc"), true);
    assert.equal(TV.save("prefs", "p".repeat(15)), false);
    assert.equal(kept["apltv.prefs"], '"abc"');
    assert.equal(kept["apltv.stremioHas"], "hits!");
    assert.equal(kept["apltv.stremioImdb"], "imdb!");
    assert.equal(kept["apltv.resume"], "r".repeat(10));
}
(async () => {
    storage(); await playback(); await interrupt(); await slowSource(); await limit(); await configurations();
    console.log("Discovery playback, pacing, coverage, interruptions and quota checks passed");
})().catch(e => { console.error(e); process.exit(1); });
