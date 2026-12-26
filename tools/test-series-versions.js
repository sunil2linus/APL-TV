// Tests real detail.js across all 7 independent combinations of IPTV, Stremio, and On-Device Scrapers for Series.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const detailSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "detail.js"), "utf8");

function makeEl(tag, cls, html) {
    const classes = new Set((cls || "").split(/\s+/).filter(Boolean));
    const node = {
        tagName: String(tag || "div").toUpperCase(),
        _className: cls || "",
        get className() { return Array.from(classes).join(" "); },
        set className(v) { classes.clear(); String(v || "").split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); },
        classList: {
            add(...a) { a.forEach(c => classes.add(c)); },
            remove(...a) { a.forEach(c => classes.delete(c)); },
            toggle(c, on) { if (on === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); } else if (on) classes.add(c); else classes.delete(c); },
            contains(c) { return classes.has(c); }
        },
        style: {},
        attrs: {},
        listeners: Object.create(null),
        addEventListener(type, fn) {
            (this.listeners[type] ||= []).push(fn);
        },
        dispatchEvent(event) {
            for (const fn of this.listeners[event.type] || []) fn.call(this, event);
            return !event.defaultPrevented;
        },
        childNodes: [],
        get firstChild() { return this.childNodes[0] || null; },
        get firstElementChild() { return this.childNodes[0] || null; },
        get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; },
        _innerHTML: html || "",
        get innerHTML() { return this._innerHTML; },
        set innerHTML(v) {
            this._innerHTML = String(v || "");
            this.childNodes = [];
            if (this._innerHTML.includes("btn__vcnt")) {
                const m = this._innerHTML.match(/class='btn__vcnt'>([^<]*)</);
                const cnt = makeEl("span", "btn__vcnt", "");
                cnt.textContent = m ? m[1] : "";
                this.childNodes.push(cnt);
            }
        },
        textContent: "",
        offsetWidth: 100,
        offsetHeight: 40,
        offsetLeft: 0,
        offsetTop: 0,
        scrollWidth: 100,
        parentNode: null,
        setAttribute(k, v) { this.attrs[k] = v; },
        appendChild(c) {
            if (!c) return c;
            if (c.parentNode) c.parentNode.removeChild(c);
            c.parentNode = this;
            this.childNodes.push(c);
            return c;
        },
        insertBefore(c, ref) {
            if (!c) return c;
            if (c.parentNode) c.parentNode.removeChild(c);
            c.parentNode = this;
            const i = ref ? this.childNodes.indexOf(ref) : -1;
            if (i >= 0) this.childNodes.splice(i, 0, c);
            else this.childNodes.push(c);
            return c;
        },
        removeChild(c) {
            const i = this.childNodes.indexOf(c);
            if (i >= 0) { this.childNodes.splice(i, 1); c.parentNode = null; }
            return c;
        },
        replaceChild(n, o) {
            const i = this.childNodes.indexOf(o);
            if (i >= 0) { this.childNodes[i] = n; n.parentNode = this; o.parentNode = null; }
            return o;
        },
        querySelector(sel) {
            if (sel === ".btn__vcnt") {
                for (const c of this.childNodes) {
                    if (c.classList && c.classList.contains("btn__vcnt")) return c;
                }
            }
            return null;
        },
        querySelectorAll() { return []; }
    };
    if (html) node.innerHTML = html;
    return node;
}

