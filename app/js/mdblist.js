/* ============================================================
   mdblist.js: MDBList Home rows (independent cache, IDs, and
   API key). ES5 only. Zero network calls when unused.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV = global.TV || {};
    var CACHE_PREFIX = "mdblist:v1:";
    var rowState = Object.create(null);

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
    function apiKey() {
        return (global.TV_KEYS && global.TV_KEYS.mdblist) || (TV.load ? TV.load("mdblistKey", "") : "") || "";
    }
    function apiBase() {
        var b = ((TV.PREVIEW || TV.DEV) && TV.load ? TV.load("mdblistTest", "") : "") || "https://api.mdblist.com";
        return String(b).replace(/\/+$/, "");
    }
    function configured() {
        return !!(apiKey() || ((TV.PREVIEW || TV.DEV) && TV.load && TV.load("mdblistTest", "")));
    }

    function req(path) {
        var k = apiKey();
        var sep = path.indexOf("?") >= 0 ? "&" : "?";
        var url = apiBase() + path + (k ? (sep + "apikey=" + encodeURIComponent(k)) : "");
        return TV.http(url, { timeout: 12000, noProxy: true }).then(function (r) {
            if (!r || r.status < 200 || r.status >= 300) {
                var err = new Error("MDBList HTTP " + ((r && r.status) || 0));
                err.status = (r && r.status) || 0;
                throw err;
            }
            return JSON.parse(r.text || "[]");
        });
    }

    function normList(raw) {
        if (!raw || typeof raw !== "object") return null;
        var id = String(raw.id || raw.slug || "").trim();
        if (!id) return null;
        return {
            id: id,
            name: String(raw.name || raw.title || "MDBList").trim(),
            creator: String(raw.user_name || raw.creator || "").trim(),
            itemCount: parseInt(raw.items || raw.item_count || 0, 10) || 0,
            likes: parseInt(raw.likes || 0, 10) || 0,
            description: String(raw.description || "").trim()
        };
    }

    function popularLists() {
        if (isKids()) return Promise.resolve([]);
        return req("/lists/top").then(function (arr) {
            return (Array.isArray(arr) ? arr : []).map(normList).filter(Boolean);
        });
    }

    function searchLists(query) {
        if (isKids()) return Promise.resolve([]);
        var q = String(query || "").trim();
        if (!q) return Promise.resolve([]);
        return req("/lists/search?query=" + encodeURIComponent(q)).then(function (arr) {
            return (Array.isArray(arr) ? arr : []).map(normList).filter(Boolean);
        });
    }

    function dedupeItems(rawList, mediaFilter) {
        var out = [], seen = Object.create(null);
        for (var i = 0; i < (rawList || []).length; i++) {
            var it = rawList[i];
            if (!it || typeof it !== "object") continue;
            var mt = (it.mediatype === "show" || it.type === "show" || it.type === "series") ? "series" : "movie";
            if (mediaFilter === "movies" && mt !== "movie") continue;
            if (mediaFilter === "series" && mt !== "series") continue;
            var imdb = String(it.imdb_id || it.imdb || "").trim();
            var tmdb = parseInt(it.id || it.tmdb_id || 0, 10) || 0;
            var key = mt + ":" + (imdb || (tmdb ? "t" + tmdb : String(it.title || "").toLowerCase()));
            if (seen[key]) continue;
            seen[key] = 1;
            out.push({
                id: "mdblist|" + key,
                kind: mt,
                title: String(it.title || it.name || "").trim(),
                name: String(it.title || it.name || "").trim(),
                year: parseInt(it.release_year || it.year || 0, 10) || 0,
                imdb: imdb,
                tmdb: tmdb,
                poster: it.poster || "",
                _unmatched: true
            });
        }
        return out;
    }

    function matchLocal(items) {
        var cat = TV.data && TV.data.catalog ? TV.data.catalog() : null;
        if (!cat) return items;
        var byImdb = Object.create(null), byTmdb = Object.create(null);
        function idx(arr, k) {
            for (var i = 0; i < (arr || []).length; i++) {
                var x = arr[i];
                if (!x) continue;
                if (x.imdb) byImdb[k + ":" + x.imdb] = x;
                if (x.tmdb) byTmdb[k + ":" + x.tmdb] = x;
            }
        }
        idx(cat.movies && cat.movies.items, "movie");
        idx(cat.series && cat.series.items, "series");
        return items.map(function (it) {
            var m = (it.imdb && byImdb[it.kind + ":" + it.imdb]) || (it.tmdb && byTmdb[it.kind + ":" + it.tmdb]);
            return m || it;
        });
    }

    function cacheKey(rowId) { return CACHE_PREFIX + profileId() + ":" + rowId; }

    function listItems(listId, mediaFilter) {
        if (isKids()) return Promise.resolve([]);
        return req("/lists/" + encodeURIComponent(listId) + "/items").then(function (res) {
            var raw = [];
            if (Array.isArray(res)) raw = res;
            else if (res && typeof res === "object") {
                if (Array.isArray(res.movies)) raw = raw.concat(res.movies.map(function (x) { x.mediatype = "movie"; return x; }));
                if (Array.isArray(res.shows)) raw = raw.concat(res.shows.map(function (x) { x.mediatype = "show"; return x; }));
            }
            return matchLocal(dedupeItems(raw, mediaFilter));
        });
    }

    function applyPolicy(items, rowCfg) {
        var list = Array.isArray(items) ? items : [];
        if (rowCfg && rowCfg.availableOnly !== false) {
            return list.filter(function (x) { return x && !x._unmatched; });
        }
        return list.slice();
    }

    function rowData(rowCfg, readOnly) {
        if (!rowCfg || !rowCfg.listId || isKids()) return Promise.resolve(null);
        var rid = rowCfg.rowId || ("mdblist_" + rowCfg.listId);
        var st = rowState[rid];
        if (readOnly && st && Array.isArray(st.items)) {
            var filteredMem = applyPolicy(st.items, rowCfg);
            return Promise.resolve({ items: filteredMem, all: filteredMem, sub: rowCfg.creator ? ("MDBList \u00b7 by " + rowCfg.creator) : "MDBList" });
        }
        var ck = cacheKey(rid);
        return listItems(rowCfg.listId, rowCfg.media || "both").then(function (rawItems) {
            rowState[rid] = { items: rawItems, at: Date.now() };
            if (TV.idb && TV.idb.set) TV.idb.set(ck, { items: rawItems, at: Date.now() });
            var items = applyPolicy(rawItems, rowCfg);
            return { items: items, all: items, sub: rowCfg.creator ? ("MDBList \u00b7 by " + rowCfg.creator) : "MDBList" };
        }, function () {
            // Retain last-good offline cache; re-apply policy so availableOnly never leaks unmatched titles.
            if (st && Array.isArray(st.items)) {
                var offMem = applyPolicy(st.items, rowCfg);
                return { items: offMem, all: offMem, sub: "MDBList \u00b7 Offline" };
            }
            if (TV.idb && TV.idb.get) {
                return TV.idb.get(ck).then(function (cached) {
                    if (cached && Array.isArray(cached.items)) {
                        rowState[rid] = { items: cached.items, at: cached.at || 0 };
                        var offIdb = applyPolicy(cached.items, rowCfg);
                        return { items: offIdb, all: offIdb, sub: "MDBList \u00b7 Offline" };
                    }
                    return null;
                }, function () { return null; });
            }
            return null;
        });
    }

    function allRowItems(rowCfg) {
        if (!rowCfg || isKids()) return [];
        var rid = rowCfg.rowId || ("mdblist_" + rowCfg.listId);
        var st = rid && rowState[rid];
        return (st && Array.isArray(st.items)) ? applyPolicy(st.items, rowCfg) : [];
    }

    if (TV.profiles && TV.profiles.onChange) {
        TV.profiles.onChange(function () { rowState = Object.create(null); });
    }

    /* ---------- Rotten Tomatoes & IMDb batch ratings (MDBList API) ---------- */
    var RATINGS_IDB = "mdblist:ratings:v1";
    var HIT_TTL = 14 * 24 * 3600 * 1000;
    var MISS_TTL = 2 * 24 * 3600 * 1000;
    var MAX_RATINGS = 5000;
    var BATCH_SIZE = 100;
    var ratingsMap = Object.create(null);
    var ratingsLoaded = false;
    var ratingsReady = (TV.idb && TV.idb.get)
        ? TV.idb.get(RATINGS_IDB).then(function (saved) {
            if (saved && typeof saved === "object") {
                Object.keys(saved).forEach(function (k) {
                    if (!ratingsMap[k]) ratingsMap[k] = saved[k];
                });
            }
            ratingsLoaded = true;
        }, function () { ratingsLoaded = true; })
        : Promise.resolve().then(function () { ratingsLoaded = true; });
    var saveTimer = null;
    function saveRatingsSoon() {
        if (!TV.idb || !TV.idb.set) return;
        function flushSave() {
            saveTimer = null;
            var ks = Object.keys(ratingsMap);
            if (ks.length > MAX_RATINGS) {
                ks.sort(function (a, b) { return ((ratingsMap[a] && ratingsMap[a].at) || 0) - ((ratingsMap[b] && ratingsMap[b].at) || 0); });
                ks.slice(0, ks.length - MAX_RATINGS).forEach(function (k) { delete ratingsMap[k]; });
            }
            TV.idb.set(RATINGS_IDB, ratingsMap);
        }
        if (typeof setTimeout !== "function") { flushSave(); return; }
        if (typeof clearTimeout === "function") clearTimeout(saveTimer);
        saveTimer = setTimeout(flushSave, 2500);
    }

    var ratingListeners = [];
    function onRating(fn) { if (typeof fn === "function") ratingListeners.push(fn); }
    function notifyRatings(updated) {
        if (!updated) return;
        for (var i = 0; i < ratingListeners.length; i++) {
            try { ratingListeners[i](); } catch (e) {}
        }
    }

    var rateLimitedUntil = 0;
    var badKeyUntil = 0;
    var inflightBatch = Object.create(null);

    function mediaOf(item, meta) {
        if ((item && item.kind === "series") || (meta && meta.kind === "tv")) return "show";
        return "movie";
    }
    function idsOf(item, meta) {
        var media = mediaOf(item, meta);
        var tmdb = parseInt((meta && meta.tmdbId) || (item && item._ref && item._ref.id) || (item && item.tmdb) || 0, 10) || 0;
        var imdb = "";
        var cand = [
            meta && meta.imdbId,
            item && item.imdb,
            item && item.imdbId,
            item && item.seriesId,
            item && item.sid
        ];
        for (var i = 0; i < cand.length; i++) {
            var s = String(cand[i] || "").trim();
            if (/^tt\d+$/.test(s)) { imdb = s; break; }
        }
        return { media: media, tmdb: tmdb, imdb: imdb };
    }
    function cacheKeysOf(info) {
        var out = [];
        if (info.tmdb > 0) out.push(info.media + ":t:" + info.tmdb);
        if (info.imdb) out.push(info.media + ":i:" + info.imdb);
        return out;
    }
    function isFresh(entry, now) {
        if (!entry || typeof entry !== "object") return false;
        var age = now - (entry.at || 0);
        var hasData = (entry.rt > 0 || entry.imdb > 0);
        return age >= 0 && age < (hasData ? HIT_TTL : MISS_TTL);
    }
    function knownRating(item, meta) {
        if (!item && !meta) return null;
        var ks = cacheKeysOf(idsOf(item, meta));
        for (var i = 0; i < ks.length; i++) {
            var e = ratingsMap[ks[i]];
            if (e && (e.rt > 0 || e.imdb > 0)) return e;
        }
        return null;
    }

    function parseRatingsItem(raw, fallbackMedia) {
        if (!raw || typeof raw !== "object") return null;
        var ids = raw.ids && typeof raw.ids === "object" ? raw.ids : {};
        var tmdb = parseInt(ids.tmdb || raw.tmdbid || raw.tmdb_id || raw.tmdb || (typeof raw.id === "number" ? raw.id : 0), 10) || 0;
        var imdbId = "";
        var rawImdb = String(ids.imdb || raw.imdbid || raw.imdb_id || "").trim();
        if (/^tt\d+$/.test(rawImdb)) imdbId = rawImdb;
        var rawType = String(raw.type || raw.mediatype || fallbackMedia || "movie").toLowerCase();
        var media = (rawType === "show" || rawType === "series" || rawType === "tv") ? "show" : "movie";
        var imdb = 0, rtCritic = 0, rtAud = 0;
        var arr = Array.isArray(raw.ratings) ? raw.ratings : [];
        for (var i = 0; i < arr.length; i++) {
            var r = arr[i];
            if (!r || typeof r !== "object") continue;
            var src = String(r.source || "").toLowerCase().replace(/[\s_-]+/g, "");
            var val = parseFloat(r.value);
            var sc = parseFloat(r.score);
            if (src === "imdb") {
                var iv = (val > 0) ? val : (sc > 0 ? sc / 10 : 0);
                if (iv > 10) iv = iv / 10;
                if (iv > 0 && iv <= 10) imdb = Math.round(iv * 10) / 10;
            } else if (src === "tomatoes" || src === "rottentomatoes" || src === "rt") {
                var cv = (val > 0) ? val : (sc > 0 ? sc : 0);
                if (cv > 0 && cv <= 100) rtCritic = Math.round(cv);
            } else if (src === "popcorn" || src === "tomatoesaudience" || src === "audience" || src === "popcornmeter") {
                var av = (val > 0) ? val : (sc > 0 ? sc : 0);
                if (av > 0 && av <= 100) rtAud = Math.round(av);
            }
        }
        var rt = rtCritic > 0 ? rtCritic : (rtAud > 0 ? rtAud : 0);
        var rtKind = rtCritic > 0 ? "critic" : (rtAud > 0 ? "audience" : "");
        return {
            media: media,
            tmdb: tmdb,
            imdbId: imdbId,
            entry: { imdb: imdb, rt: rt, rtKind: rtKind, at: Date.now() }
        };
    }

    function storeParsed(parsed, reqProvider, reqId, reqMedia) {
        if (!parsed) return false;
        var m = reqMedia || parsed.media || "movie";
        var e = parsed.entry;
        var changed = false;
        var keys = [];
        if (parsed.tmdb > 0) keys.push(m + ":t:" + parsed.tmdb);
        if (parsed.imdbId) keys.push(m + ":i:" + parsed.imdbId);
        if (reqProvider && reqId) keys.push(m + ":" + (reqProvider === "tmdb" ? "t:" : "i:") + reqId);
        for (var i = 0; i < keys.length; i++) {
            var prev = ratingsMap[keys[i]];
            if (!prev || prev.rt !== e.rt || prev.imdb !== e.imdb || prev.rtKind !== e.rtKind) changed = true;
            ratingsMap[keys[i]] = e;
        }
        return changed;
    }

    function postRatingsChunk(provider, media, ids) {
        var k = apiKey();
        if (!k && !configured()) return Promise.resolve(false);
        var now = Date.now();
        if (now < rateLimitedUntil || now < badKeyUntil) return Promise.resolve(false);
        var url = apiBase() + "/" + provider + "/" + media + (k ? ("?apikey=" + encodeURIComponent(k)) : "");
        var payload = JSON.stringify({ ids: provider === "tmdb" ? ids.map(function (n) { return parseInt(n, 10); }) : ids });
        function handleResponse(r, fallbackSingle) {
            if (!r) return false;
            if (r.status === 429) { rateLimitedUntil = Date.now() + 5 * 60 * 1000; return false; }
            if (r.status === 401 || r.status === 403) { badKeyUntil = Date.now() + 10 * 60 * 1000; return false; }
            if (r.status < 200 || r.status >= 300) {
                if (fallbackSingle && ids.length === 1 && (r.status === 404 || r.status === 405)) {
                    var gUrl = apiBase() + "/" + provider + "/" + media + "/" + encodeURIComponent(String(ids[0])) + (k ? ("?apikey=" + encodeURIComponent(k)) : "");
                    return TV.http(gUrl, { timeout: 12000, noProxy: true, headers: { Accept: "application/json" } }).then(function (gr) {
                        return handleResponse(gr, false);
                    }, function () { return false; });
                }
                return false;
            }
            var data = null;
            try { data = JSON.parse(r.text || "[]"); } catch (e) { return false; }
            var list = Array.isArray(data) ? data
                : (data && Array.isArray(data.items) ? data.items
                : (data && Array.isArray(data.results) ? data.results
                : (data && typeof data === "object" && (data.ratings || data.ids || data.imdbid || data.tmdbid) ? [data] : [])));
            var matched = Object.create(null);
            var changed = false;
            for (var i = 0; i < list.length; i++) {
                var parsed = parseRatingsItem(list[i], media);
                if (!parsed) continue;
                var idMatch = provider === "tmdb" ? String(parsed.tmdb || "") : parsed.imdbId;
                if (idMatch) matched[idMatch] = 1;
                if (storeParsed(parsed, provider, idMatch, media)) changed = true;
            }
            var missAt = Date.now();
            for (var j = 0; j < ids.length; j++) {
                var sid = String(ids[j]);
                if (!matched[sid]) {
                    var mk = media + ":" + (provider === "tmdb" ? "t:" : "i:") + sid;
                    if (!ratingsMap[mk] || !isFresh(ratingsMap[mk], missAt)) {
                        ratingsMap[mk] = { imdb: 0, rt: 0, rtKind: "", at: missAt };
                    }
                }
            }
            saveRatingsSoon();
            return changed;
        }
        return TV.http(url, {
            method: "POST",
            timeout: 15000,
            noProxy: true,
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: payload
        }).then(function (r) {
            return handleResponse(r, true);
        }, function () { return false; });
    }

    function fetchBatch(items) {
        if (!configured() || !Array.isArray(items) || !items.length) return Promise.resolve(false);
        var run = function () {
            var now = Date.now();
            if (now < rateLimitedUntil || now < badKeyUntil) return Promise.resolve(false);
            var buckets = Object.create(null);
            var seenInCall = Object.create(null);
            for (var i = 0; i < items.length; i++) {
                var entry = items[i];
                if (!entry) continue;
                var item = entry.item || entry;
                var meta = entry.meta || (TV.meta && TV.meta.known ? TV.meta.known(item) : null);
                var info = idsOf(item, meta);
                var ks = cacheKeysOf(info);
                var fresh = false;
                for (var ki = 0; ki < ks.length; ki++) {
                    if (isFresh(ratingsMap[ks[ki]], now)) { fresh = true; break; }
                }
                if (fresh) continue;
                var prov = info.tmdb > 0 ? "tmdb" : (info.imdb ? "imdb" : "");
                var idVal = info.tmdb > 0 ? String(info.tmdb) : info.imdb;
                if (!prov || !idVal) continue;
                var reqKey = info.media + ":" + prov + ":" + idVal;
                if (seenInCall[reqKey] || inflightBatch[reqKey]) continue;
                seenInCall[reqKey] = 1;
                var bKey = prov + "|" + info.media;
                if (!buckets[bKey]) buckets[bKey] = [];
                buckets[bKey].push({ id: idVal, reqKey: reqKey });
            }
            var tasks = [];
            Object.keys(buckets).forEach(function (bKey) {
                var parts = bKey.split("|"), prov = parts[0], media = parts[1];
                var arr = buckets[bKey];
                for (var s = 0; s < arr.length; s += BATCH_SIZE) {
                    var slice = arr.slice(s, s + BATCH_SIZE);
                    tasks.push({ prov: prov, media: media, slice: slice });
                }
            });
            if (!tasks.length) return Promise.resolve(false);
            var anyChanged = false;
            var idx = 0;
            function nextTask() {
                if (idx >= tasks.length) return Promise.resolve(anyChanged);
                var t = tasks[idx++];
                var ids = t.slice.map(function (x) { inflightBatch[x.reqKey] = 1; return x.id; });
                return postRatingsChunk(t.prov, t.media, ids).then(function (ch) {
                    t.slice.forEach(function (x) { delete inflightBatch[x.reqKey]; });
                    if (ch) anyChanged = true;
                    return nextTask();
                }, function () {
                    t.slice.forEach(function (x) { delete inflightBatch[x.reqKey]; });
                    return nextTask();
                });
            }
            return nextTask().then(function (ch) {
                if (ch) notifyRatings(true);
                return ch;
            });
        };
        return ratingsLoaded ? run() : ratingsReady.then(run);
    }

    var ensureQueue = [];
    var ensureTimer = null;
    function ensureRating(item, meta) {
        if (!configured() || (!item && !meta)) return Promise.resolve(null);
        var cur = knownRating(item, meta);
        if (cur && isFresh(cur, Date.now())) return Promise.resolve(cur);
        return new Promise(function (resolve) {
            ensureQueue.push({ item: item, meta: meta, resolve: resolve });
            if (ensureTimer) return;
            ensureTimer = setTimeout(function () {
                ensureTimer = null;
                var batch = ensureQueue.splice(0, ensureQueue.length);
                fetchBatch(batch).then(function () {
                    batch.forEach(function (b) { b.resolve(knownRating(b.item, b.meta)); });
                }, function () {
                    batch.forEach(function (b) { b.resolve(knownRating(b.item, b.meta)); });
                });
            }, 120);
        });
    }

    function testKey(k) {
        var key = String(k || "").replace(/\s+/g, "");
        if (!key) return Promise.resolve(false);
        var u = apiBase() + "/user?apikey=" + encodeURIComponent(key);
        return TV.http(u, { timeout: 12000, noProxy: true, headers: { Accept: "application/json" } }).then(function (r) {
            if (r && r.status >= 200 && r.status < 300) {
                try {
                    var j = JSON.parse(r.text || "{}");
                    if (j && !j.error) return true;
                } catch (e) {}
            }
            if (r && (r.status === 401 || r.status === 403)) return false;
            var u2 = apiBase() + "/imdb/movie/tt0111161?apikey=" + encodeURIComponent(key);
            return TV.http(u2, { timeout: 12000, noProxy: true, headers: { Accept: "application/json" } }).then(function (r2) {
                return !!(r2 && r2.status >= 200 && r2.status < 300);
            }, function () { return false; });
        }, function () { return false; });
    }

    function setKey(k) {
        var clean = String(k || "").replace(/\s+/g, "");
        if (TV.save) TV.save("mdblistKey", clean);
        rateLimitedUntil = 0;
        badKeyUntil = 0;
        ratingsMap = Object.create(null);
        if (TV.idb && TV.idb.set) TV.idb.set(RATINGS_IDB, ratingsMap);
    }

    TV.mdblist = {
        configured: configured,
        apiKey: apiKey,
        setKey: setKey,
        testKey: testKey,
        popularLists: popularLists,
        searchLists: searchLists,
        listItems: listItems,
        rowData: rowData,
        moreRow: function () { return Promise.resolve(false); },
        allRowItems: allRowItems,
        knownRating: knownRating,
        ensureRating: ensureRating,
        fetchBatch: fetchBatch,
        onRating: onRating,
        _parseRatingsItem: parseRatingsItem
    };
})(window);
