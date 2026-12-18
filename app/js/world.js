/* ============================================================
   world.js: the VOD tab of APL TV World (fork feature, kept in this one
   file so the upstream code merges cleanly).

   APL TV World is a second Android TV app built from this same code
   (tools/make-android.py --variant world: its own app id and name, the
   same automatic updates). Its boot.js says window.TV_VARIANT = "world":
   then this file makes the VOD tab and js/telugu.js stays out; in the
   Telugu app it is the other way round.

   The tab: English and Korean movies and series, and Indonesian horror
   (Indonesian titles only when TMDB files them as horror; a series, which
   TMDB has no horror genre for: Mystery or Sci-Fi & Fantasy). Rows:
     New Episodes, Continue Watching, Recommended for You, Because You
     Watched (the last title you watched), the latest and the trending
     movies and series of each language, K-Dramas on IPTV, then four
     lists of all three together (Thrillers, Horror, Sci-Fi, Action) and
     the top rated movies and series of those genres.
   A title your playlist has plays from your playlist; the others are
   Stremio titles (played through your addons, TorBox), shown only once
   your addons have a Full HD / 4K stream for them (js/stremio.js wantHas).
   Korean and Indonesian titles start with their own sound (your Settings
   > Subtitles, Automatic by default, then shows English subtitles).

   The lists are kept 6 hours in the screen's storage (world_cache_v4_*).
   In the rows, the title under the focus is described at the top (its plot).
   Hooks in the core: the same as js/telugu.js (the tab is still called
   TeluguModule / "telugu" there: app.js buildTabs and its start tab,
   updater.js), osd.js (TV.teluguAudio: the sound a title starts in).
   ============================================================ */
