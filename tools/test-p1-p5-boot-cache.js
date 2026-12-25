// Tests P1 (boot.js ordered parallel packaged boot + OTA sequential preservation + opt-in TV.preconnect),
// P5a (stremio.js versioned IDB cache hydration, reset-during-load safety, durable retirement & fallback),
// and P3 (scoped will-change in tv2.css).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const bootSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "boot.js"), "utf8");
const coreSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "core.js"), "utf8");
const stremioSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "stremio.js"), "utf8");
const tv2Css = fs.readFileSync(path.join(__dirname, "..", "app", "css", "tv2.css"), "utf8");

// ---------- P1a: boot.js packaged ordered parallel vs OTA sequential ----------
function testBoot() {
    // 1. Packaged boot (!useBundle) -> async=false set BEFORE appendChild, all scripts inserted in exact order
    const appended = [];
    const doc1 = {
        createElement(tag) {
            const el = { tagName: tag.toUpperCase(), async: true, src: "", text: "" };
            return el;
        },
        body: {
            appendChild(el) {
                appended.push({ src: el.src, async: el.async, text: el.text });
            }
        },
        querySelectorAll: () => []
    };
    const scripts = ["js/lang-fr.js", "js/lang-es.js", "js/i18n.js", "js/keys.local.js", "js/core.js", "js/app.js"];
    const win1 = {
        TV_BUILD: { version: "1.5.0.106", scripts, styles: [] },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        navigator: { language: "en-US" },
        addEventListener: () => {},
        location: { reload: () => {} }
    };
    vm.runInNewContext(bootSrc, { window: win1, document: doc1, setTimeout: () => 0, console });
    assert.equal(win1.TV_UPDATE.parallelBoot, true, "packaged boot uses ordered parallel async=false");
    assert.deepEqual(appended.map(x => x.src), ["js/i18n.js", "js/keys.local.js", "js/core.js", "js/app.js"], "exact manifest order with unused lang-* skipped");
    assert.ok(appended.every(x => x.async === false), "every packaged script has async=false before appendChild");

    // 2. OTA bundle (useBundle=true) -> sequential loader; inline code NEVER runs ahead of local keys.local.js
    const otaLog = [];
    let pendingOnload = null;
    const doc2 = {
        createElement(tag) { return { tagName: tag.toUpperCase(), async: true, src: "", text: "", onload: null, onerror: null }; },
        body: {
            firstChild: null,
            appendChild(el) {
                if (el.src) {
                    otaLog.push("ext:" + el.src);
                    pendingOnload = el.onload;
                } else {
                    otaLog.push("inline:" + el.text.split("\n")[0]);
                }
            }
        },
        head: { appendChild: () => {} },
        getElementById: () => null,
        querySelectorAll: () => []
    };
    const bundle = {
        version: "1.5.0.107",
        loader: 1,
        scripts: ["js/keys.local.js", "js/core.js", "js/app.js"],
        files: { "js/core.js": "/*core*/", "js/app.js": "/*app*/" }
    };
    let watchdogMs = 0;
    const win2 = {
        APLAndroid: {},
        TV_BUILD: { version: "1.5.0.106", scripts: [], styles: [] },
        localStorage: { getItem: (k) => (k === "apltv.bundle" ? JSON.stringify(bundle) : null), setItem: () => {}, removeItem: () => {} },
        navigator: { language: "en-US" },
        addEventListener: () => {},
        location: { reload: () => {} }
    };
    vm.runInNewContext(bootSrc, { window: win2, document: doc2, setTimeout: (fn, ms) => { watchdogMs = ms; return 1; }, console });
    assert.equal(win2.TV_UPDATE.parallelBoot, false, "OTA bundle uses sequential loader");
    assert.equal(watchdogMs, 20000, "20-second OTA startup watchdog preserved");
    assert.deepEqual(otaLog, ["ext:js/keys.local.js"], "inline OTA scripts wait for local keys.local.js");
    pendingOnload();
    assert.deepEqual(otaLog, ["ext:js/keys.local.js", "inline:/*core*/", "inline:/*app*/"], "inline scripts run strictly after keys.local.js");

    console.log("OK   P1a boot.js ordered parallel packaged load + OTA sequential & watchdog preservation");
}

// ---------- P1b: Opt-in TV.preconnect ----------
function testPreconnect() {
    const startIdx = coreSrc.indexOf("    var preconnected = Object.create(null);");
    const endIdx = coreSrc.indexOf("    var mem = {};", startIdx);
    assert.ok(startIdx > 0 && endIdx > startIdx);
    const links = [];
    const ctx = {
        TV: {},
        global: {
            document: {
                head: { appendChild: (el) => links.push(el) },
                createElement: (tag) => ({ tagName: tag.toUpperCase() })
            }
        }
    };
    ctx.document = ctx.global.document;
    vm.runInNewContext(coreSrc.slice(startIdx, endIdx), ctx);

    assert.equal(ctx.TV.preconnect("https://api.themoviedb.org/3/movie"), true);
    assert.equal(ctx.TV.preconnect("https://api.themoviedb.org/3/tv"), false, "deduplicates same origin");
    assert.equal(ctx.TV.preconnect("ftp://invalid"), false, "rejects non-http(s)");
    assert.equal(links.length, 1);
    assert.equal(links[0].rel, "preconnect");
    assert.equal(links[0].href, "https://api.themoviedb.org");
    assert.equal(links[0].crossOrigin, "anonymous");
    console.log("OK   P1b opt-in TV.preconnect deduplication and origin normalization");
}