function createHarness(cfg) {
    const store = {};
    const menus = [];
    const played = [];
    const toasts = [];
    const versionCalls = [];
    const detailRoot = makeEl("div", "detail");
    let lastBtnNav = null;

    const TV = {
        lang: "en",
        KEY: { UP: 38, DOWN: 40, LEFT: 37, RIGHT: 39 },
        $: () => detailRoot,
        el: makeEl,
        esc: s => String(s || ""),
        t: (s, vars) => String(s || "").replace(/\{(\w+)\}/g, (_, k) => (vars && vars[k] !== undefined ? vars[k] : "")),
        icon: () => "",
        sized: u => u || "",
        cssUrl: u => u ? "url(" + u + ")" : "",
        runtime: m => m + "m",
        log: () => {},
        toast: m => toasts.push(m),
        menu: (title, items) => menus.push({ title, items }),
        alert: () => {},
        pushNav: () => {},
        popNav: () => {},
        isBack: () => false,
        later: fn => fn(),
        sound: { tick: () => {}, edge: () => {} },
        load: (k, d) => (k in store ? store[k] : d),
        save: (k, v) => { store[k] = v; },
        pref: k => (k === "preferredQuality" ? (cfg.preferredQuality || "highest") : null),
        smart: { title: s => ({ title: String(s || "").replace(/\s*\(\d{4}\)\s*$/, ""), year: 2021 }) },
        Nav: function (opts) {
            this.tiles = [];
            this.index = 0;
            this.setTiles = (t, i) => { this.tiles = t; this.index = i || 0; };
            this.refocus = () => {};
            this.blur = () => {};
            this.ok = () => { if (this.tiles[this.index]) opts.onSelect(this.index); };
            this.key = () => {};
            this.selectByAct = act => {
                const idx = this.tiles.findIndex(x => x._act === act);
                assert.ok(idx >= 0, "button not found: " + act + " in " + JSON.stringify(this.tiles.map(x => x._act)));
                opts.onSelect(idx);
            };
            lastBtnNav = this;
        },
        Strip: function (opts) {
            this.root = makeEl("div", "strip");
            this.items = opts.items || [];
            this.cards = [];
            this.index = 0;
            this.setActive = () => {};
            this.focus = () => {};
            this.build = () => {};
            this.current = () => this.items[this.index];
        },
        card: { poster: () => makeEl("div", "card"), differs: () => false, rebind: () => {} },
        taste: { enrich: () => false, liked: () => false, disliked: () => false, toggle: () => true, toggleDislike: () => false },
        meta: {
            enabled: () => cfg.tmdbEnabled !== false,
            known: () => null,
            onRating: () => {},
            lookup: () => Promise.resolve(cfg.meta !== undefined ? cfg.meta : {
                tmdbId: 110356, title: "My Name", original: "\uB9C8\uC774 \uB124\uC784", olang: "ko",
                year: 2021, imdbId: "tt12940504", overview: "Plot"
            }),
            certs: () => Promise.resolve(null),
            certBadge: () => "",
            collection: () => Promise.resolve([]),
            similar: () => Promise.resolve([]),
            extras: () => Promise.resolve({}),
            season: () => Promise.resolve(null)
        },
        data: {
            sources: () => cfg.sources || [],
            sourceOf: it => (cfg.sources || []).find(s => s.id === it.src) || null,
            catOf: it => ({ tag: it._tag || "", name: it._catName || it.name }),
            resumeOf: () => null,
            watched: () => false,
            inMyList: () => false,
            toggleMyList: () => true,
            preferVersion: () => {},
            versionKey: it => it.id,
            isHidden: () => false,
            onChange: () => {},
            vodUrl: (it, ep) => "http://iptv.example/" + it.id + "/" + (ep ? ep.id : "movie"),
            vodInfo: () => Promise.resolve({ info: {} }),
            seriesInfo: () => Promise.resolve({
                seasons: { 1: cfg.episodes || [{ id: "ep1", season: 1, episode: 1, title: "Episode 1", url: cfg.stremioEpUrl || "" }] },
                info: {}
            }),
            findTitles: () => []
        },
        osd: { vod: o => played.push(o) },
        stremio: {
            hasNativeDebrid: () => !!cfg.hasNative,
            hasStremioAccount: () => !!cfg.hasStremio,
            account: () => {
                if (cfg.hasStremio) return { id: "st1", type: "stremio", name: "Stremio", addons: [{ url: "https://aio.example" }] };
                if (cfg.hasNative) return { id: "aura-debrid", type: "stremio", name: "Aura Scrapers", addons: [] };
                return null;
            },
            urlFor: (type, id) => {
                const a = TV.stremio.account();
                return a ? "stremio:" + a.id + ":" + type + ":" + encodeURIComponent(id) : "";
            },
            episodes: () => Promise.resolve([]),
            rememberTitle: () => {},
            rememberTmdb: () => {},
            cinemetaFind: () => Promise.resolve(cfg.cinemetaImdb || ""),
            versions: (url, onPart) => {
                versionCalls.push(url);
                const r = { playable: cfg.streams || [], others: [], any: (cfg.streams || []).length > 0 };
                if (onPart) onPart(r);
                return Promise.resolve(r);
            },
            prefers: () => false,
            chosen: () => "",
            choose: () => {},
            forget: () => {},
            isPick: () => false
        }
    };

    const windowObj = { TV };
    const ctx = {
        window: windowObj,
        TV,
        document: { body: makeEl("body"), createElement: makeEl },
        Image: function () {},
        requestAnimationFrame: fn => { setImmediate(fn); return 1; },
        setTimeout: (fn) => { setImmediate(fn); return 1; },
        clearTimeout: () => {},
        console
    };
    vm.runInNewContext(detailSrc, ctx);
    return {
        detail: windowObj.TV.detail,
        get nav() { return lastBtnNav; },
        menus,
        played,
        toasts,
        versionCalls
    };
}