(function (global) {
    "use strict";

    if (global.TV_VARIANT !== "world") return;   // the Telugu app: js/telugu.js makes its VOD tab

    var TV = global.TV, el = TV.el, esc = TV.esc, T = TV.t, D = TV.data;
    var ID = "telugu", API = "https://api.themoviedb.org/3";   // ID: the core's name for the fork's tab
    var CACHE = "world_cache_v8_", TTL = 6 * 3600 * 1000, ROW_MAX = 45;
    // prune orphaned caches from older versions (v4/v5/v6…) so WebView localStorage (5 MB) never fills up
    try {
        var oldK = [];
        for (var ci = 0; ci < global.localStorage.length; ci++) { var ck = global.localStorage.key(ci); if (ck && /^world_cache_/.test(ck) && ck.indexOf(CACHE) !== 0) oldK.push(ck); }
        oldK.forEach(function (k) { global.localStorage.removeItem(k); });
    } catch (e) {}
    // camera copies, also when written as one word: HDCAMRip, HDTSRip, CAM-HD, TSRip...
    var CAM = { test: function (t) { return !!(TV.stremio && TV.stremio.isCam && TV.stremio.isCam(t)); } };   // js/stremio.js isCam

    function day(n) { return new Date(Date.now() - (n || 0) * 864e5).toISOString().slice(0, 10); }
    function key() { return (global.TV_KEYS && global.TV_KEYS.tmdb) || TV.load("tmdbKey", "") || ""; }

    /* ---------- the lists asked of TMDB ----------
       Each language's own thresholds (TMDB votes: an English title needs many more to be more than noise).
       Indonesian: horror only (movies: genre 27; series: Mystery 9648 or Sci-Fi & Fantasy 10765). */
    var LANGS = {
        en: { name: "English", latestVotes: 15, seriesVotes: 10, trendDays: 120, genreVotes: 150, topM: 800, topS: 250, pages: 2 },
        ko: { name: "Korean", latestVotes: 2, seriesVotes: 2, trendDays: 730, genreVotes: 10, topM: 40, topS: 20, pages: 4 },
        id: { name: "Indonesian", latestVotes: 0, seriesVotes: 0, trendDays: 730, genreVotes: 2, topM: 8, topS: 2, pages: 5, horror: true }
    };
    var ID_SERIES = "9648%7C10765";
    // the four genres: TMDB's movie genre, and the series genres closest to it (series have no Horror or Thriller)
    var GENRES = [
        { key: "thr", title: "Thrillers", m: "53", s: "80%7C9648" },
        { key: "hor", title: "Horror", m: "27", s: "" },
        { key: "sci", title: "Sci-Fi", m: "878", s: "10765" },
        { key: "act", title: "Action", m: "28", s: "10759" }
    ];
    // the genre and top rated lists: nothing older than 5 years (you keep up with what is new)
    var RECENT_DAYS = 5 * 365 + 1;
    /* A movie only once out to watch at home: before, every copy is a camera copy (even a playlist's copy under a clean
       name). English: TMDB knows the digital or disc release. Korean and Indonesian: as soon as out (they are hardly
       ever camera copies, and TMDB rarely knows their home release). */
    // feature films only (60 minutes or more): TMDB lists many Indonesian short films, which crowded the real ones
    // (Ain, Tumbal Proyek…) out of the newest pages and never have streams
    function homeOut(l) { return (l === "en" ? "&primary_release_date.lte=" + day() + "&release_date.lte=" + day() + "&with_release_type=4%7C5" : "&primary_release_date.lte=" + day()) + "&with_runtime.gte=60"; }
    function recent(kind) { return (kind === "series" ? "&first_air_date.gte=" : "&primary_release_date.gte=") + day(RECENT_DAYS); }
    var NOT_KIDS = "&without_genres=16%2C35%2C99%2C10402%2C10749%2C10751%2C10762%2C10764%2C10767";   // no animation, comedy, docs, concert films, romance, family, kids, reality or talk shows
    // preferred genres for English & Korean: Action, Thriller, Horror, Sci-Fi, Crime, Mystery only
    var PREF_M = "28%7C53%7C27%7C878%7C80%7C9648", PREF_S = "10759%7C10765%7C80%7C9648";
    var FEEDS = [];
    function feed(k, kind, lang, q, pages) { FEEDS.push({ key: k, kind: kind, lang: lang, q: q, pages: pages || 1 }); }
    // the language's own genre filter: Indonesian ones are horror; English & Korean default to preferred genres
    function only(lang, kind, genre) {
        if (!LANGS[lang].horror) return "&with_genres=" + (genre || (kind === "series" ? PREF_S : PREF_M));
        if (kind === "series") return "&with_genres=" + ID_SERIES;
        return "&with_genres=27" + (genre && genre !== "27" ? "%2C" + genre : "");
    }
    ["en", "ko", "id"].forEach(function (l) {
        var L = LANGS[l];
        // latest movies, newest first. English: out to watch at home already (digital or disc release). Korean and
        // Indonesian films rarely have their home release on TMDB: any out already (the Full HD / 4K check leaves out
        // the ones only in cinemas)
        if (l === "en") feed("lm_en", "movies", l, function () { return "sort_by=primary_release_date.desc" + homeOut(l) + "&release_date.gte=" + day(75) + "&vote_count.gte=" + L.latestVotes + NOT_KIDS + only(l, "movies"); }, 4);
        else feed("lm_" + l, "movies", l, function () { return "sort_by=primary_release_date.desc" + homeOut(l) + "&vote_count.gte=" + L.latestVotes + NOT_KIDS + only(l, "movies"); }, L.pages);
        // the newest ones TMDB has no length for yet (the 60 minutes rule leaves them out): one more list, without it (0 votes allowed so brand-new releases are not missed)
        if (l !== "en") feed("ln_" + l, "movies", l, function () { return "sort_by=primary_release_date.desc&primary_release_date.lte=" + day() + "&primary_release_date.gte=" + day(120) + "&vote_count.gte=0" + NOT_KIDS + only(l, "movies"); }, 2);
        // Korean & Indonesian: a second newest-first list with higher votes reaches past unstreamed cinema releases into 2025/2024 hits
        if (l === "ko") feed("lmp_ko", "movies", l, function () { return "sort_by=primary_release_date.desc" + homeOut(l) + "&vote_count.gte=10" + NOT_KIDS + only(l, "movies"); }, 4);
        if (l === "id") feed("lmp_id", "movies", l, function () { return "sort_by=primary_release_date.desc" + homeOut(l) + "&vote_count.gte=2" + NOT_KIDS + only(l, "movies"); }, 4);
        feed("tm_" + l, "movies", l, function () { return "sort_by=popularity.desc&primary_release_date.gte=" + day(L.trendDays) + homeOut(l) + NOT_KIDS + only(l, "movies"); }, L.pages);
        feed("ls_" + l, "series", l, function () { return "sort_by=first_air_date.desc&first_air_date.lte=" + day() + "&vote_count.gte=" + L.seriesVotes + NOT_KIDS + only(l, "series"); }, L.pages);
        // trending series: the most watched among the ones with an episode out lately (Korean & Indonesian: 1 year, since most K-dramas are 1-season)
        feed("ts_" + l, "series", l, function () { return "sort_by=popularity.desc&air_date.gte=" + day(l === "en" ? 60 : 365) + "&air_date.lte=" + day() + NOT_KIDS + only(l, "series"); }, L.pages);
    });
    GENRES.forEach(function (g) {
        ["en", "ko", "id"].forEach(function (l) {
            var L = LANGS[l];
            feed("g" + g.key + "m_" + l, "movies", l, function () { return "sort_by=popularity.desc&vote_count.gte=" + L.genreVotes + recent("movies") + homeOut(l) + NOT_KIDS + only(l, "movies", g.m); }, L.horror ? 2 : 1);
            if (g.s && !L.horror) feed("g" + g.key + "s_" + l, "series", l, function () { return "sort_by=popularity.desc&vote_count.gte=" + Math.round(L.genreVotes / 3) + recent("series") + NOT_KIDS + only(l, "series", g.s); }, 1);
        });
    });
    ["en", "ko", "id"].forEach(function (l) {
        var L = LANGS[l];
        feed("topm_" + l, "movies", l, function () { return "sort_by=vote_average.desc&vote_count.gte=" + L.topM + recent("movies") + homeOut(l) + NOT_KIDS + (L.horror ? only(l, "movies") : "&with_genres=53%7C27%7C878%7C28"); }, 1);
        feed("tops_" + l, "series", l, function () { return "sort_by=vote_average.desc&vote_count.gte=" + L.topS + recent("series") + NOT_KIDS + (L.horror ? only(l, "series") : "&with_genres=80%7C9648%7C10765%7C10759"); }, 1);
    });
    /* Just Out at Home: English films out to watch at home in the last 30 days (digital or disc), the most watched first:
       the cinema hits that just came out in Full HD / 4K */
    feed("jo_en", "movies", "en", function () { return "sort_by=popularity.desc&with_release_type=4%7C5&release_date.gte=" + day(30) + "&release_date.lte=" + day() + "&primary_release_date.gte=" + day(400) + "&with_runtime.gte=60&vote_count.gte=5" + NOT_KIDS + "&with_genres=" + PREF_M; }, 2);
    /* For a weeknight: thrillers and horror of 100 minutes or less (English, Korean; Indonesian horror) */
    ["en", "ko", "id"].forEach(function (l) {
        var L = LANGS[l];
        feed("sh_" + l, "movies", l, function () { return "sort_by=popularity.desc&vote_count.gte=" + L.genreVotes + "&with_runtime.lte=100" + recent("movies") + homeOut(l) + NOT_KIDS + (L.horror ? only(l, "movies") : "&with_genres=53%7C27"); }, l === "en" ? 2 : 1);
    });
    /* Asian Horror: Korean, Indonesian, Thai and Japanese horror films (folk horror, possessions…), in their own sound */
    ["ko", "id", "th", "ja"].forEach(function (l) {
        feed("ah_" + l, "movies", l, function () { return "sort_by=popularity.desc&with_genres=27&vote_count.gte=" + (l === "id" ? 2 : 10) + recent("movies") + homeOut(l) + NOT_KIDS; }, 1);
    });
    var byKey = {};
    FEEDS.forEach(function (f) { byKey[f.key] = f; });
    var REFS = {};   // "m123" / "s123" -> its TMDB result (for js/stremio.js imdbFallback)

    /* ---------- the rows: their lists, mixed in turn (one English, one Korean, one Indonesian…) ---------- */
    function gk(g, kind) { return ["en", "ko", "id"].map(function (l) { return "g" + g.key + kind + "_" + l; }).filter(function (k) { return byKey[k]; }); }
    var ROWS = [
        { title: "Just Out at Home", feeds: ["jo_en"], kind: "movies", hero: 2 },
        { title: "Latest English Movies", feeds: ["lm_en"], kind: "movies", hero: 3 },
        { title: "Latest Korean Movies", feeds: ["lm_ko", "ln_ko", "lmp_ko", "tm_ko"], kind: "movies", iptv: "movies", hero: 2, byDate: true },
        { title: "Latest Indonesian Horror", feeds: ["lm_id", "ln_id", "lmp_id", "tm_id", "ls_id"], kind: "mixed", hero: 1, byDate: true },
        { title: "Trending English Movies", feeds: ["tm_en"], kind: "movies", hero: 2 },
        { title: "Trending Korean Movies", feeds: ["tm_ko"], kind: "movies" },
        { title: "Trending Indonesian Horror", feeds: ["tm_id", "ts_id"], kind: "mixed" },
        { title: "Latest English Series", feeds: ["ls_en"], kind: "series" },
        { title: "Latest Korean Series", feeds: ["ls_ko"], kind: "series" },
        { title: "Trending English Series", feeds: ["ts_en"], kind: "series" },
        { title: "Trending K-Dramas", feeds: ["ts_ko"], kind: "series", hero: 1 },
        { title: "K-Dramas on IPTV", feeds: [], kind: "series", iptv: "series" }
    ];
    GENRES.forEach(function (g) { ROWS.push({ title: g.title, feeds: gk(g, "m").concat(gk(g, "s")), kind: gk(g, "s").length ? "mixed" : "movies" }); });
    ROWS.push({ title: "Under 100 Minutes: Thrillers & Horror", feeds: ["sh_en", "sh_ko", "sh_id"], kind: "movies" });
    ROWS.push({ title: "Asian Horror", feeds: ["ah_ko", "ah_id", "ah_th", "ah_ja"], kind: "movies" });
    ROWS.push({ title: "Top Rated Movies", feeds: ["topm_en", "topm_ko", "topm_id"], kind: "movies" });
    ROWS.push({ title: "Top Rated Series", feeds: ["tops_en", "tops_ko", "tops_id"], kind: "series" });
    // the lists in the rows' order: their titles are checked at your addons in that order (the top rows fill first)
    (function () {
        var at = {};
        ROWS.forEach(function (r, i) { r.feeds.forEach(function (k) { if (at[k] === undefined) at[k] = i; }); });
        FEEDS.sort(function (a, b) { return (at[a.key] === undefined ? 99 : at[a.key]) - (at[b.key] === undefined ? 99 : at[b.key]); });
    })();
    function sub(kind) { return kind === "series" ? T("Series") : kind === "movies" ? T("Movies") : "Movies & Series"; }

    var lists = {}, loading = {}, view = null, probed = function () {};

    /* ---------- the sound: a Korean or Indonesian title starts in its own language (js/osd.js) ---------- */
    var SOUND = {}, OWN = { ko: 1, id: 1, th: 1, ja: 1 }, OTHER = { th: "Thai", ja: "Japanese" };   // item id -> "ko" / "id"
    TV.teluguAudio = function (item) { return item ? SOUND[item.id] || (OWN[item.wLang] ? item.wLang : "") : ""; };
    TV.teluguMark = function (it, m) {   // from the title's page (js/detail.js)
        if (it && m && OWN[m.olang]) SOUND[it.id] = m.olang;
        if (m && m.olang === "id" && m.imdbId) LOW[m.imdbId] = 1;
    };
    /* Indonesian titles may play in 720p (rarely out in Full HD), never a camera copy: js/stremio.js asks here, by
       "m123" / "s123" (TMDB) when it checks a title, by IMDb id when it lists a title's streams */
    var LOW = {};
    if (TV.stremio) TV.stremio.allow720 = function (tmdbKey, imdb) { return !!((tmdbKey && LOW[tmdbKey]) || (imdb && LOW[imdb])); };

    /* ---------- a title TMDB has no IMDb id for (often a small Indonesian or Korean film) ----------
       Your addons find streams by IMDb id: the title is looked up by name in Stremio's Cinemeta (its English name,
       then its original one), the same year (one off allowed) */
    var COUNTRY = { ko: /korea/i, id: /indonesia/i, th: /thailand/i, ja: /japan/i, en: /\b(united states|usa|united kingdom|uk|canada|australia|ireland|new zealand)\b/i };
    if (TV.stremio) TV.stremio.imdbFallback = function (type, tmdbId, job) {
        var r = REFS[(type === "series" ? "s" : "m") + tmdbId];
        if (!r) return Promise.resolve("");
        return TV.stremio.cinemetaFind(type, [r.t, r.o], r.y, COUNTRY[r.l] || null, job);
    };

    /* ---------- TMDB, four questions at a time ---------- */
    var queue = [], running = 0;
    function pump() {
        while (running < 4 && queue.length) {
            var j = queue.shift();
            running++;
            (function (j) {
                TV.fetchJSON(j.url, { timeout: 15000, noProxy: true }).then(function (r) { running--; j.ok(r); pump(); }, function (e) { running--; j.ko(e); pump(); });
            })(j);
        }
    }
    function tmdb(url) { return new Promise(function (ok, ko) { queue.push({ url: url, ok: ok, ko: ko }); pump(); }); }

    function readCache(k) { try { return JSON.parse(global.localStorage.getItem(CACHE + k) || "null"); } catch (e) { return null; } }
    function writeCache(k, list) {
        try { global.localStorage.setItem(CACHE + k, JSON.stringify({ at: Date.now(), list: list })); } catch (e) { TV.log("world: cache " + k + ": " + e.message); }
    }
    /* A TMDB result, small (t: title, o: original title, y: year: what data.js findTitles reads; l: its language) */
    function ref(r) {
        var d = r.release_date || r.first_air_date || "";
        return { id: r.id, t: r.title || r.name || "", o: r.original_title || r.original_name || "", y: +(d.slice(0, 4)) || 0, d: d, l: r.original_language || "",
                 p: r.poster_path || "", b: r.backdrop_path || "", ov: String(r.overview || "").slice(0, 400), v: r.vote_average || 0 };
    }
    function fetchFeed(f) {
        var base = API + (f.kind === "series" ? "/discover/tv" : "/discover/movie") + "?api_key=" + key() + "&language=" + (TV.locale || "en-US") +
                   "&include_adult=false&with_original_language=" + f.lang + "&" + f.q();
        var pages = [];
        for (var p = 1; p <= f.pages; p++) pages.push(p);
        return Promise.all(pages.map(function (n) {
            return tmdb(base + "&page=" + n).then(function (j) { return (j && j.results) || []; }, function () { return null; });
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
        if (moreBusy) return moreBusy;   // asked already: the same answer
        if (!key()) return Promise.resolve(false);
        return moreBusy = Promise.all(keys.map(function (k) {
            var f = byKey[k], n = (morePage[k] || f.pages) + 1;
            if (n > 10 || morePage[k] === -1) return false;
            var url = API + (f.kind === "series" ? "/discover/tv" : "/discover/movie") + "?api_key=" + key() + "&language=" + (TV.locale || "en-US") +
                      "&include_adult=false&with_original_language=" + f.lang + "&" + f.q() + "&page=" + n;
            return tmdb(url).then(function (j) {
                var res = (j && j.results) || [], have = {}, add = 0;
                (lists[k] || []).forEach(function (x) { have[x.id] = 1; });
                res.forEach(function (x) { if (x && x.id && !have[x.id] && (x.poster_path || x.backdrop_path)) { have[x.id] = 1; (lists[k] = lists[k] || []).push(ref(x)); add++; } });
                morePage[k] = n < ((j && j.total_pages) || 0) ? n : -1;
                return add > 0;
            }, function () { return false; });
        })).then(function (r) { moreBusy = null; return r.some(function (x) { return x; }); });
    }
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
        }, function (e) { loading[f.key] = false; TV.log("world: " + f.key + ": " + e.message); });
    }
    function loadAll(changed) { FEEDS.forEach(function (f) { load(f, changed); }); }
    function refresh(changed) {
        FEEDS.forEach(function (f) { try { global.localStorage.removeItem(CACHE + f.key); } catch (e) {} });
        try { global.localStorage.removeItem(REC); } catch (e) {}
        loadAll(changed);
    }

    /* ---------- the cards ---------- */
    /* A title your playlist misses: a Stremio title (the same shape as js/data.js virtualOf), played from your addons */
    function virtual(kind, r) {
        var a = TV.stremio && TV.stremio.account(), type = kind === "series" ? "series" : "movie";
        if (!a || !r || !r.id) return null;
        var x = { src: a.id, kind: type, name: r.t || r.o, title: r.t || r.o, year: r.y || 0, released: r.d || "", cat: a.id + ":tmdb", added: 0,
                  poster: r.p ? TV.meta.img(r.p, "w342") : "", backdrop: r.b ? TV.meta.img(r.b, "w1280") : "", plot: r.ov || "", rating: 0,
                  tmdb: String(r.id), _ref: { id: r.id, t: r.t, o: r.o, y: r.y }, virtual: true, isWorldTmdb: true, wLang: r.l || "", wVote: r.v || 0, noIptvSource: true,
                  id: a.id + (type === "series" ? "|st" : "|mt") + r.id };
        if (type === "series") x.seriesId = "tmdb:" + r.id;
        else { x.sid = "tmdb:" + r.id; x.url = "stremio:" + a.id + ":movie:" + encodeURIComponent("tmdb:" + r.id); }
        return D.addVirtual ? D.addVirtual(x) : x;
    }
    /* A list's cards, in TMDB's order: your playlist's copy first, otherwise the Stremio title (once it has a Full HD / 4K stream) */
    var pending = 0;   // titles asked of your addons in the last render (for the empty tab's text)
    function itemsOf(f, max, first) {
        var refs = (lists[f.key] || []).slice(0, max || 40);
        if (!refs.length) return Promise.resolve([]);
        return D.findTitles(f.kind, refs, true).then(null, function () { return []; }).then(function (hits) {
            var mine = {}, used = {}, out = [];
            hits.forEach(function (x) { if (x._ref && !mine[x._ref.id] && !CAM.test(x.name || x.title || "")) mine[x._ref.id] = x; });
            var type = f.kind === "series" ? "series" : "movie", S2 = TV.stremio;
            refs.forEach(function (r) {
                var x = mine[r.id];
                REFS[(type === "series" ? "s" : "m") + r.id] = r;
                if (S2 && S2.rememberTmdb) S2.rememberTmdb(type, r.id, r.t || r.o || "", r.y || 0, r.o || "", r.l || f.lang || "");
                if (r.l === "id") LOW[(type === "series" ? "s" : "m") + r.id] = 1;   // js/stremio.js finds the TMDB id of an IMDb id itself
                if (!x) {
                    // a Stremio title only once your addons are known to have a stream for it (asked in the background,
                    // in the rows' order; the rows grow as the answers come, a title never shows and then goes)
                    if (!S2 || !S2.account()) return;
                    var known = S2.knownHas(type, r.id);
                    if (known === null) { pending++; S2.wantHas(type, r.id, function (v) { if (v) probed(); }, !!first); }
                    if (known !== true) return;
                }
                x = x || virtual(f.kind, r);
                if (!x || used[x.id]) return;
                used[x.id] = 1;
                if (OWN[r.l]) SOUND[x.id] = r.l;
                out.push(x);
            });
            return out;
        });
    }
    /* Several lists in turn, each title once */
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

    /* A row's titles, all of them (the row shows the first ROW_MAX, See All the rest) */
    function rowItems(r, by) {
        var items = blend(r.feeds.map(function (k) { return by[k] || []; }), 2000);
        if (r.byDate) items = byDateDesc(items);   // several lists of the newest: newest first, whichever list
        if (r.iptv === "movies") items = mergeLatest(iptvRow("movies"), items, 2000);
        else if (r.iptv) items = iptvRow(r.iptv, 500);
        return items;
    }

    /* ---------- your playlist's own Korean categories ("KR | Korean Movies", "K-Drama"…): their newest titles ---------- */
    var KO_CAT = /korea|k-?drama|(^|[^a-z])(kr|kor)([^a-z]|$)/i;
    function iptvRow(kind, max) {
        var cat = D.catalog && D.catalog(), out = [], seen = {};
        if (!cat || !cat[kind]) return out;
        cat[kind].cats.forEach(function (c) {
            var n = c.raw || c.name || "";
            if (c.off || c.media || !KO_CAT.test(n) || /\bdub/i.test(n)) return;
            D.itemsIn(kind, c.id).forEach(function (x) { if (!seen[x.id] && !CAM.test(x.name || x.title || "")) { seen[x.id] = 1; SOUND[x.id] = "ko"; out.push(x); } });
        });
        out.sort(function (a, b) { return (b.added || 0) - (a.added || 0) || (b.year || 0) - (a.year || 0); });
        return out.slice(0, max || 60);
    }
    function norm(x) { return String(x.title || x.name || "").toLowerCase().replace(/\(\d{4}\)|\[[^\]]*\]/g, "").replace(/[^a-z0-9가-힣]+/g, ""); }
    /* When a title came out: TMDB's release date; a playlist's title: when your playlist added it, or its year */
    function dateOf(x) {
        var d = x.released ? Date.parse(x.released) : 0;
        if (d) return d;
        if (x.added > 1e9) return Math.min(Date.now(), x.added * (x.added > 1e12 ? 1 : 1000));
        return x.year ? Date.UTC(x.year, 6, 1) : 0;
    }
    function byDateDesc(items) {
        return items.map(function (x, i) { return { x: x, d: dateOf(x), i: i }; })
            .sort(function (a, b) { return b.d - a.d || a.i - b.i; }).map(function (o) { return o.x; });
    }
    /* Latest movies from both: your IPTV's new Korean titles and TMDB's, newest first (by date, not by year), each title once */
    function mergeLatest(iptv, tmdbItems, max) {
        var seen = {}, out = [];
        iptv.concat(tmdbItems).forEach(function (x) {
            if (!x || seen[x.id]) return;
            var b = norm(x), k = b + "|" + (x.year || "");
            if (b && seen[k]) return;
            seen[x.id] = 1; if (b) seen[k] = 1;
            out.push(x);
        });
        return byDateDesc(out).slice(0, max || 80);
    }

    /* ---------- Recommended for You, Because You Watched ----------
       From what you watched lately (8 movies or series): TMDB's recommendations for each, the ones found for several
       first, then the ones of your four genres (Thriller, Horror, Sci-Fi, Action); English and Korean titles, and
       Indonesian horror; none you have ever watched. Asked again every 12 hours, or when you watch something new.
       Because You Watched: the recommendations of the last title you watched, alone. */
    var REC = "world_rec_v2", REC_TTL = 12 * 3600 * 1000, recBusy = false;
    var LIKED = { 53: 1, 27: 1, 878: 1, 28: 1, 80: 1, 9648: 1, 10765: 1, 10759: 1 };
    function recOk(r) {
        var g = r.genre_ids || [], l = r.original_language;
        // an English movie still in cinemas (out less than 45 days ago): only camera copies exist
        if (l === "en" && r.release_date && Date.parse(r.release_date) > Date.now() - 45 * 864e5) return false;
        if (l === "en" || l === "ko") return g.indexOf(16) < 0 && g.indexOf(10762) < 0;
        if (l === "id") return g.indexOf(27) >= 0 || g.indexOf(9648) >= 0 || g.indexOf(10765) >= 0;
        return false;
    }
    function liked(r) { var n = 0; (r.genre_ids || []).forEach(function (g) { if (LIKED[g]) n++; }); return Math.min(n, 2); }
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
    function useRec(c) {
        if (!c || !c.list) return;
        lists.recm = c.list.filter(function (r) { return r.k === "m"; }); lists.recs = c.list.filter(function (r) { return r.k === "s"; });
        lists.bec = (c.because && c.because.list) || [];
    }
    function loadRec(changed) {
        noteSeen();
        var seeds = recSeeds(), sig = seeds.map(function (x) { return x.id; }).join(","), c = readRec();
        useRec(c);
        if ((c && c.sig === sig && Date.now() - c.at < REC_TTL) || recBusy || !key() || !seeds.length) return;
        recBusy = true;
        Promise.all(seeds.map(function (it) {
            var kind = it.kind === "series" ? "tv" : "movie";
            return tmdbOf(it).then(function (id) {
                if (!id) return { kind: kind, id: 0, list: [], it: it };
                return tmdb(API + "/" + kind + "/" + id + "/recommendations?api_key=" + key() + "&language=" + (TV.locale || "en-US") + "&page=1")
                    .then(function (j) { return { kind: kind, id: id, list: (j && j.results) || [], it: it }; }, function () { return { kind: kind, id: id, list: [], it: it }; });
            });
        })).then(function (all) {
            var score = {}, refs = {}, seeds0 = {}, because = null;
            all.forEach(function (a) { if (a.id) seeds0[(a.kind === "tv" ? "s" : "m") + a.id] = 1; });
            all.forEach(function (a) {
                var mineList = [];
                a.list.forEach(function (r, i) {
                    var k = (a.kind === "tv" ? "s" : "m") + r.id;
                    if (!r.id || seeds0[k] || !recOk(r) || !(r.poster_path || r.backdrop_path) || watchedBefore(k.charAt(0), r.id, [r.title || r.name, r.original_title || r.original_name])) return;
                    if (!refs[k]) { refs[k] = ref(r); refs[k].k = k.charAt(0); }
                    score[k] = (score[k] ? score[k] + 15 : 0) + 20 - i * 0.5 + liked(r) * 3;   // found for two titles: well above the rest
                    mineList.push(refs[k]);
                });
                if (!because && mineList.length >= 4) because = { t: a.it.title || a.it.name || "", k: a.kind === "tv" ? "s" : "m", list: mineList.slice(0, 20) };
            });
            var list = Object.keys(score).sort(function (a, b) { return score[b] - score[a]; }).slice(0, 40).map(function (k) { return refs[k]; });
            var rec = { at: Date.now(), sig: sig, list: list, because: because };
            try { global.localStorage.setItem(REC, JSON.stringify(rec)); } catch (e) {}
            useRec(rec);
            recBusy = false;
            changed();
        }, function (e) { recBusy = false; TV.log("world: recommendations: " + e.message); });
    }
    /* Everything you ever watched (kept here: the app's own history keeps the last ones only), by TMDB id and by name */
    var SEEN = "world_seen_v1", seen = null;
    function seenStore() { if (!seen) { try { seen = JSON.parse(global.localStorage.getItem(SEEN) || "{}") || {}; } catch (e) { seen = {}; } } return seen; }
    function bare(t) {
        var n = String((TV.smart && TV.smart.title ? TV.smart.title(String(t || "")).title : t) || "");
        return n.toLowerCase().replace(/^\s*[a-z]{2,3}\s*[-|:]\s*/, "").replace(/[\[(][^\])]*[\])]/g, "").replace(/\b(19|20)\d\d\b/, "").replace(/[^a-z0-9가-힣]+/g, "");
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
        if (Object.keys(s).length !== n) { try { global.localStorage.setItem(SEEN, JSON.stringify(s)); } catch (e) {} }
        return s;
    }
    function watchedBefore(kind, id, names) {
        var s = seenStore();
        if (id && s[(kind === "series" || kind === "s" ? "s" : "m") + id]) return true;
        return names.some(function (t) { var b = t && bare(t); return b && s["n:" + b]; });
    }
    function notWatched(x) {
        var r = D.resumeOf(x.id);
        if (r && (r.done || r.pos > 0)) return false;
        return !watchedBefore(x.kind, (x._ref && x._ref.id) || x.tmdb, [x.name || x.title, x._ref && x._ref.t, x._ref && x._ref.o]);
    }
    function recItems() {
        var order = {}, c = readRec();
        ((c && c.list) || []).forEach(function (r, i) { order[r.k + r.id] = i; });
        var bk = c && c.because ? c.because.k : "m";
        return Promise.all([itemsOf({ key: "recm", kind: "movies" }), itemsOf({ key: "recs", kind: "series" }), itemsOf({ key: "bec", kind: bk === "s" ? "series" : "movies" })]).then(function (l) {
            function rank(x) { var id = (x._ref && x._ref.id) || x.tmdb, k = (x.kind === "series" ? "s" : "m") + id; return order[k] === undefined ? 999 : order[k]; }
            noteSeen();
            return { rec: l[0].concat(l[1]).filter(notWatched).sort(function (a, b) { return rank(a) - rank(b); }),
                     because: l[2].filter(notWatched), becauseOf: (c && c.because && c.because.t) || "" };
        });
    }

    /* ---------- New Episodes: a show you finished the last episode of, when a newer one is out ---------- */
    var NEWEP = "world_newep_v1", NEW_FAST = 5 * 60 * 1000, NEW_TTL = 3 * 3600 * 1000, NEW_DAYS = 60, checking = {}, newEp = null;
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
    function newEpisodes(found) {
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
    setInterval(function () { if (!document.hidden && view) newEpisodes(function () { view.changed(); }); }, NEW_FAST);

    /* ---------- the tab (like js/telugu.js's) ---------- */
    function makeView() {
        var v = TV.vodView({
            id: ID,
            lang: function (it) { var l = it.wLang || SOUND[it.id]; return l && LANGS[l] ? LANGS[l].name : OTHER[l] || ""; },
            kicker: function (it) { return it.wLang && LANGS[it.wLang] ? LANGS[it.wLang].name : "VOD"; },
            start: function () { loadAll(v.changed); loadRec(v.changed); },
            data: function () {
                pending = 0;
                return Promise.all(FEEDS.map(function (f) { return itemsOf(f, (lists[f.key] || []).length); }).concat([recItems()])).then(function (l) {
                    var by = {}, rec = l[FEEDS.length];
                    FEEDS.forEach(function (f, i) { by[f.key] = l[i]; });
                    var rows = [
                        { title: "New Episodes", kind: "wide", items: newEpisodes(function () { probed(); }), make: function (x) {
                            var e = x.newEp;
                            return TV.card.wide(x.item, { sub: "New Episode · " + T("S{s} E{e}", { s: e.season, e: e.episode }) + (e.title ? " · " + e.title : "") });
                        } },
                        { title: T("Continue Watching"), kind: "wide", items: D.continueWatching(), make: function (x) {
                            var r = x.resume, sub = r.upNext ? "Next Episode · " + (r.epLabel || "") : (r.epLabel || (r.dur ? T("{n} min left", { n: Math.max(1, Math.round((r.dur - r.pos) / 60)) }) : ""));
                            return TV.card.wide(x.item, { sub: sub, progress: r.upNext ? 0 : (r.dur ? r.pos / r.dur : 0) });
                        } },
                        { title: "Recommended for You", items: rec.rec, sub: "From what you watch" }
                    ];
                    if (rec.becauseOf) rows.push({ title: "Because You Watched " + rec.becauseOf, items: rec.because, sub: "More like it" });
                    ROWS.forEach(function (r) {
                        var all = rowItems(r, by);
                        rows.push({ title: r.title, sub: sub(r.kind), hero: r.hero, items: all.slice(0, ROW_MAX), all: all, def: r.feeds.length ? r : null,
                            listed: r.feeds.length ? r.feeds.reduce(function (n, k) { return n + (lists[k] || []).length; }, 0) : undefined });
                    });
                    var anyList = FEEDS.some(function (f) { return (lists[f.key] || []).length; });
                    return { rows: rows, empty: !key() ? "Add your TMDB key in Settings to see English, Korean and Indonesian horror movies and series." :
                        !anyList ? (FEEDS.some(function (f) { return loading[f.key]; }) ? T("Loading…") : "TMDB did not answer. Try again later.") :
                        TV.stremio && TV.stremio.account() && pending ? "Finding the titles your addons have in Full HD or 4K… They appear here as they are found." :
                        "Link your Stremio account (with your TorBox addon) in Settings to play these titles." };
                });
            },
            // See All: the next page of the row's lists; the row's titles as they are now (its titles checked first)
            more: function (def) { return fetchMore(def.feeds); },
            items: function (def) {
                return Promise.all(def.feeds.map(function (k) { return itemsOf(byKey[k], (lists[k] || []).length, true); })).then(function (l) {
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

    // the core knows the fork's tab by this name (app.js, js/telugu.js)
    global.TeluguModule = { tabs: tabs, refresh: function () { if (view) view.refresh(); }, feeds: FEEDS };
})(window);
