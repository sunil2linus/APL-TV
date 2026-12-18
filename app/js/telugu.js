/* ============================================================
   telugu.js: a Telugu tab (fork feature, kept in this one file so the
   upstream code merges cleanly).

   After Series: Telugu movies and series from TMDB (original language
   "te"), newest and most popular. A title your playlist has plays from
   your playlist; the others are Stremio titles (like the TMDB titles of
   js/data.js virtualOf): their IMDb id is asked only when one is opened
   or played (js/stremio.js versions/resolve), and a series' episodes come
   from your Stremio addons. Nothing is asked while scrolling.

   The lists are kept 6 hours in the screen's storage (telugu_cache_v3_*):
   the tab opens at once with them, and older ones are fetched again in the
   background (shown when they arrive).

   Hooks in the core: app.js buildTabs (the tab), data.js addVirtual (one
   card per title, kept for Continue Watching and My List), the script list
   in tools/make-build.py.
   ============================================================ */
(function (global) {
    "use strict";

    if (global.TV_VARIANT === "world") return;   // APL TV World: js/world.js makes its VOD tab

    var TV = global.TV, el = TV.el, esc = TV.esc, T = TV.t, D = TV.data;
    var ID = "telugu", API = "https://api.themoviedb.org/3";
    var CACHE = "telugu_cache_v4_", TTL = 6 * 3600 * 1000, PAGES = 2;
    // prune orphaned caches from older versions (v2/v3…) so WebView localStorage (5 MB) never fills up
    try {
        var oldK = [];
        for (var ci = 0; ci < global.localStorage.length; ci++) { var ck = global.localStorage.key(ci); if (ck && /^telugu_cache_/.test(ck) && ck.indexOf(CACHE) !== 0) oldK.push(ck); }
        oldK.forEach(function (k) { global.localStorage.removeItem(k); });
    } catch (e) {}
    // texts of this tab: English only (the interface's translated texts are reused where they exist)
    var NOT_SHOWS = "&without_genres=10763%2C10764%2C10767";   // series: no news, reality or talk shows
    var FEEDS = [
        { key: "lm", kind: "movies", title: "Latest Telugu Movies", path: "/discover/movie", pages: 4,
          q: function () { return "sort_by=primary_release_date.desc&primary_release_date.lte=" + today(); } },
        // the newest ones TMDB has no length for yet (the 60 minutes rule leaves them out)
        { key: "ln", kind: "movies", title: "Latest Telugu Movies", path: "/discover/movie", anyLength: true, pages: 1,
          q: function () { return "sort_by=primary_release_date.desc&primary_release_date.lte=" + today() + "&primary_release_date.gte=" + today(120); } },
        // a second newest-first Telugu list with 2+ votes reaches past unstreamed local releases into OTT hits
        { key: "lmp", kind: "movies", title: "Latest Telugu Movies", path: "/discover/movie", pages: 4,
          q: function () { return "sort_by=primary_release_date.desc&primary_release_date.lte=" + today() + "&vote_count.gte=2"; } },
        { key: "pm", kind: "movies", title: "Popular Telugu Movies", path: "/discover/movie",
          q: function () { return "sort_by=popularity.desc&vote_count.gte=5"; } },
        { key: "ls", kind: "series", title: "Latest Telugu Series", path: "/discover/tv",
          q: function () { return "sort_by=first_air_date.desc&first_air_date.lte=" + today() + NOT_SHOWS; } },
        { key: "ps", kind: "series", title: "Popular Telugu Series", path: "/discover/tv",
          q: function () { return "sort_by=popularity.desc&vote_count.gte=2" + NOT_SHOWS; } },
        // Just Out on OTT: Telugu films out to watch at home in the last 45 days (TMDB's digital release), the most watched first
        { key: "jo", kind: "movies", title: "Just Out on OTT", path: "/discover/movie",
          q: function () { return "sort_by=popularity.desc&with_release_type=4&release_date.gte=" + today(45) + "&release_date.lte=" + today(); } },
        // South hits in Telugu: Tamil, Malayalam and Kannada films of the last year, shown when your addons have them in Telugu
        { key: "st_ta", kind: "movies", title: "South Hits in Telugu", path: "/discover/movie", lang: "ta", te: true, pages: 3,
          q: function () { return "sort_by=popularity.desc&primary_release_date.gte=" + today(365) + "&primary_release_date.lte=" + today() + "&vote_count.gte=3"; } },
        { key: "st_ml", kind: "movies", title: "South Hits in Telugu", path: "/discover/movie", lang: "ml", te: true, pages: 3,
          q: function () { return "sort_by=popularity.desc&primary_release_date.gte=" + today(365) + "&primary_release_date.lte=" + today() + "&vote_count.gte=3"; } },
        { key: "st_kn", kind: "movies", title: "South Hits in Telugu", path: "/discover/movie", lang: "kn", te: true, pages: 3,
          q: function () { return "sort_by=popularity.desc&primary_release_date.gte=" + today(365) + "&primary_release_date.lte=" + today() + "&vote_count.gte=2"; } },
        { key: "lh", kind: "movies", title: "Latest Hindi Movies", path: "/discover/movie", lang: "hi", pages: 4,
          q: function () { return "sort_by=primary_release_date.desc&primary_release_date.lte=" + today() + "&vote_count.gte=2"; } },
        { key: "lhs", kind: "series", title: "Latest Hindi Series", path: "/discover/tv", lang: "hi", pages: 3,
          q: function () { return "sort_by=first_air_date.desc&first_air_date.lte=" + today() + "&vote_count.gte=2" + NOT_SHOWS; } }
    ];
    var lists = {}, loading = {}, view = null, probed = function () {};
    var CAM = { test: function (t) { return !!(TV.stremio && TV.stremio.isCam && TV.stremio.isCam(t)); } };   // js/stremio.js isCam (the strict one)

    /* ---------- a Telugu title plays in Telugu ----------
       A film out in Telugu, Tamil, Hindi… has a stream per language at your addons, often with the same quality:
       for a Telugu title (IMDb ids below), the streams named Telugu ("Telugu", "Tel", "Tel+Tam+Hin") come first, the
       ones named only in another Indian language last. Play takes the first; Versions shows them in that order. */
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
        TE_IDS[k] = 1; saveTeIds();
    }
    function bonus(text, id) {
        if (!TE_IDS[String(id || "").split(":")[0]]) return 0;
        // a Telugu stream decisively beats non-Telugu Indian dubs (Hindi, Bangla, Tamil…); 4K Telugu before 1080p Telugu
        return TE_LANG.test(text) ? 80 + (/\b(2160p|4k|uhd)\b/i.test(text) ? 8 : 0) : OTHER_LANG.test(text) ? -80 : 0;
    }
    if (TV.stremio) TV.stremio.bonus = bonus;
    /* Play on a movie in your playlist and at your Stremio addons (js/detail.js playUrl): the Stremio stream when it has
       Telugu sound and a better quality than the playlist's copy (4K over Full HD; a playlist copy says nothing: Full HD) */
    function qualityOf(t) { t = String(t || ""); return /\b(2160p?|4k|uhd)\b/i.test(t) ? 2160 : /\b(1440p?|2k)\b/i.test(t) ? 1440 : /\b(1080p?|fhd)\b/i.test(t) ? 1080 : /\b(720p?|hd)\b/i.test(t) ? 720 : /\b(sd|480p?|576p?)\b/i.test(t) ? 480 : 0; }
    TV.teluguPlayUrl = function (it, playlist) {
        var st = it._streams || [], best = st[0];
        if (!it._sUrl || !best || !(best.te > 0) || TV.stremio.prefers(it._sUrl)) return "";
        var mine = 0;
        playlist.forEach(function (v) { var c = D.catOf ? D.catOf(v) : {}; mine = Math.max(mine, qualityOf((v.name || v.title || "") + " " + (c.tag || "") + " " + (c.raw || c.name || "")) || 1080); });
        return qualityOf(best.label) > mine ? it._sUrl : "";
    };
    /* Subtitles off for every video (once, as you asked: Settings > Subtitles turns them on again; the subtitles button
       during a video shows them for that video) */
    try {
        if (!global.localStorage.getItem("telugu_subs_off_v1")) {
            TV.setPref("subLang", "off");
            global.localStorage.setItem("telugu_subs_off_v1", "1");
        }
    } catch (e) {}
    /* The sound a video starts in (js/osd.js applyTrackPrefs): Telugu for a Telugu, Tamil, Kannada or Malayalam film
       or show that has a Telugu track; English and Hindi ones keep your Settings > Audio Language */
    TV.teluguAudio = function (item) { return item && (SOUND_TE[item.id] || item.isTeluguTmdb || (item.cat && teCats()[item.cat])) ? "te" : ""; };
    /* From the title's page (js/detail.js): its TMDB details say Telugu, or it is this tab's, or of your Telugu categories */
    var SOUND_TE = {};   // titles to start in Telugu sound: made in Telugu, Tamil, Kannada or Malayalam (item id -> 1)
    TV.teluguMark = function (it, m) {
        var te = (m && m.olang === "te") || it.isTeluguTmdb || (it.cat && teCats()[it.cat]);
        if (te || (m && OK_LANG[m.olang])) SOUND_TE[it.id] = 1;
        if (!te) return;
        markTe(m && m.imdbId);
        if (it.seriesId && /^tt\d+$/.test(it.seriesId)) markTe(it.seriesId);
        if (!(m && m.imdbId) && it.tmdb && TV.stremio && TV.stremio.imdbOf) TV.stremio.imdbOf(it.kind === "series" ? "series" : "movie", it.tmdb).then(markTe);
    };

    function today(n) { return new Date(Date.now() - (n || 0) * 864e5).toISOString().slice(0, 10); }
    function key() { return (global.TV_KEYS && global.TV_KEYS.tmdb) || TV.load("tmdbKey", "") || ""; }

    /* ---------- the lists, from TMDB or the screen's storage ---------- */
    function readCache(k) {
        try { return JSON.parse(global.localStorage.getItem(CACHE + k) || "null"); } catch (e) { return null; }
    }
    function writeCache(k, list) {
        try { global.localStorage.setItem(CACHE + k, JSON.stringify({ at: Date.now(), list: list })); } catch (e) { TV.log("telugu: cache " + k + ": " + e.message); }
    }
    /* A TMDB result, small (t: title, o: original title, y: year: what data.js findTitles reads) */
    function ref(r) {
        var d = r.release_date || r.first_air_date || "";
        return { id: r.id, t: r.title || r.name || "", o: r.original_title || r.original_name || "", y: +(d.slice(0, 4)) || 0, d: d, l: r.original_language || "",
                 p: r.poster_path || "", b: r.backdrop_path || "", ov: String(r.overview || "").slice(0, 400), v: r.vote_average || 0 };
    }
    function feedUrl(f) {
        return API + f.path + "?api_key=" + key() + "&language=" + (TV.locale || "en-US") + "&include_adult=false&with_original_language=" + (f.lang || "te") + "&" + f.q() +
                   (f.path === "/discover/movie" && !f.anyLength ? "&with_runtime.gte=60" : "");   // feature films only: no short films crowding the lists
    }
    function fetchFeed(f) {
        var base = feedUrl(f), pages = [];
        for (var p = 1; p <= (f.pages || PAGES); p++) pages.push(p);
        return Promise.all(pages.map(function (n) {
            return TV.fetchJSON(base + "&page=" + n, { timeout: 15000, noProxy: true }).then(function (j) { return (j && j.results) || []; }, function () { return null; });
        })).then(function (r) {
            if (r[0] === null) throw new Error("TMDB did not answer");
            var seen = {}, out = [];
            r.forEach(function (l) { (l || []).forEach(function (x) { if (x && x.id && !seen[x.id] && (x.poster_path || x.backdrop_path)) { seen[x.id] = 1; out.push(ref(x)); } }); });
            return out;
        });
    }
    /* See All: the next page of each of a row's lists (up to page 10), added to the lists kept */
    var morePage = {}, moreBusy = null;
    function fetchMore(keys) {
        if (moreBusy) return moreBusy;
        if (!key()) return Promise.resolve(false);
        return moreBusy = Promise.all(keys.map(function (k) {
            var f = byKey[k], n = (morePage[k] || f.pages || PAGES) + 1;
            if (n > 10 || morePage[k] === -1) return false;
            return TV.fetchJSON(feedUrl(f) + "&page=" + n, { timeout: 15000, noProxy: true }).then(function (j) {
                var res = (j && j.results) || [], have = {}, add = 0;
                (lists[k] || []).forEach(function (x) { have[x.id] = 1; });
                res.forEach(function (x) { if (x && x.id && !have[x.id] && (x.poster_path || x.backdrop_path)) { have[x.id] = 1; (lists[k] = lists[k] || []).push(ref(x)); add++; } });
                morePage[k] = n < ((j && j.total_pages) || 0) ? n : -1;
                return add > 0;
            }, function () { return false; });
        })).then(function (r) { moreBusy = null; return r.some(function (x) { return x; }); });
    }
    /* The cached list at once; a missing or old one fetched again (changed: when it arrives) */
    function load(f, changed) {
        var c = readCache(f.key);
        if (c && c.list && !lists[f.key]) lists[f.key] = c.list;
        if ((c && Date.now() - c.at < TTL) || loading[f.key] || !key()) return;
        loading[f.key] = true;
        fetchFeed(f).then(function (list) {
            loading[f.key] = false;
            writeCache(f.key, list);
            lists[f.key] = list;
            delete morePage[f.key];
            changed();
        }, function (e) { loading[f.key] = false; TV.log("telugu: " + f.key + ": " + e.message); });
    }
    function loadAll(changed) { FEEDS.forEach(function (f) { load(f, changed); }); }
    function refresh(changed) {
        FEEDS.forEach(function (f) { try { global.localStorage.removeItem(CACHE + f.key); } catch (e) {} });
        loadAll(changed);
    }
    /* tmdb ids of this tab's titles ("m123", "s456"), for its Continue Watching row */
    function known() {
        var out = {};
        FEEDS.forEach(function (f) { (lists[f.key] || []).forEach(function (r) { out[(f.kind === "series" ? "s" : "m") + r.id] = 1; }); });
        return out;
    }

    /* ---------- the cards ---------- */
    /* A title your playlist misses: a Stremio title (the same shape as js/data.js virtualOf), played from your addons */
    function virtual(kind, r, te) {
        var a = TV.stremio && TV.stremio.account(), type = kind === "series" ? "series" : "movie";
        if (!a || !r || !r.id) return null;
        var x = { src: a.id, kind: type, name: r.t || r.o, title: r.t || r.o, year: r.y || 0, released: r.d || "", cat: a.id + ":tmdb", added: 0,
                  poster: r.p ? TV.meta.img(r.p, "w342") : "", backdrop: r.b ? TV.meta.img(r.b, "w1280") : "", plot: r.ov || "", rating: 0,
                  tmdb: String(r.id), _ref: { id: r.id, t: r.t, o: r.o, y: r.y }, virtual: true, isTeluguTmdb: te === undefined ? (r.l || "te") === "te" : !!te, tLang: r.l || "", wVote: r.v || 0, noIptvSource: true,
                  id: a.id + (type === "series" ? "|st" : "|mt") + r.id };
        if (type === "series") x.seriesId = "tmdb:" + r.id;
        else { x.sid = "tmdb:" + r.id; x.url = "stremio:" + a.id + ":movie:" + encodeURIComponent("tmdb:" + r.id); }
        return D.addVirtual ? D.addVirtual(x) : x;
    }
    /* A list's cards, in TMDB's order: your playlist's version first, otherwise the Stremio title */
    /* A title TMDB has no IMDb id for: found by name in Stremio's Cinemeta (English name, then the original one, the
       same year, one off allowed), as your addons find streams by IMDb id only (js/stremio.js imdbOf) */
    var REFS = {};
    if (TV.stremio) TV.stremio.imdbFallback = function (type, tmdbId, job) {
        var r = REFS[(type === "series" ? "s" : "m") + tmdbId];
        if (!r) return Promise.resolve("");
        return TV.stremio.cinemetaFind(type, [r.t, r.o], r.y, /india/i, job);
    };
    var pending = 0;   // titles asked of your addons in the last render (for the empty tab's text)
    function itemsOf(f, first) {
        var refs = lists[f.key] || [];
        if (!refs.length) return Promise.resolve([]);
        return D.findTitles(f.kind, refs, true).then(null, function () { return []; }).then(function (hits) {
            var mine = {}, used = {}, out = [];
            // a playlist copy named as a camera copy is left out: the Stremio title (Full HD / 4K) is shown instead
            hits.forEach(function (x) { if (x._ref && !mine[x._ref.id] && !CAM.test(x.name || x.title || "")) mine[x._ref.id] = x; });
            var type = f.kind === "series" ? "series" : "movie", S2 = TV.stremio;
            refs.forEach(function (r) {
                var x = mine[r.id], lang = r.l || f.lang || "te", te = f.te || lang === "te";   // a Hindi title keeps its Hindi sound and streams
                REFS[(type === "series" ? "s" : "m") + r.id] = r;
                if (S2 && S2.rememberTmdb) S2.rememberTmdb(type, r.id, r.t || r.o || "", r.y || 0, r.o || "", lang);
                if (!x) {
                    // a Stremio title only once your addons are known to have a Full HD / 4K stream for it (asked in the
                    // background, kept a day or more): the rows grow as the answers come, a title never shows and then goes
                    if (!S2 || !S2.account()) return;
                    var known = S2.knownHas(type, r.id);
                    if (known === null) { pending++; S2.wantHas(type, r.id, function (v) { if (v) { probed(); if (te) S2.imdbOf(type, r.id).then(markTe); } }, !!first); }
                    if (known !== true) return;
                    if (te) S2.imdbOf(type, r.id).then(markTe);   // known by now: no question to TMDB
                }
                x = x || virtual(f.kind, r, te);
                if (x && !used[x.id]) { used[x.id] = 1; out.push(x); }
            });
            return out;
        });
    }

    /* Your playlist's own Telugu categories ("TE | Telugu Movies", "Telugu 2025"…): their newest titles, whatever TMDB says */
    var TE_CAT = /telugu|tollywood|(^|[^a-z])(te|tel)([^a-z]|$)/i;
    var HI_CAT = /hindi|bollywood|(^|[^a-z])(hi|hin)([^a-z]|$)/i;
    /* lang "hi": your Hindi categories' movies, Hindi-made only (no category or title named dubbed, nothing TMDB says is from elsewhere) */
    function iptvRow(kind, lang) {
        var cat = D.catalog && D.catalog(), out = [], seen = {}, re = lang === "hi" ? HI_CAT : TE_CAT;
        if (!cat || !cat[kind]) return out;
        cat[kind].cats.forEach(function (c) {
            var n = c.raw || c.name || "";
            if (c.off || c.media || !re.test(n) || (kind === "movies" && (lang === "hi" ? /\bdub/i.test(n) : DUB.test(n)))) return;
            D.itemsIn(kind, c.id).forEach(function (x) { if (!seen[x.id] && !CAM.test(x.name || x.title || "")) { seen[x.id] = 1; out.push(x); } });
        });
        // newest first: added to the playlist, then year
        out.sort(function (a, b) { return (b.added || 0) - (a.added || 0) || (b.year || 0) - (a.year || 0); });
        if (kind === "movies") out = out.slice(0, 120).filter(function (x) { return lang === "hi" ? hindiMade(x) : !hollywood(x); });
        return out.slice(0, 60);
    }
    /* ids of your playlist's Telugu categories (cat id -> 1), for the Continue Watching row */
    function teCats() {
        var cat = D.catalog && D.catalog(), out = {};
        if (!cat) return out;
        ["movies", "series"].forEach(function (kind) {
            ((cat[kind] && cat[kind].cats) || []).forEach(function (c) { if (!c.media && TE_CAT.test(c.raw || c.name || "")) out[c.id] = 1; });
        });
        return out;
    }
    /* Latest movies from both: your IPTV's new Telugu titles and TMDB's, newest year first, each title once */
    function norm(x) { return String(x.title || x.name || "").toLowerCase().replace(/\(\d{4}\)|\[[^\]]*\]/g, "").replace(/[^a-z0-9]+/g, ""); }
    /* when a title came out: TMDB's release date; a playlist's title: when your playlist added it, or its year */
    function dateOf(x) {
        var d = x.released ? Date.parse(x.released) : 0;
        if (d) return d;
        if (x.added > 1e9) return Math.min(Date.now(), x.added * (x.added > 1e12 ? 1 : 1000));
        return x.year ? Date.UTC(x.year, 6, 1) : 0;
    }
    function mergeLatest(iptv, tmdb, max) {
        var seen = {}, out = [];
        iptv.concat(tmdb).forEach(function (x, i) {
            if (!x || seen[x.id]) return;
            var bare = norm(x), k = bare + "|" + (x.year || "");
            if (bare && seen[k]) return;
            seen[x.id] = 1; if (bare) seen[k] = 1;
            out.push({ x: x, d: dateOf(x), i: i });
        });
        // newest first by date (a playlist title of January no longer above a November one from TMDB)
        out.sort(function (a, b) { return b.d - a.d || a.i - b.i; });
        return out.slice(0, max || 80).map(function (o) { return o.x; });
    }

    /* ---------- no Hollywood dubs among the movies ----------
       Your playlist's Telugu categories hold movies dubbed in Telugu: only Telugu, Tamil, Kannada and Malayalam films
       stay (English, Hindi, Korean… you watch in their own language). A category or a title named as an English or Hindi
       dub ("Hollywood Dubbed", "Hindi Dubbed"…) at once, any other movie once TMDB says where it is from (asked in the
       background, two at a time, kept on the screen), its name cleaned first: "TE - The Child (2025) Telugu Dubbed"
       is looked up as "The Child", 2025. The TMDB rows are Telugu-made already (with_original_language=te). */
    var DUB = /(\b(hollywood|bollywood|english|eng|hindi|hin)\b.*\bdub)|(\bdub\w*\b.*\b(hollywood|bollywood|english|eng|hindi|hin)\b)/i, OK_LANG = { te: 1, ta: 1, kn: 1, ml: 1 }, OLANG = "telugu_olang_v2", ol = null, olWait = [], olBusy = 0, olAsked = {};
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
    // the playlist's name without its language, dub and prefix words, for TMDB's search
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
            // not found: asked again next time the app starts (never kept as known)
            if (m && m.olang) { olStore()[olKey(x)] = m.olang; keepOl(); probed(); }
            pumpOl();
        });
    }
    function pumpOl() { while (olBusy < 2 && olWait.length) askOl(olWait.shift()); }
    function hollywood(x) {
        if (DUB.test(x.name || x.title || "")) return true;
        var l = olStore()[olKey(x)];
        if (l === undefined && TV.meta && TV.meta.enabled() && !olAsked[x.id]) { olAsked[x.id] = 1; olWait.push(x); pumpOl(); }
        return !!l && !OK_LANG[l];
    }
    /* A Hindi row's movie: none named dubbed, none TMDB says is from elsewhere */
    function hindiMade(x) {
        if (/\bdub/i.test(x.name || x.title || "")) return false;
        var l = olStore()[olKey(x)];
        if (l === undefined && TV.meta && TV.meta.enabled() && !olAsked[x.id]) { olAsked[x.id] = 1; olWait.push(x); pumpOl(); }
        return !l || l === "hi";
    }

    /* ---------- Recommended for You ----------
       From what you watched lately (8 movies or series, from any tab): TMDB's recommendations for each, the ones found
       for several first, only Telugu, Tamil, Kannada, Malayalam or Hindi films and shows, none you have watched. Asked
       again every 12 hours, or when you watch something new; each card is your playlist's copy or the Stremio title. */
    var REC = "telugu_rec_v2", REC_TTL = 12 * 3600 * 1000, REC_LANG = { te: 1, ta: 1, kn: 1, ml: 1, hi: 1 }, recBusy = false;
    function recSeeds() {
        var out = [];
        ["movies", "series"].forEach(function (k) { D.recentlyWatched(k).slice(0, 6).forEach(function (it) { out.push(it); }); });
        out.sort(function (a, b) { var ra = D.resumeOf(a.id), rb = D.resumeOf(b.id); return ((rb && rb.at) || 0) - ((ra && ra.at) || 0); });
        return out.slice(0, 8);
    }
    function tmdbOf(it) {
        var id = it.tmdb || (it._ref && it._ref.id);
        if (id) return Promise.resolve(+id);
        return TV.meta && TV.meta.enabled() ? TV.meta.lookup(it).then(function (m) { return m && m.tmdbId; }, function () { return 0; }) : Promise.resolve(0);
    }
    function readRec() { try { return JSON.parse(global.localStorage.getItem(REC) || "null"); } catch (e) { return null; } }
    function loadRec(changed) {
        noteSeen();
        var seeds = recSeeds(), sig = seeds.map(function (x) { return x.id; }).join(","), c = readRec();
        if (c && c.list) { lists.recm = c.list.filter(function (r) { return r.k === "m"; }); lists.recs = c.list.filter(function (r) { return r.k === "s"; }); }
        if ((c && c.sig === sig && Date.now() - c.at < REC_TTL) || recBusy || !key() || !seeds.length) return;
        recBusy = true;
        Promise.all(seeds.map(function (it) {
            var kind = it.kind === "series" ? "tv" : "movie";
            return tmdbOf(it).then(function (id) {
                if (!id) return { kind: kind, id: 0, list: [] };
                return TV.fetchJSON(API + "/" + kind + "/" + id + "/recommendations?api_key=" + key() + "&language=" + (TV.locale || "en-US") + "&page=1", { timeout: 15000, noProxy: true })
                    .then(function (j) { return { kind: kind, id: id, list: (j && j.results) || [] }; }, function () { return { kind: kind, id: id, list: [] }; });
            });
        })).then(function (all) {
            var score = {}, byKey = {}, seeds0 = {};
            all.forEach(function (a) { if (a.id) seeds0[(a.kind === "tv" ? "s" : "m") + a.id] = 1; });
            all.forEach(function (a) {
                a.list.forEach(function (r, i) {
                    var k = (a.kind === "tv" ? "s" : "m") + r.id;
                    if (!r.id || seeds0[k] || !REC_LANG[r.original_language] || watchedBefore(k.charAt(0), r.id, [r.title || r.name, r.original_title || r.original_name])) return;
                    if (!byKey[k]) { byKey[k] = ref(r); byKey[k].k = k.charAt(0); }
                    score[k] = (score[k] ? score[k] + 15 : 0) + 20 - i * 0.5;   // found for two titles: well above the rest
                });
            });
            var list = Object.keys(score).sort(function (a, b) { return score[b] - score[a]; }).slice(0, 40).map(function (k) { return byKey[k]; });
            try { global.localStorage.setItem(REC, JSON.stringify({ at: Date.now(), sig: sig, list: list })); } catch (e) {}
            recBusy = false;
            changed();
        }, function (e) { recBusy = false; TV.log("telugu: recommendations: " + e.message); });
    }
    /* Everything you ever watched (kept here: the app's own history keeps the last ones only), by TMDB id and by name */
    var SEEN = "telugu_seen_v1", seen = null;
    function seenStore() { if (!seen) { try { seen = JSON.parse(global.localStorage.getItem(SEEN) || "{}") || {}; } catch (e) { seen = {}; } } return seen; }
    function bare(t) { return String(t || "").toLowerCase().replace(/[^a-z0-9\u0c00-\u0c7f]+/g, ""); }
    function noteSeen() {
        var s = seenStore(), n = Object.keys(s).length;
        ["movies", "series"].forEach(function (k) {
            D.recentlyWatched(k).forEach(function (it) {
                var id = it.tmdb || (it._ref && it._ref.id), nm = bare(clean(it).name);
                if (id) s[(k === "series" ? "s" : "m") + id] = 1;
                if (nm) s["n:" + nm] = 1;
            });
        });
        if (Object.keys(s).length !== n) { try { global.localStorage.setItem(SEEN, JSON.stringify(s)); } catch (e) {} }
        return s;
    }
    function watchedBefore(kind, id, names) {
        var s = seenStore();
        if (id && s[(kind === "series" || kind === "s" ? "s" : "m") + id]) return true;
        return names.some(function (t) { var b = t && bare(clean({ name: t }).name); return b && s["n:" + b]; });
    }
    /* The cards, in the recommendations' order, watched ones left out */
    function recItems() {
        var order = {}, c = readRec();
        ((c && c.list) || []).forEach(function (r, i) { order[r.k + r.id] = i; });
        return Promise.all([itemsOf({ key: "recm", kind: "movies" }), itemsOf({ key: "recs", kind: "series" })]).then(function (l) {
            function rank(x) { var id = (x._ref && x._ref.id) || x.tmdb, k = (x.kind === "series" ? "s" : "m") + id; return order[k] === undefined ? 999 : order[k]; }
            noteSeen();
            return l[0].concat(l[1]).filter(function (x) {
                var r = D.resumeOf(x.id);
                if (r && (r.done || r.pos > 0)) return false;
                return !watchedBefore(x.kind, (x._ref && x._ref.id) || x.tmdb, [x.name || x.title, x._ref && x._ref.t, x._ref && x._ref.o]);
            })
                .sort(function (a, b) { return rank(a) - rank(b); });
        });
    }

    /* ---------- New Episodes: a show you finished the last episode of, when a newer one is out ----------
       Your playlist's (or your Stremio addons') episode list, asked again every 3 hours for the shows you watched in
       the last 60 days; the card is the episode itself and plays it. */
    var NEWEP = "telugu_newep_v1", NEW_FAST = 5 * 60 * 1000, NEW_TTL = 3 * 3600 * 1000, NEW_DAYS = 60, checking = {}, newEp = null;
    function newEpStore() {
        if (!newEp) { try { newEp = JSON.parse(global.localStorage.getItem(NEWEP) || "{}") || {}; } catch (e) { newEp = {}; } }
        return newEp;
    }
    function keepNewEp() {
        var k = Object.keys(newEp);
        if (k.length > 60) k.sort(function (a, b) { return newEp[a].at - newEp[b].at; }).slice(0, k.length - 60).forEach(function (x) { delete newEp[x]; });
        try { global.localStorage.setItem(NEWEP, JSON.stringify(newEp)); } catch (e) {}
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
        // IPTV daily serials often have episode_num = 0 or date-based titles: fall back to the next unwatched entry in list order
        return wi >= 0 ? all.slice(wi + 1).filter(function (e) { return !D.watched(it, e); })[0] || null : null;
    }
    function checkNew(it, r, found) {
        if (checking[it.id]) return;
        checking[it.id] = true;
        function keep(ep) {
            checking[it.id] = false;
            var had = newEpStore()[it.id];
            newEp[it.id] = { at: Date.now(), last: r.at, ep: ep ? { season: +ep.season, episode: +ep.episode, title: ep.title || "" } : null };
            keepNewEp();
            if (ep && !(had && had.ep && had.last === r.at && had.ep.season === +ep.season && had.ep.episode === +ep.episode)) found();
        }
        D.seriesInfo(it).then(function (info) { keep(epAfter(it, r, info && info.seasons)); }, function () { keep(null); });
    }
    /* The shows (that pass mine) with a new episode: what is known now; the rest asked in the background (found: when one is) */
    function newEpisodes(mine, found) {
        var out = [], now = Date.now(), store = newEpStore();
        D.recentlyWatched("series").slice(0, 20).forEach(function (it, idx) {
            var r = D.resumeOf(it.id);
            if (!r || !r.series || !r.done || r.upNext || r.manual || now - r.at > NEW_DAYS * 864e5) return;
            var c = store[it.id], ttl = idx < 10 ? NEW_FAST : NEW_TTL;
            if (!c || c.last !== r.at || now - c.at > ttl) checkNew(it, r, found);
            if (c && c.last === r.at && c.ep) out.push({ item: it, resume: r, newEp: c.ep });
        });
        return out;
    }
    setInterval(function () {
        if (document.hidden || !view) return;
        newEpisodes(null, function () { view.changed(); });
    }, NEW_FAST);

    /* ---------- the rows: their lists (See All: the whole list, more pages asked of TMDB near its end) ---------- */
    var ROW_MAX = 45, NAMES = { te: "Telugu", hi: "Hindi", ta: "Tamil", kn: "Kannada", ml: "Malayalam" };
    var ROWDEFS = [
        { title: "Just Out on OTT", kind: "movies", feeds: ["jo"], hero: 2 },
        { title: "Latest Telugu Movies", kind: "movies", feeds: ["lm", "ln", "lmp"], iptv: "movies", hero: 5 },
        { title: "Latest Telugu Series", kind: "series", feeds: ["ls"], hero: 3 },
        { title: "Latest Telugu Series on IPTV", kind: "series", feeds: [], iptv: "series" },
        { title: "Latest Hindi Movies", kind: "movies", feeds: ["lh"], iptv: "movies", lang: "hi" },
        { title: "Latest Hindi Series", kind: "series", feeds: ["lhs"], lang: "hi" },
        { title: "South Hits in Telugu", kind: "movies", feeds: ["st_ta", "st_ml", "st_kn"], needTe: true },
        { title: "Popular Telugu Movies", kind: "movies", feeds: ["pm"] },
        { title: "Popular Telugu Series", kind: "series", feeds: ["ps"] }
    ];
    var byKey = {};
    FEEDS.forEach(function (f) { byKey[f.key] = f; });
    function rowItems(def, by) {
        var seen = {}, tmdb = [];
        // several lists in turn (one Tamil, one Malayalam, one Kannada…), each title once
        var ls = def.feeds.map(function (k) { return by[k] || []; }), most = 0;
        ls.forEach(function (l) { most = Math.max(most, l.length); });
        for (var i = 0; i < most; i++) ls.forEach(function (l) { var x = l[i]; if (x && !seen[x.id]) { seen[x.id] = 1; tmdb.push(x); } });
        // South Hits in Telugu: only the ones your addons have with Telugu sound
        if (def.needTe) tmdb = tmdb.filter(function (x) { return x.virtual && x._ref && /\bTEL\b/.test((TV.stremio && TV.stremio.langsOf && TV.stremio.langsOf("movie", x._ref.id)) || ""); });
        if (def.iptv === "series") return iptvRow("series");
        return def.iptv ? mergeLatest(iptvRow("movies", def.lang), tmdb, 2000) : tmdb;
    }

    /* ---------- the tab (js/vodview.js: the hero, the rows, the focused title's plot, See All) ---------- */
    function makeView() {
        var v = TV.vodView({
            id: ID,
            lang: function (it) { var l = it.tLang || (it.isTeluguTmdb ? "te" : ""); return NAMES[l] || ""; },
            start: function () { loadAll(v.changed); loadRec(v.changed); },
            data: function () {
                pending = 0;
                return Promise.all(FEEDS.map(function (f) { return itemsOf(f); }).concat([recItems()])).then(function (l) {
                    var by = {}, rec = l[FEEDS.length] || [];
                    FEEDS.forEach(function (f, i) { by[f.key] = l[i]; });
                    var ids = known(), te = teCats();
                    // what you watch here: this tab's titles and your playlist's Telugu categories
                    function mine(it) { return it.isTeluguTmdb || te[it.cat] || (it.tmdb && ids[(it.kind === "series" ? "s" : "m") + it.tmdb]) || (it._ref && ids[(it.kind === "series" ? "s" : "m") + it._ref.id]); }
                    // first: the new episodes of the shows you watch, each card the episode itself (OK plays it); then
                    // Continue Watching, Recommended for You, the latest movies from your IPTV and Stremio together, the
                    // latest series, your IPTV's new series, Hindi, then the popular ones
                    var rows = [
                        { title: "New Episodes", kind: "wide", items: newEpisodes(mine, function () { probed(); }), make: function (x) {
                            var e = x.newEp;
                            return TV.card.wide(x.item, { sub: "New Episode · " + T("S{s} E{e}", { s: e.season, e: e.episode }) + (e.title ? " · " + e.title : "") });
                        } },
                        { title: T("Continue Watching"), kind: "wide", items: D.continueWatching().filter(function (x) { return mine(x.item); }), make: function (x) {
                            var r = x.resume, sub = r.upNext ? "Next Episode · " + (r.epLabel || "") : (r.epLabel || (r.dur ? T("{n} min left", { n: Math.max(1, Math.round((r.dur - r.pos) / 60)) }) : ""));
                            return TV.card.wide(x.item, { sub: sub, progress: r.upNext ? 0 : (r.dur ? r.pos / r.dur : 0) });
                        } },
                        { title: "Recommended for You", items: rec, sub: "From what you watch" }
                    ];
                    ROWDEFS.forEach(function (d) {
                        var all = rowItems(d, by);
                        rows.push({ title: d.title, sub: d.kind === "series" ? T("Series") : T("Movies"), hero: d.hero, items: all.slice(0, ROW_MAX), all: all, def: d.feeds.length ? d : null,
                                    listed: d.feeds.length ? d.feeds.reduce(function (n, k) { return n + (lists[k] || []).length; }, 0) : undefined });
                    });
                    var anyList = FEEDS.some(function (f) { return (lists[f.key] || []).length; });
                    return { rows: rows, empty: !key() ? "Add your TMDB key in Settings to see Telugu movies and series." :
                        !anyList ? (FEEDS.some(function (f) { return loading[f.key]; }) ? T("Loading…") : "TMDB did not answer. Try again later.") :
                        TV.stremio && TV.stremio.account() && pending ? "Finding the titles your addons have in Full HD or 4K… They appear here as they are found." :
                        "Link your Stremio account (with your TorBox addon) in Settings to play these titles." };
                });
            },
            more: function (def) { return fetchMore(def.feeds); },
            items: function (def) {
                return Promise.all(def.feeds.map(function (k) { return itemsOf(byKey[k], true); })).then(function (l) {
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
    /* The tab, for app.js buildTabs: its page made the first time */
    function tabs() {
        if (!view) {
            if (!document.getElementById("v-" + ID)) {
                var sec = document.createElement("section");
                sec.id = "v-" + ID; sec.className = "view view--home";
                TV.$("views").appendChild(sec);
            }
            TV.views = TV.views || {};
            view = TV.views[ID] = makeView();
        }
        return [{ id: ID, label: "VOD" }];
    }

    global.TeluguModule = { tabs: tabs, refresh: function () { if (view) view.refresh(); }, feeds: FEEDS };
})(window);
