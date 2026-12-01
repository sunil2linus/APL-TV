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
    var CACHE = "world_cache_v5_", TTL = 6 * 3600 * 1000, ROW_MAX = 45;
    // camera copies, also when written as one word: HDCAMRip, HDTSRip, CAM-HD, TSRip...
    var CAM = { test: function (t) { return !!(TV.stremio && TV.stremio.isCam && TV.stremio.isCam(t)); } };   // js/stremio.js isCam

    function day(n) { return new Date(Date.now() - (n || 0) * 864e5).toISOString().slice(0, 10); }
    function key() { return (global.TV_KEYS && global.TV_KEYS.tmdb) || TV.load("tmdbKey", "") || ""; }

    /* ---------- the lists asked of TMDB ----------
       Each language's own thresholds (TMDB votes: an English title needs many more to be more than noise).
       Indonesian: horror only (movies: genre 27; series: Mystery 9648 or Sci-Fi & Fantasy 10765). */
    var LANGS = {
        en: { name: "English", latestVotes: 15, seriesVotes: 10, trendDays: 120, genreVotes: 150, topM: 800, topS: 250, pages: 2 },
        ko: { name: "Korean", latestVotes: 2, seriesVotes: 2, trendDays: 365, genreVotes: 10, topM: 40, topS: 20, pages: 2 },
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
    var NOT_KIDS = "&without_genres=16%2C10751%2C10762%2C10764%2C10767";   // no animation, family, kids, reality or talk shows
    var FEEDS = [];
    function feed(k, kind, lang, q, pages) { FEEDS.push({ key: k, kind: kind, lang: lang, q: q, pages: pages || 1 }); }
    // the language's own genre filter: Indonesian ones are horror (and the genre asked, if any)
    function only(lang, kind, genre) {
        if (!LANGS[lang].horror) return genre ? "&with_genres=" + genre : "";
        if (kind === "series") return "&with_genres=" + ID_SERIES;
        return "&with_genres=27" + (genre && genre !== "27" ? "%2C" + genre : "");
    }
    ["en", "ko", "id"].forEach(function (l) {
        var L = LANGS[l];
        // latest movies, newest first. English: out to watch at home already (digital or disc release). Korean and
        // Indonesian films rarely have their home release on TMDB: any out already (the Full HD / 4K check leaves out
        // the ones only in cinemas)
        if (l === "en") feed("lm_en", "movies", l, function () { return "sort_by=primary_release_date.desc" + homeOut(l) + "&release_date.gte=" + day(75) + "&vote_count.gte=" + L.latestVotes; }, 4);
        else feed("lm_" + l, "movies", l, function () { return "sort_by=primary_release_date.desc" + homeOut(l) + "&vote_count.gte=" + L.latestVotes + only(l, "movies"); }, L.pages);
        // the newest ones TMDB has no length for yet (the 60 minutes rule leaves them out): one more list, without it
        if (l !== "en") feed("ln_" + l, "movies", l, function () { return "sort_by=primary_release_date.desc&primary_release_date.lte=" + day() + "&primary_release_date.gte=" + day(120) + "&vote_count.gte=" + L.latestVotes + only(l, "movies"); }, 2);
        feed("tm_" + l, "movies", l, function () { return "sort_by=popularity.desc&primary_release_date.gte=" + day(L.trendDays) + homeOut(l) + only(l, "movies"); }, L.pages);
        feed("ls_" + l, "series", l, function () { return "sort_by=first_air_date.desc&first_air_date.lte=" + day() + "&vote_count.gte=" + L.seriesVotes + NOT_KIDS + only(l, "series"); }, L.pages);
        // trending series: the most watched among the ones with an episode out lately
        feed("ts_" + l, "series", l, function () { return "sort_by=popularity.desc&air_date.gte=" + day(l === "id" ? 365 : 60) + "&air_date.lte=" + day() + NOT_KIDS + only(l, "series"); }, L.pages);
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
    var byKey = {};
    FEEDS.forEach(function (f) { byKey[f.key] = f; });
    var REFS = {};   // "m123" / "s123" -> its TMDB result (for js/stremio.js imdbFallback)

    /* ---------- the rows: their lists, mixed in turn (one English, one Korean, one Indonesian…) ---------- */
    function gk(g, kind) { return ["en", "ko", "id"].map(function (l) { return "g" + g.key + kind + "_" + l; }).filter(function (k) { return byKey[k]; }); }
    var ROWS = [
        { title: "Latest English Movies", feeds: ["lm_en"], kind: "movies", hero: 3 },
        { title: "Latest Korean Movies", feeds: ["lm_ko", "ln_ko"], kind: "movies", iptv: "movies", hero: 2, byDate: true },
        { title: "Latest Indonesian Horror", feeds: ["lm_id", "ln_id", "ls_id"], kind: "mixed", hero: 1, byDate: true },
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
    var SOUND = {}, OWN = { ko: 1, id: 1 };   // item id -> "ko" / "id"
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
    var COUNTRY = { ko: /korea/i, id: /indonesia/i, en: /\b(united states|usa|united kingdom|uk|canada|australia|ireland|new zealand)\b/i };
    if (TV.stremio) TV.stremio.imdbFallback = function (type, tmdbId) {
        var r = REFS[(type === "series" ? "s" : "m") + tmdbId];
        if (!r) return Promise.resolve("");
        return TV.stremio.cinemetaFind(type, [r.t, r.o], r.y, COUNTRY[r.l] || null);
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
    var morePage = {}, moreBusy = false;
    function fetchMore(keys) {
        if (moreBusy || !key()) return Promise.resolve(false);
        moreBusy = true;
        return Promise.all(keys.map(function (k) {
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
        })).then(function (r) { moreBusy = false; return r.some(function (x) { return x; }); });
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
    var NEWEP = "world_newep_v1", NEW_TTL = 3 * 3600 * 1000, NEW_DAYS = 60, checking = {}, newEp = null;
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
        var all = [], now = Date.now();
        Object.keys(seasons || {}).forEach(function (k) { all = all.concat(seasons[k] || []); });
        all = all.filter(function (e) { return +e.season > 0 && !(e.released && Date.parse(e.released) > now); });
        all.sort(function (a, b) { return a.season - b.season || a.episode - b.episode; });
        var w = all.filter(function (e) { return String(e.id) === String(r.ep); })[0], m;
        if (!w && (m = String(r.ep || "").match(/:(\d+):(\d+)$/))) w = { season: +m[1], episode: +m[2] };
        if (!w) return null;
        return all.filter(function (e) { return (+e.season > +w.season || (+e.season === +w.season && +e.episode > +w.episode)) && !D.watched(it, e); })[0] || null;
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
        D.recentlyWatched("series").slice(0, 20).forEach(function (it) {
            var r = D.resumeOf(it.id);
            if (!r || !r.series || !r.done || r.upNext || r.manual || now - r.at > NEW_DAYS * 864e5) return;
            var c = store[it.id];
            if (!c || c.last !== r.at || now - c.at > NEW_TTL) checkNew(it, r, found);
            if (c && c.last === r.at && c.ep) out.push({ item: it, resume: r, newEp: c.ep });
        });
        return out;
    }

    /* ---------- the tab (like js/telugu.js's) ---------- */
    function makeView() {
        var root, page, heroEl, rowsEl, strips = [], zone = -1, featured = [], heroIndex = 0, heroNav = null, visible = false, dirty = true, heroTimer = null, token = 0;
        var info = null, infoOf = null;
        function build() {
            root = TV.$("v-" + ID);
            root.innerHTML = "";
            page = el("div", "home"); heroEl = el("div", "hero"); rowsEl = el("div", "rows");
            page.appendChild(heroEl); page.appendChild(rowsEl);
            root.appendChild(page);
            // the focused title's plot, above the rows (the rows start at 360 px: see scrollTo)
            info = el("div", "wfocus");
            info.style.cssText = "position:absolute;left:0;top:0;width:1920px;height:350px;box-sizing:border-box;padding:70px 500px 0 96px;z-index:3;pointer-events:none;display:none;" +
                "background:linear-gradient(180deg,rgba(6,7,11,0.97) 0%,rgba(6,7,11,0.93) 82%,rgba(6,7,11,0) 100%);text-shadow:0 2px 14px rgba(0,0,0,0.7);";
            root.appendChild(info);
        }
        /* The focused title: its name, year, TMDB rating, language and plot (asked of TMDB when the card has none) */
        function showInfo(it) {
            if (!info || !it || it === infoOf) return;
            infoOf = it;
            fillInfo(info, it, function () { return infoOf === it; });
        }
        /* box: the name, year, rating, language and plot of it (the plot asked of TMDB when the card has none) */
        function fillInfo(box, it, still) {
            var bits = [];
            if (it.year) bits.push(String(it.year));
            var vote = it.wVote || it.rating || 0;
            if (vote) bits.push("\u2605 " + (+vote).toFixed(1));
            var lang = it.wLang || SOUND[it.id];
            if (lang && LANGS[lang]) bits.push(LANGS[lang].name);
            bits.push(it.kind === "series" ? "Series" : "Movie");
            box.innerHTML = "<div style='font-size:46px;font-weight:700;letter-spacing:-0.5px;line-height:1.1;margin-bottom:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis'>" + esc(it.title || it.name || "") + "</div>" +
                "<div style='font-size:23px;font-weight:600;color:rgba(255,255,255,0.75);margin-bottom:12px'>" + esc(bits.join("  \u00b7  ")) + "</div>" +
                "<div class='wfocus__plot' style='font-size:26px;line-height:1.36;color:rgba(255,255,255,0.88);display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden'>" + esc(it.plot || "") + "</div>";
            if (!it.plot && TV.meta && TV.meta.enabled()) {
                TV.meta.lookup(it).then(function (m) {
                    if (!still() || !m || !m.overview) return;
                    var p = box.querySelector(".wfocus__plot");
                    if (p) p.textContent = m.overview;
                });
            }
        }
        function drawHero(item) {
            heroEl.innerHTML = "";
            if (!item) return;
            heroEl.appendChild(el("div", "hero__kicker", esc(item.wLang && LANGS[item.wLang] ? LANGS[item.wLang].name : "VOD")));
            var title = el("div", "hero__title", esc(item.title || item.name));
            heroEl.appendChild(title);
            var bits = [];
            if (item.year) bits.push("<span>" + item.year + "</span>");
            heroEl.appendChild(el("div", "hero__meta", bits.join("<span class='dot'></span>")));
            var desc = el("div", "hero__desc", esc(item.plot || ""));
            heroEl.appendChild(desc);
            var btns = el("div", "hero__btns"), r = D.resumeOf(item.id);
            var play = el("div", "btn btn--primary", TV.icon("play", 28) + esc(r && r.pos > 60 ? T("Resume") : (item.kind === "series" ? T("Episodes") : T("Play"))));
            var more = el("div", "btn", TV.icon("info", 28) + esc(T("More Info")));
            btns.appendChild(play); btns.appendChild(more);
            heroEl.appendChild(btns);
            var dots = el("div", "hero__dots");
            featured.forEach(function (f, i) { dots.appendChild(el("i", i === heroIndex ? "is-on" : "")); });
            heroEl.appendChild(dots);
            heroNav = new TV.Nav({ onSelect: function (i) { if (i === 0 && item.kind === "movie") TV.detail.play(item); else TV.detail.open(item); } });
            heroNav.setTiles([play, more], 0);
            if (zone !== -1 || TV.shell.focusOn() !== "view") heroNav.blur();
            if (visible && zone === -1) TV.bg(item.backdrop || "");
            TV.meta.lookup(item).then(function (m) {
                if (!m || featured[heroIndex] !== item) return;
                if (m.logo) { var im = el("img", "hero__logo"); im.src = m.logo; im.onload = function () { if (title.parentNode) title.parentNode.replaceChild(im, title); }; }
                if (m.overview && !item.plot) desc.textContent = m.overview;
                if (!item.backdrop && m.backdrop && visible && zone === -1) TV.bg(m.backdrop);
            });
        }
        function rotate() {
            clearInterval(heroTimer);
            heroTimer = setInterval(function () {
                if (!visible || zone !== -1 || featured.length < 2 || TV.topNav() !== TV.shell.screen || TV.shell.focusOn() !== "view") return;
                heroIndex = (heroIndex + 1) % featured.length;
                drawHero(featured[heroIndex]);
                heroNav.refocus();
            }, 10000);
        }
        var bgSoon = TV.debounce(function (it) {
            if (!visible || !it) return;
            if (it.backdrop) TV.bg(it.backdrop);
            else TV.meta.lookup(it).then(function (m) { if (m && m.backdrop && visible && strips[zone] && strips[zone].current() === it) TV.bg(m.backdrop); });
        }, 800);
        function addRow(title, items, kind, opts) {
            if (!items.length) return;
            opts = opts || {};
            // a poster row ends with a See All card: the whole list on a page of its own
            if (kind === "poster") items = items.concat([{ seeAll: true, title: title, all: opts.all || items, def: opts.def || null, id: "seeall:" + title }]);
            var s = new TV.Strip({
                title: title, sub: opts.sub, items: items, kind: kind, height: kind === "poster" ? 440 : 300,
                make: function (it) { return it.seeAll ? seeAllCard(it) : opts.make ? opts.make(it) : TV.card.poster(it); },
                onFocus: function (i, it) { if (it.seeAll) return; bgSoon(it.item || it); if (visible && strips[zone] === s) showInfo(it.item || it); }
            });
            s._title = title;
            strips.push(s);
            rowsEl.appendChild(s.root);
        }
        function seeAllCard(it) {
            var c = el("div", "card card--poster");
            c.innerHTML = "<div class='card__art' style='display:flex;flex-direction:column;align-items:center;justify-content:center;background:rgba(255,255,255,0.08);border-radius:14px'>" +
                "<div style='font-size:34px;font-weight:700'>See All</div><div style='font-size:22px;opacity:0.7;margin-top:10px'>" + esc(String(it.all.length) + (it.def && it.def.feeds.length ? "+" : "")) + " titles</div></div>";
            return c;
        }
        function empty(text) {
            heroEl.innerHTML = ""; heroEl.style.display = "none"; featured = []; heroNav = null;
            var e = el("div", "empty");
            e.style.top = "300px";
            e.innerHTML = "<div class='empty__title'>VOD</div><div class='empty__text'>" + esc(text) + "</div>";
            page.appendChild(e);
        }
        function draw(rows, rec) {
            page.innerHTML = ""; page.appendChild(heroEl); page.appendChild(rowsEl);
            rowsEl.innerHTML = ""; strips = [];
            var all = [];
            rows.forEach(function (l) { all = all.concat(l.items); });
            if (!all.length) {
                var anyList = FEEDS.some(function (f) { return (lists[f.key] || []).length; });
                empty(!key() ? "Add your TMDB key in Settings to see English, Korean and Indonesian horror movies and series." :
                      !anyList ? (FEEDS.some(function (f) { return loading[f.key]; }) ? T("Loading…") : "TMDB did not answer. Try again later.") :
                      TV.stremio && TV.stremio.account() && pending ? "Finding the titles your addons have in Full HD or 4K… They appear here as they are found." :
                      "Link your Stremio account (with your TorBox addon) in Settings to play these titles.");
                return;
            }
            featured = [];
            rows.forEach(function (l) { if (l.hero) featured = featured.concat(l.items.filter(function (x) { return x.backdrop; }).slice(0, l.hero)); });
            if (featured.length < 3) featured = all.filter(function (x) { return x.backdrop; }).slice(0, 8);
            heroIndex = Math.min(heroIndex, Math.max(0, featured.length - 1));
            heroEl.style.display = ""; rowsEl.style.paddingTop = "0";
            drawHero(featured[heroIndex]);
            addRow("New Episodes", newEpisodes(probed), "wide", {
                make: function (x) {
                    var e = x.newEp;
                    return TV.card.wide(x.item, { sub: "New · " + T("S{s} E{e}", { s: e.season, e: e.episode }) + (e.title ? " · " + e.title : "") });
                }
            });
            addRow(T("Continue Watching"), D.continueWatching(), "wide", {
                make: function (x) {
                    var r = x.resume, sub = r.upNext ? T("Up Next") + " · " + (r.epLabel || "") : (r.epLabel || (r.dur ? T("{n} min left", { n: Math.max(1, Math.round((r.dur - r.pos) / 60)) }) : ""));
                    return TV.card.wide(x.item, { sub: sub, progress: r.upNext ? 0 : (r.dur ? r.pos / r.dur : 0) });
                }
            });
            addRow("Recommended for You", rec.rec, "poster", { sub: "From what you watch" });
            if (rec.becauseOf) addRow("Because You Watched " + rec.becauseOf, rec.because, "poster", { sub: "More like it" });
            rows.forEach(function (l) { addRow(l.title, l.items, "poster", { sub: sub(l.kind), all: l.all, def: l.def }); });
            if (zone >= strips.length) zone = strips.length - 1;
            if (!featured.length && zone === -1) zone = 0;
            rotate();
        }
        function render() {
            dirty = false;
            if (!page) build();
            var mine = ++token;
            loadAll(changed);
            loadRec(changed);
            pending = 0;
            Promise.all(FEEDS.map(function (f) { return itemsOf(f, (lists[f.key] || []).length); }).concat([recItems()])).then(function (l) {
                var by = {}, rec = l[FEEDS.length];
                FEEDS.forEach(function (f, i) { by[f.key] = l[i]; });
                var rows = ROWS.map(function (r) {
                    var all = rowItems(r, by);
                    return { title: r.title, kind: r.kind, hero: r.hero, items: all.slice(0, ROW_MAX), all: all, def: r };
                });
                if (mine !== token) return;
                var z = zone, keep = where();
                draw(rows, rec);
                zone = Math.min(z, strips.length - 1);
                back(keep);
                if (zone < 0 && !featured.length) zone = 0;
                if (visible) paint();
            }, function (e) { TV.log("world: " + e.message); });
        }
        function scrollTo() {
            var inRows = zone >= 0 && !!strips[zone];
            page.classList.toggle("is-rows", inRows);
            document.body.classList.toggle("in-rows", inRows && visible && !!TV.shell && TV.shell.focusOn() === "view");
            if (info) {
                info.style.display = inRows && visible ? "" : "none";
                var cur = inRows && strips[zone].current();
                if (cur) showInfo(cur.item || cur);
            }
            if (!inRows) { page.style.transform = "translateY(0)"; return; }
            page.style.transform = "translateY(" + Math.min(0, -(strips[zone].root.offsetTop - 360)) + "px)";
        }
        function paint(active) {
            if (!page) return;
            if (active === undefined) active = TV.shell.focusOn() === "view" && visible;
            strips.forEach(function (s, i) { s.setActive(active && i === zone); });
            if (heroNav) { if (active && zone === -1) heroNav.refocus(); else heroNav.blur(); }
            scrollTo();
            if (zone === -1 && featured[heroIndex] && visible) TV.bg(featured[heroIndex].backdrop || "");
        }
        function activate(it) {
            if (!it) return;
            if (it.seeAll) { openGrid(it); return; }
            if (it.newEp) { TV.detail.open(it.item, { playEp: { season: it.newEp.season, episode: it.newEp.episode, pos: 0 } }); return; }
            if (it.item) { if (it.item.kind === "movie") TV.detail.play(it.item, it.resume.pos); else TV.detail.open(it.item, { resume: true }); return; }
            TV.detail.open(it);
        }
        /* ---------- See All: a row's whole list, seven posters a line; more pages asked of TMDB near its end ---------- */
        var grid = null;
        function openGrid(row) {
            var g = grid = { row: row, items: row.all.slice(), cards: [], i: 0, step: 0, done: !row.def || !row.def.feeds.length };
            g.el = el("div", "wgrid");
            g.el.style.cssText = "position:absolute;left:0;top:0;width:1920px;height:1080px;z-index:20;background:#06070b;";
            g.el.appendChild(el("div", "", "<div style='position:absolute;left:96px;top:40px;font-size:30px;font-weight:700;color:rgba(255,255,255,0.7)'>" + esc(row.title) +
                " <span class='wgrid__n' style='font-size:22px;font-weight:500;color:rgba(255,255,255,0.5);margin-left:14px'></span></div>"));
            // the focused title, described above the grid (as in the rows)
            g.info = el("div", "wgrid__info");
            g.info.style.cssText = "position:absolute;left:96px;top:92px;width:1320px;height:250px;overflow:hidden;";
            g.el.appendChild(g.info);
            var box = el("div", "vod__grid");
            box.style.top = "350px";
            g.inner = el("div", "vod__gridin");
            box.appendChild(g.inner); g.el.appendChild(box);
            root.appendChild(g.el);
            document.body.classList.add("in-rows");
            addCards(g);
            TV.pushNav(gridScreen);
            focusGrid(0);
            gridUpdate(g);
        }
        function addCards(g) {
            for (var k = g.cards.length; k < g.items.length; k++) { var c = TV.card.poster(g.items[k]); g.cards.push(c); g.inner.appendChild(c); }
            g.el.querySelector(".wgrid__n").textContent = g.items.length + " titles" + (g.done ? "" : " \u00b7 more as you scroll down");
        }
        function focusGrid(i) {
            var g = grid;
            if (!g || !g.cards.length) return;
            i = TV.clamp(i, 0, g.cards.length - 1);
            if (g.cards[g.i]) g.cards[g.i].classList.remove("is-focused");
            g.i = i;
            g.cards[i].classList.add("is-focused");
            if (!g.step && g.cards.length > 7) g.step = g.cards[7].offsetTop - g.cards[0].offsetTop;
            var line = Math.floor(i / 7), step = g.step || 440;
            g.inner.style.transform = "translateY(" + (-line * step) + "px)";   // the focused line at the top, under its description
            var it = g.items[i];
            if (it && g.infoOf !== it) { g.infoOf = it; fillInfo(g.info, it, function () { return grid === g && g.infoOf === it; }); }
            for (var k = Math.max(0, (line - 2) * 7); k < Math.min(g.cards.length, (line + 4) * 7); k++) { var c = g.cards[k]; if (c._art && !c._loaded) { c._loaded = true; c._art(); } }
            // near the end: the next page of the row's lists
            if (!g.done && line >= Math.floor((g.cards.length - 1) / 7) - 2) more(g);
        }
        function more(g) {
            fetchMore(g.row.def.feeds).then(function (added) {
                if (grid !== g) return;
                if (!added) { g.done = true; addCards(g); return; }
                return gridUpdate(g);
            });
        }
        /* The grid's titles found since: added at its end (the focus stays where it is); its titles asked first */
        function gridUpdate(g) {
            if (!g || !g.row.def || !g.row.def.feeds.length) return Promise.resolve();
            return Promise.all(g.row.def.feeds.map(function (k) { return itemsOf(byKey[k], (lists[k] || []).length, true); })).then(function (l) {
                if (grid !== g) return;
                var by = {}, have = {}, n0 = g.items.length;
                g.row.def.feeds.forEach(function (k, n) { by[k] = l[n]; });
                g.items.forEach(function (x) { have[x.id] = 1; });
                rowItems(g.row.def, by).forEach(function (x) { if (!have[x.id]) { have[x.id] = 1; g.items.push(x); } });
                addCards(g);
                if (g.items.length !== n0) focusGrid(g.i);
            });
        }
        var gridSoon = TV.debounce(function () { if (grid) gridUpdate(grid); }, 1500);
        function closeGrid() {
            if (!grid) return;
            if (grid.el.parentNode) grid.el.parentNode.removeChild(grid.el);
            grid = null;
            TV.popNav(gridScreen);
            if (visible) paint(true);
        }
        var gridScreen = {
            key: function (code) {
                var K = TV.KEY, g = grid;
                if (TV.isBack(code)) { closeGrid(); return; }
                if (!g) return;
                var d = code === K.LEFT ? -1 : code === K.RIGHT ? 1 : code === K.UP ? -7 : code === K.DOWN ? 7 : 0;
                if (!d) return;
                var n = g.i + d;
                if (code === K.DOWN && n >= g.cards.length && Math.floor(g.i / 7) < Math.floor((g.cards.length - 1) / 7)) n = g.cards.length - 1;
                if (n < 0 || n >= g.cards.length || ((code === K.LEFT || code === K.RIGHT) && Math.floor(n / 7) !== Math.floor(g.i / 7))) { TV.sound.edge(); return; }
                TV.sound.tick();
                focusGrid(n);
            },
            ok: function () { var g = grid, it = g && g.items[g.i]; if (it) TV.detail.open(it); },
            longOk: function () { var g = grid, it = g && g.items[g.i]; if (it) TV.titleMenu(it, function () {}, {}); }
        };

        var changed = TV.debounce(function () { dirty = true; if (visible && TV.topNav() === TV.shell.screen) render(); }, 600);
        D.onChange(changed);
        // titles found to have no Full HD / 4K stream leave the rows, but never under the focus while you browse them
        /* New titles found (or gone) are drawn also while you browse the rows: each row keeps the title under its focus,
           and the rows are drawn again only once you have not pressed a key for 2.5 s */
        var lastKey = 0;
        var settle = TV.debounce(function () {
            if (!dirty || !visible || TV.topNav() !== TV.shell.screen) return;
            if (zone >= 0 && TV.shell.focusOn() === "view" && Date.now() - lastKey < 2500) { settle(); return; }
            render();
        }, 3000);
        function where() {
            var at = {};
            strips.forEach(function (s, i) { var c = s.current(); at[s._title] = { id: c && (c.id || (c.item && c.item.id)), i: s.index, on: i === zone }; });
            return at;
        }
        function back(at) {
            strips.forEach(function (s, i) {
                var w = at[s._title];
                if (!w) return;
                var j = -1;
                s.items.forEach(function (c, k) { if (j < 0 && w.id && (c.id || (c.item && c.item.id)) === w.id) j = k; });
                if (j < 0) j = Math.min(w.i, s.items.length - 1);
                if (j > 0) s.focus(j, true);
                if (w.on) zone = i;
            });
        }
        probed = function () { dirty = true; settle(); gridSoon(); };
        return {
            show: function () { if (!page) build(); visible = true; if (dirty || !strips.length) render(); paint(); },
            hide: function () { closeGrid(); visible = false; clearInterval(heroTimer); document.body.classList.remove("in-rows"); },
            enter: function () { paint(true); },
            blur: function () { if (featured.length) zone = -1; paint(false); if (dirty && visible) settle(); },
            key: function (code) {
                var K = TV.KEY;
                lastKey = Date.now();
                if (!strips.length && !heroNav) return false;
                if (code === K.UP) { if (zone === -1 || (zone === 0 && !featured.length)) return false; zone--; TV.sound.tick(); paint(true); return true; }
                if (code === K.DOWN) { if (zone < strips.length - 1) { zone++; TV.sound.tick(); paint(true); } else TV.sound.edge(); return true; }
                if (code === K.LEFT || code === K.RIGHT) {
                    var d = code === K.LEFT ? -1 : 1;
                    if (zone === -1) { if (heroNav) heroNav.move(d < 0 ? "left" : "right"); return true; }
                    if (!strips[zone].move(d)) TV.sound.edge();
                    return true;
                }
                return false;
            },
            ok: function () { if (zone === -1) { if (heroNav) heroNav.ok(); return; } if (strips[zone]) activate(strips[zone].current()); },
            canHold: function () { var c = zone >= 0 && strips[zone] && strips[zone].current(); return !!c && !c.seeAll; },
            longOk: function () {
                var it = strips[zone] && strips[zone].current();
                if (it) TV.titleMenu(it.item || it, function () { dirty = true; if (visible) render(); }, { continueRow: !!it.item && !it.newEp });
            },
            refresh: function () { refresh(changed); }
        };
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
