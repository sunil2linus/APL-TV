/* ============================================================
   profiles.js: Aura TV profiles and Kids mode.

   - The app always opens in the last used profile (no "Who's watching?" screen at start).
   - "default" keeps the bare storage keys, so nothing moves for existing installs. Any other profile
     stores its own copy of the PER_PROFILE keys as "p:<id>:<key>" (core.js TV.storeKey).
   - Everything else is shared by every profile: sources, keys, the Stremio/debrid discovery caches
     (stremioHas, stremioImdb…), TMDB caches, prefs (player and display settings belong to the device).
   - Kids profiles: TMDB feeds, search and IPTV categories are limited to family / animation / kids titles;
     an optional 4-digit PIN guards leaving Kids mode and opening Settings.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV;
    var PER_PROFILE = {
        auraLikes: 1, auraDislikes: 1, auraHeroDays: 1, auraHomeConfig: 1, resume: 1, resumeForgot: 1, manualWatched: 1, lastWatch: 1, mylist: 1, favs: 1, recent: 1, hidden: 1, hiddenChans: 1,
        chanGroups: 1, prefVersion: 1, versionPrefs: 1, recentSearches: 1, epSortOrder: 1, stremioPicks: 1, stremioSeries: 1
    };
    var COLORS = ["#0a84ff", "#ff9f0a", "#30d158", "#ff375f", "#bf5af2", "#64d2ff", "#ffd60a", "#8e8e93"];
    var DEFAULT_PROFILE = { id: "default", name: "Default", color: "#0a84ff", kids: false, pin: "" };

    function clean(p) {
        if (!p || typeof p !== "object" || !p.id) return null;
        return {
            id: String(p.id),
            name: String(p.name || "Profile").slice(0, 24),
            color: /^#[0-9a-f]{6}$/i.test(p.color || "") ? p.color : COLORS[0],
            kids: p.id !== "default" && !!p.kids,
            pin: /^\d{4}$/.test(p.pin || "") ? p.pin : ""
        };
    }
    function readList() {
        var raw = TV.load("profiles", null), out = [], seen = {};
        (Array.isArray(raw) ? raw : []).forEach(function (p) { var c = clean(p); if (c && !seen[c.id]) { seen[c.id] = 1; out.push(c); } });
        if (!seen["default"]) out.unshift(clean(DEFAULT_PROFILE));
        return out;
    }
    var list = readList();
    var activeId = String(TV.load("activeProfile", "default") || "default");
    if (!byId(activeId)) activeId = "default";

    function byId(id) { for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]; return null; }
    function active() { return byId(activeId) || list[0]; }
    function saveList() { return TV.save("profiles", list) !== false; }

    /* The storage key of the profile watching (core.js calls it for every TV.load / TV.save / TV.drop) */
    function profileKey(base) { return activeId === "default" ? base : "p:" + activeId + ":" + base; }
    TV.profileKey = profileKey;
    TV.storeKey = function (key) { return PER_PROFILE[key] ? profileKey(key) : key; };

    var listeners = [], unlocked = false;
    function emit() {
        var p = active();
        listeners.forEach(function (fn) { try { fn(p); } catch (e) { if (TV.log) TV.log("profiles listener: " + e.message); } });
    }

    /* ---------- Kids filters (shared by homevod.js, meta.js, data.js) ---------- */
    var KIDS_CAT = /(^|[^a-z])(kids?|children|childrens|cartoons?|toons?|animat|family|disney|nick|nickelodeon|pogo|hungama|cbeebies|cbbc|boomerang|baby|babies|junior|preschool)/i;
    var NOT_KIDS = /adult|xxx|18\s*\+|porn|erotic|horror|for adults/i;
    var KIDS_GENRES = [16, 10751, 10762], BLOCKED_GENRES = [27, 53, 80];
    var safe = {};
    function kindLetter(kind) { return kind === "series" || kind === "tv" || kind === "s" ? "s" : "m"; }
    function isKids() { return !!active().kids; }
    function markHtml() { if (global.document && document.documentElement) document.documentElement.classList.toggle("is-kids", isKids()); }
    function kidsCatOk(c) {
        if (!c || c.adult) return false;
        var t = String(c.raw || "") + " " + String(c.name || "");
        return KIDS_CAT.test(t) && !NOT_KIDS.test(t);
    }
    // A TMDB result ({ genre_ids, adult } or a homevod ref { g }) a kids profile may see
    function kidsTmdbOk(r) {
        if (!r || r.adult === true) return false;
        var g = r.genre_ids || r.g || [], i;
        for (i = 0; i < BLOCKED_GENRES.length; i++) if (g.indexOf(BLOCKED_GENRES[i]) >= 0) return false;
        for (i = 0; i < KIDS_GENRES.length; i++) if (g.indexOf(KIDS_GENRES[i]) >= 0) return true;
        return false;
    }
    // The extra TMDB /discover parameters of a kids feed. kind: "movies" | "series"; genres: the chosen TMDB ids
    function kidsDiscover(kind, code, genres) {
        // A chosen genre (Comedy, Action…) is kept only where a US rating also checks it: English movies.
        // Series and other languages always stay family & animation.
        var g = kind !== "series" && code === "en" ? (genres || []).filter(function (x) { return BLOCKED_GENRES.indexOf(+x) < 0; }) : [];
        var out = { genres: g, without: kind === "series" ? [99, 10763, 10764, 10767].concat(BLOCKED_GENRES) : [99, 10764, 10767].concat(BLOCKED_GENRES) };
        out.withParam = g.length ? "" : "&with_genres=" + (kind === "series" ? "16%7C10762%7C10751" : "16%7C10751");
        // US certifications exist for English releases; other languages rely on the genre filter
        out.cert = kind !== "series" && code === "en" ? "&certification_country=US&certification.lte=PG" : "";
        return out;
    }
    // Titles found through a kids-filtered TMDB list: a kids profile may see them in any row (IPTV or Stremio)
    function markSafe(kind, id) { if (id) safe[kindLetter(kind) + id] = 1; }
    function kidsSafe(x) {
        if (!x) return false;
        var id = (x._ref && x._ref.id) || x.tmdb || "";
        return !!id && !!safe[kindLetter(x.kind) + id];
    }

    /* ---------- PIN ---------- */
    function parentPin(from) {
        if (from && from.pin) return from.pin;
        var d = byId("default");
        if (d && d.pin) return d.pin;
        for (var i = 0; i < list.length; i++) if (!list[i].kids && list[i].pin) return list[i].pin;
        return "";
    }
    function esc(s) { return TV.esc ? TV.esc(s) : String(s); }
    /* A 4-digit keypad in the alert layer: D-pad + OK, the remote's number keys, or touch.
       o: { title, sub, accept: [pins] (check mode) | set: true (new PIN, asked twice), onOk(pin), onCancel } */
    function pinPad(o) {
        var root = TV.$("alert");
        if (!root) { if (o.onCancel) o.onCancel(); return; }
        root.innerHTML = "";
        var box = TV.el("div", "alert__box ppad");
        var title = TV.el("h2", "alert__title", esc(o.title || "Enter PIN"));
        var sub = TV.el("p", "alert__msg ppad__sub", esc(o.sub || ""));
        var dots = TV.el("div", "ppad__dots");
        var grid = TV.el("div", "ppad__grid");
        box.appendChild(title); box.appendChild(sub); box.appendChild(dots); box.appendChild(grid);
        root.appendChild(box);
        var keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "cancel", "0", "del"], tiles = [];
        keys.forEach(function (k) {
            var label = k === "cancel" ? "Cancel" : k === "del" ? "⌫" : k;
            var t = TV.el("div", "ppad__key" + (k.length > 1 ? " is-fn" : ""), esc(label));
            grid.appendChild(t); tiles.push(t);
        });
        var typed = "", first = "", closed = false;
        function paint() {
            var h = "";
            for (var i = 0; i < 4; i++) h += "<i class='" + (i < typed.length ? "is-on" : "") + "'></i>";
            dots.innerHTML = h;
        }
        function close() { if (closed) return; closed = true; root.classList.remove("is-open"); TV.popNav(nav); }
        function wrong(msg) {
            typed = ""; paint();
            box.classList.remove("is-shake"); void box.offsetWidth; box.classList.add("is-shake");
            sub.textContent = msg;
        }
        function full() {
            if (o.set) {
                if (!first) { first = typed; typed = ""; title.textContent = "Confirm PIN"; sub.textContent = "Enter the same 4 digits again."; paint(); return; }
                if (typed !== first) { first = ""; title.textContent = o.title || "New PIN"; wrong("The PINs did not match. Try again."); return; }
                close(); if (o.onOk) o.onOk(typed); return;
            }
            if ((o.accept || []).indexOf(typed) >= 0) { close(); if (o.onOk) o.onOk(typed); return; }
            wrong("Wrong PIN. Try again.");
        }
        function press(k) {
            if (k === "cancel") { close(); if (o.onCancel) o.onCancel(); return; }
            if (k === "del") { typed = typed.slice(0, -1); paint(); return; }
            if (typed.length >= 4) return;
            typed += k; paint();
            if (typed.length === 4) setTimeout(full, 120);
        }
        var nav = new TV.Nav({
            onSelect: function (i) { press(keys[i]); },
            onBack: function () { close(); if (o.onCancel) o.onCancel(); },
            onKey: function (code) {
                var d = TV.digit ? TV.digit(code) : -1;
                if (d >= 0) { press(String(d)); return true; }
                return false;
            }
        });
        paint();
        root.classList.add("is-open");
        TV.pushNav(nav);
        nav.setTiles(tiles, 0);
    }
    function askPin(pins, title, sub, ok, cancel) {
        pins = (pins || []).filter(Boolean);
        if (!pins.length) { ok(); return; }
        pinPad({ title: title, sub: sub, accept: pins, onOk: function () { ok(); }, onCancel: cancel });
    }

    /* ---------- switching ---------- */
    function pinsToEnter(target) {
        var cur = active(), pins = [];
        if (!target || target.kids) return pins;                  // going into Kids mode is never locked
        if (target.pin) pins.push(target.pin);
        if (cur.kids) { var pp = parentPin(cur); if (pp && pins.indexOf(pp) < 0) pins.push(pp); }
        return pins;
    }
    function apply(id) {
        if (id !== activeId && TV.clearJsonReads) TV.clearJsonReads();
        activeId = id;
        unlocked = false;
        TV.save("activeProfile", id);
        markHtml();
        emit();
        if (TV.shell && TV.shell.retab) TV.shell.retab();
        if (TV.toast) TV.toast("Switched to " + active().name);
    }
    function switchTo(id, done) {
        var target = byId(id);
        if (!target || id === activeId) { if (done) done(false); return; }
        var cur = active();
        askPin(pinsToEnter(target), "Enter PIN", cur.kids ? "A parent PIN is needed to leave " + cur.name + "." : "Enter the PIN of " + target.name + ".",
            function () { apply(id); if (done) done(true); }, function () { if (done) done(false); });
    }

    /* ---------- create / edit / delete ---------- */
    function uid() { return TV.uid ? TV.uid() : "p" + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36); }
    function create(o) {
        o = o || {};
        var p = clean({ id: uid(), name: o.name || "Profile " + (list.length + 1), color: o.color || COLORS[list.length % COLORS.length], kids: !!o.kids, pin: o.pin || "" });
        if (p.id === "default") p.id = uid();
        list.push(p); saveList();
        return p;
    }
    function update(id, patch) {
        var p = byId(id);
        if (!p) return null;
        var n = clean({ id: id, name: patch.name !== undefined ? patch.name : p.name, color: patch.color || p.color,
                        kids: patch.kids !== undefined ? patch.kids : p.kids, pin: patch.pin !== undefined ? patch.pin : p.pin });
        list[list.indexOf(p)] = n; saveList();
        if (id === activeId) {
            markHtml();
            if (patch.kids !== undefined && !!patch.kids !== !!p.kids) emit();      // kids filters on or off: rows change
            if (TV.shell && TV.shell.retab) TV.shell.retab();
        }
        return n;
    }
    function remove(id) {
        if (id === "default" || list.length <= 1 || !byId(id)) return false;
        if (TV.traktAccount && TV.traktAccount.onProfileRemoved) TV.traktAccount.onProfileRemoved(id);
        if (id === activeId) apply("default");
        list = list.filter(function (p) { return p.id !== id; }); saveList();
        // its own data goes too (localStorage "apltv.p:<id>:…" and the homevod caches "p:<id>:aura_…")
        try {
            var ls = global.localStorage, drop = [], pre = "p:" + id + ":", i, k;
            for (i = 0; i < ls.length; i++) { k = ls.key(i); if (k && (k.indexOf("apltv." + pre) === 0 || k.indexOf(pre) === 0)) drop.push(k); }
            drop.forEach(function (x) { ls.removeItem(x); });
        } catch (e) {}
        return true;
    }

    /* ---------- UI: the header pill, the picker, Settings > Profiles ---------- */
    function avatar(p, size) {
        p = p || active();
        var s = size || 44;
        return "<span class='pavatar" + (p.kids ? " is-kids" : "") + "' style='width:" + s + "px;height:" + s + "px;line-height:" + s + "px;font-size:" + Math.round(s * 0.5) + "px;background:" + p.color + "'>" +
            esc((p.name || "?").charAt(0).toUpperCase()) + "</span>";
    }
    function label(p) { return p.name + (p.kids ? " (Kids)" : "") + (p.pin ? " · PIN" : ""); }
    function picker() {
        var items = list.map(function (p) {
            return { label: label(p), swatch: p.color, check: p.id === activeId, run: function () { switchTo(p.id); } };
        });
        items.push({ label: "Manage Profiles", icon: "gear", run: openManage });
        TV.menu("Who's watching?", items, {});
    }
    function openManage() {
        if (TV.settings && TV.settings.openProfiles) TV.settings.openProfiles();
    }
    // Settings from a Kids profile: the parent PIN once (until the profile changes)
    function settingsLocked() { return isKids() && !unlocked && !!parentPin(active()); }
    function unlock(ok, cancel) {
        if (!settingsLocked()) { ok(); return; }
        askPin([parentPin(active())], "Parent PIN", "Settings are locked in " + active().name + ".", function () { unlocked = true; ok(); }, cancel);
    }
    function relock() { unlocked = false; }
    // Editing a profile with a PIN that is not the one watching: its PIN first
    function guardEdit(p, run) {
        if (!p.pin || p.id === activeId) { run(); return; }
        askPin([p.pin, parentPin(null)], "Enter PIN", "Enter the PIN of " + p.name + ".", run);
    }
    function pickColor(p, done) {
        TV.menu("Color", COLORS.map(function (c, i) {
            return { label: ["Blue", "Orange", "Green", "Pink", "Purple", "Teal", "Yellow", "Gray"][i], swatch: c, check: p.color === c, run: function () { update(p.id, { color: c }); if (done) done(); } };
        }));
    }
    function editMenu(p0, done) {
        guardEdit(p0, function () {
            var p = byId(p0.id);
            if (!p) return;
            var items = [];
            if (p.id !== activeId) items.push({ label: "Switch to " + p.name, icon: "play", run: function () { switchTo(p.id, function () { if (done) done(); }); } });
            items.push({ label: "Rename", icon: "pencil", run: function () {
                TV.prompt({ title: "Profile Name", value: p.name, placeholder: "Name", onDone: function (v) { update(p.id, { name: v }); if (done) done(); } });
            } });
            items.push({ label: "Color", icon: "star", run: function () { pickColor(p, done); } });
            if (p.id !== "default") items.push({ label: "Kids Profile", check: p.kids, run: function () { update(p.id, { kids: !p.kids }); if (done) done(); } });
            items.push({ label: p.pin ? "Change PIN" : "Set a PIN", run: function () {
                pinPad({ set: true, title: "New PIN", sub: p.kids ? "This PIN will be needed to leave " + p.name + " and to open Settings." : "This PIN will be needed to open " + p.name + ".",
                    onOk: function (pin) { update(p.id, { pin: pin }); TV.toast("PIN saved"); if (done) done(); } });
            } });
            if (p.pin) items.push({ label: "Remove PIN", run: function () { update(p.id, { pin: "" }); TV.toast("PIN removed"); if (done) done(); } });
            if (p.id !== "default" && list.length > 1) items.push({ label: "Delete Profile", icon: "trash", danger: true, run: function () {
                TV.alert({ title: "Delete " + p.name + "?", message: "Its Continue Watching, My List, favorites and Home categories are deleted. Shared settings and caches stay.",
                    buttons: [{ label: "Cancel" }, { label: "Delete", danger: true, run: function () { remove(p.id); TV.toast("Profile deleted"); if (done) done(); } }] });
            } });
            TV.menu(label(p), items);
        });
    }
    function createFlow(done) {
        TV.prompt({ title: "New Profile", placeholder: "Name", onDone: function (name) {
            TV.menu("Profile Type", [
                { label: "Adult", run: function () { made(false); } },
                { label: "Kids (family & animation only)", run: function () { made(true); } }
            ]);
            function made(kids) {
                // Authorize leaving Kids before persisting anything. Cancel leaves no orphan profile.
                askPin(pinsToEnter({ kids: kids }), "Enter PIN", "A parent PIN is needed to leave " + active().name + ".", function () {
                    function finishCreate() {
                        var p = create({ name: name, kids: kids });
                        apply(p.id);
                        if (done) done(p);
                    }
                    if (kids && !parentPin(null)) {
                        TV.alert({
                            title: "Set a Parent PIN?",
                            message: "A 4-digit parent PIN prevents leaving Kids mode or opening Settings without permission.",
                            buttons: [
                                { label: "Set Parent PIN", run: function () {
                                    pinPad({
                                        set: true,
                                        title: "Parent PIN",
                                        sub: "Saved on the Default adult profile to guard Kids mode.",
                                        onOk: function (pin) {
                                            update("default", { pin: pin });
                                            TV.toast("Parent PIN saved");
                                            finishCreate();
                                        },
                                        onCancel: finishCreate
                                    });
                                } },
                                { label: "Skip for Now", run: finishCreate }
                            ]
                        });
                        return;
                    }
                    finishCreate();
                });
            }
        } });
    }

    function restoreProfiles(incoming) {
        if (!Array.isArray(incoming)) return false;
        var next = list.map(function (p) { return Object.assign({}, p); });
        var seen = Object.create(null);
        next.forEach(function (p) { seen[p.id] = 1; });
        var changed = false;
        incoming.forEach(function (inc) {
            if (!inc || typeof inc !== "object" || !inc.id) return;
            var id = String(inc.id).trim();
            if (!id || seen[id]) return;
            seen[id] = 1;
            next.push({
                id: id,
                name: String(inc.name || "Profile").trim().slice(0, 20) || "Profile",
                color: /^#[0-9a-f]{6}$/i.test(inc.color || "") ? inc.color : COLORS[next.length % COLORS.length],
                kids: id !== "default" && !!inc.kids,
                pin: ""
            });
            changed = true;
        });
        if (!changed) return true;
        if (TV.save("profiles", next) === false) return false;
        list = next;
        return true;
    }
    function replaceProfiles(snap) {
        if (!Array.isArray(snap) || !snap.length) return false;
        var next = snap.map(function (p) { return Object.assign({}, p); });
        if (TV.save("profiles", next) === false) return false;
        list = next;
        if (!byId(activeId)) activeId = list[0].id;
        markHtml();
        return true;
    }

    markHtml();

    TV.profiles = {
        COLORS: COLORS, PER_PROFILE: PER_PROFILE,
        list: function () { return list.slice(); },
        get: byId,
        active: active,
        activeId: function () { return activeId; },
        isDefault: function () { return activeId === "default"; },
        isKids: isKids,
        create: create, update: update, remove: remove,
        restoreProfiles: restoreProfiles, replaceProfiles: replaceProfiles,
        switchTo: switchTo,
        onChange: function (fn) { if (typeof fn === "function") listeners.push(fn); },
        // kids filters
        kidsCatOk: kidsCatOk, kidsTmdbOk: kidsTmdbOk, kidsDiscover: kidsDiscover, markSafe: markSafe, kidsSafe: kidsSafe,
        // PIN and UI
        parentPin: function () { return parentPin(active()); },
        pinPad: pinPad, settingsLocked: settingsLocked, unlock: unlock, relock: relock,
        avatar: avatar, label: label, picker: picker, editMenu: editMenu, createFlow: createFlow
    };
})(window);
