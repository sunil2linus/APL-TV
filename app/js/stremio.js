/* ============================================================
   stremio.js: your Stremio account as a source, like a media server.
   - Linked with a code shown on the screen, typed on link.stremio.com
     (no password typed on the TV).
   - The addons installed on your account give no catalog (Stremio's is
     unlimited): a title shows where APL TV already has it, and the ones of
     TMDB's lists your playlist misses show when your addons play them
     (js/data.js findTitles).
   - The streams your addons find for a title are its versions (quality,
     languages, size): Play takes the best one in your language, Versions on
     its page lets you choose another (the same kind is taken again by itself
     for the next episode). Direct
     links (http, debrid services) play straight away; torrents only through a
     Stremio streaming server on your network (Stremio's app on a computer),
     set in the source's settings.
   Addresses are "stremio:<source>:<movie|series>:<id>" in the catalog; the
   streams are asked just before playing.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, S = TV.smart, T = TV.t;
    // a test server instead of Stremio's, only while developing (like plexTv in js/media.js)
    var TEST = (TV.PREVIEW || TV.DEV) && TV.load("stremioTest", "") || "";
    var API = TEST ? TEST + "/api/" : "https://api.strem.io/api/", LINK = TEST ? TEST + "/link/" : "https://link.stremio.com/api/v2/";
    var CINEMETA = "https://v3-cinemeta.strem.io";

    var reqSeq = 0, auraCbs = {}, metaCache = {};
    global.__auraCb = function (reqId, payload) {
        var cb = auraCbs[reqId];
        if (!cb) return;
        delete auraCbs[reqId];
        cb(payload);
    };
    function auraCall(invokeFn, timeoutMs) {
        return new Promise(function (resolve, reject) {
            var id = ++reqSeq, done = false, timer = null;
            function finish(ok, val) {
                if (done) return;
                done = true;
                if (timer) clearTimeout(timer);
                delete auraCbs[id];
                if (ok) resolve(val); else reject(val);
            }
            auraCbs[id] = function (raw) {
                var parsed = raw;
                if (typeof raw === "string") {
                    try { parsed = raw ? JSON.parse(raw) : null; } catch (e) { finish(false, new Error("bad JSON")); return; }
                }
                finish(true, parsed);
            };
            timer = setTimeout(function () { finish(false, new Error("timeout")); }, timeoutMs || 25000);
            try { invokeFn(id); } catch (e) { finish(false, e); }
        });
    }
    /* Asked for every title of every Home row (account()): the app's answer is kept for 2 s, and dropped at once
       when a key or the scrapers switch changes (clearHas), so a redraw crosses to Android once, not 2,000 times */
    var statusKept = null, statusAt = 0, statusOf = null;
    function debridStatus() {
        var A = global.APLAndroid, now = Date.now();
        if (!TV.ANDROID || !A || !A.debridStatus) return null;
        if (statusOf === A && now >= statusAt && now - statusAt < 2000) return statusKept;
        try {
            var raw = A.debridStatus();
            statusKept = (typeof raw === "string" ? JSON.parse(raw || "{}") : raw) || null;
        } catch (e) { statusKept = null; }
        statusOf = A; statusAt = now;
        return statusKept;
    }
    function hasNativeDebrid() {
        var s = debridStatus();
        return !!(s && s.scrapers && (s.rd || s.tb));
    }
    var tmdbMeta = {};
    function isLatinTitle(s) {
        return !!s && /[a-z]/i.test(s) && !/[^\u0000-\u024F\u1E00-\u1EFF]/.test(s);
    }
    function mergeMeta(prev, title, year, origTitle, lang) {
        prev = prev || {};
        return {
            title: title ? String(title) : (prev.title || ""),
            year: parseInt(year, 10) || prev.year || 0,
            origTitle: origTitle ? String(origTitle) : (prev.origTitle || ""),
            lang: lang ? String(lang).toLowerCase() : (prev.lang || "")
        };
    }
    function scrapeTitleOf(info) {
        if (!info) return "";
        if (info.lang && info.lang !== "en" && info.origTitle && isLatinTitle(info.origTitle)) return info.origTitle;
        return info.title || info.origTitle || "";
    }
    function cacheMeta(id, m) {
        if (!id || !m || !m.name) return;
        metaCache[id] = mergeMeta(metaCache[id], m.name, yearOf(m), "", "");
    }
    function rememberTitle(imdb, title, year, origTitle, lang) {
        if (!imdb || (!title && !origTitle && !year && !lang)) return;
        var k = String(imdb).split(":")[0];
        if (!k) return;
        metaCache[k] = mergeMeta(metaCache[k], title, year, origTitle, lang);
    }
    function rememberTmdb(type, tmdbId, title, year, origTitle, lang) {
        if (!tmdbId || (!title && !origTitle && !year && !lang)) return;
        var k = hk(type, tmdbId);
        tmdbMeta[k] = mergeMeta(tmdbMeta[k], title, year, origTitle, lang);
        if (imdbs[k]) rememberTitle(imdbs[k], title, year, origTitle, lang);
    }
    function lookupTitle(type, tmdbId, imdb) {
        var im = String(imdb || "").split(":")[0], out = {};
        if (im && metaCache[im]) out = mergeMeta(out, metaCache[im].title, metaCache[im].year, metaCache[im].origTitle, metaCache[im].lang);
        if (tmdbId) {
            var tm = tmdbMeta[hk(type, tmdbId)];
            if (tm) out = mergeMeta(out, tm.title, tm.year, tm.origTitle, tm.lang);
        }
        if (im) {
            var ks = keysOfImdb(im);
            for (var i = 0; i < ks.length; i++) {
                var m2 = tmdbMeta[ks[i]];
                if (m2) out = mergeMeta(out, m2.title, m2.year, m2.origTitle, m2.lang);
            }
        }
        return out;
    }
    function src0(id) {
        var s = TV.data.sources().filter(function (x) { return x.id === id; })[0];
        if (!s && id === "aura-debrid" && hasNativeDebrid()) return { id: "aura-debrid", type: "stremio", name: "Aura Scrapers", addons: [] };
        return s;
    }
    function save(src, patch) { Object.keys(patch).forEach(function (k) { src[k] = patch[k]; }); TV.data.updateSource(src.id, patch); }
    function parse(r) {
        if (r.status === 401 || r.status === 403) { var e = new Error("auth"); e.auth = true; throw e; }
        if (r.status < 200 || r.status >= 300) throw new Error("HTTP " + r.status);
        try { return JSON.parse(r.text); } catch (x) { throw new Error("bad JSON"); }
    }
    // Both the linked addon and native scrapers can reach the same index.
    // Leave room for interactive requests, which count but never wait here.
    var indexTimes = [], INDEX_WINDOW = 300000, INDEX_MAX = 140, INDEX_BURST = 120;
    function noteIndex() {
        indexTimes.push(Date.now());
        if (indexTimes.length > INDEX_MAX) indexTimes.shift();
    }
    function isIndex(url) { return /^https:\/\/torrentio\.strem\.fun\/.*\bstream\//i.test(url); }
    function indexDelay() {
        var now = Date.now();
        while (indexTimes.length && indexTimes[0] <= now - INDEX_WINDOW) indexTimes.shift();
        var n = indexTimes.length;
        return Math.max(0, n >= INDEX_MAX ? indexTimes[0] + INDEX_WINDOW - now : 0,
            n >= INDEX_BURST ? indexTimes[n - 1] + 4000 - now : 0);
    }
    function discoveryAddons(raw) {
        var list = probeAddonsOf(raw), status = debridStatus();
        if (!status || !status.scrapers || !status.rd) return list;
        // Only suppress a plain RD link. Keep provider filters and other debrid services.
        return list.filter(function (ad) {
            return !/^https:\/\/torrentio\.strem\.fun\/realdebrid=[^|/?#%]+\/?$/i.test(ad.url);
        });
    }
    // Reserve at dispatch, after metadata lookup and shared-provider pacing. A CORS failure can
    // still have reached the origin, so the helper's follow-up consumes its own reservation.
    function sendRequest(url, playback, job, send) {
        if (job && job.expired) return Promise.reject(new Error("Check expired"));
        if (url && TV.vodBudget && TV.vodBudget.wait(url, playback)) return Promise.reject(new Error("Provider cooling down"));
        var index = !url || isIndex(url);
        var delay = 0;
        if (job && job.pass) {
            // Recheck after provider pacing. Pausing dispatch is not a provider failure.
            if (jobInterrupted(job) || job.gen !== hasGen || discoveryBusy() || (TV.isWifi && !TV.isWifi())) {
                job.interrupted = true;
                return Promise.reject(new Error("Discovery deferred"));
            }
            if (index) delay = indexDelay();
            if (delay && Date.now() + delay >= job.deadline - 3500) {
                job.interrupted = true;
                return Promise.reject(new Error("Index budget deferred"));
            }
        }
        if (!delay && job && job.limitRequests) delay = TV.vodBudget.reserve(url, !!job.fast);
        if (delay) {
            var timer;
            var wake = new Promise(function (resolve) { timer = setTimeout(resolve, Math.min(delay, 3000)); });
            return Promise.race([wake, job.stop]).then(function () {
                clearTimeout(timer);
                return sendRequest(url, playback, job, send);
            });
        }
        if (url && index) noteIndex();
        return send();
    }
    /* An addon's answer, through the helper when the screen refuses to read it directly */
    function getJSON(url, timeout, playback, job, onSend) {
        // Cinemeta title metadata is also read for IMDb ratings. Reuse that JSON,
        // preserving the helper fallback for devices where direct XHR is blocked.
        if (!job && !onSend && TV.fetchJSON && url.indexOf(CINEMETA + "/meta/") === 0) {
            return TV.fetchJSON(url, { timeout: timeout || 20000, noProxy: true, playback: playback }).catch(function (e) {
                if (e && e.status === 0 && TV.helper && TV.helper.sget) {
                    return TV.helper.sget(url, { accept: "application/json" }, timeout || 20000).then(JSON.parse);
                }
                throw e;
            });
        }
        return sendRequest(url, playback, job, function () {
            if (onSend) onSend();
            return TV.http(url, { headers: { "Accept": "application/json" }, timeout: timeout || 20000, shareRead: !job && !onSend });
        }).then(function (r) {
            if (TV.vodBudget) TV.vodBudget.note(url, r, playback);
            if (job && job.expired) throw new Error("Check expired");
            if (r.status === 0 && TV.helper && TV.helper.sget) {
                return sendRequest(url, playback, job, function () {
                    if (onSend) onSend();
                    return TV.helper.sget(url, { accept: "application/json" }, timeout || 20000);
                }).then(function (t) { return { status: 200, text: t }; });
            }
            return r;
        }).then(parse).then(function (j) {
            if (TV.vodBudget && j && Array.isArray(j.streams) && isSoftHostRateLimit(url, j.streams)) {
                TV.vodBudget.note(url, { status: 429 }, playback);
                j.limited = true;
            }
            return j;
        }, function (e) {
            if (TV.vodBudget && !TV.vodBudget.wait(url, playback)) {
                if (e && e.status) TV.vodBudget.note(url, e, playback);
                else if (isRateLimitText(e && e.message)) TV.vodBudget.note(url, { status: 429 }, playback);
            }
            throw e;
        });
    }
    /* Stremio's own API (your account): a JSON POST, its answer in "result" */
    function api(method, body) {
        return TV.http(API + method, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), timeout: 25000 }).then(parse).then(function (j) {
            if (j && j.error) { var e = new Error(j.error.message || "Stremio"); if (j.error.code === 1 || /session|auth/i.test(j.error.message || "")) e.auth = true; throw e; }
            return j ? j.result : null;
        });
    }

    /* ---------- linking the screen: a code typed on link.stremio.com ---------- */
    function linkCreate() {
        return TV.http(LINK + "create?type=Create", { timeout: 15000 }).then(parse).then(function (j) {
            var r = j && j.result;
            if (!r || !r.code) throw new Error(T("Stremio does not answer right now ({e}).", { e: (j && j.error && j.error.message) || "no code" }));
            return { code: r.code, link: r.link || ("https://link.stremio.com/" + r.code) };
        });
    }
    /* The account's key once the code was typed, or "" */
    function linkRead(code) {
        return TV.http(LINK + "read?type=Read&code=" + encodeURIComponent(code), { timeout: 10000 }).then(parse).then(function (j) {
            return (j && j.result && j.result.authKey) || "";
        });
    }
    function user(authKey) {
        return api("getUser", { type: "GetUser", authKey: authKey }).then(function (u) { return u || {}; }, function () { return {}; });
    }

    /* ---------- the addons of the account ---------- */
    function baseOf(transportUrl) { return String(transportUrl || "").replace(/\/manifest\.json(\?.*)?$/i, "").replace(/\/+$/, ""); }
    /* What APL TV keeps of a manifest: what it offers, for which types and ids, and its catalogs */
    function slim(m) {
        m = m || {};
        return { id: m.id || "", name: m.name || "", types: m.types || [], idPrefixes: m.idPrefixes || null,
                 resources: (m.resources || []).map(function (r) { return typeof r === "string" ? r : { name: r.name, types: r.types || null, idPrefixes: r.idPrefixes || null }; }),
                 catalogs: (m.catalogs || []).map(function (c) {
                     var req = (c.extra || []).some(function (e) { return e.isRequired && e.name !== "search"; }) || (c.extraRequired || []).filter(function (x) { return x !== "search"; }).length > 0;
                     var only = ((c.extra || []).some(function (e) { return e.isRequired && e.name === "search"; }) || (c.extraRequired || []).indexOf("search") >= 0);
                     var g = (c.extra || []).filter(function (e) { return e.name === "genre"; })[0], other = (c.extra || []).some(function (e) { return e.isRequired && e.name !== "genre" && e.name !== "search"; }) || (c.extraRequired || []).some(function (x) { return x !== "genre" && x !== "search"; });
                     return { type: c.type, id: c.id, name: c.name || "", req: req || only, search: (c.extra || []).some(function (e) { return e.name === "search"; }) || (c.extraSupported || []).indexOf("search") >= 0,
                              opts: g && g.options ? g.options.slice(0, 200).map(String) : (c.genres || []).slice(0, 200).map(String), optReq: !!(g && g.isRequired) || (c.extraRequired || []).indexOf("genre") >= 0,
                              browse: !other && !only };
                 }), description: String(m.description || "").slice(0, 300), logo: m.logo || "", version: m.version || "",
                 configurable: configurable(m) };
    }
    function addons(src) {
        return api("addonCollectionGet", { type: "AddonCollectionGet", authKey: src.authKey, update: true }).then(function (r) {
            var list = ((r && r.addons) || []).filter(function (a) { return a && a.transportUrl && /^https?:/i.test(a.transportUrl); }).map(function (a) {
                return { url: baseOf(a.transportUrl), m: slim(a.manifest), locked: !!(a.flags && a.flags.protected), official: !!(a.flags && a.flags.official) };
            });
            save(src, { addons: list });
            return list;
        });
    }
    /* Does this addon give that resource (stream, meta…) for this type and id */
    function gives(a, res, type, id) {
        var m = a.m || {};
        return (m.resources || []).some(function (r) {
            var name = typeof r === "string" ? r : r.name;
            if (name !== res) return false;
            var types = (typeof r === "object" && r.types) || m.types || [], pre = (typeof r === "object" && r.idPrefixes) || m.idPrefixes;
            if (types.length && types.indexOf(type) < 0) return false;
            return !pre || !pre.length || !id || pre.some(function (p) { return String(id).indexOf(p) === 0; });
        });
    }
    function pathId(id) { return encodeURIComponent(id).replace(/%3A/gi, ":"); }


    /* ---------- your addons, managed from APL TV (no need for Stremio's app) ----------
       Stremio keeps the addons of your account as one list (its order is the order of the streams): APL TV asks for
       the whole list again before each change and sends it back whole, so every Stremio app sees the same. */
    function collection(src) {
        return api("addonCollectionGet", { type: "AddonCollectionGet", authKey: src.authKey, update: true }).then(function (r) { return (r && r.addons) || []; });
    }
    function setCollection(src, list) {
        return api("addonCollectionSet", { type: "AddonCollectionSet", authKey: src.authKey, addons: list }).then(function () { return addons(src); });
    }
    /* The address of an addon however it was copied: its stremio:// install link, its configure page, its manifest */
    function addonUrl(u) {
        u = String(u || "").trim().replace(/^stremio:\/\//i, "https://");
        if (!/^https?:\/\//i.test(u)) return "";
        u = u.replace(/[?#].*$/, "").replace(/\/configure\/?$/i, "").replace(/\/+$/, "");
        return /\/manifest\.json$/i.test(u) ? u : u + "/manifest.json";
    }
    function isAddonUrl(u) { u = String(u || "").trim(); return /^stremio:\/\//i.test(u) || /\/manifest\.json(\?.*)?$/i.test(u); }
    /* Adds an addon to your account (or replaces it: the same addon configured again) */
    function install(src, url) {
        var u = addonUrl(url);
        if (!u) return Promise.reject(new Error(T("This is not the address of a Stremio addon.")));
        return getJSON(u, 20000).then(function (m) {
            if (!m || !m.id || !m.name || !m.resources) throw new Error(T("This is not the address of a Stremio addon."));
            return collection(src).then(function (list) {
                var d = { transportUrl: u, transportName: "http", manifest: m, flags: {} }, at = -1;
                list.forEach(function (a, i) { if (a.transportUrl === u || (a.manifest && a.manifest.id === m.id)) at = i; });
                if (at >= 0) { d.flags = list[at].flags || {}; list[at] = d; } else list.push(d);
                return setCollection(src, list).then(function () { return { name: m.name, replaced: at >= 0 }; });
            });
        }, function (e) { if (/bad JSON|HTTP/.test(e.message)) throw new Error(T("This is not the address of a Stremio addon.")); throw e; });
    }
    function remove(src, url) {
        return collection(src).then(function (list) {
            var a = list.filter(function (x) { return baseOf(x.transportUrl) === url; })[0];
            if (!a) return addons(src);
            if (a.flags && a.flags.protected) throw new Error(T("Stremio keeps this addon: it cannot be removed."));
            return setCollection(src, list.filter(function (x) { return x !== a; }));
        });
    }
    /* Up or down in the list: the streams of the addons higher up come first */
    function move(src, url, d) {
        return collection(src).then(function (list) {
            var i = -1;
            list.forEach(function (x, n) { if (baseOf(x.transportUrl) === url) i = n; });
            var j = i + d;
            if (i < 0 || j < 0 || j >= list.length) return addons(src);
            var t = list[i]; list[i] = list[j]; list[j] = t;
            return setCollection(src, list);
        });
    }
    /* Stremio's own catalog of addons, as its app shows it: the official ones, then the community's */
    var store = null;
    function catalog() {
        if (store && Date.now() - store.at < 3600000) return Promise.resolve(store.list);
        function one(file, official) {
            return getJSON((TEST ? TEST + "/store/" : "https://api.strem.io/") + file, 20000).then(function (l) {
                return (l || []).filter(function (a) { return a && a.transportUrl && a.manifest && /^https?:/i.test(a.transportUrl); })
                    .map(function (a) { return { url: baseOf(a.transportUrl), m: a.manifest, official: official }; });
            }, function () { return []; });
        }
        return Promise.all([one("addonsofficialcollection.json", true), one("addonscollection.json", false)]).then(function (r) {
            var seen = {}, list = r[0].concat(r[1]).filter(function (a) { if (seen[a.url]) return false; seen[a.url] = 1; return true; });
            if (!list.length) throw new Error(T("Stremio's catalog of addons does not answer right now."));
            store = { at: Date.now(), list: list };
            return list;
        });
    }
    /* What an addon gives: Catalogs, Streams, Subtitles */
    function kinds(m) {
        var names = (m.resources || []).map(function (r) { return typeof r === "string" ? r : r.name; }), out = [];
        if (names.indexOf("catalog") >= 0) out.push(T("Catalogs"));
        if (names.indexOf("stream") >= 0) out.push(T("Streams"));
        if (names.indexOf("subtitles") >= 0) out.push(T("Subtitles"));
        if (!out.length && names.indexOf("meta") >= 0) out.push(T("Details"));
        return out;
    }
    function configurable(m) { var h = (m && m.behaviorHints) || {}; return !!(h.configurable || h.configurationRequired); }
    function configureUrl(url) { return url.replace(/\/manifest\.json$/i, "") + "/configure"; }


    /* ---------- does a title play through your addons? ----------
       A title of a TMDB list (Trending, a genre, More Like This, an actor's films…) that your playlist doesn't have is shown
       only when one of your addons has a stream for it that plays here (a direct link, or a torrent with a streaming
       server). Asked in the background, two at a time, and kept: 3 days when it plays, 1 day when not. */
    var HAS_IDB_KEY = "stremio:has:v1", IMDB_IDB_KEY = "stremio:imdb:v1";
    var has = TV.load("stremioHas", null), imdbs = TV.load("stremioImdb", null);
    var hadLegacyHas = !!(has && typeof has === "object"), hadLegacyImdb = !!(imdbs && typeof imdbs === "object");
    has = hadLegacyHas ? has : {};
    imdbs = hadLegacyImdb ? imdbs : {};
    var hasQueue = [], deepQueue = [], deepRunning = 0, slowQueue = [], slowRunning = 0, hasWaiting = {}, hasRunning = 0, hasListeners = [];
    var HAS_OK = 3 * 86400000, HAS_NO = 86400000;
    var hasResetEpoch = 0, hasResetMode = "", hasWipedAll = false;
    var persistChain = Promise.resolve();
    function migrateHasMap(map, fromV) {
        if (!map || typeof map !== "object") return {};
        if (fromV >= 11) return map;
        if (fromV < 6) return {};
        if (fromV === 10) {
            Object.keys(map).forEach(function (k) { if (map[k] && !map[k][0] && !map[k][2] && map[k][6]) delete map[k]; });
        } else {
            Object.keys(map).forEach(function (k) { if (map[k] && !map[k][0] && !map[k][2]) delete map[k]; });
        }
        return map;
    }
    var cacheVersion = TV.load("stremioHasV", 0) || 0;
    if (cacheVersion < 11) {
        has = migrateHasMap(has, cacheVersion);
        if (hadLegacyHas) TV.save("stremioHas", has);
        TV.save("stremioHasV", 11);
    }
    function persistCaches(includeImdb) {
        var k = Object.keys(has);
        if (k.length > 6000) k.sort(function (x, y) { return has[x][1] - has[y][1]; }).slice(0, k.length - 6000).forEach(function (x) { delete has[x]; });
        if (includeImdb) {
            var ik = Object.keys(imdbs);
            if (ik.length > 8000) ik.slice(0, ik.length - 8000).forEach(function (x) { delete imdbs[x]; });
        }
        if (!TV.idb || !TV.idb.set) {
            TV.save("stremioHas", has);
            if (includeImdb) TV.save("stremioImdb", imdbs);
            return Promise.resolve(false);
        }
        var snapHas = JSON.parse(JSON.stringify(has));
        var snapImdb = includeImdb ? JSON.parse(JSON.stringify(imdbs)) : null;
        var step = persistChain.then(function () {
            return TV.idb.set(HAS_IDB_KEY, { v: 11, data: snapHas }).then(function (r) {
                if (r === true) {
                    if (hadLegacyHas) { hadLegacyHas = false; if (TV.drop) TV.drop("stremioHas"); else TV.save("stremioHas", ""); }
                } else {
                    TV.save("stremioHas", snapHas);
                }
                if (!includeImdb) return r === true;
                return TV.idb.set(IMDB_IDB_KEY, { v: 1, data: snapImdb }).then(function (r2) {
                    if (r2 === true) {
                        if (hadLegacyImdb) { hadLegacyImdb = false; if (TV.drop) TV.drop("stremioImdb"); else TV.save("stremioImdb", ""); }
                    } else {
                        TV.save("stremioImdb", snapImdb);
                    }
                    return r === true && r2 === true;
                }, function () { TV.save("stremioImdb", snapImdb); return false; });
            }, function () {
                TV.save("stremioHas", snapHas);
                if (includeImdb) TV.save("stremioImdb", snapImdb);
                return false;
            });
        });
        persistChain = step.then(function () {}, function () {});
        return step;
    }
    // Early non-blocking IDB hydration: never blocks Home paint; newer in-memory writes and clearHas resets always win.
    if (TV.idb && TV.idb.get) {
        (function hydrateStremioCaches() {
            var startEpoch = hasResetEpoch;
            TV.idb.get(HAS_IDB_KEY).then(function (rec) {
                if (!rec || !rec.data || typeof rec.data !== "object") return;
                if (hasWipedAll || (hasResetEpoch !== startEpoch && hasResetMode === "all")) return;
                var loaded = migrateHasMap(rec.data, rec.v || 11);
                var hitsOnly = (hasResetEpoch !== startEpoch && hasResetMode === "misses");
                var mergedAny = false;
                Object.keys(loaded).forEach(function (k) {
                    var e = loaded[k];
                    if (!e || (hitsOnly && !e[0])) return;
                    if (!has[k] || (e[1] > (has[k][1] || 0))) { has[k] = e; mergedAny = true; }
                });
                if (mergedAny && TV.views && TV.views.home && TV.views.home.changed) TV.views.home.changed();
            }, function () {});
            TV.idb.get(IMDB_IDB_KEY).then(function (rec) {
                if (!rec || !rec.data || typeof rec.data !== "object") return;
                Object.keys(rec.data).forEach(function (k) {
                    if (!imdbs[k] && rec.data[k]) imdbs[k] = rec.data[k];
                });
            }, function () {});
        })();
    }
    var HAS_RETRY = 10 * 60000;   // fork: a check that failed (addon down, too many questions): asked again after 10 minutes if retries still fail
    var HAS_GAP = 350, hasGapTimer = null, retryQueue = [], retryTimer = null, hasGen = 0, clearListeners = [];   // fork: pace addon checks (2 at a time, 350 ms apart) and retry failed ones once the queue empties
    // fork: protect rate-limited addons (AIOStreams / ElfHosted / TorrentsDB / Comet / MediaFusion…) from background probe bursts
    var SHARED_GAP = 6000, sharedChain = Promise.resolve(), lastSharedAt = 0;
    var NATIVE_GAP = 3000, nativeChain = Promise.resolve(), lastNativeAt = 0, nativePartialCooldownUntil = 0, nativeHoldHost = "";
    var addonFails = {}, addonDownUntil = {}, addonParkCycles = {};
    var ADDON_DOWN_MS = 10 * 60000;
    function addonIsDown(url) {
        if (!url) return false;
        var until = addonDownUntil[url] || 0;
        if (until > Date.now()) return true;
        if (until) { delete addonDownUntil[url]; delete addonFails[url]; }
        return false;
    }
    function noteAddonOk(url) {
        if (!url) return;
        delete addonFails[url];
        delete addonDownUntil[url];
        delete addonParkCycles[url];
    }
    function noteAddonErr(url, isRateLimit) {
        if (!url || isRateLimit || (addonDownUntil[url] || 0) > Date.now()) return;
        addonFails[url] = (addonFails[url] || 0) + 1;
        if (addonFails[url] >= 3) {
            var cyc = (addonParkCycles[url] || 0) + 1;
            addonParkCycles[url] = cyc;
            var dur = cyc === 1 ? ADDON_DOWN_MS : cyc === 2 ? 30 * 60000 : 60 * 60000;
            addonDownUntil[url] = Date.now() + dur;
            TV.log("stremio: parking failing background addon for " + Math.round(dur / 60000) + "m: " + url);
        }
    }
    function isSharedProxyAddon(ad) {
        var u = String((ad && ad.url) || ""), n = String((ad && ad.m && ad.m.name) || "");
        return /elfhosted\.com|aiostreams|torrentsdb|mediafusion|comet|stremthru|jackettio/i.test(u + " " + n);
    }
    function isAioAddon(ad) {
        var u = String((ad && ad.url) || ""), n = String((ad && ad.m && ad.m.name) || "");
        return /aiostreams/i.test(u + " " + n);
    }
    // Utility / non-video / adult-anime addons that declare the "stream" resource but never provide general movie/series streams
    function isNonVideoAddon(ad) {
        var u = String((ad && ad.url) || ""), n = String((ad && ad.m && ad.m.name) || "");
        return /\b(local files|imdb ratings?|ratings?|watch ?next|watchhub|trakt|rpdb|mdblist|letterboxd|simkl|opensubtitles|subdl|subsource|hanime)\b|watch-next\.|watchhub\.strem\.io/i.test(u + " " + n);
    }
    // Regional-only addons: skip in background probing when the title's original language clearly doesn't match
    var REGIONAL_ADDONS = [
        { re: /\btollywood\b/i, lang: "te" },
        { re: /\bkollywood\b/i, lang: "ta" },
        { re: /\bmollywood\b/i, lang: "ml" },
        { re: /\bsandalwood\b/i, lang: "kn" },
        { re: /\bbollywood\b/i, lang: "hi" }
    ];
    function addonMatchesLang(ad, lang) {
        if (!lang) return true;
        var txt = String((ad && ad.url) || "") + " " + String((ad && ad.m && ad.m.name) || "");
        for (var i = 0; i < REGIONAL_ADDONS.length; i++) {
            if (REGIONAL_ADDONS[i].re.test(txt)) return lang === REGIONAL_ADDONS[i].lang;
        }
        return true;
    }
    function probeAddonsOf(rawList) {
        var video = (rawList || []).filter(function (x) { return !isNonVideoAddon(x); });
        // Probe direct addons first (e.g. Torrentio RD), then fall back to shared/proxy addons (e.g. AIOStreams | ElfHosted)
        // only when direct addons miss — never drop AIOStreams, and never probe utility-only addons.
        var direct = video.filter(function (x) { return !isSharedProxyAddon(x); });
        var shared = video.filter(function (x) { return isSharedProxyAddon(x); });
        return direct.concat(shared);
    }
    function isRateLimitText(t) { return /rate.?limit|too many requests|\b429\b/i.test(String(t || "")); }
    // Distinguish a true host-level soft-429 card from an aggregator (AIOStreams) reporting one rate-limited sub-addon
    function isSoftHostRateLimit(url, streams) {
        if (!Array.isArray(streams) || !streams.length) return false;
        // If the response contains any real stream, the host itself is healthy.
        if (streams.some(function (s) { return s && (s.url || s.infoHash); })) return false;
        var aio = isAioAddon({ url: url });
        return streams.some(function (s) {
            if (!s || s.url || s.infoHash) return false;
            var txt = textOf({ s: s });
            if (!isRateLimitText(txt)) return false;
            // On AIOStreams HTTP 200, ignore sub-addon rate-limit cards (e.g. MediaFusion/Comet/TorrentsDB);
            // real ElfHosted host rate limits return HTTP 429 or explicitly name AIOStreams/ElfHosted.
            return !aio || /aiostreams|elfhosted/i.test(txt);
        });
    }
    function paceShared(ad, fn, job) {
        var run = sharedChain.then(function () {
            if (job.expired || TV.vodBudget.wait(ad.url)) return { skipped: true };
            var wait = Math.max(0, lastSharedAt + SHARED_GAP - Date.now());
            return new Promise(function (resolve) { setTimeout(resolve, wait); }).then(function () {
                if (job.expired || TV.vodBudget.wait(ad.url)) return { skipped: true };
                return fn(function () { lastSharedAt = Date.now(); });
            });
        });
        // A timed-out provider must not keep the shared chain pending forever.
        run = Promise.race([run, job.stop]);
        sharedChain = run.then(function () {}, function () {});
        return run;
    }
    function paceNative(fn, job) {
        var gate = nativeChain.then(function () {
            if (job.expired) return false;
            var now = Date.now();
            var gapMs = (nativePartialCooldownUntil > now || nativeHoldMs() > 0) ? NATIVE_GAP : 1000;
            var wait = Math.max(0, lastNativeAt + gapMs - now);
            return new Promise(function (resolve) { setTimeout(resolve, wait); }).then(function () {
                if (job.expired) return false;
                lastNativeAt = Date.now();
                return true;
            });
        });
        gate = Promise.race([gate, job.stop.then(function () { return false; })]);
        nativeChain = gate.then(function () {}, function () {});
        return gate.then(function (ok) {
            if (!ok || job.expired) return { skipped: true };
            return Promise.race([fn(function () { lastNativeAt = Date.now(); }), job.stop]);
        });
    }
    function jitterNow(ttl) { return Date.now() - Math.round(Math.random() * ttl * 0.2); }   // fork: spread cache expiry so titles do not all expire in one burst
    var keepSoon = (TV.vodTimer || TV.debounce)(function () {
        // Never block the UI thread with synchronous JSON.stringify + localStorage disk flush while scrolling
        if (TV.waveMoving || (TV.keyAt && Date.now() - TV.keyAt < 3000)) { keepSoon(); return; }
        persistCaches(true);
    }, 3000);
    function hk(type, tmdbId) { return (type === "series" ? "s" : "m") + tmdbId; }
    /* A TMDB title's IMDb id (TMDB's external ids, kept) */
    function imdbOf(type, tmdbId, job, playback, strict) {
        var k = hk(type, tmdbId);
        if (imdbs[k]) return Promise.resolve(imdbs[k]);
        if (!TV.meta || !TV.meta.enabled()) return Promise.resolve("");
        return TV.meta.imdbIdOf(type, tmdbId, playback, strict).then(function (id) {
            if (job && job.expired) return "";
            // fork: TMDB often has no IMDb id for a small film (Indonesian ones): js/world.js finds it by name
            if (!id && TV.vodBudget.wait("https://api.themoviedb.org", playback)) return "";
            if (!id && TV.stremio.imdbFallback) return TV.stremio.imdbFallback(type, tmdbId, job).then(null, function () { return ""; });
            return id;
        }).then(function (id) {
            if (id && !(job && job.expired)) { imdbs[k] = id; keepSoon(); }
            return id || "";
        });
    }
    /* fork: a title TMDB has no IMDb id for, found in Stremio's Cinemeta by name (js/telugu.js, js/world.js imdbFallback).
       names: its names to try (English, original); year: its year (one off allowed); country: where it is from
       (/indonesia/i…). Cinemeta finds a film by its original name but answers with its English one ("Tumbal Proyek" ->
       "Project Sacrifice"): a hit of another name is taken when Cinemeta's page of it says the same year and country. */
    function foldT(t) { return String(t || "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9\uac00-\ud7a3\u0c00-\u0c7f\u0900-\u097f]+/g, ""); }
    function cinemetaFind(type, names, year, country, job) {
        if (TV.preconnect) TV.preconnect(CINEMETA);
        names = (names || []).filter(function (n, i, l) { return n && l.indexOf(n) === i; });
        var i = 0;
        function yearOf(m) { return parseInt(String(m.releaseInfo || m.year || ""), 10) || 0; }
        function near(m) { var y = yearOf(m); return !year || !y || Math.abs(y - year) <= 1; }
        function checkCountry(list, exactSet) {
            if ((job && job.expired) || !country || !list.length) return Promise.resolve("");
            var m = list.shift();
            var isExact = !!(exactSet && exactSet[m.id]);
            return TV.fetchJSON(CINEMETA + "/meta/" + type + "/" + m.id + ".json", { timeout: 12000, noProxy: true }).then(function (j) {
                if (job && job.expired) return "";
                var me = (j && j.meta) || {}, y = yearOf(me) || yearOf(m), cStr = String(me.country || "").trim();
                cacheMeta(m.id, me.name ? me : m);
                var countryOk = cStr ? country.test(cStr) : isExact;
                return countryOk && (!year || !y || Math.abs(y - year) <= 1) ? m.id : checkCountry(list, exactSet);
            }, function () { return isExact ? m.id : checkCountry(list, exactSet); });
        }
        function next() {
            if ((job && job.expired) || i >= names.length) return Promise.resolve("");
            var name = names[i++], want = foldT(name);
            return TV.fetchJSON(CINEMETA + "/catalog/" + type + "/top/search=" + encodeURIComponent(name) + ".json", { timeout: 12000, noProxy: true }).then(function (j) {
                if (job && job.expired) return "";
                var metas = ((j && j.metas) || []).filter(function (m) { return /^tt\d+$/.test(m.id || ""); });
                var nearMetas = metas.filter(near);
                var exactHits = nearMetas.filter(function (m) { return want && foldT(m.name) === want; });
                // When a target country is known (e.g. Indonesian), verify country on exact-name hits so same-name foreign/English films are rejected
                if (!country && exactHits.length) {
                    cacheMeta(exactHits[0].id, exactHits[0]);
                    return exactHits[0].id;
                }
                var exactSet = {};
                exactHits.forEach(function (m) { exactSet[m.id] = 1; });
                var cands = exactHits.concat(nearMetas.filter(function (m) { return !exactSet[m.id]; })).slice(0, 4);
                return checkCountry(cands, exactSet).then(function (id) { return id || next(); });
            }, next);
        }
        return next();
    }
    /* fork: the best copy your addons have ("4K · DV", "1080p", "WEB"), for the VOD tab (js/vodview.js) */
    function badgeOf(t) {
        var q = qualityOf(t), b = q === "2160p" ? "4K" : q === "1440p" ? "1440p" : q || "WEB";
        if (/\b(dolby ?vision|dovi|dv)\b/i.test(t)) b += " \u00b7 DV"; else if (/\bhdr(10\+?)?\b/i.test(t)) b += " \u00b7 HDR";
        return b;
    }
    function badgeRank(b) { return !b ? 0 : (/^4K/.test(b) ? 40 : /^1440p/.test(b) ? 30 : /^1080p/.test(b) ? 20 : /^720p/.test(b) ? 10 : 5) + (/DV/.test(b) ? 2 : /HDR/.test(b) ? 1 : 0); }
    function badge(type, tmdbId) { var e = has[hasK(type, tmdbId)]; return e && e[0] && e[3] || ""; }
    /* fork: the languages of a title's good streams ("TEL,TAM"), "" when not known */
    function langsOf(type, tmdbId) { var e = has[hasK(type, tmdbId)]; return e && e[0] && e[4] || ""; }
    function hasExpires(e) {
        if (!e[0] && e[2] === 1 && e[5]) return e[5];
        return e[1] + (e[0] ? HAS_OK : e[2] === 1 ? HAS_RETRY : HAS_NO);
    }
    var nativeRetryTimer = null, nativeRetryAt = 0;
    function wakeAtNativeRetry(at) {
        if (at <= Date.now() || (nativeRetryAt && at >= nativeRetryAt)) return;
        clearTimeout(nativeRetryTimer);
        nativeRetryAt = at;
        nativeRetryTimer = setTimeout(function () {
            nativeRetryTimer = null;
            nativeRetryAt = 0;
            if (Date.now() < at) { wakeAtNativeRetry(at); return; }
            told();
            var home = TV.views && TV.views.home;
            if (home && home.probed) home.probed();
        }, Math.min(at - Date.now(), 2147483647));
    }
    /* fork: VOD Diagnostics: the checks kept and under way; clearHas(): all asked again */
    function hasStats() {
        var now = Date.now(), ds = debridStatus(), natOn = hasNativeDebrid();
        var natProv = [];
        if (natOn && ds.rd) natProv.push("Real-Debrid");
        if (natOn && ds.tb) natProv.push("TorBox");
        var o = {
            yes: 0, no: 0, noImdb: 0, failed: 0,
            queue: hasQueue.length + deepQueue.length + slowQueue.length + retryQueue.length, running: hasRunning + deepRunning + slowRunning, timeouts: hasTimeouts,
            addons: [], down: [], native: natOn, nativeProviders: natProv,
            nativeHoldMs: Math.max(nativeHoldMs(), nativePartialCooldownUntil > now ? nativePartialCooldownUntil - now : 0),
            nativeHoldHost: nativePartialCooldownUntil > now ? nativeHoldHost : "",
            streamAddons: 0
        };
        var a = account(), rawA = ((a && a.addons) || []).filter(function (ad) { return gives(ad, "stream", "movie", "") || gives(ad, "stream", "series", ""); });
        var probeA = probeAddonsOf(rawA);
        o.streamAddons = probeA.length;
        probeA.forEach(function (ad) {
            var nm = (ad.m && ad.m.name) || ad.url;
            if (addonIsDown(ad.url)) o.down.push(nm);
            else o.addons.push(nm);
        });
        Object.keys(has).forEach(function (k) {
            var e = has[k];
            if (now >= hasExpires(e)) return;
            if (e[0]) o.yes++; else if (e[2] === 1) o.failed++; else if (e[2] === 2) o.noImdb++; else o.no++;
        });
        return o;
    }
    function onClear(fn) { if (typeof fn === "function") clearListeners.push(fn); }
    function clearHas(keepHits) {
        providerBlocks = {};
        hasGen++;
        hasResetEpoch++;
        if (!keepHits) hasWipedAll = true;
        hasResetMode = keepHits ? "misses" : "all";
        statusOf = null;                       // a key or a switch changed: Android is asked again
        if (keepHits) {
            var kept = {};
            Object.keys(has).forEach(function (k) {
                if (has[k] && has[k][0]) kept[k] = has[k];
            });
            has = kept;
        } else {
            has = {};
        }
        cache = {}; inflightVersions = {};
        hasQueue = []; deepQueue = []; slowQueue = []; hasWaiting = {}; retryQueue = []; staleTried = {};
        syncCatalog(true);
        failedDebrid = {}; failedHashes = {}; resolvedDebrid = {}; resolvingDebrid = {};
        addonFails = {}; addonDownUntil = {}; addonParkCycles = {};
        hasTimeouts = 0; nativePartialCooldownUntil = 0; nativeHoldHost = "";
        clearTimeout(retryTimer); retryTimer = null;
        clearTimeout(hasPlayTimer); hasPlayTimer = null;
        clearTimeout(hasGapTimer); hasGapTimer = null;
        clearTimeout(nativeRetryTimer); nativeRetryTimer = null; nativeRetryAt = 0;
        persistCaches(false);
        if (TV.vodTrace) TV.vodTrace("CLEAR_HAS", keepHits ? "misses wiped (kept=" + Object.keys(has).length + ")" : "cache wiped by clearHas");
        clearListeners.forEach(function (fn) { try { fn(); } catch (e) {} });
        var home = TV.views && TV.views.home;
        if (home && home.changed) home.changed();
        told();
    }
    function clearMisses() { clearHas(true); }
    /* true / false when known lately, null when not asked yet */
    /* fork: series (and Indonesian movies in js/world.js) allow 720p / WEB-DL; kept apart from the 1080p/4K-only cache */
    function low(type, tmdbId, imdb) { return type === "series" || !!(TV.stremio && TV.stremio.allow720 && TV.stremio.allow720(hk(type, tmdbId), imdb)); }
    /* fork: the TMDB keys ("m123") an IMDb id was found for (js/world.js allow720 knows titles by TMDB id) */
    function keysOfImdb(imdb) { var out = []; if (imdb) Object.keys(imdbs).forEach(function (k) { if (imdbs[k] === imdb) out.push(k); }); return out; }
    function hasK(type, tmdbId) { return hk(type, tmdbId) + (low(type, tmdbId) ? "~720" : ""); }
    function mobileUi() { return typeof document !== "undefined" && !!(document.body && document.body.classList.contains("is-mobile")); }
    /* fork (phones): a title that played stays on Home for up to 4 days past its 3-day check while it is checked again
       quietly, behind every new title; a failed recheck keeps it and tries again after 30 minutes. */
    var STALE_GRACE = 4 * 86400000, STALE_RETRY = 30 * 60000, staleTried = {}, staleKick = null;
    function recheckStale(type, tmdbId) {
        var k = hk(type, tmdbId), now = Date.now();
        if (hasWaiting[k] || (staleTried[k] && now - staleTried[k] < STALE_RETRY)) return;
        staleTried[k] = now;
        hasWaiting[k] = [];
        hasQueue.push({ k: k, type: type === "series" ? "series" : "movie", id: tmdbId, imdb: "", stale: true });
        if (!staleKick) staleKick = setTimeout(function () { staleKick = null; pumpHas(); }, 0);
    }
    // Read-only availability for recommendation backfill. Never starts a stale refresh.
    function confirmedHas(type, tmdbId) {
        var e = has[hasK(type, tmdbId)];
        return !!(e && e[0] && Date.now() < hasExpires(e));
    }
    function newSeason(type, tmdbId) {
        var n = type === "series" && TV.stremio && TV.stremio.newSeasonOf ? +TV.stremio.newSeasonOf(tmdbId) || 0 : 0;
        return n > 1 ? n : 0;
    }
    function knownHas(type, tmdbId) {
        var e = has[hasK(type, tmdbId)];
        if (!e) return null;
        if (!e[0] && !e[2] && (e[6] || 0) < newSeason(type, tmdbId)) return null;     // a "no" from before the new season
        if (Date.now() >= hasExpires(e)) {
            if (e[0] && mobileUi() && Date.now() < hasExpires(e) + STALE_GRACE && account()) { recheckStale(type, tmdbId); return true; }
            return null;
        }
        if (!e[0] && e[5]) wakeAtNativeRetry(e[5]);
        return !!e[0];
    }
    /* fork: Torrentio-style indexes the on-device scraper (Scraper.java scrapeIndex) asks by IMDb id, with no debrid key
       (the key stays on the device; RD/TorBox resolve there). Kept here so an OTA can add, drop or reconfigure one
       (e.g. a Torrentio "providers=…|qualityfilter=…" path) without a new APK. APKs before 1.4.17.215 lack the bridge. */
    var NATIVE_INDEXES = [
        { name: "Torrentio", url: "https://torrentio.strem.fun" },
        // Comet with no settings in its address gives torrents by hash (P2P). ElfHosted's Comet gives debrid links only. Play / Versions only.
        { name: "Comet", url: "https://comet.feels.legal", bg: false },
        { name: "TorrentsDB", url: "https://torrentsdb.com", bg: false },   // rate-limits hard: Play / Versions only
        { name: "Torz", url: "https://stremthru.elfhosted.com/stremio/torz/eyJzdG9yZXMiOlt7ImMiOiJwMnAiLCJ0IjoiIn1dfQ==", bg: false }
    ];
    // The public MediaFusion instance disables P2P. The native resolver needs infoHash,
    // so only ask a user-supplied hash index. Never provision a remote debrid account.
    function mfIndex(value) {
        var m = /^https:\/\/([a-z0-9.-]+)(?::\d{1,5})?\/(?:[a-z0-9_.~%=-]+\/)*manifest\.json$/i.exec(value);
        return m && !/^mediafusion\.elfhosted\.com\.?$/i.test(m[1]) && !/\/\.\.?\//.test(value)
            ? value.replace(/\/manifest\.json$/i, "") : "";
    }
    function syncNativeIndexes(value) {
        var b = global.APLAndroid, url = mfIndex(value), indexes = NATIVE_INDEXES.slice();
        if (!TV.ANDROID || !b || !b.setScraperIndexes || (value && !url)) return false;
        if (url) indexes.push({ name: "MediaFusion", url: url, bg: false });
        try { b.setScraperIndexes(JSON.stringify(indexes)); return true; } catch (e) { return false; }
    }
    function setMediaFusion(value) {
        if (!syncNativeIndexes(value)) return false;
        TV.save("mfIndex", value);
        cache = {};
        return true;
    }
    if (!syncNativeIndexes(TV.load("mfIndex", "")) && TV.ANDROID) syncNativeIndexes("");
    var NATIVE_SCRAPER_HOSTS = ["https://api.knaben.org", "https://eztvx.to"].concat(
        NATIVE_INDEXES.filter(function (x) { return x.bg !== false; }).map(function (x) { return x.url; })
    );
    function nativeHoldMs() {
        var longest = 0;
        NATIVE_SCRAPER_HOSTS.forEach(function (url) { longest = Math.max(longest, TV.vodBudget.wait(url)); });
        return longest;
    }
    /* background: the Home check (js/stremio.js checkHas) only needs one cached 1080p+ hit, so APKs from 1.4.17.208 return
       the moment one is confirmed (Scraper.java); Play / Versions (streams()) still wait for every scraper. Older APKs have
       only the 7-argument method: the 8-argument call throws "Method not found" there, and the 7-argument one is used. */
    var nativeBgOk = true;
    function nativeScrape(type, imdb, info, season, ep, timeout, background) {
        var bridge = global.APLAndroid;
        return auraCall(function (reqId) {
            noteIndex();
            var title = scrapeTitleOf(info), year = (info && info.year) || 0;
            if (bridge.scrapeWithStatusAsync) {
                if (background && nativeBgOk) {
                    try { bridge.scrapeWithStatusAsync(reqId, type, imdb, title, year, season, ep, true); return; } catch (e) { nativeBgOk = false; }
                }
                bridge.scrapeWithStatusAsync(reqId, type, imdb, title, year, season, ep);
            }
            else bridge.scrapeAsync(reqId, type, imdb, title, year, season, ep);
        }, timeout).then(function (raw) {
            // Older installed APKs can return an ambiguous empty array during a cooldown.
            if (Array.isArray(raw)) return { streams: raw, incomplete: !raw.length, retryAt: 0 };
            if (!raw || !Array.isArray(raw.streams)) return { streams: [], incomplete: true, retryAt: 0 };
            var retryAt = Number(raw.retryAt) || 0;
            return { streams: raw.streams, incomplete: !!raw.incomplete, retryAt: isFinite(retryAt) ? retryAt : 0, holdHost: raw.holdHost || "" };
        });
    }
    /* Asks the addons, in their order, until one gives a stream that plays here (a series: its first episode) */
    function checkHas(type, tmdbId, imdbKnown, job) {
        // A season page can arrive while S01E01 is in flight. Pick the target on the first
        // miss, then hold it across providers so a late update cannot be marked checked.
        var targetSeason = job.prior ? job.prior.targetSeason : null;
        var checkedSeason = job.prior && job.prior.checkedSeason || 0;
        function seasonToCheck() {
            if (targetSeason === null) targetSeason = newSeason(type, tmdbId);
            return targetSeason;
        }
        var a = account();
        if (!a) return Promise.resolve(false);
        return engine(false).then(function () { return job.expired ? "" : imdbKnown || imdbOf(type, tmdbId, job, false, true).then(null, function () { return null; }); }).then(function (imdb) {
            if (job.expired) return false;
            if (imdb === null && jobInterrupted(job)) return { v: false, requeue: true };
            // TMDB did not answer (no network, 429, timeout): asked again soon, never saved as "no IMDb id"
            if (imdb === null) {
                var tw = TV.vodBudget.wait("https://api.themoviedb.org");
                return { v: false, failed: true, rateLimited: !!tw, deferred: true, retryAt: Date.now() + (tw || 60000) };
            }
            if (!imdb && TV.vodBudget.wait("https://api.themoviedb.org")) return { v: false, failed: true, rateLimited: true };
            if (!imdb) return { v: false, noImdb: true };   // fork: kept apart (VOD Diagnostics)
            var id = type === "series" ? imdb + ":1:1" : imdb, rawList = (a.addons || []).filter(function (x) { return gives(x, "stream", type, id); });
            var titleInfo = lookupTitle(type, tmdbId, imdb), deferred = false, retryAt = 0;
            // fork: exclude non-video utility addons (Local Files, IMDb Ratings, Watch Next…) while keeping all real video addons
            var baseList = job.pass ? discoveryAddons(rawList) : probeAddonsOf(rawList);
            var langList = baseList.filter(function (x) { return addonMatchesLang(x, titleInfo && titleInfo.lang); });
            if (langList.length) baseList = langList;
            var liveList = [], downRetryAt = 0;
            baseList.forEach(function (x) {
                if (addonIsDown(x.url)) {
                    var u0 = addonDownUntil[x.url] || 0;
                    if (u0 > Date.now() && (!downRetryAt || u0 < downRetryAt)) downRetryAt = u0;
                } else {
                    liveList.push(x);
                }
            });
            var skippedDown = liveList.length < baseList.length;
            var list = liveList;
            var failed = false, nativeFailed = false, rateLimited = false, ranAioOk = false, best = "", langs = [], ok720 = low(type, tmdbId, imdb);   // fork: an addon that did not answer: kept pending until recovery
            function noteRetry(at) {
                if (at > Date.now() && (!retryAt || at < retryAt)) retryAt = at;
            }
            // Keep callbacks and season evidence through direct, native and paced fallback checks.
            var directList = list.filter(function (ad) { return !isSharedProxyAddon(ad); });
            var sharedList = list.filter(function (ad) { return isSharedProxyAddon(ad); });
            var pass = job.pass === "slow" ? "slow" : job.pass === "deep" ? "deep"
                : job.pass === "fast" && directList.length && (sharedList.length || hasNativeDebrid()) ? "fast" : "full";
            if (job.prior) {
                nativeFailed = !!job.prior.nativeFailed;
                if (job.prior.failed) failed = true;
                if (job.prior.rateLimited) rateLimited = true;
                if (job.prior.deferred) deferred = true;
                if (job.prior.retryAt) noteRetry(job.prior.retryAt);
            }
            function remMs(cap) {
                if (!job.deadline) return cap;
                return Math.max(2000, Math.min(cap, job.deadline - Date.now() - 2500));
            }
            function scanStreams(listStreams, srcUrl) {
                var ok = false;
                (listStreams || []).forEach(function (st) {
                    var x = { s: st };
                    if (!linkOf(a, st)) return;
                    if (!goodQ(x, ok720)) return;
                    if (!matchesTitle(x, type, titleInfo)) return;
                    ok = true;
                    var b = badgeOf(textOf(x));
                    languagesOf(audioTextOf(textOf(x))).forEach(function (l) { if (langs.indexOf(l) < 0) langs.push(l); });
                    if (badgeRank(b) > badgeRank(best)) best = b;
                });
                return { ok: ok, rl: !ok && isSoftHostRateLimit(srcUrl || "", listStreams) };
            }
            function probeOneAddon(ad, timeoutMs, season) {
                if (job.expired) return Promise.resolve(false);
                var episode = season ? imdb + ":" + season + ":1" : id;
                var shared = isSharedProxyAddon(ad);
                var adWait = TV.vodBudget.wait(ad.url);
                if (adWait) { rateLimited = true; failed = true; deferred = true; noteRetry(Date.now() + adWait); return Promise.resolve(false); }
                function req(onSend) {
                    return getJSON(ad.url + "/stream/" + type + "/" + pathId(episode) + ".json", remMs(timeoutMs), false, job, onSend);
                }
                return (shared ? paceShared(ad, req, job) : req()).then(function (r) {
                    if (job.expired) return false;
                    if (jobInterrupted(job)) { job.interrupted = true; return false; }
                    if (r && r.skipped) { rateLimited = true; failed = true; deferred = true; noteRetry(Date.now() + (TV.vodBudget.wait(ad.url) || HAS_RETRY)); return false; }
                    var res = scanStreams(r && r.streams, ad.url);
                    if (res.rl) {
                        if (!TV.vodBudget.wait(ad.url)) TV.vodBudget.note(ad.url, { status: 429 });
                        if (!res.ok) { rateLimited = true; failed = true; deferred = true; noteRetry(Date.now() + (TV.vodBudget.wait(ad.url) || HAS_RETRY)); }
                        TV.log("stremio: provider cooling down");
                    } else if (r && Array.isArray(r.streams) && !r.limited) {
                        noteAddonOk(ad.url);
                        if (season) checkedSeason = season;
                        if (!res.ok && !season && seasonToCheck() && gives(ad, "stream", type, imdb + ":" + targetSeason + ":1")) {
                            if (job.deadline && job.deadline - Date.now() < 4000) {
                                failed = true; deferred = true; noteRetry(Date.now() + HAS_RETRY);
                                return false;
                            }
                            return probeOneAddon(ad, timeoutMs, targetSeason);
                        }
                        if (isAioAddon(ad)) ranAioOk = true;
                    } else if (!res.ok && seasonToCheck()) {
                        failed = true; deferred = true; noteRetry(Date.now() + HAS_RETRY);
                    }
                    return res.ok;
                }, function (e) {
                    if (jobInterrupted(job)) {
                        job.interrupted = true;
                        return false;
                    }
                    var rlErr = !!(TV.vodBudget.wait(ad.url) || isRateLimitText(e && e.message));
                    if (rlErr) {
                        if (!TV.vodBudget.wait(ad.url)) TV.vodBudget.note(ad.url, { status: 429 });
                        rateLimited = true;
                        deferred = true;
                        noteRetry(Date.now() + (TV.vodBudget.wait(ad.url) || HAS_RETRY));
                        TV.log("stremio: provider cooling down");
                    } else {
                        noteAddonErr(ad.url, false);
                        if (addonDownUntil[ad.url]) { deferred = true; noteRetry(addonDownUntil[ad.url]); }
                    }
                    failed = true;
                    return false;
                });
            }
            // Tier 1 + 2: the primary direct addon (#1, e.g. Torrentio RD) first so hits finish in 1 request with zero extra
            // traffic, then the other direct addons in parallel (10s timeout) instead of stacking serially.
            function runDirect() {
                if (job.expired || !directList.length) return Promise.resolve(false);
                return probeOneAddon(directList[0], 15000).then(function (ok) {
                    if (ok || job.expired || directList.length <= 1) return ok;
                    return Promise.all(directList.slice(1).map(function (ad) { return probeOneAddon(ad, 10000); })).then(function (arr) { return arr.some(Boolean); });
                });
            }
            // Tier 3: shared/proxy addons (AIOStreams | ElfHosted…), one after another, paced by paceShared
            function runShared() {
                var si = 0;
                function nextShared() {
                    if (job.expired || si >= sharedList.length) return Promise.resolve(false);
                    var firstAsk = si === 0 && !directList.length;
                    if (!firstAsk && job.deadline && job.deadline - Date.now() < 4000) {
                        failed = true; deferred = true; noteRetry(Date.now() + HAS_RETRY);
                        return Promise.resolve(false);
                    }
                    return probeOneAddon(sharedList[si++], firstAsk ? 15000 : 12000).then(function (ok3) { return ok3 || nextShared(); });
                }
                return nextShared();
            }
            // season: a series is asked by its first episode; an old show with a new season (js/homevod.js) by that one's too,
            // as a ten-year-old first season is often no longer kept by the debrid service
            function runNative(season) {
                if (job.expired || !hasNativeDebrid()) return Promise.resolve(false);
                if (job.deadline && job.deadline - Date.now() < 3500) {
                    nativeFailed = true; deferred = true; noteRetry(Date.now() + HAS_RETRY);
                    return Promise.resolve(false);
                }
                return paceNative(function (onSend) {
                    return sendRequest(null, false, job, function () {
                        var hold = nativeHoldMs();
                        if (hold) return Promise.resolve({ streams: [], incomplete: true, retryAt: Date.now() + hold });
                        onSend();
                        var n = type === "series" ? 1 : 0;
                        return nativeScrape(type, imdb, titleInfo, season || n, n, remMs(12000), true);
                    });
                }, job).then(function (result) {
                    if (job.expired) return false;
                    var ok = scanStreams(result && result.streams).ok;
                    if (ok) return true;
                    if (jobInterrupted(job)) { job.interrupted = true; return false; }
                    if (result && result.skipped) {
                        nativeFailed = true; deferred = true; noteRetry(Date.now() + HAS_RETRY);
                        return false;
                    }
                    if (result && result.incomplete) {
                        nativeFailed = true;
                        deferred = true;
                        var rAt = result.retryAt > Date.now() ? result.retryAt : Date.now() + HAS_RETRY;
                        noteRetry(rAt);
                        if (result.retryAt > Date.now()) {
                            if (result.retryAt >= nativePartialCooldownUntil) {
                                nativePartialCooldownUntil = result.retryAt;
                                if (result.holdHost) nativeHoldHost = result.holdHost;
                            }
                        }
                        return false;
                    }
                    if (season) checkedSeason = season;
                    return !season && seasonToCheck() ? runNative(targetSeason) : false;
                }, function () {
                    if (jobInterrupted(job)) { job.interrupted = true; return false; }
                    nativeFailed = true;
                    return false;
                });
            }
            // Deep pass: run fast on-device scrapers (~0.8s, zero ElfHosted load) BEFORE paced shared/proxy addons
            // (AIOStreams ~7.3s + 6s gap). Shared addons still run as fallback whenever native scrapers miss.
            var triedNative = false;
            function runDeep() {
                if (job.expired) return Promise.resolve(false);
                if (!hasNativeDebrid()) return runShared();
                triedNative = true;
                return runNative().then(function (ok) {
                    if (ok || job.expired || job.interrupted || !sharedList.length || job.pass) return ok;
                    return runShared();
                });
            }
            function next() {
                if (job.expired) return Promise.resolve(false);
                if (pass === "fast") return runDirect();
                if (pass === "slow") return runShared();
                if (pass === "deep") return runDeep();
                return runDirect().then(function (ok) { return ok || job.expired || job.interrupted ? ok : runDeep(); });
            }
            return next().then(function (v) {
                if (!v && (job.interrupted || jobInterrupted(job))) return { v: false, requeue: true };
                var slow = pass !== "fast" && pass !== "slow" && job.pass && triedNative && sharedList.length;
                if (!v && !job.expired && (pass === "fast" || slow)) {
                    return { v: false, nextPass: slow ? "slow" : "deep", imdb: imdb, targetSeason: targetSeason,
                        checkedSeason: checkedSeason, failed: failed, nativeFailed: nativeFailed, rateLimited: rateLimited,
                        deferred: deferred, retryAt: retryAt };
                }
                if (!v && nativeFailed && !ranAioOk) failed = true;
                // Never save a 24-hour "no good stream" miss when any eligible video addon failed or was parked/cooling down.
                if (!v && (skippedDown || (seasonToCheck() && !checkedSeason))) {
                    failed = true;
                    deferred = true;
                    noteRetry(downRetryAt || (Date.now() + HAS_RETRY));
                }
                return { v: v, failed: failed, rateLimited: rateLimited, deferred: deferred, retryAt: retryAt, best: best, langs: langs.join(",") };
            });
        }).then(function (r) {
            if (job.expired || (job.gen !== undefined && job.gen !== hasGen)) return false;
            if (r && (r.nextPass || r.requeue)) return r;
            var v = r === false ? false : r.v, isFail = !v && r && r.failed;
            // Failed native checks may carry an absolute retry time in slot 5.
            if (!isFail || knownHas(type, tmdbId) !== true) {
                var entry = v ? [1, jitterNow(HAS_OK), 0, r.best || "", r.langs || ""]
                    : [0, isFail ? Date.now() : jitterNow(HAS_NO), isFail ? 1 : r && r.noImdb ? 2 : 0];
                if (isFail && r.retryAt > Date.now()) {
                    entry[5] = r.retryAt;
                    wakeAtNativeRetry(r.retryAt);
                }
                if (!v && checkedSeason) entry[6] = checkedSeason;
                has[hasK(type, tmdbId)] = entry;
                keepSoon();
            }
            return { v: v, failed: !!isFail, rateLimited: !!(r && r.rateLimited), deferred: !!(r && r.deferred) };
        });
    }
    var hasTimeouts = 0;
    function boundedCheck(j, limitRequests, fast) {
        var myGen = hasGen, cancel, job = { expired: false, limitRequests: limitRequests, fast: !!fast, gen: myGen, hiddenEpoch: hiddenEpoch, deadline: Date.now() + 45000,
            pass: j.pass || "fast", prior: j.prior || null };
        job.stop = new Promise(function (resolve) { cancel = resolve; });
        return new Promise(function (resolve) {
            var timer = setTimeout(function () { fail(true); }, 45000);
            function finish(result) {
                if (job.expired) return;
                job.expired = true;
                clearTimeout(timer);
                cancel({ skipped: true });
                resolve(result);
            }
            function fail(timeout) {
                if (job.expired) return;
                if (jobInterrupted(job)) {
                    finish({ v: false, requeue: true, timedOut: timeout });
                    return;
                }
                if (timeout) hasTimeouts++;
                finish({ v: false, failed: true, timedOut: timeout });
                // A late reply or pre-clear job cannot write a cache entry or schedule another provider.
                if (myGen === hasGen && knownHas(j.type, j.id) !== true) {
                    var at = Date.now() + HAS_RETRY;
                    has[hasK(j.type, j.id)] = [0, Date.now(), 1, undefined, undefined, at];
                    wakeAtNativeRetry(at);
                    keepSoon();
                }
            }
            Promise.resolve().then(function () {
                return checkHas(j.type, j.id, j.imdb, job);
            }).then(finish, function () { fail(false); });
        });
    }
    function scheduleRetries() {
        if (hasRunning || deepRunning || slowRunning || hasQueue.length || deepQueue.length || slowQueue.length || !retryQueue.length || retryTimer) return;
        retryTimer = setTimeout(function () {
            retryTimer = null;
            if (!retryQueue.length) return;
            var batch = retryQueue.splice(0, retryQueue.length);
            batch.forEach(function (j) {
                var k = j.k;
                if (hasWaiting[k]) return;
                hasWaiting[k] = j.cbs || [];
                hasQueue.push(j);
            });
            pumpHas();
        }, 8000);
    }
    var hasPlayTimer = null, nextMobileJobAt = 0, interactiveStreams = 0, failedDebrid = {}, failedHashes = {};
    var FAILED_DEBRID_TTL = 10 * 60 * 1000;
    var lastPumpSkip = "", lastPumpSkipAt = 0;
    function traceSkip(reason, extra) {
        if (!TV.vodTrace) return;
        var now = Date.now();
        if (reason !== lastPumpSkip || now - lastPumpSkipAt > 15000) {
            lastPumpSkip = reason; lastPumpSkipAt = now;
            TV.vodTrace("PUMP_WAIT", "reason=" + reason + " q=" + hasQueue.length + "/" + deepQueue.length + "/" + slowQueue.length + "/" + retryQueue.length + " run=" + hasRunning + "/" + deepRunning + "/" + slowRunning + (extra ? " " + extra : ""));
        }
    }
    function onVisibilityChange() {
        var hid = typeof document !== "undefined" && !!document.hidden;
        if (TV.vodTrace) TV.vodTrace("VIS", "hidden=" + hid + " catalog=" + catalogActive() + " q=" + hasQueue.length + "/" + deepQueue.length + "/" + slowQueue.length + " run=" + hasRunning + "/" + deepRunning + "/" + slowRunning);
        if (hid) {
            if (!catalogActive()) hiddenEpoch++;
        } else {
            if (hasPlayTimer) { clearTimeout(hasPlayTimer); hasPlayTimer = null; }
            if (hasGapTimer) { clearTimeout(hasGapTimer); hasGapTimer = null; }
            if (hasQueue.length || deepQueue.length || slowQueue.length) pumpHas();
            else scheduleRetries();
        }
    }
    if (typeof document !== "undefined" && document.addEventListener) {
        document.addEventListener("visibilitychange", onVisibilityChange);
    }
    if (typeof setInterval === "function") setInterval(function () {
        if (!TV.vodTrace || !account()) return;
        var st = hasStats();
        if (!st.queue && !st.running && !st.failed && !st.nativeHoldMs) return;
        var holds = (TV.vodBudget && TV.vodBudget.activeHolds ? TV.vodBudget.activeHolds() : []).map(function (h) { return h.host + ":" + Math.round(h.ms / 1000) + "s"; });
        if (st.nativeHoldMs > 0) holds.push((st.nativeHoldHost || "native") + ":" + Math.round(st.nativeHoldMs / 1000) + "s");
        TV.vodTrace("HEARTBEAT", "hidden=" + (typeof document !== "undefined" && !!document.hidden) + " wifi=" + (TV.isWifi ? !!TV.isWifi() : true) +
            " run=" + hasRunning + "/" + deepRunning + "/" + slowRunning + " q=" + hasQueue.length + "/" + deepQueue.length + "/" + slowQueue.length + "/" + retryQueue.length +
            " yes=" + st.yes + " no=" + st.no + " noImdb=" + st.noImdb + " fail=" + st.failed + " to=" + st.timeouts +
            (holds.length ? " holds=" + holds.join(",") : ""));
    }, 30000);
    /* fork (phones): a backlog of CATALOG_MIN+ new titles (a first scan, a big refresh) shows "Updating catalog…" and
       runs as a foreground service (CatalogService.java), so the scan finishes when you leave the app; off once only
       quiet rechecks are left, or when Wi-Fi is lost. Started only while the app is on screen (Android's rule). */
    var catalogOn = false, catalogSaid = 0, catalogStartedAt = 0, catalogConfirmed = false, CATALOG_MIN = 20;
    var hiddenEpoch = 0;
    function jobInterrupted(job) { return !!(job && (job.interrupted || (job.hiddenEpoch !== undefined && job.hiddenEpoch !== hiddenEpoch))); }
    function catalogActive() {
        if (!catalogOn) return false;
        var br = global.APLAndroid;
        if (br && br.isCatalogScanRunning) {
            var running = false;
            try { running = !!br.isCatalogScanRunning(); } catch (e) {}
            if (running) { catalogConfirmed = true; return true; }
            if (!catalogConfirmed && Date.now() - catalogStartedAt < 5000) return true;
            catalogOn = false;
            catalogConfirmed = false;
            if (typeof document !== "undefined" && document.hidden) hiddenEpoch++;
            if (TV.vodTrace) TV.vodTrace("CATALOG", "stopped-native");
            return false;
        }
        // Older APK without isCatalogScanRunning: assume capped after 29m (CatalogService.MAX_MS = 30m)
        if (Date.now() - catalogStartedAt >= 29 * 60000) {
            catalogOn = false;
            if (typeof document !== "undefined" && document.hidden) hiddenEpoch++;
            return false;
        }
        return true;
    }
    function isHiddenPaused() {
        return typeof document !== "undefined" && !!document.hidden && !catalogActive();
    }
    function freshWaiting() {
        var n = 0;
        function count(j) { if (!j.stale) n++; }
        hasQueue.forEach(count);
        deepQueue.forEach(count);
        slowQueue.forEach(count);
        return n;
    }
    function syncCatalog(stop) {
        var br = global.APLAndroid;
        if (!br || !br.catalogScan) return;
        if (catalogOn && !stop) catalogActive();
        var n = stop ? 0 : freshWaiting();
        if (!catalogOn) {
            if (n < CATALOG_MIN || !mobileUi() || (typeof document !== "undefined" && document.hidden)) return;
            catalogOn = true; catalogSaid = 0; catalogStartedAt = Date.now(); catalogConfirmed = false;
            if (TV.vodTrace) TV.vodTrace("CATALOG", "on left=" + n);
        }
        if (!n) {
            catalogOn = false; catalogStartedAt = 0; catalogConfirmed = false;
            if (TV.vodTrace) TV.vodTrace("CATALOG", "off");
            try { br.catalogScan(false, 0, "", ""); } catch (e) {}
            return;
        }
        var now = Date.now();
        if (catalogSaid && now - catalogSaid < 15000) return;
        catalogSaid = now;
        try { br.catalogScan(true, n, T("Updating catalog…"), T("{n} titles left to check", { n: n })); } catch (e) {}
    }
    function discoveryBusy() {
        var p = TV.player, state = p && p.state && p.state();
        var detail = TV.detail && TV.detail.isOpen && TV.detail.isOpen();
        return interactiveStreams > 0 || (p && p.isBuffering && p.isBuffering()) ||
            state === "OPENING" || state === "BUFFERING" || state === "LOADING" ||
            TV.waveMoving || (TV.keyAt && Date.now() - TV.keyAt < (detail ? 5000 : 2000));
    }
    function pumpHas() {
        if (hasGapTimer) return;
        if (!hasQueue.length && !deepQueue.length && !slowQueue.length) { scheduleRetries(); return; }
        if (isHiddenPaused()) {
            traceSkip("hidden");
            return;
        }
        var wakeDelay = TV.wakeDelay && TV.wakeDelay();
        if (wakeDelay) {
            if (!hasPlayTimer) hasPlayTimer = setTimeout(function () { hasPlayTimer = null; pumpHas(); }, wakeDelay);
            return;
        }
        // Background VOD probing only runs on Wi-Fi / unmetered networks (explicit movie/Live TV playback still works on mobile data)
        if (TV.isWifi && !TV.isWifi()) {
            // hidden: Android 15+ blocks a backgrounded app's network (no foreground service), so this is usually that
            traceSkip(typeof document !== "undefined" && document.hidden ? "noNetBg" : "noWifi");
            if (catalogOn) syncCatalog(true);
            if (!hasPlayTimer) {
                hasPlayTimer = setTimeout(function () { hasPlayTimer = null; pumpHas(); }, 15000);
            }
            return;
        }
        var isMob = typeof document !== "undefined" && !!(document.body && document.body.classList.contains("is-mobile"));
        if (discoveryBusy()) {
            traceSkip("busy");
            if (!hasPlayTimer) hasPlayTimer = setTimeout(function () { hasPlayTimer = null; pumpHas(); }, 1000);
            return;
        }
        // Mobile uses a persisted rolling allowance in addition to the concurrency limit.
        // Keep maxRun=1 when only shared-proxy addons or native scrapers are used so jobs never starve behind serialized chains.
        var acc0 = account(), allA0 = (acc0 && acc0.addons) || [];
        var probeA0 = discoveryAddons(allA0.filter(function (ad) { return gives(ad, "stream", "movie", "") || gives(ad, "stream", "series", ""); }));
        var hasDirectA0 = probeA0.some(function (ad) { return !isSharedProxyAddon(ad); });
        var nativeOnlyFast = !probeA0.length && hasNativeDebrid() && nativePartialCooldownUntil <= Date.now() && !nativeHoldMs();
        var maxRun = ((isMob && hasDirectA0) || nativeOnlyFast) ? 2 : 1;
        var gap = isMob ? 250 : HAS_GAP;
        // A shared provider may be sleeping for six seconds. Give it a separate
        // slot so neither that wait nor a parked index stalls the other providers.
        syncCatalog();
        var lanes = [], queue;
        if (slowQueue.length && !slowRunning) lanes.push(slowQueue);
        if (hasQueue.length && hasRunning < maxRun) lanes.push(hasQueue);
        if (deepQueue.length && !deepRunning) lanes.push(deepQueue);
        if (!lanes.length) { scheduleRetries(); return; }
        // When every job needs the same capped index, avoid scanning the entire
        // catalog on every timer tick. Shared-only work is independent.
        var indexWait = indexDelay(), allNeedIndex = !hasDirectA0 && hasNativeDebrid();
        var pickIdx = -1, pickHostUrl = "", minDelay = Infinity;
        function eligibleOf(item) {
            var info = lookupTitle(item.type, item.id, item.imdb);
            var list = discoveryAddons(allA0.filter(function (ad) { return gives(ad, "stream", item.type, item.imdb || ""); }));
            var langList = list.filter(function (ad) { return addonMatchesLang(ad, info && info.lang); });
            list = langList.length ? langList : list;
            // the deep pass asks only the shared addons (and the on-device scrapers)
            return item.pass === "deep" || item.pass === "slow" ? list.filter(function (ad) { return isSharedProxyAddon(ad); }) : list;
        }
        function jobDelayOf(item) {
            var eligible = eligibleOf(item), live = eligible.filter(function (ad) { return !addonIsDown(ad.url); });
            var d = !item.imdb && !imdbs[item.k] ? TV.vodBudget.wait("https://api.themoviedb.org") : 0;
            var canNative = item.pass !== "slow" && hasNativeDebrid() && (item.pass === "deep" || !eligible.some(function (ad) { return !isSharedProxyAddon(ad); }));
            if (canNative || live.some(function (ad) { return /^https:\/\/torrentio\.strem\.fun\//i.test(ad.url); })) {
                d = Math.max(d, indexWait);
            }
            if (live.length) {
                var soonest = Math.min.apply(null, live.map(function (ad) { return TV.vodBudget.wait(ad.url); }));
                if (canNative) soonest = Math.min(soonest, nativeHoldMs());
                d = Math.max(d, soonest);
            } else if (eligible.length && !canNative) {
                var soonDown = Math.min.apply(null, eligible.map(function (ad) { return Math.max(0, (addonDownUntil[ad.url] || 0) - Date.now()); }));
                d = Math.max(d, soonDown);
            } else if (canNative) {
                d = Math.max(d, nativeHoldMs());
            }
            return { d: d, hostUrl: (live.length && !(canNative && !nativeHoldMs())) ? live[0].url : "" };
        }
        // new titles first: a quiet recheck (job.stale, phones) only when no new title is ready
        for (var staleRound = 0; staleRound < 2 && pickIdx < 0; staleRound++) {
            for (var lane = 0; lane < lanes.length && pickIdx < 0; lane++) {
                queue = lanes[lane];
                if (indexWait && allNeedIndex && queue !== slowQueue) {
                    minDelay = Math.min(minDelay, indexWait);
                    continue;
                }
                for (var qi = 0; qi < queue.length; qi++) {
                    if (!!queue[qi].stale !== (staleRound === 1)) continue;
                    var jd = jobDelayOf(queue[qi]);
                    if (jd.d === 0) { pickIdx = qi; pickHostUrl = jd.hostUrl; minDelay = 0; break; }
                    if (jd.d < minDelay) minDelay = jd.d;
                }
            }
        }
        var fastFill = Object.keys(has).length < 600 && !(TV.vodBudget && TV.vodBudget.activeHolds && TV.vodBudget.activeHolds().length);
        var limitMob = isMob && !fastFill;
        var delay = pickIdx < 0 ? (isFinite(minDelay) ? minDelay : 1000) : (limitMob ? Math.max(TV.vodBudget.delay(pickHostUrl, false), nextMobileJobAt - Date.now()) : 0);
        if (delay) {
            traceSkip("delay", "ms=" + delay + " pick=" + pickIdx + " host=" + pickHostUrl + " limitMob=" + limitMob);
            hasGapTimer = setTimeout(function () { hasGapTimer = null; pumpHas(); }, Math.min(3000, delay));
            return;
        }
        var j = queue.splice(pickIdx, 1)[0];
        var myGen = hasGen, jobT0 = Date.now();
        lastPumpSkip = "";
        if (TV.vodTrace) TV.vodTrace("JOB_START", "k=" + j.k + " pass=" + (j.pass || "fast") + " imdb=" + (j.imdb || "") + " q=" + hasQueue.length + "/" + deepQueue.length + "/" + slowQueue.length + " maxRun=" + maxRun + " fastFill=" + fastFill);
        // Pace steady-state mobile maintenance without throttling initial Wi-Fi catalog fill.
        if (limitMob) nextMobileJobAt = Date.now() + 750;
        if (queue === slowQueue) slowRunning++; else if (queue === deepQueue) deepRunning++; else hasRunning++;
        (function (j, g, t0) {
            boundedCheck(j, limitMob, false).then(function (res) {
                if (j.pass === "slow") slowRunning--; else if (j.pass === "deep") deepRunning--; else hasRunning--;
                if (g !== hasGen) { pumpHas(); return; }
                if (TV.vodTrace) TV.vodTrace("JOB_DONE", "k=" + j.k + " pass=" + (j.pass || "fast") + " v=" + !!(res && res.v) + " fail=" + !!(res && res.failed) + " rl=" + !!(res && res.rateLimited) + " to=" + !!(res && res.timedOut) + " next=" + (res && res.nextPass || "") + " requeue=" + !!(res && res.requeue) + " ms=" + (Date.now() - t0) + " q=" + hasQueue.length + "/" + deepQueue.length + "/" + slowQueue.length);
                if (res && res.requeue) {
                    // Interrupted by app backgrounding/freeze (without CatalogService): re-queue cleanly keeping callbacks
                    queue.unshift(j);
                } else if (res && res.nextPass) {
                    j.imdb = res.imdb || j.imdb;
                    j.pass = res.nextPass;
                    j.prior = res;
                    (j.pass === "slow" ? slowQueue : deepQueue).push(j);
                } else {
                    var v = !!(res && res.v), failed = !!(res && res.failed), rl = !!(res && res.rateLimited);
                    var cbs = hasWaiting[j.k] || []; delete hasWaiting[j.k];
                    if (failed && !res.timedOut && !res.deferred && !rl && (j.tries || 0) < 2) {
                        retryQueue.push({ k: j.k, type: j.type, id: j.id, imdb: j.imdb, tries: (j.tries || 0) + 1, cbs: cbs });
                    } else {
                        cbs.forEach(function (cb) { try { cb(v); } catch (e) {} });
                    }
                    if (v) told();
                }
                if (hasQueue.length || deepQueue.length || slowQueue.length) {
                    if (!isHiddenPaused() && !hasGapTimer) hasGapTimer = setTimeout(function () { hasGapTimer = null; pumpHas(); }, gap);
                } else {
                    scheduleRetries();
                }
                syncCatalog();
            });
        })(j, myGen, jobT0);
        if ((hasQueue.length && hasRunning < maxRun) || (slowQueue.length && !slowRunning) || (deepQueue.length && !deepRunning)) {
            if (!hasGapTimer) hasGapTimer = setTimeout(function () { hasGapTimer = null; pumpHas(); }, gap);
        }
    }
    /* Ask in the background (once); cb(true|false) when known. first: before the others (what is on the screen) */
    function wantHas(type, tmdbId, cb, first, imdb) {
        var k = hk(type, tmdbId), v = knownHas(type, tmdbId);
        if (v !== null) { if (cb) cb(v); return; }
        if (!account()) { if (cb) cb(false); return; }
        if (hasWaiting[k]) { if (cb) hasWaiting[k].push(cb); return; }
        hasWaiting[k] = cb ? [cb] : [];
        var job = { k: k, type: type === "series" ? "series" : "movie", id: tmdbId, imdb: imdb || "" };
        if (first) hasQueue.unshift(job); else hasQueue.push(job);
        pumpHas();
    }
    /* New titles that play: the lists are made again (at most every 5 s) */
    var told = TV.debounce(function () { hasListeners.forEach(function (f) { try { f(); } catch (e) {} }); }, 5000);
    function onHas(f) { hasListeners.push(f); }
    /* A title of an addon's catalog (a search result), known by its IMDb id: does it play? */
    function wantHasImdb(type, imdb, cb) { wantHas(type, "i" + imdb, cb, true, imdb); }

    /* ---------- searching in your addons ----------
       Any title, not only the ones of the catalogs APL TV loaded: the addons' catalogs that search (Cinemeta's
       Popular does). Movies and series, 20 of each at most, the ones APL TV has already left out. */
    function search(q, known) {
        q = String(q || "").trim();
        var srcs = TV.data.sources().filter(function (s) { return s.type === "stremio" && s.authKey && s.addons; });
        var src = srcs[0] || (hasNativeDebrid() ? account() : null);
        if (q.length < 2 || !src) return Promise.resolve({ movies: [], series: [] });
        var jobs = [];
        (src.addons || []).forEach(function (a) {
            (a.m.catalogs || []).forEach(function (c) { if (c.search && (c.type === "movie" || c.type === "series")) jobs.push({ a: a, c: c }); });
        });
        // a catalog of each type is enough (the first, often Cinemeta's; direct Cinemeta fallback for on-device Debrid without Stremio)
        var pick = [jobs.filter(function (j) { return j.c.type === "movie"; })[0], jobs.filter(function (j) { return j.c.type === "series"; })[0]].filter(Boolean);
        if (!pick.length) {
            pick = [{ a: { url: CINEMETA }, c: { type: "movie", id: "top" } }, { a: { url: CINEMETA }, c: { type: "series", id: "top" } }];
        }
        return Promise.all(pick.map(function (j) {
            return getJSON(j.a.url + "/catalog/" + j.c.type + "/" + pathId(j.c.id) + "/search=" + encodeURIComponent(q) + ".json", 12000).then(function (r) {
                return ((r && r.metas) || []).slice(0, 20).map(function (m) {
                    if (m && m.id && m.name) rememberTitle(m.id, m.name, yearOf(m));
                    return itemOf(src, m, j.c.type === "series" ? "series" : "movie", src.id + ":search", 0);
                }).filter(function (it) { return !known || !known[it.id]; });
            }, function () { return []; });
        })).then(function (r) {
            var out = { movies: [], series: [] };
            r.forEach(function (l) { l.forEach(function (it) { (it.kind === "series" ? out.series : out.movies).push(it); }); });
            return out;
        });
    }

    /* ---------- the catalog ---------- */
    function yearOf(m) { var y = String(m.releaseInfo || m.year || m.released || "").match(/(18|19|20)\d\d/); return y ? +y[0] : 0; }
    /* A title of an addon's catalog (or of a search) in APL TV's catalog shape */
    function itemOf(src, m, k, catId, added) {
        var it = { src: src.id, name: m.name, year: yearOf(m), poster: m.poster || "", backdrop: m.background || undefined, cat: catId,
                   rating: parseFloat(m.imdbRating) || 0, added: added || 0, plot: TV.lang === "en" ? m.description || "" : "" };       // Cinemeta's plots are in English: TMDB's in your language otherwise
        if (k === "series") { it.id = src.id + "|s" + m.id; it.seriesId = m.id; it.kind = "series"; }
        else { it.id = src.id + "|m" + m.id; it.sid = m.id; it.kind = "movie"; it.url = "stremio:" + src.id + ":movie:" + encodeURIComponent(m.id); }
        return it;
    }
    /* The account itself: its addons (no catalog: Stremio's is unlimited; a title shows when your playlist has it, or
       when your addons have a stream for it, js/data.js findTitles) */
    function load(src, progress, out) {
        progress(T("Connecting to {name}…", { name: "Stremio" }));
        return addons(src).then(function () {
            out.account = { server: src.email || "Stremio", kind: "stremio" };
            return out;
        }).catch(function (e) {
            if (e.auth) { save(src, { refused: true }); throw new Error(T("Stremio refused the access. Link the screen again.")); }
            throw e;
        });
    }

    /* ---------- a series' episodes, and a movie's page ---------- */
    function metaOf(src, type, id) {
        var list = (src.addons || []).filter(function (a) { return gives(a, "meta", type, id); });
        if (!list.length) list = [{ url: CINEMETA }];
        var i = 0;
        function next() {
            if (i >= list.length) return Promise.resolve(null);
            var a = list[i++];
            return getJSON(a.url + "/meta/" + type + "/" + pathId(id) + ".json", 20000, true).then(function (r) {
                if (r && r.meta) { cacheMeta(id, r.meta); return r.meta; }
                return next();
            }, next);
        }
        return next();
    }
    function seriesInfo(src, item) {
        var sid = String(item.seriesId || "");
        if (/^tmdb:/.test(sid)) return imdbOf("series", sid.slice(5), null, true).then(function (imdb) {
            if (!imdb) throw new Error(T("No episodes for this series in your Stremio addons."));
            return seriesInfo(src, { seriesId: imdb, plot: item.plot, id: item.id });
        });
        return metaOf(src, "series", item.seriesId).then(function (m) {
            var seasons = {};
            ((m && m.videos) || []).forEach(function (v) {
                if (!v || !v.id) return;
                var s = v.season !== undefined && v.season !== null ? +v.season : 1, e = +(v.episode || v.number || 0);
                (seasons[s] = seasons[s] || []).push({ id: v.id, season: s, episode: e, title: v.title || v.name || "", url: "stremio:" + src.id + ":series:" + encodeURIComponent(v.id),
                    image: v.thumbnail || "", plot: v.overview || v.description || "", released: v.released || "" });   // fork: released, for js/telugu.js New Episodes
            });
            Object.keys(seasons).forEach(function (s) { seasons[s].sort(function (a, b) { return a.episode - b.episode; }); });
            if (!Object.keys(seasons).length) throw new Error(T("No episodes for this series in your Stremio addons."));
            return { seasons: seasons, info: { plot: (m && m.description) || item.plot || "", tmdb: "" } };
        });
    }
    // Only a settled selection with no plot and an already known IMDb ID gets this fallback.
    // Share the normal background budget and never run a stream search or episode load here.
    function synopsis(item) {
        var type = item.kind === "series" ? "series" : "movie";
        var id = imdbs[hk(type, (item._ref && item._ref.id) || item.tmdb)];
        if (!/^tt\d+$/.test(id || "") || TV.lang !== "en") return Promise.resolve("");
        var url = CINEMETA + "/meta/" + type + "/" + id + ".json";
        if (TV.vodBudget && (TV.vodBudget.wait(url, false) || TV.vodBudget.reserve(url, false))) return Promise.resolve("");
        return getJSON(url, 4000, false).then(function (j) {
            return String(j && j.meta && j.meta.description || "").trim();
        });
    }
    function info(item) {
        var src = src0(item.src);
        function d(m) {
            var mins = m && String(m.runtime || "").match(/(\d+)/);
            return { info: { plot: (m && m.description) || item.plot || "", tmdb_id: "", duration_secs: mins ? +mins[1] * 60 : 0,
                             backdrop_path: (m && m.background) ? [m.background] : item.backdrop ? [item.backdrop] : [] } };
        }
        if (!src || item.plot || TV.lang !== "en") return Promise.resolve(d(null));
        return Promise.race([metaOf(src, "movie", item.sid), new Promise(function (r) { setTimeout(function () { r(null); }, 4000); })]).then(d, function () { return d(null); });
    }

    /* ---------- the streams, just before playing ---------- */
    /* ---------- the TV's own torrent engine: the Stremio app's ----------
       Stremio's app for Samsung TVs brings its streaming server as a service of its own (IkWsFHtOY9.StremioService,
       port 11470 of the TV): the torrent engine Stremio plays with. When it is installed, APL TV starts it in the
       background and plays the torrents of your addons through it, like Stremio does: no computer, no debrid service. */
    var ENGINE_ID = "IkWsFHtOY9.StremioService", engineUp = false, engineAt = 0, engineStarting = null;
    /* The engine by the TV's own network address: the TV keeps one app from another's 127.0.0.1 (EHOSTUNREACH) */
    function localBase() {
        var ip = "";
        try { ip = global.webapis && global.webapis.network && global.webapis.network.getIp(); } catch (e) {}
        return "http://" + (ip || "127.0.0.1") + ":11470";
    }
    function isLocalLink(u) { return /^http:\/\/[^\/]+:11470\//.test(String(u || "")); }
    /* The engine answers only Stremio's own pages: the screen keeps its answer from APL TV, so the helper service asks
       (the player plays its links itself, that is not concerned) */
    function pingEngine() {
        return TV.http(localBase() + "/settings", { timeout: 2500 }).then(function (r) { return r.status === 200; }, function () { return false; }).then(function (ok) {
            if (ok || !TV.helper || !TV.helper.sget) return ok;
            return TV.helper.sget(localBase() + "/settings", {}, 3000).then(function () { return true; }, function () { return false; });
        });
    }
    /* start: false asks only whether it runs (the background checks of the lists never open Stremio) */
    function engine(start) {
        if (!TV.TIZEN || !global.tizen || !stremioInstalled()) return Promise.resolve(false);
        if (start === false) return engineUp && Date.now() - engineAt < 60000 ? Promise.resolve(true) : pingEngine().then(function (ok) { if (ok) { engineUp = true; engineAt = Date.now(); } return ok; });
        if (engineUp && Date.now() - engineAt < 60000) return Promise.resolve(true);
        if (engineStarting) return engineStarting;
        engineStarting = pingEngine().then(function (ok) {
            if (ok) return true;
            return new Promise(function (res) {
                // the TV lets an app start only its own services: through Vetro (a screen's root agent), silent
                var Tz = global.tizen;
                // otherwise APL TV's own service opens Stremio's app for a moment (its engine starts) and comes back
                function service() {
                    if (!TV.helper || !TV.helper.stremioEngine) { res(false); return; }
                    TV.helper.stremioEngine().then(function (r) { res(!!(r && r.ok)); }, function () { res(false); });
                }
                function vetro() {
                    var ip = ""; try { ip = global.webapis.network.getIp(); } catch (e) {}
                    if (!ip) { service(); return; }
                    TV.http("http://" + ip + ":8099/exec", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cmd: "app_launcher -s " + ENGINE_ID }), timeout: 8000 })
                        .then(function (r) { if (r.status === 200) res(true); else service(); }, service);
                }
                try { Tz.application.launchAppControl(new Tz.ApplicationControl("http://tizen.org/appcontrol/operation/service"), ENGINE_ID, function () { res(true); }, vetro); }
                catch (e) { vetro(); }
            }).then(function (launched) {
                if (!launched) return false;
                var until = Date.now() + 12000;
                return (function wait() {
                    return pingEngine().then(function (up) { if (up || Date.now() > until) return up; return new Promise(function (r) { setTimeout(r, 500); }).then(wait); });
                })();
            });
        }).then(function (ok) {
            if (ok && !engineUp) {
                TV.log("stremio: the TV's Stremio engine is ready");
                // torrents play now: the titles found "not playable" before are asked again, the streams too
                Object.keys(has).forEach(function (k) { if (!has[k][0]) delete has[k]; });
                cache = {};
                keepSoon(); told();
            }
            engineUp = ok; engineAt = Date.now(); engineStarting = null;
            return ok;
        }, function () { engineStarting = null; return false; });
        return engineStarting;
    }
    function engineReady() { return engineUp; }
    /* Stremio's app is on this TV (its engine can be started by opening it once) */
    var installedAt = 0, installed = false;
    function stremioInstalled() {
        if (Date.now() - installedAt < 60000) return installed;
        installedAt = Date.now();
        try { installed = !!(TV.TIZEN && global.tizen && global.tizen.application.getAppInfo("IkWsFHtOY9.Stremio")); } catch (e) { installed = false; }
        return installed;
    }
    /* Opens Stremio: it starts its torrent engine, which stays ready until the TV is switched off */
    function openStremio() {
        try { global.tizen.application.launch("IkWsFHtOY9.Stremio", function () { engineAt = 0; }, function (e) { TV.toast(e.message); }); } catch (e) { TV.toast(e.message); }
    }
    function serverOf(src) {
        var s = String(src.server || "").trim().replace(/\/+$/, "");
        if (s && !/^https?:\/\//i.test(s)) s = "http://" + s;
        // Stremio's app on this TV: its torrents are versions like any other, its engine is started when one plays
        return s || (engineUp || stremioInstalled() ? localBase() : "");
    }
    /* The link the screen plays for a stream, or "" when it cannot play it */
    function linkOf(src, s) {
        var srv = serverOf(src), h = s.behaviorHints || {};
        if (s.url && /^debrid:\/\//i.test(s.url)) return TV.ANDROID ? s.url : "";
        if (s.url && /^https?:\/\//i.test(s.url)) {
            var px = h.proxyHeaders && h.proxyHeaders.request;
            if (!px || !Object.keys(px).length) return s.url;
            if (!srv) return TV.ANDROID ? s.url : "";   // fork: Android ExoPlayer plays direct debrid/TorBox URLs without a Stremio local proxy
            // headers the screen cannot send itself: through the Stremio server, as Stremio does
            var m = s.url.match(/^(https?:\/\/[^\/]+)(\/[^?]*)?(\?.*)?$/), q = "d=" + encodeURIComponent(m[1]);
            Object.keys(px).forEach(function (k) { q += "&h=" + encodeURIComponent(k + ":" + px[k]); });
            return srv + "/proxy/" + q + "/" + String(m[2] || "/").replace(/^\//, "") + (m[3] || "");
        }
        if (s.infoHash && srv) {
            var tr = (s.sources || []).filter(function (x) { return /^(tracker|dht):/.test(x); }).map(function (x) { return "tr=" + encodeURIComponent(x); });
            return srv + "/" + String(s.infoHash).toLowerCase() + "/" + (s.fileIdx !== undefined && s.fileIdx !== null ? s.fileIdx : -1) + (tr.length ? "?" + tr.join("&") : "");
        }
        return "";
    }
    function streams(src, type, id, onPart) {
        interactiveStreams++;
        var list = (src.addons || []).filter(function (a) { return gives(a, "stream", type, id); });
        var nativeOn = hasNativeDebrid(), incomplete = false;
        var got = list.map(function () { return []; });
        if (nativeOn) got.push([]);
        function sortOut(all) {
            var out = [], others = [];
            all.forEach(function (l) { l.forEach(function (x) { x.link = linkOf(src, x.s); if (x.link) out.push(x); else if (x.s.infoHash) { x.why = "torrent"; others.push(x); } else if (x.s.url && /^https?:/i.test(x.s.url)) { x.why = "headers"; others.push(x); } }); });
            out.sort(function (a, b) { return a.order - b.order; });
            return { playable: out, others: others, incomplete: incomplete, any: all.some(function (l) { return l.length; }) };
        }
        var tasks = list.map(function (a, n) {
            return getJSON(a.url + "/stream/" + type + "/" + pathId(id) + ".json", 25000, true).then(function (r) {
                if (!r || !Array.isArray(r.streams)) { incomplete = true; return []; }
                if (r.limited) incomplete = true;
                got[n] = ((r && r.streams) || []).map(function (s, i) { return { s: s, addon: a.m.name || "", order: n * 1000 + i }; });
                if (onPart) { try { onPart(sortOut(got)); } catch (e) {} }
                return got[n];
            }, function (e) { incomplete = true; TV.log("stremio streams " + (a.m.name || "addon") + ": " + e.message); return []; });
        });
        if (nativeOn) {
            var nativeIdx = list.length;
            tasks.push((function () {
                var parts = String(id || "").split(":"), imdb = parts[0] || "";
                var season = type === "series" ? (parseInt(parts[1], 10) || 0) : 0;
                var ep = type === "series" ? (parseInt(parts[2], 10) || 0) : 0;
                var cached = lookupTitle(type, "", imdb);
                var needMeta = !cached.title && /^tt\d+$/.test(imdb);
                var titleReady = needMeta
                    ? getJSON(CINEMETA + "/meta/" + type + "/" + pathId(imdb) + ".json", 4000, true).then(function (j) {
                        var m = j && j.meta;
                        if (m && m.name) { cacheMeta(imdb, m); return metaCache[imdb]; }
                        return cached;
                    }, function () { return cached; })
                    : Promise.resolve(cached);
                return titleReady.then(function (info) {
                    return nativeScrape(type, imdb, info, season, ep, 25000, false);
                }).then(function (result) {
                    if (result.incomplete) incomplete = true;
                    got[nativeIdx] = result.streams.map(function (s, i) { return { s: s, addon: (s && s.addon) || "Aura Scrapers", order: nativeIdx * 1000 + i }; });
                    if (onPart) { try { onPart(sortOut(got)); } catch (e) {} }
                    return got[nativeIdx];
                }, function (e) { incomplete = true; TV.log("aura scrape: " + e.message); return []; });
            })());
        }
        return Promise.all(tasks).then(function (all) { return all; }, function (e) {
            interactiveStreams = Math.max(0, interactiveStreams - 1);
            throw e;
        }).then(function (all) {
            interactiveStreams = Math.max(0, interactiveStreams - 1);
            // others: what an addon gives that the screen cannot play by itself (a torrent, a link needing headers)
            // without a streaming server; shown too, so you see what each addon has
            var out = [], others = [];
            all.forEach(function (l, n) {
                var ok = 0, tor = 0;
                l.forEach(function (x) {
                    x.link = linkOf(src, x.s);
                    if (x.link) { out.push(x); ok++; return; }
                    if (x.s.infoHash) { x.why = "torrent"; tor++; others.push(x); }
                    else if (x.s.url && /^https?:/i.test(x.s.url)) { x.why = "headers"; others.push(x); }
                });
                // what each addon gave (names and counts only: no address, no key)
                var srcLabel = list[n] ? (list[n].m.name || "addon") : "Aura Scrapers";
                TV.log("stremio " + srcLabel + ": " + l.length + " streams, " + ok + " play here" + (tor ? ", " + tor + " torrents" : ""));
            });
            out.sort(function (a, b) { return a.order - b.order; });
            return { playable: out, others: others, incomplete: incomplete, any: all.some(function (l) { return l.length; }) };
        });
    }
    /* ---------- the streams as versions ----------
       Each stream your addons find for a title is one of its versions, like the copies of a movie in two playlists:
       its quality, its languages, its size and where it comes from. Play takes the best one for you (your language
       first, then 1080p, a link that plays at once before a torrent); Versions on the title's page lets you choose
       another, kept for that title. A series keeps the same kind for its next episodes (Stremio's bingeGroup). */
    var LANGS = {
        fr: { strong: /\b(true ?french|vff|vfq|vfi|vf2|vf|french|fran[cç]ais)\b|🇫🇷/i, weak: /\bvostfr\b|\bmulti\b/i },
        // MULTI is French and English on the French sites: a weak hint for French only
        es: { strong: /\b(castellano|espa[nñ]ol|spanish|esp)\b|🇪🇸/i, weak: /\blatino\b|🇲🇽/i },
        pl: { strong: /\b(polish|polski|lektor|dubbing ?pl|pl)\b|🇵🇱/i, weak: /napisy/i },
        en: { strong: /\b(english|eng)\b|🇬🇧|🇺🇸/i, weak: /\bmulti\b/i }
    };
    function textOf(x) { var s = x.s; return [s.name, s.title, s.description, (s.behaviorHints || {}).filename].filter(Boolean).join(" \n "); }
    function qualityOf(t) {
        t = String(t || "");
        if (/(?:^|[^a-z0-9])(2160p|4k|uhd)(?=$|[^a-z0-9])/i.test(t)) return "2160p";
        if (/(?:^|[^a-z0-9])1440p(?=$|[^a-z0-9])/i.test(t)) return "1440p";
        if (/(?:^|[^a-z0-9])(1080p|fhd)(?=$|[^a-z0-9])/i.test(t)) return "1080p";
        if (/(?:^|[^a-z0-9])720p(?=$|[^a-z0-9])/i.test(t)) return "720p";
        if (/(?:^|[^a-z0-9])576p(?=$|[^a-z0-9])/i.test(t)) return "576p";
        if (/(?:^|[^a-z0-9])480p(?=$|[^a-z0-9])/i.test(t)) return "480p";
        if (/(?:^|[^a-z0-9])360p(?=$|[^a-z0-9])/i.test(t)) return "360p";
        return "";
    }
    /* "🇫🇷" -> "FR", "🇬🇧" -> "EN": the TV's fonts often have no flags */
    function flags(t) {
        var out = [], re = /([\uD83C][\uDDE6-\uDDFF])([\uD83C][\uDDE6-\uDDFF])/g, m;
        while ((m = re.exec(t))) {
            var a = String.fromCharCode(65 + m[1].charCodeAt(1) - 0xDDE6), b = String.fromCharCode(65 + m[2].charCodeAt(1) - 0xDDE6), c = a + b;
            c = c === "GB" || c === "US" ? "EN" : c === "MX" ? "LAT" : c;
            if (out.indexOf(c) < 0) out.push(c);
        }
        return out;
    }
    /* The words of the release first (MULTI, VFF…), then the flags it shows */
    function languagesOf(t) {
        var out = [];
        [["MULTI", /\bmulti\b/i], ["VFF", /\b(true ?french|vff)\b/i], ["VF", /\b(vfq|vfi|vf2|vf|french)\b/i], ["VOSTFR", /\bvostfr\b/i], ["ES", /\b(castellano|spanish|espa[nñ]ol)\b/i],
         ["LAT", /\blatino\b/i], ["PL", /\b(polish|polski|lektor)\b/i],
         ["EN", /\b(english|eng)\b/i], ["KO", /\b(korean|kor)\b/i], ["ID", /\b(indonesian|indo|bahasa)\b/i], ["JA", /\b(japanese|jpn|jap|nihongo)\b|[\u3041-\u3096\u30A1-\u30FA]/i], ["TH", /\bthai\b/i],
         ["DE", /\b(german|deutsch)\b/i], ["IT", /\b(italian|ita)\b/i], ["PT", /\b(portuguese|dublado|pt-?br)\b/i], ["RU", /\b(russian|rus)\b/i],
         ["TEL", /(?:^|[^a-z])tel(?:ugu)?(?:$|[^a-z])/i], ["TAM", /(?:^|[^a-z])(tamil|tam)(?:$|[^a-z])/i], ["HIN", /(?:^|[^a-z])(hindi|hin)(?:$|[^a-z])/i], ["KAN", /(?:^|[^a-z])(kannada|kan)(?:$|[^a-z])/i], ["MAL", /(?:^|[^a-z])(malayalam|mal)(?:$|[^a-z])/i], ["BEN", /(?:^|[^a-z])(bengali|bangla|ben)(?:$|[^a-z])/i]   // fork: Indian & Asian languages shown in Versions
        ].forEach(function (l) { if (l[1].test(t)) out.push(l[0]); });
        if (out.indexOf("VFF") >= 0) out = out.filter(function (x) { return x !== "VF"; });
        var fr = out.indexOf("VFF") >= 0 || out.indexOf("VF") >= 0;
        flags(t).forEach(function (c) { if (out.indexOf(c) < 0 && !(fr && c === "FR")) out.push(c); });
        return out;
    }
    /* fork: flag + code for Versions menu (readable even if a TV font misses a flag glyph) */
    var LANG_FLAGS = {
        EN: "\uD83C\uDDFA\uD83C\uDDF8", US: "\uD83C\uDDFA\uD83C\uDDF8", GB: "\uD83C\uDDEC\uD83C\uDDE7",
        KO: "\uD83C\uDDF0\uD83C\uDDF7", KR: "\uD83C\uDDF0\uD83C\uDDF7", ID: "\uD83C\uDDEE\uD83C\uDDE9",
        TEL: "\uD83C\uDDEE\uD83C\uDDF3", TAM: "\uD83C\uDDEE\uD83C\uDDF3", HIN: "\uD83C\uDDEE\uD83C\uDDF3", KAN: "\uD83C\uDDEE\uD83C\uDDF3", MAL: "\uD83C\uDDEE\uD83C\uDDF3", BEN: "\uD83C\uDDEE\uD83C\uDDF3", IN: "\uD83C\uDDEE\uD83C\uDDF3",
        JA: "\uD83C\uDDEF\uD83C\uDDF5", JP: "\uD83C\uDDEF\uD83C\uDDF5", TH: "\uD83C\uDDF9\uD83C\uDDED", CN: "\uD83C\uDDE8\uD83C\uDDF3", ZH: "\uD83C\uDDE8\uD83C\uDDF3",
        FR: "\uD83C\uDDEB\uD83C\uDDF7", VF: "\uD83C\uDDEB\uD83C\uDDF7", VFF: "\uD83C\uDDEB\uD83C\uDDF7", VOSTFR: "\uD83C\uDDEB\uD83C\uDDF7",
        ES: "\uD83C\uDDEA\uD83C\uDDF8", LAT: "\uD83C\uDDF2\uD83C\uDDFD", PT: "\uD83C\uDDE7\uD83C\uDDF7", BR: "\uD83C\uDDE7\uD83C\uDDF7",
        DE: "\uD83C\uDDE9\uD83C\uDDEA", IT: "\uD83C\uDDEE\uD83C\uDDF9", PL: "\uD83C\uDDF5\uD83C\uDDF1", RU: "\uD83C\uDDF7\uD83C\uDDFA", MULTI: "\uD83C\uDF10"
    };
    function flagLang(c) { return LANG_FLAGS[c] ? LANG_FLAGS[c] + " " + c : c; }
    /* fork: whether the stream's metadata says English subtitles are included */
    function engSubOf(x, t) {
        var subs = (x.s && x.s.subtitles) || [];
        if (subs.some(function (s) { return /\b(en|eng|english)\b/i.test(String((s && (s.lang || s.id)) || "")); })) return "EN Sub \u2713";
        var subSegs = String(t || "").match(SUB_SEGMENT_RE);
        if (subSegs && subSegs.length) {
            var subTxt = subSegs.join(" ");
            if (/\b(en|eng|english)\b|\uD83C\uDDEC\uD83C\uDDE7|\uD83C\uDDFA\uD83C\uDDF8/i.test(subTxt)) return "EN Sub \u2713";
            if (languagesOf(subTxt).length) return "No EN Sub";
        }
        if (/\b(e-?subs?|eng(?:lish)?[\s._-]*subs?|multi[\s._-]*subs?|msubs?|hc[\s._-]*eng|subbed)\b/i.test(t)) return "EN Sub \u2713";
        if (/\b(vostfr|legendado|lat(?:ino)?[\s._-]*sub|sub[\s._-]*(?:esp|ita|pt|pl|rus))\b/i.test(t)) return "No EN Sub";
        return "EN Sub ?";
    }
    function sizeOf(t, x) {
        var m = String(t || "").match(/(\d+(?:[.,]\d+)?)\s*(GB|GiB|MB|MiB|Go|Mo)(?=$|[^a-z0-9])/i);
        if (m) return m[1].replace(",", ".") + " " + m[2].replace(/i?B$/i, "B").replace(/^G.*/i, "GB").replace(/^M.*/i, "MB");
        var bytes = x && x.s && x.s.behaviorHints && Number(x.s.behaviorHints.videoSize);
        if (bytes > 0 && isFinite(bytes)) {
            var gb = bytes / 1073741824;
            if (gb >= 1) return (gb >= 10 ? gb.toFixed(1) : gb.toFixed(2)).replace(/\.?0+$/, "") + " GB";
            return Math.max(1, Math.round(bytes / 1048576)) + " MB";
        }
        return "";
    }
    function gigs(t, x) { var z = sizeOf(t, x), n = parseFloat(z); return !z ? 0 : /MB/.test(z) ? n / 1024 : n; }
    var ORIG_LANG_CODES = {
        en: ["EN", "US", "GB"], id: ["ID", "MY"], ko: ["KO", "KR"], ja: ["JA", "JP"], th: ["TH"],
        te: ["TEL"], ta: ["TAM"], hi: ["HIN"], kn: ["KAN"], ml: ["MAL"], bn: ["BEN"],
        es: ["ES", "LAT"], fr: ["FR", "VF", "VFF", "VOSTFR"], de: ["DE"], it: ["IT"],
        pt: ["PT", "BR"], pl: ["PL"], ru: ["RU"], zh: ["CN", "ZH"]
    };
    var EN_CODES = { EN: 1, US: 1, GB: 1 };
    var SUB_ONLY_RE = /\b((?:eng(?:lish)?|ind(?:onesian)?|kor(?:ean)?|jpn|japanese|spa(?:nish)?|fre(?:nch)?|multi|e)[\s._-]*subs?|e-?subs?|msubs?|hc[\s._-]*eng|subbed|vostfr|legendado)\b/ig;
    var SUB_SEGMENT_RE = /(?:\uD83D\uDCDD|\uD83D\uDCAC|\bsubtitles?\s*:)[^\n]*/ig;
    function audioTextOf(t) {
        return String(t || "").replace(SUB_SEGMENT_RE, " ").replace(SUB_ONLY_RE, " ");
    }
    var ADULT_STREAM_RE = /\b(hentai|h-?anime|hanime|sukebei|nhentai|fakku|eroge|ecchi|jav|javhd|fc2[-_.]?ppv|caribbeancom|1pondo|heyzo|tokyo[-_.]?hot|pacopacomama|10musume|fanza|moodyz|ideapocket|porn\w*|nsfw|r-?18|18\+|brazzers|bangbros|naughtyamerica|realitykings|mofos|evilangel|dorcel|onlyfans|pink[\s._-]*pineapple|bunnywalker|queen[\s._-]*bee|mary[\s._-]*jane|hentaidude|hentaihaven|hentaistream|chippai|collabo[\s._-]*works|comicfesta|suiseisha)\b/i;
    var UNCENSORED_RE = /\buncensored\b/i;
    var XXX_RE = /(?:^|[^a-z])xxx(?:$|[^a-z])/i;
    var JAV_CODE_RE = /\b(?:SSIS|SSNI|STARS|IPX|IPZZ|MIDV|MIDE|ABP|ABW|PRED|JUL|JUQ|ROE|SDDE|SDAB|DASS|CAWD|FSDSS|HMN|MIMK|MEYD|MIAA|ADN|ATID|SHKD|RBD|EBOD|EBWH|SONE|JUR|START|DLDSS|MIDA)[-_]\d{3,5}\b/;
    var MOVIE_EP_RE = /\bS\d{1,2}E\d{1,3}\b|\b\d{1,2}x\d{2,3}\b|\b(?:season\s*\d{1,2}|complete\s+series|s\d{1,2}\s*-\s*s\d{1,2}|episode\s*\d{1,3}|ep\.?\s*\d{1,3})\b|(?:^|\s)-\s*\d{2,3}\s*(?:\[|\(|v\d|1080p?|720p?|bd|web|end\b)|\[(?:subsplease|erai-raws|horriblesubs|judas|ember|asw)\]/i;
    var MOVIE_OVA_RE = /\b(?:ova|oad|ona)\b/i;
    var ANIME_TAG_RE = /\b(anime|fansub|softsub|hardsub|hi10p?|nyaa|anidex|animetosho|tokyo ?tosho)\b/i;
    function streamFullText(x) {
        var t = textOf(x);
        var fn = (x && x.s && x.s.behaviorHints && x.s.behaviorHints.filename) || "";
        return fn ? (fn + " " + t) : t;
    }
    function extractYears(s) {
        var out = [], re = /(?:^|[^\d])((?:19[5-9]\d|20[0-3]\d))(?=$|[^\dp])/g, m;
        while ((m = re.exec(s)) !== null) {
            var y = parseInt(m[1], 10);
            if (out.indexOf(y) < 0) out.push(y);
        }
        return out;
    }
    function hasOrigTitleMatch(full, info) {
        if (!info || !info.origTitle || !isLatinTitle(info.origTitle)) return false;
        var fo = foldT(info.origTitle);
        if (fo.length < 4 || fo === foldT(info.title)) return false;
        return foldT(full).indexOf(fo) >= 0;
    }
    var LATER_SEASON_RE = /(?:^|[^a-z0-9])(?:s|season[ ._-]*)0?(?:[2-9]|[1-9]\d)(?=$|[^0-9])/i;
    function matchesTitle(x, type, info) {
        if (!x || !x.s) return true;
        var full = streamFullText(x);
        if (!full) return true;
        var infoNames = info ? ((info.title || "") + " " + (info.origTitle || "")) : "";
        // 0. Never allow adult / hentai / JAV / NSFW torrents on VOD movies or series
        if (ADULT_STREAM_RE.test(full) || JAV_CODE_RE.test(full)) return false;
        if (UNCENSORED_RE.test(full) && !UNCENSORED_RE.test(infoNames)) return false;
        if (XXX_RE.test(full) && !XXX_RE.test(infoNames)) return false;
        // 1. Movies must not match TV series, OVA/OAD/ONA, or anime episode releases
        if (type === "movie" && (MOVIE_EP_RE.test(full) || (MOVIE_OVA_RE.test(full) && !MOVIE_OVA_RE.test(infoNames)))) return false;
        if (!info || (!info.year && !info.lang && !info.origTitle)) return true;
        // 1b. Non-Japanese titles must not match anime/fansub releases
        if (info.lang && info.lang !== "ja" && ANIME_TAG_RE.test(full) && !ANIME_TAG_RE.test(infoNames)) return false;
        // 2. Reject streams that explicitly name a different release year (outside year +/- 1)
        var yearMatched = false;
        if (info.year && info.year >= 1950) {
            var titleYears = extractYears(infoNames);
            var foundYears = extractYears(full).filter(function (y) { return titleYears.indexOf(y) < 0; });
            if (foundYears.length) {
                yearMatched = foundYears.some(function (y) { return Math.abs(y - info.year) <= 1; });
                // info.year is the show's first year; a later season's release names its own ("Signal.2026.S02E01", a show of 2016)
                if (!yearMatched && type === "series" && LATER_SEASON_RE.test(full)) yearMatched = foundYears.some(function (y) { return y > info.year; });
                if (!yearMatched) return false;
            }
        }
        // 3. Reject streams explicitly tagged with a conflicting language (never rejecting untagged/default or MULTI)
        var langs = null, want = [];
        if (info.lang && info.lang !== "en") {
            want = ORIG_LANG_CODES[info.lang] || [];
            if (want.length) {
                langs = languagesOf(audioTextOf(full));
                if (langs.length && langs.indexOf("MULTI") < 0 && !langs.some(function (c) { return want.indexOf(c) >= 0; })) {
                    if (!hasOrigTitleMatch(full, info)) {
                        var hasOtherNonEn = langs.some(function (c) { return !EN_CODES[c]; });
                        if (hasOtherNonEn) return false;
                        // For short/generic English titles that differ from a non-English original title (e.g. "Cursed" vs "Terkutuk"),
                        // an explicitly English-tagged stream without the native title or expected language is almost always another film.
                        var words = String(info.title || "").trim().split(/\s+/).filter(Boolean);
                        if (info.origTitle && foldT(info.origTitle) !== foldT(info.title) && words.length <= 2) return false;
                    }
                }
            }
        }
        // 4. Jackettio falls back to fuzzy keyword search across indexers when IMDb misses; for non-English titles,
        // require either the expected language/native title or a matching release year (and never leading [Fansub] packs).
        if (info.lang && info.lang !== "en" && /jackettio/i.test(String(x.addon || "") + " " + String(x.s.name || ""))) {
            if (!langs) langs = languagesOf(audioTextOf(full));
            var hasWantLang = langs.indexOf("MULTI") >= 0 || (want.length && langs.some(function (c) { return want.indexOf(c) >= 0; }));
            if (!hasWantLang && !hasOrigTitleMatch(full, info)) {
                if (!yearMatched) return false;
                var rawFn = String((x.s.behaviorHints && x.s.behaviorHints.filename) || x.s.title || x.s.description || "").trim();
                if (/^\[[^\]]+\]/.test(rawFn)) return false;
            }
        }
        return true;
    }
    var FOREIGN_DUB = /\b(lektor|dublado|dublaj|only polish|polish audio|pl ?dub|rus|russian|ukr|ukrainian|lat(?:ino)?\.?dub|latino|castellano|truefrench|vff|vf2|ita(?:lian)? ?dub|german ?dl|deutsch)\b/i;   // fork
    function score(x, info) {
        var t = textOf(x), full = streamFullText(x), tAudio = audioTextOf(full), L = LANGS[TV.lang] || LANGS.en, q = qualityOf(t), n = 0;
        if (L.strong.test(tAudio)) n += 30; else if (L.weak.test(tAudio)) n += TV.lang === "en" ? 5 : 15;
        if (info) {
            if (hasOrigTitleMatch(full, info)) n += 45;
            if (info.lang && info.lang !== "en") {
                var want = ORIG_LANG_CODES[info.lang] || [];
                if (want.length && languagesOf(tAudio).some(function (c) { return want.indexOf(c) >= 0; })) n += 35;
            }
            if (info.year && info.year >= 1950 && extractYears(full).indexOf(info.year) >= 0) n += 8;
        }
        var pq = TV.pref ? (TV.pref("preferredQuality") || "highest") : "highest";
        var qMap = pq === "1080p"
            ? { "2160p": 14, "1440p": 16, "1080p": 26, "720p": 12, "576p": 3, "480p": 2, "360p": 0 }
            : { "2160p": 24, "1440p": 18, "1080p": 15, "720p": 8, "576p": 3, "480p": 2, "360p": 0 };
        n += qMap[q] || 4;
        var isDv = /(?:^|[^a-z0-9])(dolby[\s._-]*vision|dovi|dv)(?=$|[^a-z0-9])/i.test(t);
        var isDvP7 = isDv && (/\b(profile[\s._-]*7|dv[\s._-]*p7|p7|fel|mel)\b/i.test(t) || /\bremux\b/i.test(t)) && !/\b(profile[\s._-]*[58]|dv[\s._-]*p[58]|p[58])\b/i.test(t);
        if (isDvP7) n -= 8;
        else if (isDv) n += 4;
        else if (/(?:^|[^a-z0-9])(hdr10(?:\+|plus)?|hdr|hlg)(?=$|[^a-z0-9])/i.test(t)) n += 2;
        if (x.s.url && (TV.ANDROID || !(x.s.behaviorHints || {}).proxyHeaders)) n += 20;    // plays at once (a debrid service's cached link…)
        var stStatus = statusTextOf(x);
        if (!UNCACHED_RE.test(stStatus) && CACHED_RE.test(stStatus)) n += 8;    // verified instant cached stream over unverified
        if (UNCACHED_RE.test(stStatus)) n -= 25;    // the service has to fetch it first
        if (/\bav1\b/i.test(t)) n -= 6;                                                     // many TVs cannot decode it
        if (/\b(cam|camrip|hdcam|ts|telesync|hdts)\b/i.test(t)) n -= 20;
        // fork: a copy with betting ads burnt in, or dubbed into a language you did not choose (Polish voice-over…): last
        if (/1x-?bet/i.test(t)) n -= 40;
        if (FOREIGN_DUB.test(t) && !L.strong.test(t) && !/\bmulti\b/i.test(t)) n -= 30;
        var g = gigs(t, x); if (g > 0) n += Math.min(6, Math.round(Math.log(g + 1) / Math.LN2));
        // a torrent: more seeders, a faster start (Torrentio's 👤 count)
        if (x.s.infoHash && !x.s.url) { var sd = t.match(/👤\s*(\d+)/); n += sd ? Math.min(10, Math.round(Math.log(+sd[1] + 1) / Math.LN2)) : 0; if (sd && +sd[1] < 3) n -= 8; }
        // Per-profile Version Preferences (E1): device-safe defaults & user preferences without hiding any version
        var vp = (TV.load && TV.load("versionPrefs", null)) || null;
        if (vp && typeof vp === "object") {
            if (vp.maxRes === "1080p" && q === "2160p") n -= 22;
            else if (vp.maxRes === "720p" && (q === "2160p" || q === "1440p" || q === "1080p")) n -= 22;
            if (vp.hdrPref === "sdr" && (isDv || /(?:^|[^a-z0-9])(hdr10(?:\+|plus)?|hdr|hlg)(?=$|[^a-z0-9])/i.test(t))) n -= 18;
            else if (vp.hdrPref === "dv_hdr" && (isDv || /(?:^|[^a-z0-9])(hdr10(?:\+|plus)?|hdr|hlg)(?=$|[^a-z0-9])/i.test(t))) n += 8;
            if (vp.maxSizeGb > 0 && g > vp.maxSizeGb) n -= 16;
            if (vp.langPref && vp.langPref !== "auto") {
                var wantCodes = ORIG_LANG_CODES[vp.langPref] || [String(vp.langPref).toUpperCase()];
                if (languagesOf(tAudio).some(function (c) { return wantCodes.indexOf(c) >= 0; })) n += 20;
            }
            if (vp.cachedOnly) {
                var isC = !UNCACHED_RE.test(stStatus) && CACHED_RE.test(stStatus);
                if (!isC) n -= 40;
            }
        }
        if (TV.canUhd && !TV.canUhd() && q === "2160p") n -= 18;
        return n;
    }
    var UNCACHED_RE = /\b(download|uncached|not cached)\b|\u23F3/i;
    var CACHED_RE = /\u26A1|\u2705|\[(?:RD|TB|AD|PM|DL|ED|OC|PK|DB|TR)\s*(?:\+|\u26A1)\]|\b(?:instant|cached)\b/i;
    function statusTextOf(x) {
        var s = x && x.s;
        return s ? [s.name, s.title, s.description].filter(Boolean).join(" ") : "";
    }
    function hdrOf(t) {
        t = String(t || "");
        if (/(?:^|[^a-z0-9])(dolby[\s._-]*vision|dovi|dv)(?=$|[^a-z0-9])/i.test(t)) return "DV";
        if (/(?:^|[^a-z0-9])hdr10(?:\+|plus)(?=$|[^a-z0-9])/i.test(t)) return "HDR10+";
        if (/(?:^|[^a-z0-9])(hdr10|hdr|hlg)(?=$|[^a-z0-9])/i.test(t)) return "HDR";
        return "";
    }
    function parseBadges(x) {
        if (!x) return { res: "", hdr: "", audio: "", langs: [], size: "", gigs: 0, cached: false, uncached: false };
        var t = textOf(x), full = streamFullText(x), q = qualityOf(t);
        var res = q === "2160p" ? "4K" : q || "";
        var hdr = hdrOf(full);
        var audio = /(?:^|[^a-z0-9])atmos(?=$|[^a-z0-9])/i.test(full) ? "Atmos"
            : /(?:^|[^a-z0-9])true[\s._-]*hd(?=$|[^a-z0-9])/i.test(full) ? "TrueHD"
            : /(?:^|[^a-z0-9])dts[\s._-]*(?:hd|ma|x)(?=$|[^a-z0-9])/i.test(full) ? "DTS-HD"
            : /(?:^|[^a-z0-9])dts(?=$|[^a-z0-9])/i.test(full) ? "DTS"
            : /(?:^|[^a-z0-9])(?:e[\s._-]*ac[\s._-]*3|ddp|dd\+)(?=$|[^a-z])/i.test(full) ? "DD+"
            : /(?:^|[^a-z0-9])7\.1(?=$|[^a-z0-9])/.test(full) ? "7.1"
            : /(?:^|[^a-z0-9])5\.1(?=$|[^a-z0-9])/.test(full) ? "5.1" : "";
        var statusTxt = statusTextOf(x);
        var uncached = UNCACHED_RE.test(statusTxt);
        var cached = !uncached && CACHED_RE.test(statusTxt);
        return {
            res: res,
            hdr: hdr,
            audio: audio,
            langs: languagesOf(audioTextOf(t)),
            size: sizeOf(t, x),
            gigs: gigs(t, x),
            cached: cached,
            uncached: uncached
        };
    }
    function rankedCandidates(sUrl, failedMap) {
        failedMap = failedMap || {};
        var key = canonUrl(sUrl), c = cache[key];
        var list = (c && c.r && c.r.playable) || [];
        var nowF = Date.now();
        return list.filter(function (x) {
            if (!x || !x.link || failedMap[x.link]) return false;
            var fAt = failedDebrid[x.link];
            if (fAt && (nowF - fAt) <= FAILED_DEBRID_TTL) return false;
            var hkF = hashFailKey(x.link);
            if (hkF && failedHashes[hkF] && (nowF - failedHashes[hkF]) <= FAILED_DEBRID_TTL) return false;
            return true;
        });
    }
    function describe(x) {
        var t = textOf(x), bits = [], q = qualityOf(t), l = languagesOf(audioTextOf(t)), z = sizeOf(t, x);
        bits.push(q ? (q === "2160p" ? "4K" : q) : "WEB");
        var dv = /(?:^|[^a-z0-9])(dolby[\s._-]*vision|dovi|dv)(?=$|[^a-z0-9])/i.test(t), hdr = /(?:^|[^a-z0-9])(hdr10(?:\+|plus)?|hdr|hlg)(?=$|[^a-z0-9])/i.test(t);
        bits.push(dv && hdr ? "DV/HDR" : dv ? "DV" : hdr ? "HDR" : "SDR");
        if (l.length) bits.push(l.slice(0, 4).map(flagLang).join(" "));
        bits.push(engSubOf(x, t));
        if (z) bits.push(z);
        var from = String(x.s.name || x.addon || "").replace(/\s*\n\s*/g, " ").replace(/\b(2160p|4k|uhd|1080p|720p|480p)\b/ig, "").replace(/\s{2,}/g, " ").trim();
        if (x.s.infoHash && !x.s.url) from = (from ? from + " " : "") + "(torrent)";
        bits.push(from || x.addon || "Stremio");
        return bits.join(" · ");
    }
    var picks = TV.load("stremioPicks", {}) || {}, chosen = {}, cache = {}, streamTextByLink = TV.load("stremioStreamMeta", {}) || {};
    var keepStreamMeta = TV.debounce(function () {
        var ks = Object.keys(streamTextByLink);
        if (ks.length > 80) ks.slice(0, ks.length - 80).forEach(function (k) { delete streamTextByLink[k]; });
        TV.save("stremioStreamMeta", streamTextByLink);
    }, 3000);
    function noteStreamMeta(link, txt) {
        if (!link || !txt) return;
        streamTextByLink[link] = String(txt).slice(0, 220);
        keepStreamMeta();
    }
    // Another profile (js/profiles.js): its own picked versions. stremioHas / stremioImdb stay shared (never cleared here).
    if (TV.profiles && TV.profiles.onChange) TV.profiles.onChange(function () { picks = TV.load("stremioPicks", {}) || {}; chosen = {}; });
    function remember(key, x) {
        var k = Object.keys(picks);
        if (k.length > 200) delete picks[k[0]];
        picks[key] = pickOf(x);
        TV.save("stremioPicks", picks);
    }
    /* What was picked in Versions: its kind (bingeGroup), or its source with the quality and the size. The name alone
       is not enough: every on-device stream of a source has the same one ("[TB ⚡] Torrentio"). */
    function pickOf(x) {
        var t = textOf(x);
        return { m: 1, g: (x.s.behaviorHints || {}).bingeGroup || "", a: x.addon, n: String(x.s.name || ""), q: qualityOf(t), z: gigs(t), l: isDebridUri(x.link) ? x.link : "" };
    }
    /* The stream of this list that is the picked one, or the nearest to it (the next episode's); none: null */
    function pickedIn(p, list) {
        if (!p) return null;
        var hit = p.l && list.filter(function (x) { return x.link === p.l; })[0];
        if (!hit && p.g) hit = list.filter(function (x) { return (x.s.behaviorHints || {}).bingeGroup === p.g; })[0];
        if (hit) return hit;
        var same = list.filter(function (x) { return x.addon === p.a; });
        // kept by an older version, without quality or size
        if (p.q === undefined) return same.filter(function (x) { return String(x.s.name || "") === p.n; })[0] || null;
        var best = null, bestD = Infinity;
        same.forEach(function (x) {
            var t = textOf(x), z = gigs(t);
            if (qualityOf(t) !== p.q) return;
            var d = (p.z && z ? Math.abs(Math.log(z / p.z)) : p.z || z ? 1 : 0) + (String(x.s.name || "") === p.n ? 0 : 0.1);
            if (d < bestD) { bestD = d; best = x; }
        });
        return best;
    }
    /* A series' pick made by hand. Before 1.5.0.81 the first stream played was kept as one too, with nothing to tell
       them apart: those are left out. */
    function seriesPick(key) { var p = key && picks[key]; return p && p.m ? p : null; }
    function parseUrl(url) {
        var m = String(url).match(/^stremio:([^:]+):(movie|series):(.+)$/);
        if (!m) return null;
        var s = src0(m[1]);
        if (!s || s.off) s = account();
        return { src: s, type: m[2], id: decodeURIComponent(m[3]) };
    }
    function canonUrl(url) {
        var u = parseUrl(url);
        if (!u || !u.src) return url;
        var id = u.id;
        if (/^tmdb:/.test(id)) {
            var known = imdbs[hk(u.type, id.slice(5))];
            if (known) id = known;
        }
        return "stremio:" + u.src.id + ":" + u.type + ":" + encodeURIComponent(id);
    }
    function extractHash(link) {
        var m = String(link || "").match(/\b([a-f0-9]{40})\b/i);
        return m ? m[1].toLowerCase() : "";
    }
    function hashFailKey(link) {
        var h = extractHash(link);
        if (!h) return "";
        var m = String(link || "").match(/^debrid:\/\/(rd|tb)\//i);
        return (m ? m[1].toLowerCase() : "st") + ":" + h;
    }
    /* A title's versions, the best first (asked again after 10 minutes: a debrid link does not last) */
    /* fork: only Full HD and 4K, never a camera or screener copy (nothing else is listed or played) */
    /* fork: a camera/theater/betting-ad copy, including underscore-separated tags (_HDCAM_, HQ-S-Print, HQ-HDRip, Pre-HDRip, 1xBet…). A file's ".ts" ending is not one. */
    var CAM = /(?:^|[^a-z])((?:hd|hq|new|clean|pro)?[-_.]?cam(?:[-_.]?(?:rip|hd|v\d))?|(?:hd|hq)?[-_.]?(?:ts|tc)(?:[-_.]?rip)?|hdts\w*|hdtc\w*|hqts\w*|hqtc\w*|telesync|tele(?:sync|cine|scr(?:een)?)|pre[-_.]?(?:dvd|hd)(?:rip)?|pdvd|hq[-_.]?(?:hdrip|dvdscr|s[-_.]?print|print|line)|s[-_.]?print|hall[-_.]?print|theat(?:er|re)[-_. ]?print|(?:dvd|hd|web|bd)?scr(?:eener)?|workprint|1x[-_.]?bet|melbet|linebet|mic[-_.]?dub(?:bed)?)(?:$|[^a-z])/i;
    function isCam(t) { return CAM.test(String(t || "").replace(/\.(m2)?ts(?=\s|$)/ig, " ")); }
    /* fork: a release that names no quality but is a home release (WEB-DL, WEBRip, BluRay…): 720p or better (Indonesian titles) */
    var HOME_SRC = /\b(web-?dl(?:-?rip)?|web-?rip|webrip|bluray|blu-ray|bd-?rip|br-?rip|hdrip|amzn|nf|dsnp)\b/i;
    function goodQ(x, ok720) {
        var t = textOf(x), q = qualityOf(t);
        if (isCam(t)) return false;
        return q === "2160p" || q === "1440p" || q === "1080p" || (ok720 === true && (q === "720p" || (!q && HOME_SRC.test(t))));
    }
    function hqOnly(l, ok720) { return (l || []).filter(function (x) { return goodQ(x, ok720); }); }
    function finish(r, type, id, src) {
        var im = String(id || "").split(":")[0], ok720 = type === "series" || !!(TV.stremio.allow720 && (TV.stremio.allow720("", im) || keysOfImdb(im).some(function (k) { return TV.stremio.allow720(k, im); })));   // fork: 720p allowed for all series + Indonesian movies
        var titleInfo = lookupTitle(type, "", im);
        var bonus = TV.stremio.bonus || function () { return 0; };   // fork: js/telugu.js puts a Telugu title's Telugu streams first
        var origP = (r.playable || []).filter(function (x) { return matchesTitle(x, type, titleInfo); });
        var origO = (r.others || []).filter(function (x) { return matchesTitle(x, type, titleInfo); });
        var given = (r.playable || []).concat(r.others || []);
        r.playable = hqOnly(origP, ok720); r.others = hqOnly(origO, ok720);
        // what the addons and scrapers gave and what was left out, for the diagnostic log (a finished answer only)
        if (TV.vodTrace && given.length && !r.traced && given.length > r.playable.length + r.others.length) {
            r.traced = true;
            TV.vodTrace("VERSIONS", "id=" + id + " given=" + given.length + " kept=" + (r.playable.length + r.others.length) + " left out: " +
                given.filter(function (x) { return r.playable.indexOf(x) < 0 && r.others.indexOf(x) < 0; }).slice(0, 5)
                    .map(function (x) { return textOf(x).replace(/\s+/g, " ").slice(0, 90); }).join(" | "));
        }
        // fork: if a preferred-language stream (e.g. Telugu series) is only available in 720p/WEB-DL while other dubs are 1080p, keep those preferred-language streams too
        if (!ok720 && TV.stremio.bonus && !r.playable.some(function (x) { return bonus(textOf(x), id) > 0; })) {
            var extraP = hqOnly(origP, true).filter(function (x) { return bonus(textOf(x), id) > 0 && r.playable.indexOf(x) < 0; });
            if (extraP.length) r.playable = r.playable.concat(extraP);
            var extraO = hqOnly(origO, true).filter(function (x) { return bonus(textOf(x), id) > 0 && r.others.indexOf(x) < 0; });
            if (extraO.length) r.others = r.others.concat(extraO);
        }
        r.playable.forEach(function (x) {
            x.te = bonus(textOf(x), id); x.score = score(x, titleInfo) + x.te; x.label = describe(x);
            if (x.link) noteStreamMeta(x.link, streamFullText(x));
        });
        r.playable.sort(function (a, b) { return b.score - a.score || a.order - b.order; });
        var seenLinks = {};
        r.playable = r.playable.filter(function (x) {
            if (!x || !x.link) return false;
            if (seenLinks[x.link]) return false;
            seenLinks[x.link] = 1;
            return true;
        });
        (r.others || []).forEach(function (x) { x.te = bonus(textOf(x), id); x.score = score(x, titleInfo) + x.te; x.label = describe(x); });
        (r.others || []).sort(function (a, b) { return b.score - a.score || a.order - b.order; });
        r.showKey = type === "series" ? id.split(":")[0] : "";
        r.noServer = !serverOf(src);
        return r;
    }
    var inflightVersions = {};
    /* onPart(r): the versions so far, as each addon answers (the title's page fills its Versions as they come) */
    function versions(url, onPart) {
        var u = parseUrl(url);
        if (!u) return Promise.reject(new Error("bad Stremio address"));
        if (!u.src) return Promise.reject(new Error(T("This playlist is no longer there.")));
        // known by its TMDB id only: Stremio's addons want its IMDb id
        if (/^tmdb:/.test(u.id)) return imdbOf(u.type, u.id.slice(5), null, true).then(function (imdb) {
            if (!imdb) return { playable: [], others: [], any: false, showKey: "", noServer: !serverOf(u.src) };
            return versions("stremio:" + u.src.id + ":" + u.type + ":" + encodeURIComponent(imdb), onPart);
        });
        var keyUrl = "stremio:" + u.src.id + ":" + u.type + ":" + encodeURIComponent(u.id);
        var c = cache[keyUrl];
        if (c && Date.now() - c.at < (c.ttl || 600000)) return Promise.resolve(c.r);
        if (inflightVersions[keyUrl]) {
            var inf = inflightVersions[keyUrl];
            if (onPart) {
                inf.listeners.push(onPart);
                if (inf.lastPart) { try { onPart(inf.lastPart); } catch (e) {} }
            }
            return inf.promise;
        }
        var entry = { listeners: onPart ? [onPart] : [], lastPart: null, promise: null };
        entry.promise = engine(false).then(function () {
            return streams(u.src, u.type, u.id, function (p) {
                var done = finish(p, u.type, u.id, u.src);
                entry.lastPart = done;
                entry.listeners.forEach(function (fn) { try { fn(done); } catch (e) {} });
            });
        }).then(function (r) {
            delete inflightVersions[keyUrl];
            finish(r, u.type, u.id, u.src);
            // Do not misclassify a temporary failure as a definitive negative for this title.
            if (r.incomplete && !r.playable.length && !r.others.length) {
                var error = new Error("Stream providers temporarily unavailable. Please try again later.");
                error.temporary = true;
                throw error;
            }
            if (r.incomplete && !r.playable.length) return r;
            // fork: if a title opened with 0 playable streams, clear any stale "yes" entry in stremioHas so it drops from the VOD rows
            // (a series: only its first episode says that; the newest one not kept by the debrid service yet took the whole show off Home)
            if (!r.playable.length && (u.type !== "series" || /:1:1$/.test(u.id))) {
                var im = String(u.id || "").split(":")[0], ks = keysOfImdb(im), cleared = false;
                ks.forEach(function (k) {
                    [k, k + "~720"].forEach(function (hk2) {
                        if (has[hk2] && has[hk2][0]) { has[hk2] = [0, jitterNow(HAS_NO), 0]; cleared = true; }
                    });
                });
                if (cleared) { keepSoon(); told(); }
            }
            // the other way round: a title Home left out for want of a source has one after all (Play / Versions ask more indexes)
            if (r.playable.length) {
                var found = false, top = r.playable[0];
                keysOfImdb(String(u.id || "").split(":")[0]).forEach(function (k) {
                    var hk3 = k + (low(u.type, k.slice(1)) ? "~720" : "");
                    if (has[hk3] && !has[hk3][0]) { has[hk3] = [1, jitterNow(HAS_OK), 0, badgeOf(textOf(top)), languagesOf(audioTextOf(textOf(top))).join(",")]; found = true; }
                });
                if (found) { keepSoon(); told(); }
            }
            cache[keyUrl] = { at: Date.now(), ttl: r.incomplete ? 60000 : 600000, r: r };
            return r;
        }, function (err) {
            delete inflightVersions[keyUrl];
            throw err;
        });
        inflightVersions[keyUrl] = entry;
        return entry.promise;
    }
    /* The version chosen on the title's page: played now, and next time for this title */
    function choose(url, x) {
        var cu = canonUrl(url);
        chosen[cu] = x.link;
        if (x && x.link) noteStreamMeta(x.link, streamFullText(x));
        var r = cache[cu] && cache[cu].r;
        if (r && r.showKey) remember(r.showKey, x);
        else remember("t:" + cu, x);
    }
    function chosenOf(url) { return chosen[canonUrl(url)] || chosen[url] || ""; }
    /* Stremio for every title: the linked account, a title's Stremio address from its IMDb id (a movie "tt…", an episode
       "tt…:season:episode"), and whether a Stremio version was chosen for it (Play then takes it before the playlist's) */
    // a Stremio account switched off in Settings (#58) counts as none: no streams, no titles of its addons
    function hasStremioAccount() {
        return TV.data.sources().some(function (x) { return x.type === "stremio" && !x.off && x.authKey && (x.addons || []).length; });
    }
    function account() {
        var a = TV.data.sources().filter(function (x) { return x.type === "stremio" && !x.off && x.authKey && (x.addons || []).length; })[0] || null;
        if (a) return a;
        return hasNativeDebrid() ? { id: "aura-debrid", type: "stremio", name: "Aura Scrapers", addons: [] } : null;
    }
    function urlFor(type, id) { var a = account(); return a && id ? "stremio:" + a.id + ":" + type + ":" + encodeURIComponent(id) : ""; }
    function prefers(url) { var cu = canonUrl(url); return !!url && !!(chosen[cu] || chosen[url] || picks["t:" + cu] || picks["t:" + url]); }
    function isPick(url, x) {
        var cu = canonUrl(url);
        if (chosen[cu] || chosen[url]) return (chosen[cu] || chosen[url]) === x.link;
        var p = picks["t:" + cu] || picks["t:" + url];
        if (!p) return false;
        var r = cache[cu] && cache[cu].r, list = r && r.playable && r.playable.indexOf(x) >= 0 ? r.playable : [x];
        return pickedIn(p, list) === x;
    }
    /* Back to the playlist's version for this title */
    function forget(url) {
        var cu = canonUrl(url);
        delete chosen[cu]; delete chosen[url];
        var changed = false;
        if (picks["t:" + cu]) { delete picks["t:" + cu]; changed = true; }
        if (picks["t:" + url]) { delete picks["t:" + url]; changed = true; }
        if (changed) TV.save("stremioPicks", picks);
    }
    /* A series' episodes as Stremio knows them (Cinemeta's), for the ones your playlist misses */
    function episodes(imdb) {
        var a = account();
        if (!a || !imdb) return Promise.resolve([]);
        return metaOf(a, "series", imdb).then(function (m) {
            return ((m && m.videos) || []).filter(function (v) { return v && v.id && v.season !== undefined && v.season !== null && +v.season > 0; }).map(function (v) {
                return { id: "st:" + v.id, season: +v.season, episode: +(v.episode || v.number || 0), title: v.title || v.name || "", url: "stremio:" + a.id + ":series:" + encodeURIComponent(v.id),
                         image: v.thumbnail || "", plot: v.overview || v.description || "", released: v.released || "" };
            });
        }, function () { return []; });
    }
    var resolvedDebrid = {}, resolvingDebrid = {};
    var RESOLVED_DEBRID_TTL = 15 * 60 * 1000;
    function isDebridUri(u) { return /^debrid:\/\//i.test(String(u || "")); }
    // Account holds must not mark individual releases as bad or suppress other providers.
    var providerBlocks = {}, tbDenied = "TorBox API access denied by plan";
    function debridProvider(link) {
        var m = /^debrid:\/\/(tb|rd)\//i.exec(String(link));
        return m ? m[1].toLowerCase() : "";
    }
    function blockedReason(link) {
        var hold = providerBlocks[debridProvider(link)];
        return hold && Date.now() < hold.until ? hold.message : "";
    }
    function providerError(err) {
        return err && (err.message === tbDenied || /^(TorBox|Real-Debrid) API cooling down$/.test(err.message));
    }
    function resolveLink(link) {
        if (isDebridUri(link)) {
            var blocked = blockedReason(link);
            if (blocked) return Promise.reject(new Error(blocked));
            var hit = resolvedDebrid[link];
            if (hit && (Date.now() - hit.at) < RESOLVED_DEBRID_TTL) {
                return Promise.resolve(hit.url);
            }
            if (!TV.ANDROID || !global.APLAndroid || !global.APLAndroid.resolveDebridAsync) {
                return Promise.reject(new Error("Debrid resolution failed"));
            }
            var active = resolvingDebrid;
            if (active[link]) return active[link];
            var request = auraCall(function (reqId) {
                global.APLAndroid.resolveDebridAsync(reqId, link);
            }, 30000).then(function (res) {
                if (active !== resolvingDebrid) throw new Error("Provider configuration changed");
                if (res && res.url && !res.error) {
                    resolvedDebrid[link] = { url: res.url, at: Date.now() };
                    return res.url;
                }
                if (/^debrid:\/\/tb\//i.test(link) && /TorBox (?:API access denied by plan|error \(403\): API feature not available on your plan)/i.test(res && res.error || "")) {
                    providerBlocks.tb = { message: tbDenied, until: Number(res.retryAt) || Date.now() + 60000 };
                    TV.log("TorBox plan denied API access. Pausing TorBox.");
                    throw new Error(tbDenied);
                }
                var provider = debridProvider(link);
                if (provider && res && Number(res.retryAt) > Date.now()) {
                    var message = (provider === "tb" ? "TorBox" : "Real-Debrid") + " API cooling down";
                    providerBlocks[provider] = { message: message, until: Number(res.retryAt) };
                    throw new Error(message);
                }
                throw new Error((res && res.error) || "Debrid resolution failed");
            });
            active[link] = request;
            function done() { delete active[link]; }
            request.then(done, done);
            return request;
        }
        return isLocalLink(link) ? engine().then(function () { return link; }) : Promise.resolve(link);
    }
    function resolve(url) {
        TV.stremio._lastLink = "";
        TV.stremio._lastStreamText = "";
        if (isDebridUri(url)) return resolveLink(url).then(function (u) {
            TV.stremio._lastLink = url;
            TV.stremio._lastStreamText = streamTextByLink[url] || "";
            return u;
        });
        var cu = canonUrl(url);
        var pickedLink = chosen[cu] || chosen[url];
        if (pickedLink) {
            return resolveLink(pickedLink).then(function (u) {
                TV.stremio._lastLink = pickedLink;
                TV.stremio._lastStreamText = streamTextByLink[pickedLink] || "";
                return u;
            }).catch(function (err) {
                if (providerError(err)) throw err;
                markFailed(pickedLink);
                forget(cu);
                TV.toast("Not cached · trying next link…");
                return resolve(cu);
            });
        }
        var u = parseUrl(cu);
        if (u && u.src && /^tmdb:/.test(u.id)) return imdbOf(u.type, u.id.slice(5), null, true).then(function (imdb) {
            if (!imdb) {
                var e0 = new Error(u.src.id === "aura-debrid" ? "No playable stream found for this title." : T("Your Stremio addons found nothing that plays on a TV for this title."));
                e0.exhausted = true;
                throw e0;
            }
            return resolve("stremio:" + u.src.id + ":" + u.type + ":" + encodeURIComponent(imdb));
        });
        var keyUrl = u && u.src ? "stremio:" + u.src.id + ":" + u.type + ":" + encodeURIComponent(u.id) : cu;
        var fetchR;
        if (!cache[keyUrl] && inflightVersions[keyUrl]) {
            var inf = inflightVersions[keyUrl];
            fetchR = new Promise(function (res, rej) {
                var done = false, waitT = null;
                function finishEarly(r) { if (done) return; done = true; clearTimeout(waitT); res(r); }
                function checkPart(p) {
                    if (done || !p || !p.playable || !p.playable.length) return;
                    if (!waitT) waitT = setTimeout(function () { finishEarly(inf.lastPart || p); }, 1200);
                }
                inf.listeners.push(checkPart);
                if (inf.lastPart) checkPart(inf.lastPart);
                inf.promise.then(finishEarly, function (err) {
                    if (done) return;
                    done = true; clearTimeout(waitT);
                    if (inf.lastPart && inf.lastPart.playable && inf.lastPart.playable.length) res(inf.lastPart);
                    else rej(err);
                });
            });
        } else {
            fetchR = versions(keyUrl);
        }
        return fetchR.then(function (r) {
            /* fork: no reading of this device's speed, or an old one: 2 s of the best link first (js/netspeed.js) */
            var NS = TV.netSpeed, top = r && r.playable && r.playable[0];
            if (!NS || !NS.stale() || !TV.ANDROID || !top || !isDebridUri(top.link)) return r;
            TV.toast(T("Checking connection speed…"));
            return resolveLink(top.link).then(function (real) { return NS.probe(real); }).then(function () { return r; }, function () { return r; });
        }).then(function (r) {
            var list = r.playable;
            if (!list.length) {
                var e1 = new Error(r.any && r.noServer ? T("Your Stremio addons only found torrents. Set a Stremio streaming server in this playlist's settings to play them.")
                    : (u && u.src && u.src.id === "aura-debrid" ? "No playable stream found for this title." : T("Your Stremio addons found nothing that plays on a TV for this title.")));
                e1.exhausted = true;
                throw e1;
            }
            // Order candidates: preferred pick first, then remaining best links, capped at 5 attempts max
            var p = seriesPick(r.showKey) || picks["t:" + keyUrl] || picks["t:" + url];
            var same = pickedIn(p, list);
            var ordered = same ? [same].concat(list.filter(function (x) { return x !== same; })) : list.slice();
            /* fork: the best streams this connection keeps up with first, the heavier ones after, lightest first.
               Only the order changes: a manual pick in Versions still wins and every link stays in the list. */
            var budget = !same && TV.netSpeed ? TV.netSpeed.budgetGigs(u && u.type) : 0;
            if (budget > 0) {
                var fits = [], over = [];
                ordered.forEach(function (x) { var g = gigs(textOf(x)); if (!g || g <= budget) fits.push(x); else over.push(x); });
                over.sort(function (a, b) { return gigs(textOf(a)) - gigs(textOf(b)); });
                if (over.length) TV.log("stremio: speed " + Math.round(TV.netSpeed.estimate()) + " Mbps, up to " + budget.toFixed(1) + " GB first, " + over.length + " heavier after");
                ordered = fits.concat(over);
            }
            if (!same && sessionMaxGigs > 0 && (sessionMaxKey === keyUrl || sessionMaxKey === url) && (Date.now() - sessionMaxAt) < 1200000) {
                var comfy = [], heavy = [];
                ordered.forEach(function (x) {
                    var g = gigs(textOf(x));
                    if (!g || g <= sessionMaxGigs * 1.25) comfy.push(x); else heavy.push(x);
                });
                if (comfy.length) ordered = comfy.concat(heavy);
            } else if (sessionMaxKey && sessionMaxKey !== keyUrl && sessionMaxKey !== url) {
                sessionMaxGigs = 0; sessionMaxKey = ""; sessionMaxAt = 0;
            }
            var nowFail = Date.now();
            var fresh = ordered.filter(function (x) {
                var fAt = failedDebrid[x.link];
                if (fAt && (nowFail - fAt) <= FAILED_DEBRID_TTL) return false;
                var hkF = hashFailKey(x.link), fhAt = hkF && failedHashes[hkF];
                return !fhAt || (nowFail - fhAt) > FAILED_DEBRID_TTL;
            });
            if (!fresh.length) {
                var e2 = new Error("All available links were uncached or unavailable.");
                e2.exhausted = true;
                return Promise.reject(e2);
            }
            // Deduplicate identical infoHashes for the same provider when building failover candidates
            var seenH = {}, distinct = [];
            fresh.forEach(function (x) {
                var hkF = hashFailKey(x.link);
                if (hkF && seenH[hkF]) return;
                if (hkF) seenH[hkF] = 1;
                distinct.push(x);
            });
            var available = distinct.length ? distinct : fresh, attempted = Object.create(null);
            var candidates = available.filter(function (x) { return !blockedReason(x.link); }).slice(0, 5);
            var idx = 0, lastErr = candidates.length ? null : new Error(blockedReason(available[0].link));
            function tryNext() {
                if (idx >= candidates.length) {
                    var e3 = lastErr || new Error("No playable stream found after " + candidates.length + " links.");
                    e3.exhausted = true;
                    return Promise.reject(e3);
                }
                var x = candidates[idx++];
                attempted[x.link] = true;
                if (idx > 1) TV.toast("Link " + (idx - 1) + " unavailable · trying next (" + idx + "/" + candidates.length + ")…");
                TV.log("stremio: trying " + idx + "/" + candidates.length + " " + x.label);
                return resolveLink(x.link).then(function (resolved) {
                    TV.stremio._lastLink = x.link;
                    TV.stremio._lastStreamText = streamFullText(x);
                    return resolved;
                }, function (err) {
                    lastErr = err;
                    if (providerError(err)) {
                        // Another provider may be below the first five entries.
                        candidates = candidates.slice(0, idx).concat(available.filter(function (v) {
                            return !attempted[v.link] && !blockedReason(v.link);
                        }).slice(0, 5 - idx));
                        return tryNext();
                    }
                    markFailed(x.link);
                    TV.log("stremio: link " + idx + " failed: " + (err && err.message || err));
                    return tryNext();
                });
            }
            return tryNext();
        });
    }

    var sessionMaxGigs = 0, sessionMaxKey = "", sessionMaxAt = 0;
    function rememberComfort(stream, url) {
        if (!stream) return;
        var g = gigs(textOf(stream));
        if (g > 0) {
            sessionMaxGigs = (sessionMaxKey === (url || "") && sessionMaxGigs > 0) ? Math.min(sessionMaxGigs, g) : g;
            sessionMaxKey = url || "";
            sessionMaxAt = Date.now();
        }
    }
    function nextStepDown(stremioUrl, currentLink, listOverride) {
        var list = listOverride;
        if (!list) {
            var c = stremioUrl && cache[stremioUrl];
            if (!c && stremioUrl) {
                // Match resolved imdb URL if cached under stremio:<src>:<type>:<imdb>
                var keys = Object.keys(cache);
                for (var ki = keys.length - 1; ki >= 0; ki--) {
                    var pl = cache[keys[ki]] && cache[keys[ki]].r && cache[keys[ki]].r.playable;
                    if (pl && pl.some(function (x) { return x.link === currentLink; })) { list = pl; break; }
                }
            } else if (c && c.r && c.r.playable) {
                list = c.r.playable;
            }
        }
        if (!list || list.length < 2) return null;
        var cur = list.filter(function (x) { return x.link === currentLink; })[0] || list[0];
        var curT = cur ? textOf(cur) : "", curQ = qualityOf(curT), curG = gigs(curT);
        var nowF = Date.now();
        var avail = list.filter(function (x) {
            if (!x || !x.link || x.link === currentLink) return false;
            var fAt = failedDebrid[x.link];
            return !fAt || (nowF - fAt) > FAILED_DEBRID_TTL;
        });
        if (!avail.length) return null;
        function pickBest(arr) { return arr && arr.length ? arr[0] : null; }
        function makeResult(x, prefix) {
            var sz = sizeOf(textOf(x));
            return { stream: x, label: prefix + (sz ? " (" + sz + ")" : "") };
        }
        if (curQ === "2160p" || curQ === "1440p") {
            var lighter4k = pickBest(avail.filter(function (x) {
                var t = textOf(x), q = qualityOf(t), g = gigs(t);
                return (q === "2160p" || q === "1440p") && g > 0 && (curG > 0 ? g <= curG * 0.65 : g <= 18);
            }));
            if (lighter4k) return makeResult(lighter4k, "Switch to lighter 4K");
            var best1080 = pickBest(avail.filter(function (x) { return qualityOf(textOf(x)) === "1080p"; }));
            if (best1080) return makeResult(best1080, "Switch to 1080p");
        }
        var lighter1080 = curQ === "1080p" && curG > 0 ? pickBest(avail.filter(function (x) {
            var t = textOf(x), q = qualityOf(t), g = gigs(t);
            return q === "1080p" && g > 0 && g <= curG * 0.65;
        })) : null;
        if (lighter1080) return makeResult(lighter1080, "Switch to lighter 1080p");
        var any1080 = pickBest(avail.filter(function (x) { return qualityOf(textOf(x)) === "1080p"; }));
        if (any1080 && curQ !== "720p") return makeResult(any1080, "Switch to 1080p");
        var any720 = pickBest(avail.filter(function (x) { return qualityOf(textOf(x)) === "720p"; }));
        if (any720) return makeResult(any720, "Switch to 720p");
        return makeResult(avail[0], "Try another link");
    }

    function markFailed(link) {
        if (!link) return;
        var now = Date.now();
        failedDebrid[link] = now;
        var hkF = hashFailKey(link);
        if (hkF) failedHashes[hkF] = now;
        delete resolvedDebrid[link];
    }
    /* A new address for a debrid file already playing: TorBox's stop answering after 3 hours (js/player.js) */
    function renewLink(link) {
        if (!isDebridUri(link)) return Promise.reject(new Error("not a debrid link"));
        delete resolvedDebrid[link];
        return resolveLink(link);
    }
    TV.stremio = { renewLink: renewLink, setMediaFusion: setMediaFusion, synopsis: synopsis, load: load, seriesInfo: seriesInfo, info: info, resolve: resolve, versions: versions, choose: choose, chosen: chosenOf, markFailed: markFailed, nextStepDown: nextStepDown, parseBadges: parseBadges, rankedCandidates: rankedCandidates, rememberComfort: rememberComfort, noteStreamMeta: noteStreamMeta, _lastLink: "", _lastStreamText: "",
                   link: { create: linkCreate, read: linkRead }, user: user, serverOf: serverOf, engine: engine, engineReady: engineReady, stremioInstalled: stremioInstalled, openStremio: openStremio,
                   addons: addons, install: install, remove: remove, move: move, catalog: catalog, kinds: kinds, configurable: configurable,
                   configureUrl: configureUrl, isAddonUrl: isAddonUrl, search: search,
                   account: account, urlFor: urlFor, prefers: prefers, isPick: isPick, forget: forget, episodes: episodes,
                   imdbOf: imdbOf, knownHas: knownHas, confirmedHas: confirmedHas, wantHas: wantHas, wantHasImdb: wantHasImdb, onHas: onHas, onClear: onClear,
                   auraCall: auraCall, debridStatus: debridStatus, hasNativeDebrid: hasNativeDebrid, hasStremioAccount: hasStremioAccount, rememberTitle: rememberTitle, rememberTmdb: rememberTmdb, resolveLink: resolveLink,
                   isCam: isCam, cinemetaFind: cinemetaFind, badge: badge, langsOf: langsOf, hasStats: hasStats, clearHas: clearHas, clearMisses: clearMisses,
                   _test: { goodQ: goodQ, languagesOf: languagesOf, score: score, describe: describe, badgeOf: badgeOf, matchesTitle: matchesTitle, nextStepDown: nextStepDown, addonMatchesLang: addonMatchesLang, probeAddonsOf: probeAddonsOf, isNonVideoAddon: isNonVideoAddon, isAioAddon: isAioAddon, isSoftHostRateLimit: isSoftHostRateLimit, addonIsDown: addonIsDown, noteAddonErr: noteAddonErr, checkHas: checkHas, canonUrl: canonUrl, parseUrl: parseUrl, hashFailKey: hashFailKey,
                           setHasEntry: function (k, e) { has[k] = e; }, queued: function () { return hasQueue.map(function (j) { return j.k + (j.stale ? ":stale" : ""); }); },
                           deepQueued: function () { return deepQueue.map(function (j) { return j.k; }); },
                           freshWaiting: freshWaiting, syncCatalog: syncCatalog, catalogOn: function () { return catalogOn; }, catalogActive: catalogActive,
                           onVisibilityChange: onVisibilityChange, nativeScraperHosts: function () { return NATIVE_SCRAPER_HOSTS.slice(); },
                           setPace: function (sharedGapMs) { SHARED_GAP = sharedGapMs; lastSharedAt = 0; lastNativeAt = 0; } } };   // fork: isCam, cinemetaFind (js/telugu.js, js/world.js)
})(window);