const native4k = { link: "debrid://tb/hash1?s=1&e=1", addon: "Aura Scrapers", label: "4K \u00b7 DV/HDR \u00b7 \uD83C\uDDF0\uD83C\uDDF7 KO \u00b7 7.5 GB \u00b7 [TB\u26A1] Torrentio", score: 130, s: { name: "[TB\u26A1] Torrentio" } };
const aio4k = { link: "https://aiostreams.example/1", addon: "AIOStreams | ElfHosted", label: "4K \u00b7 DV/HDR \u00b7 \uD83C\uDDF0\uD83C\uDDF7 KO \u00b7 EN Sub \u2713 \u00b7 12.4 GB \u00b7 [TB\u26A1] MediaFusion", score: 132, s: { name: "[TB\u26A1] MediaFusion" } };

function makeIptvSeries(multi) {
    const v1 = { id: "iptv1", src: "p1", kind: "series", name: "My Name (2021) FHD", _catName: "EN Netflix" };
    if (!multi) return v1;
    const v2 = { id: "iptv2", src: "p1", kind: "series", name: "My Name (2021) HD", _catName: "KR Drama" };
    v1.versions = [v1, v2];
    v2.versions = [v1, v2];
    return v1;
}

const srcBadges = menu => Array.from(menu.items.map(x => (x.badges && x.badges[0] && x.badges[0].text) || ""));
const resBadges = menu => Array.from(menu.items.map(x => {
    const r = (x.badges || []).find(b => b.kind === "res");
    return r ? r.text : "";
}));

const flush = () => new Promise(r => setImmediate(r)).then(() => new Promise(r => setImmediate(r)));

