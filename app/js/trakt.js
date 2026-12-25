/* ============================================================
   trakt.js: Public Trakt Lists, direct transport, bounded LRU
   IDB cache, conservative media matching, and full-screen picker.
   ES5 only. Zero network calls or timers when unused.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV = global.TV || {};
    var LRU_KEY = "trakt:v1:_lru";
    var LRU_MAX = 60;
    var REFRESH_COOLDOWN_MS = 30000;
    var PAGE_LIMIT = 24;

    var gen = 1;
    var inFlight = Object.create(null);
    var queue = [];
    var activeReqs = 0;
    var rowState = Object.create(null); // rowId -> { pages, items, seen, page, pageCount, itemCount, lastUpdated, updatedAt, offline, error }
    var lruCache = null; // lazy-loaded array of keys (oldest first)
    var catalogIndex = null;
    var catalogRef = null;

    function profileId() {
        try {
            if (TV.profiles && TV.profiles.active) {
                var p = TV.profiles.active();
                if (p && p.id) return String(p.id);
            }
        } catch (e) {}
        return "default";
    }

    function isKids() {
        try { return !!(TV.profiles && TV.profiles.isKids && TV.profiles.isKids()); } catch (e) { return false; }
    }

    function bumpGen() {
        gen++;
        inFlight = Object.create(null);
        rowState = Object.create(null);
        catalogIndex = null;
        catalogRef = null;
        return gen;
    }

    if (TV.profiles && TV.profiles.onChange) {
        TV.profiles.onChange(function () { bumpGen(); });
    }

    /* ---------- Config ---------- */
    function clientId() {
        return (global.TV_KEYS && global.TV_KEYS.trakt) ||
            global.TV_TRAKT_CLIENT_ID ||
            (TV.load ? TV.load("traktClientId", "") : "") ||
            "";
    }

    function apiBase() {
        var base = ((TV.PREVIEW || TV.DEV) && TV.load ? TV.load("traktTest", "") : "") || "https://api.trakt.tv";
        return String(base).replace(/\/+$/, "");
    }

    function configured() {
        return !!(clientId() || ((TV.PREVIEW || TV.DEV) && TV.load && TV.load("traktTest", "")));
    }

    /* ---------- Direct Transport & Queue ---------- */
    function maxConc() { return TV.SMALL ? 1 : 2; }

    function parseRetryAfter(val) {
        var s = String(val || "").trim();
        if (!s) return 0;
        if (/^\d+$/.test(s)) return Math.max(0, parseInt(s, 10) * 1000);
        var ts = Date.parse(s);
        return isFinite(ts) ? Math.max(0, ts - Date.now()) : 0;
    }

    function makeError(msg, status) {
        var err = new Error(msg || ("Trakt HTTP " + status));
        err.status = status || 0;
        err.denied = status === 401 || status === 403 || status === 423;
        err.notFound = status === 404;
        return err;
    }

    function pumpQueue() {
        while (activeReqs < maxConc() && queue.length) {
            var job = queue.shift();
            activeReqs++;
            runJob(job);
        }
    }

    function runJob(job) {
        var attempt = job.attempt || 0;
        var reqOpts = {
            method: job.method,
            headers: job.headers,
            body: job.body,
            timeout: job.timeout,
            wantHeaders: true,
            noProxy: true,
            noShare: true
        };
        TV.http(job.url, reqOpts).then(function (r) {
            var status = r && typeof r.status === "number" ? r.status : 0;
            var hdrs = (r && r.headers) || {};
            if (status >= 200 && status < 300) {
                var parsed = null;
                if (r.text) {
                    try { parsed = JSON.parse(r.text); }
                    catch (e) { finishJob(job, null, makeError("Invalid Trakt JSON", status)); return; }
                }
                finishJob(job, {
                    data: parsed,
                    status: status,
                    headers: hdrs,
                    page: parseInt(hdrs.page, 10) || 0,
                    limit: parseInt(hdrs.limit, 10) || 0,
                    pageCount: parseInt(hdrs.pageCount, 10) || 0,
                    itemCount: parseInt(hdrs.itemCount, 10) || 0
                }, null);
                return;
            }
            if (status === 401 || status === 403 || status === 404 || status === 423) {
                finishJob(job, null, makeError("Trakt HTTP " + status, status));
                return;
            }
            if (status === 429 && attempt < 3) {
                var ra = parseRetryAfter(hdrs.retryAfter || (r && r.retryAfter));
                var delay = ra > 0 ? Math.min(ra, 15000) : (Math.min(8000, 350 * Math.pow(2, attempt)) + Math.floor(Math.random() * 150));
                job.attempt = attempt + 1;
                activeReqs--;
                pumpQueue();
                setTimeout(function () {
                    if (job.priority) queue.unshift(job);
                    else queue.push(job);
                    pumpQueue();
                }, delay);
                return;
            }
            finishJob(job, null, makeError("Trakt HTTP " + status, status));
        }, function (e) {
            finishJob(job, null, e || makeError("Trakt network error", 0));
        });
    }

    function finishJob(job, res, err) {
        activeReqs--;
        if (err) job.reject(err);
        else job.resolve(res);
        pumpQueue();
    }

    function request(path, opts) {
        opts = opts || {};
        var method = (opts.method || "GET").toUpperCase();
        var url = /^https?:\/\//i.test(path) ? path : (apiBase() + (path.charAt(0) === "/" ? path : "/" + path));
        var headers = {
            "Content-Type": "application/json",
            "trakt-api-version": "2",
            "trakt-api-key": clientId() || "aura-dev-fixture"
        };
        if (opts.token) headers["Authorization"] = "Bearer " + opts.token;
        if (opts.headers) {
            Object.keys(opts.headers).forEach(function (k) { headers[k] = opts.headers[k]; });
        }
        var body = opts.body !== undefined && opts.body !== null ? (typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body)) : null;
        var scope = opts.scope || "public";
        var coalKey = method === "GET" && !opts.noCoalesce ? (profileId() + "|" + scope + "|" + url + "|" + (opts.token ? "auth" : "anon")) : "";
        if (coalKey && inFlight[coalKey]) return inFlight[coalKey];

        var p = new Promise(function (resolve, reject) {
            var job = {
                url: url,
                method: method,
                headers: headers,
                body: body,
                timeout: opts.timeout || 15000,
                priority: !!opts.priority,
                attempt: 0,
                resolve: resolve,
                reject: reject
            };
            if (job.priority) queue.unshift(job);
            else queue.push(job);
            pumpQueue();
        });

        if (coalKey) {
            inFlight[coalKey] = p;
            var cleanup = function () { if (inFlight[coalKey] === p) delete inFlight[coalKey]; };
            p.then(cleanup, cleanup);
        }
        return p;
    }

    /* ---------- Normalizers ---------- */
    function normList(raw, extra) {
        if (!raw || typeof raw !== "object") return null;
        var l = raw.list || raw;
        var ids = l.ids || {};
        var id = ids.trakt !== undefined && ids.trakt !== null ? String(ids.trakt) : (ids.slug ? String(ids.slug) : "");
        if (!id) return null;
        var user = l.user || {};
        var creator = user.username || (user.ids && user.ids.slug) || "";
        return {
            id: id,
            slug: ids.slug ? String(ids.slug) : id,
            name: String(l.name || "Untitled List"),
            description: String(l.description || ""),
            privacy: String(l.privacy || "public"),
            itemCount: typeof l.item_count === "number" ? l.item_count : (parseInt(l.item_count, 10) || 0),
            likes: typeof raw.like_count === "number" ? raw.like_count : (typeof l.likes === "number" ? l.likes : 0),
            comments: typeof raw.comment_count === "number" ? raw.comment_count : (typeof l.comment_count === "number" ? l.comment_count : 0),
            updatedAt: String(l.updated_at || ""),
            creator: String(creator),
            creatorName: String(user.name || creator || ""),
            score: typeof raw.score === "number" ? raw.score : 0,
            scope: (extra && extra.scope) || "public"
        };
    }

    function normEntry(raw, fallbackRank) {
        if (!raw || typeof raw !== "object") return null;
        var t = raw.type;
        var kind = "";
        var obj = null;
        if (t === "movie" && raw.movie) { kind = "movie"; obj = raw.movie; }
        else if (t === "show" && raw.show) { kind = "series"; obj = raw.show; }
        else return null; // filter unsupported types (person, season, episode, etc.) cleanly
        var ids = obj.ids || {};
        var tmdb = ids.tmdb ? String(ids.tmdb) : "";
        var imdb = ids.imdb ? String(ids.imdb) : "";
        var trakt = ids.trakt ? String(ids.trakt) : "";
        var title = String(obj.title || "");
        if (!title && !tmdb && !imdb && !trakt) return null;
        return {
            rank: typeof raw.rank === "number" ? raw.rank : (fallbackRank || 0),
            listedAt: String(raw.listed_at || ""),
            kind: kind,
            title: title,
            year: obj.year ? parseInt(obj.year, 10) || 0 : 0,
            tmdb: tmdb,
            imdb: imdb,
            trakt: trakt,
            season: raw.season && typeof raw.season.number === "number" ? raw.season.number : null,
            episode: raw.episode && typeof raw.episode.number === "number" ? raw.episode.number : null
        };
    }

    function entryKey(e) {
        if (!e) return "";
        var k = e.kind === "series" ? "s" : "m";
        if (e.tmdb) return k + ":tmdb:" + e.tmdb;
        if (e.imdb) return k + ":imdb:" + e.imdb;
        if (e.trakt) return k + ":trakt:" + e.trakt;
        return k + ":t:" + String(e.title || "").toLowerCase() + ":" + (e.year || "");
    }

    function dedupeEntries(list, seenMap) {
        var out = [];
        var seen = seenMap || Object.create(null);
        for (var i = 0; i < list.length; i++) {
            var e = list[i];
            if (!e) continue;
            var k = entryKey(e);
            if (seen[k]) continue;
            seen[k] = 1;
            out.push(e);
        }
        return out;
    }

    /* ---------- Public Discovery & List Items ---------- */
    function popularLists(page, limit, opts) {
        page = page || 1; limit = limit || 20;
        return request("/lists/popular?page=" + page + "&limit=" + limit, opts || { priority: true }).then(function (r) {
            var arr = Array.isArray(r.data) ? r.data : [];
            var items = [];
            for (var i = 0; i < arr.length; i++) {
                var n = normList(arr[i]);
                if (n) items.push(n);
            }
            return { items: items, page: r.page || page, limit: r.limit || limit, pageCount: r.pageCount || 1, itemCount: r.itemCount || items.length };
        });
    }

    function trendingLists(page, limit, opts) {
        page = page || 1; limit = limit || 20;
        return request("/lists/trending?page=" + page + "&limit=" + limit, opts || { priority: true }).then(function (r) {
            var arr = Array.isArray(r.data) ? r.data : [];
            var items = [];
            for (var i = 0; i < arr.length; i++) {
                var n = normList(arr[i]);
                if (n) items.push(n);
            }
            return { items: items, page: r.page || page, limit: r.limit || limit, pageCount: r.pageCount || 1, itemCount: r.itemCount || items.length };
        });
    }

    function searchLists(query, page, limit, opts) {
        var q = String(query || "").trim();
        page = page || 1; limit = limit || 20;
        if (!q) return Promise.resolve({ items: [], page: 1, limit: limit, pageCount: 0, itemCount: 0 });
        return request("/search/list?query=" + encodeURIComponent(q) + "&page=" + page + "&limit=" + limit, opts || { priority: true }).then(function (r) {
            var arr = Array.isArray(r.data) ? r.data : [];
            var items = [];
            for (var i = 0; i < arr.length; i++) {
                var n = normList(arr[i]);
                if (n) items.push(n);
            }
            return { items: items, page: r.page || page, limit: r.limit || limit, pageCount: r.pageCount || 1, itemCount: r.itemCount || items.length };
        });
    }

    function listSummary(listId, opts) {
        return request("/lists/" + encodeURIComponent(String(listId)), opts || {}).then(function (r) {
            return normList(r.data);
        });
    }

    function mediaSegment(media) {
        if (media === "movies" || media === "movie") return "movie";
        if (media === "series" || media === "show" || media === "shows") return "show";
        return "movie,show";
    }

    function listItems(rowCfg, page, limit, opts) {
        var cfg = typeof rowCfg === "object" && rowCfg ? rowCfg : { listId: String(rowCfg || "") };
        page = page || 1; limit = limit || PAGE_LIMIT;
        var seg = mediaSegment(cfg.media);
        var path = (opts && opts.path) || ("/lists/" + encodeURIComponent(String(cfg.listId)) + "/items/" + seg + "?page=" + page + "&limit=" + limit);
        var reqOpts = opts ? Object.assign({}, opts) : {};
        reqOpts.scope = cfg.scope || "public";
        if (reqOpts.scope === "private" && !(opts && opts.path)) {
            path = (String(cfg.listId) === "watchlist" ? "/users/me/watchlist/" + seg : "/users/me/lists/" + encodeURIComponent(String(cfg.listId)) + "/items/" + seg) + "?page=" + page + "&limit=" + limit;
        }
        var doReq = reqOpts.scope === "private" ? personalRequest : request;
        return doReq(path, reqOpts).then(function (r) {
            var arr = Array.isArray(r.data) ? r.data : [];
            var rawNorm = [];
            var baseRank = (page - 1) * limit;
            for (var i = 0; i < arr.length; i++) {
                var e = normEntry(arr[i], baseRank + i + 1);
                if (e) rawNorm.push(e);
            }
            var items = dedupeEntries(rawNorm);
            return {
                items: items,
                page: r.page || page,
                limit: r.limit || limit,
                pageCount: r.pageCount || (items.length < limit ? page : page + 1),
                itemCount: r.itemCount || items.length
            };
        });
    }

    /* ---------- Personal endpoints (require linked account) ---------- */
    function personalAllowed() {
        return !isKids() && !!(TV.traktAccount && TV.traktAccount.isConnected && TV.traktAccount.isConnected());
    }
    function personalRequest(path, opts) {
        if (!personalAllowed()) return Promise.reject(makeError("Trakt account not connected", 401));
        return TV.traktAccount.authedRequest(path, opts || {});
    }

    function personalLists(path, scope, page, limit, filterFn) {
        page = page || 1; limit = limit || 20;
        return personalRequest(path + (path.indexOf("?") < 0 ? "?" : "&") + "page=" + page + "&limit=" + limit, { priority: true }).then(function (r) {
            var arr = Array.isArray(r.data) ? r.data : [];
            var items = [];
            for (var i = 0; i < arr.length; i++) {
                if (filterFn && !filterFn(arr[i])) continue;
                var n = normList(arr[i], { scope: scope });
                if (n) items.push(n);
            }
            return { items: items, page: r.page || page, limit: r.limit || limit, pageCount: r.pageCount || (arr.length < limit ? page : page + 1), itemCount: r.itemCount || items.length };
        });
    }

    function myLists(page, limit) {
        return personalLists("/users/me/lists", "private", page, limit, null);
    }

    function likedLists(page, limit) {
        return personalLists("/users/me/likes/lists", "public", page, limit, function (x) { return x && (x.type === "list" || x.list); });
    }

    function watchlist(page, limit) {
        page = page || 1; limit = limit || 20;
        return listItems({ listId: "watchlist", scope: "private", media: "both" }, page, limit, { priority: true });
    }

    function watchlistAsList() {
        return personalRequest("/users/me/watchlist/movies,shows?page=1&limit=1", { priority: true }).then(function (r) {
            return { id: "watchlist", slug: "watchlist", name: "Trakt Watchlist", description: "Your Trakt Watchlist", privacy: "private",
                itemCount: r.itemCount || 0, likes: 0, comments: 0, updatedAt: "", creator: "", creatorName: "", score: 0, scope: "private" };
        });
    }

    function recommendations(kind, limit) {
        var seg = (kind === "series" || kind === "show" || kind === "shows") ? "shows" : "movies";
        limit = limit || 20;
        return personalRequest("/recommendations/" + seg + "?limit=" + limit + "&ignore_collected=true", { priority: true }).then(function (r) {
            var arr = Array.isArray(r.data) ? r.data : [];
            var type = seg === "shows" ? "show" : "movie";
            var out = [];
            for (var i = 0; i < arr.length; i++) {
                var raw = {};
                raw.type = type; raw[type] = arr[i];
                var e = normEntry(raw, i + 1);
                if (e) out.push(e);
            }
            return { items: dedupeEntries(out) };
        });
    }

    function trendingFeed(kind, page, limit) {
        var seg = (kind === "series" || kind === "show" || kind === "shows") ? "shows" : "movies";
        page = page || 1; limit = limit || 20;
        return request("/" + seg + "/trending?page=" + page + "&limit=" + limit, { priority: true }).then(function (r) {
            var arr = Array.isArray(r.data) ? r.data : [];
            var type = seg === "shows" ? "show" : "movie";
            var out = [];
            for (var i = 0; i < arr.length; i++) {
                var raw = {};
                raw.type = type; raw[type] = arr[i][type];
                var e = normEntry(raw, (page - 1) * limit + i + 1);
                if (e) out.push(e);
            }
            return { items: dedupeEntries(out), page: r.page || page, pageCount: r.pageCount || 1 };
        });
    }

    /* ---------- Aura My List <-> Trakt Watchlist link (explicit confirmation only) ---------- */
    function myListIds() {
        try { return (TV.data && TV.data.myList && TV.data.myList()) || []; } catch (e) { return []; }
    }
    function allWatchlistEntries() {
        var all = [];
        function go(page) {
            return watchlist(page, 100).then(function (r) {
                all = all.concat(r.items || []);
                if ((r.items || []).length >= 100 && page < 20) return go(page + 1);
                return all;
            });
        }
        return go(1);
    }
    // Read-only preview: nothing is changed.
    function previewWatchlistLink() {
        if (!personalAllowed()) return Promise.reject(makeError("Trakt account not connected", 401));
        return allWatchlistEntries().then(function (entries) {
            var have = {}, ids = myListIds(), toImport = [], i;
            for (i = 0; i < ids.length; i++) have[ids[i]] = true;
            for (i = 0; i < entries.length; i++) {
                var it = matchEntry(entries[i]);
                if (it && !it._unmatched && !have[it.id]) toImport.push(it);
            }
            return { importCount: toImport.length, exportCount: 0, watchlistCount: entries.length, myListCount: ids.length, importable: toImport.length, unmatched: entries.length - toImport.length, toImport: toImport };
        });
    }
    // mode: "import" (Trakt -> Aura) or "both" (also push Aura -> Trakt). opts.confirmed must be true.
    function applyWatchlistLink(mode, opts) {
        opts = opts || {};
        if (opts.confirmed !== true) return Promise.reject(makeError("Confirmation required", 0));
        if (mode !== "import" && mode !== "both") return Promise.reject(makeError("Invalid mode", 0));
        if (!personalAllowed()) return Promise.reject(makeError("Trakt account not connected", 401));
        return previewWatchlistLink().then(function (pv) {
            var imported = 0, i;
            if (TV.data && TV.data.toggleMyList) {
                for (i = 0; i < pv.toImport.length; i++) {
                    if (myListIds().indexOf(pv.toImport[i].id) === -1) { TV.data.toggleMyList(pv.toImport[i].id); imported++; }
                }
            }
            var pushed = 0;
            var done = Promise.resolve();
            if (mode === "both") {
                var movies = [], shows = [], ids = myListIds();
                for (i = 0; i < ids.length; i++) {
                    var it = TV.data && TV.data.byId ? TV.data.byId(ids[i]) : null;
                    if (!it || (!it.tmdb && !it.imdb)) continue;
                    var o = { ids: {} };
                    if (it.tmdb) o.ids.tmdb = parseInt(it.tmdb, 10);
                    if (it.imdb) o.ids.imdb = String(it.imdb);
                    (it.kind === "series" ? shows : movies).push(o);
                }
                if (movies.length || shows.length) {
                    done = personalRequest("/sync/watchlist", { method: "POST", body: { movies: movies, shows: shows }, noCoalesce: true }).then(function () { pushed = movies.length + shows.length; });
                }
            }
            return done.then(function () {
                if (TV.traktAccount.setOpt) TV.traktAccount.setOpt("watchlistLink", true);
                return { imported: imported, pushed: pushed, mode: mode };
            });
        });
    }

    /* ---------- Bounded TV.idb LRU Page Cache ---------- */
    function cacheKey(rowCfg, page) {
        var scope = (rowCfg && rowCfg.scope) || "public";
        var listId = (rowCfg && rowCfg.listId) || "";
        var media = (rowCfg && rowCfg.media) || "both";
        var sort = (rowCfg && rowCfg.sort) || "original";
        return "trakt:v1:" + profileId() + ":" + scope + ":" + listId + ":" + media + ":" + sort + ":p" + (page || 1);
    }

    function loadLru() {
        if (lruCache !== null) return Promise.resolve(lruCache);
        if (!TV.idb || !TV.idb.get) { lruCache = []; return Promise.resolve(lruCache); }
        return TV.idb.get(LRU_KEY).then(function (v) {
            lruCache = Array.isArray(v) ? v.slice() : [];
            return lruCache;
        }, function () { lruCache = []; return lruCache; });
    }

    function touchLru(key) {
        return loadLru().then(function (arr) {
            var idx = arr.indexOf(key);
            if (idx >= 0) arr.splice(idx, 1);
            arr.push(key);
            var evicted = [];
            while (arr.length > LRU_MAX) evicted.push(arr.shift());
            if (TV.idb && TV.idb.set) TV.idb.set(LRU_KEY, arr);
            if (TV.idb && TV.idb.del) {
                for (var i = 0; i < evicted.length; i++) TV.idb.del(evicted[i]);
            }
        });
    }

    function idbGetPage(key) {
        if (!TV.idb || !TV.idb.get) return Promise.resolve(null);
        return TV.idb.get(key).then(function (val) {
            if (val) touchLru(key);
            return val || null;
        }, function () { return null; });
    }

    function idbSetPage(key, val) {
        if (!TV.idb || !TV.idb.set) return Promise.resolve();
        return TV.idb.set(key, val).then(function () { return touchLru(key); }, function () {});
    }

    /* ---------- Conservative Media Matching ---------- */
    function buildCatalogIndex() {
        var cat = TV.data && TV.data.catalog ? TV.data.catalog() : null;
        if (cat === catalogRef && catalogIndex) return catalogIndex;
        catalogRef = cat;
        var idx = {
            mTmdb: Object.create(null),
            mImdb: Object.create(null),
            sTmdb: Object.create(null),
            sImdb: Object.create(null)
        };
        function addItems(list, tmdbMap, imdbMap) {
            if (!Array.isArray(list)) return;
            for (var i = 0; i < list.length; i++) {
                var it = list[i];
                if (!it) continue;
                var t = it.tmdb || (it._ref && it._ref.id);
                if (t) {
                    var tk = String(t);
                    if (!tmdbMap[tk]) tmdbMap[tk] = it;
                }
                var im = it.imdb || it.imdbId || (it.seriesId && /^tt\d+$/i.test(it.seriesId) ? it.seriesId : "");
                if (im) {
                    var ik = String(im).toLowerCase();
                    if (!imdbMap[ik]) imdbMap[ik] = it;
                }
            }
        }
        if (cat) {
            if (cat.movies && cat.movies.items) addItems(cat.movies.items, idx.mTmdb, idx.mImdb);
            if (cat.series && cat.series.items) addItems(cat.series.items, idx.sTmdb, idx.sImdb);
        }
        catalogIndex = idx;
        return idx;
    }

    function stremioMatch(entry) {
        if (!TV.stremio) return null;
        var kind = entry.kind === "series" ? "series" : "movie";
        if (typeof TV.stremio.hasCached === "function") {
            if (entry.imdb && TV.stremio.hasCached(kind, entry.imdb)) {
                return {
                    id: "stremio:" + (kind === "series" ? "s" : "m") + ":" + entry.imdb,
                    kind: kind,
                    title: entry.title,
                    name: entry.title,
                    year: entry.year || "",
                    tmdb: entry.tmdb || "",
                    imdb: entry.imdb,
                    src: "stremio",
                    stremio: true
                };
            }
            if (entry.tmdb && TV.stremio.hasCached(kind, "tmdb:" + entry.tmdb)) {
                return {
                    id: "stremio:" + (kind === "series" ? "s" : "m") + ":tmdb:" + entry.tmdb,
                    kind: kind,
                    title: entry.title,
                    name: entry.title,
                    year: entry.year || "",
                    tmdb: entry.tmdb,
                    imdb: entry.imdb || "",
                    src: "stremio",
                    stremio: true
                };
            }
        }
        return null;
    }

    function cloneItem(it, entry, unmatched) {
        var out = {};
        for (var k in it) {
            if (Object.prototype.hasOwnProperty.call(it, k)) out[k] = it[k];
        }
        out._trakt = entry;
        if (unmatched) out._unmatched = true;
        else delete out._unmatched;
        if (entry.imdb && !out.imdb) out.imdb = entry.imdb;
        if (entry.tmdb && !out.tmdb) out.tmdb = entry.tmdb;
        return out;
    }

    function matchEntry(entry) {
        if (!entry) return null;
        var idx = buildCatalogIndex();
        var isSeries = entry.kind === "series";
        var tmdbMap = isSeries ? idx.sTmdb : idx.mTmdb;
        var imdbMap = isSeries ? idx.sImdb : idx.mImdb;
        var found = null;
        if (entry.tmdb && tmdbMap[String(entry.tmdb)]) found = tmdbMap[String(entry.tmdb)];
        else if (entry.imdb && imdbMap[String(entry.imdb).toLowerCase()]) found = imdbMap[String(entry.imdb).toLowerCase()];
        if (!found) found = stremioMatch(entry);

        var item;
        if (found) {
            item = cloneItem(found, entry, false);
        } else {
            item = {
                id: "trakt:" + (isSeries ? "s" : "m") + ":" + (entry.tmdb || entry.imdb || entry.trakt || entry.rank),
                kind: isSeries ? "series" : "movie",
                title: entry.title,
                name: entry.title,
                year: entry.year || "",
                tmdb: entry.tmdb || "",
                imdb: entry.imdb || "",
                poster: "",
                _trakt: entry,
                _unmatched: true
            };
        }
        if (TV.data && TV.data.isHidden && TV.data.isHidden(item)) return null;
        if (isKids()) {
            var ok = !!(TV.profiles && TV.profiles.kidsSafe && TV.profiles.kidsSafe(item));
            if (!ok) return null;
        }
        return item;
    }

    function isWatchedItem(it) {
        if (!it) return false;
        if (TV.data && typeof TV.data.isWatched === "function") return !!TV.data.isWatched(it);
        var res = TV.load ? TV.load("resume", {}) : null;
        if (res && it.id && res[it.id] && res[it.id].done) return true;
        return false;
    }

    /* ---------- Sorting ---------- */
    function stableId(it) {
        if (!it) return "";
        return String(it.id || (it._trakt && (it._trakt.tmdb || it._trakt.imdb || it._trakt.trakt)) || it.title || "");
    }

    function itemRank(it) {
        if (it && it._trakt && typeof it._trakt.rank === "number") return it._trakt.rank;
        return 9999999;
    }

    function tieBreak(a, b) {
        var ra = itemRank(a), rb = itemRank(b);
        if (ra !== rb) return ra - rb;
        var ia = stableId(a), ib = stableId(b);
        return ia < ib ? -1 : (ia > ib ? 1 : 0);
    }

    function numVal(v) {
        var n = typeof v === "number" ? v : parseFloat(v);
        return isFinite(n) && n > 0 ? n : 0;
    }

    function releaseKey(it) {
        var r = (it && (it.released || it.releaseDate || (it._ref && it._ref.d))) || "";
        if (r) return String(r);
        var y = (it && (it.year || (it._trakt && it._trakt.year))) || 0;
        return y ? String(y) + "-00-00" : "";
    }

    function sortItems(items, sort) {
        var arr = (items || []).slice();
        sort = sort || "original";
        if (sort === "original") {
            arr.sort(tieBreak);
            return arr;
        }
        if (sort === "popularity") {
            arr.sort(function (a, b) {
                var pa = numVal(a && (a.popularity || (a._ref && a._ref.p)));
                var pb = numVal(b && (b.popularity || (b._ref && b._ref.p)));
                if (pb !== pa) return pb - pa;
                return tieBreak(a, b);
            });
            return arr;
        }
        if (sort === "released") {
            arr.sort(function (a, b) {
                var da = releaseKey(a), db = releaseKey(b);
                if (da && !db) return -1;
                if (!da && db) return 1;
                if (db !== da) return db > da ? 1 : -1;
                return tieBreak(a, b);
            });
            return arr;
        }
        if (sort === "imdb") {
            arr.sort(function (a, b) {
                var ra = numVal(a && (a.imdbRating || a.rating));
                var rb = numVal(b && (b.imdbRating || b.rating));
                if (ra > 0 && rb <= 0) return -1;
                if (ra <= 0 && rb > 0) return 1;
                if (rb !== ra) return rb - ra;
                return tieBreak(a, b);
            });
            return arr;
        }
        if (sort === "added") {
            arr.sort(function (a, b) {
                var ta = (a && a._trakt && a._trakt.listedAt) || "";
                var tb = (b && b._trakt && b._trakt.listedAt) || "";
                if (ta && !tb) return -1;
                if (!ta && tb) return 1;
                if (tb !== ta) return tb > ta ? 1 : -1;
                return tieBreak(a, b);
            });
            return arr;
        }
        arr.sort(tieBreak);
        return arr;
    }

    /* ---------- Row Data Lifecycle ---------- */
    function rowIdOf(rowCfg) {
        return String((rowCfg && (rowCfg.rowId || rowCfg.listId)) || "");
    }

    function applyRowFilters(entries, rowCfg) {
        var availOnly = !rowCfg || rowCfg.availableOnly !== false;
        var hideWatched = !!(rowCfg && rowCfg.hideWatched);
        var media = (rowCfg && rowCfg.media) || "both";
        var matched = [];
        for (var i = 0; i < entries.length; i++) {
            var e = entries[i];
            if (!e) continue;
            if (media === "movies" && e.kind !== "movie") continue;
            if (media === "series" && e.kind !== "series") continue;
            var it = matchEntry(e);
            if (!it) continue;
            if (availOnly && it._unmatched) continue;
            if (hideWatched && isWatchedItem(it)) continue;
            matched.push(it);
        }
        return sortItems(matched, (rowCfg && rowCfg.sort) || "original");
    }

    function ensureState(rowCfg) {
        var id = rowIdOf(rowCfg);
        if (!rowState[id]) {
            rowState[id] = {
                entries: [],
                seen: Object.create(null),
                page: 0,
                pageCount: 1,
                itemCount: 0,
                lastUpdated: 0,
                updatedAt: "",
                offline: false,
                error: null
            };
        }
        return rowState[id];
    }

    function loadPage(rowCfg, page, opts) {
        opts = opts || {};
        var myGen = gen;
        var key = cacheKey(rowCfg, page);
        var st = ensureState(rowCfg);
        return idbGetPage(key).then(function (cached) {
            if (myGen !== gen) return { items: [], stale: true };
            var wantNet = !opts.readOnly && (opts.force || !cached || (opts.updatedAt && cached.updatedAt && cached.updatedAt !== opts.updatedAt));
            if (!wantNet && cached) {
                return {
                    entries: cached.entries || [],
                    page: cached.page || page,
                    pageCount: cached.pageCount || 1,
                    itemCount: cached.itemCount || (cached.entries ? cached.entries.length : 0),
                    lastUpdated: cached.savedAt || Date.now(),
                    offline: false
                };
            }
            if (opts.readOnly) {
                return { entries: [], page: page, pageCount: 0, itemCount: 0, lastUpdated: 0, offline: false };
            }
            return listItems(rowCfg, page, PAGE_LIMIT, { priority: !!opts.priority }).then(function (res) {
                if (myGen !== gen) return { entries: [], stale: true };
                var payload = {
                    entries: res.items,
                    page: res.page,
                    pageCount: res.pageCount,
                    itemCount: res.itemCount,
                    updatedAt: opts.updatedAt || st.updatedAt || "",
                    savedAt: Date.now()
                };
                idbSetPage(key, payload);
                return {
                    entries: res.items,
                    page: res.page,
                    pageCount: res.pageCount,
                    itemCount: res.itemCount,
                    lastUpdated: payload.savedAt,
                    offline: false
                };
            }, function (err) {
                if (myGen !== gen) return { entries: [], stale: true };
                if (cached && cached.entries) {
                    return {
                        entries: cached.entries,
                        page: cached.page || page,
                        pageCount: cached.pageCount || 1,
                        itemCount: cached.itemCount || cached.entries.length,
                        lastUpdated: cached.savedAt || 0,
                        offline: true,
                        error: err
                    };
                }
                throw err;
            });
        });
    }

    function rowData(rowCfg, readOnly) {
        var myGen = gen;
        var st = ensureState(rowCfg);
        return loadPage(rowCfg, 1, { readOnly: !!readOnly }).then(function (res) {
            if (myGen !== gen || res.stale) return { items: [], hasMore: false, total: 0, lastUpdated: 0 };
            st.seen = Object.create(null);
            st.entries = dedupeEntries(res.entries || [], st.seen);
            st.page = res.page || 1;
            st.pageCount = res.pageCount || 1;
            st.itemCount = res.itemCount || st.entries.length;
            st.lastUpdated = res.lastUpdated || st.lastUpdated;
            st.offline = !!res.offline;
            st.error = res.error || null;
            var items = applyRowFilters(st.entries, rowCfg);
            return {
                items: items,
                hasMore: st.page < st.pageCount,
                total: st.itemCount,
                lastUpdated: st.lastUpdated,
                offline: st.offline,
                error: st.error
            };
        });
    }

    function moreRow(rowCfg) {
        var myGen = gen;
        var st = ensureState(rowCfg);
        var nextPage = (st.page || 1) + 1;
        if (st.pageCount && nextPage > st.pageCount) {
            return Promise.resolve({ items: applyRowFilters(st.entries, rowCfg), hasMore: false, total: st.itemCount, lastUpdated: st.lastUpdated });
        }
        return loadPage(rowCfg, nextPage, { priority: true }).then(function (res) {
            if (myGen !== gen || res.stale) return { items: [], hasMore: false, total: 0, lastUpdated: 0 };
            var added = dedupeEntries(res.entries || [], st.seen);
            for (var i = 0; i < added.length; i++) st.entries.push(added[i]);
            st.page = res.page || nextPage;
            st.pageCount = res.pageCount || st.page;
            st.itemCount = res.itemCount || st.entries.length;
            st.lastUpdated = res.lastUpdated || st.lastUpdated;
            return {
                items: applyRowFilters(st.entries, rowCfg),
                hasMore: st.page < st.pageCount,
                total: st.itemCount,
                lastUpdated: st.lastUpdated,
                offline: !!res.offline
            };
        });
    }

    function allRowItems(rowCfg) {
        var st = ensureState(rowCfg);
        return applyRowFilters(st.entries || [], rowCfg);
    }

    function refreshRow(rowCfg, force) {
        var myGen = gen;
        var st = ensureState(rowCfg);
        var now = Date.now();
        if (!force && st.lastUpdated && (now - st.lastUpdated) < REFRESH_COOLDOWN_MS) {
            return Promise.resolve({
                items: applyRowFilters(st.entries, rowCfg),
                hasMore: st.page < st.pageCount,
                total: st.itemCount,
                lastUpdated: st.lastUpdated,
                cooledDown: true
            });
        }
        return loadPage(rowCfg, 1, { force: true, priority: true }).then(function (res) {
            if (myGen !== gen || res.stale) return { items: [], hasMore: false, total: 0, lastUpdated: 0 };
            st.seen = Object.create(null);
            st.entries = dedupeEntries(res.entries || [], st.seen);
            st.page = res.page || 1;
            st.pageCount = res.pageCount || 1;
            st.itemCount = res.itemCount || st.entries.length;
            st.lastUpdated = Date.now();
            st.offline = !!res.offline;
            return {
                items: applyRowFilters(st.entries, rowCfg),
                hasMore: st.page < st.pageCount,
                total: st.itemCount,
                lastUpdated: st.lastUpdated,
                offline: st.offline
            };
        });
    }

    /* ---------- Full-Screen Remote & Touch Picker ---------- */
    var TABS = [
        { id: "popular", label: "Popular" },
        { id: "trending", label: "Trending" },
        { id: "search", label: "Search" },
        { id: "my", label: "My Lists", personal: true },
        { id: "liked", label: "Liked Lists", personal: true },
        { id: "watchlist", label: "Watchlist", personal: true }
    ];
    var SORTS = [
        { id: "popular", label: "Most Popular" },
        { id: "trending", label: "Trending" },
        { id: "likes", label: "Most Liked", client: true },
        { id: "updated", label: "Recently Updated", client: true },
        { id: "az", label: "A-Z", client: true }
    ];

    function isListAdded(scope, listId) {
        try {
            if (TV.homeConfig && TV.homeConfig.get) {
                var cfg = TV.homeConfig.get();
                var cats = (cfg && cfg.categories) || [];
                for (var i = 0; i < cats.length; i++) {
                    var c = cats[i];
                    if (c && c.kind === "trakt" && String(c.listId) === String(listId) && String(c.scope || "public") === String(scope || "public")) {
                        return true;
                    }
                }
            }
        } catch (e) {}
        return false;
    }

    function openPicker(onChanged) {
        if (!global.document || !document.body) return;
        var esc = TV.esc || function (s) { return String(s || ""); };
        var el = TV.el || function (t, c, h) { var d = document.createElement(t); if (c) d.className = c; if (h) d.innerHTML = h; return d; };

        var state = {
            tab: "popular",
            sort: "popular",
            query: "",
            lists: [],
            loading: false,
            error: "",
            zone: "list", // "tabs" | "sort" | "list" | "preview"
            tabIdx: 0,
            sortIdx: 0,
            listIdx: 0,
            scrollTop: 0,
            previewList: null,
            previewSamples: [],
            previewLoading: false,
            previewBtnIdx: 0,
            addedNow: false
        };

        var root = el("div", "tpick is-open");
        document.body.appendChild(root);

        function sortLoadedLists(arr) {
            var out = arr.slice();
            if (state.tab === "search" && state.sort === "relevance") return out;
            if (state.sort === "likes") {
                out.sort(function (a, b) { return (b.likes || 0) - (a.likes || 0); });
            } else if (state.sort === "updated") {
                out.sort(function (a, b) { return String(b.updatedAt || "") > String(a.updatedAt || "") ? 1 : -1; });
            } else if (state.sort === "az") {
                out.sort(function (a, b) { return String(a.name || "").localeCompare(String(b.name || "")); });
            }
            return out;
        }

        function fetchTab() {
            var tab = TABS[state.tabIdx];
            state.tab = tab.id;
            state.error = "";
            state.lists = [];
            state.listIdx = 0;
            if (tab.personal) {
                var connected = !!(TV.traktAccount && TV.traktAccount.isConnected && TV.traktAccount.isConnected());
                if (!connected) {
                    state.loading = false;
                    render();
                    return;
                }
                state.loading = true;
                render();
                var pfn = tab.id === "my" ? myLists(1, 24) : tab.id === "liked" ? likedLists(1, 24) : watchlistAsList().then(function (l) { return { items: [l] }; });
                pfn.then(function (r) {
                    if (state.tab !== tab.id) return;
                    state.loading = false;
                    state.lists = r.items || [];
                    render();
                }, function (e) {
                    if (state.tab !== tab.id) return;
                    state.loading = false;
                    state.error = (e && e.status === 401) ? "Trakt session expired. Reconnect in Settings." : ((e && e.message) || "Failed to load your Trakt lists.");
                    render();
                });
                return;
            }
            if (tab.id === "search") {
                if (!state.query) {
                    state.loading = false;
                    render();
                    return;
                }
                state.loading = true;
                render();
                searchLists(state.query, 1, 24).then(function (r) {
                    if (state.tab !== "search") return;
                    state.loading = false;
                    state.lists = r.items || [];
                    render();
                }, function (e) {
                    if (state.tab !== "search") return;
                    state.loading = false;
                    state.error = (e && e.message) || "Failed to search Trakt lists.";
                    render();
                });
                return;
            }
            state.loading = true;
            render();
            var fn = tab.id === "trending" ? trendingLists : popularLists;
            fn(1, 24).then(function (r) {
                if (state.tab !== tab.id) return;
                state.loading = false;
                state.lists = r.items || [];
                render();
            }, function (e) {
                if (state.tab !== tab.id) return;
                state.loading = false;
                state.error = (e && e.message) || "Failed to load Trakt lists.";
                render();
            });
        }

        function openPreview(item) {
            state.previewList = item;
            state.previewSamples = [];
            state.previewLoading = true;
            state.previewBtnIdx = 0;
            state.addedNow = false;
            state.zone = "preview";
            render();
            listItems({ listId: item.id, scope: item.scope || "public", media: "both" }, 1, 6, { priority: true }).then(function (r) {
                if (!state.previewList || state.previewList.id !== item.id) return;
                state.previewLoading = false;
                state.previewSamples = r.items || [];
                render();
            }, function () {
                if (!state.previewList || state.previewList.id !== item.id) return;
                state.previewLoading = false;
                render();
            });
        }

        function addCurrentPreview() {
            var item = state.previewList;
            if (!item) return;
            var scope = item.scope || "public";
            if (isListAdded(scope, item.id)) {
                if (TV.toast) TV.toast("Already on Home");
                return;
            }
            if (TV.homeConfig && TV.homeConfig.addTraktRow) {
                TV.homeConfig.addTraktRow({
                    listId: item.id,
                    scope: scope,
                    listName: item.name,
                    creator: item.creator || ""
                });
            }
            state.addedNow = true;
            state.previewBtnIdx = 0;
            if (onChanged) try { onChanged(); } catch (e) {}
            render();
        }

        function closePicker(goHome) {
            if (TV.popNav) TV.popNav(nav);
            if (root.parentNode) root.parentNode.removeChild(root);
            if (goHome && TV.shell && TV.shell.go) {
                try { TV.shell.go("home"); } catch (e) {}
            }
        }

        function promptSearch() {
            if (TV.prompt) {
                TV.prompt({
                    title: "Search Trakt Lists",
                    value: state.query,
                    placeholder: "e.g. Oscar Winners, Sci-Fi",
                    onDone: function (v) {
                        state.query = String(v || "").trim();
                        state.sort = "relevance";
                        fetchTab();
                    }
                });
            }
        }

        function render() {
            var displayed = sortLoadedLists(state.lists);
            var tab = TABS[state.tabIdx];
            var html = '<div class="tpick__head">' +
                '<div class="tpick__title">Trakt Lists</div>' +
                '<div class="tpick__tabs">';
            for (var i = 0; i < TABS.length; i++) {
                var tCls = "tpick__tab" + (i === state.tabIdx ? " is-active" : "") + (state.zone === "tabs" && i === state.tabIdx ? " is-focused" : "");
                html += '<button class="' + tCls + '" data-tab="' + i + '">' + esc(TABS[i].label) + '</button>';
            }
            html += '</div></div>';

            // Sort bar
            var curSortObj = SORTS[state.sortIdx] || SORTS[0];
            var sortLabel = state.tab === "search" && state.sort === "relevance"
                ? "Sort: Relevance"
                : (curSortObj.client ? "Sort loaded lists (" + displayed.length + " loaded): " + curSortObj.label : "Sort: " + curSortObj.label);
            html += '<div class="tpick__bar">';
            if (state.tab === "search") {
                html += '<button class="tpick__searchbtn' + (state.zone === "sort" ? " is-focused" : "") + '" data-action="search">' +
                    esc(state.query ? "Search: " + state.query : "Search lists...") + '</button>';
            }
            html += '<button class="tpick__sortbtn' + (state.zone === "sort" && state.tab !== "search" ? " is-focused" : "") + '" data-action="sort">' + esc(sortLabel) + '</button>';
            html += '</div>';

            // Body
            html += '<div class="tpick__body">';
            if (tab.personal && !(TV.traktAccount && TV.traktAccount.isConnected && TV.traktAccount.isConnected())) {
                html += '<div class="tpick__empty">Connect your Trakt account in Settings to view ' + esc(tab.label) + '.</div>';
            } else if (state.loading) {
                html += '<div class="tpick__empty">Loading Trakt lists...</div>';
            } else if (state.error) {
                html += '<div class="tpick__empty">' + esc(state.error) + '</div>';
            } else if (!displayed.length) {
                html += '<div class="tpick__empty">' + (state.tab === "search" ? "Enter a search term to find public Trakt lists." : "No lists found.") + '</div>';
            } else {
                html += '<div class="tpick__grid">';
                for (var j = 0; j < displayed.length; j++) {
                    var item = displayed[j];
                    var added = isListAdded(item.scope || "public", item.id);
                    var cCls = "tpick__card" + (state.zone === "list" && j === state.listIdx ? " is-focused" : "");
                    html += '<div class="' + cCls + '" data-idx="' + j + '">' +
                        '<div class="tpick__cname">' + esc(item.name) + (added ? ' <span class="tpick__badge">Added</span>' : '') + '</div>' +
                        '<div class="tpick__cmeta">' +
                        (item.creator ? 'by ' + esc(item.creator) + ' · ' : '') +
                        esc(item.itemCount) + ' titles' +
                        (item.likes ? ' · ' + esc(item.likes) + ' likes' : '') +
                        '</div>' +
                        (item.description ? '<div class="tpick__cdesc">' + esc(item.description.slice(0, 140)) + '</div>' : '') +
                        '</div>';
                }
                html += '</div>';
            }
            html += '</div>';

            // Preview sheet
            if (state.zone === "preview" && state.previewList) {
                var p = state.previewList;
                var pAdded = isListAdded(p.scope || "public", p.id);
                html += '<div class="tpick__preview"><div class="tpick__sheet">' +
                    '<div class="tpick__ptitle">' + esc(p.name) + '</div>' +
                    '<div class="tpick__pmeta">' +
                    (p.creator ? 'by ' + esc(p.creator) + ' · ' : '') +
                    esc(p.itemCount) + ' titles' +
                    (p.likes ? ' · ' + esc(p.likes) + ' likes' : '') +
                    '</div>' +
                    (p.description ? '<div class="tpick__pdesc">' + esc(p.description) + '</div>' : '') +
                    '<div class="tpick__psamples">';
                if (state.previewLoading) {
                    html += '<span class="tpick__psample">Loading sample titles...</span>';
                } else if (state.previewSamples.length) {
                    for (var s = 0; s < state.previewSamples.length; s++) {
                        html += '<span class="tpick__psample">' + esc(state.previewSamples[s].title) + (state.previewSamples[s].year ? ' (' + esc(state.previewSamples[s].year) + ')' : '') + '</span>';
                    }
                } else {
                    html += '<span class="tpick__psample">No sample titles available.</span>';
                }
                html += '</div><div class="tpick__pactions">';
                if (state.addedNow) {
                    html += '<button class="tpick__btn' + (state.previewBtnIdx === 0 ? ' is-focused' : '') + '" data-pact="home">View on Home</button>' +
                        '<button class="tpick__btn' + (state.previewBtnIdx === 1 ? ' is-focused' : '') + '" data-pact="another">Add another</button>';
                } else {
                    html += '<button class="tpick__btn' + (state.previewBtnIdx === 0 ? ' is-focused' : '') + '" data-pact="add">' + (pAdded ? 'Added to Home' : 'Add to Home') + '</button>' +
                        '<button class="tpick__btn' + (state.previewBtnIdx === 1 ? ' is-focused' : '') + '" data-pact="back">Back</button>';
                }
                html += '</div></div></div>';
            }

            var prevBody = root.querySelector(".tpick__body");
            var prevScroll = prevBody ? prevBody.scrollTop : 0;
            root.innerHTML = html;
            var body = root.querySelector(".tpick__body");
            if (body) {
                body.scrollTop = prevScroll;
                if (state.zone === "list") {
                    var focused = body.querySelector(".tpick__card.is-focused");
                    if (focused) {
                        var pad = 24;
                        var br = body.getBoundingClientRect();
                        var fr = focused.getBoundingClientRect();
                        if (fr.top - pad < br.top) {
                            body.scrollTop = Math.max(0, body.scrollTop + (fr.top - pad - br.top));
                        } else if (fr.bottom + pad > br.bottom) {
                            body.scrollTop = Math.max(0, body.scrollTop + (fr.bottom + pad - br.bottom));
                        }
                    }
                }
            }
        }

        function gridCols() {
            var cards = root.querySelectorAll(".tpick__card");
            if (!cards || cards.length < 2) return 1;
            var y0 = cards[0].offsetTop;
            var cols = 1;
            for (var c = 1; c < cards.length; c++) {
                if (Math.abs(cards[c].offsetTop - y0) <= 4) cols++;
                else break;
            }
            return cols || 1;
        }

        root.addEventListener("click", function (e) {
            var t = e.target;
            while (t && t !== root) {
                if (t.getAttribute("data-tab") !== null) {
                    state.tabIdx = parseInt(t.getAttribute("data-tab"), 10) || 0;
                    state.zone = "tabs";
                    if (TABS[state.tabIdx].id === "search" && !state.query) promptSearch();
                    else fetchTab();
                    return;
                }
                if (t.getAttribute("data-action") === "search") { promptSearch(); return; }
                if (t.getAttribute("data-action") === "sort") {
                    state.sortIdx = (state.sortIdx + 1) % SORTS.length;
                    state.sort = SORTS[state.sortIdx].id;
                    render();
                    return;
                }
                if (t.getAttribute("data-idx") !== null) {
                    var idx = parseInt(t.getAttribute("data-idx"), 10) || 0;
                    var displayed = sortLoadedLists(state.lists);
                    state.listIdx = idx;
                    if (displayed[idx]) openPreview(displayed[idx]);
                    return;
                }
                if (t.getAttribute("data-pact")) {
                    var act = t.getAttribute("data-pact");
                    if (act === "add") addCurrentPreview();
                    else if (act === "home") closePicker(true);
                    else if (act === "another" || act === "back") { state.zone = "list"; state.previewList = null; render(); }
                    return;
                }
                t = t.parentNode;
            }
        });

        var K = TV.KEY || { LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, OK: 13 };
        var nav = {
            key: function (code) {
                if (TV.isBack && TV.isBack(code)) {
                    if (state.zone === "preview") {
                        state.zone = "list";
                        state.previewList = null;
                        render();
                        return true;
                    }
                    closePicker(false);
                    return true;
                }
                var displayed = sortLoadedLists(state.lists);
                if (state.zone === "preview") {
                    if (code === K.LEFT || code === K.RIGHT) {
                        state.previewBtnIdx = state.previewBtnIdx === 0 ? 1 : 0;
                        render();
                    } else if (code === K.OK || code === 13) {
                        if (state.addedNow) {
                            if (state.previewBtnIdx === 0) closePicker(true);
                            else { state.zone = "list"; state.previewList = null; render(); }
                        } else {
                            if (state.previewBtnIdx === 0) addCurrentPreview();
                            else { state.zone = "list"; state.previewList = null; render(); }
                        }
                    }
                    return true;
                }
                if (state.zone === "tabs") {
                    if (code === K.LEFT && state.tabIdx > 0) { state.tabIdx--; fetchTab(); }
                    else if (code === K.RIGHT && state.tabIdx < TABS.length - 1) { state.tabIdx++; fetchTab(); }
                    else if (code === K.DOWN) { state.zone = "sort"; render(); }
                    else if (code === K.OK || code === 13) {
                        if (TABS[state.tabIdx].id === "search") promptSearch();
                        else fetchTab();
                    }
                    return true;
                }
                if (state.zone === "sort") {
                    if (code === K.UP) { state.zone = "tabs"; render(); }
                    else if (code === K.DOWN && displayed.length) { state.zone = "list"; render(); }
                    else if (code === K.OK || code === 13) {
                        if (state.tab === "search") promptSearch();
                        else {
                            state.sortIdx = (state.sortIdx + 1) % SORTS.length;
                            state.sort = SORTS[state.sortIdx].id;
                            render();
                        }
                    }
                    return true;
                }
                if (state.zone === "list") {
                    var cols = gridCols();
                    if (code === K.LEFT) {
                        if (state.listIdx > 0) { state.listIdx--; render(); }
                    } else if (code === K.RIGHT) {
                        if (state.listIdx < displayed.length - 1) { state.listIdx++; render(); }
                    } else if (code === K.UP) {
                        if (state.listIdx >= cols) { state.listIdx -= cols; render(); }
                        else { state.zone = "sort"; render(); }
                    } else if (code === K.DOWN) {
                        if (state.listIdx + cols < displayed.length) {
                            state.listIdx += cols;
                            render();
                        } else if (Math.floor(state.listIdx / cols) < Math.floor((displayed.length - 1) / cols)) {
                            state.listIdx = displayed.length - 1;
                            render();
                        }
                    } else if (code === K.OK || code === 13) {
                        if (displayed[state.listIdx]) openPreview(displayed[state.listIdx]);
                    }
                    return true;
                }
                return true;
            }
        };
        if (TV.pushNav) TV.pushNav(nav);
        fetchTab();
    }

    TV.trakt = {
        clientId: clientId,
        apiBase: apiBase,
        configured: configured,
        request: request,
        myLists: myLists,
        likedLists: likedLists,
        watchlist: watchlist,
        recommendations: recommendations,
        trendingFeed: trendingFeed,
        previewWatchlistLink: previewWatchlistLink,
        applyWatchlistLink: applyWatchlistLink,
        popularLists: popularLists,
        trendingLists: trendingLists,
        searchLists: searchLists,
        listSummary: listSummary,
        listItems: listItems,
        matchEntry: matchEntry,
        sortItems: sortItems,
        rowData: rowData,
        moreRow: moreRow,
        allRowItems: allRowItems,
        refreshRow: refreshRow,
        openPicker: openPicker,
        bumpGen: bumpGen
    };
})(window);
