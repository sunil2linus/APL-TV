/* ============================================================
   core.js: small shared tools.
   DOM helpers, preferences, IndexedDB cache, HTTP, interface sounds
   (the same as APL Launcher), toast, icons, remote keys, time.
   ES5 only: the app must also run on Tizen 6 screens.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV = global.TV || {};
    var T = TV.t;
    /* Where APL TV runs: a Samsung screen (Tizen), an LG TV (webOS), or the PC preview */
    TV.TIZEN = !!global.tizen;
    TV.WEBOS = !TV.TIZEN && !!(global.PalmSystem || global.PalmServiceBridge || global.webOSSystem);
    TV.IOS = !TV.TIZEN && !TV.WEBOS && !!(global.APLAndroid && global.APLAndroid.platform && global.APLAndroid.platform() === "ios");
    TV.ANDROID = !TV.TIZEN && !TV.WEBOS && !!global.APLAndroid;      // the Android app (android/) and iOS wrapper (ios/), js/android.js
    TV.PREVIEW = !TV.TIZEN && !TV.WEBOS && !TV.ANDROID;
    TV.PLATFORM = TV.TIZEN ? "tizen" : TV.WEBOS ? "webos" : TV.IOS ? "ios" : TV.ANDROID ? "android" : "preview";
    /* A device with little memory (a Fire TV Stick has 1 GB for everything, 0.2 free while a channel plays): the page
       was stopped by Android when the playlist's refresh came on top of the video and the guides. TV.LOW_RAM is what the
       device says; TV.SMALL (below, with Settings > Display > Light Mode) keeps the heavy work away from playback
       (js/data.js, js/epg.js, js/home.js; Helper.java and Player.java do the same on their side).
       1 GB: light; 2 GB or more: normal (an Android device under 1.6 GB). Android TV and Fire TV only: Samsung and LG
       TVs stay as they are. */
    TV.RAM_MB = 0;
    TV.LOW_RAM = (function () {
        try {
            /* Android's own "low-RAM device" counts too (a crash report: a Hisense of 1.8 GB that Android calls low-RAM,
               closed during a movie with Light Mode off) */
            if (TV.ANDROID && global.APLAndroid.memory) { var m = JSON.parse(global.APLAndroid.memory() || "{}"); TV.RAM_MB = m.total || 0; if (TV.IOS) return false; return (TV.RAM_MB > 0 && TV.RAM_MB < 1600) || m.small === true; }
            if (TV.IOS) return false;
            // an older Android package: the browser's own figure, rounded down (1 = 1 to 2 GB)
            var dm = global.navigator.deviceMemory;
            if (TV.ANDROID && dm) { TV.RAM_MB = dm * 1024; return dm <= 1; }
        } catch (e) {}
        return false;
    })();
    TV.SMALL = TV.LOW_RAM;          // until Settings are read (below)
    if (TV.PREVIEW) { document.body.classList.add("is-preview"); document.documentElement.style.background = "#000"; }
    if (TV.IOS) {
        document.documentElement.classList.add("is-ios");
        if (document.body) document.body.classList.add("is-ios");
    }
    if (TV.WEBOS) {
        document.documentElement.classList.add("is-webos");
        var avObj = document.getElementById("av");          // Samsung's video plane: nothing to do on LG
        if (avObj && avObj.parentNode) avObj.parentNode.removeChild(avObj);
    }
    /* webOS system calls (luna://…). onMsg gets each answer; a subscription keeps coming while the
       returned bridge is kept. */
    TV.luna = function (uri, params, onMsg) {
        var B = global.PalmServiceBridge;
        if (!B) { if (onMsg) setTimeout(function () { onMsg({ returnValue: false, errorText: "no webOS" }); }, 0); return null; }
        var b = new B();
        b.onservicecallback = function (txt) { var m = {}; try { m = JSON.parse(txt); } catch (e) {} if (onMsg) onMsg(m); };
        b.call(uri, JSON.stringify(params || {}));
        return b;
    };
    /* Tizen 6.0 (2021 TVs, Chromium 76) has no flex gap: the items of a row would touch.
       There the class no-gap spaces them with margins instead (rules generated at the end of tv2.css). */
    (function () {
        var f = document.createElement("div");
        f.style.display = "flex"; f.style.flexDirection = "column"; f.style.rowGap = "1px"; f.style.position = "absolute";
        f.appendChild(document.createElement("div")); f.appendChild(document.createElement("div"));
        document.body.appendChild(f);
        var works = f.scrollHeight === 1;
        document.body.removeChild(f);
        if (works && !global.TV_NO_GAP) return;
        document.documentElement.classList.add("no-gap");
        /* A margin can only space elements: a bare text next to an icon ("<svg>Play", "IMDb 7,7") is put in a
           span, so the icon and its text keep their space too. Only on these screens. */
        if (!global.MutationObserver) return;
        function isIcon(n) { return n && (n.nodeName === "svg" || n.nodeName === "SVG" || n.nodeName === "IMG"); }
        function wrap(t) {
            if (!t || t.nodeType !== 3 || !t.parentNode || !/\S/.test(t.nodeValue)) return;
            if (!isIcon(t.previousSibling) && !isIcon(t.nextSibling)) return;
            var s = document.createElement("span");
            t.parentNode.insertBefore(s, t); s.appendChild(t);
        }
        function scan(n) {
            if (n.nodeType === 3) { wrap(n); return; }
            if (n.nodeType !== 1) return;
            if (isIcon(n)) { wrap(n.previousSibling); wrap(n.nextSibling); }
            var icons = n.querySelectorAll("svg, img");
            for (var i = 0; i < icons.length; i++) { wrap(icons[i].previousSibling); wrap(icons[i].nextSibling); }
        }
        new MutationObserver(function (list) {
            for (var i = 0; i < list.length; i++) for (var j = 0; j < list[i].addedNodes.length; j++) scan(list[i].addedNodes[j]);
        }).observe(document.body, { childList: true, subtree: true });
        scan(document.body);
    })();

    /* ---------- DOM ---------- */
    TV.$ = function (id) { return document.getElementById(id); };
    TV.el = function (tag, cls, html) {
        var e = document.createElement(tag);
        if (cls) e.className = cls;
        if (html !== undefined && html !== null) e.innerHTML = html;
        return e;
    };
    TV.esc = function (s) {
        return String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, function (c) {
            return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
        });
    };
    /* TMDB pictures at the size they are shown. Providers give "original", "w500" or "w600_and_h900_bestv2"
       (600 x 900 for a cover shown 220 px wide: three times the pixels to decode and draw) */
    var SMALLER = { w342: "w185", w500: "w342", w780: "w500", w1280: "w780", original: "w780" };     // little memory: covers of a third of the pixels
    TV.sized = function (u, w, exact) { if (!exact && TV.SMALL && SMALLER[w]) w = SMALLER[w]; return u ? String(u).replace(/(image\.tmdb\.org\/t\/p\/)[^\/]+\//, "$1" + w + "/") : u; };
    TV.bgUrl = function (u, poster) {
        var compact = TV.SMALL || (TV.ANDROID && (TV.LOW_RAM || !TV.RAM_MB || TV.RAM_MB < 2304));
        return TV.sized(u, poster ? (compact ? "w500" : "w780") : (compact ? "w1280" : "original"), true);
    };
    /* Apple's activity indicator: eight rounded bars around a centre, the brightest one going round (the whole turns
       in eight steps on a layer of its own: nothing is painted again while it turns) */
    TV.spinner = function (size) { return "<span class='aspin' style='width:" + (size || 64) + "px;height:" + (size || 64) + "px'><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>"; };
    TV.cssUrl = function (u) { return u ? 'url("' + String(u).replace(/["\\\n]/g, "") + '")' : "none"; };
    TV.clamp = function (v, a, b) { return v < a ? a : (v > b ? b : v); };

    /* ---------- storage ---------- */
    var PFX = "apltv.";
    /* Read once from the screen's storage, then from memory (favorites, resume points… are read for every card) */
    var memo = {};
    /* Profiles (js/profiles.js): a few keys (resume, My List, favorites…) belong to the profile watching.
       TV.storeKey maps them to "p:<id>:<key>" for any profile but the default one, which keeps the bare keys. */
    TV.storeKey = function (key) { return key; };
    TV.load = function (key, fallback) {
        key = TV.storeKey(key);
        if (Object.prototype.hasOwnProperty.call(memo, key)) return memo[key] === null ? fallback : memo[key];
        try { var v = global.localStorage.getItem(PFX + key); memo[key] = v === null ? null : JSON.parse(v); } catch (e) { memo[key] = null; }
        return memo[key] === null ? fallback : memo[key];
    };
    // Only discard regenerable lists. The discovery snapshot can be the only copy
    // on devices without durable IndexedDB. Never remove the previous value first.
    TV.writeLocal = function (key, raw) {
        try {
            var ls = global.localStorage;
            try { ls.setItem(key, raw); return true; } catch (e) {
                if (e.name !== "QuotaExceededError" && e.name !== "NS_ERROR_DOM_QUOTA_REACHED" &&
                    e.code !== 22 && e.code !== 1014 && !/quota/i.test(e.message)) return false;
            }
            var drop = [], i, k;
            for (i = 0; i < ls.length; i++) {
                k = ls.key(i);
                if (k && k !== key && (/^(world|telugu|aura)_cache_/.test(k) || k === "telugu_olang_v2" || k === PFX + "themeHits")) drop.push(k);
            }
            for (i = 0; i < drop.length; i++) {
                ls.removeItem(drop[i]);
                if (drop[i].indexOf(PFX) === 0) delete memo[drop[i].slice(PFX.length)];
                try { ls.setItem(key, raw); return true; } catch (full) {}
            }
        } catch (unavailable) {}
        return false;
    };
    TV.save = function (key, value) {
        key = TV.storeKey(key);
        var raw;
        try { raw = JSON.stringify(value); } catch (e) { TV.log("save failed " + key + ": " + e.message); return false; }
        if (!TV.writeLocal(PFX + key, raw)) { TV.log("save failed " + key); return false; }
        memo[key] = value;
        return true;
    };
    TV.drop = function (key) { key = TV.storeKey(key); delete memo[key]; try { global.localStorage.removeItem(PFX + key); } catch (e) {} };

    var DEFAULTS = { guideKeep: false, tvGuide: true, sportsTab: true, guideTab: true, audioDelay: 0, pictureMode: "fit", language: "auto", sounds: true, showAdult: false, mergeQuality: true, chanOrder: "list", autoPreview: false, motion: true, startTab: "home", lastChannel: null, timeFormat: "24",
                     audioLang: "auto", audioLang2: "orig", subLang: "auto", subLang2: "off", subSize: "m", subColor: "white", subBg: "outline", subPos: "low", autoNext: false, skipIntro: true, autoPip: true, autoUpdate: true, screenSaver: "auto", tidyCats: true, tidyNames: true, kbLayout: "auto", timeshift: true, crashReports: "ask", lightMode: "auto" };
    var prefs = TV.load("prefs", {}) || {};
    var prefListeners = [];
    TV.pref = function (k) { return Object.prototype.hasOwnProperty.call(prefs, k) ? prefs[k] : DEFAULTS[k]; };
    TV.setPref = function (k, v) {
        prefs[k] = v; TV.save("prefs", prefs);
        prefListeners.forEach(function (fn) { try { fn(k, v); } catch (e) {} });
    };
    TV.onPref = function (fn) { prefListeners.push(fn); };
    /* A Fire TV (Amazon's sticks and cubes): live channels in HLS by default (Settings > Playback > Live Stream Format).
       Its MPEG-TS playback stuttered or froze where HLS played. A choice made in Settings stays, an Xtream account that
       doesn't offer HLS gets MPEG-TS (js/data.js), and a provider that refuses HLS goes back to it by itself (js/live.js). */
    TV.FIRETV = false;
    try { TV.FIRETV = TV.ANDROID && /^amazon\b/i.test(global.APLAndroid.model ? global.APLAndroid.model() : ""); } catch (e) {}
    if (TV.FIRETV) DEFAULTS.liveFormat = "m3u8";
    /* Light Mode (Settings > Display): Automatic (the device's memory, TV.LOW_RAM), On (a TV that lags with 2 GB), Off */
    TV.SMALL = TV.ANDROID && !TV.IOS && (TV.pref("lightMode") === "on" || (TV.pref("lightMode") !== "off" && TV.LOW_RAM));
    try { if (TV.ANDROID && global.APLAndroid.light) global.APLAndroid.light(TV.SMALL); } catch (e) {}     // Helper.java, Player.java
    // css/tv2.css: Light Mode keeps the plain white ring on the focused cover; other devices get the Apple TV lift
    try { if (document.body) document.body.classList.toggle("is-light", !!TV.SMALL); } catch (e) {}
    /* Light Mode, the first time: the TV guide (and its tab) and the animations off. The guide is the heaviest work after
       the playlist: its file read and kept, the public guides of several countries. Settings turns both on again, and
       that choice stays. Light Mode left: what it turned off comes back. */
    var smallSet = TV.load("smallSet", 0);
    var tinyRam = TV.RAM_MB > 0 && TV.RAM_MB < 1500;
    if (TV.SMALL && !smallSet) {
        TV.save("smallSet", { tvGuide: TV.pref("tvGuide"), motion: TV.pref("motion"), v: 2 });
        TV.setPref("tvGuide", false);
        if (tinyRam) TV.setPref("motion", false);
        TV.smallFirst = true;
    } else if (TV.SMALL && smallSet && !smallSet.v && !tinyRam) {
        // Restore animations on 2 GB devices that previously had motion disabled by Light Mode
        if (TV.pref("motion") === false && smallSet.motion !== false) TV.setPref("motion", true);
        smallSet.v = 2;
        TV.save("smallSet", smallSet);
    } else if (!TV.SMALL && smallSet) {
        var was = typeof smallSet === "object" ? smallSet : { tvGuide: true, motion: true };
        if (TV.pref("tvGuide") === false && was.tvGuide !== false) TV.setPref("tvGuide", true);
        if (TV.pref("motion") === false && was.motion !== false) TV.setPref("motion", true);
        TV.drop("smallSet");
    }

    /* ---------- IndexedDB: the big things (catalogs, guides) ---------- */
    var dbp = null;
    function db() {
        if (dbp) return dbp;
        dbp = new Promise(function (resolve) {
            try {
                var rq = global.indexedDB.open("apltv", 1);
                rq.onupgradeneeded = function () { rq.result.createObjectStore("kv"); };
                rq.onsuccess = function () { resolve(rq.result); };
                rq.onerror = function () { resolve(null); };
            } catch (e) { resolve(null); }
        });
        return dbp;
    }
    var preconnected = Object.create(null);
    TV.preconnect = function (origin) {
        if (!origin || !global.document || !document.head) return false;
        var m = /^(https?:\/\/[^\/?#]+)/i.exec(String(origin));
        if (!m) return false;
        var o = m[1].toLowerCase();
        if (preconnected[o]) return false;
        preconnected[o] = 1;
        try {
            var l = document.createElement("link");
            l.rel = "preconnect";
            l.href = o;
            l.crossOrigin = "anonymous";
            document.head.appendChild(l);
            return true;
        } catch (e) { return false; }
    };

    var mem = {};
    TV.idb = {
        get: function (k) {
            return db().then(function (d) {
                if (!d) return mem[k];
                return new Promise(function (resolve) {
                    try {
                        var rq = d.transaction("kv", "readonly").objectStore("kv").get(k);
                        rq.onsuccess = function () { resolve(rq.result); };
                        rq.onerror = function () { resolve(undefined); };
                    } catch (e) { resolve(undefined); }
                });
            });
        },
        set: function (k, v) {
            return db().then(function (d) {
                if (!d) { mem[k] = v; return "memory"; }
                return new Promise(function (resolve) {
                    try {
                        var tx = d.transaction("kv", "readwrite");
                        tx.objectStore("kv").put(v, k);
                        tx.oncomplete = function () { resolve(true); };
                        tx.onerror = tx.onabort = function () { TV.log("idb set failed " + k + ": " + (tx.error && (tx.error.name + " " + tx.error.message))); resolve(false); };
                    } catch (e) { resolve(false); }
                });
            });
        },
        /* Removes every key that starts with prefix (old caches), in the background */
        prune: function (prefix) {
            return db().then(function (d) {
                if (!d) return 0;
                return new Promise(function (resolve) {
                    var n = 0;
                    try {
                        var tx = d.transaction("kv", "readwrite"), store = tx.objectStore("kv");
                        var rq = store.openCursor(global.IDBKeyRange ? global.IDBKeyRange.bound(prefix, prefix + "\uffff") : null);
                        rq.onsuccess = function () { var c = rq.result; if (!c) return; if (String(c.key).indexOf(prefix) === 0) { c.delete(); n++; } c.continue(); };
                        tx.oncomplete = function () { resolve(n); };
                        tx.onerror = tx.onabort = function () { resolve(n); };
                    } catch (e) { resolve(n); }
                });
            });
        },
        del: function (k) {
            return db().then(function (d) {
                if (!d) { delete mem[k]; return; }
                return new Promise(function (resolve) {
                    try { var tx = d.transaction("kv", "readwrite"); tx.objectStore("kv").delete(k); tx.oncomplete = tx.onerror = function () { resolve(); }; } catch (e) { resolve(); }
                });
            });
        }
    };

    /* ---------- log (kept in memory; the helper service shows it to the PC while testing) ---------- */
    var logs = [];
    TV.logs = logs;
    TV.log = function (msg) {
        // Never keep an address with its credentials: users/passwords are cut out
        var line = new Date().toTimeString().slice(0, 8) + " " + TV.redact(String(msg));
        logs.push(line);
        TV.logTotal = (TV.logTotal || 0) + 1;
        if (logs.length > 300) logs.shift();
        try { global.console.log("[APL TV] " + line); } catch (e) {}
        if (TV.blackbox) TV.blackbox.dirty();
    };
    setTimeout(function () {
        var ram = TV.RAM_MB ? (TV.RAM_MB / 1024).toFixed(1) + " GB" : "memory unknown";
        if (TV.SMALL) TV.log("Light Mode on (" + (TV.pref("lightMode") === "on" ? "chosen" : "automatic") + ", " + ram + "): the playlist's refresh waits until nothing plays, 2 catalogs on Home, smaller covers, 2 public guides" + (TV.smallFirst ? "; the TV guide and the animations turned off (Settings)" : ""));
        else TV.log("Light Mode off (" + (TV.pref("lightMode") === "off" ? "chosen" : "automatic") + ", " + ram + ")");
    }, 0);

    /* ---------- black box (js/crash.js) ----------
       The log above lives in memory: when APL TV stops without warning (a crash, a screen short of memory that closes
       it) it goes with it. So its last 150 lines are also kept on the screen, with what was on screen: every 5 s when
       something new was written, and each time the app leaves the screen or comes back. Leaving normally (Quit, a
       restart, the background, the TV's standby) is written too: at the next start, js/crash.js knows whether the
       previous session stopped while it was on screen, and what it was doing. */
    TV.blackbox = (function () {
        var KEY = "apltv.blackbox", prev = null, changed = false, end = "", started = Date.now();
        try { prev = JSON.parse(global.localStorage.getItem(KEY) || "null"); } catch (e) {}
        function playing() {
            try { var c = TV.player && TV.player.current && TV.player.current(); return c ? (c.opts && c.opts.live ? "live" : "video") : ""; } catch (e) { return ""; }
        }
        function save() {
            changed = false;
            try {
                global.localStorage.setItem(KEY, JSON.stringify({ v: 1, started: started, at: Date.now(), shown: !document.hidden, end: end, version: TV.VERSION || "",
                    screen: TV.shell && TV.shell.current ? String(TV.shell.current() || "") : "", playing: playing(), lines: logs.slice(-150) }));
            } catch (e) {}
        }
        setInterval(function () { if (changed) save(); }, 30000);
        document.addEventListener("visibilitychange", save);
        // a reload (an update, a new language) or the page closed by the screen: not a stop without warning
        global.addEventListener("pagehide", function () { if (!end) end = "unload"; save(); });
        return {
            prev: prev,                                   // the previous session's, as it was left
            started: started,
            dirty: function () { changed = true; },
            end: function (why) { end = why; save(); }
        };
    })();
    /* An error no code caught, or a promise refused with no one listening: written to the log (30 at most), so a report
       says what went wrong just before */
    var jsErrors = 0;
    global.addEventListener("error", function (e) {
        if (!e || !e.message || ++jsErrors > 30) return;
        TV.log("script error: " + e.message + " (" + String(e.filename || "").replace(/^.*\//, "") + ":" + (e.lineno || 0) + ")");
    });
    global.addEventListener("unhandledrejection", function (e) {
        var r = e && e.reason;
        if (++jsErrors > 30) return;
        TV.log("promise refused, no one listening: " + String(r && (r.stack || r.message) || r).split("\n").slice(0, 2).join(" | ").slice(0, 300));
    });
    /* Development builds: JavaScript memory in use, to find what weighs */
    TV.heap = function (label) {
        if (!TV.DEV) return;
        try { TV.log("heap " + label + ": " + Math.round(performance.memory.usedJSHeapSize / 1048576) + " MB"); } catch (e) {}
    };
    TV.redact = function (s) {
        return String(s)
            .replace(/(username|password|user|pass|token|key|api_key|access_token|refresh_token|device_code|user_code)=([^&\s"]+)/gi, "$1=***")
            .replace(/Bearer\s+[^\s"]+/gi, "Bearer ***")
            .replace(/(["']?(?:trakt-api-key|access_token|refresh_token|device_code|user_code)["']?\s*[:=]\s*["']?)([^&\s"',}]+)/gi, "$1***")
            .replace(/\/(live|movie|series|timeshift)\/[^\/\s"]+\/[^\/\s"]+\//gi, "/$1/***/***/")
            .replace(/\/\/[^\/\s"@]+:[^\/\s"@]+@/g, "//***@");
    };

    /* VOD budget begin */
    // Coalesce work without moving the first deadline on every new result.
    TV.vodTimer = function (fn, delay) {
        var timer = null;
        return function () {
            if (timer !== null) return;
            timer = setTimeout(function () { timer = null; fn(); }, delay);
        };
    };
    TV.vodBudget = (function () {
        // Store only hostname and expiry. Addon path, query and userinfo can contain secrets.
        var holds = TV.load("vodHostHolds", {}) || {};
        var hard = TV.load("vodRetryAfter", {}) || {};
        var startsByHost = TV.load("vodProbeStartsByHost", null);
        var boot = Date.now();
        if (!startsByHost || typeof startsByHost !== "object" || Array.isArray(startsByHost)) {
            var legacy = TV.load("vodProbeStarts", []);
            startsByHost = {};
            if (Array.isArray(legacy) && legacy.length) {
                startsByHost._global = legacy.map(function (t) { return Math.min(+t, boot); });
            }
        } else {
            Object.keys(startsByHost).forEach(function (k) {
                var arr = startsByHost[k];
                startsByHost[k] = Array.isArray(arr) ? arr.map(function (t) { return Math.min(+t, boot); }).filter(function (t) { return t > boot - 30000; }) : [];
                if (!startsByHost[k].length) delete startsByHost[k];
            });
        }
        var creditsByHost = {}, validByHost = {};
        function host(url) {
            try { return new URL(url).hostname.toLowerCase().replace(/\.$/, ""); }
            catch (e) {
                // Some TV engines have no constructible URL. Accept HTTP(S) authorities only.
                var m = /^https?:\/\/(?:[^\/?#]*@)?(\[[a-f0-9:.]+\]|[a-z0-9._-]+)(?::\d+)?(?:[\/?#]|$)/i.exec(String(url));
                return m ? m[1].toLowerCase().replace(/\.$/, "") : "";
            }
        }
        function wait(url, playback) {
            var k = "h:" + host(url);
            return Math.max(0, Math.max(hard[k] || 0, playback === true ? 0 : holds[k] || 0) - Date.now());
        }
        function note(url, r, playback) {
            var name = host(url), now = Date.now(), after = String((r && r.retryAfter) || "").trim();
            if (!name || !r || (r.status !== 429 && r.status !== 503)) return;
            var until = /^\d+$/.test(after) ? now + Number(after) * 1000 : Date.parse(after);
            var k = "h:" + name;
            var minimum = (isFinite(until) && until > now) ? 30000 : (r.status === 503 ? 60000 : 180000);
            Object.keys(holds).forEach(function (h) { if (holds[h] <= now) delete holds[h]; });
            Object.keys(hard).forEach(function (h) { if (hard[h] <= now) delete hard[h]; });
            // Honour an origin's explicit Retry-After delay instead of overriding short delays with 15m.
            if (isFinite(until) && until > now) hard[k] = Math.max(hard[k] || 0, until);
            else if (playback === true) hard[k] = Math.max(hard[k] || 0, now + 30000);
            if (hard[k]) TV.save("vodRetryAfter", hard);
            holds[k] = Math.max(holds[k] || 0, (isFinite(until) && until > now) ? Math.max(until, now + minimum) : (now + minimum), hard[k] || 0);
            TV.save("vodHostHolds", holds);
            if (TV.vodTrace) TV.vodTrace("COOLDOWN", "host=" + name + " status=" + r.status + " retryAfter=" + after + " holdSec=" + Math.round((holds[k] - now) / 1000));
        }
        function bucketKey(url) { return (url && host(url)) || "_global"; }
        function delay(url, fast) {
            var k = bucketKey(url), now = Date.now();
            var list = (startsByHost[k] || []).filter(function (t) { return t <= now && t > now - 30000; });
            startsByHost[k] = list;
            var n = list.length, cap = fast ? 24 : 12, gap = fast ? 350 : 750;
            return Math.max(0, n ? list[n - 1] + gap - now : 0, n >= cap ? list[0] + 30000 - now : 0);
        }
        function reserve(url, fast) {
            var k = bucketKey(url), waitMs = delay(url, fast), now = Date.now();
            var list = startsByHost[k] || [], n = list.length, cap = fast ? 24 : 12;
            if (!waitMs) {
                // Reserve up to four starts ahead per host in one write. A crash cannot refill the window.
                if (!creditsByHost[k] || now >= (validByHost[k] || 0)) {
                    creditsByHost[k] = Math.min(4, cap - n);
                    validByHost[k] = now + 3000;
                    var snap = {};
                    Object.keys(startsByHost).forEach(function (hk) {
                        var arr = (startsByHost[hk] || []).filter(function (t) { return t <= now && t > now - 30000; });
                        if (arr.length) snap[hk] = arr;
                    });
                    var curSnap = (snap[k] || []).slice();
                    for (var i = 0; i < creditsByHost[k]; i++) curSnap.push(validByHost[k]);
                    snap[k] = curSnap;
                    TV.save("vodProbeStartsByHost", snap);
                }
                creditsByHost[k]--;
                list.push(now);
                startsByHost[k] = list;
            }
            return waitMs;
        }
        function activeHolds() {
            var now = Date.now(), out = [];
            Object.keys(holds).forEach(function (k) {
                var rem = Math.max(holds[k] || 0, hard[k] || 0) - now;
                if (rem > 0) out.push({ host: k.replace(/^h:/, ""), ms: rem });
            });
            return out;
        }
        return { wait: wait, note: note, reserve: reserve, delay: delay, activeHolds: activeHolds };
    })();
    /* VOD budget end */

    /* ---------- HTTP ----------
       Direct first. If the screen refuses to read the answer (status 0: no CORS headers on the provider,
       or a compressed file the page cannot open), the helper service fetches it (helper.js). */
    TV.http = function (url, opts) {
        opts = opts || {};
        if (!opts.shareRead || !readOnly(opts)) return xhr(url, opts);
        var pending = jsonPending, id = "raw:" + readKey(url, opts) + ":" + (opts.timeout || 30000);
        if (pending[id]) { shared++; return pending[id]; }
        fetched++;
        var request = xhr(url, opts);
        pending[id] = request;
        function done() { delete pending[id]; }
        request.then(done, done);
        return request;
    };
    function xhr(url, opts) {
        return new Promise(function (resolve, reject) {
            var x = new XMLHttpRequest(), done = false;
            var timer = setTimeout(function () { if (done) return; done = true; try { x.abort(); } catch (e) {} reject(new Error("timeout")); }, opts.timeout || 30000);
            try {
                x.open(opts.method || "GET", url, true);
                if (opts.type) x.responseType = opts.type;
                if (opts.headers) Object.keys(opts.headers).forEach(function (h) { x.setRequestHeader(h, opts.headers[h]); });
                x.onreadystatechange = function () {
                    if (x.readyState !== 4 || done) return;
                    done = true; clearTimeout(timer);
                    var hdr = function (name) { try { return x.getResponseHeader(name) || ""; } catch (ignored) { return ""; } };
                    var after = (x.status === 429 || x.status === 503) ? hdr("Retry-After") : "";
                    var res = { status: x.status, retryAfter: after, text: opts.type ? null : x.responseText, body: opts.type ? x.response : null, url: x.responseURL || url };
                    if (opts.wantHeaders) {
                        res.headers = {
                            retryAfter: after || hdr("Retry-After"),
                            page: hdr("X-Pagination-Page"),
                            limit: hdr("X-Pagination-Limit"),
                            pageCount: hdr("X-Pagination-Page-Count"),
                            itemCount: hdr("X-Pagination-Item-Count")
                        };
                    }
                    resolve(res);
                };
                if (opts.onprogress) x.onprogress = opts.onprogress;
                x.send(opts.body || null);
            } catch (e) { done = true; clearTimeout(timer); reject(e); }
        });
    }
    /* A provider that refuses the screen's own request (403: many panels block a browser's User-Agent, or the
       Origin a TV app sends): the helper asks again without them, then under the names of players those panels let
       in (VLC first). What worked is remembered for that server: its next requests go that way at once, and the
       player gives the same name for its streams (player.js). */
    var REFUSED = { 401: 1, 403: 1, 406: 1, 451: 1 };
    /* Some panels hide their refusal behind a 404 ("not found") for a name they don't let in. For the provider's own
       requests (opts.provider: its playlist, its Xtream API), a 404 is asked again too; and once a request was
       refused, a 404 under another name never ends the tries. */
    function refused(status, opts) { return !!REFUSED[status] || (status === 404 && !!opts.provider); }
    /* Other panels say nothing at all: they cut the connection of a name they don't let in (the helper then answers
       502 with the network's own words). Asked again as the players too; a timeout or an unknown server is not that. */
    function cut(e) { return !!e && e.status === 502 && /reset|hang up|closed|end of (stream|file)|EPIPE|aborted/i.test(String(e.body || "")); }
    var PLAYER_UAS = ["VLC/3.0.21 LibVLC/3.0.21", "IPTVSmartersPro", "okhttp/4.12.0"];
    var hostUa = null;
    function hostKey(url) { var m = String(url || "").match(/^https?:\/\/([^\/?#]+)/i); return m ? m[1].toLowerCase() : ""; }
    function uaMap() { if (!hostUa) hostUa = TV.load("hostUA", {}) || {}; return hostUa; }
    function helperUa() { return "APL TV/" + (TV.VERSION || "1") + " (" + (TV.WEBOS ? "webOS" : TV.IOS ? "iOS" : TV.ANDROID ? "Android" : "Tizen") + ")"; }
    // a name you gave in the playlist's settings comes first (TV.data.uaOfHost), then the one that worked before
    TV.uaFor = function (url) { var h = hostKey(url); return (h && TV.data && TV.data.uaOfHost && TV.data.uaOfHost(h)) || (h && uaMap()[h]) || ""; };
    function rememberUa(url, ua) {
        var m = uaMap(), h = hostKey(url);
        if (!h || m[h] === ua) return;
        m[h] = ua;
        TV.save("hostUA", m);
        TV.log("a server refused the screen's own request; it lets APL TV in as " + ua);
    }
    // What the server wrote with its refusal, when it is a short sentence ("Account expired", "Access denied")
    function serverSays(body) {
        var t = String(body || ""), m = t.match(/<title[^>]*>([^<]{2,140})<\/title>/i);
        t = (m ? m[1] : /</.test(t) ? "" : t).replace(/\s+/g, " ").trim();
        return !t || t.length > 140 || !/[a-z]{3}/i.test(t) || /^[\[{]/.test(t) ? "" : TV.redact(t);
    }
    function refusedError(status, body, provider) {
        var e = new Error(status === 403 || status === 451 ? T("Your provider refused the connection (error {code}). Check that your subscription is active and not already in use on another screen; some providers also block VPNs or other countries.", { code: status }) :
            status === 401 ? T("The server refused this username or password.") :
            status === 404 && provider ? T("The server does not know this address (error 404). Check your playlist's address (for an Xtream login, only the server and its port). If it is right, your provider may have closed this account or changed its address.") : "HTTP " + status);
        var said = serverSays(body);
        if (said) e.message += " " + T("The server says: “{text}”", { text: said });
        e.status = status;
        return e;
    }
    function askAgain(url, opts, status, body, ownDone) {
        var known = TV.uaFor(url), tries = (ownDone ? [] : [""]).concat(PLAYER_UAS), i = 0, old = false, last = { status: status, body: body }, gone = null;
        if (known) tries = [known].concat(tries.filter(function (u) { return u !== known && !(u === "" && known === helperUa()); }));
        return (function next() {
            if (i >= tries.length) {
                if (!last.status && gone) throw gone;       // cut under every name: the network's own error
                throw refusedError(last.status || 403, last.body, opts.provider);
            }
            var ua = tries[i++];
            if (ua && old) return next();                  // a helper from before 1.0.7: only its own request
            return (ua ? TV.helper.sget(url, { "User-Agent": ua }, opts.timeout) : TV.helper.fetch(url, opts.timeout)).then(function (text) {
                rememberUa(url, ua || helperUa());
                return text;
            }, function (e) {
                if (e.old) { old = true; return next(); }
                if (cut(e)) { gone = gone || e; return next(); }
                if (!REFUSED[e.status] && e.status !== 404) throw e;   // another answer (the network…): that is the real one
                if (e.status !== 404 || !last.status) last = { status: e.status, body: e.body };   // a refusal says more than a 404
                return next();
            });
        })();
    }
    // Through the helper's own request; refused there too, as the players that panels let in
    function viaHelper(url, opts) {
        return TV.helper.fetch(url, opts.timeout).catch(function (e) {
            if (cut(e)) {
                TV.log("the server cut the connection, even through the helper: asked again as a player");
                return askAgain(url, opts, 0, "", true).catch(function (e2) { throw e2.status && e2.status !== 502 ? e2 : e; });
            }
            if (!refused(e.status, opts)) throw e;
            TV.log("refused by the server (" + e.status + "), even through the helper: asked again as a player");
            return askAgain(url, opts, e.status, e.body, true);
        });
    }
    function direct(url, opts, proxy) {
        return TV.http(url, opts).then(function (r) {
            if (r.status >= 200 && r.status < 300 && r.text !== null) return r.text;
            if (r.status === 0 && proxy) {
                TV.log("direct fetch refused, through the helper: " + url.split("?")[0]);
                return viaHelper(url, opts);
            }
            if (refused(r.status, opts) && proxy) {
                TV.log("refused by the server (" + r.status + "): asked again through the helper");
                return askAgain(url, opts, r.status, r.text);
            }
            var err = refusedError(r.status, r.text, opts.provider);
            err.retryAfter = r.retryAfter;
            throw err;
        }, function (e) {
            if (proxy && e.message !== "timeout") return viaHelper(url, opts);
            throw e;
        });
    }
    TV.fetchText = function (url, opts) {
        opts = opts || {};
        var proxy = !!(TV.helper && !opts.noProxy);
        // A server known to refuse the screen's own request: straight the way that worked
        if (proxy && TV.uaFor(url)) return askAgain(url, opts, 0, "").catch(function (e) {
            if (e.status) throw e;
            TV.log("helper: " + e.message + "; direct again");
            return direct(url, opts, false);
        });
        return direct(url, opts, proxy);
    };
    // Identical JSON reads share the wire response, never a mutable parsed object.
    // Keep at most 32 small public metadata bodies. No URLs, keys or data go to disk.
    var jsonPending = Object.create(null), recentReads = new Map();
    var fetched = 0, shared = 0, reused = 0;
    TV.jsonReadStats = function () { return "started=" + fetched + " joined=" + shared + " reused=" + reused; };
    TV.clearJsonReads = function () { recentReads.clear(); jsonPending = Object.create(null); };
    function jsonBody(text) {
        try { return JSON.parse(text); } catch (e) { var er = new Error("bad JSON"); er.body = String(text).slice(0, 200); throw er; }
    }
    function readOnly(opts) {
        return (!opts.method || opts.method === "GET") && opts.body == null && !opts.onprogress && !opts.type && !opts.noShare;
    }
    function readKey(url, opts) {
        var headers = opts.headers || {};
        return JSON.stringify([url, Object.keys(headers).sort().map(function (h) { return [h, headers[h]]; }),
            !!opts.provider, !!opts.noProxy]);
    }
    TV.fetchJSON = function (url, opts) {
        opts = opts || {};
        if (!readOnly(opts)) return TV.fetchText(url, opts).then(jsonBody);
        var cinema = /^https:\/\/v3-cinemeta\.strem\.io\/meta\/(movie|series)\/tt\d+\.json$/.test(url);
        var tmdb = /^https:\/\/api\.themoviedb\.org\/3\/(?:movie|tv|person)\/\d+(?:[/?]|$)/.test(url);
        var key = readKey(url, opts);
        var budgeted = /^https:\/\/(?:v3-cinemeta\.strem\.io|api\.themoviedb\.org)\//.test(url) && !opts.budgetHandled;
        var ttl = cinema ? 120000 : tmdb ? 60000 : 0;
        var cached = ttl && recentReads.get(key);
        if (cached && cached.until > Date.now()) { reused++; return Promise.resolve(jsonBody(cached.text)); }
        if (cached) recentReads.delete(key);
        var pending = jsonPending, id = key + ":" + (opts.timeout || 30000);
        if (pending[id]) { shared++; return pending[id].then(jsonBody); }
        if (budgeted && TV.vodBudget && TV.vodBudget.wait(url, opts.playback)) return Promise.reject(new Error("Provider cooling down"));
        fetched++;
        var operation = TV.fetchText(url, opts);
        pending[id] = operation;
        return operation.then(function (text) {
            delete pending[id];
            var value = jsonBody(text);
            if (ttl && pending === jsonPending && text.length <= 49152 && value && !value.error && value.success !== false &&
                    (cinema ? value.meta && value.meta.id : value.id || Array.isArray(value.results))) {
                if (recentReads.size >= 32) recentReads.delete(recentReads.keys().next().value);
                recentReads.set(key, { until: Date.now() + ttl, text: text });
            }
            return value;
        }, function (e) {
            delete pending[id];
            if (budgeted && TV.vodBudget) TV.vodBudget.note(url, e, opts.playback);
            throw e;
        });
    };

    /* ---------- time ---------- */
    function pad(n) { return n < 10 ? "0" + n : String(n); }
    TV.hhmm = function (d) {
        d = d instanceof Date ? d : new Date(d);
        if (TV.pref("timeFormat") === "12") {
            var h = d.getHours() % 12 || 12;
            return h + ":" + pad(d.getMinutes()) + (d.getHours() < 12 ? " AM" : " PM");
        }
        return pad(d.getHours()) + ":" + pad(d.getMinutes());
    };
    TV.duration = function (sec) {
        sec = Math.max(0, Math.round(sec || 0));
        var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
        return (h ? h + ":" + pad(m) : m) + ":" + pad(s);
    };
    TV.runtime = function (min) {
        min = Math.round(min || 0);
        if (!min) return "";
        var h = Math.floor(min / 60), m = min % 60;
        return h ? (TV.lang === "fr" ? h + " h " + (m ? pad(m) : "") : TV.lang === "es" ? h + " h" + (m ? " " + m + " min" : "") : TV.lang === "it" ? h + " h" + (m ? " " + m + " min" : "") : TV.lang === "pl" ? h + " godz." + (m ? " " + m + " min" : "") : h + "h " + (m ? m + "m" : "")) : m + " min";
    };
    TV.dayName = function (d) {
        try { return d.toLocaleDateString(TV.locale, { weekday: "long" }); } catch (e) { return ""; }
    };

    /* ---------- sounds (APL Launcher's: sounds/*.wav decoded once, else short synthesized clicks) ---------- */
    var actx = null, buffers = {}, FILES = { navigate: "sounds/navigate.wav", click: "sounds/click.wav", back: "sounds/back.wav" };
    function ctx() {
        if (actx) return actx;
        var AC = global.AudioContext || global.webkitAudioContext;
        if (AC) { try { actx = new AC(); } catch (e) {} }
        return actx;
    }
    function blip(freq, dur, vol) {
        if (!TV.pref("sounds")) return;
        var c = ctx(); if (!c) return;
        try {
            var t = c.currentTime, o = c.createOscillator(), g = c.createGain();
            o.type = "sine"; o.frequency.setValueAtTime(freq, t);
            g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
            o.connect(g); g.connect(c.destination); o.start(t); o.stop(t + dur + 0.02);
        } catch (e) {}
    }
    function loadSounds() {
        Object.keys(FILES).forEach(function (k) {
            var c = ctx(); if (!c) return;
            try {
                var x = new XMLHttpRequest();
                x.open("GET", FILES[k], true);
                x.responseType = "arraybuffer";
                x.onload = function () {
                    if (!x.response || (x.status && x.status !== 200)) return;
                    try {
                        var done = function (buf) { if (!buffers[k] && TV.DEV) TV.log("sound ready: " + k); buffers[k] = buf; };
                        var pr = c.decodeAudioData(x.response, done, function () {});
                        if (pr && pr.then) pr.then(done, function () {});
                    } catch (e) {}
                };
                x.send();
            } catch (e) {}
        });
    }
    function play(k, rate, vol) {
        if (!TV.pref("sounds")) return true;
        var buf = buffers[k];
        if (!buf) return false;
        try {
            if (actx.state === "suspended" && actx.resume) actx.resume();
            var src = actx.createBufferSource(), g = actx.createGain();
            src.buffer = buf;
            if (rate) src.playbackRate.value = rate;
            g.gain.value = vol || 1;
            src.connect(g); g.connect(actx.destination);
            src.start(0);
        } catch (e) {}
        return true;
    }
    TV.sound = {
        tick: function () { if (!play("navigate")) blip(2100, 0.022, 0.045); },
        select: function () { if (!play("click")) blip(1250, 0.06, 0.07); },
        back: function () { if (!play("back")) blip(900, 0.05, 0.06); },
        edge: function () { if (!play("navigate", 0.72, 0.6)) blip(420, 0.05, 0.05); }
    };
    setTimeout(loadSounds, 400);

    TV.vodTrace = function (tag, msg) {
        try {
            if (TV.ANDROID && global.APLAndroid && global.APLAndroid.vodLog) {
                global.APLAndroid.vodLog(String(tag || "VOD"), String(msg || ""));
            }
        } catch (e) {}
    };
    TV.isWifi = function () {
        try {
            if (global.APLAndroid && global.APLAndroid.isWifi) return !!global.APLAndroid.isWifi();
        } catch (e) {}
        try {
            var c = global.navigator && (global.navigator.connection || global.navigator.mozConnection || global.navigator.webkitConnection);
            if (c) {
                if (c.type === "cellular" || c.saveData) return false;
                if (c.type === "wifi" || c.type === "ethernet") return true;
            }
        } catch (e2) {}
        return true;
    };

    /* ---------- toast ---------- */
    var toastTimer = null;
    TV.toast = function (msg, long) {
        var t = TV.$("toast");
        t.textContent = msg;
        t.classList.add("is-visible");
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () { t.classList.remove("is-visible"); }, long ? 5200 : 3000);
    };

    /* ---------- icons (SF Symbols style, drawn as SVG) ---------- */
    function svg(d, size, extra) {
        size = size || 30;
        return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"' + (extra || "") + ">" + d + "</svg>";
    }
    var P = {
        search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/>',
        wifi: '<path d="M2.5 9a14 14 0 0 1 19 0"/><path d="M5.5 12.4a9.6 9.6 0 0 1 13 0"/><path d="M8.6 15.8a5 5 0 0 1 6.8 0"/><circle cx="12" cy="19.3" r="1.3" fill="currentColor" stroke="none"/>',
        wifiOff: '<path d="M2.5 9a14 14 0 0 1 19 0"/><path d="M5.5 12.4a9.6 9.6 0 0 1 13 0"/><path d="M8.6 15.8a5 5 0 0 1 6.8 0"/><path d="M3.5 3.5l17 17"/>',
        lan: '<rect x="9" y="3" width="6" height="5" rx="1"/><rect x="3" y="16" width="6" height="5" rx="1"/><rect x="15" y="16" width="6" height="5" rx="1"/><path d="M12 8v4M6 16v-4h12v4"/>',
        gear: '<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
        play: '<path d="M7 4.5v15l12.5-7.5z" fill="currentColor" stroke="none"/>',
        pause: '<path d="M7 4h3.5v16H7zM13.5 4H17v16h-3.5z" fill="currentColor" stroke="none"/>',
        star: '<path d="M12 3.2l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 17l-5.4 2.9 1.1-6.1-4.5-4.2 6.1-.8z" fill="currentColor" stroke="none"/>',
        starLine: '<path d="M12 3.2l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 17l-5.4 2.9 1.1-6.1-4.5-4.2 6.1-.8z"/>',
        heart: '<path d="M20.7 5.8a5.5 5.5 0 0 0-7.8 0l-.9.9-.9-.9a5.5 5.5 0 0 0-7.8 7.8l8.7 8 8.7-8a5.5 5.5 0 0 0 0-7.8Z"/>',
        thumbDown: '<path d="M17 3H6.6a2 2 0 0 0-2 1.6l-1.3 6.5A2 2 0 0 0 5.3 13.5H10l-.8 4.4a1.6 1.6 0 0 0 1.6 1.9c.6 0 1.1-.3 1.4-.8L17 12V3Zm0 0h3a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 20 13h-3"/>',
        plus: '<path d="M12 5v14M5 12h14"/>',
        check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
        eyeOff: '<path d="M3 3l18 18"/><path d="M10.6 5.1A10 10 0 0 1 12 5c5 0 9 4.5 10 7-.4 1-1.2 2.3-2.4 3.5M6.1 6.2C4 7.6 2.6 9.7 2 12c1 2.5 5 7 10 7 1.6 0 3.1-.4 4.4-1.1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
        back10: '<path d="M6 5v14"/><path d="M19 5.5v13L9.5 12z" fill="currentColor" stroke="none"/>',
        fwd10: '<path d="M18 5v14"/><path d="M5 5.5v13l9.5-6.5z" fill="currentColor" stroke="none"/>',
        moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
        cc: '<rect x="2.5" y="5" width="19" height="14" rx="3"/><path d="M10.5 10.2a2.3 2.3 0 1 0 0 3.6M17.5 10.2a2.3 2.3 0 1 0 0 3.6"/>',
        eyeCheck: '<path d="M2 12c1-2.5 5-7 10-7s9 4.5 10 7c-1 2.5-5 7-10 7S3 14.5 2 12z"/><path d="M9 12l2 2 4-4"/>',
        chevron: '<path d="M9 5l7 7-7 7"/>',
        calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.6"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
        tv: '<rect x="2.5" y="5" width="19" height="13" rx="2.5"/><path d="M8 21h8"/>',
        grid: '<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/>',
        phone: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
        keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
        trash: '<path d="M4 7h16M10 11v6M14 11v6M5.5 7l1 12.5A2 2 0 0 0 8.5 21h7a2 2 0 0 0 2-1.5L18.5 7M9 7V4.5h6V7"/>',
        refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>',
        list: '<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
        sort: '<path d="M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4"/>',
        aspect: '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M6 9.5V8h2.5M18 14.5V16h-2.5"/>',
        info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>',
        speaker: '<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z" fill="currentColor"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
        link: '<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/>',
        film: '<rect x="3" y="3" width="18" height="18" rx="2.5"/><path d="M7.5 3v18M16.5 3v18M3 7.5h4.5M3 12h18M3 16.5h4.5M16.5 7.5H21M16.5 16.5H21"/>',
        pencil: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
        restart: '<path d="M4 12a8 8 0 1 0 2.3-5.7M4 4v5h5"/>',
        eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
        quality: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7 15V9M7 12h3M10 9v6M14 9h2.5a1.5 1.5 0 0 1 1.5 1.5v3a1.5 1.5 0 0 1-1.5 1.5H14z"/>',
        download: '<path d="M12 4v11M7.5 11.5 12 16l4.5-4.5M5 19.5h14"/>'
    };
    TV.icon = function (name, size, extra) { return svg(P[name] || "", size, extra); };

    /* ---------- remote keys ---------- */
    TV.registerKeys = function () {
        if (!global.tizen || !global.tizen.tvinputdevice) return;
        ["ChannelUp", "ChannelDown", "MediaPlayPause", "MediaPlay", "MediaPause", "MediaStop", "MediaFastForward", "MediaRewind",
         "MediaTrackPrevious", "MediaTrackNext", "Info", "Guide", "ChannelList", "PreviousChannel", "Exit",
         "ColorF0Red", "ColorF1Green", "ColorF2Yellow", "ColorF3Blue",
         "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "Minus"].forEach(function (k) {
            try { global.tizen.tvinputdevice.registerKey(k); } catch (e) {}
        });
    };

    TV.debounce = function (fn, ms) {
        var t = null;
        var f = function () { var a = arguments, s = this; clearTimeout(t); t = setTimeout(function () { fn.apply(s, a); }, ms); };
        f.cancel = function () { clearTimeout(t); t = null; };
        return f;
    };
    TV.uid = function () { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); };

    TV.exit = function () {
        if (TV.blackbox) TV.blackbox.end("quit");      // left on purpose: no "Oops" at the next start
        if (TV.IOS) {
        document.documentElement.classList.add("is-ios");
        if (document.body) document.body.classList.add("is-ios");
    }
    if (TV.WEBOS) { try { global.close(); } catch (e) {} return; }
        if (TV.ANDROID) { try { global.APLAndroid.exit(); } catch (e) {} return; }
        try { global.tizen.application.getCurrentApplication().exit(); } catch (e) { TV.toast("Exit (preview)"); }
    };
    TV.hide = function () {
        if (TV.ANDROID) { try { global.APLAndroid.background(); } catch (e) { TV.exit(); } return; }
        if (TV.IOS) {
        document.documentElement.classList.add("is-ios");
        if (document.body) document.body.classList.add("is-ios");
    }
    if (TV.WEBOS) {
            var S = global.webOSSystem || global.PalmSystem;
            try { S.platformBack(); } catch (e) { TV.exit(); }
            return;
        }
        try { global.tizen.application.getCurrentApplication().hide(); } catch (e) { TV.exit(); }
    };
})(window);
