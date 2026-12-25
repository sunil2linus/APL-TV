/* ============================================================
   firstrun.js: the first-run setup of Aura TV, a glass panel over Home.
   Five steps, in order, each one opened once the one before is done or
   skipped:
     1. Your Name        (the profile's name, or "Default" kept)
     2. Customize Home   (choose languages & genres or skip)
     3. Add IPTV / Media Server (from the phone, with the remote, or a server)
     4. Service Provider (Real-Debrid / TorBox: both keys on one phone page)
     5. TMDB Key         (free; Home's movie and series rows need it)
   Home keeps filling in behind the panel as playlists and keys arrive.
   Pages it opens (Customize Home, the IPTV forms) come back here with
   Back; no other screen opens until every step is done or skipped.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, el = TV.el, esc = TV.esc, T = TV.t, D = TV.data;
    var DONE_KEY = "auraFirstRunV2", STEPS_KEY = "auraFirstRunSteps";
    var STEPS = ["name", "home", "iptv", "debrid", "tmdb"];

    var root = null, panel = null, nav = null, open = false, away = false, onFinish = null;
    var state = {};             // step id: "done" | "skip"
    var editing = "";           // a step done already, opened again
    var focusAfter = null;      // what gets the focus after a redraw: "step:<id>", "btn:<n>", "finish"

    function K() { return (TV.settings && TV.settings.keys) || {}; }
    function touch() { return !!(TV.touchOn && TV.touchOn()); }
    function debridOk() { return !!(K().debridOk && K().debridOk()); }
    function saveState() { TV.save(STEPS_KEY, state); }

    /* What is already set counts as done: a playlist, a debrid key, a TMDB key */
    function sense() {
        if (!state.iptv && D.sources().some(function (s) { return s.type !== "free"; })) state.iptv = "done";
        if (!state.debrid && debridOk()) { var d = K().debridStatus(); if (d.rd || d.tb) state.debrid = "done"; }
        if (!state.tmdb && TV.meta && TV.meta.enabled()) state.tmdb = "done";
    }
    function current() {
        if (editing) return editing;
        for (var i = 0; i < STEPS.length; i++) if (!state[STEPS[i]]) return STEPS[i];
        return "";
    }
    function allDone() { for (var i = 0; i < STEPS.length; i++) if (!state[STEPS[i]]) return false; return true; }
    function resolve(id, how) {
        state[id] = how;
        if (editing === id) editing = "";
        saveState();
        focusAfter = null;
        draw();
    }

    /* ---------- each step: its title, what it shows once done, its text and its buttons ---------- */
    function profileName() { return TV.profiles ? TV.profiles.active().name : "Default"; }
    function homeSummary() {
        var hc = TV.homeConfig;
        if (!hc) return "";
        var c = hc.get() || {};
        return (c.categories || c.languages || []).map(function (x) {
            return hc.categoryLabel ? hc.categoryLabel(x) : (x.kind === "genre" ? hc.genreName(x.id) : hc.langName(x.code));
        }).filter(Boolean).join(" · ");
    }
    function sourcesSummary() {
        return D.sources().filter(function (s) { return s.type !== "free"; }).map(function (s) { return s.name; }).join(" · ");
    }
    function debridSummary() {
        if (!debridOk()) return "";
        var d = K().debridStatus();
        return [d.rd ? "Real-Debrid" : "", d.tb ? "TorBox" : ""].filter(Boolean).join(" · ");
    }
    function summary(id) {
        var s = state[id];
        if (id === "name") return profileName();
        if (id === "home") return hasLanguages() ? homeSummary() : (s === "skip" ? T("Skipped") : "");
        if (id === "iptv") return sourcesSummary() || (s === "skip" ? T("Skipped") : "");
        if (id === "debrid") return debridSummary() || (s === "skip" ? T("Skipped") : "");
        if (id === "tmdb") return TV.meta && TV.meta.enabled() ? T("Key saved") : (s === "skip" ? T("Skipped") : "");
        return "";
    }
    function title(id) {
        return { name: T("Your Name"), home: T("Customize Home"), iptv: T("Add IPTV / Media Server"), debrid: T("Service Provider"), tmdb: T("TMDB Key") }[id];
    }
    function link(label, url) { return { label: label, url: url }; }

    function scanButton(which) {
        return { label: T("Scan with another phone"), icon: "phone", run: function () { goAway(which); } };
    }
    function stepBody(id) {
        var tv = !touch();
        if (id === "name") return {
            text: T("The name of this profile, shown at the top of the screen. Keep “Default” or type yours."),
            buttons: [
                { label: T("Edit Name"), primary: true, run: editName },
                { label: T("Keep “{name}”", { name: profileName() }), run: function () { resolve("name", "done"); } }
            ] };
        if (id === "home") return {
            text: T("Choose the languages and genres you want on Home. You can change them later in Settings."),
            buttons: [
                { label: T("Customize Languages & Genres"), primary: true, run: function () { goAway("home"); } },
                { label: hasLanguages() ? T("Continue") : T("Skip"), run: finishHome }
            ] };
        if (id === "iptv") return {
            text: T("Your IPTV playlist (Xtream, M3U, Stalker) or your own media server (Jellyfin, Emby, Plex, Stremio). Home fills in as it loads."),
            buttons: (tv ? [
                { label: T("Set Up IPTV from Phone"), primary: true, icon: "phone", run: function () { goAway("phone"); } },
                { label: T("Set Up IPTV with Remote"), icon: "keyboard", run: function () { goAway("remote"); } }
            ] : [
                { label: T("Enter IPTV Details"), primary: true, icon: "keyboard", run: function () { goAway("remote"); } },
                scanButton("phone")
            ]).concat([
                { label: T("Media Server"), icon: "film", run: function () { goAway("media"); } },
                { label: state.iptv === "done" ? T("Continue") : T("Skip"), run: function () { resolve("iptv", state.iptv === "done" ? "done" : "skip"); } }
            ]) };
        if (id === "debrid") {
            if (!debridOk()) return {
                text: T("Real-Debrid and TorBox play cached movies and series in Full HD and 4K. They need the Aura TV app for Android."),
                buttons: [{ label: T("Skip"), primary: true, run: function () { resolve("debrid", "skip"); } }] };
            var d = K().debridStatus(), any = d.rd || d.tb;
            return {
                text: tv ? T("Scan the code to paste your Real-Debrid and TorBox keys on your phone, both on one page, or type one with the remote. One is enough.")
                         : T("Paste your Real-Debrid or TorBox API key. One is enough."),
                qr: tv ? "debrid" : "",
                buttons: [
                    { label: "Real-Debrid" + (d.rd ? " ✓" : ""), primary: !any, icon: tv ? "keyboard" : "", run: function () { debridKey("rd", "Real-Debrid", !!d.rd); } },
                    { label: "TorBox" + (d.tb ? " ✓" : ""), icon: tv ? "keyboard" : "", run: function () { debridKey("tb", "TorBox", !!d.tb); } },
                    { label: any ? T("Continue") : T("Skip"), primary: any, run: function () { resolve("debrid", any ? "done" : "skip"); } }
                ],
                links: [{ text: T("No account yet?") }, link("real-debrid.com", "https://real-debrid.com"), link("torbox.app", "https://torbox.app")] };
        }
        if (id === "tmdb") {
            var has = !!(TV.meta && TV.meta.enabled()), fixed = TV.meta && TV.meta.keySource() === "setup";
            return {
                text: T("TMDB gives Home its movie and series rows, and the posters, plots and ratings. The key is free: sign up, then Settings › API › Create."),
                qr: tv && !fixed ? "tmdb" : "",
                buttons: fixed ? [{ label: T("Continue"), primary: true, run: function () { resolve("tmdb", "done"); } }] : [
                    { label: tv ? T("Type Key with Remote") : T("Paste TMDB Key"), primary: !has, icon: tv ? "keyboard" : "", run: tmdbKey },
                    { label: has ? T("Continue") : T("Skip"), primary: has, run: function () { resolve("tmdb", has ? "done" : "skip"); } }
                ],
                links: [{ text: T("No account yet? Free at") }, link("themoviedb.org/signup", "https://www.themoviedb.org/signup")] };
        }
        return { text: "", buttons: [] };
    }

    /* ---------- the steps' actions ---------- */
    function editName() {
        var p = TV.profiles && TV.profiles.active();
        if (!p) { resolve("name", "done"); return; }
        var shown = panel && panel.querySelector(".frun__step.is-current .frun__val");
        TV.editText({ title: T("Your Name"), value: p.name === "Default" ? "" : p.name, placeholder: T("Name"),
            onInput: function (v) { if (shown) shown.textContent = v || p.name; },
            onDone: function (v) {
                v = String(v || "").trim().slice(0, 24);
                if (v) TV.profiles.update(p.id, { name: v });
                resolve("name", "done");
            },
            onCancel: function () { draw(); } });
    }
    function hasLanguages() {
        return !!(TV.homeConfig && TV.homeConfig.get().categories.length);
    }
    function finishHome() {
        if (TV.homeConfig && !TV.load("auraHomeConfig", null)) TV.save("auraHomeConfig", TV.homeConfig.get());
        TV.save("auraHomeSetupV1", 1);
        resolve("home", hasLanguages() ? "done" : "skip");
    }
    function debridKey(service, name, connected) {
        var k = K();
        if (touch()) { k.debridPrompt(service, name, connected, function () { after(); }); return; }
        var shown = panel && panel.querySelector(".frun__step.is-current .frun__val");
        TV.editText({ title: name, value: "", secret: true, placeholder: name + " API key",
            onInput: function (v) { if (shown) shown.textContent = v ? new Array(Math.min(v.length, 16) + 1).join("•") : ""; },
            onDone: function (v) { if (!String(v || "").trim()) { draw(); return; } k.verifyDebridKey(service, name, v).then(after, after); },
            onCancel: function () { draw(); } });
        function after() {
            var d = k.debridStatus();
            if (d.rd || d.tb) resolve("debrid", "done"); else draw();
        }
    }
    function tmdbKey() {
        var k = K();
        if (touch()) { k.tmdbPrompt(function () { after(); }); return; }
        var shown = panel && panel.querySelector(".frun__step.is-current .frun__val");
        TV.editText({ title: T("TMDB Key"), value: "", placeholder: "TMDB API key",
            onInput: function (v) { if (shown) shown.textContent = v ? new Array(Math.min(v.length, 16) + 1).join("•") : ""; },
            onDone: function (v) { if (!String(v || "").trim()) { draw(); return; } TV.toast(T("Checking the key…")); k.takeTmdbKey(v).then(after, after); },
            onCancel: function () { draw(); } });
        function after() { if (TV.meta && TV.meta.enabled()) resolve("tmdb", "done"); else draw(); }
    }
    function openLink(url) {
        var A = global.APLAndroid;
        if (A && A.openLink) { try { if (A.openLink(url)) return; } catch (e) {} }
        if (!TV.ANDROID && global.open) { global.open(url, "_blank"); return; }
        TV.toast(url.replace(/^https?:\/\/(www\.)?/, ""));
    }

    /* ---------- a page of Settings, opened from here (Back comes back here) ---------- */
    var pill = null;
    function goAway(which) {
        stopQr();
        away = true;
        hide();
        TV.settings.openForSetup(which);
        showPill(true);
    }
    /* Over those pages: Back to the setup (a tap on a phone; the remote's Back key on a TV) */
    function showPill(on) {
        if (!pill) {
            pill = el("div", "frun__pill");
            pill.addEventListener("click", function (e) {
                e.stopPropagation();
                if (!away || !touch()) return;
                TV.sound.back();
                TV.shell.screen.key(27);               // like the Back key: one page up, then the setup
            });
            document.body.appendChild(pill);
        }
        pill.innerHTML = touch() ? "‹ " + esc(T("Back")) : "<b>" + esc(T("Back")) + "</b> " + esc(T("returns to the setup"));
        pill.classList.toggle("is-touch", touch());
        pill.classList.toggle("is-on", !!on);
    }

    /* ---------- the phone (QR code): Real-Debrid + TorBox on one page, or the TMDB key ---------- */
    /* One code for the step, kept while the step is on screen: a redraw moves its box into the new panel. A new code
       each redraw (with the old one's close racing it) was ended as soon as it was made. */
    var qr = null;                             // { mode, box, state, token, stopped, timer }
    function stopQr() {
        var q = qr;
        if (!q) return;
        qr = null;
        q.stopped = true; clearInterval(q.timer);
        if (q.token && TV.helper && TV.helper.close) TV.helper.close(q.token);
    }
    function startQr(mode, holder) {
        if (qr && qr.mode === mode) { holder.insertBefore(qr.state, holder.firstChild); holder.insertBefore(qr.box, qr.state); return; }
        stopQr();
        var q = qr = { mode: mode, box: el("div", "frun__qrbox", "<div class='frun__qrmsg'>" + esc(T("Starting…")) + "</div>"), state: el("div", "frun__qrstate"), token: "", stopped: false, timer: null };
        holder.insertBefore(q.state, holder.firstChild); holder.insertBefore(q.box, q.state);
        if (!TV.helper || !TV.helper.session) { q.box.innerHTML = "<div class='frun__qrmsg'>" + esc(T("Use the remote on this screen.")) + "</div>"; return; }
        TV.helper.session().then(function (s) {
            if (q.stopped) { TV.helper.close(s.token); return; }
            q.token = s.token;
            var base = s.urls && s.urls[0];
            if (!base) throw new Error(T("The screen is not on a network."));
            var url = base + (base.indexOf("?") >= 0 ? "&" : "?") + "mode=" + mode + (s.pairingKey ? "#" + s.pairingKey : "");
            q.box.innerHTML = "";
            q.box.appendChild(TV.qr.canvas(url, 236));
            q.state.innerHTML = "<i></i>" + esc(T("Code: {code}", { code: s.token }));
            q.timer = setInterval(function () {
                if (q.asking || q.stopped) return;          // one question to the phone page at a time
                q.asking = true;
                TV.helper.pending(s.token).then(function (r) {
                    q.asking = false;
                    if (q.stopped || !r) return;
                    if (r.expired) { stopQr(); draw(); return; }
                    if (!r.items || !r.items.length) return;
                    var it = r.items[r.items.length - 1], jobs = [], k = K();
                    q.state.innerHTML = "<i></i>" + esc(T("Received! Checking…"));
                    if (it.tmdb) jobs.push(k.takeTmdbKey(it.tmdb));
                    if (it.rdKey || it.tbKey) jobs.push(k.takeDebridKeys(it.rdKey, it.tbKey));
                    Promise.all(jobs).then(function () {
                        if (q.stopped || !open) return;
                        stopQr();
                        if (mode === "tmdb" && TV.meta.enabled()) resolve("tmdb", "done");
                        else if (mode === "debrid" && debridSummary()) resolve("debrid", "done");
                        else draw();
                    });
                }).catch(function () { q.asking = false; });
            }, 1500);
        }).catch(function (e) {
            if (q.stopped) return;
            TV.log("first-run setup: phone page: " + e.message);
            q.box.innerHTML = "<div class='frun__qrmsg'>" + esc(T("The phone page could not start ({e}). Use the remote instead.", { e: e.message })) + "</div>";
        });
    }

    /* ---------- drawing ---------- */
    function build() {
        root = el("div", "frun");
        root.id = "firstrun";
        panel = el("div", "frun__panel");
        root.appendChild(panel);
        document.body.appendChild(root);
        // a tap: on a button or a step it acts (OK), elsewhere nothing; the page under the panel never gets it
        root.addEventListener("click", function (e) {
            e.stopPropagation();
            if (!nav || TV.topNav() !== nav) return;
            for (var n = e.target; n && n !== root; n = n.parentNode) {
                if (n._frunLink) { openLink(n._frunLink); return; }
                var i = nav.tiles.indexOf(n);
                if (i >= 0) { nav.focus(i); TV.sound.select(); nav.ok(); return; }
            }
        });
        ["touchstart", "touchmove", "touchend", "wheel"].forEach(function (t) { root.addEventListener(t, function (e) { e.stopPropagation(); }, false); });
    }
    function draw() {
        if (!open) return;
        if (!root) build();
        sense();
        var cur = current(), tv = !touch();
        panel.innerHTML = "";
        var head = el("div", "frun__head");
        var intro = T("Five quick steps. Skip any to keep its default, and change anything later in Settings.");
        if (!tv) intro += " " + T("Enter details here or scan a QR code with another phone on the same Wi-Fi.");
        head.innerHTML = "<div class='frun__kicker'>" + esc(T("Set Up Aura TV")) + "</div>" +
            "<h1 class='frun__title'>" + esc(T("Welcome to Aura TV")) + "</h1>" +
            "<p class='frun__sub'>" + esc(intro) + "</p>";
        var dots = el("div", "frun__dots");
        STEPS.forEach(function (id) { dots.appendChild(el("i", state[id] === "skip" ? "is-skip" : state[id] ? "is-done" : id === cur ? "is-on" : "")); });
        head.appendChild(dots);
        panel.appendChild(head);

        var list = el("div", "frun__steps"), tiles = [], acts = [], want = -1, firstBtn = -1, btnTiles = [];
        STEPS.forEach(function (id, n) {
            var st = state[id], isCur = id === cur, locked = !st && !isCur;
            var row = el("div", "frun__step" + (isCur ? " is-current" : "") + (st && !isCur ? (st === "skip" ? " is-done is-skip" : " is-done") : "") + (locked ? " is-locked" : ""));
            var badge = st && !isCur ? (st === "skip" ? "–" : "✓") : String(n + 1);
            var top = el("div", "frun__top");
            top.innerHTML = "<span class='frun__badge'>" + esc(badge) + "</span><span class='frun__name'>" + esc(title(id)) + "</span>" +
                "<span class='frun__val'>" + esc(locked || (isCur && !st) ? "" : summary(id)) + "</span>" +
                (st && !isCur ? "<span class='frun__edit'>" + esc(T("Change")) + "</span>" : "");
            row.appendChild(top);
            if (st && !isCur) {
                // a step done: OK opens it again
                tiles.push(top); acts.push(function () { editing = id; focusAfter = null; draw(); });
                if (focusAfter === "step:" + id) want = tiles.length - 1;
            }
            if (isCur && editing === id) {
                // a step opened again: its title closes it (a phone has no Back key on screen)
                tiles.push(top); acts.push(back);
            }
            if (isCur) {
                var b = stepBody(id), body = el("div", "frun__body"), main = el("div", "frun__main");
                // Start a QR session on touch devices only when the user requests one.
                if (!tv && b.buttons.length > 1 && (id === "debrid" || id === "tmdb")) {
                    b.buttons.splice(b.buttons.length - 1, 0, scanButton(id));
                }
                main.appendChild(el("p", "frun__text", esc(b.text)));
                var btns = el("div", "frun__btns");
                b.buttons.forEach(function (bt, bi) {
                    var d = el("div", "btn frun__btn" + (bt.primary ? " is-primary" : ""), (bt.icon ? TV.icon(bt.icon, 28) : "") + "<span>" + esc(bt.label) + "</span>");
                    btns.appendChild(d);
                    tiles.push(d); acts.push(bt.run); btnTiles.push(d);
                    if (firstBtn < 0) firstBtn = tiles.length - 1;
                    if (focusAfter === "btn:" + bi) want = tiles.length - 1;
                });
                main.appendChild(btns);
                if (b.links) {
                    var ln = el("div", "frun__links");
                    b.links.forEach(function (l) {
                        if (!l.url) { ln.appendChild(el("span", "", esc(l.text))); return; }
                        var a = el("span", "frun__link", esc(l.label));
                        if (!tv) a._frunLink = l.url;
                        ln.appendChild(a);
                    });
                    main.appendChild(ln);
                }
                body.appendChild(main);
                if (b.qr) {
                    var qh = el("div", "frun__qr");
                    qh.appendChild(el("div", "frun__qrcap", esc(T("Scan with your phone"))));
                    body.appendChild(qh);
                    startQr(b.qr, qh);
                } else stopQr();
                row.appendChild(body);
            }
            list.appendChild(row);
        });
        if (!cur) stopQr();
        panel.appendChild(list);

        var foot = el("div", "frun__foot");
        if (allDone() && !editing) {
            var fin = el("div", "btn frun__btn is-primary frun__finish", "<span>" + esc(T("Start Watching")) + "</span>");
            foot.appendChild(fin);
            tiles.push(fin); acts.push(finish);
            want = tiles.length - 1;
        } else {
            foot.appendChild(el("div", "frun__hint", esc(editing ? T("Back closes this step without changes.") : "You can finish setup later anytime in Settings.")));
            if (!editing) {
                var laterBtn = el("div", "btn frun__btn frun__later", "<span>Finish Setup Later</span>");
                foot.appendChild(laterBtn);
                tiles.push(laterBtn); acts.push(finishLater);
            }
        }
        panel.appendChild(foot);

        if (nav) TV.popNav(nav);
        nav = new TV.Nav({
            onFocus: function (i, t) { inView(t); },
            onSelect: function (i) { if (acts[i]) acts[i](); },
            onBack: back,
            // Left / Right go through the step's buttons in order, whatever line they wrapped to
            onKey: function (code) {
                if (code !== TV.KEY.LEFT && code !== TV.KEY.RIGHT) return false;
                var b = btnTiles.indexOf(nav.current());
                if (b < 0) return false;
                var n = b + (code === TV.KEY.LEFT ? -1 : 1);
                if (n < 0 || n >= btnTiles.length) { TV.sound.edge(); return true; }
                nav.focus(tiles.indexOf(btnTiles[n])); TV.sound.tick();
                return true;
            }
        });
        TV.pushNav(nav);
        nav.setTiles(tiles, want >= 0 ? want : firstBtn >= 0 ? firstBtn : 0);
        if (!tv) nav.blur();                     // a phone: nothing lit up as if chosen already
        focusAfter = null;
    }
    function inView(t) {
        var box = panel;
        if (!box || box.scrollHeight <= box.clientHeight + 1) return;
        var r = t.getBoundingClientRect(), pr = box.getBoundingClientRect(), room = 60;
        if (r.top - room < pr.top) box.scrollTop -= pr.top - r.top + room;
        else if (r.bottom + room > pr.bottom) box.scrollTop += r.bottom + room - pr.bottom;
    }
    function back() {
        if (editing) { var id = editing; editing = ""; focusAfter = "step:" + id; draw(); return; }
        TV.sound.edge();
        TV.toast(T("Finish or skip the steps to start watching"));
    }

    function show() {
        showPill(false);
        if (!root) build();
        document.body.classList.add("is-setup");
        root.classList.add("is-open");
        open = true;
        draw();
    }
    function hide() {
        open = false;
        if (root) root.classList.remove("is-open");
        if (nav) { TV.popNav(nav); nav = null; }
    }
    function finishLater() {
        TV.save("auraSetupDeferred", 1);
        finish(true);
    }
    function finish(deferred) {
        stopQr();
        hide();
        away = false;
        showPill(false);
        document.body.classList.remove("is-setup");
        TV.save(DONE_KEY, 1);
        TV.save("auraHomeSetupV1", 1);
        if (!deferred) TV.save("auraSetupDeferred", 0);
        TV.setPref("setupDone", 1);                 // the playlist's tidy options keep their defaults (Settings › Playback)
        TV.log("first-run setup: " + (deferred ? "deferred " : "") + STEPS.map(function (id) { return id + "=" + state[id]; }).join(" "));
        if (TV.shell) { TV.shell.go("home", true); }
        var f = onFinish; onFinish = null;
        if (f) f();
    }

    TV.firstRun = {
        needed: function () { return !TV.load(DONE_KEY, 0); },
        isDeferred: function () { return !!TV.load("auraSetupDeferred", 0); },
        active: function () { return open || away; },
        away: function () { return away; },
        /* again: from Settings, every step open again (what is set shows as done) */
        open: function (done, again) {
            state = again ? {} : (TV.load(STEPS_KEY, null) || {});
            editing = ""; focusAfter = null; onFinish = done || null; away = false;
            if (TV.shell && TV.shell.current() !== "home") TV.shell.go("home");
            show();
        },
        /* back from a page of Settings opened by a step */
        resume: function (what) {
            away = false;
            if (TV.shell) TV.shell.go("home");
            // A successful QR submission can also complete a previously skipped step.
            if (what === "iptv" || (what === "debrid" && debridSummary()) || (what === "tmdb" && TV.meta && TV.meta.enabled())) {
                state[what] = "done";
                if (editing === what) editing = "";
                saveState();
            }
            if (editing === "home" || current() === "home") finishHome();
            show();
        }
    };
})(window);
