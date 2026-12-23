// Sources of a new season of an old show (Signal, 2016 + 2026), and the page of a dubbed IPTV copy. Real files, no network.
const assert = require("node:assert/strict"), fs = require("node:fs"), vm = require("node:vm");
const src = f => fs.readFileSync(__dirname + "/../app/js/" + f, "utf8"), noop = () => {}, plain = x => JSON.parse(JSON.stringify(x));

/* ---------- streams: a later season's release carries its own year; Home asks for the new season too ---------- */
async function streams() {
    const store = {}, asked = [];
    let cached = s => s === 2;      // the debrid service keeps the new season only
    const TV = { ANDROID: true, smart: {}, t: s => s, lang: "en", load: (k, d) => k in store ? store[k] : d, save: (k, v) => { store[k] = v; }, debounce: () => noop, log: noop, toast: noop,
        fetchJSON: () => Promise.reject(new Error("offline")), http: () => Promise.reject(new Error("offline")),
        vodBudget: { wait: () => 0, note: noop, reserve: () => 0, delay: () => 0, activeHolds: () => [] },
        data: { sources: () => [], onChange: noop }, meta: { enabled: () => true, imdbIdOf: async () => "tt5332206" } };
    const window = { TV, APLAndroid: { debridStatus: () => '{"tb":true,"scrapers":true}',
        scrapeWithStatusAsync(id, type, imdb, t, y, s, e) {
            asked.push(s);
            const list = cached(s) ? [{ name: "[TB ⚡] Torrentio", title: `Signal.2026.S0${s}E0${e}.1080p.WEB-DL.H264\n💾 2.0 GB`, url: "debrid://tb/" + "a".repeat(40) + `?s=${s}&e=${e}` }] : [];
            setTimeout(() => window.__auraCb(id, JSON.stringify({ streams: list, incomplete: false })), 1);
        } } };
    // the pacing between checks (seconds) is not what is tested here
    vm.runInNewContext(src("stremio.js"), { window, console, setTimeout: (f, ms) => setTimeout(f, ms >= 12000 ? ms : Math.min(ms, 5)), clearTimeout, Promise });
    const S = TV.stremio, info = { title: "Signal", origTitle: "시그널", lang: "ko", year: 2016 };
    const keeps = n => S._test.matchesTitle({ s: { name: "[TB ⚡] Torrentio", title: n, behaviorHints: { filename: n } }, addon: "Aura Scrapers" }, "series", info);
    for (const n of ["Signal.2026.S02E01.1080p.WEB-DL", "Signal.S02E01.2026.2160p.WEB-DL", "Signal Season 2 (2026) 1080p", "Signal.S01E01.1080p.WEB-DL", "Signal.2016.S01.1080p"]) assert.equal(keeps(n), true, n);
    for (const n of ["Signal.2018.S01E01.1080p.WEB-DL", "Signal.2018.1080p.WEB-DL", "Signal.2009.S02E01.1080p"]) assert.equal(keeps(n), false, n);     // another show of that name

    const has = id => new Promise(ok => S.wantHas("series", id, ok));
    let sn = 0; S.newSeasonOf = () => sn;
    S.rememberTmdb("series", 64840, "Signal", 2016, "시그널", "ko");
    assert.equal(await has(64840), false); assert.deepEqual(asked, [1]);
    assert.equal(S.knownHas("series", 64840), false);
    sn = 2;                                     // Home learns of the new season: the old "no" no longer counts
    assert.equal(S.knownHas("series", 64840), null);
    asked.length = 0; assert.equal(await has(64840), true); assert.deepEqual(asked, [1, 2]);
    // an episode the debrid service does not have yet leaves the show on Home
    cached = () => false;
    assert.equal((await S.versions(S.urlFor("series", "tt5332206:2:5"))).playable.length, 0);
    assert.equal(S.knownHas("series", 64840), true);
    S.clearHas(); asked.length = 0;
    assert.equal(await has(64840), false); assert.deepEqual(asked, [1, 2]);
    assert.equal(S.knownHas("series", 64840), false, "asked once, not at every redraw");
    // Versions finds what Home did not: the show comes to Home
    cached = s => s === 2;
    assert.equal((await S.versions(S.urlFor("series", "tt5332206:2:3"))).playable.length, 1);
    assert.equal(S.knownHas("series", 64840), true);
}