// ---------- P5a: Stremio IDB cache migration, reset safety & durable retirement ----------
async function testStremioIdbCache() {
    function makeStremioEnv({ lsInit = {}, idbInit = {}, idbSetResult = true, deferIdbGet = false } = {}) {
        const ls = Object.assign({}, lsInit);
        const idb = Object.assign({}, idbInit);
        const pendingGets = [];
        const TV = {
            load: (k, d) => (Object.prototype.hasOwnProperty.call(ls, k) ? JSON.parse(ls[k]) : d),
            save: (k, v) => { ls[k] = JSON.stringify(v); },
            drop: (k) => { delete ls[k]; },
            t: (s) => s,
            log: () => {},
            toast: () => {},
            debounce: (fn) => fn,
            smart: { title: (s) => ({ title: s, year: 0 }), fold: (s) => s },
            data: { sources: () => [], onChange: () => {}, catalog: () => ({ movies: { items: [] }, series: { items: [] } }) },
            profiles: { onChange: () => {}, active: () => ({ id: "p1" }) },
            idb: {
                get: (k) => {
                    const val = Object.prototype.hasOwnProperty.call(idb, k) ? JSON.parse(JSON.stringify(idb[k])) : null;
                    if (!deferIdbGet) return Promise.resolve(val);
                    return new Promise((resolve) => pendingGets.push(() => resolve(val)));
                },
                set: (k, v) => {
                    if (idbSetResult === true || idbSetResult === "memory") idb[k] = JSON.parse(JSON.stringify(v));
                    return Promise.resolve(idbSetResult);
                }
            }
        };
        const win = { TV };
        const patched = stremioSrc.replace(/\}\)\(window\);\s*$/, "\nTV._p5 = { getHas: function(){return has;}, getImdbs: function(){return imdbs;}, persistCaches: persistCaches };\n})(window);");
        vm.runInNewContext(patched, { window: win, TV, setTimeout, clearTimeout, console, document: { body: null } });
        return { TV: win.TV, p5: win.TV._p5, ls, idb, flushGets: () => { while (pendingGets.length) pendingGets.shift()(); } };
    }

    // 1. Durable IDB write retires legacy localStorage keys; non-durable ("memory"/false) preserves localStorage fallback
    {
        const now = Date.now();
        const e1 = makeStremioEnv({
            lsInit: { stremioHas: JSON.stringify({ m1: [1, now] }), stremioImdb: JSON.stringify({ m1: "tt0000001" }), stremioHasV: "11" },
            idbSetResult: true
        });
        const ok = await e1.p5.persistCaches(true);
        assert.equal(ok, true);
        assert.equal(e1.ls.stremioHas, undefined, "legacy stremioHas retired after durable IDB write");
        assert.equal(e1.ls.stremioImdb, undefined, "legacy stremioImdb retired after durable IDB write");
        assert.equal(e1.idb["stremio:has:v1"].data.m1[0], 1);
        assert.equal(e1.idb["stremio:imdb:v1"].data.m1, "tt0000001");

        const e2 = makeStremioEnv({
            lsInit: { stremioHas: JSON.stringify({ m1: [1, now] }), stremioHasV: "11" },
            idbSetResult: "memory"
        });
        const ok2 = await e2.p5.persistCaches(true);
        assert.equal(ok2, false, "memory-only IDB is not treated as durable retirement");
        assert.ok(e2.ls.stremioHas, "localStorage fallback kept when IDB is memory-only");
    }

    // 2. clearHas(false) during pending IDB hydration NEVER resurrects old entries (even if clearMisses follows!)
    {
        const now = Date.now();
        const e = makeStremioEnv({
            lsInit: { stremioHasV: "11" },
            idbInit: { "stremio:has:v1": { v: 11, data: { mOldHit: [1, now], mOldMiss: [0, now] } } },
            deferIdbGet: true
        });
        e.TV.stremio.clearHas(false);
        e.TV.stremio.clearMisses();
        e.flushGets();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(e.p5.getHas().mOldHit, undefined, "clearHas(false) prevents IDB hydration from resurrecting old hits");
        assert.equal(e.p5.getHas().mOldMiss, undefined, "clearHas(false) prevents IDB hydration from resurrecting old misses");
    }

    // 3. clearMisses() during pending IDB hydration merges only verified hits and drops misses
    {
        const now = Date.now();
        const e = makeStremioEnv({
            lsInit: { stremioHasV: "11" },
            idbInit: { "stremio:has:v1": { v: 11, data: { mHit: [1, now], mMiss: [0, now] } } },
            deferIdbGet: true
        });
        e.TV.stremio.clearMisses();
        e.flushGets();
        await new Promise((r) => setTimeout(r, 20));
        assert.ok(e.p5.getHas().mHit && e.p5.getHas().mHit[0] === 1, "clearMisses keeps verified hit from IDB");
        assert.equal(e.p5.getHas().mMiss, undefined, "clearMisses drops stale miss from IDB");
    }

    console.log("OK   P5a Stremio versioned IDB cache migration, reset-during-load safety & durable retirement");
}

// ---------- P3: Scoped will-change ----------
function testP3Css() {
    assert.ok(!tv2Css.includes(".row.is-active .card { will-change: transform; }"), "broad active-row card will-change removed");
    assert.ok(tv2Css.includes(".row.is-active .card.is-focused, .row.is-active .card.is-wave { will-change: transform; }"), "will-change scoped to focused and wave cards");
    console.log("OK   P3 scoped card will-change verified in tv2.css");
}

(async () => {
    testBoot();
    testPreconnect();
    await testStremioIdbCache();
    testP3Css();
    console.log("ALL P1, P3 & P5a PERFORMANCE TESTS PASS");
})().catch((e) => {
    console.error(e);
    process.exit(1);
});
