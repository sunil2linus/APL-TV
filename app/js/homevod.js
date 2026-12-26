/* ============================================================
   homevod.js: Unified dynamic Home screen for Aura TV (replaces
   home.js, telugu.js and world.js).

   User-configurable languages, display order, type (movies / series /
   both) and genres via TV.homeConfig, persisted in localStorage
   ("auraHomeConfig"). Preserves all audio, Stremio and Cinemeta hooks
   used by detail.js, osd.js and stremio.js.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, T = TV.t, D = TV.data;
    var ID = "home", API = "https://api.themoviedb.org/3";
    var CACHE = "aura_cache_v1_", TTL = 6 * 3600 * 1000, ROW_MAX = 15;

    // Prune orphaned caches from older builds so WebView localStorage stays clean
    try {
        var oldK = [];
        for (var ci = 0; ci < global.localStorage.length; ci++) {
            var ck = global.localStorage.key(ci);
            if (ck && (/^(world_cache_|telugu_cache_)/.test(ck) || (/^aura_cache_/.test(ck) && ck.indexOf(CACHE) !== 0))) {
                oldK.push(ck);
            }
        }
        oldK.forEach(function (k) { global.localStorage.removeItem(k); });
    } catch (e) {}

    var CAM = { test: function (t) { return !!(TV.stremio && TV.stremio.isCam && TV.stremio.isCam(t)); } };

    /* ---------- Configuration Catalog & Persistence ---------- */
    var LANGUAGES = [
        { code: "en", name: "English" },
        { code: "te", name: "Telugu" },
        { code: "hi", name: "Hindi" },
        { code: "ko", name: "Korean" },
        { code: "id", name: "Indonesian" },
        { code: "ta", name: "Tamil" },
        { code: "ml", name: "Malayalam" },
        { code: "kn", name: "Kannada" },
        { code: "ja", name: "Japanese" },
        { code: "th", name: "Thai" },
        { code: "es", name: "Spanish" },
        { code: "fr", name: "French" },
        { code: "de", name: "German" },
        { code: "it", name: "Italian" }
    ];
    var LANG_MAP = {};
    LANGUAGES.forEach(function (l) { LANG_MAP[l.code] = l.name; });

    var GENRES = [
        { id: 28, name: "Action", tv: "10759" },
        { id: 53, name: "Thriller", tv: "9648|80" },
        { id: 27, name: "Horror", tv: "9648|10765" },
        { id: 878, name: "Sci-Fi", tv: "10765" },
        { id: 80, name: "Crime", tv: "80" },
        { id: 9648, name: "Mystery", tv: "9648" },
        { id: 35, name: "Comedy", tv: "35" },
        { id: 18, name: "Drama", tv: "18" },
        { id: 10749, name: "Romance", tv: "10749" },
        { id: 12, name: "Adventure", tv: "10759" },
        { id: 14, name: "Fantasy", tv: "10765" },
        { id: 16, name: "Animation", tv: "16" },
        { id: 10751, name: "Family", tv: "10751" }
    ];
    var GENRE_MAP = {};
    GENRES.forEach(function (g) { GENRE_MAP[g.id] = g; });

    // Opt-in streaming services (TMDB watch providers) and curated collections/sagas.
    // Never added by default: users choose which ones to add in First-Time Setup, New Profile, or Settings.
    var SERVICES = [
        { id: 8, name: "Netflix" },
        { id: 9, name: "Prime Video", altIds: "9|119" },
        { id: 337, name: "Disney+" },
        { id: 350, name: "Apple TV+" },
        { id: 1899, name: "Max" },
        { id: 15, name: "Hulu" },
        { id: 531, name: "Paramount+" },
        { id: 386, name: "Peacock" },
        { id: 283, name: "Crunchyroll" },
        { id: 11, name: "MUBI" }
    ];
    var SERVICE_MAP = {};
    SERVICES.forEach(function (s) { SERVICE_MAP[s.id] = s; });

    var COLLECTIONS = [
        { id: "mcu", name: "Marvel Studios", company: "420" },
        { id: "dc", name: "DC Universe", company: "9993|128064" },
        { id: "starwars", name: "Star Wars", collections: [10], kids: true },
        { id: "lotr", name: "Lord of the Rings & Hobbit", collections: [119, 121938] },
        { id: "hp", name: "Harry Potter", collections: [1241], kids: true },
        { id: "bond", name: "James Bond (007)", collections: [645] },
        { id: "pixar", name: "Pixar", company: "3", kids: true },
        { id: "ghibli", name: "Studio Ghibli", company: "10342", kids: true },
        { id: "dreamworks", name: "DreamWorks Animation", company: "521", kids: true },
        { id: "a24", name: "A24", company: "41077" },
        { id: "fast", name: "Fast & Furious", collections: [9485] },
        { id: "mi", name: "Mission: Impossible", collections: [87359] },
        { id: "jurassic", name: "Jurassic Park & World", collections: [328] },
        { id: "johnwick", name: "John Wick", collections: [404609] }
    ];
    var COLLECTION_MAP = {};
    COLLECTIONS.forEach(function (c) { COLLECTION_MAP[c.id] = c; });

    function watchRegion() {
        var loc = String(TV.locale || "en-US");
        var m = /[-_]([A-Za-z]{2})$/.exec(loc);
        return m ? m[1].toUpperCase() : "US";
    }

    // Content languages, streaming services and collections are all opt-in for both adult and Kids profiles.
    var DEFAULT = { categories: [], showMyList: true, showRecommended: true };
    function kidsOn() { return !!(TV.profiles && TV.profiles.isKids()); }
    function pk(k) { return TV.profileKey ? TV.profileKey(k) : k; }

    var TRAKT_SORTS = { original: 1, popularity: 1, released: 1, imdb: 1, added: 1 };
    function traktRowLabel(c) {
        if (!c) return "Trakt List";
        var ov = String(c.nameOverride || "").trim();
        if (ov) return ov;
        var ln = String(c.listName || "").trim();
        return ln || "Trakt List";
    }
    function makeTraktRowId() {
        return "trakt_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
    }
    function cloneCat(c) {
        if (c.kind === "genre") return { kind: "genre", id: c.id, type: c.type || "both" };
        if (c.kind === "service") return { kind: "service", id: c.id, type: c.type || "both" };
        if (c.kind === "collection") return { kind: "collection", id: c.id };
        if (c.kind === "mdblist") {
            return {
                kind: "mdblist",
                rowId: String(c.rowId || ""),
                listId: String(c.listId || ""),
                listName: String(c.listName || ""),
                creator: String(c.creator || ""),
                nameOverride: String(c.nameOverride || ""),
                media: (c.media === "movies" || c.media === "series" || c.media === "both") ? c.media : "both",
                availableOnly: c.availableOnly !== false
            };
        }
        if (c.kind === "trakt") {
            return {
                kind: "trakt",
                rowId: String(c.rowId || ""),
                listId: String(c.listId || ""),
                scope: String(c.scope || "public"),
                accountId: String(c.accountId || ""),
                listName: String(c.listName || ""),
                creator: String(c.creator || ""),
                nameOverride: String(c.nameOverride || ""),
                media: (c.media === "movies" || c.media === "series" || c.media === "both") ? c.media : "both",
                sort: TRAKT_SORTS[c.sort] ? c.sort : "original",
                hideWatched: !!c.hideWatched,
                availableOnly: c.availableOnly !== false
            };
        }
        return { kind: "lang", code: c.code, type: c.type || "both", genres: (c.genres || []).slice() };
    }
    function cloneConfig(c) {
        var cats = (c.categories || DEFAULT.categories).map(cloneCat);
        return {
            categories: cats,
            languages: cats.filter(function (x) { return x.kind === "lang"; }),
            showMyList: c.showMyList !== false,
            showRecommended: c.showRecommended !== false
        };
    }

    function normalizeConfig(raw) {
        if (!raw || typeof raw !== "object") return cloneConfig(DEFAULT);
        var seenLang = {}, seenGenre = {}, seenSvc = {}, seenCol = {}, seenTrakt = {}, seenMdb = {}, cats = [];
        function addLang(l) {
            if (!l || !l.code || !LANG_MAP[l.code] || seenLang[l.code]) return;
            seenLang[l.code] = 1;
            var tp = (l.type === "movies" || l.type === "series" || l.type === "both") ? l.type : "both";
            var gs = [];
            if (Array.isArray(l.genres)) {
                var gSeen = {};
                l.genres.forEach(function (gid) {
                    var n = +gid;
                    if (GENRE_MAP[n] && !gSeen[n]) { gSeen[n] = 1; gs.push(n); }
                });
            }
            cats.push({ kind: "lang", code: l.code, type: tp, genres: gs });
        }
        function addGenre(g) {
            var gid = typeof g === "object" && g ? +g.id : +g;
            if (!GENRE_MAP[gid] || seenGenre[gid]) return;
            seenGenre[gid] = 1;
            var gtp = (g && (g.type === "movies" || g.type === "series" || g.type === "both")) ? g.type : "both";
            cats.push({ kind: "genre", id: gid, type: gtp });
        }
        function addService(s) {
            var sid = typeof s === "object" && s ? +s.id : +s;
            if (!SERVICE_MAP[sid] || seenSvc[sid]) return;
            seenSvc[sid] = 1;
            var stp = (s && (s.type === "movies" || s.type === "series" || s.type === "both")) ? s.type : "both";
            cats.push({ kind: "service", id: sid, type: stp });
        }
        function addCollection(col) {
            var cid = typeof col === "object" && col ? String(col.id || "") : String(col || "");
            if (!COLLECTION_MAP[cid] || seenCol[cid]) return;
            seenCol[cid] = 1;
            cats.push({ kind: "collection", id: cid });
        }
        function addTrakt(tr) {
            if (!tr || typeof tr !== "object") return;
            var lid = String(tr.listId || "").trim();
            if (!lid) return;
            var rid = String(tr.rowId || "").trim() || makeTraktRowId();
            if (seenTrakt[rid]) return;
            seenTrakt[rid] = 1;
            cats.push({
                kind: "trakt",
                rowId: rid,
                listId: lid,
                scope: String(tr.scope || "public"),
                accountId: String(tr.accountId || ""),
                listName: String(tr.listName || ""),
                creator: String(tr.creator || ""),
                nameOverride: String(tr.nameOverride || ""),
                media: (tr.media === "movies" || tr.media === "series" || tr.media === "both") ? tr.media : "both",
                sort: TRAKT_SORTS[tr.sort] ? tr.sort : "original",
                hideWatched: !!tr.hideWatched,
                availableOnly: tr.availableOnly !== false
            });
        }
        function addMdblist(md) {
            if (!md || typeof md !== "object") return;
            var lid = String(md.listId || "").trim();
            if (!lid) return;
            var rid = String(md.rowId || "").trim() || ("mdblist_" + lid + "_" + Date.now().toString(36));
            if (seenMdb[rid]) return;
            seenMdb[rid] = 1;
            cats.push({
                kind: "mdblist",
                rowId: rid,
                listId: lid,
                listName: String(md.listName || "MDBList"),
                creator: String(md.creator || ""),
                nameOverride: String(md.nameOverride || ""),
                media: (md.media === "movies" || md.media === "series" || md.media === "both") ? md.media : "both",
                availableOnly: md.availableOnly !== false
            });
        }
        if (Array.isArray(raw.categories)) {
            raw.categories.forEach(function (c) {
                if (!c || typeof c !== "object") return;
                if (c.kind === "genre") addGenre(c);
                else if (c.kind === "service") addService(c);
                else if (c.kind === "collection") addCollection(c);
                else if (c.kind === "trakt") addTrakt(c);
                else if (c.kind === "mdblist") addMdblist(c);
                else addLang(c);
            });
        } else if (Array.isArray(raw.languages)) {
            raw.languages.forEach(addLang);
            if (raw.groupBy === "genre" && Array.isArray(raw.genreCategories)) {
                raw.genreCategories.forEach(addGenre);
            }
        } else {
            return cloneConfig(DEFAULT);
        }
        return {
            categories: cats,
            languages: cats.filter(function (x) { return x.kind === "lang"; }),
            showMyList: raw.showMyList !== false,
            showRecommended: raw.showRecommended !== false
        };
    }

    var currentCfg = null, cfgListeners = [];
    /* The default became English only (1.4.17.227). A Home already set up with the old default (English, Telugu,
       Hindi, never customized) keeps it: written once as its own config. */
    var OLD_DEFAULT = { categories: [{ kind: "lang", code: "en", type: "both", genres: [] }, { kind: "lang", code: "te", type: "both", genres: [] },
                                     { kind: "lang", code: "hi", type: "both", genres: [] }], showMyList: true, showRecommended: true };
    function getCfg() {
        if (!currentCfg && pk("auraHomeConfig") === "auraHomeConfig" && !TV.load("auraHomeConfig", null) && !kidsOn() && TV.load("auraHomeSetupV1", 0) && !TV.load("auraFirstRunV2", 0)) TV.save("auraHomeConfig", normalizeConfig(OLD_DEFAULT));
        if (!currentCfg) currentCfg = normalizeConfig(TV.load("auraHomeConfig", null));
        return cloneConfig(currentCfg);
    }
    function saveCfg(cfg) {
        var next = normalizeConfig(cfg);
        if (TV.save("auraHomeConfig", next) === false) return null;
        currentCfg = next;
        var snap = cloneConfig(currentCfg);
        cfgListeners.forEach(function (fn) { try { fn(snap); } catch (e) {} });
        return cloneConfig(currentCfg);
    }
    function findLangEntry(cfg, code) {
        var list = cfg.categories || cfg.languages || [];
        for (var i = 0; i < list.length; i++) {
            if (list[i].kind === "lang" && list[i].code === code) return list[i];
        }
        return null;
    }
    function findGenreEntry(cfg, gid) {
        var id = +gid, list = cfg.categories || [];
        for (var i = 0; i < list.length; i++) {
            if (list[i].kind === "genre" && list[i].id === id) return list[i];
        }
        return null;
    }
    function findServiceEntry(cfg, sid) {
        var id = +sid, list = cfg.categories || [];
        for (var i = 0; i < list.length; i++) {
            if (list[i].kind === "service" && list[i].id === id) return list[i];
        }
        return null;
    }
    function findCollectionEntry(cfg, cid) {
        var id = String(cid || ""), list = cfg.categories || [];
        for (var i = 0; i < list.length; i++) {
            if (list[i].kind === "collection" && list[i].id === id) return list[i];
        }
        return null;
    }
    function findTraktEntry(cfg, rowId) {
        var id = String(rowId || ""), list = cfg.categories || [];
        for (var i = 0; i < list.length; i++) {
            if (list[i].kind === "trakt" && list[i].rowId === id) return list[i];
        }
        return null;
    }

    TV.homeConfig = {
        LANGUAGES: LANGUAGES,
        GENRES: GENRES,
        SERVICES: SERVICES,
        COLLECTIONS: COLLECTIONS,
        DEFAULT: DEFAULT,
        get: getCfg,
        save: saveCfg,
        reset: function () { return saveCfg(cloneConfig(DEFAULT)); },
        move: function (idx, delta) {
            var cfg = getCfg(), list = cfg.categories || [], to = idx + delta;
            if (idx < 0 || idx >= list.length || to < 0 || to >= list.length || to === idx) return cfg;
            var item = list.splice(idx, 1)[0];
            list.splice(to, 0, item);
            cfg.categories = list;
            return saveCfg(cfg);
        },
        add: function (code) {
            var cfg = getCfg();
            if (!LANG_MAP[code] || findLangEntry(cfg, code)) return cfg;
            cfg.categories.push({ kind: "lang", code: code, type: "both", genres: [] });
            return saveCfg(cfg);
        },
        remove: function (code) {
            var cfg = getCfg();
            var next = cfg.categories.filter(function (c) { return !(c.kind === "lang" && c.code === code); });
            if (next.length === cfg.categories.length) return cfg;
            cfg.categories = next;
            return saveCfg(cfg);
        },
        setType: function (code, type) {
            if (type !== "both" && type !== "movies" && type !== "series") return getCfg();
            var cfg = getCfg(), entry = findLangEntry(cfg, code);
            if (!entry || entry.type === type) return cfg;
            entry.type = type;
            return saveCfg(cfg);
        },
        toggleGenre: function (code, gid) {
            var id = +gid, cfg = getCfg(), entry = findLangEntry(cfg, code);
            if (!entry || !GENRE_MAP[id]) return cfg;
            var idx = entry.genres.indexOf(id);
            if (idx >= 0) entry.genres.splice(idx, 1);
            else entry.genres.push(id);
            return saveCfg(cfg);
        },
        clearGenres: function (code) {
            var cfg = getCfg(), entry = findLangEntry(cfg, code);
            if (!entry || !entry.genres.length) return cfg;
            entry.genres = [];
            return saveCfg(cfg);
        },
        addGenreCategory: function (gid) {
            var id = +gid, cfg = getCfg();
            if (!GENRE_MAP[id] || findGenreEntry(cfg, id)) return cfg;
            cfg.categories.push({ kind: "genre", id: id, type: "both" });
            return saveCfg(cfg);
        },
        removeGenreCategory: function (gid) {
            var id = +gid, cfg = getCfg();
            var next = cfg.categories.filter(function (c) { return !(c.kind === "genre" && c.id === id); });
            if (next.length === cfg.categories.length) return cfg;
            cfg.categories = next;
            return saveCfg(cfg);
        },
        setGenreType: function (gid, type) {
            if (type !== "both" && type !== "movies" && type !== "series") return getCfg();
            var cfg = getCfg(), entry = findGenreEntry(cfg, gid);
            if (!entry || entry.type === type) return cfg;
            entry.type = type;
            return saveCfg(cfg);
        },
        addService: function (sid) {
            var id = +sid, cfg = getCfg();
            if (!SERVICE_MAP[id] || findServiceEntry(cfg, id)) return cfg;
            cfg.categories.push({ kind: "service", id: id, type: "both" });
            return saveCfg(cfg);
        },
        removeService: function (sid) {
            var id = +sid, cfg = getCfg();
            var next = cfg.categories.filter(function (c) { return !(c.kind === "service" && c.id === id); });
            if (next.length === cfg.categories.length) return cfg;
            cfg.categories = next;
            return saveCfg(cfg);
        },
        setServiceType: function (sid, type) {
            if (type !== "both" && type !== "movies" && type !== "series") return getCfg();
            var cfg = getCfg(), entry = findServiceEntry(cfg, sid);
            if (!entry || entry.type === type) return cfg;
            entry.type = type;
            return saveCfg(cfg);
        },
        addCollection: function (cid) {
            var id = String(cid || ""), cfg = getCfg();
            if (!COLLECTION_MAP[id] || findCollectionEntry(cfg, id)) return cfg;
            cfg.categories.push({ kind: "collection", id: id });
            return saveCfg(cfg);
        },
        removeCollection: function (cid) {
            var id = String(cid || ""), cfg = getCfg();
            var next = cfg.categories.filter(function (c) { return !(c.kind === "collection" && c.id === id); });
            if (next.length === cfg.categories.length) return cfg;
            cfg.categories = next;
            return saveCfg(cfg);
        },
        addTraktRow: function (spec) {
            if (!spec || typeof spec !== "object") return getCfg();
            var lid = String(spec.listId || "").trim();
            if (!lid) return getCfg();
            var cfg = getCfg();
            var rid = String(spec.rowId || "").trim() || makeTraktRowId();
            while (findTraktEntry(cfg, rid)) rid = makeTraktRowId();
            cfg.categories.push({
                kind: "trakt",
                rowId: rid,
                listId: lid,
                scope: String(spec.scope || "public"),
                accountId: String(spec.accountId || ""),
                listName: String(spec.listName || ""),
                creator: String(spec.creator || ""),
                nameOverride: String(spec.nameOverride || ""),
                media: (spec.media === "movies" || spec.media === "series" || spec.media === "both") ? spec.media : "both",
                sort: TRAKT_SORTS[spec.sort] ? spec.sort : "original",
                hideWatched: !!spec.hideWatched,
                availableOnly: spec.availableOnly !== false
            });
            return saveCfg(cfg);
        },
        updateTraktRow: function (rowId, patch) {
            if (!patch || typeof patch !== "object") return getCfg();
            var cfg = getCfg(), entry = findTraktEntry(cfg, rowId);
            if (!entry) return cfg;
            if (patch.nameOverride !== undefined) entry.nameOverride = String(patch.nameOverride || "");
            if (patch.listName !== undefined) entry.listName = String(patch.listName || "");
            if (patch.creator !== undefined) entry.creator = String(patch.creator || "");
            if (patch.scope !== undefined) entry.scope = String(patch.scope || "public");
            if (patch.accountId !== undefined) entry.accountId = String(patch.accountId || "");
            if (patch.media === "both" || patch.media === "movies" || patch.media === "series") entry.media = patch.media;
            if (patch.sort && TRAKT_SORTS[patch.sort]) entry.sort = patch.sort;
            if (patch.hideWatched !== undefined) entry.hideWatched = !!patch.hideWatched;
            if (patch.availableOnly !== undefined) entry.availableOnly = !!patch.availableOnly;
            return saveCfg(cfg);
        },
        removeTraktRow: function (rowId) {
            var id = String(rowId || ""), cfg = getCfg();
            var next = cfg.categories.filter(function (c) { return !(c.kind === "trakt" && c.rowId === id); });
            if (next.length === cfg.categories.length) return cfg;
            cfg.categories = next;
            return saveCfg(cfg);
        },
        traktRowLabel: traktRowLabel,
        setFlag: function (k, v) {
            var cfg = getCfg();
            cfg[k] = !!v;
            return saveCfg(cfg);
        },
        onChange: function (fn) {
            if (typeof fn === "function") cfgListeners.push(fn);
        },
        langName: function (code) { return LANG_MAP[code] || code || ""; },
        genreName: function (id) { return GENRE_MAP[+id] ? GENRE_MAP[+id].name : ""; },
        serviceName: function (id) { return SERVICE_MAP[+id] ? SERVICE_MAP[+id].name : ""; },
        collectionName: function (id) { return COLLECTION_MAP[String(id || "")] ? COLLECTION_MAP[String(id || "")].name : ""; },
        categoryLabel: function (c) {
            if (!c) return "";
            if (c.kind === "genre") return GENRE_MAP[+c.id] ? GENRE_MAP[+c.id].name : "";
            if (c.kind === "service") return SERVICE_MAP[+c.id] ? SERVICE_MAP[+c.id].name : "";
            if (c.kind === "collection") return COLLECTION_MAP[String(c.id || "")] ? COLLECTION_MAP[String(c.id || "")].name : "";
            if (c.kind === "trakt") return traktRowLabel(c);
            if (c.kind === "mdblist") return String(c.nameOverride || c.listName || "MDBList").trim();
            return LANG_MAP[c.code] || c.code || "";
        },
        firstRunPrompt: function () {
            if (TV.load("auraHomeSetupV1", 0)) return;
            TV.alert({
                title: "Welcome to Aura TV",
                message: T("Choose the languages and genres you want on Home. You can change them later in Settings."),
                buttons: [
                    { label: T("Skip"), run: function () { if (!TV.load("auraHomeConfig", null)) saveCfg(DEFAULT); TV.save("auraHomeSetupV1", 1); } },
                    { label: "Customize", run: function () {
                        TV.save("auraHomeSetupV1", 1);
                        if (TV.settings && TV.settings.openHomeConfig) TV.settings.openHomeConfig();
                    } }
                ],
                onCancel: function () { TV.save("auraHomeSetupV1", 1); }
            });
        }
    };

    /* ---------- Core Audio, Stream Bonus, 720p & Cinemeta Hooks ---------- */
    var TE_IDS = TV.load("teluguTeIds", {}) || {};
    var saveTeIds = TV.debounce(function () {
        var ks = Object.keys(TE_IDS);
        if (ks.length > 1000) ks.slice(0, ks.length - 1000).forEach(function (k) { delete TE_IDS[k]; });
        TV.save("teluguTeIds", TE_IDS);
    }, 3000);
    var TE_LANG = /(?:^|[^a-z])tel(?:ugu)?(?:$|[^a-z])/i;
    var OTHER_LANG = /(?:^|[^a-z])(tamil|tam|hindi|hin|kannada|kan|malayalam|mal|bengali|bangla|ben|marathi|mar|gujarati|guj|punjabi|pun|odia|assamese)(?:$|[^a-z])/i;

    function markTe(imdb) {
        var k = imdb && String(imdb).split(":")[0];
        if (!k || TE_IDS[k]) return;
        TE_IDS[k] = 1;
        saveTeIds();
    }
    function bonus(text, id) {
        if (!TE_IDS[String(id || "").split(":")[0]]) return 0;
        return TE_LANG.test(text) ? 80 + (/\b(2160p|4k|uhd)\b/i.test(text) ? 8 : 0) : OTHER_LANG.test(text) ? -80 : 0;
    }
    if (TV.stremio) TV.stremio.bonus = bonus;

    function qualityOf(t) {
        t = String(t || "");
        return /\b(2160p?|4k|uhd)\b/i.test(t) ? 2160 : /\b(1440p?|2k)\b/i.test(t) ? 1440 : /\b(1080p?|fhd)\b/i.test(t) ? 1080 : /\b(720p?|hd)\b/i.test(t) ? 720 : /\b(sd|480p?|576p?)\b/i.test(t) ? 480 : 0;
    }
    TV.teluguPlayUrl = function (it, playlist) {
        var st = it._streams || [], best = st[0];
        if (!it._sUrl || !best || !(best.te > 0) || TV.stremio.prefers(it._sUrl)) return "";
        var mine = 0;
        playlist.forEach(function (v) {
            var c = D.catOf ? D.catOf(v) : {};
            mine = Math.max(mine, qualityOf((v.name || v.title || "") + " " + (c.tag || "") + " " + (c.raw || c.name || "")) || 1080);
        });
        return qualityOf(best.label) > mine ? it._sUrl : "";
    };

    var SOUND_LANG = {}, LOW = {};
    var TE_CAT = /telugu|tollywood|(^|[^a-z])(te|tel)([^a-z]|$)/i;
    var CAT_RE = {
        te: TE_CAT,
        hi: /hindi|bollywood|(^|[^a-z])(hi|hin)([^a-z]|$)/i,
        ko: /korea|k-?drama|(^|[^a-z])(kr|kor)([^a-z]|$)/i,
        ta: /tamil|kollywood|(^|[^a-z])(ta|tam)([^a-z]|$)/i,
        ml: /malayalam|mollywood|(^|[^a-z])(ml|mal)([^a-z]|$)/i,
        kn: /kannada|sandalwood|(^|[^a-z])(kn|kan)([^a-z]|$)/i,
        ja: /japan|anime|(^|[^a-z])(ja|jp|jpn)([^a-z]|$)/i,
        th: /thai|(^|[^a-z])(th|tha)([^a-z]|$)/i,
        id: /indonesia|(^|[^a-z])(id|ind)([^a-z]|$)/i,
        es: /spanish|espa[n\u00f1]ol|latino|(^|[^a-z])(es|esp|spa)([^a-z]|$)/i,
        fr: /french|fran[c\u00e7]ais|(^|[^a-z])(fr|fre|fra)([^a-z]|$)/i,
        de: /german|deutsch|(^|[^a-z])(de|ger|deu)([^a-z]|$)/i,
        it: /italian|italiano|(^|[^a-z])(it|ita)([^a-z]|$)/i
    };

    var teCatsRef = null, teCatsCache = {};
    function teCats() {
        var cat = D.catalog && D.catalog();
        if (!cat) return {};
        if (cat === teCatsRef) return teCatsCache;
        var out = {};
        ["movies", "series"].forEach(function (kind) {
            ((cat[kind] && cat[kind].cats) || []).forEach(function (c) {
                if (!c.media && TE_CAT.test(c.raw || c.name || "")) out[c.id] = 1;
            });
        });
        teCatsRef = cat;
        teCatsCache = out;
        return out;
    }

    TV.teluguAudio = function (item) {
        if (!item) return "";
        if (SOUND_LANG[item.id]) return SOUND_LANG[item.id];
        if (item.isTeluguTmdb || (item.cat && teCats()[item.cat])) return "te";
        var l = item.tLang || item.wLang || "";
        return l && l !== "en" ? l : "";
    };

    TV.teluguMark = function (it, m) {
        if (!it) return;
        var inTeCat = !!(it.cat && teCats()[it.cat]);
        var te = (m && m.olang === "te") || !!it.isTeluguTmdb || inTeCat;
        var lang = inTeCat ? "te" : ((m && m.olang) || it.tLang || it.wLang || (te ? "te" : ""));
        if (lang && lang !== "en") SOUND_LANG[it.id] = lang;
        if (m && m.olang === "id") {
            if (m.imdbId) LOW[m.imdbId] = 1;
            if (m.tmdbId) LOW[(it.kind === "series" ? "s" : "m") + m.tmdbId] = 1;
        }
        if (!te) return;
        markTe(m && m.imdbId);
        if (it.seriesId && /^tt\d+$/.test(it.seriesId)) markTe(it.seriesId);
        if (!(m && m.imdbId) && it.tmdb && TV.stremio && TV.stremio.imdbOf) {
            TV.stremio.imdbOf(it.kind === "series" ? "series" : "movie", it.tmdb).then(markTe);
        }
    };

    if (TV.stremio) {
        TV.stremio.allow720 = function (tmdbKey, imdb) {
            return !!((tmdbKey && LOW[tmdbKey]) || (imdb && LOW[imdb]));
        };
    }

    var REFS = {};
    function homeRef(x, m) { return (localIndex && localIndex.refs[x.id]) || REFS[TV.taste.key(x, m)]; }
    TV.homeRef = homeRef;
    var COUNTRY = {
        te: /india/i, hi: /india/i, ta: /india/i, ml: /india/i, kn: /india/i,
        ko: /korea/i, id: /indonesia/i, th: /thailand/i, ja: /japan/i,
        en: /\b(united states|usa|united kingdom|uk|canada|australia|ireland|new zealand)\b/i,
        es: /spain|mexico|argentina|colombia|chile|peru/i,
        fr: /france|belgium|canada|switzerland/i,
        de: /germany|austria|switzerland/i,
        it: /italy/i
    };
    // A service or recommendation row can also reference the show without a season.
    var latestSeasons = {};
    function rememberSeason(r) {
        var prev = latestSeasons[r.id];
        if (r.sn && (!prev || r.s > prev.s || (r.s === prev.s && r.sn > prev.sn))) latestSeasons[r.id] = { s: r.s, sn: r.sn };
    }
    if (TV.stremio) {
        TV.stremio.newSeasonOf = function (tmdbId) {
            var r = latestSeasons[tmdbId];
            return r && r.s >= day(SEASON_DAYS) ? r.sn : 0;
        };
        TV.stremio.imdbFallback = function (type, tmdbId, job) {
            var r = REFS[(type === "series" ? "s" : "m") + tmdbId];
            if (!r) return Promise.resolve("");
            return TV.stremio.cinemetaFind(type, [r.o, r.t], r.y, COUNTRY[r.l] || null, job);
        };
    }

    /* ---------- TMDB Fetching & Caching ---------- */
    function day(n) { return new Date(Date.now() - (n || 0) * 864e5).toISOString().slice(0, 10); }
    function key() { return (global.TV_KEYS && global.TV_KEYS.tmdb) || TV.load("tmdbKey", "") || ""; }

    var queue = [], running = 0, nextStart = 0, wake = null;
    // Reserve capacity for Home and See All. Detail work shares the same host budget,
    // with its own timer so a foreground request never waits for the next batch.
    var details = [], detailRunning = 0, detailStarts = 0, detailWindow = 0, detailWake = null;
    function canStartDetail() {
        if (detailRunning >= (TV.SMALL ? 1 : 2)) return false;
        var now = Date.now();
        if (now >= detailWindow) { detailStarts = 0; detailWindow = now + 1000; }
        var paused = document.hidden || (TV.player && TV.player.current && TV.player.current());
        if (!paused && detailStarts < (TV.SMALL ? 4 : 10)) return true;
        if (!detailWake) detailWake = setTimeout(function () { detailWake = null; pump(); }, paused ? 3000 : detailWindow - now);
        return false;
    }
    function mobile() { return !!(document.body && document.body.classList.contains("is-mobile")); }
    function later(ms) {
        if (!wake) wake = setTimeout(function () { wake = null; pump(); }, Math.min(ms, 60000));
    }
    function pump() {
        while (running < 4 && (queue.length || (details.length && canStartDetail()))) {
            if (document.hidden && TV.isWifi && !TV.isWifi()) { later(3000); return; }
            var delay = Math.max(TV.wakeDelay ? TV.wakeDelay() : 0, TV.vodBudget.wait(API), nextStart - Date.now());
            if (delay > 0) { later(delay); return; }
            var j = queue.shift() || details.shift();
            if (j.detail) { detailRunning++; detailStarts++; }
            running++;
            (function (j) {
                var req = TV.meta && TV.meta.tmdbReq ? TV.meta.tmdbReq(j.url, key(), 15000) : TV.fetchJSON(j.url + (j.url.indexOf("?") < 0 ? "?" : "&") + "api_key=" + encodeURIComponent(key()), { timeout: 15000, noProxy: true });
                function finish(callback, value) {
                    running--;
                    if (j.detail) detailRunning--;
                    callback(value);
                    pump();
                }
                req.then(function (r) { finish(j.ok, r); }, function (e) { finish(j.ko, e); });
            })(j);
        }
    }
    function tmdb(url, detail) {
        return new Promise(function (ok, ko) {
            (detail ? details : queue).push({ url: url, ok: ok, ko: ko, detail: detail });
            pump();
        });
    }
    if (typeof document !== "undefined" && document.addEventListener) {
        document.addEventListener("visibilitychange", function () {
            if (!document.hidden && (queue.length || details.length)) {
                if (wake) { clearTimeout(wake); wake = null; }
                pump();
            }
        });
    }

    function readCache(k) { try { return JSON.parse(global.localStorage.getItem(CACHE + k) || "null"); } catch (e) { return null; } }
    function writeCache(k, list, pages, partial) {
        try { global.localStorage.setItem(CACHE + k, JSON.stringify({ at: Date.now() - (partial ? TTL - SEASON_AGAIN : 0), list: list, pages: pages })); }
        catch (e) { TV.log("homevod: cache " + k + ": " + e.message); }
    }
    var TMDB_GENRES = {
        28: "Action", 12: "Adventure", 16: "Animation", 35: "Comedy", 80: "Crime",
        99: "Documentary", 18: "Drama", 10751: "Family", 14: "Fantasy", 36: "History",
        27: "Horror", 10402: "Music", 9648: "Mystery", 10749: "Romance", 878: "Sci-Fi",
        10770: "TV Movie", 53: "Thriller", 10752: "War", 37: "Western",
        10759: "Action & Adventure", 10762: "Kids", 10763: "News", 10764: "Reality",
        10765: "Sci-Fi & Fantasy", 10766: "Soap", 10767: "Talk", 10768: "War & Politics"
    };
    function genreNamesOf(ids) {
        var out = [];
        (ids || []).forEach(function (id) {
            var n = TMDB_GENRES[+id];
            if (n && out.indexOf(n) < 0) out.push(n);
        });
        return out.slice(0, 3);
    }
    function ref(r) {
        var d = r.release_date || r.first_air_date || "";
        var o = {
            id: r.id, t: r.title || r.name || "", o: r.original_title || r.original_name || "",
            y: +(d.slice(0, 4)) || 0, d: d, l: r.original_language || "",
            p: r.poster_path || "", b: r.backdrop_path || "",
            ov: String(r.overview || "").slice(0, 400), v: r.vote_average || 0, n: r.vote_count || 0, pop: r.popularity || 0,
            g: Array.isArray(r.genre_ids) ? r.genre_ids.slice(0, 3) : []
        };
        if (r._season) { o.s = r._season[0]; o.sn = r._season[1]; }     // the new season's date; y and d stay the show's own, sources are matched by them
        return o;
    }

    /* ---------- New seasons of older shows ----------
       "Latest … Series" asks TMDB for the newest first_air_date, which is the show's, not the season's: Signal's second
       season (December 2026) stood at 2016 and never showed. A `seasons` feed asks for older shows with an episode in the
       last SEASON_DAYS and keeps those whose latest season started in that time (a weekly show airs all year without a
       new one). The date comes from the show's own page, asked once per SEASON_TTL. */
    var SEASON_DAYS = 120, SEASON_KEEP = 600, SEASON_TTL = 12 * 3600 * 1000, SEASONS = "aura_seasons_v2", seasonDates = null;
    var AIR = {};       // item id -> when its show or newest season started, for the series rows' order
    var keepSeasons = TV.debounce(function () {
        var ks = Object.keys(seasonDates);
        if (ks.length > SEASON_KEEP) ks.sort(function (a, b) { return seasonDates[a][2] - seasonDates[b][2]; })
            .slice(0, ks.length - SEASON_KEEP).forEach(function (k) { delete seasonDates[k]; });
        try { global.localStorage.setItem(SEASONS, JSON.stringify(seasonDates)); } catch (e) {}
    }, 2000);
    function newestSeason(show) {
        var today = day(), best = ["", 0];
        ((show && show.seasons) || []).forEach(function (s) {
            var d = String(s && s.air_date || "");
            if (s && s.season_number > 0 && d && d <= today && d > best[0]) best = [d, s.season_number];      // season 0 is the specials
        });
        return best;
    }
    var seasonPending = {};
    function seasonDate(id) {
        if (!seasonDates) { try { seasonDates = JSON.parse(global.localStorage.getItem(SEASONS) || "{}") || {}; } catch (e) { seasonDates = {}; } }
        var c = seasonDates[id];
        if (c && Date.now() - c[2] < SEASON_TTL) return Promise.resolve(c);
        if (seasonPending[id]) return seasonPending[id];
        var request = tmdb(API + "/tv/" + id + "?language=" + (TV.locale || "en-US"), true).then(function (show) {
            if (!show) throw new Error("TMDB did not answer");
            var s = newestSeason(show);
            seasonDates[id] = [s[0], s[1], Date.now()];
            keepSeasons();
            return s;
        });
        function release() { delete seasonPending[id]; }
        request.then(release, release);
        return seasonPending[id] = request;
    }
    var SEASON_AGAIN = 10 * 60000;      // a page with shows TMDB did not answer for is asked again this soon, not in 6 hours
    function withNewSeason(results, tag, total) {
        var since = day(SEASON_DAYS), failed = 0, verified = {}, list = (results || []).filter(function (x) { return x && x.id && (x.poster_path || x.backdrop_path); });
        return Promise.all(list.map(function (x) {
            return seasonDate(x.id).then(function (s) {
                verified[x.id] = true;
                if (s[0] < since) return null;
                x._season = s;
                return x;
            }, function () {
                failed++;
                var c = seasonDates[x.id];      // no answer now: what it said last time still holds
                if (!c || c[0] < since) return null;
                x._season = c;
                return x;
            });
        })).then(function (out) {
            if (failed && failed === list.length && !(total > 1)) throw new Error("TMDB did not answer");
            out = out.filter(Boolean);
            out.failed = failed;
            out.verified = verified;
            if (TV.vodTrace) TV.vodTrace("SEASONS", tag + " shows=" + list.length + " failed=" + failed + " new=" +
                out.map(function (x) { return x.id + ":" + (x.name || "") + ":S" + x._season[1] + ":" + x._season[0]; }).join(", "));
            return out;
        });
    }
    function seasonFeed(key, lang, votes, w, ex) {
        return {
            key: key, kind: "series", lang: lang, pages: 3, seasons: true,
            q: function () {
                return "sort_by=popularity.desc&air_date.gte=" + day(SEASON_DAYS) + "&air_date.lte=" + day() +
                    "&first_air_date.lte=" + day(SEASON_DAYS) + "&vote_count.gte=" + votes + w + ex;
            }
        };
    }

    var MOVIE_VOTES = { en: 15, hi: 2, ko: 2, te: 0, ta: 1, ml: 1, kn: 1, id: 0, ja: 3, th: 2, es: 5, fr: 5, de: 5, it: 5 };
    var SERIES_VOTES = { en: 10, hi: 2, ko: 2, te: 0, ta: 0, ml: 0, kn: 0, id: 0, ja: 2, th: 1, es: 3, fr: 3, de: 3, it: 3 };

    // A genre on a Home without languages: one feed in every language, with enough votes to leave out the unknown titles
    var ANY_LANG = [{ code: "" }];
    function homeOut(code) {
        return (code === "en"
            ? "&primary_release_date.lte=" + day() + "&release_date.lte=" + day() + "&with_release_type=4%7C5"
            : "&primary_release_date.lte=" + day()) + "&with_runtime.gte=60";
    }
    function withoutGenresParam(baseIds, selectedIds) {
        var sel = {};
        (selectedIds || []).forEach(function (id) { sel[+id] = 1; });
        var out = baseIds.filter(function (id) { return !sel[id]; });
        return out.length ? "&without_genres=" + out.join("%2C") : "";
    }
    function movieGenresParam(genres) {
        return genres && genres.length ? "&with_genres=" + genres.join("%7C") : "";
    }
    function seriesGenresParam(genres) {
        if (!genres || !genres.length) return "";
        var seen = {}, out = [];
        genres.forEach(function (gid) {
            var g = GENRE_MAP[+gid], tv = g ? g.tv : String(gid);
            String(tv).split("|").forEach(function (t) {
                if (t && !seen[t]) { seen[t] = 1; out.push(t); }
            });
        });
        return out.length ? "&with_genres=" + out.join("%7C") : "";
    }

    var FEEDS = [], ROWDEFS = [], byKey = {};
    var lists = {}, loading = {}, morePage = {}, moreBusy = null, view = null, probed = function () {};
    var inFlightPage = {}, donePages = {}, failedPages = {}, totalPagesOf = {}, replacePageOne = {};

    function rebuildFeeds() {
        localIndex = null;
        var cfg = getCfg(), kids = kidsOn(), KP = kids ? "kids_" : "";
        FEEDS = [];
        ROWDEFS = [];
        byKey = {};
        var allLangs = cfg.languages || [];
        var movieLangs = allLangs.filter(function (l) { return l.type !== "series"; });
        if (!movieLangs.length) movieLangs = allLangs;
        var seriesLangs = allLangs.filter(function (l) { return l.type !== "movies"; });
        if (!seriesLangs.length) seriesLangs = allLangs;

        (cfg.categories || []).forEach(function (cat) {
            // Every category can contribute. Prefer movies for mixed categories.
            if (cat.kind === "trakt") {
                if (kids) return;
                ROWDEFS.push({
                    title: traktRowLabel(cat),
                    key: cat.rowId,
                    kind: "trakt",
                    traktRow: cloneCat(cat),
                    feeds: [],
                    hero: false
                });
                return;
            }
            if (cat.kind === "mdblist") {
                if (kids) return;
                ROWDEFS.push({
                    title: String(cat.nameOverride || cat.listName || "MDBList").trim(),
                    key: cat.rowId,
                    kind: "mdblist",
                    mdblistRow: cloneCat(cat),
                    feeds: [],
                    hero: false
                });
                return;
            }
            if (cat.kind === "service") {
                var sDef = SERVICE_MAP[+cat.id];
                if (!sDef) return;
                var stp = cat.type || "both", reg = watchRegion(), prov = sDef.altIds || String(sDef.id);
                var sKMv = kids ? TV.profiles.kidsDiscover("movies", "en", []) : null;
                var sKTv = kids ? TV.profiles.kidsDiscover("series", "en", []) : null;
                var sMvEx = withoutGenresParam(kids ? sKMv.without : [99, 10762, 10764, 10767], []);
                var sTvEx = withoutGenresParam(kids ? sKTv.without : [99, 10762, 10763, 10764, 10767], []);
                var sMvExtra = kids ? (sKMv.withParam + sKMv.cert) : "";
                var sTvExtra = kids ? sKTv.withParam : "";
                if (stp === "both" || stp === "movies") {
                    var kSm = KP + "svc_m_" + sDef.id + "_" + reg;
                    FEEDS.push({
                        key: kSm, kind: "movies", lang: "", pages: 2,
                        q: (function (pv, rg, w, ex) {
                            return function () {
                                return "sort_by=popularity.desc&with_watch_providers=" + encodeURIComponent(pv)
                                    + "&watch_region=" + rg + "&vote_count.gte=10&primary_release_date.lte=" + day() + w + ex;
                            };
                        })(prov, reg, sMvExtra, sMvEx)
                    });
                    ROWDEFS.push({
                        title: sDef.name + " Movies",
                        kind: "movies",
                        feeds: [kSm],
                        hero: true,
                        tmdbOnly: true
                    });
                }
                if (stp === "both" || stp === "series") {
                    var kSs = KP + "svc_s_" + sDef.id + "_" + reg;
                    FEEDS.push({
                        key: kSs, kind: "series", lang: "", pages: 2,
                        q: (function (pv, rg, w, ex) {
                            return function () {
                                return "sort_by=popularity.desc&with_watch_providers=" + encodeURIComponent(pv)
                                    + "&watch_region=" + rg + "&vote_count.gte=10&first_air_date.lte=" + day() + w + ex;
                            };
                        })(prov, reg, sTvExtra, sTvEx)
                    });
                    ROWDEFS.push({
                        title: sDef.name + " Series",
                        kind: "series",
                        feeds: [kSs],
                        hero: stp === "series",
                        tmdbOnly: true
                    });
                }
                return;
            }
            if (cat.kind === "collection") {
                var cDef = COLLECTION_MAP[String(cat.id || "")];
                if (!cDef || (kids && !cDef.kids)) return;
                if (cDef.collections && cDef.collections.length) {
                    var cFeeds = [];
                    cDef.collections.forEach(function (cid) {
                        var kCol = KP + "col_" + cDef.id + "_" + cid;
                        cFeeds.push(kCol);
                        FEEDS.push({ key: kCol, kind: "movies", lang: "", collectionId: cid, pages: 1 });
                    });
                    ROWDEFS.push({
                        title: cDef.name,
                        kind: "movies",
                        feeds: cFeeds,
                        hero: true,
                        chronological: true,
                        tmdbOnly: true
                    });
                } else if (cDef.company) {
                    var kCo = KP + "col_" + cDef.id;
                    var cKMv = kids ? TV.profiles.kidsDiscover("movies", "en", []) : null;
                    var cEx = withoutGenresParam(kids ? cKMv.without : [99], []);
                    var cExtra = kids ? cKMv.cert : "";
                    FEEDS.push({
                        key: kCo, kind: "movies", lang: "", pages: 2,
                        q: (function (co, w, ex) {
                            return function () {
                                return "sort_by=popularity.desc&with_companies=" + encodeURIComponent(co)
                                    + "&vote_count.gte=25&primary_release_date.lte=" + day() + w + ex;
                            };
                        })(cDef.company, cExtra, cEx)
                    });
                    ROWDEFS.push({
                        title: cDef.name,
                        kind: "movies",
                        feeds: [kCo],
                        hero: true,
                        tmdbOnly: true
                    });
                }
                return;
            }
            if (cat.kind === "genre") {
                var gDef = GENRE_MAP[cat.id];
                if (!gDef) return;
                if (kids && TV.profiles.kidsDiscover("movies", "en", [cat.id]).genres.length === 0) return;   // Horror, Thriller, Crime
                var gName = gDef.name, gtp = cat.type || "both";
                var gMvExclude = withoutGenresParam(kids ? TV.profiles.kidsDiscover("movies", "", []).without : [99, 10762, 10764, 10767], [cat.id]);
                var gTvExclude = withoutGenresParam(kids ? TV.profiles.kidsDiscover("series", "", []).without : [99, 10762, 10763, 10764, 10767], [cat.id]);
                var gMvWith = movieGenresParam([cat.id]);
                var gTvWith = seriesGenresParam([cat.id]);

                if (gtp === "both" || gtp === "movies") {
                    var gmFeeds = [];
                    (movieLangs.length ? movieLangs : ANY_LANG).forEach(function (langCfg) {
                        var c = langCfg.code;
                        if (kids && !TV.profiles.kidsDiscover("movies", c, [cat.id]).genres.length) return;   // no US rating to check
                        var votes = c === "" ? 20 : MOVIE_VOTES[c] !== undefined ? MOVIE_VOTES[c] : 2;
                        var kGm = KP + "gm_" + cat.id + "_" + (c || "any");
                        gmFeeds.push(kGm);
                        FEEDS.push({
                            key: kGm, kind: "movies", lang: c, pages: c === "en" ? 2 : 3,
                            q: (function (lc, v, w, ex, kc) {
                                return function () {
                                    var extra = lc === "en" ? "&release_date.gte=" + day(365) + "&primary_release_date.gte=" + day(1095) : "";
                                    return "sort_by=primary_release_date.desc" + homeOut(lc) + extra + "&vote_count.gte=" + v + w + ex + kc;
                                };
                            })(c, votes, gMvWith, gMvExclude, kids ? TV.profiles.kidsDiscover("movies", c, [cat.id]).cert : "")
                        });
                    });
                    if (gmFeeds.length) ROWDEFS.push({
                        title: "Latest " + gName + " Movies",
                        kind: "movies",
                        genre: cat.id,
                        feeds: gmFeeds,
                        hero: true,
                        byDate: true
                    });
                }

                if ((gtp === "both" || gtp === "series") && !kids) {        // Kids series rows stay family & animation
                    var gsFeeds = [];
                    (seriesLangs.length ? seriesLangs : ANY_LANG).forEach(function (langCfg) {
                        var c = langCfg.code;
                        var votes = c === "" ? 10 : SERIES_VOTES[c] !== undefined ? SERIES_VOTES[c] : 2;
                        var kGs = KP + "gs_" + cat.id + "_" + (c || "any");
                        gsFeeds.push(kGs);
                        FEEDS.push({
                            key: kGs, kind: "series", lang: c, pages: 2,
                            q: (function (v, w, ex) {
                                return function () {
                                    return "sort_by=first_air_date.desc&first_air_date.lte=" + day() + "&vote_count.gte=" + v + w + ex;
                                };
                            })(votes, gTvWith, gTvExclude)
                        });
                        var kGn = KP + "gn_" + cat.id + "_" + (c || "any");
                        gsFeeds.push(kGn);
                        FEEDS.push(seasonFeed(kGn, c, votes, gTvWith, gTvExclude));
                    });
                    ROWDEFS.push({
                        title: "Latest " + gName + " Series",
                        kind: "series",
                        genre: cat.id,
                        feeds: gsFeeds,
                        hero: gtp === "series",
                        byDate: true
                    });
                }
                return;
            }

            var langCfg = cat;
            var code = langCfg.code, tp = langCfg.type || "both", genres = langCfg.genres || [];
            // Kids: no Horror / Thriller / Crime, family & animation when no genre is chosen, US rating PG or lower
            var kMv = kids ? TV.profiles.kidsDiscover("movies", code, genres) : null, kTv = kids ? TV.profiles.kidsDiscover("series", code, genres) : null;
            if (kids) genres = kMv.genres;
            var tvGenres = kids ? kTv.genres : genres;
            var gSig = genres.length ? genres.slice().sort(function (a, b) { return a - b; }).join("_") : "all";
            var lName = LANG_MAP[code] || code;
            var mvExclude = withoutGenresParam(kids ? kMv.without : [99, 10762, 10764, 10767], genres);
            var tvExclude = withoutGenresParam(kids ? kTv.without : [99, 10762, 10763, 10764, 10767], tvGenres);
            var mvWith = movieGenresParam(genres) + (kids ? kMv.withParam + kMv.cert : "");
            var tvWith = seriesGenresParam(tvGenres) + (kids ? kTv.withParam : "");
            var mvVotes = MOVIE_VOTES[code] !== undefined ? MOVIE_VOTES[code] : 2;
            var tvVotes = SERIES_VOTES[code] !== undefined ? SERIES_VOTES[code] : 2;

            if (tp === "both" || tp === "movies") {
                var mFeeds = [];
                // One recipe for every language: the popular releases of the last 2 years first (widely available
                // streaming hits, probed ahead of 0-vote listings), then the newest. English used to have only the
                // newest feed, 3 pages: its row stopped at 60 titles (TMDB gives 20 a page) while Korean had 82.
                var kTm = KP + "tm_" + code + "_" + gSig;
                mFeeds.push(kTm);
                FEEDS.push({
                    key: kTm, kind: "movies", lang: code, pages: code === "id" ? 4 : 3,
                    q: (function (c, w, ex) {
                        return function () {
                            return "sort_by=popularity.desc&primary_release_date.gte=" + day(730) + homeOut(c) + "&vote_count.gte=2" + w + ex;
                        };
                    })(code, mvWith, mvExclude)
                });
                var kLm = KP + "lm_" + code + "_" + gSig;
                mFeeds.push(kLm);
                FEEDS.push({
                    key: kLm, kind: "movies", lang: code, pages: 4,
                    q: (function (c, votes, w, ex, hasG) {
                        return function () {
                            var extra = c === "en" ? "&release_date.gte=" + day(hasG ? 365 : 90) + "&primary_release_date.gte=" + day(hasG ? 1095 : 400) : "";
                            return "sort_by=primary_release_date.desc" + homeOut(c) + extra + "&vote_count.gte=" + votes + w + ex;
                        };
                    })(code, mvVotes, mvWith, mvExclude, genres.length > 0 || kids)
                });
                if (code !== "en") {
                    var kLn = KP + "ln_" + code + "_" + gSig;
                    mFeeds.push(kLn);
                    FEEDS.push({
                        key: kLn, kind: "movies", lang: code, anyLength: true, pages: 1,
                        q: (function (w, ex) {
                            return function () {
                                return "sort_by=primary_release_date.desc&primary_release_date.lte=" + day() + "&primary_release_date.gte=" + day(120) + "&vote_count.gte=0" + w + ex;
                            };
                        })(mvWith, mvExclude)
                    });
                    if (mvVotes < 2) {
                        var kLmp = KP + "lmp_" + code + "_" + gSig;
                        mFeeds.push(kLmp);
                        FEEDS.push({
                            key: kLmp, kind: "movies", lang: code, pages: 3,
                            q: (function (c, w, ex) {
                                return function () {
                                    return "sort_by=primary_release_date.desc" + homeOut(c) + "&vote_count.gte=2" + w + ex;
                                };
                            })(code, mvWith, mvExclude)
                        });
                    }
                }
                ROWDEFS.push({
                    title: "Latest " + lName + " Movies",
                    kind: "movies",
                    lang: code,
                    feeds: mFeeds,
                    hero: true,
                    iptv: !kids && !genres.length && !!CAT_RE[code],
                    byDate: true
                });
            }

            if (tp === "both" || tp === "series") {
                var kLs = KP + "ls_" + code + "_" + gSig;
                FEEDS.push({
                    key: kLs, kind: "series", lang: code, pages: 3,
                    q: (function (votes, w, ex) {
                        return function () {
                            return "sort_by=first_air_date.desc&first_air_date.lte=" + day() + "&vote_count.gte=" + votes + w + ex;
                        };
                    })(tvVotes, tvWith, tvExclude)
                });
                var kNs = KP + "ns_" + code + "_" + gSig;
                FEEDS.push(seasonFeed(kNs, code, tvVotes, tvWith, tvExclude));
                ROWDEFS.push({
                    title: "Latest " + lName + " Series",
                    kind: "series",
                    lang: code,
                    feeds: [kLs, kNs],
                    hero: tp === "series",
                    byDate: true
                });
            }
        });
        FEEDS.forEach(function (f) { byKey[f.key] = f; });
        Object.keys(lists).forEach(function (k) {
            if (k !== "recm" && k !== "recs" && !byKey[k]) delete lists[k];
        });
        Object.keys(morePage).forEach(function (k) { if (!byKey[k]) delete morePage[k]; });
        loading = {};
        feedWave = {};
        mineByFeed = {};
        feedGen++;
    }

    function feedUrl(f) {
        if (f.collectionId) {
            return API + "/collection/" + f.collectionId + "?language=" + (TV.locale || "en-US");
        }
        return API + (f.kind === "series" ? "/discover/tv" : "/discover/movie") +
            "?language=" + (TV.locale || "en-US") + "&include_adult=false" +
            (f.lang ? "&with_original_language=" + f.lang : "") + "&" + f.q();
    }
    // Preserve normal feed depth. Light Mode still starts at page one.
    function pageCount(f) { return TV.SMALL ? 1 : (f.pages || 2); }
    function contiguousDone(k) {
        var d = donePages[k] || {}, p = 0;
        while (d[p + 1]) p++;
        return p;
    }
    function appendFeedItems(k, results) {
        var cur = lists[k] || [], have = {}, add = 0;
        cur.forEach(function (x) { if (x && x.id) have[x.id] = 1; });
        var next = cur.slice();
        (results || []).forEach(function (x) {
            if (x && x.id && !have[x.id] && (x.poster_path || x.backdrop_path)) {
                have[x.id] = 1;
                next.push(ref(x));
                add++;
            }
        });
        lists[k] = next;
        return add;
    }
    // Keep later pages visible until they answer. Older snapshots have no page numbers,
    // so only discard their unmatched entries after a complete, healthy refresh.
    function mergeSeasonPage(f, n, page, complete) {
        var since = day(SEASON_DAYS), seen = {}, fresh = [], prior = lists[f.key] || [];
        page.results.forEach(function (x) {
            if (seen[x.id]) return;
            if (!page.verified[x.id] && prior.some(function (r) { return r.id === x.id && r.s >= x._season[0]; })) return;
            var r = ref(x);
            r.pg = n;
            seen[r.id] = true;
            fresh.push(r);
            rememberSeason(r);
        });
        var keep = prior.filter(function (r) {
            if (!r.sn || r.s < since || seen[r.id] || page.verified[r.id]) return false;
            if (!r.pg) return !complete || f.partial;
            if (r.pg === n) return !!page.failed;
            return page.total_pages == null || r.pg <= page.total_pages;
        });
        lists[f.key] = fresh.concat(keep).sort(function (a, b) { return (a.pg || 99) - (b.pg || 99); });
        return fresh.length || prior.length - keep.length;
    }
    function fetchFeedPage(f, n) {
        var pk = f.key + ":" + n;
        if (inFlightPage[pk]) return inFlightPage[pk];
        var reqUrl = f.collectionId ? feedUrl(f) : (feedUrl(f) + "&page=" + n);
        var pr = tmdb(reqUrl).then(function (j) {
            if (!j || (f.seasons && !Array.isArray(j.results))) throw new Error("TMDB did not answer");
            return f.seasons ? withNewSeason(j.results, f.key + " p" + n, j.total_pages).then(function (l) { return { results: l, total_pages: j.total_pages, failed: l.failed, verified: l.verified }; }) : j;
        }).then(function (j) {
            delete inFlightPage[pk];
            var isCol = !!f.collectionId;
            if (j.total_pages) totalPagesOf[f.key] = j.total_pages;
            else if (isCol) totalPagesOf[f.key] = 1;
            donePages[f.key] = donePages[f.key] || {};
            donePages[f.key][n] = 1;
            if (failedPages[f.key]) delete failedPages[f.key][n];
            // Keep the expired snapshot until fresh page one answers, then start a new catalog.
            var replacing = n === 1 && replacePageOne[f.key];
            if (replacing) {
                if (!f.seasons) delete lists[f.key];
                delete replacePageOne[f.key];
            }
            if (j.failed) f.partial = true;
            var complete = n >= Math.min(pageCount(f), j.total_pages || pageCount(f));
            var added = f.seasons ? mergeSeasonPage(f, n, j, complete) : appendFeedItems(f.key, isCol ? (j.parts || []) : j.results);
            var contig = contiguousDone(f.key);
            morePage[f.key] = (isCol || (totalPagesOf[f.key] && contig >= totalPagesOf[f.key])) ? -1 : contig;
            // An interrupted refresh must not leave an unfinished snapshot fresh for six hours.
            writeCache(f.key, lists[f.key] || [], contig, f.partial || (f.seasons && !complete));
            return { ok: true, added: added, replacing: !!replacing, total: isCol ? 1 : (j.total_pages || 0) };
        }, function (err) {
            delete inFlightPage[pk];
            failedPages[f.key] = failedPages[f.key] || {};
            failedPages[f.key][n] = 1;
            if (f.seasons) {
                f.partial = true;
                if (lists[f.key]) writeCache(f.key, lists[f.key], contiguousDone(f.key), true);
            }
            throw err;
        });
        inFlightPage[pk] = pr;
        return pr;
    }
    function nextMissingPage(k) {
        if (morePage[k] === -1) return 0;
        var fp = failedPages[k] || {}, fKeys = Object.keys(fp).map(Number).filter(Boolean).sort(function (a, b) { return a - b; });
        for (var i = 0; i < fKeys.length; i++) {
            if (fKeys[i] <= 10) return fKeys[i];
        }
        var d = donePages[k] || {}, maxP = totalPagesOf[k] ? Math.min(10, totalPagesOf[k]) : 10;
        for (var p = 1; p <= maxP; p++) {
            if (!d[p]) return p;
        }
        return 0;
    }
    function fetchMore(keys) {
        if (moreBusy) return moreBusy;
        if (!key() || TV.vodBudget.wait(API)) return Promise.resolve(false);
        return moreBusy = Promise.all(keys.map(function (k) {
            var f = byKey[k];
            if (!f || (f.seasons && loading[k])) return false;
            var n = nextMissingPage(k);
            if (!n) return false;
            return fetchFeedPage(f, n).then(function (r) { return !!(r && (r.added > 0 || r.replacing)); }, function () { return false; });
        })).then(function (r) { moreBusy = null; return r.some(function (x) { return x; }); });
    }
    function load(f, changed) {
        var c = readCache(f.key);
        if (c && c.list && !lists[f.key]) {
            lists[f.key] = c.list;
            if (f.seasons) c.list.forEach(rememberSeason);
            var cp = c.pages == null ? 1 : c.pages;
            morePage[f.key] = cp;
            donePages[f.key] = donePages[f.key] || {};
            for (var ci = 1; ci <= cp; ci++) donePages[f.key][ci] = 1;
        }
        if (c && f.seasons && (c.list || []).some(function (r) { return !r.sn; })) c = null;     // kept by 1.5.0.85, without the season's number
        if ((c && Date.now() - c.at < TTL) || loading[f.key] || !key()) return;
        loading[f.key] = true;
        f.partial = false;
        replacePageOne[f.key] = true;
        donePages[f.key] = {};
        failedPages[f.key] = {};
        var maxP = pageCount(f);
        // Fetch page 1 first and publish immediately so a later page's 429/delay never hides page-1 movies
        fetchFeedPage(f, 1).then(function (r1) {
            if (byKey[f.key] === f) {
                changed();
                if (!feedWave[f.key]) itemsOf(f, (lists[f.key] || []).length, false, false);
            }
            var limitP = Math.min(maxP, (r1 && r1.total) || maxP);
            var p = 2;
            function nextPage() {
                if (p > limitP || byKey[f.key] !== f) { if (byKey[f.key] === f) loading[f.key] = false; return; }
                var curP = p++;
                if (donePages[f.key] && donePages[f.key][curP]) { nextPage(); return; }
                fetchFeedPage(f, curP).then(function (rn) {
                    if (byKey[f.key] === f && rn && rn.added) {
                        changed();
                        if (!feedWave[f.key]) itemsOf(f, (lists[f.key] || []).length, false, false);
                    }
                    nextPage();
                }, function () { nextPage(); });
            }
            nextPage();
        }, function (e) { if (byKey[f.key] === f) loading[f.key] = false; TV.log("homevod: " + f.key + ": " + (e && e.message || e)); });
    }
    function loadAll(changed) {
        if (!key()) return;
        FEEDS.forEach(function (f) { if (!f.seasons) load(f, changed); });
        FEEDS.forEach(function (f) { if (f.seasons) load(f, changed); });
    }
    function refresh(changed) {
        loading = {};
        feedWave = {};
        mineByFeed = {};
        feedGen++;
        donePages = {};
        failedPages = {};
        totalPagesOf = {};
        morePage = {};
        FEEDS.forEach(function (f) { if (!f.seasons) delete lists[f.key]; try { global.localStorage.removeItem(CACHE + f.key); } catch (e) {} });
        try { global.localStorage.removeItem(pk(REC)); } catch (e) {}
        loadAll(changed);
        if (getCfg().showRecommended) loadRec(changed);
    }

    /* ---------- Cards & Stremio Matching ---------- */
    function virtual(kind, r) {
        var a = TV.stremio && TV.stremio.account(), type = kind === "series" ? "series" : "movie";
        if (!a || !r || !r.id) return null;
        var l = r.l || "";
        var x = {
            src: a.id, kind: type, name: r.t || r.o, title: r.t || r.o, year: r.y || 0, released: r.d || "",
            cat: a.id + ":tmdb", added: 0,
            poster: r.p ? TV.meta.img(r.p, "w342") : "", backdrop: r.b ? TV.meta.img(r.b, "w1280") : "",
            plot: r.ov || "", rating: 0, tmdb: String(r.id), _ref: { id: r.id, t: r.t, o: r.o, y: r.y, ov: r.ov || "" },
            _genres: genreNamesOf(r.g),
            virtual: true, isTeluguTmdb: l === "te", tLang: l, wLang: l, wVote: r.v || 0, noIptvSource: true,
            id: a.id + (type === "series" ? "|st" : "|mt") + r.id
        };
        if (type === "series") x.seriesId = "tmdb:" + r.id;
        else { x.sid = "tmdb:" + r.id; x.url = "stremio:" + a.id + ":movie:" + encodeURIComponent("tmdb:" + r.id); }
        return D.addVirtual ? D.addVirtual(x) : x;
    }

    var NON_EN_IPTV = /\b(hindi|hin|bollywood|telugu|tel|tollywood|tamil|tam|kollywood|malayalam|mal|kannada|kan|punjabi|bengali|bangla|marathi|gujarati|urdu|korean|kor|japanese|jpn|chinese|mandarin|spanish|espa[n\u00f1]ol|latino|french|fran[c\u00e7]ais|german|deutsch|italian|italiano|portuguese|russian|turkish|arabic|thai|indonesian|vietnamese|polish|dutch|dubbed|dubs?|vostfr|vf|vfq)\b/i;
    function iptvTextOf(x) {
        var c = (D.catOf && D.catOf(x)) || {};
        return String(x.name || x.title || "") + " " + String(c.raw || c.name || "") + " " + String(c.tag || "");
    }
    /* Korean rows are for the Korean sound (Sunil, 1.5.0.86): a playlist copy that says it is a dub, or names an Indian
       language, stays out even from a "Korean" category ("Korean Hindi Dubbed"). Search still finds it. */
    function hasDubTag(txt) { return /\bdub(?:bed|bing|s)?\b/i.test(String(txt).replace(/_/g, " ")); }
    var KO_DUB = /\b(?:hindi|hin|telugu|tel|tamil|tam|malayalam|kannada|bengali|bangla|marathi|punjabi|urdu)\b/i;
    function isKoreanDub(txt, lang) { return lang === "ko" && (hasDubTag(txt) || KO_DUB.test(String(txt).replace(/_/g, " "))); }
    function isWrongLangIptv(x, targetLang) {
        if (!x || x.virtual || !targetLang) return false;
        var txt = iptvTextOf(x);
        if (isKoreanDub(txt, targetLang)) return true;
        if (targetLang === "en") {
            if (NON_EN_IPTV.test(txt)) return true;
            var ks = Object.keys(CAT_RE);
            for (var i = 0; i < ks.length; i++) {
                if (CAT_RE[ks[i]].test(txt)) return true;
            }
            return false;
        }
        var ownRe = CAT_RE[targetLang];
        if (ownRe && ownRe.test(txt)) return false;
        var keys = Object.keys(CAT_RE);
        for (var j = 0; j < keys.length; j++) {
            if (keys[j] !== targetLang && CAT_RE[keys[j]].test(txt)) return true;
        }
        return false;
    }
    function pickLangHit(x, targetLang) {
        if (!x || CAM.test(x.name || x.title || "")) return null;
        if (!isWrongLangIptv(x, targetLang)) return x;
        var vs = x.versions || [];
        for (var i = 0; i < vs.length; i++) {
            var v = vs[i];
            if (v && !CAM.test(v.name || v.title || "") && !isWrongLangIptv(v, targetLang)) return v;
        }
        return null;
    }

    var pending = 0, feedWave = {}, mineByFeed = {}, feedGen = 0;
    function queueFeedWave(f, first, mine, start) {
        var S2 = TV.stremio;
        if (!f || !S2 || !S2.account() || feedWave[f.key] > 0) return 0;
        var refs = lists[f.key] || [], type = f.kind === "series" ? "series" : "movie", myGen = feedGen;
        var curMine = mine || mineByFeed[f.key];
        // Background Home waves stay within the feed's initial page depth (pageCount * 20) so cached 200-item See-All
        // pages never flood the probe queue after returning to Home; See All (first=true) still probes all refs.
        var maxRefs = first ? refs.length : Math.min(refs.length, pageCount(f) * 20);
        var cap = TV.SMALL ? 12 : 24, added = 0;
        for (var i = start || 0; i < maxRefs && added < cap; i++) {
            var r = refs[i];
            if (!r || !r.id || r.localOnly || (curMine && curMine[r.id])) continue;
            var l = r.l || f.lang || "", te = l === "te";
            REFS[(type === "series" ? "s" : "m") + r.id] = r;
            if (l === "id") LOW[(type === "series" ? "s" : "m") + r.id] = 1;
            if (S2.rememberTmdb) S2.rememberTmdb(type, r.id, r.t || r.o || "", r.y || 0, r.o || "", l || "");
            if (S2.knownHas(type, r.id) !== null) continue;
            added++;
            pending++;
            feedWave[f.key] = (feedWave[f.key] || 0) + 1;
            (function (r0, te0, f0, g0, fst0) {
                S2.wantHas(type, r0.id, function (v) {
                    if (v) { probed(); if (te0) S2.imdbOf(type, r0.id).then(markTe); }
                    if (g0 !== feedGen) return;
                    if (feedWave[f0.key] > 0) feedWave[f0.key]--;
                    if (!feedWave[f0.key]) {
                        setTimeout(function () {
                            var keepDeep = !!(fst0 && view && view.inGrid && view.inGrid());
                            if (g0 !== feedGen || !lists[f0.key] || !lists[f0.key].length) return;
                            // Recommendation feeds are transient, never registered in byKey.
                            // Advance even after an all-miss wave, without retrying its failures.
                            if (f0.recommendations) {
                                if (lists[f0.key] === refs && i < maxRefs) queueFeedWave(f0, false, mineByFeed[f0.key], i);
                            } else if (byKey[f0.key] === f0) queueFeedWave(f0, keepDeep, mineByFeed[f0.key]);
                        }, 250);
                    }
                }, !!fst0);
            })(r, te, f, myGen, first);
        }
        if (added && TV.vodTrace) TV.vodTrace("WAVE", "f=" + f.key + " added=" + added + " cap=" + cap + " refs=" + maxRefs + "/" + refs.length + " first=" + !!first);
        return added;
    }
    // Why a show with a new season is in its row or not, for the Diagnostic Log (once per change)
    var seasonTrace = {};
    function traceSeasons(f, refs, mine, hits) {
        if (!TV.vodTrace) return;
        var copies = {};
        hits.forEach(function (x) { if (x._ref) copies[x._ref.id] = 1; });
        var line = refs.slice(0, 40).map(function (r) {
            var known = TV.stremio ? TV.stremio.knownHas("series", r.id) : null;
            return r.id + " " + String(r.t || r.o || "").slice(0, 24) + " S" + (r.sn || "?") + " " + (r.s || "") + " " +
                (mine[r.id] ? "playlist" : known === true ? "source" : known === false ? "no source" : "not checked") + (copies[r.id] && !mine[r.id] ? " (copy left out)" : "");
        }).join("; ");
        if (seasonTrace[f.key] === line) return;
        seasonTrace[f.key] = line;
        TV.vodTrace("ROW", "f=" + f.key + " " + line);
    }
    function itemsOf(f, max, first, readOnly) {
        var refs = lists[f.key] || [];
        if (max) refs = refs.slice(0, max);
        if (!refs.length) return Promise.resolve([]);
        // Kids: every title of a kids feed (or of the kids recommendations) may show, whichever source plays it
        if (kidsOn() && (String(f.key).indexOf("kids_") === 0 || f.key === "recm" || f.key === "recs")) {
            refs.forEach(function (r) { TV.profiles.markSafe(f.kind, r.id); });
        }
        return D.findTitles(f.kind, refs, true).then(null, function () { return []; }).then(function (hits) {
            var mine = {}, mineList = {}, used = {}, out = [];
            hits.forEach(function (x) {
                if (!x._ref) return;
                var picked = pickLangHit(x, x._ref.l || f.lang || "");
                if (!picked) return;
                var rid = x._ref.id;
                if (!mineList[rid]) mineList[rid] = [];
                if (mineList[rid].indexOf(picked) < 0) mineList[rid].push(picked);
            });
            Object.keys(mineList).forEach(function (rid) {
                var arr = mineList[rid];
                if (arr.length === 1) { mine[rid] = arr[0]; return; }
                arr.sort(function (a, b) {
                    var qa = /\b(4k|2160p|uhd)\b/i.test(a.name || "") ? 2 : /\b(1080p|fhd)\b/i.test(a.name || "") ? 1 : 0;
                    var qb = /\b(4k|2160p|uhd)\b/i.test(b.name || "") ? 2 : /\b(1080p|fhd)\b/i.test(b.name || "") ? 1 : 0;
                    return qb - qa;
                });
                var best = arr[0], vs = [];
                arr.forEach(function (v) {
                    (v.versions && v.versions.length ? v.versions : [v]).forEach(function (u) {
                        if (u && vs.indexOf(u) < 0) vs.push(u);
                    });
                });
                if (vs.length > 1) {
                    var copy = {};
                    Object.keys(best).forEach(function (k) { copy[k] = best[k]; });
                    copy.versions = vs;
                    mine[rid] = copy;
                } else {
                    mine[rid] = best;
                }
            });
            mineByFeed[f.key] = mine;
            var type = f.kind === "series" ? "series" : "movie", S2 = TV.stremio;
            var hasUnknown = false, maxScan = first ? refs.length : Math.min(refs.length, pageCount(f) * 20);
            refs.forEach(function (r, idx) {
                var x = mine[r.id], l = r.l || f.lang || "", te = l === "te";
                REFS[(type === "series" ? "s" : "m") + r.id] = r;
                if (l === "id") LOW[(type === "series" ? "s" : "m") + r.id] = 1;
                if (!x) {
                    if (!S2 || !S2.account()) return;
                    if (S2.rememberTmdb) S2.rememberTmdb(type, r.id, r.t || r.o || "", r.y || 0, r.o || "", l || "");
                    var known = r.localOnly ? !!(S2.confirmedHas && S2.confirmedHas(type, r.id)) : S2.knownHas(type, r.id);
                    if (known === null) { if (idx < maxScan) { hasUnknown = true; pending++; } return; }
                    if (known !== true) return;
                    if (te && !r.localOnly) S2.imdbOf(type, r.id).then(markTe);
                }
                x = x || virtual(f.kind, r);
                if (!x || used[x.id]) return;
                used[x.id] = 1;
                if (type === "series") AIR[x.id] = Math.max(AIR[x.id] || 0, Date.parse(r.s || r.d) || 0);
                if (r.ov && !x.plot) x.plot = r.ov;
                if (r.g && r.g.length && !(x._genres && x._genres.length)) x._genres = genreNamesOf(r.g);
                if (l && l !== "en") SOUND_LANG[x.id] = l;
                out.push(x);
            });
            if (hasUnknown && !readOnly) queueFeedWave(f, first, mine);
            if (f.seasons) traceSeasons(f, refs, mine, hits);
            return out;
        });
    }

    /* ---------- IPTV Category Merging & Dub Filtering ---------- */
    var DUB = /(\b(hollywood|bollywood|english|eng|hindi|hin)\b.*\bdub(?:bed|bing|s)?\b)|(\bdub(?:bed|bing|s)?\b.*\b(hollywood|bollywood|english|eng|hindi|hin)\b)/i;
    var OK_SOUTH = { te: 1, ta: 1, kn: 1, ml: 1 }, OLANG = "telugu_olang_v2", ol = null, olWait = [], olBusy = 0, olAsked = {};
    var keepOl = TV.debounce(function () {
        var k = Object.keys(ol);
        if (k.length > 3000) k.slice(0, k.length - 3000).forEach(function (x) { delete ol[x]; });
        try { global.localStorage.setItem(OLANG, JSON.stringify(ol)); } catch (e) {}
    }, 2000);
    function olStore() {
        if (!ol) { try { ol = JSON.parse(global.localStorage.getItem(OLANG) || "{}") || {}; } catch (e) { ol = {}; } }
        return ol;
    }
    function olKey(x) { return String(x.title || x.name || "").toLowerCase() + "|" + (x.year || ""); }
    var JUNK = /\b(telugu|tel|tamil|tam|hindi|hin|kannada|kan|malayalam|mal|english|eng|dubbed|dubs?|dual|multi|audio|hq|hd|org|original|uncut|fhd|uhd|4k|1080p|720p|480p)\b/ig;
    function clean(x) {
        var t = TV.smart.title(x.name || x.title || ""), n = String(t.title || "");
        n = n.replace(/^\s*[a-z]{2,3}\s*[-|:]\s*/i, "").replace(/[\[(][^\])]*[\])]/g, " ").replace(JUNK, " ").replace(/\b(19|20)\d\d\b/, " ");
        n = n.replace(/[-|:+_.]+\s*$/, "").replace(/\s+/g, " ").trim();
        var y = t.year || x.year || 0;
        if (!y) { var m = String(x.name || x.title || "").match(/\b(19[5-9]\d|20[0-4]\d)\b/); if (m) y = +m[1]; }
        return { id: x.id, kind: "movie", name: n, title: n, year: y };
    }
    function askOl(x) {
        olBusy++;
        var c = clean(x);
        (c.name ? TV.meta.lookup(c) : Promise.resolve(null)).then(null, function () { return null; }).then(function (m) {
            olBusy--;
            if (m && m.olang) { olStore()[olKey(x)] = m.olang; keepOl(); probed(); }
            pumpOl();
        });
    }
    function pumpOl() { while (olBusy < 2 && olWait.length) askOl(olWait.shift()); }
    function hollywood(x) {
        if (DUB.test(x.name || x.title || "")) return true;
        var l = olStore()[olKey(x)];
        if (l === undefined && TV.meta && TV.meta.enabled() && !olAsked[x.id]) { olAsked[x.id] = 1; olWait.push(x); pumpOl(); }
        return !!l && !OK_SOUTH[l];
    }
    function madeIn(x, lang) {
        if (hasDubTag(x.name || x.title || "")) return false;
        var l = olStore()[olKey(x)];
        if (l === undefined && TV.meta && TV.meta.enabled() && !olAsked[x.id]) { olAsked[x.id] = 1; olWait.push(x); pumpOl(); }
        return !l || l === lang;
    }

    function yearOf(x) {
        if (!x) return 0;
        var y = parseInt(x.year, 10) || 0;
        if (!y && x.released) y = parseInt(String(x.released).slice(0, 4), 10) || 0;
        if (!y && TV.meta && TV.meta.known) {
            var km = TV.meta.known(x);
            if (km && km.year) y = parseInt(km.year, 10) || 0;
        }
        if (!y) {
            var m = String(x.name || x.title || "").match(/\b(19[5-9]\d|20[0-4]\d)\b/);
            if (m) y = parseInt(m[1], 10) || 0;
        }
        return y;
    }

    function iptvRow(kind, lang) {
        var cat = D.catalog && D.catalog(), out = [], seen = {}, re = CAT_RE[lang];
        if (!re || !cat || !cat[kind]) return out;
        var minYear = new Date().getFullYear() - 2;
        cat[kind].cats.forEach(function (c) {
            var n = c.raw || c.name || "";
            if (c.off || c.media || !re.test(n) || (kind === "movies" && (lang === "te" ? DUB.test(n) : hasDubTag(n)))) return;
            D.itemsIn(kind, c.id).forEach(function (x) {
                if (seen[x.id] || CAM.test(x.name || x.title || "") || isKoreanDub(iptvTextOf(x), lang)) return;
                var yr = yearOf(x);
                // Reject classic/catalog re-uploads (e.g. 2001/2008/2018 movies with fresh IPTV added timestamps) from Latest rows
                if (yr > 0 && yr < minYear) return;
                seen[x.id] = 1;
                if (lang !== "en" && !SOUND_LANG[x.id]) SOUND_LANG[x.id] = lang;
                out.push(x);
            });
        });
        out.sort(function (a, b) { return (yearOf(b) || 0) - (yearOf(a) || 0) || (b.added || 0) - (a.added || 0); });
        if (kind === "movies") {
            out = out.slice(0, 120).filter(function (x) {
                return lang === "te" ? !hollywood(x) : madeIn(x, lang);
            });
        }
        return out.slice(0, 60);
    }


    // The provider catalogue is already on this device. Build a bounded selection once
    // per catalogue/profile, without discovering titles or requesting individual details.
    var localIndex = null;
    var localGenre = GENRES.map(function (g) {
        var label = g.id === 878 ? "sci[ -]?fi|science fiction" : g.id === 16 ? "animation|animated|cartoons?" :
            g.id === 10751 ? "family|kids|children" : g.name;
        return { id: g.id, re: new RegExp("\\b(" + label + ")\\b", "i") };
    });
    function categoryLanguage(c) {
        var text = (c.raw || c.name || "").replace(/_/g, " "), matches = [];
        // A country prefix (IN, US, etc.) must not override an explicit language.
        LANGUAGES.forEach(function (l) {
            if (new RegExp("\\b" + l.name + "\\b", "i").test(text)) matches.push(l.code);
        });
        if (matches.length) return matches.length === 1 ? matches[0] : "";
        if (/\b(eng|en|hollywood)\b/i.test(text)) matches.push("en");
        Object.keys(CAT_RE).forEach(function (code) {
            // "IND" alone can mean India. Require a stronger signal for Indonesian.
            if (code === "id" ? /indonesia|\bid\b/i.test(text) : CAT_RE[code].test(text)) matches.push(code);
        });
        if (matches.length) return matches.length === 1 ? matches[0] : "";
        if (/\b(usa?|uk|gb)\b/i.test(text)) return "en";
        return LANG_MAP[c.lang] && !/^(IN|IND)$/i.test(c.tag || "") ? c.lang : "";
    }
    /* The playlist categories of your Home languages, for the hourly check (data.js hotRefresh): each language in turn,
       its smallest category first, so one language with huge categories does not leave the others out */
    TV.homeCategories = function (kind) {
        var cat = D.catalog && D.catalog(), out = [], taken = {};
        if (!cat || !cat[kind]) return out;
        var lists = getCfg().languages.filter(function (l) { return l.type !== (kind === "movies" ? "series" : "movies"); }).map(function (l) {
            return cat[kind].cats.filter(function (c) {
                var n = c.raw || c.name || "";
                if (c.off || c.media || c.adult || (kidsOn() && !TV.profiles.kidsCatOk(c))) return false;
                if (l.code === "te" && kind === "movies" ? DUB.test(n) : hasDubTag(n)) return false;
                return (CAT_RE[l.code] && CAT_RE[l.code].test(n)) || categoryLanguage(c) === l.code;
            }).sort(function (a, b) { return a.count - b.count; });
        });
        for (var i = 0, more = true; more; i++) {
            more = false;
            lists.forEach(function (l) { if (l[i]) { more = true; if (!taken[l[i].id]) { taken[l[i].id] = 1; out.push(l[i]); } } });
        }
        return out;
    };
    function genreCodes(text) {
        return localGenre.filter(function (g) { return g.re.test(text); }).map(function (g) { return g.id; });
    }
    function providerIndex(cfg) {
        var cat = D.catalog && D.catalog(), kids = kidsOn(), year = new Date().getFullYear();
        if (localIndex && localIndex.catalog === cat && localIndex.year === year) return localIndex;
        var limit = 60, buckets = [];
        // Keep only the best candidates per row, even on large playlists.
        // Never attach local facts to virtual TMDB ids or to the provider's items.
        function offer(list, r, recent) {
            function ahead(other) {
                return recent && other.y !== r.y ? r.y > other.y : (+r.item.added || 0) > (+other.item.added || 0);
            }
            if (list.length === limit && !ahead(list[list.length - 1].ref)) return;
            var k = D.versionKey ? D.versionKey(r.item) : r.item.id;
            var lo = 0, hi = list.length;
            while (lo < hi) {
                var mid = (lo + hi) >> 1;
                if (!ahead(list[mid].ref)) lo = mid + 1;
                else hi = mid;
            }
            var prev = -1;
            for (var i = 0; i < list.length; i++) if (list[i].k === k) { prev = i; break; }
            if (prev >= 0 && prev < lo) return;
            if (prev >= 0) list.splice(prev, 1);
            list.splice(lo, 0, { k:k, ref:r });
            if (list.length > limit) list.pop();
        }
        localIndex = { catalog: cat, refs: Object.create(null), rows: [], year: year };
        if (!cat || !cfg.languages.length) return localIndex;
        ROWDEFS.forEach(function () { buckets.push([[], []]); });
        ["movies", "series"].forEach(function (kind) {
            var part = cat[kind];
            if (!part) return;
            var movie = kind === "movies", targets = Object.create(null);
            cfg.languages.forEach(function (l) {
                if (l.type === (movie ? "series" : "movies")) return;
                targets[l.code] = [];
                ROWDEFS.forEach(function (d, i) {
                    if (d.tmdbOnly || d.kind !== kind || (d.lang && d.lang !== l.code)) return;
                    targets[l.code].push({ lists: buckets[i], genres: d.genre ? [d.genre] : l.genres });
                });
            });
            if (!Object.keys(targets).length) return;
            (part.cats || []).forEach(function (c) {
                if (c.off || c.media || c.adult || (kids && !TV.profiles.kidsCatOk(c))) return;
                var text = (c.raw || c.name || "").replace(/_/g, " ");
                if (hasDubTag(text)) return;
                var lang = categoryLanguage(c);
                if (lang && !targets[lang]) return;
                var cg = genreCodes(text);
                D.itemsIn(kind, c.id).forEach(function (x) {
                    if (x.virtual || x.adult || CAM.test(x.name || "") || hasDubTag(x.name || "")) return;
                    var code = (x.iptvLang && (LANG_MAP[x.iptvLang] ? x.iptvLang : categoryLanguage({ name:x.iptvLang }))) || lang;
                    if (!code) {
                        var tag = (x.name || "").match(/^(?:\s*\[)?([a-z]{2,12})\s*[\]|:»\-]/i);
                        if (tag) code = categoryLanguage({ name: tag[1] });
                    }
                    var choice = targets[code];
                    if (!choice || isKoreanDub(iptvTextOf(x), code)) return;
                    var tags = x.genre ? genreCodes(x.genre) : cg;
                    if (!tags.length) tags = cg;
                    if (kids && tags.concat(cg).some(function (g) { return g === 27 || g === 53 || g === 80; })) return;
                    var y = yearOf(x);
                    if (y > year) return;
                    var r = { item:x, y:y, g:tags, l:code, v:+x.rating || 0 };
                    var recent = !!y && y >= year - 2;
                    choice.forEach(function (row) {
                        if (!row.genres.length || row.genres.some(function (g) { return tags.indexOf(g) !== -1; })) {
                            offer(row.lists[recent ? 0 : 1], r, recent);
                        }
                    });
                });
            });
        });
        localIndex.rows = buckets.map(function (pair) {
            return pair.map(function (list) {
                return list.map(function (v) {
                    var r = v.ref;
                    localIndex.refs[r.item.id] = { y:r.y, g:r.g, l:r.l, v:r.v };
                    return r.item;
                });
            });
        });
        return localIndex;
    }

    function liveHome(rows, cat) {
        if (!cat || !cat.live || !cat.live.chans || !cat.live.chans.length || !D.channelsIn) return;
        if (["movies", "series"].some(function (k) { return cat[k] && (cat[k].cats || []).some(function (c) {
            return !c.off && !c.adult && !c.media && (c.count || (cat[k].byCat && (cat[k].byCat[c.id] || []).length));
        }); })) return;
        function allowed(ch) {
            var c = D.catOf(ch);
            return c && !c.adult && !c.off && !D.isChanHidden(ch) && (!kidsOn() || TV.profiles.kidsCatOk(c));
        }
        function channels(title, list) {
            if (!list.length) return;
            rows.push({ kind: "wide", title: T(title), items: list.slice(0, 15).map(function (ch) {
                return { id: ch.id, name: ch.name, channel: ch, channels: list, poster: ch.logo };
            }), make: function (it) { return TV.card.channel(it.channel); } });
        }
        channels("Favorites", D.channelsIn("fav").filter(allowed));
        channels("Recently Watched Channels", D.channelsIn("recent").filter(allowed));
        var all = D.channelsIn("all").filter(allowed), sports = [];
        all.forEach(function (ch) {
            var c = D.catOf(ch);
            if (/\b(sports?|espn|cricket|football|soccer|nba|nfl|tennis)\b/i.test((c.raw || c.name || "") + " " + ch.name)) sports.push(ch);
        });
        channels("Live TV", all);
        if (sports.length && sports.length < all.length) channels("Sports", sports);
    }

    function norm(x) {
        return String(x.title || x.name || "").toLowerCase().replace(/\(\d{4}\)|\[[^\]]*\]/g, "").replace(/[^a-z0-9\u0c00-\u0c7f\uac00-\ud7af]+/g, "");
    }
    function dateOf(x) {
        if (AIR[x.id]) return AIR[x.id];
        var d = x.released ? Date.parse(x.released) : 0;
        if (d) return d;
        var yr = yearOf(x), curYr = new Date().getFullYear();
        if (yr > 0) {
            if (yr < curYr - 1) return Date.UTC(yr, 6, 1);
            if (x.added > 1e9) {
                var addedMs = x.added * (x.added > 1e12 ? 1 : 1000);
                return Math.max(Date.UTC(yr, 0, 1), Math.min(Date.now(), Date.UTC(yr, 11, 31), addedMs));
            }
            return Date.UTC(yr, 6, 1);
        }
        return 0;
    }
    function byDateDesc(items) {
        return items.map(function (x, i) { return { x: x, d: dateOf(x), i: i }; })
            .sort(function (a, b) { return b.d - a.d || a.i - b.i; }).map(function (o) { return o.x; });
    }
    function mergeLatest(iptv, tmdbItems, max) {
        var seen = {}, out = [];
        iptv.concat(tmdbItems).forEach(function (x, i) {
            if (!x || seen[x.id]) return;
            var bareTitle = norm(x), k = bareTitle + "|" + (x.year || "");
            if (bareTitle && seen[k]) return;
            seen[x.id] = 1;
            if (bareTitle) seen[k] = 1;
            out.push({ x: x, d: dateOf(x), i: i });
        });
        out.sort(function (a, b) { return b.d - a.d || a.i - b.i; });
        return out.slice(0, max || 80).map(function (o) { return o.x; });
    }
    function blend(all, max) {
        var out = [], seen = {}, i = 0, more = true;
        while (more && out.length < max) {
            more = false;
            for (var k = 0; k < all.length && out.length < max; k++) {
                var x = all[k][i];
                if (i < all[k].length) more = true;
                if (x && !seen[x.id]) { seen[x.id] = 1; out.push(x); }
            }
            i++;
        }
        return out;
    }
    function watchedMovieSet() {
        var done = Object.create(null), res = TV.load("resume", {}) || {};
        Object.keys(res).forEach(function (id) {
            var r = res[id];
            if (!r || !r.done || r.series || r.ep) return;
            done["@" + id] = 1;
            if (r.taste && r.taste.id) done["m" + r.taste.id] = 1;
            var m = /\|mt(\d+)$/.exec(id);
            if (m) done["m" + m[1]] = 1;
        });
        return done;
    }
    function watchedMoviesLast(items) {
        if (!items || items.length < 2) return items || [];
        var done = watchedMovieSet(), fresh = [], seen = [];
        for (var i = 0; i < items.length; i++) {
            var x = items[i];
            var isWatched = false;
            if (x && x.kind === "movie") {
                var tid = (x._ref && x._ref.id) || x.tmdb;
                isWatched = !!(D.watched && D.watched(x)) || !!done["@" + x.id] || !!(tid && done["m" + tid]);
            }
            if (isWatched) seen.push(x); else fresh.push(x);
        }
        return seen.length ? fresh.concat(seen) : items;
    }
    function rowItems(def, by) {
        var items = blend(def.feeds.map(function (k) { return by[k] || []; }), 2000);
        if (def.chronological) {
            items = items.map(function (x, i) { return { x: x, d: dateOf(x), i: i }; })
                .sort(function (a, b) { return (a.d || 9e15) - (b.d || 9e15) || a.i - b.i; })
                .map(function (o) { return o.x; });
        } else if (def.byDate) {
            items = byDateDesc(items);
        }
        if (def.iptv) items = mergeLatest(iptvRow("movies", def.lang), items, 2000);
        if (def.kind !== "series") items = watchedMoviesLast(items);
        return items;
    }

    /* ---------- Recommended for You ---------- */
    var REC = "aura_rec_v1", REC_TTL = 12 * 3600 * 1000, recBusy = false, recGeneration = 0;
    var SEEN = "aura_seen_v1", seen = null;
    function seenStore() { if (!seen) { try { seen = JSON.parse(global.localStorage.getItem(pk(SEEN)) || "{}") || {}; } catch (e) { seen = {}; } } return seen; }
    function bare(t) {
        var n = String((TV.smart && TV.smart.title ? TV.smart.title(String(t || "")).title : t) || "");
        return n.toLowerCase().replace(/^\s*[a-z]{2,3}\s*[-|:]\s*/, "").replace(/[\[(][^\])]*[\])]/g, "").replace(/\b(19|20)\d\d\b/, "").replace(/[^a-z0-9\u0c00-\u0c7f\uac00-\ud7af]+/g, "");
    }
    function noteSeen() {
        var s = seenStore(), n = Object.keys(s).length;
        ["movies", "series"].forEach(function (k) {
            D.recentlyWatched(k).forEach(function (it) {
                var id = it.tmdb || (it._ref && it._ref.id), nm = bare(it.title || it.name);
                if (id) s[(k === "series" ? "s" : "m") + id] = 1;
                if (nm) s["n:" + nm] = 1;
            });
        });
        if (Object.keys(s).length !== n) { try { global.localStorage.setItem(pk(SEEN), JSON.stringify(s)); } catch (e) {} }
        return s;
    }
    function watchedBefore(kind, id, names) {
        var s = seenStore();
        if (id && s[(kind === "series" || kind === "s" ? "s" : "m") + id]) return true;
        return names.some(function (t) { var b = t && bare(t); return b && s["n:" + b]; });
    }
    // Include manual ticks and episodes, which recentlyWatched omits or limits.
    // Keep this transient so unmarking a manual tick takes effect immediately.
    var recProgress = null;
    function progressIndex() {
        var done = Object.create(null), resume = TV.load("resume", {}) || {}, catalog = D.catalog && D.catalog();
        Object.keys(resume).forEach(function (id) {
            var r = resume[id];
            if (!r || !(r.done || r.replayed || r.upNext || r.pos > 0)) return;
            var parent = r.item || id, match = /\|([ms])t(\d+)$/.exec(parent);
            done["@" + parent] = true;
            if (match) done[match[1] + match[2]] = true;
            if (r.taste && r.taste.k) done[r.taste.k] = true;
            var group = catalog && (r.series || r.ep ? catalog.series : catalog.movies);
            var item = group && group.byId && group.byId[parent];
            if (item) done[TV.taste.key(item)] = true;
        });
        return done;
    }
    function notWatched(x) {
        if (!recProgress) recProgress = progressIndex();
        if (recProgress["@" + x.id] || recProgress[TV.taste.key(x)] || (D.watched && D.watched(x))) return false;
        var r = D.resumeOf(x.id);
        if (r && (r.done || r.pos > 0 || r.upNext || r.replayed)) return false;
        return !watchedBefore(x.kind, (x._ref && x._ref.id) || x.tmdb, [x.name || x.title, x._ref && x._ref.t, x._ref && x._ref.o]);
    }
    function tmdbOf(it) {
        var id = it.tmdb || (it._ref && it._ref.id);
        if (id) return Promise.resolve(+id);
        return TV.meta && TV.meta.enabled() ? TV.meta.lookup(it).then(function (m) { return m && m.tmdbId; }, function () { return 0; }) : Promise.resolve(0);
    }
    var cachedRec, recProfile;
    function readRec() {
        var profile = pk(REC);
        if (recProfile !== profile) {
            recProfile = profile;
            try { cachedRec = JSON.parse(global.localStorage.getItem(profile) || "null"); }
            catch (e) { cachedRec = null; }
        }
        return cachedRec;
    }
    function recMatch(r, kind, cfg) {
        var l = r.original_language, entry = findLangEntry(cfg, l);
        if (!entry) return false;
        if (kidsOn() && !TV.profiles.kidsTmdbOk(r)) return false;
        if (kind === "movie" && entry.type === "series") return false;
        if (kind === "tv" && entry.type === "movies") return false;
        var rel = String(r.release_date || r.first_air_date || "");
        var relYr = parseInt(rel.slice(0, 4), 10) || 0;
        if (!relYr || relYr <= 2005) return false;
        if (Date.parse(rel) > Date.now()) return false;
        var g = r.genre_ids || [];
        var excl = kidsOn() ? [99, 10763, 10764, 10767] : [99, 10762, 10763, 10764, 10767];
        for (var ei = 0; ei < excl.length; ei++) {
            if (g.indexOf(excl[ei]) >= 0 && entry.genres.indexOf(excl[ei]) < 0) return false;
        }
        if (entry.genres.length) {
            var ok = false;
            if (kind === "movie") {
                for (var i = 0; i < entry.genres.length; i++) if (g.indexOf(entry.genres[i]) >= 0) { ok = true; break; }
            } else {
                for (var j = 0; j < entry.genres.length; j++) {
                    var gm = GENRE_MAP[entry.genres[j]];
                    var tvParts = String(gm ? gm.tv : entry.genres[j]).split("|");
                    for (var k = 0; k < tvParts.length; k++) if (g.indexOf(+tvParts[k]) >= 0) { ok = true; break; }
                    if (ok) break;
                }
            }
            if (!ok) return false;
        }
        return true;
    }
    var tasteModel, tasteDay, recRetry = 0, pages = new Map(), activeRec = [];
    function preferences() {
        var today = TV.taste.day();
        if (!tasteModel || tasteDay !== today) {
            tasteDay = today;
            noteSeen();
            tasteModel = TV.taste.model(D.recentlyWatched("movies").concat(D.recentlyWatched("series")), myListItems(), homeRef);
        }
        return tasteModel;
    }
    function resetTaste() {
        recGeneration++; recBusy = false; recRetry = 0; tasteModel = null; recProgress = null;
    }
    TV.homeTasteChanged = function () { resetTaste(); view.tasteChanged(); };
    D.onChange(function (what) {
        if (what === "hidden" || what === "catalog") localIndex = null;
        if (what === "resume" || what === "mylist" || what === "hidden" || what === "catalog") resetTaste();
    });
    // One public TMDB page per distinct seed. Retain a small working set so a new
    // Like doesn't fetch the other seven pages again. Failed pages are retryable.
    function recPage(kind, id) {
        var url = API + "/" + kind + "/" + id + "/recommendations?language=" + (TV.locale || "en-US") + "&page=1";
        var hit = pages.get(url);
        if (hit && Date.now() < hit.until) return hit.work;
        if (pages.size >= 24) pages.delete(pages.keys().next().value);
        var item = { until: Date.now() + REC_TTL };
        item.work = tmdb(url).then(function (j) {
            if (!j || !Array.isArray(j.results)) throw new Error("Missing recommendations");
            return j.results;
        }).catch(function (e) { if (pages.get(url) === item) pages.delete(url); throw e; });
        pages.set(url, item);
        return item.work;
    }
    function rankRecommendations(all, cfg, model) {
        var used = {}, candidates = {}, T = TV.taste, today = T.day();
        model.liked.forEach(function (f) { used[f.k] = true; });
        (model.disliked || []).forEach(function (f) { used[f.k] = true; });
        all.forEach(function (a) { if (a.id) used[(a.kind === "tv" ? "s" : "m") + a.id] = true; });
        all.forEach(function (a) {
            a.list.forEach(function (r, i) {
                var k = (a.kind === "tv" ? "s" : "m") + r.id;
                if (!r.id || used[k] || !recMatch(r, a.kind, cfg) || !(r.poster_path || r.backdrop_path) ||
                    watchedBefore(k.charAt(0), r.id, [r.title || r.name, r.original_title || r.original_name])) return;
                var c = candidates[k];
                if (!c) {
                    var b = ref(r); b.k = k.charAt(0);
                    var x = { title:b.t, year:b.y, tmdb:b.id, kind:b.k === "s" ? "series" : "movie" };
                    var m = TV.meta && TV.meta.known && TV.meta.known(x);
                    var f = T.facts(x, m && +m.tmdbId === +b.id ? m : null, b);
                    var affinity = model.affinity(f);
                    var available = TV.stremio && TV.stremio.badge && TV.stremio.badge(f.series ? "series" : "movie", b.id);
                    c = candidates[k] = { ref:b, affinity:affinity, score:18 * affinity + 8 * T.vote(b) + (available ? 8 : 0),
                        random:T.novelty(k, today), hits:0 };
                }
                c.score += a.weight * (20 - i * 0.5 + (c.hits++ ? 10 : 0));
            });
        });
        // A fifth of slots favor discovery within the user's allowed categories.
        var pool = Object.keys(candidates).map(function (k) { return candidates[k]; });
        var list = [], languages = {}, genres = {};
        while (list.length < 80 && pool.length) {
            var explore = list.length % 5 === 4, best = 0, high = -Infinity;
            pool.forEach(function (c, i) {
                var b = c.ref, value = c.score - (languages[b.l] || 0) * 2 - (genres[b.g[0]] || 0) * 2;
                if (explore) value = value * 0.35 + 18 * c.random - 15 * c.affinity;
                if (value > high) { best = i; high = value; }
            });
            var b = pool.splice(best, 1)[0].ref;
            // Fill gaps from already playable titles without increasing the 40-title probe budget.
            if (list.length >= 40) b.localOnly = true;
            list.push(b);
            languages[b.l] = (languages[b.l] || 0) + 1;
            if (b.g.length) genres[b.g[0]] = (genres[b.g[0]] || 0) + 1;
        }
        return list;
    }
    function loadRec(changed) {
        if (!key()) return;
        var cfg = getCfg();
        if (!cfg.showRecommended || !cfg.languages.length) return;
        var model = preferences(), seeds = model.seeds, c = readRec();
        var sig = JSON.stringify([4, TV.locale, kidsOn(), cfg.categories, !!model.likesActive, seeds.map(function (s) {
            return [s.f.k, Math.round(s.weight * 100)];
        }), model.liked.map(function (s) { return s.k; }), (model.disliked || []).map(function (s) { return s.k; })]);
        function show(list) {
            // Retain the cache identity across redraws so a running probe wave stays valid.
            activeRec = list || [];
            list = activeRec.filter(function (r) { return r && (+r.y || 0) > 2005; });
            lists.recm = list.filter(function (r) { return r.k === "m"; });
            lists.recs = list.filter(function (r) { return r.k === "s"; });
        }
        if (!seeds.length) { if (activeRec.length) show([]); return; }
        if (c && c.sig === sig && c.list) {
            if (activeRec !== c.list) show(c.list);
            if (Date.now() - c.at < REC_TTL) return;
        }
        if (recBusy || !key() || Date.now() < recRetry) return;
        recBusy = true;
        var generation = recGeneration, failed = false, profile = pk(REC);
        function valid() { return generation === recGeneration && profile === pk(REC); }
        Promise.all(seeds.map(function (seed) {
            var kind = seed.f.series ? "tv" : "movie";
            return (seed.f.id ? Promise.resolve(seed.f.id) : tmdbOf(seed.item)).then(function (id) {
                if (!id || !valid()) return { list:[] };
                return recPage(kind, id).then(function (list) { return { kind:kind, id:id, list:list, weight:seed.weight }; });
            }).catch(function () { failed = true; return { list:[] }; });
        })).then(function (all) {
            if (!valid()) return;
            var list = rankRecommendations(all, cfg, model);
            recBusy = false;
            if (failed) recRetry = Date.now() + 60000;
            if (failed && (!list.length || (c && c.sig === sig && c.list && c.list.length > list.length))) return;
            if (!failed) {
                cachedRec = { at:Date.now(), sig:sig, list:list };
                try { global.localStorage.setItem(profile, JSON.stringify(cachedRec)); } catch (e) {}
            }
            show(list);
            changed();
        }).catch(function (e) {
            if (valid()) { recBusy = false; recRetry = Date.now() + 60000; TV.log("homevod: recommendations: " + e.message); }
        });
    }
    function recItems(readOnly) {
        var order = {};
        activeRec.forEach(function (r, i) { if (r) order[r.k + r.id] = i; });
        return Promise.all([itemsOf({ key: "recm", kind: "movies", recommendations: true }, 0, false, !!readOnly), itemsOf({ key: "recs", kind: "series", recommendations: true }, 0, false, !!readOnly)]).then(function (l) {
            function rank(x) { var id = (x._ref && x._ref.id) || x.tmdb, k = (x.kind === "series" ? "s" : "m") + id; return order[k] === undefined ? 999 : order[k]; }
            return l[0].concat(l[1]).filter(notWatched).sort(function (a, b) { return rank(a) - rank(b); }).slice(0, 40);
        });
    }

    // Prefer direct recommendations. If too few survive availability and profile
    // filters, rank the titles already resolved for Home. No lookup or probe here.
    function completeRecommendations(primary, by, cfg, model, localOnly) {
        if (!model.seeds.length && !model.likesActive) return [];
        var used = Object.create(null), local = Object.create(null), T = TV.taste;
        function exclude(f) {
            used[f.k] = true;
            if (f.local != null) local[(f.series ? "s@" : "m@") + f.local] = true;
        }
        model.liked.forEach(exclude);
        model.disliked.forEach(exclude);
        model.seeds.forEach(function (a) { exclude(a.f); });
        function accept(x) {
            var k = T.key(x);
            if (used[k] || used["@" + x.id] || local[T.key({ kind:x.kind, id:x.id })] ||
                (D.isHidden && D.isHidden(x)) || !notWatched(x)) return false;
            used[k] = used["@" + x.id] = true;
            return true;
        }
        var out = primary.filter(accept);
        if (out.length >= ROW_MAX) return out;
        var pool = [], today = T.day();
        Object.keys(by).forEach(function (feed) {
            by[feed].forEach(function (x) {
                var r = homeRef(x) || x._ref, kind = x.kind === "series" ? "tv" : "movie";
                if (localOnly) {
                    // Already filtered against this profile, including media type, Kids and genres.
                    if (!r || x.srvDone || !accept(x)) return;
                } else if (!r || !r.id || used[T.key(x)] || !(x.poster || x.backdrop) ||
                    !recMatch({ original_language:r.l, release_date:r.d, genre_ids:r.g }, kind, cfg) || !accept(x)) return;
                var score = 18 * model.affinity(T.facts(x, null, r)) + 8 * (localOnly ? Math.min(10, r.v || 5) / 10 : T.vote(r)) + T.novelty(T.key(x), today);
                pool.push({ x:x, score:score });
            });
        });
        pool.sort(function (a, b) { return b.score - a.score; });
        for (var i = 0; i < pool.length && out.length < ROW_MAX; i++) out.push(pool[i].x);
        return out;
    }

    /* ---------- New Episodes (the 10 series watched last: every hour; the next 10: every 3 hours) ---------- */
    var NEWEP = "aura_newep_v1", NEW_FAST = 3600 * 1000, NEW_RETRY = 15 * 60 * 1000, NEW_TTL = 3 * 3600 * 1000, NEW_DAYS = 60, checking = {}, newEp = null;
    function newEpStore() {
        if (!newEp) { try { newEp = JSON.parse(global.localStorage.getItem(pk(NEWEP)) || "{}") || {}; } catch (e) { newEp = {}; } }
        return newEp;
    }
    function keepNewEp() {
        var k = Object.keys(newEp);
        if (k.length > 60) k.sort(function (a, b) { return newEp[a].at - newEp[b].at; }).slice(0, k.length - 60).forEach(function (x) { delete newEp[x]; });
        try { global.localStorage.setItem(pk(NEWEP), JSON.stringify(newEp)); } catch (e) {}
    }
    function epAfter(it, r, seasons) {
        var all = [], now = Date.now(), isIptv = !it.virtual;
        Object.keys(seasons || {}).forEach(function (k) { all = all.concat(seasons[k] || []); });
        all = all.filter(function (e) {
            var s = isNaN(+e.season) ? 1 : +e.season;
            return (isIptv ? s >= 0 : s > 0) && !(e.released && Date.parse(e.released) > now);
        });
        var hasNum = all.some(function (e) { return +e.episode > 0; });
        if (hasNum) all.sort(function (a, b) { return (isNaN(+a.season) ? 1 : +a.season) - (isNaN(+b.season) ? 1 : +b.season) || (+a.episode || 0) - (+b.episode || 0); });
        var wi = -1, w = null, m;
        all.forEach(function (e, idx) { if (wi < 0 && String(e.id) === String(r.ep)) { wi = idx; w = e; } });
        if (!w && (m = String(r.ep || "").match(/:(\d+):(\d+)$/))) w = { season: +m[1], episode: +m[2] };
        if (!w) return null;
        var ws = isNaN(+w.season) ? 1 : +w.season, we = +w.episode || 0;
        var byNum = all.filter(function (e) {
            var es = isNaN(+e.season) ? 1 : +e.season, ee = +e.episode || 0;
            return (es > ws || (es === ws && ee > we)) && !D.watched(it, e);
        })[0] || null;
        if (byNum) return byNum;
        return wi >= 0 ? all.slice(wi + 1).filter(function (e) { return !D.watched(it, e); })[0] || null : null;
    }
    function checkNew(it, r, found) {
        if (checking[it.id]) return;
        checking[it.id] = true;
        // no answer: the episode already found stays, and the series is asked again in a quarter of an hour
        function failed() {
            checking[it.id] = false;
            var had = newEpStore()[it.id];
            newEp[it.id] = { at: Date.now(), last: r.at, ep: had && had.last === r.at ? had.ep : null, fail: 1 };
            keepNewEp();
        }
        function keep(ep) {
            checking[it.id] = false;
            var had = newEpStore()[it.id];
            newEp[it.id] = { at: Date.now(), last: r.at, ep: ep ? { season: +ep.season, episode: +ep.episode, title: ep.title || "" } : null };
            keepNewEp();
            if (ep && !(had && had.ep && had.last === r.at && had.ep.season === +ep.season && had.ep.episode === +ep.episode)) found();
        }
        D.seriesInfo(it).then(function (info) { var s = info && info.seasons; if (s && Object.keys(s).length) keep(epAfter(it, r, s)); else failed(); }, failed);
    }
    function newEpisodes(found, readOnly) {
        var out = [], now = Date.now(), store = newEpStore();
        D.recentlyWatched("series").slice(0, 20).forEach(function (it, idx) {
            var r = D.resumeOf(it.id);
            if (!r || !r.series || !r.done || r.upNext || r.manual || now - r.at > NEW_DAYS * 864e5) return;
            var c = store[it.id], ttl = c && c.fail ? NEW_RETRY : idx < 10 ? NEW_FAST : NEW_TTL;
            if (!readOnly && (!c || c.last !== r.at || now - c.at > ttl)) checkNew(it, r, found);
            if (c && c.last === r.at && c.ep) out.push({ item: it, resume: r, newEp: c.ep });
        });
        return out;
    }
    setInterval(function () {
        if (document.hidden || !view) return;
        if (TV.waveMoving || (TV.keyAt && Date.now() - TV.keyAt < 5000)) return;
        if (TV.player && TV.player.current && TV.player.current()) return;      // nothing is asked while a video plays
        newEpisodes(function () { view.changed(); });
    }, 5 * 60 * 1000);

    /* ---------- My List ---------- */
    function myListItems() {
        var ids = D.myList ? D.myList() : [];
        if (!ids.length) return [];
        var byId = {};
        D.itemsIn("movies", "mylist").concat(D.itemsIn("series", "mylist")).forEach(function (x) {
            if (x && x.id) byId[x.id] = x;
        });
        return watchedMoviesLast(ids.map(function (id) { return byId[id]; }).filter(Boolean));
    }

    /* ---------- Unified Home View (TV.views.home) ---------- */
    function makeView() {
        var v = TV.vodView({
            myListItems: myListItems,
            hero: function (rows, previous) { return TV.taste.hero(rows, preferences(), homeRef, previous, !key()); },
            id: ID,
            lang: function (it) {
                var l = (localIndex && localIndex.refs[it.id] && localIndex.refs[it.id].l) || it.tLang || it.wLang || (it.isTeluguTmdb ? "te" : "") || SOUND_LANG[it.id] || "";
                return LANG_MAP[l] || "";
            },
            kicker: function (it) {
                var l = (localIndex && localIndex.refs[it.id] && localIndex.refs[it.id].l) || it.tLang || it.wLang || (it.isTeluguTmdb ? "te" : "") || SOUND_LANG[it.id] || "";
                return (l && LANG_MAP[l]) || "Home";
            },
            start: function () {
                loadAll(v.changed);
                loadRec(v.changed);
            },
            data: function (readOnly) {
                pending = 0;
                var cfg = getCfg(), feedsSnap = FEEDS.slice(), rowsSnap = ROWDEFS.slice();
                var local = !key();
                var index = local ? providerIndex(cfg) : null;
                if (local) feedsSnap = [];
                else localIndex = null;
                var tasks = feedsSnap.map(function (f) { return itemsOf(f, (lists[f.key] || []).length, false, !!readOnly); });
                var recPromise = !local && cfg.showRecommended && cfg.languages.length ? recItems(!!readOnly) : Promise.resolve([]);
                var traktDefs = rowsSnap.filter(function (d) { return d && d.traktRow; });
                var traktTasks = (traktDefs.length && TV.trakt && TV.trakt.rowData)
                    ? traktDefs.map(function (d) {
                        return TV.trakt.rowData(d.traktRow, !!readOnly)
                            .then(function (r) { return r; }, function () { return null; });
                    })
                    : [];
                var mdbDefs = rowsSnap.filter(function (d) { return d && d.mdblistRow; });
                var mdbTasks = (mdbDefs.length && TV.mdblist && TV.mdblist.rowData)
                    ? mdbDefs.map(function (d) {
                        return TV.mdblist.rowData(d.mdblistRow, !!readOnly)
                            .then(function (r) { return r; }, function () { return null; });
                    })
                    : [];
                return Promise.all(tasks.concat([recPromise]).concat(traktTasks).concat(mdbTasks)).then(function (l) {
                    var by = {}, rec = l[feedsSnap.length] || [], traktByRowId = {}, mdbByRowId = {};
                    feedsSnap.forEach(function (f, i) { by[f.key] = l[i]; });
                    traktDefs.forEach(function (d, i) {
                        var res = l[feedsSnap.length + 1 + i];
                        if (res) traktByRowId[d.traktRow.rowId] = res;
                    });
                    mdbDefs.forEach(function (d, i) {
                        var res = l[feedsSnap.length + 1 + traktDefs.length + i];
                        if (res) mdbByRowId[d.mdblistRow.rowId] = res;
                    });
                    function makeMdblistHomeRow(d) {
                        var mr = mdbByRowId[d.mdblistRow.rowId];
                        if (!mr || !(mr.items && mr.items.length)) return null;
                        var all = mr.all || mr.items;
                        return {
                            key: d.mdblistRow.rowId,
                            title: String(d.mdblistRow.nameOverride || d.mdblistRow.listName || "MDBList").trim(),
                            sub: mr.sub || "MDBList",
                            hero: false,
                            items: mr.items.slice(0, ROW_MAX),
                            all: all,
                            def: { mdblistRow: d.mdblistRow }
                        };
                    }
                    function makeTraktHomeRow(d) {
                        var tr = traktByRowId[d.traktRow.rowId];
                        if (!tr || !(tr.items && tr.items.length)) return null;
                        var all = tr.all || tr.items;
                        var sub = tr.sub !== undefined ? tr.sub : (d.traktRow.creator ? ("Trakt \u00b7 by " + d.traktRow.creator) : "Trakt");
                        return {
                            key: d.traktRow.rowId,
                            title: traktRowLabel(d.traktRow),
                            sub: sub,
                            hero: false,
                            items: tr.items.slice(0, ROW_MAX),
                            all: all,
                            def: { traktRow: d.traktRow },
                            listed: tr.listed
                        };
                    }

                    var rows = [
                        {
                            title: "New Episodes",
                            kind: "wide",
                            items: newEpisodes(function () { probed(); }, !!readOnly),
                            make: function (x) {
                                var e = x.newEp;
                                return TV.card.wide(x.item, {
                                    sub: "New Episode \u00b7 " + T("S{s} E{e}", { s: e.season, e: e.episode }) + (e.title ? " \u00b7 " + e.title : "")
                                });
                            }
                        },
                        {
                            title: T("Continue Watching"),
                            keepHero: true,
                            kind: "wide",
                            items: D.continueWatching(),
                            make: function (x) {
                                var r = x.resume;
                                var sub = r.upNext ? "Next Episode \u00b7 " + (r.epLabel || "") :
                                    (r.epLabel || (r.dur ? T("{n} min left", { n: Math.max(1, Math.round((r.dur - r.pos) / 60)) }) : ""));
                                return TV.card.wide(x.item, { sub: sub, progress: r.upNext ? 0 : (r.dur ? r.pos / r.dur : 0) });
                            }
                        }
                    ];

                    if (cfg.showMyList) {
                        var ml = myListItems();
                        rows.push({ myList: true, title: T("My List"), items: ml.slice(0, ROW_MAX), all: ml });
                    }
                    if (local) {
                        var orderedLocal = [], localFeed = {}, hasLocalContent = false, hasTraktContent = false;
                        rowsSnap.forEach(function (d, i) {
                            if (d.traktRow) {
                                var trow = makeTraktHomeRow(d);
                                if (trow) { orderedLocal.push(trow); hasTraktContent = true; }
                                return;
                            }
                            if (d.mdblistRow) {
                                var mrow = makeMdblistHomeRow(d);
                                if (mrow) { orderedLocal.push(mrow); hasTraktContent = true; }
                                return;
                            }
                            (index.rows[i] || []).forEach(function (all, added) {
                                if (!all.length) return;
                                if (d.kind === "movies") all = watchedMoviesLast(all);
                                var title = added ? T("Recently Added") + " · " + d.title.replace(/^Latest /, "") : d.title;
                                orderedLocal.push({ title: title, hero: true, items: all.slice(0, ROW_MAX), all: all });
                                localFeed[title] = all;
                                hasLocalContent = true;
                            });
                        });
                        if (cfg.showRecommended && hasLocalContent) {
                            var picks = completeRecommendations([], localFeed, cfg, preferences(), true);
                            if (picks.length) rows.push({ title: "Recommended for You", items: picks, all: picks });
                        }
                        orderedLocal.forEach(function (row) { rows.push(row); });
                        if (!hasLocalContent && !hasTraktContent) liveHome(rows, index.catalog);
                        rowsSnap = [];
                    }
                    if (!local && cfg.showRecommended && cfg.languages.length) {
                        rec = completeRecommendations(rec, by, cfg, preferences());
                        rows.push({ title: "Recommended for You", items: rec.slice(0, ROW_MAX), all: rec, sub: "From what you watch" });
                    }

                    rowsSnap.forEach(function (d) {
                        if (d.traktRow) {
                            var trow2 = makeTraktHomeRow(d);
                            if (trow2) rows.push(trow2);
                            return;
                        }
                        if (d.mdblistRow) {
                            var mrow2 = makeMdblistHomeRow(d);
                            if (mrow2) rows.push(mrow2);
                            return;
                        }
                        var all = rowItems(d, by);
                        var uniqListed;
                        if (d.feeds.length) {
                            var seenL = {}, cntL = 0;
                            d.feeds.forEach(function (k) {
                                (lists[k] || []).forEach(function (x) {
                                    if (x && x.id && !seenL[x.id]) { seenL[x.id] = 1; cntL++; }
                                });
                            });
                            uniqListed = cntL;
                        }
                        rows.push({
                            title: d.title,
                            sub: d.kind === "series" ? T("Series") : T("Movies"),
                            hero: d.hero,
                            items: all.slice(0, ROW_MAX),
                            all: all,
                            def: d.feeds.length ? d : null,
                            listed: uniqListed
                        });
                    });

                    var anyList = feedsSnap.some(function (f) { return (lists[f.key] || []).length; });
                    var emptyMsg;
                    if (!cfg.categories.length) emptyMsg = T("Choose the languages and genres you want on Home. You can change them later in Settings.");
                    else if (local && !cfg.languages.length && !traktDefs.length) emptyMsg = "Add your TMDB key in Settings to see Streaming Services and Collections.";
                    else if (traktDefs.length && !cfg.languages.length && !anyList) emptyMsg = T("Loading…");
                    else if (local) emptyMsg = D.sources().some(function (src) { return !src.off && (src.type === "xtream" || src.type === "m3u"); }) ?
                        T("No matching titles in your playlist. Check your Home languages and genres.") : T("Add a Playlist");
                    else if (!anyList) emptyMsg = feedsSnap.some(function (f) { return loading[f.key]; }) ? T("Loading…") : "TMDB did not answer. Try again later.";
                    else if (TV.stremio && TV.stremio.account()) {
                        var st0 = TV.stremio.hasStats ? TV.stremio.hasStats() : null;
                        var holds0 = TV.vodBudget && TV.vodBudget.activeHolds ? TV.vodBudget.activeHolds() : [];
                        if (pending || (st0 && (st0.running || st0.queue))) emptyMsg = "Finding the titles your scrapers & addons have in Full HD or 4K\u2026 They appear here as they are found.";
                        else if ((st0 && (st0.failed || st0.nativeHoldMs)) || holds0.length) emptyMsg = "Stream providers are temporarily unavailable or cooling down. Retrying automatically\u2026";
                        else if (st0 && !st0.native && !st0.streamAddons) emptyMsg = "No video stream addons found in Stremio. Add a stream addon or a Real-Debrid / TorBox key in Settings.";
                        else emptyMsg = "No Full HD or 4K streams found for these languages yet. Open VOD Diagnostics or try another language.";
                    } else if (D.sources().some(function (s) { return !s.off && s.type !== "stremio"; })) {
                        emptyMsg = "No matching movies or series in your playlists for these languages. Customize Home languages or add Debrid / Stremio in Settings.";
                    } else {
                        emptyMsg = "Add a Real-Debrid / TorBox key or link a Stremio account in Settings to play these titles.";
                    }

                    return { rows: rows, empty: emptyMsg, playlist: local && D.sources().some(function (src) {
                        return !src.off && (src.type === "xtream" || src.type === "m3u");
                    }) };
                });
            },
            more: function (def) {
                if (def && def.traktRow) {
                    return (TV.trakt && TV.trakt.moreRow) ? TV.trakt.moreRow(def.traktRow) : Promise.resolve(false);
                }
                if (def && def.mdblistRow) {
                    return (TV.mdblist && TV.mdblist.moreRow) ? TV.mdblist.moreRow(def.mdblistRow) : Promise.resolve(false);
                }
                return fetchMore(def.feeds);
            },
            items: function (def) {
                if (def && def.traktRow) {
                    return Promise.resolve((TV.trakt && TV.trakt.allRowItems) ? TV.trakt.allRowItems(def.traktRow) : []);
                }
                if (def && def.mdblistRow) {
                    return Promise.resolve((TV.mdblist && TV.mdblist.allRowItems) ? TV.mdblist.allRowItems(def.mdblistRow) : []);
                }
                return Promise.all(def.feeds.map(function (k) {
                    var f = byKey[k];
                    return f ? itemsOf(f, (lists[k] || []).length, true) : Promise.resolve([]);
                })).then(function (l) {
                    var by = {};
                    def.feeds.forEach(function (k, n) { by[k] = l[n]; });
                    return rowItems(def, by);
                });
            },
            refresh: function (changed) { refresh(changed); }
        });
        probed = v.probed;
        return v;
    }

    rebuildFeeds();
    TV.views = TV.views || {};
    view = TV.views[ID] = makeView();

    /* Another profile (js/profiles.js): its own Home categories, recommendations, watched titles and new
       episodes. stremioHas / TMDB caches are shared: titles already found show at once. */
    if (TV.profiles) TV.profiles.onChange(function () {
        currentCfg = null;
        seen = null;
        newEp = null;
        checking = {};
        recBusy = false;
        activeRec = [];
        delete lists.recm;
        delete lists.recs;
        var snap = getCfg();
        cfgListeners.forEach(function (fn) { try { fn(snap); } catch (e) {} });   // rebuildFeeds, loadAll, loadRec, view reset
    });

    TV.homeConfig.onChange(function () {
        resetTaste();
        activeRec = [];
        delete lists.recm;
        delete lists.recs;
        rebuildFeeds();
        loadAll(view.changed);
        if (getCfg().showRecommended) loadRec(view.changed);
        view.changed();
    });
    if (TV.stremio && TV.stremio.onClear) {
        TV.stremio.onClear(function () {
            feedWave = {};
            mineByFeed = {};
            feedGen++;
            view.changed();
        });
    }
})(window);