(async () => {
    // 1. IPTV + Stremio + On-Device Scrapers on Series with 2 IPTV copies: flat highest-to-lowest quality with OD/IO/IPTV badges
    {
        const h = createHarness({
            sources: [{ id: "p1", type: "xtream", name: "My IPTV" }],
            hasStremio: true,
            hasNative: true,
            streams: [native4k, aio4k]
        });
        h.detail.open(makeIptvSeries(true));
        await flush();
        assert.equal(h.versionCalls.length, 1, "Series prefetches Stremio/scraper episode versions on open");
        assert.equal(h.versionCalls[0], "stremio:st1:series:tt12940504%3A1%3A1");
        assert.equal(h.nav.tiles.filter(t => t._act === "versions").length, 1, "Exactly one Versions button");
        h.nav.selectByAct("versions");
        await flush();
        assert.equal(h.menus.length, 1);
        assert.equal(h.menus[0].items.filter(x => x.header).length, 0, "No source group headers");
        // Sorted purely by quality: 4K DV 12.4 GB (IO MediaFusion) -> 4K DV 7.5 GB (OD Torrentio) -> 1080p (IPTV) -> 720p (IPTV)
        assert.deepEqual(srcBadges(h.menus[0]), ["IO", "OD", "IPTV", "IPTV"]);
        assert.deepEqual(resBadges(h.menus[0]), ["4K", "4K", "1080p", "720p"]);
        assert.equal(h.menus[0].items[0].label, "[TB] MediaFusion");
        assert.equal(h.menus[0].items[1].label, "[TB] Torrentio");
        assert.equal(h.menus[0].items[0].focus, true, "Top highest-quality row must be focused by default");
        assert.equal(h.menus[0].items.filter(x => x.focus).length, 1, "Only top row should be focused");
        assert.equal(h.menus[0].items[2].check, false, "IPTV row must not be checked when 4K stream is default");
        // Pressing Play S1 E1 automatically selects the 4K DV Stremio/scraper stream over 1080p IPTV
        h.nav.selectByAct("play");
        assert.equal(h.played.length, 1);
        assert.equal(h.played[0].url, "stremio:st1:series:tt12940504%3A1%3A1");
        assert.equal(h.played[0].alts[0].label, "IPTV playlist");
    }

    // 2. IPTV ONLY (2 copies, no Stremio, no On-Device Scrapers)
    {
        const h = createHarness({
            sources: [{ id: "p1", type: "xtream", name: "My IPTV" }],
            hasStremio: false,
            hasNative: false
        });
        h.detail.open(makeIptvSeries(true));
        await flush();
        assert.equal(h.versionCalls.length, 0, "IPTV-only never calls Stremio");
        h.nav.selectByAct("versions");
        assert.equal(h.menus[0].items.filter(x => x.header).length, 0);
        assert.deepEqual(srcBadges(h.menus[0]), ["IPTV", "IPTV"]);
        assert.deepEqual(resBadges(h.menus[0]), ["1080p", "720p"]);
        h.nav.selectByAct("play");
        assert.equal(h.played[0].url, "http://iptv.example/iptv1/ep1");
    }

    // 3. Stremio ONLY (no IPTV, no On-Device Scrapers)
    {
        const h = createHarness({
            sources: [{ id: "st1", type: "stremio", name: "Stremio" }],
            hasStremio: true,
            hasNative: false,
            streams: [aio4k],
            episodes: [{ id: "tt12940504:1:1", season: 1, episode: 1, title: "Ep 1", url: "stremio:st1:series:tt12940504%3A1%3A1" }]
        });
        h.detail.open({ id: "st1|stt12940504", src: "st1", kind: "series", seriesId: "tt12940504", name: "My Name", url: "stremio:st1:series:tt12940504" });
        await flush();
        h.nav.selectByAct("versions");
        assert.equal(h.menus[0].items.filter(x => x.header).length, 0);
        assert.deepEqual(srcBadges(h.menus[0]), ["IO"]);
    }

    // 4. On-Device Scrapers ONLY (no IPTV, no Stremio)
    {
        const h = createHarness({
            sources: [],
            hasStremio: false,
            hasNative: true,
            streams: [native4k],
            episodes: [{ id: "st:tt12940504:1:1", season: 1, episode: 1, title: "Ep 1", url: "stremio:aura-debrid:series:tt12940504%3A1%3A1", fromStremio: true }]
        });
        h.detail.open({ id: "aura-debrid|stt12940504", src: "aura-debrid", kind: "series", seriesId: "tt12940504", name: "My Name", url: "stremio:aura-debrid:series:tt12940504" });
        await flush();
        h.nav.selectByAct("versions");
        assert.equal(h.menus[0].items.filter(x => x.header).length, 0);
        assert.deepEqual(srcBadges(h.menus[0]), ["OD"]);
    }

    // 5. IPTV + Stremio ONLY (no On-Device Scrapers)
    {
        const h = createHarness({
            sources: [{ id: "p1", type: "xtream", name: "My IPTV" }],
            hasStremio: true,
            hasNative: false,
            streams: [aio4k]
        });
        h.detail.open(makeIptvSeries(true));
        await flush();
        h.nav.selectByAct("versions");
        assert.equal(h.menus[0].items.filter(x => x.header).length, 0);
        assert.deepEqual(srcBadges(h.menus[0]), ["IO", "IPTV", "IPTV"]);
    }

    // 6. IPTV + On-Device Scrapers ONLY (no Stremio)
    {
        const h = createHarness({
            sources: [{ id: "p1", type: "xtream", name: "My IPTV" }],
            hasStremio: false,
            hasNative: true,
            streams: [native4k]
        });
        h.detail.open(makeIptvSeries(true));
        await flush();
        h.nav.selectByAct("versions");
        assert.equal(h.menus[0].items.filter(x => x.header).length, 0);
        assert.deepEqual(srcBadges(h.menus[0]), ["OD", "IPTV", "IPTV"]);
    }

    // 7. Stremio + On-Device Scrapers ONLY (no IPTV)
    {
        const h = createHarness({
            sources: [{ id: "st1", type: "stremio", name: "Stremio" }],
            hasStremio: true,
            hasNative: true,
            streams: [native4k, aio4k],
            episodes: [{ id: "tt12940504:1:1", season: 1, episode: 1, title: "Ep 1", url: "stremio:st1:series:tt12940504%3A1%3A1" }]
        });
        h.detail.open({ id: "st1|stt12940504", src: "st1", kind: "series", seriesId: "tt12940504", name: "My Name", url: "stremio:st1:series:tt12940504" });
        await flush();
        h.nav.selectByAct("versions");
        assert.equal(h.menus[0].items.filter(x => x.header).length, 0);
        assert.deepEqual(srcBadges(h.menus[0]), ["IO", "OD"]);
    }

    // 8. Cinemeta IMDb fallback when TMDB is unavailable (no TMDB key)
    {
        const h = createHarness({
            sources: [{ id: "p1", type: "xtream", name: "My IPTV" }],
            hasStremio: true,
            hasNative: false,
            meta: null,
            tmdbEnabled: false,
            cinemetaImdb: "tt12940504",
            streams: [aio4k]
        });
        h.detail.open(makeIptvSeries(true));
        await flush();
        assert.equal(h.versionCalls[0], "stremio:st1:series:tt12940504%3A1%3A1", "Cinemeta fallback resolves IMDb id for series");
        h.nav.selectByAct("versions");
        assert.equal(h.menus[0].items.filter(x => x.header).length, 0);
        assert.deepEqual(srcBadges(h.menus[0]), ["IO", "IPTV", "IPTV"]);
        assert.equal(h.menus[0].items[0].focus, true);
    }

    // 9. Movies: pure highest-to-lowest quality sort (res -> hdr -> uncached -> gigs -> te), top row focused even with IPTV
    {
        const s1080Te = { link: "debrid://tb/te1080", addon: "Aura Scrapers", te: 80, label: "1080p \u00b7 SDR \u00b7 4.2 GB \u00b7 [TB\u26A1] Torrentio", score: 190, s: { name: "[TB\u26A1] Torrentio" } };
        const s4kDvNoEmoji = { link: "https://mediafusion.example/1", addon: "MediaFusion", label: "4K \u00b7 DV \u00b7 24.5 GB \u00b7 MediaFusion", score: 110, s: { name: "MediaFusion", description: "[TB+] 4K DV 24.5 GB" } };
        const s4kDvSmallOd = { link: "debrid://tb/dv6", addon: "Aura Scrapers", label: "4K \u00b7 DV \u00b7 6.2 GB \u00b7 [TB\u26A1] Torrentio", score: 140, s: { name: "[TB\u26A1] Torrentio" } };
        const s4kHdr10p = { link: "https://aio.example/h10p", addon: "AIOStreams", label: "4K \u00b7 HDR10+ \u00b7 18.0 GB \u00b7 Comet", score: 120, s: { name: "Comet", description: "4K HDR10+ 18.0 GB" } };
        const s4kHdr = { link: "https://aio.example/hdr", addon: "AIOStreams", label: "4K \u00b7 HDR \u00b7 20.0 GB \u00b7 Jackettio", score: 115, s: { name: "Jackettio", description: "4K HDR 20.0 GB" } };
        const s4kSdrBig = { link: "https://aio.example/sdr", addon: "AIOStreams", label: "4K \u00b7 SDR \u00b7 14.0 GB \u00b7 MediaFusion", score: 105, s: { name: "MediaFusion", description: "4K 14.0 GB" } };
        const h = createHarness({
            sources: [{ id: "p1", type: "xtream", name: "My IPTV" }],
            hasStremio: true,
            hasNative: true,
            streams: [s1080Te, s4kSdrBig, s4kHdr, s4kDvSmallOd, s4kHdr10p, s4kDvNoEmoji]
        });
        const mv4k = { id: "mv1", src: "p1", kind: "movie", name: "Movie (2024) 4K", _catName: "EN 4K" };
        const mvHd = { id: "mv2", src: "p1", kind: "movie", name: "Movie (2024) HD", _catName: "EN Movies" };
        mv4k.versions = [mv4k, mvHd];
        mvHd.versions = [mv4k, mvHd];
        h.detail.open(mv4k);
        await flush();
        h.nav.selectByAct("versions");
        assert.equal(h.menus.length, 1);
        const items = h.menus[0].items;
        // Expected order: 4K DV 24.5 GB (IO) -> 4K DV 6.2 GB (OD) -> 4K HDR10+ 18 GB (IO) -> 4K HDR 20 GB (IO) -> 4K SDR 14 GB (IO) -> 4K IPTV (0 GB) -> 1080p Telugu (OD) -> 720p IPTV
        assert.deepEqual(Array.from(items.map(x => x.rightText || x.label)), [
            "24.5 GB", "6.2 GB", "18.0 GB", "20.0 GB", "14.0 GB", "EN 4K", "4.2 GB", "EN Movies"
        ]);
        assert.equal(items[0].focus, true, "Movie Versions must focus row 0 (highest quality) by default");
        assert.equal(items.filter(x => x.focus).length, 1, "Only row 0 may be focused");
        assert.equal(items[5].focus, undefined, "IPTV 4K row must not steal focus");
        assert.equal(items[5].check, false, "IPTV 4K row must not be checked when 4K DV stream wins");
    }

    console.log("all 9 unified quality-sorted versions & top-row focus checks passed");
})().catch(e => {
    console.error(e);
    process.exit(1);
});
