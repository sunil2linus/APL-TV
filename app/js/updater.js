/* ============================================================
   updater.js: SmartTube-style in-app APK & OTA updates from GitHub.

   On startup (6 s after launch) and every 6 hours: reads app/version.json
   from GitHub.
   - If a newer Android APK is verified on release `aura-tv-latest`, shows
     a green Update button beside the Profile icon and pops up a D-pad-
     friendly Update / Skip dialog (suppressed per version if skipped).
     Clicking Update downloads the signed APK directly into app cache
     with a live progress bar and hands it to Android's system installer
     via FileProvider (prompting for "Install unknown apps" once if needed).
   - If a newer web OTA bundle is available (and no newer APK is needed),
     shows the green Update button and Update / Skip popup; clicking Update
     downloads the files with live progress and reloads cleanly.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, T = TV.t, U = global.TV_UPDATE;
    if (!U) return;

    var busy = false;
    var avail = null;           // { kind: "apk"|"ota", version, notes, apkUrl, manifest, baseUrl, loader }
    var modal = null;           // active Update/Skip dialog state
    var promptTimer = null;
    var lastCheckAt = 0;
    var pendingPkgTimer = null;
    var pendingPkgTries = 0;
    var apkStatus = null;       // persists while the progress dialog is hidden
    var REPO = !U.REPO || U.REPO === "sunil2linus/APL-TV" ? "sunil2linus/Aura-TV" : U.REPO;
    var RELEASE_TAG = TV.IOS ? "aura-tv-ios-latest" : "aura-tv-latest";
    var PKG_ASSET = TV.IOS ? "aura-tv-ios.ipa" : "aura-tv-android.apk";
    var RELEASE = "https://github.com/" + REPO + "/releases/tag/" + RELEASE_TAG;
    var DEFAULT_APK = "https://github.com/" + REPO + "/releases/download/" + RELEASE_TAG + "/" + PKG_ASSET;

    function raw() { return global.TV_UPDATE_RAW || (U.RAW || "").replace("/sunil2linus/APL-TV/", "/sunil2linus/Aura-TV/"); }      // a test build may point elsewhere (dev.local.js)
    function el(tag, cls, html) { return TV.el(tag, cls, html); }
    function esc(s) { return TV.esc(s); }
    function cleanNotes(s) { return String(s || "").replace(/^(?:Aura|APL) TV [\d.]+:\s*/i, "").trim(); }

    function getText(url) {
        return global.fetch(url + (url.indexOf("?") > -1 ? "&" : "?") + "t=" + Date.now(), { cache: "no-store" })
            .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.text(); });
    }
    function save(bundle) {
        if (TV.writeLocal(U.KEY, JSON.stringify(bundle))) return;
        throw new Error(T("not enough space on the screen"));
    }

    function notifyUi() {
        if (TV.shell && TV.shell.updateBadge) TV.shell.updateBadge();
        if (TV.settings && TV.settings.updatesChanged) TV.settings.updatesChanged();
    }

    /* On manual check, resolve latest commit SHA via GitHub API to bypass raw.githubusercontent.com's 5-min Fastly cache */
    function resolveBase(manual) {
        if (!manual || global.TV_UPDATE_RAW || !REPO || !U.BRANCH) return Promise.resolve(raw());
        return global.fetch("https://api.github.com/repos/" + REPO + "/commits/" + U.BRANCH + "?t=" + Date.now(), {
            cache: "no-store",
            headers: { "Accept": "application/vnd.github.sha" }
        }).then(function (r) { return r.ok ? r.text() : ""; })
          .then(function (sha) {
              sha = String(sha || "").trim();
              return /^[0-9a-f]{40}$/i.test(sha) ? "https://raw.githubusercontent.com/" + REPO + "/" + sha + "/app/" : raw();
          }, function () { return raw(); });
    }

    function canDirectApk() {
        return !!(TV.ANDROID && global.APLAndroid && global.APLAndroid.installApkUpdate);
    }

    function skipKey(info) {
        return info ? (info.kind + ":" + info.version) : "";
    }

    /* manual: asked from Settings (messages shown) */
    function check(manual) {
        if (apkStatus && (apkStatus.event.state === "downloading" ||
                (apkStatus.event.state === "installing" && global.APLAndroid.reopenApkInstaller))) {
            if (manual) promptUpdate(true);
            return Promise.resolve();
        }
        if (busy) return Promise.resolve();
        if (TV.PREVIEW) { if (manual) TV.toast(T("Updates happen on the screen.")); return Promise.resolve(); }
        if (!manual && TV.isWifi && !TV.isWifi()) return Promise.resolve();
        busy = true;
        lastCheckAt = Date.now();
        clearTimeout(pendingPkgTimer); pendingPkgTimer = null;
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
            var mine = (v && v.platforms && v.platforms[TV.PLATFORM]) || {};
            var notes = cleanNotes((mine && mine.notes) || (v && v.notes) || "");
            var apkUrl = TV.IOS ? ((mine && mine.ipaUrl) || DEFAULT_APK) : ((v && v.platforms && v.platforms.android && v.platforms.android.apkUrl) || DEFAULT_APK);

            // 1. Verified Android APK update takes top priority (bundles latest native + web code together)
            if (pkgNeed) {
                pendingPkgTries = 0;
                avail = { kind: "apk", version: pkgNeed, notes: notes, apkUrl: apkUrl, manifest: v, baseUrl: baseUrl };
                notifyUi();
                if (TV.pref("packageToldV2") !== pkgNeed) {
                    TV.setPref("packageToldV2", pkgNeed);
                    if (!TV.$ || !TV.$("alert")) packageToast(pkgNeed);
                }
                if (manual || TV.pref("skippedUpdateVer") !== skipKey(avail)) {
                    schedulePrompt(manual);
                }
                return;
            }

            // 2. Check for a newer web OTA bundle
            // Wait for the matching native build instead of offering two consecutive updates.
            if ((pkgNeed === null && !TV.IOS) || !v || !v.version || U.cmp(v.version, U.running) <= 0) {
                avail = null;
                notifyUi();
                if (pkgNeed === null) {
                    if (manual) TV.toast(TV.IOS ? T("The iOS download is not confirmed yet. Check again later.") : T("The Android download is not confirmed yet. Check again later."));
                    else if (TV.pref("autoUpdate") && pendingPkgTries < 5) {
                        pendingPkgTries++;
                        pendingPkgTimer = setTimeout(function () {
                            pendingPkgTimer = null;
                            if (!avail && TV.pref("autoUpdate")) check(false);
                        }, 2 * 60 * 1000);
                    }
                } else {
                    pendingPkgTries = 0;
                    if (manual && pkgUnknown) {
                        TV.toast(T("Version {v} is up to date, but the app package's version could not be read.", { v: U.running }));
                    } else if (manual) {
                        TV.toast(T("APL TV is up to date (version {v})", { v: U.running }));
                    }
                }
                return;
            }
            pendingPkgTries = 0;
            if (mine.off) {
                TV.log("update " + v.version + " is not out for " + TV.PLATFORM + " yet");
                avail = null;
                notifyUi();
                if (manual) TV.toast(T("APL TV is up to date (version {v})", { v: U.running }));
                return;
            }
            var reinstall = mine.reinstall || (v.platforms ? null : v.reinstall);
            var loader = mine.loader || v.loader || 1;
            var prev = null;
            try { prev = JSON.parse(global.localStorage.getItem(U.KEY) || "null"); } catch (e) {}
            if (prev && prev.bad && prev.version === v.version && !manual) return;

            if (loader > U.LOADER || (reinstall && U.cmp(reinstall, U.installed) > 0)) {
                if (TV.ANDROID) {
                    avail = { kind: "apk", version: v.version, notes: notes, apkUrl: apkUrl, manifest: v, baseUrl: baseUrl };
                    notifyUi();
                    if (manual || TV.pref("skippedUpdateVer") !== skipKey(avail)) schedulePrompt(manual);
                    return;
                }
                if (manual || TV.pref("updateNotified") !== v.version) {
                    TV.setPref("updateNotified", v.version);
                    TV.toast(TV.WEBOS ? T("APL TV {v} is out: install its new .ipk once", { v: v.version })
                                      : T("APL TV {v} is out: install it once with APL Launcher Setup on the PC", { v: v.version }));
                }
                return;
            }

            avail = { kind: "ota", version: v.version, notes: notes, manifest: v, baseUrl: baseUrl, loader: loader };
            notifyUi();
            if (manual || TV.pref("skippedUpdateVer") !== skipKey(avail)) {
                schedulePrompt(manual);
            }
        }).catch(function (e) {
            TV.log("update check failed: " + (e && e.message));
            if (manual) TV.toast(T("Update failed: {error}. Try again later.", { error: (e && e.message) || T("no network") }));
        }).then(function () {
            busy = false;
            notifyUi();
        });
    }

    function schedulePrompt(manual) {
        if (!TV.$ || !TV.$("alert")) return;
        clearTimeout(promptTimer); promptTimer = null;
        if (manual) { promptUpdate(true); return; }
        var tries = 0;
        function wait() {
            promptTimer = null;
            if (!avail || modal) return;
            var playing = !!(TV.osd && TV.osd.isOpen && TV.osd.isOpen());
            var alertOpen = !!(TV.$("alert") && TV.$("alert").classList.contains("is-open"));
            var menuOpen = !!(TV.$("menu") && TV.$("menu").classList.contains("is-open"));
            var setupOpen = !!(TV.firstRun && ((TV.firstRun.active && TV.firstRun.active()) || (TV.firstRun.needed && TV.firstRun.needed())));
            if (playing || alertOpen || menuOpen || setupOpen) {
                if (setupOpen || ++tries < 30) promptTimer = setTimeout(wait, 2500);
                return;
            }
            promptUpdate(false);
        }
        promptTimer = setTimeout(wait, 600);
    }

    function fmtMb(bytes) {
        if (!bytes || bytes <= 0) return "";
        return (bytes / (1024 * 1024)).toFixed(1) + " MB";
    }

    /* SmartTube-style Update / Skip popup with live progress bar */
    function promptUpdate(manual) {
        var info = avail;
        if (!info && TV.ANDROID) {
            var need = packageNeeded();
            if (need) info = { kind: "apk", version: need, notes: "", apkUrl: DEFAULT_APK };
        }
        if (!info) {
            if (manual) check(true);
            return;
        }
        if (modal && modal.downloading) return;
        if (modal && modal.close) modal.close();

        var root = TV.$("alert");
        if (!root) return;
        root.innerHTML = "";

        var isApk = info.kind === "apk";
        var curVer = isApk ? (installedPackage() || U.running) : U.running;
        var box = el("div", "alert__box upd");

        var head = el("div", "upd__head");
        head.innerHTML =
            "<div class='upd__icon'>" + TV.icon("download", 34) + "</div>" +
            "<div class='upd__titles'>" +
                "<div class='upd__title'>" + esc(T("Update Available")) + "</div>" +
                "<div class='upd__ver'><span class='upd__badge'>" + esc(isApk ? (TV.IOS ? T("IPA Update") : T("APK Update")) : T("OTA Update")) + "</span>" +
                    "<span>v" + esc(curVer) + " → v" + esc(info.version) + "</span></div>" +
            "</div>";
        box.appendChild(head);

        var notesEl = el("div", "upd__notes", esc(info.notes || T("A new update is ready to download and install. Your playlists and settings stay.")));
        box.appendChild(notesEl);
        if (info.notes) box.appendChild(el("div", "upd__sub", esc(T("Your playlists and settings stay."))));

        var progWrap = el("div", "upd__prog");
        var progTop = el("div", "upd__progtop");
        var statusEl = el("span", "upd__status", "");
        var pctEl = el("span", "upd__pct", "");
        progTop.appendChild(statusEl); progTop.appendChild(pctEl);
        var track = el("div", "upd__track");
        var barFill = el("div", "upd__fill");
        track.appendChild(barFill);
        progWrap.appendChild(progTop);
        progWrap.appendChild(track);
        box.appendChild(progWrap);

        var btns = el("div", "alert__buttons upd__btns");
        var btnUpdate = el("div", "alert__btn upd__primary", esc(T("Update")));
        var btnSkip = el("div", "alert__btn", esc(T("Skip")));
        btns.appendChild(btnUpdate);
        btns.appendChild(btnSkip);
        box.appendChild(btns);
        root.appendChild(box);
        root.classList.add("is-open");

        var nav = null;
        var state = {
            info: info,
            downloading: false,
            progWrap: progWrap,
            statusEl: statusEl,
            pctEl: pctEl,
            barFill: barFill,
            btnUpdate: btnUpdate,
            btnSkip: btnSkip,
            close: function () {
                if (modal === state) modal = null;
                root.classList.remove("is-open");
                if (nav) TV.popNav(nav);
            }
        };
        modal = state;

        function setProgress(pct, statusText, rightText, isError) {
            progWrap.classList.add("is-on");
            progWrap.classList.toggle("is-error", !!isError);
            barFill.style.width = Math.max(0, Math.min(100, pct || 0)) + "%";
            statusEl.textContent = statusText || "";
            pctEl.textContent = rightText || (typeof pct === "number" && pct > 0 ? pct + "%" : "");
        }

        function startUpdate() {
            if (state.downloading) return;
            if (isApk) {
                if (canDirectApk()) {
                    try {
                        if (state.retryInstaller && global.APLAndroid.reopenApkInstaller) {
                            global.__aplUpdateState({ state: "installing" });
                            global.APLAndroid.reopenApkInstaller();
                        } else {
                            global.__aplUpdateState({ state: "downloading" });
                            global.APLAndroid.installApkUpdate(info.apkUrl || DEFAULT_APK);
                        }
                    } catch (e) {
                        apkStatus = null;
                        state.downloading = false;
                        btnUpdate.textContent = T("Try Again");
                        setProgress(0, (e && e.message) || "Download failed", "", true);
                    }
                    return;
                }
                // Installed APK is older than 1.5.0.61 (no native FileProvider installer yet): fall back to QR / download link
                state.close();
                showPackage();
                return;
            }
            // OTA download with live progress
            runOtaUpdate(info, state, setProgress);
        }

        function skipOrHide() {
            if (!state.downloading) TV.setPref("skippedUpdateVer", skipKey(info));
            state.close();
        }

        state.setProgress = setProgress;
        state.startUpdate = startUpdate;

        nav = new TV.Nav({
            onSelect: function (i) {
                if (i === 0) startUpdate();
                else if (i === 1) skipOrHide();
                else if (i === 2) { state.close(); showPackage(); }
            },
            onBack: function () { skipOrHide(); }
        });
        state.nav = nav;
        state.btns = btns;
        state.tiles = [btnUpdate, btnSkip];
        btnUpdate._menuNav = nav; btnUpdate._menuIdx = 0;
        btnSkip._menuNav = nav; btnSkip._menuIdx = 1;
        TV.pushNav(nav);
        nav.setTiles(state.tiles, 0);
        if (isApk && apkStatus && apkStatus.version === info.version) renderApkStatus(apkStatus.event);
        else if (isApk && !apkStatus && apkReady(info.version)) renderApkStatus({ state: "ready" });
    }

    /* The app closed after the download, before Install: the file is still there (MainActivity.restoreDownloadedApk) */
    function apkReady(version) {
        var A = global.APLAndroid, have = "";
        try { have = A && A.readyApkVersion && A.reopenApkInstaller ? String(A.readyApkVersion() || "") : ""; } catch (e) {}
        return /^\d+(\.\d+)+$/.test(have) && U.cmp(have, version) >= 0;
    }

    function runOtaUpdate(info, state, setProgress) {
        var v = info.manifest, baseUrl = info.baseUrl || raw();
        var paths = (v.scripts || []).concat(v.styles || []).filter(function (p) { return !/\.local\./.test(p) && /^(js|css)\/[\w.-]+\.(js|css)$/.test(p); });
        if (!paths.length) {
            state.close();
            TV.toast(T("Update failed: {error}. Try again later.", { error: "empty manifest" }));
            return;
        }
        state.downloading = true;
        state.btnUpdate.textContent = T("Downloading update…");
        state.btnSkip.textContent = T("Hide");
        setProgress(2, T("Downloading update…"), "0%", false);

        var files = {}, done = 0, total = paths.length;
        Promise.all(paths.map(function (p) {
            return getText(baseUrl + p).then(function (t) {
                files[p] = t;
                done++;
                var pct = Math.min(98, Math.round((done / total) * 100));
                if (modal === state) setProgress(pct, T("Downloading update…"), pct + "%", false);
            });
        })).then(function () {
            save({ version: v.version, loader: info.loader || 1, scripts: v.scripts, styles: v.styles, body: v.body || null, files: files, at: Date.now() });
            TV.log("update " + v.version + " downloaded");
            avail = null;
            notifyUi();
            if (modal === state) setProgress(100, T("Restarting…"), "100%", false);
            setTimeout(function () {
                if (TV.blackbox) TV.blackbox.end("update");
                global.location.reload();
            }, 650);
        }).catch(function (e) {
            state.downloading = false;
            if (modal === state) {
                state.btnUpdate.textContent = T("Try Again");
                state.btnSkip.textContent = T("Skip");
                setProgress(0, T("Update failed: {error}. Try again later.", { error: (e && e.message) || T("no network") }), "", true);
            } else {
                TV.toast(T("Update failed: {error}. Try again later.", { error: (e && e.message) || T("no network") }));
            }
        });
    }

    /* Native Android APK download & install progress callback (MainActivity.java) */
    global.__aplUpdateState = function (st) {
        if (!st || !st.state) return;
        var info = modal ? modal.info : avail;
        if (!info || info.kind !== "apk") return;
        apkStatus = st.state === "error" ? null : { version: info.version, event: st };
        if (!modal) {
            if (st.state === "error") TV.toast(T("Update failed: {error}. Try again later.", { error: st.error || T("no network") }));
            return;
        }
        renderApkStatus(st);
    };
    function renderApkStatus(st) {
        modal.retryInstaller = false;
        if (st.state === "permission") {
            modal.downloading = false;
            modal.btnUpdate.textContent = T("Update");
            modal.btnSkip.textContent = T("Skip");
            modal.setProgress(0, T("Enable “Install unknown apps” for Aura TV in Android settings, then return here."), "", false);
            return;
        }
        if (st.state === "downloading") {
            modal.downloading = true;
            modal.btnUpdate.textContent = T("Downloading update…");
            modal.btnSkip.textContent = T("Hide");
            var right = (st.pct || 0) + "%";
            if (st.loaded > 0) right += " · " + fmtMb(st.loaded) + (st.total > 0 ? " / " + fmtMb(st.total) : "");
            modal.setProgress(st.pct || 0, T("Downloading update…"), right, false);
            return;
        }
        if (st.state === "ready") {
            modal.downloading = false;
            modal.retryInstaller = true;
            modal.btnUpdate.textContent = T("Open installer");
            modal.btnSkip.textContent = T("Later");
            modal.setProgress(100, T("Download complete. Confirm the update in Android."), "100%", false);
            return;
        }
        if (st.state === "installing") {
            // The previous native bridge does not report when the installer returns.
            modal.downloading = !!global.APLAndroid.reopenApkInstaller;
            modal.btnUpdate.textContent = T("Installing…");
            modal.btnSkip.textContent = T("Hide");
            modal.setProgress(100, T("Opening Android installer… Tap Install to update."), "100%", false);
            return;
        }
        if (st.state === "error") {
            modal.downloading = false;
            modal.btnUpdate.textContent = T("Try Again");
            modal.btnSkip.textContent = T("Skip");
            modal.setProgress(0, T("Update failed: {error}. Try again later.", { error: st.error || T("no network") }), "", true);
            if (modal.tiles.length === 2 && modal.btns && modal.nav) {
                var btnLink = el("div", "alert__btn", esc(T("Download Link")));
                btnLink._menuNav = modal.nav; btnLink._menuIdx = 2;
                modal.btns.appendChild(btnLink);
                modal.tiles.push(btnLink);
                modal.nav.setTiles(modal.tiles, 0);
            }
        }
    }

    /* Android: the app package installed (APLAndroid.version(), the APK's versionName) against the one the newest
       version wants ("package" in version.json's android part: the last version that changed android/). */
    function installedPackage() { try { var A = global.APLAndroid; return A && A.version ? String(A.version() || "") : ""; } catch (e) { return ""; } }
    var pkgUnknown = false;
    function packageNeed(v) {
        pkgUnknown = false;
        if (!TV.ANDROID || !v) return "";
        var want = (v.platforms && v.platforms[TV.PLATFORM] && v.platforms[TV.PLATFORM]["package"]) || "";
        var have = installedPackage();
        if (want && (!have || !/^\d+(\.\d+)*$/.test(have))) { pkgUnknown = true; TV.log("update: app package version unreadable (" + have + ")"); }
        if (!want || !have || !/^\d+(\.\d+)*$/.test(have)) { setNeed(""); return ""; }
        if (U.cmp(want, have) <= 0) return "";
        // The Android release always includes the latest web assets. iOS has its own schedule.
        return !TV.IOS && v.version && U.cmp(v.version, want) > 0 ? v.version : want;
    }
    // A manifest can land before its matching APK. Check the published release
    // before prompting and cache only successful checks for this version.
    function packageAvailable(v) {
        var need = packageNeed(v);
        if (!need) { setNeed(""); return Promise.resolve(""); }
        if (TV.pref("packageVerified") === need) { setNeed(need); return Promise.resolve(need); }
        setNeed("");
        var timer, deadline = new Promise(function (resolve) { timer = setTimeout(function () { resolve(false); }, 4000); });
        var url = "https://api.github.com/repos/" + REPO + "/releases/tags/" + RELEASE_TAG;
        var ready = getText(url).then(function (text) {
            var release = JSON.parse(text), version = /^Aura TV (\d+(?:\.\d+)+)\s/.exec(release.body || "");
            return !!(version && U.cmp(version[1], need) >= 0 && (release.assets || []).some(function (a) {
                return a.name === PKG_ASSET && a.state === "uploaded" && a.size > 0;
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
        TV.toast(TV.IOS ? T("Install the app package {v} (.ipa) once for its own changes: Settings › Updates.", { v: minimum(need) })
                        : T("Install the app package {v} (.apk) once for its own changes: Settings › Updates.", { v: minimum(need) }));
    }
    function packageNeeded() {
        var p = TV.pref("packageNeeded") || "", h = installedPackage();
        return p && TV.pref("packageVerified") === p && h && U.cmp(p, h) > 0 ? p : "";
    }

    /* Fallback download page / QR dialog (for older APKs without FileProvider or when direct download fails) */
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
        var need = TV.pref("packageNeeded") || (avail && avail.version) || "", have = installedPackage() || "?";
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
                                (TV.IOS ? T("Package {have} is installed. Download aura-tv-ios.ipa {v} and install it over this one. Your playlists and settings stay.", { have: have, v: minimum(need) })
                                        : T("Package {have} is installed. Download aura-tv-android.apk {v} and install it over this one. Your playlists and settings stay.", { have: have, v: minimum(need) })),
                       node: link, buttons: buttons, focus: 0 });
            return;
        }
        TV.alert({ title: T("Install the New App Package"),
                   message: T("This screen runs version {run} with app package {have}. Version {v}'s own changes come with its .apk: download aura-tv-android.apk from this page and install it over this one. Your playlists and settings stay.", { run: U.running, have: have, v: need || "?" }),
                   node: linkBox(true) });
    }
    function openLink(url) {
        var A = global.APLAndroid;
        if (A && A.openLink) { try { if (A.openLink(url)) return true; } catch (e) {} }
        if (!TV.ANDROID && global.open) { global.open(url, "_blank"); return true; }
        return false;
    }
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

    /* Back to the version installed by APL Launcher Setup (or by hand) */
    function reset() {
        try { global.localStorage.removeItem(U.KEY); } catch (e) {}
        TV.toast(T("Going back to the installed version…"));
        setTimeout(function () { if (TV.blackbox) TV.blackbox.end("reset"); global.location.reload(); }, 1200);
    }

    // Restore already-verified APK need immediately on boot so the green Update button can appear without waiting
    (function initCachedNeed() {
        if (!TV.ANDROID) return;
        var need = packageNeeded();
        if (need) avail = { kind: "apk", version: need, notes: "", apkUrl: DEFAULT_APK };
    })();

    function auto() { if (TV.pref("autoUpdate")) check(false); }
    function onForeground() {
        if (global.document && global.document.hidden) return;
        if (!TV.pref("autoUpdate") || busy || modal) return;
        if (TV.osd && TV.osd.isOpen && TV.osd.isOpen()) return;
        if (avail) {
            if (!promptTimer && TV.pref("skippedUpdateVer") !== skipKey(avail)) schedulePrompt(false);
            return;
        }
        if (!lastCheckAt || Date.now() - lastCheckAt < 60 * 1000) return;
        check(false);
    }
    if (global.document && global.document.addEventListener) {
        global.document.addEventListener("visibilitychange", onForeground);
    }
    if (global.addEventListener) {
        global.addEventListener("focus", onForeground);
    }
    setTimeout(auto, typeof document !== "undefined" ? 6000 : 30000);
    setInterval(auto, 6 * 3600 * 1000);

    TV.updater = {
        check: check,
        reset: reset,
        running: function () { return U.running; },
        available: function () { return avail; },
        promptUpdate: promptUpdate,
        packageNeeded: packageNeeded,
        showPackage: showPackage,
        installed: function () { return U.installed; },
        fromBundle: function () { return U.fromBundle; }
    };
})(window);
