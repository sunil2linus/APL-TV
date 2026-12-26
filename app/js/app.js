/* ============================================================
   app.js: start-up and the tab bar.
   Tabs at the top, tvOS style: Home, Live TV, Guide, Movies, Series,
   Search, Settings. ▼ goes into the page, ▲ at its top comes back to the
   tabs. Back: from a page to its tab, from a tab to Home, from Home asks
   whether to quit.
   APL Launcher (or anything) can open a channel directly:
   app control data  channel=<channel id>  or  play=last.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, el = TV.el, esc = TV.esc, T = TV.t, D = TV.data;
    TV.VERSION = "1.5.0";
    var BASE = [
        { id: "search", icon: "search", label: T("Search") },
        { id: "home", label: T("Home") },
        { id: "live", label: T("Live TV") },
        { id: "guide", label: T("Guide") },
        { id: "sports", label: T("Sports") },
        { id: "movies", label: T("Movies") },
        { id: "series", label: T("Series") },
        { id: "settings", icon: "gear", label: T("Settings") },
        { id: "profile", label: "Profile" },       // js/profiles.js: the avatar of the profile watching, OK = switch
        { id: "update", icon: "download", label: T("Update") }  // js/updater.js: green pill beside Profile when an update is ready
    ];
    var TABS = BASE.slice(), mediaIds = "";
    var tabEls = [], tabIndex = 0, focusOn = "tabs", current = null;

    /* The tabs, with one per media server (Plex, Jellyfin, Emby: js/library.js) after Series */
    function buildTabs() {
        var media = TV.library ? TV.library.tabs() : [];
        mediaIds = media.map(function (t) { return t.id + "=" + t.label; }).join(",");
        var hasUpd = !!(TV.updater && TV.updater.available && TV.updater.available());
        // Settings > Display > Sports Tab off (#25): no Sports tab, and nothing of Sports ever loads (it loads when shown)
        var base = BASE.filter(function (t) {
            return (t.id !== "sports" || TV.pref("sportsTab") !== false) &&
                   (t.id !== "profile" || !!TV.profiles) &&
                   (t.id !== "update" || hasUpd);
        });
        // little memory (core.js TV.SMALL): the TV guide off takes its tab away too
        if (TV.SMALL && TV.pref("tvGuide") === false) base = base.filter(function (t) { return t.id !== "guide"; });
        // Settings > Display > Guide Tab off (#48)
        if (TV.pref("guideTab") === false) base = base.filter(function (t) { return t.id !== "guide"; });
        var after = base.map(function (t) { return t.id; }).indexOf("series") + 1;
        TABS = base.slice(0, after).concat(media, base.slice(after));
        var nav = TV.$("tabs");
        var topEl = TV.$("top");
        var center = topEl && topEl.querySelector(".top__center");
        if (topEl && nav && !center) {
            center = el("div", "top__center");
            topEl.insertBefore(center, nav);
            center.appendChild(nav);
        }
        var oldUpd = topEl && TV.$("topUpdate");
        if (oldUpd && oldUpd.parentNode) oldUpd.parentNode.removeChild(oldUpd);
        nav.innerHTML = "";
        tabEls = TABS.map(function (t) {
            if (t.id === "profile") t.label = TV.profiles.active().name;
            if (t.id === "update") {
                var u = el("div", "top__update", TV.icon("download", 22) + "<span>" + esc(t.label) + "</span>");
                u.id = "topUpdate";
                u.setAttribute("data-tab-id", "update");
                u.setAttribute("role", "button");
                u.setAttribute("aria-label", t.label || "Update");
                (center || topEl || nav).appendChild(u);
                return u;
            }
            var cls = "tab" + (t.id === "profile" ? " tab--profile" : "");
            var body = t.id === "profile" ? TV.profiles.avatar(null, 44)
                     : t.icon ? TV.icon(t.icon, 30) : esc(t.label);
            var e = el("div", cls, body);
            e.setAttribute("data-tab-id", t.id);
            e.setAttribute("role", "tab");
            e.setAttribute("aria-label", t.label || t.id);
            nav.appendChild(e);
            return e;
        });
    }
    function paintTabs() {
        tabEls.forEach(function (e, i) {
            e.classList.toggle("is-focused", focusOn === "tabs" && i === tabIndex);
            e.classList.toggle("is-current", TABS[i].id === current);
        });
        if (TV.mobile && TV.mobile.sync) TV.mobile.sync();
    }
    function viewOf(id) { return TV.views[id]; }
    function rootTab() {
        return "home";
    }

    /* The profile pill opens the profile picker (no page of its own). Settings from a Kids profile with a
       parent PIN: the PIN first. */
    function gated(id) { return id === "profile" || id === "update" || (id === "settings" && current !== "settings" && TV.profiles && TV.profiles.settingsLocked()); }
    function go(id, enter) {
        cancelTabSwitch();
        if (id === "profile") { if (TV.profiles) TV.profiles.picker(); return; }
        if (id === "update") { if (TV.updater && TV.updater.promptUpdate) TV.updater.promptUpdate(true); return; }
        if (id === "settings" && current !== "settings" && TV.profiles && TV.profiles.settingsLocked()) {
            TV.profiles.unlock(function () { go(id, enter); }, function () { paintTabs(); });
            return;
        }
        if (current === "settings" && id !== "settings" && TV.profiles) TV.profiles.relock();
        var i = TABS.map(function (t) { return t.id; }).indexOf(id);
        if (i < 0) return;
        tabIndex = i;
        if (current !== id) {
            if (current && viewOf(current)) viewOf(current).hide();
            TV.bg("");
            document.querySelectorAll(".view").forEach(function (v) { v.classList.remove("is-on"); });
            TV.$("v-" + id).classList.add("is-on");
            current = id;
            var t0 = Date.now();
            viewOf(id).show();
            if (TV.DEV) requestAnimationFrame(function () { requestAnimationFrame(function () { TV.log("page " + id + " shown in " + (Date.now() - t0) + " ms"); }); });
            if (id !== "live" && id !== "guide") TV.setPref("startTab", id === "settings" || id === "search" ? rootTab() : id);
        }
        if (enter) toView(); else { focusOn = "tabs"; viewOf(id).blur(); }
        paintTabs();
        TV.$("top").classList.remove("is-hidden");
    }
    function toView() {
        cancelTabSwitch();
        focusOn = "view";
        paintTabs();
        viewOf(current).enter();
    }
    function toTabs() {
        cancelTabSwitch();
        focusOn = "tabs";
        viewOf(current).blur();
        paintTabs();
    }

    var switchTimer = null, switchGen = 0, switchPending = null;
    function cancelTabSwitch() {
        clearTimeout(switchTimer);
        switchTimer = null;
        switchGen++;
        switchPending = null;
    }
    function tryCommitTab(p) {
        if (!p || !switchPending || switchPending.gen !== p.gen) return;
        if (focusOn !== "tabs" || (TV.topNav && TV.topNav() !== screen) || (document && document.hidden)) { cancelTabSwitch(); return; }
        if (!TABS[tabIndex] || TABS[tabIndex].id !== p.id || gated(p.id)) { cancelTabSwitch(); return; }
        var rem = p.deadline - Date.now();
        if (rem > 0) {
            switchTimer = setTimeout(function () { tryCommitTab(p); }, rem);
            return;
        }
        if (TV.navArrowHeld && TV.navArrowHeld()) {
            // Defer page open while Left/Right is held; also recheck in case keyup is lost.
            switchTimer = setTimeout(function () { tryCommitTab(p); }, 250);
            return;
        }
        cancelTabSwitch();
        go(p.id);
    }
    if (TV.onArrowRelease) {
        TV.onArrowRelease(function () {
            if (!switchPending) return;
            clearTimeout(switchTimer);
            switchTimer = null;
            tryCommitTab(switchPending);
        });
    }
    if (document && document.addEventListener) {
        document.addEventListener("visibilitychange", function () { if (document.hidden) cancelTabSwitch(); });
    }
    if (global.addEventListener) {
        global.addEventListener("blur", cancelTabSwitch);
    }
    var screen = {
        key: function (code) {
            var K = TV.KEY;
            if (!TV.isBack(code)) quitAt = 0;
            // a phone: Back goes to the top of a page scrolled down (a page inside Settings: one page back first)
            var phone = document.body.classList.contains("is-mobile"), away = !!(TV.firstRun && TV.firstRun.away());
            if (phone && !away && TV.isBack(code) && TV.touchTop) {
                if (current === "settings" && viewOf(current).backHandled()) return;
                if (TV.touchTop()) { quitAt = 0; return; }
            }
            if (focusOn === "tabs" && TV.firstRun && TV.firstRun.away()) { toView(); return; }
            if (focusOn === "tabs") {
                if (code === K.LEFT || code === K.RIGHT) {
                    var n = tabIndex + (code === K.LEFT ? -1 : 1);
                    if (n < 0 || n >= TABS.length) { TV.sound.edge(); return; }
                    tabIndex = n; TV.sound.tick(); paintTabs();
                    cancelTabSwitch();
                    if (gated(TABS[tabIndex].id)) return;             // opened with OK or Down only
                    var p = switchPending = { id: TABS[tabIndex].id, gen: ++switchGen, deadline: Date.now() + 250 };
                    switchTimer = setTimeout(function () { tryCommitTab(p); }, 250);
                    return;
                }
                if (code === K.DOWN) { cancelTabSwitch(); if (gated(TABS[tabIndex].id)) { go(TABS[tabIndex].id, true); return; } if (current !== TABS[tabIndex].id) go(TABS[tabIndex].id); TV.sound.tick(); toView(); return; }
                if (TV.isBack(code)) { cancelTabSwitch(); var rt = rootTab(); if (current !== rt) go(rt); else askQuit(); return; }
                if (TV.digit(code) >= 0 || code === K.CH_UP || code === K.CH_DOWN) { cancelTabSwitch(); go("live", true); viewOf("live").key(code); return; }
                return;
            }
            var v = viewOf(current);
            // a page opened by the first-run setup: Back goes back to the setup, never to the tabs
            var inSetup = !!(TV.firstRun && TV.firstRun.away());
            if (TV.isBack(code)) {
                if (v.backHandled && v.backHandled()) return;
                if (inSetup) { TV.firstRun.resume(); return; }
                toTabs();
                if (phone) screen.key(code);        // the tabs' focus means nothing to a finger: their Back at once
                return;
            }
            var handled = v.key(code);
            if (!handled && code === K.UP) { if (inSetup) { TV.sound.edge(); return; } TV.sound.tick(); toTabs(); }
        },
        ok: function () {
            if (focusOn === "tabs") { cancelTabSwitch(); if (gated(TABS[tabIndex].id)) { go(TABS[tabIndex].id, true); return; } if (current !== TABS[tabIndex].id) go(TABS[tabIndex].id); toView(); return; }
            viewOf(current).ok();
        },
        canHold: function () { var v = viewOf(current); return focusOn === "view" && !!v.longOk && (!v.canHold || v.canHold()); },
        longOk: function () { viewOf(current).longOk(); },
        holdVert: function (dir, firstStep) {
            var v = viewOf(current);
            return !!(v && v.holdVert && (!dir || focusOn === "view") && v.holdVert(dir, firstStep));
        },
        holdHoriz: function (dir) { if (focusOn !== "view") return false; var v = viewOf(current); return !!(v && v.holdHoriz && v.holdHoriz(dir)); }
    };
    var quitAt = 0;
    function askQuit() {
        var now = Date.now();
        if (now - quitAt < 2500) {
            quitAt = 0;
            TV.player.stop();
            TV.exit();
            return;
        }
        quitAt = now;
        TV.toast("Press Back again to exit");
    }

    // a media server added or removed: its tab comes or goes
    D.onChange(function () {
        if (!TV.library || !tabEls.length) return;
        var now = TV.library.tabs().map(function (t) { return t.id + "=" + t.label; }).join(",");
        if (now === mediaIds) return;
        retab();
    });
    /* The tabs drawn again (a media server, the Sports tab switched on or off); the one you were on stays focused */
    function retab() {
        cancelTabSwitch();
        var was = TABS[tabIndex] && TABS[tabIndex].id;
        buildTabs();
        var ids = TABS.map(function (t) { return t.id; });
        if (current && ids.indexOf(current) < 0) { go(rootTab()); return; }
        tabIndex = Math.max(0, ids.indexOf(was));
        paintTabs();
    }

    TV.shell = {
        screen: screen, go: go, toTabs: toTabs, toView: toView,
        tabs: function () { return TABS.slice(); },
        focusOn: function () { return focusOn; },
        current: function () { return current; },
        retab: function () { if (tabEls.length) retab(); },
        updateBadge: function () { if (tabEls.length) retab(); },
        refreshView: function () { if (current && TV.topNav() === screen) { var v = viewOf(current); if (v.show) v.show(); if (focusOn === "view") v.enter(); else v.blur(); paintTabs(); } }
    };

    /* ---------- opened by another app (APL Launcher's Top Shelf…) ---------- */
    /* LG (webOS): the same requests come as launch parameters, once ({"channel": "…"}, {"search": "…"}) */
    var webosSeen = "";
    function webosParams(p) {
        var S = global.webOSSystem || global.PalmSystem, txt = p ? JSON.stringify(p) : String(S && S.launchParams || "");
        if (!txt || txt === "{}" || txt === webosSeen) return {};
        webosSeen = txt;
        try { return typeof p === "object" && p ? p : (JSON.parse(txt) || {}); } catch (e) { return {}; }
    }
    /* A subscription ending within a week (or ended): said once a day at the start (#49), for each playlist that gives
       its end date (Xtream, Stalker) */
    function warnExpiry() {
        var now = Date.now(), said = TV.load("expSaid", {}) || {}, today = new Date().toDateString(), changed = false;
        D.sources().forEach(function (s) {
            var exp = s.account && s.account.exp;
            if (s.off || !exp || exp - now > 7 * 86400000 || now - exp > 30 * 86400000 || said[s.id] === today) return;
            said[s.id] = today; changed = true;
            TV.log("subscription of " + s.name + " ends " + new Date(exp).toISOString().slice(0, 10));
            TV.toast("“" + s.name + "” · " + T("Subscription ends {d}", { d: new Date(exp).toLocaleDateString(TV.locale) }), true);
        });
        if (changed) TV.save("expSaid", said);
    }
    function readRequest(params) {
        try {
            var m = {};
            if (TV.WEBOS) m = webosParams(params);
            // Android: the Intent's extras, kept by MainActivity.java until read (once)
            else if (TV.ANDROID) { var a = global.APLAndroid; m = (a && a.request && JSON.parse(a.request() || "{}")) || {}; }
            else {
                var req = global.tizen.application.getCurrentApplication().getRequestedAppControl();
                var data = (req && req.appControl && req.appControl.data) || [];
                data.forEach(function (d) { m[d.key] = d.value && d.value[0]; });
            }
            if (m.channel) { var ch = D.channel(m.channel); if (ch) { TV.live.play(ch); return true; } }
            // From APL Launcher's Top Shelf: a title's page, or straight back into it
            var cat = D.catalog(), byId = function (id) { return cat && (cat.movies.byId[id] || cat.series.byId[id]); };
            if (m.title && byId(m.title)) { TV.detail.open(byId(m.title)); return true; }
            if (m.resume && byId(m.resume)) {
                var it = byId(m.resume), r = D.resumeOf(it.id);
                if (it.kind === "movie") TV.detail.play(it, r && !r.done ? r.pos : 0); else TV.detail.open(it, { resume: true });
                return true;
            }
            if (m.tab && TV.views[m.tab]) { go(m.tab, true); return true; }
            // a page of Settings to add a source (APL Launcher, a test): settings=phone|media|plex|jellyfin|stremio
            if (m.settings && TV.setup && /^(phone|media|plex|jellyfin|stremio)$/.test(m.settings)) { TV.setup.media(m.settings); return true; }
            // A search asked from outside (voice, APL Launcher): search=<words>
            if (m.search && TV.voice) { TV.voice.search(String(m.search).slice(0, 80)); return true; }
            if (m.play === "last") { var last = D.channel(TV.pref("lastChannel")); if (last) { TV.live.play(last); return true; } }
        } catch (e) {}
        return false;
    }
    // Opened again while already in front (APL Launcher's Top Shelf): Tizen says so with "appcontrol"
    global.addEventListener("appcontrol", function () { setTimeout(readRequest, 100); });
    // LG: opened again while running (its icon, a voice request): the new parameters, then to the front
    document.addEventListener("webOSRelaunch", function (e) {
        var S = global.webOSSystem || global.PalmSystem;
        try { if (S && S.activate) S.activate(); } catch (x) {}
        setTimeout(function () { readRequest(e && e.detail); }, 100);
    });
    document.addEventListener("visibilitychange", function () {
        if (!document.hidden) { if (!TV.WEBOS) setTimeout(readRequest, 200); TV.registerKeys(); }
        else pushShelf();
    });

    /* ---------- APL Launcher's Top Shelf ----------
       What you were watching and your channels, with the data to open each one here (app control
       "resume", "title", "channel"). Sent when you leave APL TV and every few minutes. */
    function pushShelf() {
        // APL Launcher: Samsung and LG screens through the helper service (/tmp/apltv-shelf.json), Android through
        // the app itself (ShelfProvider.java, a new .apk: an older one has no Bridge.shelf and gets nothing)
        var A = global.APLAndroid;
        var send = TV.ANDROID ? (A && A.shelf ? function (o) { A.shelf(JSON.stringify(o)); } : null)
                 : (TV.TIZEN || TV.WEBOS) && TV.helper && TV.helper.shelf ? TV.helper.shelf : null;
        if (!send || !D.catalog()) return;
        try {
            var cont = D.continueWatching().slice(0, 12).map(function (x) {
                var it = x.item, r = x.resume;
                return { title: it.title || it.name, sub: r.upNext ? T("Up Next") + " · " + (r.epLabel || "") : (r.epLabel || ""), kind: it.kind,
                         image: TV.sized(it.backdrop || it.poster || "", "w780"), poster: TV.sized(it.poster || "", "w342"),
                         progress: r.upNext || !r.dur ? 0 : Math.round(100 * r.pos / r.dur) / 100, data: { resume: it.id } };
            });
            var chans = (D.favChannels().length ? D.favChannels() : D.recentChannels()).slice(0, 16).map(function (c) {
                var n = TV.epg.now(c), cur = n && n.cur;
                return { name: c.name, num: c.num, logo: c.logo || "", now: cur ? cur[2] : "", data: { channel: c.id } };
            });
            var watched = D.recentlyWatched().slice(0, 12).map(function (it) { return { title: it.title || it.name, kind: it.kind, poster: TV.sized(it.poster || "", "w342"), data: { title: it.id } }; });
            var lc = D.channel(TV.pref("lastChannel")), ln = lc && TV.epg.now(lc), lcur = ln && ln.cur;
            var last = lc ? { name: lc.name, num: lc.num, logo: lc.logo || "", now: lcur ? lcur[2] : "", progress: lcur ? Math.round(TV.epg.progress(lcur) * 100) / 100 : 0, data: { channel: lc.id } } : null;
            send({ v: 1, app: "APLTVMedia.TV", at: Date.now(), lang: TV.lang, continueWatching: cont, lastChannel: last, channels: chans, recentlyWatched: watched,
                   favorites: !!D.favChannels().length });
        } catch (e) { TV.log("shelf: " + e.message); }
    }
    setInterval(function () { if (!document.hidden) pushShelf(); }, 5 * 60 * 1000);
    TV.pushShelf = function () { clearTimeout(shelfSoon); shelfSoon = setTimeout(pushShelf, 1500); };
    TV.shelfNow = pushShelf;      // Android: MainActivity.java, when APL TV goes to the background
    var shelfSoon = null;
    var themesBuilt = false;
    D.onChange(function (w) { if (w === "catalog" && !themesBuilt && D.catalog()) { themesBuilt = true; setTimeout(D.buildThemes, 1500); } });
    setTimeout(pushShelf, 12000);
    // The title cache of the first versions is cleared once (titles are matched better now)
    setTimeout(function () {
        if (TV.load("pruned-meta-v4")) return;
        var n = 0;
        ["meta:v2:", "meta:v3:", "meta:v4:"].reduce(function (p, pre) { return p.then(function () { return TV.idb.prune(pre).then(function (c) { n += c; }); }); }, Promise.resolve())
            .then(function () { TV.log("old title cache cleared: " + n + " entries"); TV.save("pruned-meta-v4", 1); });
    }, 90000);

    /* No "Pick up where you left off?" question at start-up (Aura TV 1.4.17.229): a movie or episode is resumed
       from the Continue Watching row, and Live TV opens on Recent playing the last channel (js/live.js view.show). */

    /* ---------- start-up ---------- */
    function boot() {
        TV.registerKeys();
        buildTabs();
        var bootMsg = TV.$("bootMsg");
        TV.pushNav(screen);
        TV.log("Aura TV " + ((global.TV_BUILD && global.TV_BUILD.version) || TV.VERSION) + (global.TV_UPDATE && global.TV_UPDATE.fromBundle ? " (downloaded update, installed " + global.TV_UPDATE.installed + ")" : "") + " starting, " + (TV.PREVIEW ? "preview" : "screen") + ", avplay " + (TV.player.native ? "yes" : "no"));
        TV.heap("start");
        try { if (TV.DEV && navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then(function (e) { TV.log("storage " + Math.round(e.usage / 1048576) + " MB used of " + Math.round(e.quota / 1048576) + " MB"); }); } catch (e) {}
        D.start(function (m) { bootMsg.textContent = m; }).then(function () {
            var hasData = D.sources().length && D.catalog() && (D.catalog().live.chans.length || D.catalog().movies.items.length || D.catalog().series.items.length);
            var tab = TV.pref("startTab") || "home";
            if (tab === "settings" || tab === "search" || !TV.views[tab] || !TABS.some(function (t) { return t.id === tab; })) tab = "home";
            go(hasData ? tab : "home", true);
            // the first start (or the first after this update): how to show the playlist, then the rest
            function offers() {
                function afterSetup() {}
                // Aura TV: the five-step setup over Home (js/firstrun.js), once; it also stands for the playlist question
                if (TV.firstRun && TV.firstRun.needed()) setTimeout(function () { TV.firstRun.open(afterSetup); }, 500);
                else if (TV.pref("setupDone") !== 1 && TV.playlistSetup) setTimeout(function () { TV.playlistSetup(afterSetup); }, 700);
                else afterSetup();
            }
            // a stop without warning last time (js/crash.js): its box comes first
            if (TV.crash) TV.crash.check(offers); else offers();
            setTimeout(function () { TV.$("boot").classList.add("is-hidden"); document.body.classList.remove("is-booting"); global.TV_BOOT_OK = true; }, 150);
            readRequest();
            if (TV.voice) TV.voice.start();
            TV.heap("catalog loaded");
            setTimeout(function () { TV.epg.loadAll(); }, 1500);
            setTimeout(warnExpiry, 20000);
        }, function (e) {
            TV.log("start failed: " + e.message);
            global.TV_BOOT_OK = true;
            go("home", true);
            TV.$("boot").classList.add("is-hidden");
        });
    }
    // Dev builds: start the helper early so the PC can read the log
    if (TV.DEV && !TV.PREVIEW) setTimeout(function () { TV.helper.start().catch(function () {}); }, 2000);
    /* Dev builds: smoothness meter. Every 10 s while keys are pressed: frames drawn, frames over 34 ms (a
       visible hitch at 60 Hz), the worst one, how long presses took to show, and the JavaScript memory. */
    if (TV.DEV) (function () {
        var last = 0, frames = 0, slow = 0, worst = 0, keys = [], active = 0, marks = [], causes = {}, slowList = [], win = null;
        TV.mark = function (name) { marks.push([Date.now(), name]); if (marks.length > 40) marks.shift(); };
        function frame(t) {
            if (last) {
                var d = t - last; frames++; if (d > worst) worst = d;
                if (win) { win.frames++; if (d > win.worst) win.worst = d; if (d > 34) { win.slow++; if (win.list.length < 16) win.list.push(Math.round(d) + "@" + (Date.now() - (TV.keyAt || 0)) + (TV.perfTag || "")); } }
                if (d > 34) {
                    slow++;
                    var now = Date.now(), why = "idle";
                    for (var i = marks.length - 1; i >= 0; i--) if (now - marks[i][0] < d + 60) { why = marks[i][1]; break; }
                    causes[why] = (causes[why] || 0) + 1;
                    if (slowList.length < 30) slowList.push(Math.round(d) + why);
                }
            }
            last = t; requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
        TV.perf = { key: function (ms) { keys.push(ms); active = Date.now(); } };
        // a test's own measure: frames drawn between begin and end, the slow ones (over 34 ms) and the worst
        TV.perf.begin = function (label) { win = { label: label, t: performance.now(), frames: 0, slow: 0, worst: 0, list: [] }; };
        TV.perf.end = function () {
            if (!win) return "";
            var dur = performance.now() - win.t, s = "perfwin " + win.label + ": " + Math.round(win.frames * 1000 / Math.max(1, dur)) + " fps (" + win.frames + " frames, " + Math.round(dur) + " ms), " +
                win.slow + " slow, worst " + Math.round(win.worst) + " ms" + (win.list.length ? " [" + win.list.join(" ") + "]" : "");
            win = null; TV.log(s); return s;
        };
        var longN = 0, longMs = 0, longList = [], clockGap = Date.now() - performance.now();
        try {
            new PerformanceObserver(function (l) { l.getEntries().forEach(function (e) { longN++; longMs += e.duration; if (longList.length < 20) { var at = Math.round(e.startTime + clockGap - TV.keyAt), lastMark = ""; for (var q = marks.length - 1; q >= 0; q--) if (marks[q][0] <= e.startTime + clockGap + 5) { lastMark = marks[q][1] + (Math.round(e.startTime + clockGap - marks[q][0])); break; } longList.push(Math.round(e.duration) + "@" + at + "(" + lastMark + ")"); } }); }).observe({ entryTypes: ["longtask"] });
        } catch (e) { TV.log("no long task observer: " + e.message); }
        setInterval(function () {
            if (Date.now() - active < 11000 && keys.length) {
                var sum = 0, max = 0; keys.forEach(function (k) { sum += k; if (k > max) max = k; });
                var mem = global.performance && performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) + " MB" : "?";
                TV.log("perf: " + frames + " frames, " + slow + " slow, worst " + Math.round(worst) + " ms; " + keys.length + " keys, avg " + Math.round(sum / keys.length) + " ms, max " + max + " ms; slow after: " + JSON.stringify(causes) + " " + slowList.join(" ") + " | long tasks " + longN + " = " + Math.round(longMs) + " ms: " + longList.join(" "));
            }
            frames = slow = worst = 0; keys = []; causes = {}; slowList = []; longN = longMs = 0; longList = [];
        }, 10000);
    })();
    global.addEventListener("error", function (e) { TV.log("JS error: " + e.message + " @" + (e.filename || "").split("/").pop() + ":" + e.lineno); });
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})(window);
