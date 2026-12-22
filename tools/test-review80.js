// Regressions from the 1.5.0.80 review. Real app files with small stand-ins; no network, no keys.
const assert = require("node:assert/strict"), fs = require("node:fs"), vm = require("node:vm");
const src = f => fs.readFileSync(__dirname + "/../app/js/" + f, "utf8");
const noop = () => {}, tick = ms => new Promise(r => setTimeout(r, ms || 0));

/* ---------- series: the speed budget holds for every episode, a manual pick keeps its quality and size ---------- */
function stremio(saved) {
    const store = saved || {}, seen = { status: 0 };
    const TV = { ANDROID: true, smart: {}, t: s => s, lang: "en", load: (k, d) => k in store ? store[k] : d, save: (k, v) => { store[k] = v; },
        debounce: () => noop, log: noop, toast: noop, fetchJSON: () => Promise.reject(new Error("offline")), http: () => Promise.reject(new Error("offline")),
        vodBudget: { wait: () => 0, note: noop, reserve: () => 0, delay: () => 0, activeHolds: () => [] },
        data: { sources: () => [], onChange: noop }, meta: { enabled: () => false },
        netSpeed: { budgetGigs: () => 4, stale: () => false, estimate: () => 20 } };
    const window = { TV, APLAndroid: {
        debridStatus() { seen.status++; return '{"tb":true,"scrapers":true}'; },
        scrapeWithStatusAsync(id, type, imdb, t, y, s, e) {
            const streams = [[30, "2160p"], [12, "2160p"], [3, "1080p"], [2, "1080p"]].map(([g, q], i) => ({ name: "[TB ⚡] Torrentio",
                title: `Show.S01E0${e}.${q}.WEB-DL-G${i}\n💾 ${g}.0 GB`, url: "debrid://tb/" + e + String(i).repeat(39) + `?s=${s}&e=${e}` }));
            setTimeout(() => window.__auraCb(id, JSON.stringify({ streams, incomplete: false })), 1);
        },
        resolveDebridAsync(id) { seen.resolved = (seen.resolved || 0) + 1; setTimeout(() => window.__auraCb(id, JSON.stringify({ url: "https://cdn.invalid/" + seen.resolved })), 1); } } };
    vm.runInNewContext(src("stremio.js"), { window, console, setTimeout, clearTimeout, Promise });
    return { S: TV.stremio, seen, store };
}
async function series() {
    // what 1.5.0.80 kept by itself after the first episode
    const { S, seen, store } = stremio({ stremioPicks: { tt1234567: { g: "", a: "Aura Scrapers", n: "[TB ⚡] Torrentio" } } });
    const url = e => S.urlFor("series", "tt1234567:1:" + e), size = () => /💾 ([\d.]+)/.exec(S._lastStreamText)[1];
    for (const e of [1, 2, 3]) { await S.resolve(url(e)); assert.equal(size(), "3.0", "episode " + e + " stays in the budget"); }
    const list = (await S.versions(url(4))).playable, small = list.find(x => /G3/.test(x.s.title));
    S.choose(url(4), small);
    assert.equal(list.filter(x => S.isPick(url(4), x)).map(x => x.link).join(), small.link, "one version ticked");
    await S.resolve(url(5)); assert.equal(size(), "2.0", "the next episode takes the picked size");
    S.choose(url(5), (await S.versions(url(5))).playable.find(x => /G0/.test(x.s.title)));
    await S.resolve(url(6)); assert.equal(size(), "30.0", "a pick above the budget is respected");
    assert.equal(store.stremioPicks.tt1234567.m, 1);
    // the status is asked once for many titles, and again after a key changes
    seen.status = 0; S.clearHas(); for (let i = 0; i < 2000; i++) S.account(); assert.equal(seen.status, 1);
    S.clearHas(); S.account(); assert.equal(seen.status, 2);
    // a renewed link is a new request, not the kept answer
    const link = "debrid://tb/" + "a".repeat(40), a = await S.resolveLink(link), b = await S.resolveLink(link), c = await S.renewLink(link);
    assert.equal(a, b); assert.notEqual(a, c);
}

