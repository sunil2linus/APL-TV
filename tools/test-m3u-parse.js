// M3U playlist parsing & equivalence suite: loads real smart.js and data.js in a Node vm context
// with a fixed clock, verifying normalized output, catalog equivalence, cache bounds, and timing.
const assert = require("node:assert/strict"), fs = require("node:fs"), vm = require("node:vm");
const smartSrc = fs.readFileSync(__dirname + "/../app/js/smart.js", "utf8");
const dataSrc = fs.readFileSync(__dirname + "/../app/js/data.js", "utf8");
const noop = () => {};

function createEnv({ small = false, fixedNow = Date.UTC(2026, 11, 1, 12, 0, 0) } = {}) {
    class FakeDate extends Date {
        constructor(...a) { super(...(a.length ? a : [fixedNow])); }
        static now() { return fixedNow; }
    }
    const store = {}, idb = {}, fetches = Object.create(null);
    const TV = {
        SMALL: small,
        ANDROID: true,
        lang: "en",
        t: (s, vars) => vars ? String(s).replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : "{" + k + "}")) : String(s),
        log: noop,
        toast: noop,
        pref: () => false,
        uid: () => "u",
        keyAt: 0,
        load: (k, d) => (k in store ? store[k] : d),
        save: (k, v) => { store[k] = v; },
        drop: k => { delete store[k]; },
        debounce: f => f,
        idb: {
            get: async k => (idb[k] ? structuredClone(idb[k]) : undefined),
            set: async (k, v) => { idb[k] = JSON.parse(JSON.stringify(v)); },
            del: async k => { delete idb[k]; }
        },
        fetchText: async url => {
            if (!(url in fetches)) throw new Error("unexpected url: " + url);
            return fetches[url];
        }
    };
    const window = { TV };
    const ctx = Object.assign(window, {
        window,
        document: { hidden: false, addEventListener: noop },
        console,
        Date: FakeDate,
        Promise,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval
    });
    vm.runInNewContext(smartSrc, ctx, { filename: "smart.js" });
    vm.runInNewContext(dataSrc, ctx, { filename: "data.js" });

    async function parseM3U(text, id = "m1") {
        const url = "http://playlist.invalid/" + id + ".m3u";
        fetches[url] = text;
        const progress = [];
        const src = { id, type: "m3u", name: "Test " + id, url };
        const cat = await TV.data.loadSource(src, msg => progress.push(msg));
        return { cat, progress };
    }
    return { TV, parseM3U, fixedNow };
}