async function addons() {
    for (const name of ["Direct", "AIOStreams"]) {
        const asked = [], now = Date.now();
        const store = { stremioHasV: 10, stremioHas: {
            "s2~720": [0, now, 0, null, null, null, 2], "s3~720": [0, now, 0], "s4~720": [1, now, 0]
        } };
        const url = "https://fixture.invalid", ad = { url, m: { name, resources: ["stream"], types: ["series"] } };
        let available = 2, hold = false, sn = 2;
        const TV = {
            ANDROID: true, smart: {}, t: s => s, lang: "en", load: (k, d) => store[k] ?? d, save: (k, v) => { store[k] = v; },
            debounce: () => noop, log: noop, toast: noop,
            data: { onChange: noop, sources: () => [{ type: "stremio", id: "a", authKey: "test", addons: [ad] }] },
            meta: { enabled: () => true, imdbIdOf: async () => "tt5332206" },
            vodBudget: { wait: u => hold && u === url && asked.length ? 60000 : 0, note: noop, reserve: () => 0, delay: () => 0, activeHolds: () => [] },
            http: async u => {
                const s = +decodeURIComponent(u).match(/:(\d+):1\.json/)[1];
                asked.push(s);
                const streams = available === s ? [{ name, url: url + "/video.mp4", title: 'Signal.S0' + s + 'E01.1080p.WEB-DL' }] : [];
                return { status: 200, text: JSON.stringify({ streams }) };
            }
        };
        vm.runInNewContext(src("stremio.js"), { window: { TV }, console, clearTimeout, Promise,
            setTimeout: (f, ms) => setTimeout(f, ms >= 12000 ? ms : Math.min(ms, 5)) });
        const S = TV.stremio;
        assert.equal(S.knownHas("series", 2), null, "unchecked .87 season miss cleared");
        assert.equal(S.knownHas("series", 3), false, "normal miss retained");
        assert.equal(S.knownHas("series", 4), true, "hit retained");
        S.newSeasonOf = () => sn;
        async function check(id, expected, calls) {
            asked.length = 0;
            S.rememberTmdb("series", id, "Signal", 2016, "시그널", "ko");
            assert.equal(await new Promise(ok => S.wantHas("series", id, ok)), expected, name);
            assert.deepEqual(asked, calls, name);
        }
        await check(2, true, [1, 2]);
        available = 1;
        await check(5, true, [1]);
        available = 0;
        await check(6, false, [1, 2]);
        assert.equal(S.knownHas("series", 6), false);
        sn = 3;
        assert.equal(S.knownHas("series", 6), null, "S2 miss does not suppress S3");
        hold = true;
        await check(7, false, [1]);
        assert.equal(store.stremioHas["s7~720"][2], 1, "deferred, not a full-day miss");
        assert.ok(!store.stremioHas["s7~720"][6], "no unchecked season recorded");
        assert.equal(S.knownHas("series", 7), false, "respect the cooldown on redraw");
    }
}

/* ---------- a dubbed IPTV copy opens as the show it is, so its sources can be looked for ---------- */
async function dubs() {
    const show = (id, name, orig, lang, year) => ({ id, name, original_name: orig, original_language: lang, first_air_date: year + "-01-22", vote_count: 90, external_ids: { imdb_id: "tt" + id }, seasons: [{ season_number: 1, air_date: year + "-01-22" }, { season_number: 2, air_date: "2026-12-07" }] });
    const all = [show(64840, "Signal", "시그널", "ko", 2016), show(5, "Bigg Boss", "Bigg Boss", "ta", 2017)];
    async function look(name, cat, year, tmdbId, saved) {
        const idb = {}, kept = {};
        const TV = { t: s => s, lang: "en", locale: "en-US", load: (k, d) => k === "tmdbKey" ? "k" : d, save: noop, log: noop, debounce: f => f,
            idb: { get: async k => { kept.key = k; return saved; }, set: async (k, v) => { idb[k] = plain(v); } }, vodBudget: { wait: () => 0, note: noop, reserve: () => 0 }, data: { catOf: () => ({ name: cat, raw: cat }) },
            fetchJSON: async u => {
                if (/cinemeta/.test(u)) return {};
                const q = /query=([^&]+)/.exec(u), one = /\/tv\/(\d+)\?/.exec(u);
                return q ? { results: all.filter(x => x.name === decodeURIComponent(q[1])) } : all.find(x => x.id === +one[1]);
            } };
        const c = { TV, console, setTimeout, clearTimeout, Promise, Map, WeakMap }; c.window = c; vm.createContext(c);
        vm.runInContext(src("smart.js"), c); vm.runInContext(src("meta.js"), c);
        const m = await TV.meta.lookup({ kind: "series", name, title: name, year }, tmdbId);
        return { id: m && m.tmdbId, kept: Object.values(idb).pop() };
    }
    assert.equal((await look("Signal", "Hindi Dubbed Series", 2016, 64840)).id, 64840, "the provider's id");
    const found = await look("Signal", "Hindi Dubbed Series", 2016, 0);
    assert.equal(found.id, 64840, "by name");
    assert.equal((await look("Signal", "Hindi Dubbed Series", 2016, 0, found.kept)).id, 64840, "kept");
    assert.equal((await look("Signal", "Hindi Dubbed Series", 2016, 0, { none: true, at: Date.now() })).id, 64840, "an old 'not found' is asked again");
    for (const n of ["Signal Hindi Dubbed", "Signal - Hindi", "Hindi: Signal", "Signal (Hindi)", "Signal S01 Hindi"]) assert.equal((await look(n, "Web Series", 0, 0)).id, 64840, n);
    assert.equal((await look("Signal", "Hindi Series", 2024, 0)).id, null, "another year is another show");
    assert.equal((await look("Signal", "Hindi Series", 2026, 0)).id, 64840, "the year of its second season");
    assert.equal((await look("Signal", "Hindi Series", 2026, 64840)).id, 64840, "the same with the provider's id");
    assert.equal((await look("Bigg Boss", "Telugu Series", 2017, 5)).id, null, "Indian languages stay apart");
}
(async () => { await streams(); await addons(); await dubs(); console.log("OK later seasons"); process.exit(0); })().catch(e => { console.error(e); process.exit(1); });