/* ---------- TMDB: a failure is never kept as an answer; a slow rating does not hold the page ---------- */
function meta(answer, cinemeta) {
    const idb = {}, seen = { calls: 0 };
    const TV = { smart: { title: s => ({ title: s, year: 0 }), fold: s => s }, t: s => s, lang: "en", locale: "en-US", load: (k, d) => k === "tmdbKey" ? "k" : d,
        save: noop, log: noop, debounce: f => f, idb: { get: async k => idb[k], set: async (k, v) => { idb[k] = structuredClone(v); } },
        vodBudget: { wait: () => 0, note: noop, reserve: () => 0 },
        fetchJSON: u => { if (/cinemeta/.test(u)) return cinemeta(); seen.calls++; return answer(u, seen.calls); } };
    const window = { TV };
    vm.runInNewContext(src("meta.js"), Object.assign(window, { window, console, setTimeout, clearTimeout, Promise, Map, WeakMap }));
    return { M: TV.meta, idb, seen };
}
async function tmdb() {
    let up = false;
    const film = i => ({ id: i, title: "F" + i, genre_ids: [28], vote_count: 500, poster_path: "/p" });
    const t = meta(async (u, n) => { if (!up) throw new Error("offline"); return { results: [film(n)] }; });
    const m = { tmdbId: 99, genreIds: [28], companies: [1], lang: "en" }, key = "similar2:movie:99:en";
    assert.equal((await t.M.similar("movie", m)).length, 0); assert.equal(t.idb[key], undefined);
    t.idb[key] = { at: Date.now(), list: [], art: true };             // kept by 1.5.0.80
    up = true;
    assert.ok((await t.M.similar("movie", m)).length > 0, "asked again once online"); assert.ok(t.idb[key].ok);
    // some pages failed: kept for an hour, and never instead of a longer list
    const part = meta(async (u, n) => { if (n > 2) throw new Error("429"); return { results: [film(n)] }; });
    assert.equal((await part.M.trending("movie")).length, 2);
    const left = part.idb["trend:movie:en"].at + 12 * 3600e3 - Date.now(); assert.ok(left > 0 && left <= 3600e3);
    const old = { at: 1, list: [1, 2, 3, 4] }; part.idb["trend:tv:en"] = old;
    assert.equal((await part.M.trending("tv")).length, 4); assert.equal(part.idb["trend:tv:en"], old);

    let rate; const slow = meta(async () => ({ id: 7, title: "Slow", imdb_id: "tt7", genres: [], release_date: "2025-01-01" }), () => new Promise(r => { rate = r; }));
    let told = null; slow.M.onRating(x => { told = x; });
    const t0 = Date.now(), page = await slow.M.lookup({ kind: "movie", name: "Slow", title: "Slow" }, 7);
    assert.ok(Date.now() - t0 < 2000 && page.title === "Slow" && !page.imdb, "the page does not wait for the rating");
    rate({ meta: { imdbRating: "7.9" } }); await tick(5);
    assert.equal(told, page); assert.equal(page.imdb, 7.9);
    assert.equal(slow.idb[Object.keys(slow.idb)[0]].imdb, 7.9);
}

/* ---------- a debrid address that ran out while playing: the same file, a new address, the same second ---------- */
async function renew() {
    const opens = [], timers = [], real = Date.now; let clock = real();
    const av = new Proxy({ open(u) { opens.push({ url: u }); }, setStreamingProperty(k, v) { opens[opens.length - 1][k] = v; },
        setListener(l) { opens[opens.length - 1].on = l; }, prepareAsync: noop, getCurrentStreamInfo: () => [] }, { get: (o, k) => o[k] || noop });
    let renewed = 0, down = false;
    const TV = { ANDROID: true, pref: () => null, onPref: noop, load: (k, d) => d, save: noop, log: noop, toast: noop, t: s => s,
        stremio: { _lastLink: "", resolve: u => { TV.stremio._lastLink = "debrid://tb/x"; return Promise.resolve("https://cdn.invalid/old"); },
                   renewLink: l => { assert.equal(l, "debrid://tb/x"); renewed++; return down ? Promise.reject(new Error("down")) : Promise.resolve("https://cdn.invalid/new" + renewed); } } };
    function FakeDate(...a) { return new Date(...a); } FakeDate.now = () => clock;
    vm.runInNewContext(src("player.js"), { window: { TV, webapis: { avplay: av }, APLAndroid: {} }, document: { addEventListener: noop, body: { classList: { toggle: noop } } },
        setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: noop, setInterval: noop, clearInterval: noop, console, Date: FakeDate, Promise });
    const last = () => opens[opens.length - 1];
    const breakIt = async why => { timers.length = 0; last().on.onerror(why); timers.find(t => t.ms >= 800 && t.ms <= 8000).fn(); await tick(); };
    TV.player.play("stremio:a:movie:tt1", { live: false }); await tick();
    assert.equal(last().url, "https://cdn.invalid/old");
    last().on.oncurrentplaytime(1000); last().on.oncurrentplaytime(600000);
    await breakIt("ERROR_CODE_IO_UNSPECIFIED");
    assert.equal(last().url, "https://cdn.invalid/old"); assert.equal(renewed, 0, "a short cut reopens the same address");
    last().on.oncurrentplaytime(601000); clock += 4 * 3600e3;
    await breakIt("ERROR_CODE_IO_BAD_HTTP_STATUS");
    assert.equal(last().url, "https://cdn.invalid/new1"); assert.equal(last().AURA_START_MS, "601000", "same place");
    await breakIt("ERROR_CODE_IO_BAD_HTTP_STATUS"); assert.equal(renewed, 1, "not one request per try");
    last().on.oncurrentplaytime(602000); clock += 4 * 3600e3; down = true;
    await breakIt("ERROR_CODE_IO_BAD_HTTP_STATUS"); assert.equal(renewed, 2);
    assert.equal(last().url, "https://cdn.invalid/new1", "no new address: the old one is tried"); assert.equal(last().AURA_START_MS, "602000");
    // the playlist's copy taken as a fallback, with the same options: never swapped for the debrid file
    const o = TV.player.current().opts; TV.player.play("https://iptv.invalid/film", o); await tick();
    last().on.oncurrentplaytime(700000); clock += 4 * 3600e3; down = false;
    await breakIt("ERROR_CODE_IO_BAD_HTTP_STATUS"); assert.equal(last().url, "https://iptv.invalid/film"); assert.equal(renewed, 2);
}
series().then(tmdb).then(renew).then(() => console.log("Series picks, TMDB failures, late ratings and renewed links passed"), e => { console.error(e); process.exit(1); });