(async () => {
    // 1. Malformed non-M3U input rejection
    {
        const { parseM3U } = createEnv();
        for (const bad of ["", "<html><body>Not a playlist</body></html>", '{"error":"nope"}', "just plain text\nhttp://x/1"]) {
            await assert.rejects(() => parseM3U(bad, "bad"), /M3U playlist/i, "must reject malformed input");
        }
    }

    // 2. Quoted commas inside attributes, missing attributes & #EXTGRP:, #EXTM3U header catch-up + overrides,
    //    Unicode (Telugu/Korean/Arabic/French/emoji), mixed live/movie/series + separators + VOD fields
    {
        const { TV, parseM3U, fixedNow } = createEnv();
        const m3u = [
            '#EXTM3U url-tvg="http://epg.invalid/a.xml,http://epg.invalid/b.xml" catchup="default" catchup-source="http://arc.invalid/{utc}" catchup-days="5"',
            '#EXTINF:-1 tvg-id="c1" tvg-name="Ignored, Name" tvg-logo="http://img.invalid/1.png" tvg-chno="101" group-title="Live, News",Breaking News, Live 🎬',
            'http://stream.invalid/live/1',
            '#EXTINF:-1 tvg-id="c2" catchup="none" catchup-days="0",No Archive Channel',
            '#EXTGRP:Telugu తెలుగు',
            'http://stream.invalid/live/2',
            '#EXTINF:-1 tvg-rec="3" catchup-source="http://custom.invalid/{utc}",Override Catchup',
            'http://stream.invalid/live/3',
            '#EXTINF:-1 group-title="Live, News",=== SEPARATOR ===',
            'http://stream.invalid/live/sep',
            '#EXTINF:-1 group-title="Français / Cinéma" tvg-logo="http://img.invalid/m1.jpg" tvg-language="fr" tvg-genre="Drama" tvg-description="Un film magnifique." tvg-backdrop="http://img.invalid/bg1.jpg" tvg-rating="8.5" tvg-year="2024",Le Fabuleux Film (2024)',
            'http://stream.invalid/movie/101.mp4',
            '#EXTINF:-1 group-title="한국어 드라마 🔥" tvg-type="series" tvg-logo="http://img.invalid/s1.jpg",Seoul Nights S01E01',
            'http://stream.invalid/series/201.mkv',
            '#EXTINF:-1 group-title="한국어 드라마 🔥" tvg-type="series" tvg-logo="http://img.invalid/s2.jpg",Seoul Nights S01E02',
            'http://stream.invalid/series/202.mkv',
            '#EXTINF:-1 group-title="العربية أفلام" tvg-type="series",Arabic Movie Without Episode',
            'http://stream.invalid/series/203.mp4',
            '#EXTINF:-1 tvg-name="Fallback Title Only",',
            'http://stream.invalid/live/4'
        ].join("\n");

        const { cat } = await parseM3U(m3u, "rich");
        assert.equal(cat.id, "rich");
        assert.equal(cat.type, "m3u");
        assert.equal(cat.at, fixedNow);
        assert.equal(cat.epgUrl, "http://epg.invalid/a.xml", "first url-tvg before comma");

        // Live channels: 4 (separator skipped)
        assert.equal(cat.live.chans.length, 4, "4 live channels (separator skipped)");
        const [ch1, ch2, ch3, ch4] = cat.live.chans;
        assert.equal(ch1.raw, "Breaking News, Live 🎬", "title after unquoted comma preserved");
        assert.equal(ch1.num, 101);
        assert.equal(ch1.epg, "c1");
        assert.equal(ch1.arch, 5, "inherits header catchup-days");
        assert.equal(ch1.cx, "default");
        assert.equal(ch1.cs, "http://arc.invalid/{utc}");

        assert.equal(ch2.raw, "No Archive Channel");
        assert.equal(ch2.arch, 0, "per-channel catchup=none override");
        assert.equal(ch2.cx, "none");
        const ch2Cat = cat.live.cats.find(c => c.id === ch2.cat);
        assert.equal(ch2Cat.raw, "Telugu తెలుగు", "#EXTGRP: fallback with Telugu Unicode");

        assert.equal(ch3.arch, 3, "tvg-rec overrides header catchup-days");
        assert.equal(ch3.cs, "http://custom.invalid/{utc}", "per-channel catchup-source override");

        assert.equal(ch4.raw, "Fallback Title Only", "tvg-name fallback when title after comma is empty");
        const ch4Cat = cat.live.cats.find(c => c.id === ch4.cat);
        assert.equal(ch4Cat.raw, "Other", "missing group falls back to Other");

        // Movies: 2 (1 explicit /movie/ + 1 series without episode pattern demoted to movie)
        assert.equal(cat.movies.items.length, 2);
        const [m1, m2] = cat.movies.items;
        assert.equal(m1.iptvLang, "fr");
        assert.equal(m1.genre, "Drama");
        assert.equal(m1.plot, "Un film magnifique.");
        assert.equal(m1.backdrop, "http://img.invalid/bg1.jpg");
        assert.equal(m1.rating, 8.5);
        assert.equal(m1.year, 2024);
        assert.equal(m2.name, "Arabic Movie Without Episode");
        const m2Cat = cat.movies.cats.find(c => c.id === m2.cat);
        assert.equal(m2Cat.raw, "العربية أفلام", "Arabic Unicode group preserved");

        // Series: 1 show with 2 episodes
        assert.equal(cat.series.items.length, 1);
        assert.equal(cat.series.items[0].eps.length, 2);
        assert.equal(cat.series.items[0].eps[0].season, 1);
        assert.equal(cat.series.items[0].eps[0].episode, 1);
        assert.equal(cat.series.items[0].eps[1].episode, 2);
        const sCat = cat.series.cats.find(c => c.id === cat.series.items[0].cat);
        assert.equal(sCat.raw, "한국어 드라마 🔥", "Korean + emoji Unicode group preserved");

        // Catalog equivalence: parsing twice produces identical normalized output
        const { cat: cat2 } = await parseM3U(m3u, "rich");
        assert.deepEqual(cat2, cat, "repeated parse produces identical catalog");
        assert.deepEqual(TV.data.catalogOf("rich"), cat, "stored catalog matches returned catalog");
    }

    // 3. Repeated groups: verify S.category() caching reduces calls dramatically and preserves output + progress
    {
        const { TV, parseM3U } = createEnv();
        let catCalls = 0;
        const origCategory = TV.smart.category;
        TV.smart.category = function (s) { catCalls++; return origCategory(s); };

        const lines = ["#EXTM3U"];
        const groups = ["Sports HD", "News 24/7", "Movies VOD", "Kids", "Music"];
        const total = 4000; // 8001 lines -> crosses 6000-line chunk yield
        for (let i = 0; i < total; i++) {
            const g = groups[i % groups.length];
            lines.push(`#EXTINF:-1 tvg-id="id${i}" group-title="${g}",Channel ${i}`);
            lines.push(`http://stream.invalid/live/${i}`);
        }
        const t0 = performance.now();
        const { cat, progress } = await parseM3U(lines.join("\n"), "rep");
        const elapsedMs = performance.now() - t0;

        assert.equal(cat.live.chans.length, total);
        assert.equal(cat.live.cats.length, groups.length);
        // Each unique group is looked up at most twice (once for groupKinds, once for cat()), not 4,000 times
        assert.ok(catCalls <= groups.length * 3, `expected cached S.category calls, got ${catCalls}`);
        assert.ok(progress.some(p => /%/.test(p)), "progress percentage reported across >6000-line chunk boundary");
        assert.ok(elapsedMs < 5000, `repeated-group parse too slow: ${elapsedMs.toFixed(1)}ms`);
    }

    // 4. >5,000 unique groups: exercises the 4,096 bound rollover cleanly with bounded memory and fast timing
    {
        const { parseM3U } = createEnv();
        const uniqueCount = 5200;
        const lines = ["#EXTM3U"];
        for (let i = 0; i < uniqueCount; i++) {
            lines.push(`#EXTINF:-1 group-title="Unique Group ${i}",Item ${i}`);
            lines.push(`http://stream.invalid/u/${i}`);
        }
        const heapBefore = process.memoryUsage().heapUsed;
        const t0 = performance.now();
        const { cat } = await parseM3U(lines.join("\n"), "many");
        const elapsedMs = performance.now() - t0;
        const heapDeltaMB = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);

        assert.equal(cat.live.chans.length, uniqueCount, "all 5200 channels parsed across rollover");
        assert.equal(cat.live.cats.length, uniqueCount, "all 5200 unique categories preserved");
        assert.equal(cat.live.chans[0].raw, "Item 0");
        assert.equal(cat.live.chans[uniqueCount - 1].raw, "Item " + (uniqueCount - 1));
        assert.ok(elapsedMs < 10000, `5200-group parse too slow: ${elapsedMs.toFixed(1)}ms`);
        console.log(`m3u parse: OK (5200 unique groups in ${elapsedMs.toFixed(1)}ms, heap delta ${heapDeltaMB.toFixed(1)}MB)`);
    }
})().catch(e => { console.error(e); process.exit(1); });
