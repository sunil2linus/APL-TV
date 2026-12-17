/* ============================================================
   updater.js: APL TV's automatic updates, from GitHub (the same system as
   APL Launcher).

   On the screen, 30 s after start-up and then every 6 hours: reads
   app/version.json in APL TV's GitHub repository. If the version is
   newer, downloads the code, the styles and the page (a few hundred KB),
   keeps them on the screen (boot.js runs them from then on), then
   restarts APL TV as soon as nothing is playing or open (otherwise at
   the next start). Your playlists and settings are not touched.

   Each TV reads its own part of version.json ("platforms": tizen, webos,
   android). An update that changes a TV's own installed part (Samsung:
   permissions in config.xml, the helper service; LG: its package; Android:
   the app) cannot be done this way: a message then asks, just once, to run
   APL Launcher Setup again (Samsung) or to install the new .ipk / .apk.
   An update can also be held for one TV ("off").
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, T = TV.t, U = global.TV_UPDATE;
    if (!U) return;

    var busy = false;
    function raw() { return global.TV_UPDATE_RAW || U.RAW; }      // a test build may point elsewhere (dev.local.js)

    function getText(url) {
        return global.fetch(url + (url.indexOf("?") > -1 ? "&" : "?") + "t=" + Date.now(), { cache: "no-store" })
            .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.text(); });
    }
    function save(bundle) {
        var text = JSON.stringify(bundle);
        try { global.localStorage.setItem(U.KEY, text); return; } catch (e) {}
        // Never delete the working previous bundle before evicting rebuildable caches first
        try {
            var ks = [];
            for (var i = 0; i < global.localStorage.length; i++) {
                var k = global.localStorage.key(i);
                if (k && (/^(world|telugu|aura)_cache_/.test(k) || k === "telugu_olang_v2" || k === "apltv.themeHits" || k === "apltv.stremioHas")) ks.push(k);
            }
            ks.forEach(function (k) { try { global.localStorage.removeItem(k); } catch (e0) {} });
            global.localStorage.setItem(U.KEY, text);
            return;
        } catch (e2) {}
        throw new Error(T("not enough space on the screen"));
    }

    /* On manual check, resolve latest commit SHA via GitHub API to bypass raw.githubusercontent.com's 5-min Fastly cache */
    function resolveBase(manual) {
        if (!manual || global.TV_UPDATE_RAW || !U.REPO || !U.BRANCH) return Promise.resolve(raw());
        return global.fetch("https://api.github.com/repos/" + U.REPO + "/commits/" + U.BRANCH + "?t=" + Date.now(), {
            cache: "no-store",
            headers: { "Accept": "application/vnd.github.sha" }
        }).then(function (r) { return r.ok ? r.text() : ""; })
          .then(function (sha) {
              sha = String(sha || "").trim();
              return /^[0-9a-f]{40}$/i.test(sha) ? "https://raw.githubusercontent.com/" + U.REPO + "/" + sha + "/app/" : raw();
          }, function () { return raw(); });
    }

    /* manual: asked from Settings (messages shown) */
    function check(manual) {
        if (busy) return Promise.resolve();
        if (TV.PREVIEW) { if (manual) TV.toast(T("Updates happen on the screen.")); return Promise.resolve(); }
        if (!manual && TV.isWifi && !TV.isWifi()) return Promise.resolve();
        busy = true;
        if (manual) TV.toast(T("Checking for an update…"));
        var baseUrl = raw();
        return resolveBase(manual).then(function (b) {
            baseUrl = b;
            return getText(baseUrl + "version.json");
        }).then(function (txt) {
            var v = JSON.parse(txt);
            return packageAvailable(v).then(function (available) {
                return { version: v, available: available };
            });
        }).then(function (result) {
            var v = result.version, pkgNeed = result.available;
            if (!v || !v.version || U.cmp(v.version, U.running) <= 0) {
                if (pkgNeed === null) {
                    if (manual) TV.toast(T("The Android download is not confirmed yet. Check again later."));
                } else if (pkgNeed) { if (manual || TV.pref("packageToldV2") !== pkgNeed) { TV.setPref("packageToldV2", pkgNeed); packageToast(pkgNeed); } }
                else if (manual && pkgUnknown) TV.toast(T("Version {v} is up to date, but the app package's version could not be read.", { v: U.running }));
                else if (manual) TV.toast(T("APL TV is up to date (version {v})", { v: U.running }));
                return;
            }
            // This TV's own part of the update: Samsung, LG and Android each have their own installed
            // part, so their own minimum version, and an update can be held for one of them
            var mine = (v.platforms && v.platforms[TV.PLATFORM]) || {};
            if (mine.off) {
                TV.log("update " + v.version + " is not out for " + TV.PLATFORM + " yet");
                if (manual) TV.toast(T("APL TV is up to date (version {v})", { v: U.running }));
                return;
            }
            var reinstall = mine.reinstall || (v.platforms ? null : v.reinstall);
            var loader = mine.loader || v.loader || 1;
            if (mine.notes) v.notes = mine.notes;
            // A version that failed to start is not downloaded again and again
            var prev = null;
            try { prev = JSON.parse(global.localStorage.getItem(U.KEY) || "null"); } catch (e) {}
            if (prev && prev.bad && prev.version === v.version && !manual) return;
            if (loader > U.LOADER || (reinstall && U.cmp(reinstall, U.installed) > 0)) {
                if (manual || TV.pref("updateNotified") !== v.version) {
                    TV.setPref("updateNotified", v.version);
                    TV.toast(TV.WEBOS ? T("APL TV {v} is out: install its new .ipk once", { v: v.version })
                           : TV.ANDROID ? T("APL TV {v} is out: install its new .apk once", { v: v.version })
                                      : T("APL TV {v} is out: install it once with APL Launcher Setup on the PC", { v: v.version }));
                }
                return;
            }
            var paths = (v.scripts || []).concat(v.styles || []).filter(function (p) { return !/\.local\./.test(p) && /^(js|css)\/[\w.-]+\.(js|css)$/.test(p); });
            var files = {};
            return Promise.all(paths.map(function (p) { return getText(baseUrl + p).then(function (t) { files[p] = t; }); })).then(function () {
                save({ version: v.version, loader: loader, scripts: v.scripts, styles: v.styles, body: v.body || null, files: files, at: Date.now() });
                TV.log("update " + v.version + " downloaded");
                var notes = (v.notes || "").replace(/^(?:Aura|APL) TV [\d.]+:\s*/i, "");
                TV.toast(notes ? T("APL TV {v} is ready: {notes}", { v: v.version, notes: notes }) : T("APL TV {v} is ready", { v: v.version }));
                // the package warning is not marked shown here: only "ready" was said. It comes after the restart,
                // at the next check (1.5.0.15 audit F8: it was marked shown and never came)
                restartWhenIdle(manual);
            });
        }).catch(function (e) {
            TV.log("update check failed: " + (e && e.message));
            if (manual) TV.toast(T("Update failed: {error}. Try again later.", { error: (e && e.message) || T("no network") }));
        }).then(function () {
            busy = false;
            // Settings open: its Updates part shows what the check found (1.5.0.15 audit F7: the Install row only came
            // after leaving Settings and coming back)
            if (TV.settings && TV.settings.updatesChanged) TV.settings.updatesChanged();
        });
    }

    /* Android: the app package installed (APLAndroid.version(), the APK's versionName) against the one the newest
       version wants ("package" in version.json's android part: the last version that changed android/). The web part
       updates by itself on an older package and works there, but what came in the package (1.5.0.11's phone QR codes,
       1.5.0.12's banner) only comes with the new .apk. 1.5.0.12 said "up to date" on a 1.5.0.4 package running the
       1.5.0.12 web part (1.5.0.12 audit R4). Returns the package wanted, or "" when the installed one will do. */
    function installedPackage() { try { var A = global.APLAndroid; return A && A.version ? String(A.version() || "") : ""; } catch (e) { return ""; } }
    /* pkgUnknown: a package is wanted but the installed one's version can't be read: not said to be "up to date" */
    var pkgUnknown = false;
    function packageNeed(v) {
        pkgUnknown = false;
        if (!TV.ANDROID || !v) return "";
        var want = (v.platforms && v.platforms.android && v.platforms.android["package"]) || "";
        var have = installedPackage();
        if (want && (!have || !/^\d+(\.\d+)*$/.test(have))) { pkgUnknown = true; TV.log("update: app package version unreadable (" + have + ")"); }
        if (!want || !have || !/^\d+(\.\d+)*$/.test(have)) { setNeed(""); return ""; }
        return U.cmp(want, have) > 0 ? want : "";
    }
    // The OTA can land before the signed APK. Confirm the public asset once per
    // package level. A missing or unreachable release must not block the web UI.
    function packageAvailable(v) {
        var need = packageNeed(v);
        if (!need) { setNeed(""); return Promise.resolve(""); }
        if (TV.pref("packageVerified") === need) { setNeed(need); return Promise.resolve(need); }
        setNeed("");
        var timer, deadline = new Promise(function (resolve) { timer = setTimeout(function () { resolve(false); }, 4000); });
        var url = "https://api.github.com/repos/" + (U.REPO || "sunil2linus/APL-TV") + "/releases/tags/aura-tv-latest";
        var ready = getText(url).then(function (text) {
            var release = JSON.parse(text), version = /^Aura TV (\d+(?:\.\d+)+)\s/.exec(release.body || "");
            return !!(version && U.cmp(version[1], need) >= 0 && (release.assets || []).some(function (a) {
                return a.name === "aura-tv-android.apk" && a.state === "uploaded" && a.size > 0;
            }));
        }).catch(function () { return false; });
        return Promise.race([ready, deadline]).then(function (ok) {
            clearTimeout(timer);
            if (!ok) return null;
            TV.setPref("packageVerified", need);
            setNeed(need);
            return need;
        });
    }
    function setNeed(p) { if ((TV.pref("packageNeeded") || "") !== p) TV.setPref("packageNeeded", p); }
    function minimum(need) { return T("{v} or newer", { v: need || "?" }); }
    function packageToast(need) {
        TV.toast(T("Install the app package {v} (.apk) once for its own changes: Settings › Updates.", { v: minimum(need) }));
    }
    /* Settings › Updates: where the new .apk is (a code to scan, the link) */
    var RELEASE = "https://github.com/" + (U.REPO || "sunil2linus/APL-TV") + "/releases/tag/aura-tv-latest";
    /* The installed package opens the release page itself from 1.5.0.20 (MainActivity openLink). Older ones only
       open YouTube links: their phones get the link to copy and a code to scan instead of a button that did nothing
       (1.5.0.18 audit U1). */
    var OPENS_PAGES = "1.5.0.20";
    function canOpenPage() {
        var have = installedPackage();
        return !!(have && /^\d+(\.\d+)*$/.test(have) && U.cmp(have, OPENS_PAGES) >= 0 && global.APLAndroid && global.APLAndroid.openLink);
    }
    function linkBox(withQr) {
        var box = document.createElement("div");
        box.className = "alert__qr";
        if (withQr && TV.qr && TV.qr.canvas) box.appendChild(TV.qr.canvas(RELEASE, 360));
        var u = document.createElement("div"); u.className = "alert__qrurl alert__url"; u.textContent = RELEASE.replace(/^https?:\/\//, ""); box.appendChild(u);
        return box;
    }
    function showPackage(o) {
        o = o || {};
        var need = TV.pref("packageNeeded") || "", have = installedPackage() || "?";
        // phones: short, the link always on screen (selectable), OK in sight (1.5.0.15 audit F7: in landscape the QR
        // code pushed OK below the box). TVs: a code to scan with a phone.
        if (TV.touchOn && TV.touchOn()) {
            var opens = canOpenPage() && !o.failed, buttons = [];
            if (opens) buttons.push({ label: T("Open the Download Page"), run: function () { if (!openLink(RELEASE)) showPackage({ failed: true }); } });
            var link = linkBox(!!o.qr), copying = false;
            buttons.push({ label: T("Copy the Link"), keepOpen: true, run: function () {
                if (copying) return;
                copying = true;
                copyText(RELEASE, function (ok) {
                    copying = false;
                    if (!link.isConnected || !TV.$("alert").classList.contains("is-open")) return;
                    if (ok) { dismiss(); TV.toast(T("Link copied. Paste it into your browser.")); return; }
                    if (link.querySelector(".alert__copyerror")) return;
                    var error = document.createElement("div");
                    error.className = "alert__copyerror"; error.setAttribute("role", "alert");
                    error.textContent = T("Copy failed. Select the link or scan the code.");
                    link.appendChild(error);
                });
            } });
            buttons.push({ label: T("Show the Code"), run: function () { showPackage({ qr: true }); } });
            buttons.push({ label: T("Later") });
            var dismiss = TV.alert({ boxClass: o.qr ? "package package--code" : "package", title: T("Install the New App Package"),
                       message: (o.failed ? T("The page didn't open here. Copy the link into your browser, or scan the code with another phone.") + " " : "") +
                                T("Package {have} is installed. Download aura-tv-android.apk {v} and install it over this one. Your playlists and settings stay.", { have: have, v: minimum(need) }),
                       node: link, buttons: buttons, focus: 0 });
            return;
        }
        TV.alert({ title: T("Install the New App Package"),
                   message: T("This screen runs version {run} with app package {have}. Version {v}'s own changes come with its .apk: download aura-tv-android.apk from this page and install it over this one. Your playlists and settings stay.", { run: U.running, have: have, v: minimum(need) }),
                   node: linkBox(true) });
    }
    /* true: the page opened */
    function openLink(url) {
        var A = global.APLAndroid;
        if (A && A.openLink) { try { if (A.openLink(url)) return true; } catch (e) {} }
        if (!TV.ANDROID && global.open) { global.open(url, "_blank"); return true; }
        return false;
    }
    /* the link on the clipboard: the WebView's clipboard API where it has one, else a selected text field */
    function copyText(text, done) {
        function old() {
            var ok = false, t = document.createElement("textarea");
            t.value = text; t.setAttribute("readonly", ""); t.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
            document.body.appendChild(t);
            try { t.select(); t.setSelectionRange(0, text.length); ok = document.execCommand && document.execCommand("copy"); } catch (e) { ok = false; }
            document.body.removeChild(t);
            done(ok);
        }
        try {
            if (global.navigator && navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(function () { done(true); }, old); return; }
        } catch (e) {}
        old();
    }

    /* Restarts on Home with nothing open, or while APL TV is in the background */
    function restartWhenIdle(manual) {
        var step = manual ? 2000 : 5000;
        setTimeout(function wait() {
            var hidden = document.hidden;
            var idle = TV.shell && TV.shell.current() === "home" &&
                       TV.topNav && TV.topNav() === TV.shell.screen &&
                       !TV.osd.isOpen() && !TV.detail.isOpen() && !(TV.multiview && TV.multiview.isOpen());
            if (!hidden && !idle) { setTimeout(wait, step); return; }
            if (TV.blackbox) TV.blackbox.end("update");
            global.location.reload();
        }, manual ? 2000 : 4000);
    }

    /* Back to the version installed by APL Launcher Setup (or by hand) */
    function reset() {
        try { global.localStorage.removeItem(U.KEY); } catch (e) {}
        TV.toast(T("Going back to the installed version…"));
        setTimeout(function () { if (TV.blackbox) TV.blackbox.end("reset"); global.location.reload(); }, 1200);
    }

    function auto() { if (TV.pref("autoUpdate")) check(false); }
    setTimeout(auto, 30000);
    setInterval(auto, 6 * 3600 * 1000);

    TV.updater = { check: check, reset: reset, running: function () { return U.running; },
                   packageNeeded: function () { var p = TV.pref("packageNeeded") || "", h = installedPackage(); return p && TV.pref("packageVerified") === p && h && U.cmp(p, h) > 0 ? p : ""; },
                   showPackage: showPackage,
                   installed: function () { return U.installed; }, fromBundle: function () { return U.fromBundle; } };
})(window);
