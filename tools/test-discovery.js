/* Background discovery (js/stremio.js pumpHas), run on a clock of its own with the answer times and limits of the Shield
   logs of 2026-12-22: Torrentio refuses after 160 questions in 5 minutes, AIOStreams takes one per 6 s. No network. */
"use strict";
const assert = require("node:assert/strict"), fs = require("node:fs"), vm = require("node:vm");
const src = f => fs.readFileSync(__dirname + "/../app/js/" + f, "utf8");
const TORRENTIO = "https://torrentio.strem.fun/realdebrid=x", AIO = "https://aiostreams.elfhosted.com/x";

/* what(i): { index, scraped, aio } says where title i has a stream; o.rd: Real-Debrid on the device too */
function world(what, o) {
    o = o || {};
    let now = 1e12, seq = 0, timers = [], quiet = false;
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
        data: { sources: () => [{ id: "s", type: "stremio", authKey: "k", addons: [[TORRENTIO, "Torrentio RD"], [AIO, "AIOStreams"]].map(([url, name]) => ({ url, m: { name, resources: ["stream"], types: ["movie", "series"] } })) }], onChange() {} },
        meta: { enabled: () => false } };
    const window = { TV, APLAndroid: {
        debridStatus: () => JSON.stringify({ rd: !!o.rd, tb: true, scrapers: true }),
        setScraperIndexes(j) { quiet = JSON.parse(j)[0].bg === false; },
        scrapeWithStatusAsync(id, type, imdb) {
            const i = idOf(imdb), t = what(i), asked = !quiet;
            seen.native.push([i, now, asked]);
            const hit = (asked && askTorrentio(i) && t.index) || t.scraped;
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
    const times = {}; w.seen.torrentio.forEach(x => { times[x[0]] = (times[x[0]] || 0) + 1; });
    assert.equal(Math.max(...Object.values(times)), 1, "with Real-Debrid, one Torrentio question per title");
}
async function torBoxOnly() {
    // without Real-Debrid the linked Torrentio is asked first; a title it has nothing for is not asked there again
    const w = world(i => ({ index: false, scraped: i <= 5 }));
    w.want(1, 10); await w.run(3);
    assert.equal(count(w, true), 5); assert.equal(count(w, false), 5);
    assert.equal(w.seen.torrentio.length, 10); assert.ok(w.seen.native.every(x => !x[2]));
    const X = w.S._test;
    assert.equal(X.wholeIndex(TORRENTIO), true); assert.equal(X.wholeIndex("https://torrentio.strem.fun/providers=yts%7Crealdebrid=x"), false);
    assert.equal(X.wholeIndex("https://torrentio.strem.fun/qualityfilter=scr,cam|realdebrid=x"), true); assert.equal(X.wholeIndex(AIO), false);
}
/* A full localStorage: the lists go first, the checked titles only when that is not enough */
function storage() {
    const code = src("core.js"), a = code.indexOf("    TV.makeRoom = "), body = code.slice(a, code.indexOf("    TV.save = ", a));
    function room(limit, need) {
        const kept = { "apltv.bundle": "b".repeat(50), aura_cache_v1_x: "c".repeat(40), "apltv.stremioHas": "h".repeat(5), "apltv.stremioImdb": "i".repeat(5), "apltv.resume": "r".repeat(10) };
        const ls = { get length() { return Object.keys(kept).length; }, key: i => Object.keys(kept)[i], removeItem: k => { delete kept[k]; },
            setItem(k, v) { let n = v.length; for (const x in kept) if (x !== k) n += kept[x].length; if (n > limit) throw new Error("QuotaExceededError"); kept[k] = v; } };
        const TV = {}; vm.runInNewContext(body, { TV, global: { localStorage: ls } });
        return { ok: TV.makeRoom("apltv.bundle", "n".repeat(need)), kept };
    }
    let r = room(110, 80); assert.ok(r.ok); assert.ok(r.kept["apltv.stremioHas"] && r.kept["apltv.stremioImdb"], "an update keeps the checked titles"); assert.ok(!r.kept.aura_cache_v1_x);
    r = room(110, 93); assert.ok(r.ok); assert.ok(!r.kept["apltv.stremioHas"] && r.kept["apltv.stremioImdb"] && r.kept["apltv.resume"], "dropped only as a last resort");
    r = room(110, 200); assert.equal(r.ok, 0); assert.equal(r.kept["apltv.bundle"][0], "b"); assert.ok(r.kept["apltv.resume"]);
}
(async () => {
    storage(); await playback(); await slowSource(); await limit(); await torBoxOnly();
    console.log("Discovery during playback, slow sources, Torrentio's limit and full storage passed");
})().catch(e => { console.error(e); process.exit(1); });
