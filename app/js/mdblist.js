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

    TV.mdblist = {
        configured: configured,
        apiKey: apiKey,
        popularLists: popularLists,
        searchLists: searchLists,
        listItems: listItems,
        rowData: rowData,
        moreRow: function () { return Promise.resolve(false); },
        allRowItems: allRowItems
    };
})(window);
