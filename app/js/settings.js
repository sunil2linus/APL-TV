/* ============================================================
   settings.js: Settings, in APL Launcher's split view (a large icon and
   what the row does on the left, pill rows on the right).
   - Playlists: yours (channels, movies, series counted, Xtream end date),
     add one from your phone (QR code) or with the remote, rename, guide
     address, refresh, delete.
   - Playback, Display, TV guide, About.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, el = TV.el, esc = TV.esc, T = TV.t, D = TV.data;
    var root, heroIcon, heroDesc, listWrap, listEl, nav, pages = [], visible = false, pollTimer = null;
    var pane = "left", catIdx = 0, catEls = [], catIds = [], catDescEl = null, rightHeadEl = null, mobileDrill = false;
    /* Opened from the first-run setup (js/firstrun.js): the page at this depth is the bottom one, and Back from it
       (or a playlist added) goes back to the setup, never to Settings' main page */
    var setupFrom = 0;

    function build() {
        root = TV.$("v-settings");
        root.innerHTML = "";
        var hero = el("div", "sheet__hero");
        heroIcon = el("div", "sheet__icon");
        heroDesc = el("div", "sheet__desc");
        hero.appendChild(heroIcon); hero.appendChild(heroDesc);
        listWrap = el("div", "sheet__listwrap");
        listEl = el("div", "sheet__list");
        listWrap.appendChild(listEl);
        root.appendChild(hero); root.appendChild(listWrap);
    }

    /* ---------- pages ---------- */
    function fmtCount(src) {
        if (src.off) return T("Off");
        var ld = D.loadingOf && D.loadingOf(src.id);
        if (ld && ld.share) return T("Loading {p} %", { p: Math.round(ld.share * 100) });
        if (src.type === "stremio" && !src.error) return T("{n} addons", { n: (src.addons || []).length });
        if (src.error) return T("Error");
        var c = src.counts;
        if (!c) return T("Not loaded");
        var bits = [];
        if (c.live) bits.push(c.live === 1 ? T("1 channel") : T("{n} channels", { n: c.live.toLocaleString(TV.locale) }));
        if (c.movies) bits.push(c.movies === 1 ? T("1 movie") : T("{n} movies", { n: c.movies.toLocaleString(TV.locale) }));
        if (c.series) bits.push(c.series === 1 ? T("1 series") : T("{n} series", { n: c.series.toLocaleString(TV.locale) }));
        return bits.join(" · ") || T("Empty");
    }
    function toggleRow(label, key, desc, after) {
        return { label: label, value: TV.pref(key) ? T("On") : T("Off"), desc: desc, run: function () { TV.setPref(key, !TV.pref(key)); if (after) after(); redraw(); } };
    }
    function typeLabel(s) {
        return s.type === "xtream" ? T("Xtream account") : s.type === "stalker" ? T("Stalker Portal (MAG)") : s.type === "plex" ? T("Plex server") :
               s.type === "stremio" ? T("Stremio account") : s.type === "free" ? T("Free of rights, from Wikidata") :
               s.type === "jellyfin" ? (s.kind === "emby" ? T("Emby server") : T("Jellyfin server")) : T("M3U playlist");
    }
    function ownLibrary(s) { return s.type === "jellyfin" || s.type === "plex" || s.type === "stremio" || s.type === "free"; }
    function typeIcon(s) { return s.type === "m3u" ? "list" : ownLibrary(s) ? "film" : "link"; }
    function traktRow() {
        var A = TV.traktAccount, on = !!(A && A.isConnected && A.isConnected());
        return { label: "Trakt Account", icon: "link", acc: "chevron", value: on ? "Connected" : "Not connected",
            desc: "Link your Trakt account for personal lists, Watchlist and optional sync. Everything is off until you turn it on.",
            run: function () { push(traktAccountPage()); } };
    }
    function traktAccountPage() {
        var A = TV.traktAccount, rows = [];
        var kids = !!(TV.profiles && TV.profiles.isKids && TV.profiles.isKids());
        var page = { title: "Trakt Account", icon: "link", rows: rows, rebuild: traktAccountPage };
        if (kids) { rows.push({ label: "Unavailable in Kids profiles", desc: "Trakt accounts are disabled in Kids profiles. Switch to an adult profile to link one." }); return page; }
        if (!TV.trakt || !TV.trakt.configured || !TV.trakt.configured() || !A) {
            rows.push({ label: "Set Trakt Client ID", icon: "keyboard", acc: "chevron",
                desc: "No Trakt Client ID is bundled in this build. Create a free app at developer.trakt.tv, then enter its Client ID here to unlock Trakt lists and QR account linking.",
                run: function (row) {
                    function saveCid(v) {
                        v = String(v || "").replace(/\s+/g, "");
                        if (!v) return;
                        TV.save("traktClientId", v);
                        TV.toast("Trakt Client ID saved");
                        redraw();
                    }
                    if (onTouch()) {
                        keyPrompt({ title: "Trakt Client ID", message: "Paste your Trakt Client ID from developer.trakt.tv.", placeholder: "Trakt Client ID", value: TV.load("traktClientId", ""), onSave: saveCid });
                        return;
                    }
                    edit(row, { value: TV.load("traktClientId", ""), onCancel: function () { redraw(); }, onDone: saveCid });
                } });
            return page;
        }
        function call(fn, def) { try { return A[fn] ? A[fn]() : def; } catch (e) { return def; } }
        function opts() { try { return (A.getOpts && A.getOpts()) || {}; } catch (e) { return {}; } }
        if (!call("isConnected", false)) {
            rows.push({ label: "Connect Trakt", icon: "plus", acc: "chevron",
                desc: "Pair with a code shown on screen. Connecting alone never uploads your history; every option below stays off until you enable it.",
                run: function () { A.openConnectUI(function () { redraw(); }); } });
            return page;
        }
        var stObj = call("status", {}) || {};
        var user = stObj.username || "", pend = call("pendingCount", 0) || 0, last = call("lastSync", 0);
        var st = stObj.connected ? (stObj.sessionOnly ? "Connected (session only)" : "Connected") : "Disconnected";
        rows.push({ section: "Account" });
        rows.push({ label: user ? "@" + user : "Linked account", value: String(st || "Connected"), desc: "Linked to this profile only." });
        rows.push({ label: "Last Sync", value: last ? new Date(last).toLocaleString() : "Never" });
        rows.push({ label: "Pending Changes", value: String(pend), desc: "Changes waiting to be sent to Trakt." });
        rows.push({ label: "Sync Now", icon: "star", desc: "Send pending changes and refresh now.",
            run: function () { if (A.syncNow) { A.syncNow(function () { redraw(); }); TV.toast("Syncing\u2026"); } else TV.toast("Nothing to sync yet"); } });
        rows.push({ label: "Session-Only Credentials", value: call("isSessionOnly", false) ? "On" : "Off",
            desc: "On: your login is kept in memory only and is forgotten when the app closes.",
            run: function () { if (A.setSessionOnly) A.setSessionOnly(!call("isSessionOnly", false)); redraw(); } });
        rows.push({ section: "Opt-In Features (all off by default)" });
        function optRow(key, label, desc, custom) {
            var o = opts();
            rows.push({ label: label, value: o[key] ? "On" : "Off", desc: desc, run: function () {
                var now = !opts()[key];
                if (custom && now) return custom();
                A.setOpt(key, now); redraw();
            } });
        }
        function promptFirstSync(key) {
            var S = TV.traktSync;
            if (!S || (S.hasFirstSync && S.hasFirstSync())) {
                A.setOpt(key, true);
                if (S && S.syncNow) S.syncNow(function () { redraw(); });
                redraw();
                return;
            }
            var pv = S.previewFirstSync ? S.previewFirstSync() : Promise.resolve({});
            pv.then(function (p) {
                p = p || {};
                var msg = "Local profile has " + (p.localWatched || 0) + " watched and " + (p.localResume || 0) + " in-progress items. " +
                    "Default imports compatible Trakt state while preserving your local history without uploading old watches.";
                TV.alert({
                    title: "First-Time Trakt Sync",
                    message: msg,
                    buttons: [
                        { label: "Import & Keep Local (Recommended)", run: function () {
                            A.setOpt(key, true);
                            S.completeFirstSync("import_preserve_local").then(function () { redraw(); }, function () { redraw(); });
                            redraw();
                        } },
                        { label: "Import & Upload Local History", run: function () {
                            A.setOpt(key, true);
                            S.completeFirstSync("import_and_upload").then(function () { redraw(); }, function () { redraw(); });
                            redraw();
                        } },
                        { label: "Cancel" }
                    ]
                });
            }, function () { A.setOpt(key, true); redraw(); });
        }
        optRow("scrobble", "Report Live Playback (Scrobble)", "Tell Trakt what you are watching while it plays. Note: Trakt records pauses as playback progress and completions (>=80%) in Trakt watch history.", function () {
            TV.alert({
                title: "Enable Live Playback Scrobbling?",
                message: "Trakt automatically records scrobble pauses as playback progress and >=80% completions in your Trakt watch history. Existing local history is not uploaded.",
                buttons: [
                    { label: "Enable Scrobbling", run: function () { A.setOpt("scrobble", true); redraw(); } },
                    { label: "Cancel" }
                ]
            });
        });
        optRow("history", "Sync Watch History", "Sync finished movies and episodes with Trakt.", function () { promptFirstSync("history"); });
        optRow("resume", "Sync Resume Progress", "Share where you stopped so you can resume elsewhere.", function () { promptFirstSync("resume"); });
        optRow("watchlistLink", "Link Aura My List & Trakt Watchlist", "Keep My List and your Trakt Watchlist in step. You review and confirm before anything is imported or exported.", function () {
            var pv = null;
            try { pv = TV.trakt.previewWatchlistLink ? TV.trakt.previewWatchlistLink() : null; } catch (e) {}
            function ask(p) {
                p = p || {};
                var msg = "Turning this on will merge your Aura My List with your Trakt Watchlist.";
                msg += " Trakt Watchlist: " + (p.watchlistCount || 0) + " titles, My List: " + (p.myListCount || 0) + ". To import: " + (p.importable || 0) + ", not matched: " + (p.unmatched || 0) + ".";
                TV.alert({ title: "Link My List & Watchlist?", message: msg,
                    buttons: [{ label: "Cancel" }, { label: "Link", run: function () {
                        A.setOpt("watchlistLink", true);
                        try { var r = TV.trakt.applyWatchlistLink("import", { confirmed: true }); if (r && r.then) r.then(function () { redraw(); }, function () { redraw(); }); } catch (e) {}
                        redraw(); } }] });
            }
            if (pv && typeof pv.then === "function") pv.then(ask, function () { ask(null); }); else ask(pv);
        });
        rows.push({ section: "Disconnect" });
        rows.push({ label: "Disconnect", icon: "trash", danger: true, desc: "Remove this profile's Trakt login and personal Trakt data. Local history stays.",
            run: function () {
                var n = call("pendingCount", 0) || 0;
                TV.alert({ title: "Disconnect Trakt?", message: n ? n + " changes have not been sent to Trakt yet and will be lost." : "This removes the Trakt login from this profile.",
                    buttons: [{ label: "Cancel" }, { label: "Disconnect", danger: true, run: function () { A.disconnect(); TV.toast("Trakt disconnected"); redraw(); } }] });
            } });
        return page;
    }
    function mainPage() {
        var generalRows = [];
        if (TV.firstRun) {
            var deferred = !!(TV.firstRun.isDeferred && TV.firstRun.isDeferred());
            generalRows.push({ label: T("First-Time Setup"), icon: "star", acc: "chevron",
                value: deferred ? "Paused" : undefined,
                desc: deferred ? "Setup was paused earlier. Resume anytime to configure Home, IPTV, Service Provider, or TMDB." : T("Your name, Home, IPTV, Service Provider and TMDB key, step by step, as on the first start."),
                run: function () { TV.firstRun.open(null, true); } });
        }
        if (TV.profiles) {
            var ap = TV.profiles.active();
            generalRows.push({ label: "Profiles", icon: "star", acc: "chevron", value: ap.name + (ap.kids ? " (Kids)" : ""),
                desc: "Each profile has its own Continue Watching, My List, favorites and Home categories. Kids profiles show family & animation titles only.",
                run: function () { push(profilesPage()); } });
        }
        generalRows.push(traktRow());
        if (TV.homeConfig) {
            var hc = TV.homeConfig, hcCfg = hc.get() || {};
            var hcSummary = (hcCfg.categories || hcCfg.languages || []).map(function (c) {
                return hc.categoryLabel ? hc.categoryLabel(c) : (c.kind === "genre" ? hc.genreName(c.id) : hc.langName(c.code));
            }).filter(Boolean).join(", ");
            generalRows.push({ label: "Home Languages & Genres", icon: "star", acc: "chevron", value: hcSummary || T("Not set"),
                desc: "Add languages, genres, streaming services and collections, choose Movies or Series, and sort their order.",
                run: function () { push(homeConfigPage()); } });
        }
        var LANGUAGES = [["auto", T("Automatic")], ["en", "English"], ["fr", "Français"], ["es", "Español"], ["it", "Italiano"], ["pl", "Polski"]];
        generalRows.push({ label: T("Language"), acc: "chevron", value: { auto: T("Automatic"), en: "English", fr: "Français", es: "Español", it: "Italiano", pl: "Polski" }[TV.pref("language")] || T("Automatic"), desc: T("APL TV restarts in the new language."),
            run: function () {
                var was = TV.pref("language");
                choose(T("Language"), "language", LANGUAGES, function () {
                    if (TV.pref("language") !== was) setTimeout(function () { global.location.reload(); }, 300);
                });
            } });
        generalRows.push({ label: T("Time Format"), value: TV.pref("timeFormat") === "12" ? "12 h" : "24 h", run: function () { TV.setPref("timeFormat", TV.pref("timeFormat") === "12" ? "24" : "12"); redraw(); } });
        generalRows.push(toggleRow(T("Sports Tab"), "sportsTab", T("The Sports tab in the top bar. Off: it goes away, and Sports loads nothing at all."), function () { TV.shell.retab(); }));
        generalRows.push(toggleRow(T("Guide Tab"), "guideTab", T("The TV Guide tab in the top bar. Off: it goes away; Live TV and the player still show what's on."), function () { TV.shell.retab(); }));
        var code = TV.voice ? TV.voice.relayCode() : "";
        generalRows.push({ label: T("Alexa Skill"), value: code ? T("On") : T("Off"), acc: "chevron",
            desc: code ? T("Say: “Alexa, ask APL TV to search Dragon Ball”. The code to put in your APL TV skill:") + "\n" + code
                       : T("With your own APL TV skill for Alexa (see the README): “Alexa, ask APL TV to search Dragon Ball”. Pause, play and next episode work without it."),
            run: function () {
                var items = [{ label: code ? T("New Code") : T("Turn On"), run: function () { TV.voice.newRelayCode(); redraw(); } }];
                if (code) items.push({ label: T("Turn Off"), danger: true, run: function () { TV.voice.setRelayCode(""); redraw(); } });
                TV.menu(T("Alexa Skill"), items);
            } });

        var sourceRows = [{ section: T("Playlists") }];
        D.sources().forEach(function (s) {
            sourceRows.push({ label: s.name, value: fmtCount(s), acc: "chevron", icon: typeIcon(s),
                desc: typeLabel(s) + (s.error ? "\n" + s.error : "") + (s.at ? "\n" + T("Updated {d}", { d: new Date(s.at).toLocaleString(TV.locale) }) : "") +
                      (s.account && s.account.exp ? "\n" + T("Subscription ends {d}", { d: new Date(s.account.exp).toLocaleDateString(TV.locale) }) : ""),
                run: function () { push(sourcePage(s.id)); } });
        });
        sourceRows.push(traktRow());
        sourceRows.push({ label: T("Add a Playlist"), acc: "chevron", icon: "plus", desc: T("Your M3U playlist, your Xtream account, a Stalker portal, or your own media server (Jellyfin, Emby, Plex)."), run: function () { push(addPage()); } });
        if (D.sources().length) sourceRows.push({ label: T("Edit on Your Phone"), acc: "chevron", icon: "phone", desc: T("Hide and order your categories, make your groups of channels, order your favorites, rename or hide channels on your phone, then send it all to the TV."),
            run: function () { push(editPhonePage()); } });
        sourceRows.push({ label: T("Refresh All Playlists"), icon: "refresh", run: function () { refreshAll(); } });

        var hasDebrid = !!(TV.ANDROID && global.APLAndroid && global.APLAndroid.debridStatus);
        var dst = { rd: false, tb: false, scrapers: false };
        if (hasDebrid) {
            try { dst = JSON.parse(global.APLAndroid.debridStatus() || "{}") || dst; } catch (e) {}
            sourceRows.push({ section: "Service Provider & API Keys" });
            if (dst.scrapers && !global.APLAndroid.scrapeWithStatusAsync) {
                sourceRows.push({ label: "Android APK update needed",
                    desc: "Install the latest Aura TV APK to get native scraper cooldown reporting." });
            } else if (dst.scrapers && !global.APLAndroid.setScraperIndexes) {
                sourceRows.push({ label: "Android APK update needed",
                    desc: "Install the latest Aura TV APK to add the Torrentio and TorrentsDB indexes to the built-in scrapers." });
            }
            function debridKey(label, service, connected, row) {
                if (onTouch()) {
                    debridPrompt(service, label.replace(" API Key", ""), connected, function () { redraw(); });
                    return;
                }
                var items = [{
                    label: T("From Your Phone"),
                    icon: "phone",
                    run: function () { push(phonePage(null, "debrid")); }
                }, {
                    label: T("With the Remote"),
                    icon: "keyboard",
                    run: function () {
                        edit(row, {
                            value: "",
                            secret: true,
                            onCancel: function () { redraw(); },
                            onDone: function (v) {
                                v = String(v || "").replace(/\s+/g, "");
                                if (!v) { redraw(); return; }
                                var call = TV.stremio && TV.stremio.auraCall;
                                if (!call || !global.APLAndroid.testDebridAsync) { redraw(); return; }
                                TV.toast("Checking API key…");
                                call(function (reqId) {
                                    global.APLAndroid.testDebridAsync(reqId, service, v);
                                }, 15000).then(function (res) {
                                    if (!res || !res.ok) {
                                        TV.toast("Invalid " + label.replace(" API Key", "") + " key.");
                                        redraw();
                                        return;
                                    }
                                    global.APLAndroid.setDebridKeys(service === "rd" ? v : null, service === "tb" ? v : null);
                                    if (TV.stremio && TV.stremio.clearMisses) TV.stremio.clearMisses();
                                    else if (TV.stremio && TV.stremio.clearHas) TV.stremio.clearHas();
                                    TV.toast("Key saved");
                                    redraw();
                                }, function () {
                                    TV.toast("Could not verify key.");
                                    redraw();
                                });
                            }
                        });
                    }
                }];
                if (connected) {
                    items.push({
                        label: "Remove Key",
                        danger: true,
                        run: function () {
                            global.APLAndroid.setDebridKeys(service === "rd" ? "" : null, service === "tb" ? "" : null);
                            if (TV.stremio && TV.stremio.clearHas) TV.stremio.clearHas();
                            TV.toast("Key removed");
                            redraw();
                        }
                    });
                }
                TV.menu(label, items);
            }
            var dsNames = [dst.rd ? "Real-Debrid" : "", dst.tb ? "TorBox" : ""].filter(Boolean);
            sourceRows.push({
                label: "Service Provider",
                value: dsNames.length ? dsNames.join(" · ") : "Not set",
                acc: "chevron",
                desc: "Your Real-Debrid and/or TorBox account: Aura TV plays their cached streams directly, using the built-in scrapers. Choose one to add, change or remove its API key.",
                run: function (row) {
                    TV.menu("Service Provider", [
                        { label: "Real-Debrid · " + (dst.rd ? "Connected" : "Not set"), run: function () { debridKey("Real-Debrid API Key", "rd", !!dst.rd, row); } },
                        { label: "TorBox · " + (dst.tb ? "Connected" : "Not set"), run: function () { debridKey("TorBox API Key", "tb", !!dst.tb, row); } }
                    ]);
                }
            });
            sourceRows.push({
                label: "Built-in On-Device Scrapers",
                value: dst.scrapers ? "On" : "Off",
                desc: "Find streams directly on this device using your Real-Debrid or TorBox key, even without a Stremio account: Torrentio, TorrentsDB and StremThru Torz indexes plus Knaben, The Pirate Bay and EZTV, merged and ranked like AIOStreams. Your key never leaves this device.",
                run: function () {
                    var nextOn = !dst.scrapers;
                    global.APLAndroid.setScrapersEnabled(nextOn);
                    if (TV.stremio) {
                        if (nextOn && TV.stremio.clearMisses) TV.stremio.clearMisses();
                        else if (TV.stremio.clearHas) TV.stremio.clearHas();
                    }
                    redraw();
                }
            });
            if (dst.scrapers && global.APLAndroid.setScraperIndexes && TV.stremio && TV.stremio.setMediaFusion) {
                var mf = TV.load("mfIndex", "");
                sourceRows.push({ label: "MediaFusion index", value: mf ? "Configured" : "Optional", acc: "chevron",
                    desc: "Use a trusted MediaFusion instance that supplies torrent hashes for Play and Versions. The public ElfHosted instance disables this mode.",
                    run: function () {
                        function saveIndex(value) {
                            if (!TV.stremio.setMediaFusion(value)) { TV.toast("Use a compatible HTTPS manifest URL."); return; }
                            TV.toast(value ? "Index saved" : "Index removed");
                            redraw();
                        }
                        TV.fieldPrompt({ title: "MediaFusion index", secret: true, value: mf,
                            message: "Enter a P2P manifest URL from your instance. Do not enter a debrid key or a debrid profile.",
                            placeholder: "https://host/profile/manifest.json", okLabel: "Save",
                            extra: mf ? [{ label: "Remove index", run: function () { saveIndex(""); } }] : [],
                            onSave: function (value) { if (value.trim()) saveIndex(value.trim()); }
                        });
                    }
                });
            }
        } else {
            sourceRows.push({ section: "API Keys" });
        }
        var src = TV.meta.keySource();
        sourceRows.push({ label: T("TMDB Key"), value: src === "setup" ? T("From APL Launcher Setup") : (src ? "••••••••" : T("Not set")), acc: src === "setup" ? undefined : "chevron",
            desc: T("Plots, pictures, ratings, genres and More Like This come from TMDB. Get a free key at themoviedb.org › Settings › API, then type it here."),
            run: function (row) {
                if (src === "setup") return;
                if (onTouch()) { tmdbPrompt(function () { redraw(); }); return; }
                TV.menu(T("TMDB Key"), [{ label: T("With the Remote"), icon: "keyboard", run: function () { remote(row); } },
                                        { label: T("From Your Phone"), icon: "phone", run: function () { push(phonePage(null, "tmdb")); } }]);
            } });
        function remote(row) {
            edit(row, { value: TV.load("tmdbKey", ""), onDone: function (v) {
                v = String(v || "").replace(/\s+/g, "");
                if (!v) { TV.save("tmdbKey", ""); TV.meta.setKey(""); redraw(); return; }
                TV.meta.testKey(v).then(function (ok) {
                    if (!ok) { TV.toast(T("TMDB did not accept this key.")); redraw(); return; }
                    TV.save("tmdbKey", v); TV.meta.setKey(v);
                    if (TV.views && TV.views.home && TV.views.home.refresh) TV.views.home.refresh();
                    TV.toast(T("TMDB key saved"));
                    redraw();
                });
            } });
        }
        var mdbKeyVal = (TV.mdblist && TV.mdblist.apiKey) ? TV.mdblist.apiKey() : TV.load("mdblistKey", "");
        sourceRows.push({ label: "MDBList API Key", value: mdbKeyVal ? "••••••••" : T("Not set"), acc: "chevron",
            desc: "Rotten Tomatoes ratings alongside IMDb and combined Top Rated sorting in See All. Get a free key (1,000 req/day) at mdblist.com › Preferences.",
            run: function (row) {
                var cur = (TV.mdblist && TV.mdblist.apiKey) ? TV.mdblist.apiKey() : TV.load("mdblistKey", "");
                function saveMdb(v) {
                    v = String(v || "").replace(/\s+/g, "");
                    if (!v) {
                        if (TV.mdblist && TV.mdblist.setKey) TV.mdblist.setKey(""); else TV.save("mdblistKey", "");
                        TV.toast("MDBList key removed");
                        redraw();
                        return;
                    }
                    TV.toast("Checking API key…");
                    var check = (TV.mdblist && TV.mdblist.testKey) ? TV.mdblist.testKey(v) : Promise.resolve(true);
                    check.then(function (ok) {
                        if (!ok) { TV.toast("MDBList did not accept this key."); redraw(); return; }
                        if (TV.mdblist && TV.mdblist.setKey) TV.mdblist.setKey(v); else TV.save("mdblistKey", v);
                        TV.toast("MDBList key saved");
                        redraw();
                    });
                }
                if (onTouch()) {
                    keyPrompt({ title: "MDBList API Key", message: "Paste your free MDBList API key from mdblist.com › Preferences for Rotten Tomatoes ratings.",
                        placeholder: "MDBList API key", value: cur,
                        onSave: function (v) { if (v) saveMdb(v); }, onRemove: cur ? function () { saveMdb(""); } : null });
                    return;
                }
                var items = [{ label: T("With the Remote"), icon: "keyboard", run: function () { edit(row, { value: cur, onCancel: function () { redraw(); }, onDone: saveMdb }); } }];
                if (cur) items.push({ label: "Remove Key", danger: true, run: function () { saveMdb(""); } });
                TV.menu("MDBList API Key", items);
            } });
        var subdlKey = TV.load("subdlKey", "");
        sourceRows.push({ label: "SubDL API Key", value: subdlKey ? "••••••••" : T("Not set"), acc: "chevron",
            desc: "Online subtitles from SubDL as well as OpenSubtitles, ranked together (made for this file first, then release match). Get a free key at subdl.com › Panel › API.",
            run: function (row) { subKey(row, "SubDL", "subdlKey"); } });
        var ssKey = TV.load("subsourceKey", "");
        sourceRows.push({ label: "SubSource API Key", value: ssKey ? "••••••••" : T("Not set"), acc: "chevron",
            desc: "Online subtitles from SubSource too (many Asian and regional films). Get a free key at subsource.net › Dashboard › API. Subtitle Cat is searched without a key.",
            run: function (row) { subKey(row, "SubSource", "subsourceKey"); } });
        function subKey(row, name, store) {
            var cur = TV.load(store, "");
            function put(v) {
                v = String(v || "").replace(/\s+/g, "");
                TV.save(store, v);
                TV.toast(v ? name + " key saved" : name + " key removed");
                redraw();
            }
            if (onTouch()) {
                keyPrompt({ title: name + " API Key", message: "Paste your " + name + " API key.", placeholder: name + " API key", value: cur,
                    onSave: function (v) { if (v) put(v); }, onRemove: cur ? function () { put(""); } : null });
                return;
            }
            var items = [
                { label: T("From Your Phone"), icon: "phone", run: function () { push(phonePage(null, "subs")); } },
                { label: T("With the Remote"), icon: "keyboard", run: function () { edit(row, { value: cur, onCancel: function () { redraw(); }, onDone: put }); } }
            ];
            if (cur) items.push({ label: "Remove Key", danger: true, run: function () { put(""); } });
            TV.menu(name + " API Key", items);
        }

        var playbackRows = [];
        playbackRows.push({
            label: "Preferred Quality",
            value: { highest: "Highest (4K / HDR)", "1080p": "Prefer 1080p", auto: T("Automatic") }[TV.pref("preferredQuality")] || "Highest (4K / HDR)",
            acc: "chevron",
            desc: "Choose whether automatic Play prefers 4K / HDR streams, 1080p (faster start & less bandwidth), or automatic selection. Manual choices in Versions always take priority.",
            run: function () {
                choose("Preferred Quality", "preferredQuality", [
                    ["highest", "Highest Quality (4K / HDR)"],
                    ["1080p", "Prefer 1080p (Faster)"],
                    ["auto", T("Automatic")]
                ]);
            }
        });
        playbackRows.push({
            label: "Version Preferences",
            value: (function () {
                var vp = TV.load("versionPrefs", null) || {};
                var parts = [];
                if (vp.maxRes && vp.maxRes !== "auto") parts.push(vp.maxRes.toUpperCase());
                if (vp.hdrPref && vp.hdrPref !== "auto") parts.push(vp.hdrPref === "sdr" ? "SDR" : "DV/HDR");
                if (vp.maxSizeGb > 0) parts.push("\u2264" + vp.maxSizeGb + " GB");
                if (vp.cachedOnly) parts.push("Cached");
                return parts.length ? parts.join(" \u00B7 ") : "Automatic";
            })(),
            acc: "chevron",
            desc: "Per-profile automatic stream preferences (resolution, HDR, size cap, language, cached). All versions remain reachable in Versions, and explicit picks always win.",
            run: function () { push(versionPrefsPage()); }
        });
        if (TV.netSpeed) playbackRows.push({ label: T("Connection Speed"), value: TV.netSpeed.label(), acc: "chevron",
            desc: T("Measured while you watch, from the stream itself, and updated every play. Play takes the best quality this speed keeps up with. OK measures again from the next play."),
            run: function () { TV.netSpeed.forget(); TV.toast(T("Speed is measured again on the next play")); redraw(); } });
        playbackRows.push({ label: T("Picture Size"), value: { fit: T("Fit to Screen"), fill: T("Fill the Screen"), auto: T("Original Shape") }[TV.pref("pictureMode")] || T("Fit to Screen"), acc: "chevron", icon: "aspect",
            desc: T("How movies, series and channels fill the screen. Also in the player, third button at the top right."),
            run: function () { choose(T("Picture Size"), "pictureMode", [["fit", T("Fit to Screen")], ["fill", T("Fill the Screen")], ["auto", T("Original Shape")]]); } });
        playbackRows.push(toggleRow(T("Autoplay Next Episode"), "autoNext", T("Off: near the end of an episode, the next one is only offered (with the series' picture, never a spoiler).")));
        playbackRows.push(toggleRow(T("Skip Intro"), "skipIntro", T("Show a Skip Intro, Recap or Credits button during series episodes using IntroDB.")));
        if (TV.pip && TV.pip.supported()) {
            playbackRows.push(toggleRow(T("Picture-in-Picture"), "autoPip",
                T("Keep watching in a floating window when you go to your phone or tablet’s Home screen.")));
        }
        var engine = "media3";
        if (TV.ANDROID && !TV.IOS) {
            var canSdr = !!(global.APLAndroid && global.APLAndroid.supportsExoSdr && global.APLAndroid.supportsExoSdr());
            engine = canSdr && TV.pref("vodPlayer") === "exo_sdr" ? "exo_sdr" : "media3";
            playbackRows.push({
                label: "VOD Player Engine",
                value: engine === "exo_sdr" ? "ExoPlayer SDR (Experimental)" : "ExoPlayer (Default)",
                acc: "chevron",
                desc: canSdr ? "Default keeps native HDR and Dolby Vision. Experimental maps HDR10 and compatible Dolby Vision to SDR for movies and series. Other formats use normal playback." :
                    "Experimental SDR requires the updated Android app and Android 10 or newer.",
                run: function () {
                    if (TV.pref("vodPlayer") !== engine) TV.setPref("vodPlayer", engine);
                    var choices = [["media3", "ExoPlayer (Default)"]];
                    if (canSdr) choices.push(["exo_sdr", "ExoPlayer SDR (Experimental)"]);
                    choose("VOD Player Engine", "vodPlayer", choices);
                }
            });
            if (canSdr && engine === "exo_sdr" && global.APLAndroid.adjustTone && TV.tone) {
                var sdr4k = TV.pref("sdr4kMode") === "4k" ? "4k" : "layout";
                var rawSdrColor = TV.pref("sdrColorMode");
                var sdrColor = (rawSdrColor === "p3" || rawSdrColor === "bt2020") ? rawSdrColor : "bt709";
                TV.tone.fields.forEach(function (field) {
                    var v = TV.tone.read(field), text = "";
                    field.options.forEach(function (o) { if (o[0] === v) text = o[1]; });
                    playbackRows.push({ label: field.label, value: text, acc: "chevron", desc: field.help,
                        run: function () { choose(field.label, field.key, field.options); } });
                });
                var sdrWin = TV.pref("sdrWinColorMode") === "wide" ? "wide" : "default";
                playbackRows.push({
                    label: "SDR Render Resolution (Experimental)",
                    value: sdr4k === "4k" ? "True 4K Buffer (3840\u00d72160)" : "1080p Layout (Default)",
                    acc: "chevron",
                    desc: "Controls the Media3 SurfaceHolder backing buffer for eligible 4K HDR/DV-base-layer SDR conversion on a physical 4K display. UI and overlays stay at 1920\u00d71080.",
                    run: function () {
                        choose("SDR Render Resolution", "sdr4kMode", [
                            ["layout", "1080p Layout (Default)"],
                            ["4k", "True 4K Buffer (3840\u00d72160)"]
                        ]);
                    }
                });
                playbackRows.push({
                    label: "SDR Output Color Gamut (Experimental)",
                    value: sdrColor === "p3" ? "Display-P3 Wide SDR (Recommended Wide)" : (sdrColor === "bt2020" ? "BT.2020 SDR (Manual Projector)" : "Rec.709 (Default)"),
                    acc: "chevron",
                    desc: "Rec.709 works on all SDR TVs. Display-P3 Wide SDR is the best automatic wide-gamut option on Shield TV (covers ~99% of HDR movies with no projector change). BT.2020 SDR outputs BT.2020 Gamma 2.2 directly (tagged where supported, or 10-bit untagged passthrough on Shield TV \u2014 set only the projector to Rec.2020 and keep the Shield on Rec.709).",
                    run: function () {
                        choose("SDR Output Color Gamut", "sdrColorMode", [
                            ["bt709", "Rec.709 (Default)"],
                            ["p3", "Display-P3 Wide SDR (Recommended Wide)"],
                            ["bt2020", "BT.2020 SDR (Manual Projector)"]
                        ]);
                    }
                });
                playbackRows.push({
                    label: "SDR Window Color Mode (Experimental)",
                    value: sdrWin === "wide" ? "Wide Color Gamut" : "Default (sRGB UI)",
                    acc: "chevron",
                    desc: "Applies to Display-P3 Wide SDR on wide-gamut displays so SurfaceFlinger passes Display-P3 through without clamping. BT.2020 SDR automatically keeps the window at Default so SurfaceFlinger passes raw BT.2020 pixels 1:1 untouched.",
                    run: function () {
                        choose("SDR Window Color Mode", "sdrWinColorMode", [
                            ["default", "Default (sRGB UI)"],
                            ["wide", "Wide Color Gamut (Experimental)"]
                        ]);
                    }
                });
                playbackRows.push({ label: "P8 timing diagnostics", value: TV.pref("sdrTiming") === "on" ? "On" : "Off",
                    acc: "chevron", desc: "Count possible metadata headers and compare timestamps during clear Profile 8 conversion. No effect on color. Starts on next play.",
                    run: function () { choose("P8 timing diagnostics", "sdrTiming", [["off","Off"],["on","On"]]); } });
            }
            if (engine === "media3") playbackRows.push({
                label: "Dolby Vision Profile 7 (Default ExoPlayer)",
                value: TV.pref("dvP7Mode") === "hdr10" ? "Use HDR10 base layer" : "Native Dolby Vision (Default)",
                acc: "chevron",
                desc: "Choose native Dolby Vision or the HDR10 base layer for Profile 7 movies in the default player. A device without a Dolby Vision decoder uses the HDR10 base layer by itself.",
                run: function () {
                    choose("Dolby Vision Profile 7 (ExoPlayer)", "dvP7Mode", [
                        ["native", "Native Dolby Vision (Default)"],
                        ["hdr10", "Use HDR10 base layer"]
                    ], function () {
                        try {
                            if (global.webapis && global.webapis.avplay && global.webapis.avplay.setStreamingProperty) {
                                global.webapis.avplay.setStreamingProperty("AURA_DV_P7", TV.pref("dvP7Mode") || "native");
                            }
                        } catch (e) {}
                    });
                }
            });
            playbackRows.push({
                label: "Match Content Frame Rate",
                value: { off: T("Off"), seamless: "Seamless Only", always: "Always" }[TV.pref("matchFrameRate")] || T("Off"),
                acc: "chevron",
                desc: "Matches your TV or projector refresh rate to the video (e.g. 24 Hz for movies). Off avoids HDMI blackouts on start/stop; Seamless Only switches without a blackout on supported Android 12+ TVs.",
                run: function () {
                    choose("Match Content Frame Rate", "matchFrameRate", [
                        ["off", T("Off") + " (Recommended)"],
                        ["seamless", "Seamless Only (Android 12+)"],
                        ["always", "Always (May brief HDMI blackout)"]
                    ], function () {
                        try {
                            if (global.webapis && global.webapis.avplay && global.webapis.avplay.setStreamingProperty) {
                                global.webapis.avplay.setStreamingProperty("AURA_AFR", TV.pref("matchFrameRate") || "off");
                            }
                        } catch (e) {}
                    });
                }
            });
        }

        var audioRows = [];
        audioRows.push({ label: T("Audio Language"), value: langLabel(TV.pref("audioLang")), acc: "chevron", desc: T("The language movies and series start in, when the video has it."),
            run: function () { choose(T("Audio Language"), "audioLang", [["auto", T("Screen Language")], ["orig", T("Original Version")]].concat(langChoices())); } });
        audioRows.push({ label: T("Second Audio Language"), value: langLabel(TV.pref("audioLang2")), acc: "chevron", desc: T("Used when the first language is not in the video."),
            run: function () { choose(T("Second Audio Language"), "audioLang2", [["none", T("None")], ["orig", T("Original Version")]].concat(langChoices())); } });
        if (TV.ANDROID && global.APLAndroid && global.APLAndroid.audioDelay) audioRows.push({ label: T("Sound Delay (AV Sync)"), value: delayLabel(+TV.pref("audioDelay") || 0), acc: "chevron",
            desc: T("When the sound and the picture don't match: later if you hear the words before the lips move, earlier if after. Applies at once, even while watching."),
            run: function () { choose(T("Sound Delay (AV Sync)"), "audioDelay", delaySteps().map(function (n) { return [n, delayLabel(n)]; })); } });
        audioRows.push({ label: T("Subtitles"), value: langLabel(TV.pref("subLang"), true), acc: "chevron", desc: T("Automatic: subtitles in your language only when the sound is in another language."),
            run: function () { choose(T("Subtitles"), "subLang", [["auto", T("Automatic")], ["off", T("Off")]].concat(langChoices())); } });
        audioRows.push({ label: T("Second Subtitle Language"), value: langLabel(TV.pref("subLang2"), true), acc: "chevron", desc: T("Used when the first subtitle language is not in the video."),
            run: function () { choose(T("Second Subtitle Language"), "subLang2", [["off", T("None")]].concat(langChoices())); } });
        audioRows.push({ label: T("Subtitle Style"), acc: "chevron", icon: "cc", desc: T("Size, colour, background and position of the subtitles."), run: function () { push(subStylePage()); } });

        var liveRows = [{ section: T("Live TV") }];
        liveRows.push(toggleRow(T("Automatic Preview"), "autoPreview", T("In Live TV, staying on a channel plays it behind the list. Off: a channel only plays when you press OK.")));
        liveRows.push(toggleRow(T("Keep the Channel in the Guide"), "guideKeep", T("In the TV Guide, the channel you were watching keeps playing behind it while you look at the others. OK changes the channel.")));
        liveRows.push(toggleRow(T("Pause Live TV (Timeshift)"), "timeshift", T("Pause a channel and go back in it (◀ ▶ 10 s): APL TV keeps it from the moment you pause, up to an hour. Play/Pause or the first button of the bar pauses, Stop goes back to live.")));
        liveRows.push({ label: T("Live Stream Format"), value: TV.pref("liveFormat") === "m3u8" ? "HLS (m3u8)" : "MPEG-TS", desc: T("For Xtream accounts. Try HLS if channels stutter or do not start."),
            run: function () { TV.setPref("liveFormat", TV.pref("liveFormat") === "m3u8" ? "ts" : "m3u8"); TV.setPref("liveFormatMine", 1); redraw(); } });
        liveRows.push(toggleRow(T("Sort the Categories"), "tidyCats", T("Your screen's language first, adult ones last. Off: the order of your playlist."), function () { D.rebuild(); }));
        liveRows.push(toggleRow(T("Tidy the Names"), "tidyNames", T("Country and quality tags (FR|, FHD, 4K…) taken out of the names. Off: the names of your playlist."), function () { D.rebuild(); }));
        liveRows.push(toggleRow(T("Group HD, FHD and 4K"), "mergeQuality", T("One line per channel, the best quality first. Hold OK on it to choose another."), function () { D.rebuild(); }));
        liveRows.push({ label: T("Channel Order"), value: TV.pref("chanOrder") === "az" ? T("A to Z") : T("Playlist Order"),
            desc: T("In Live TV, the TV Guide and your favorites. A to Z: by name. Playlist order: as your provider ordered them (and you, for your favorites and groups)."),
            run: function () { TV.setPref("chanOrder", TV.pref("chanOrder") === "az" ? "list" : "az"); D.rebuild(); redraw(); } });
        liveRows.push({ section: T("TV Guide") });
        liveRows.push(toggleRow(T("TV Guide"), "tvGuide", T("Off: no programmes are downloaded or shown. Lighter on a slow TV, where a large guide keeps the processor busy for minutes."),
            function () { if (TV.pref("tvGuide")) TV.epg.loadAll(true); else TV.epg.clear(); if (TV.SMALL && TV.shell && TV.shell.retab) TV.shell.retab(); }));
        if (TV.pref("tvGuide")) liveRows.push({ label: T("Update the TV Guide"), icon: "refresh", desc: T("Downloads the programmes of the next 24 hours again."), run: function () {
            TV.toast(T("Updating the TV guide…"));
            TV.epg.loadAll(true).then(function () { TV.toast(T("TV guide updated")); });
        } });
        if (TV.pref("tvGuide")) liveRows.push({ label: T("Your Guides"), value: (TV.pref("myGuides") || []).length ? String((TV.pref("myGuides") || []).length) : T("None"), acc: "chevron", icon: "plus",
            desc: T("Add the address of an XMLTV guide (.xml or .xml.gz): its programmes fill the channels your provider's guide misses. Matched by channel name."), run: function () { push(guidesPage()); } });

        var displayRows = [{ section: T("Display") }];
        if (TV.ANDROID && global.APLAndroid && global.APLAndroid.setDisplayMode) {
            var detTv = false;
            try { detTv = !!(global.APLAndroid.isTv && global.APLAndroid.isTv()); } catch (e) {}
            var dm = TV.pref("displayMode") || "auto";
            displayRows.push({
                label: "Display Mode",
                acc: "chevron",
                value: dm === "tv" ? "TV (16:9)" : dm === "mobile" ? "Mobile (Adaptive)" : T("Automatic") + " · " + (detTv ? "TV" : "Mobile"),
                desc: "Automatic uses 16:9 layout on TVs/projectors and full-screen adaptive layout (portrait + landscape) on phones and tablets.",
                run: function () {
                    choose("Display Mode", "displayMode", [
                        ["auto", T("Automatic") + " (" + (detTv ? "TV" : "Mobile") + ")"],
                        ["mobile", "Mobile (Adaptive Full-Screen)"],
                        ["tv", "TV (Fixed 16:9)"]
                    ], function () {
                        try { global.APLAndroid.setDisplayMode(TV.pref("displayMode") || "auto"); } catch (e) {}
                    });
                }
            });
        }
        var LIGHT = [["auto", T("Automatic")], ["on", T("On")], ["off", T("Off")]], ram = TV.RAM_MB ? (TV.RAM_MB / 1024).toFixed(1).replace(".", TV.lang === "en" ? "." : ",") + " " + T("GB") : "";
        if (TV.ANDROID && !TV.IOS) displayRows.push({ label: T("Light Mode"), acc: "chevron",
            value: TV.pref("lightMode") === "on" ? T("On") : TV.pref("lightMode") === "off" ? T("Off") : T("Automatic") + " · " + (TV.LOW_RAM ? T("On") : T("Off")),
            desc: T("For a TV or a stick with little memory, or one that lags: Home with 2 catalogs, smaller covers, the playlist refreshed only when nothing plays, the TV guide and the animations off. Automatic: on with 1 GB of memory, off with 2 GB or more.") +
                  (ram ? " " + T("This screen: {ram}.", { ram: ram }) : "") + " " + T("APL TV restarts to apply it."),
            run: function () {
                var was = TV.pref("lightMode");
                choose(T("Light Mode"), "lightMode", LIGHT, function () { if (TV.pref("lightMode") !== was) setTimeout(function () { global.location.reload(); }, 300); });
            } });
        displayRows.push(toggleRow(T("Animations"), "motion", T("Off: everything appears at once."), applyMotion));
        displayRows.push(toggleRow(T("Interface Sounds"), "sounds", T("The sounds of APL Launcher when you move and press OK.")));
        if (TV.saver) {
            var scr = TV.saver.screen(), sp = TV.pref("screenSaver");
            displayRows.push({ label: T("Screen Protection (OLED)"), acc: "chevron",
                value: sp === "on" ? T("On") : sp === "off" ? T("Off") : sp === "screenoff" && TV.WEBOS ? T("Turn the Screen Off") : T("Automatic") + " (" + (scr.oled ? T("On") : T("Off")) + ")",
                desc: T("Against burn-in on OLED screens: the interface moves a few pixels every 2 minutes, and after 5 minutes without the remote while nothing plays, pictures from your catalog move slowly with the time. Automatic: on for screens recognised as OLED.") + "\n" +
                      (scr.oled ? T("This screen: OLED ({model})", { model: scr.model }) : T("This screen: not recognised as OLED ({model})", { model: scr.model || "?" })),
                run: function () { choose(T("Screen Protection (OLED)"), "screenSaver", [["auto", T("Automatic")], ["on", T("On")], ["off", T("Off")]].concat(TV.WEBOS ? [["screenoff", T("Turn the Screen Off")]] : [])); } });
        }
        displayRows.push({ section: T("Content Filters") });
        displayRows.push({ label: T("Adult Content"), value: TV.pref("showAdult") ? T("Shown") : T("Hidden"), desc: T("Categories and channels for adults are hidden everywhere."),
            run: function () {
                if (TV.pref("showAdult")) { TV.setPref("showAdult", false); D.rebuild(); redraw(); return; }
                TV.alert({ title: T("Show adult content?"), message: T("Adult categories will appear in Live TV, Movies, Series and search."), buttons: [
                    { label: T("Cancel") }, { label: T("Show"), run: function () { TV.setPref("showAdult", true); D.rebuild(); redraw(); } }] });
            } });
        displayRows.push({ label: T("Age Ratings"), value: TV.pref("ageRegion") && TV.pref("ageRegion") !== "auto" ? countryName(TV.pref("ageRegion")) : T("Automatic") + " (" + countryName(TV.meta.ageCountry()) + ")", acc: "chevron",
            desc: T("Each country has its own ratings (France: -12, -16; United States: PG-13, R…). Automatic: the screen's country."),
            run: function () { choose(T("Age Ratings"), "ageRegion", [["auto", T("Automatic")]].concat(TV.meta.ageCountries.map(function (c) { return [c, countryName(c)]; }))); } });
        displayRows.push({ label: T("Countries and Categories"), value: D.offCats() ? T("{n} hidden", { n: D.offCats() }) : T("All Shown"), acc: "chevron", icon: "eyeOff",
            desc: T("Hide the countries and categories of your playlists you never watch: their channels, movies and series disappear everywhere."), run: function () { push(countriesPage()); } });
        displayRows.push({ label: T("Hidden Themes"), value: String(D.themesOn().length), acc: "chevron", icon: "eyeOff",
            desc: T("Choose themes you never want to see: the movies and series TMDB tags with them disappear everywhere."), run: function () { push(themesPage()); } });
        displayRows.push({ label: T("Hidden Titles"), value: String(D.hiddenList().length), acc: "chevron", icon: "eyeOff", desc: T("Movies and series you chose to hide. OK to see them and bring one back."),
            run: function () { push(hiddenPage()); } });
        displayRows.push({ label: T("Hidden Channels"), value: String(D.hiddenChanList().length), acc: "chevron", icon: "eyeOff", desc: T("Channels you chose to hide. OK to see them and bring one back."),
            run: function () { push(hiddenChansPage()); } });

        var updateRows = [];
        var availUpd = TV.updater && TV.updater.available ? TV.updater.available() : null;
        if (availUpd) {
            updateRows.push({
                label: T("Update Available"),
                icon: "download",
                acc: "chevron",
                action: true,
                value: availUpd.version + (availUpd.kind === "apk" ? (TV.IOS ? " · IPA" : " · APK") : " · OTA"),
                desc: availUpd.notes || T("A new update is ready to download and install. Your playlists and settings stay."),
                run: function () { TV.updater.promptUpdate(true); }
            });
        }
        updateRows.push(toggleRow(T("Automatic Updates"), "autoUpdate", T("APL TV checks GitHub every 6 hours and updates itself, then restarts when nothing is playing. Your playlists and settings stay.")));
        updateRows.push({ label: T("Check for Updates"), icon: "refresh", run: function () { if (TV.updater) TV.updater.check(true); } });
        if (TV.ANDROID && TV.updater && TV.updater.packageNeeded && TV.updater.packageNeeded() && !(availUpd && availUpd.kind === "apk")) {
            updateRows.push({ label: T("Install the New App Package"), icon: "star", acc: "chevron",
                value: TV.updater.packageNeeded(), desc: TV.IOS ? T("Package {v} is installed. Some changes only come with the new .ipa.", { v: apkVersion() }) : T("Package {v} is installed. Some changes only come with the new .apk.", { v: apkVersion() }),
                run: function () { TV.updater.promptUpdate ? TV.updater.promptUpdate(true) : TV.updater.showPackage(); } });
        }
        if (TV.updater && TV.updater.fromBundle()) updateRows.push({ label: T("Back to the Installed Version"), value: TV.updater.installed(), acc: "chevron",
            desc: TV.TIZEN ? T("Runs the version installed with APL Launcher Setup again, until the next update.") : T("Runs the installed version again, until the next update."), run: function () { TV.updater.reset(); } });

        var aboutRows = [];
        var runVer = (TV.updater && TV.updater.running && TV.updater.running()) || (global.TV_BUILD && global.TV_BUILD.version) || TV.VERSION;
        aboutRows.push({ label: "Aura TV", value: T("Version {v}", { v: runVer }) + (TV.ANDROID ? " · " + T("Package {v}", { v: apkVersion() || T("older than 1.0.15") }) : ""),
                    desc: T("Created by Knikt (Gero Corp.)") + "\n" + T("A player for your own playlists. APL TV comes with no channels.") });
        if (TV.ANDROID && global.APLAndroid && global.APLAndroid.exportDiagLog) {
            if (isMobileDiag()) {
                aboutRows.push({
                    label: "Share Diagnostic Log",
                    icon: "phone",
                    desc: "Export and share device info, Aura TV settings, and playback logs in 1 tap (all URLs & API keys redacted).",
                    run: shareDiagNow
                });
            }
            aboutRows.push({
                label: "Playback Diagnostic Log",
                acc: "chevron",
                icon: "info",
                desc: TV.IOS
                    ? "Export device display capabilities, Aura TV playback settings, and detailed KSPlayer logs (all URLs & API keys redacted) via Share Sheet, Files app, or QR code."
                    : "Export device HDR capabilities, Aura TV playback settings, and detailed ExoPlayer and SDR conversion logs (all URLs & API keys redacted) via QR code, LAN browser link, or Shield Downloads folder.",
                run: openDiagLogMenu
            });
        }
        var CRASH = [["ask", T("Ask")], ["always", T("Always Send")], ["never", T("Never")]];
        aboutRows.push({ label: T("Crash Reports"), acc: "chevron", value: { ask: T("Ask"), always: T("Always Send"), never: T("Never") }[TV.pref("crashReports")] || T("Ask"),
            desc: T("When APL TV stopped unexpectedly, the next start offers to send a report to the developer: the last lines of APL TV's log, your TV's model and the app's version. Never a password or a playlist address."),
            run: function () { choose(T("Crash Reports"), "crashReports", CRASH); } });
        if (TV.crash) aboutRows.push({ label: T("Send a Report"), acc: "chevron",
            desc: T("Something doesn't work? Right after the problem, send the developer what APL TV did: the last lines of its log, your TV's model and the app's version, with a code to give on GitHub."),
            run: function () { TV.crash.manual(); } });
        aboutRows.push({ label: T("Credits"), desc: T("Film and series data and pictures: TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.") + "\n" + T("IMDb ratings: Stremio's Cinemeta. Subtitles: OpenSubtitles. TV guides: your provider, epg.pw and iptv-epg.org.") + "\n" +
            T("Sports: scores, match photos and broadcasters by ESPN, other sports by 365Scores, Ligue 1 and Ligue 2 channels by the LFP, stadium photos from Wikipedia (Wikimedia Commons, free licences), video summaries on YouTube from the official channels.") });

        return {
            title: T("Settings"),
            twoPane: true,
            icon: "gear",
            desc: T("Your playlists and how APL TV works."),
            cats: [
                { id: "general", label: T("General & Setup"), icon: "gear", desc: T("First-time setup, profiles, Home categories, language and top bar."), rows: generalRows },
                { id: "sources", label: T("Sources & API Keys"), icon: "link", desc: T("Playlists, debrid service providers, on-device scrapers and API keys."), rows: sourceRows },
                { id: "playback", label: T("Playback & Video"), icon: "play", desc: T("Stream quality, player engine, HDR/SDR, frame rate and picture size."), rows: playbackRows },
                { id: "audio", label: T("Audio & Subtitles"), icon: "speaker", desc: T("Preferred audio tracks, AV sync delay and subtitle appearance."), rows: audioRows },
                { id: "livetv", label: T("Live TV & Guide"), icon: "tv", desc: T("Live TV preview, timeshift, channel sorting and XMLTV guides."), rows: liveRows },
                { id: "display", label: T("Display & Content"), icon: "aspect", desc: T("Display mode, Light Mode, OLED protection and content filters."), rows: displayRows },
                { id: "updates", label: T("Updates"), icon: "download", badge: !!availUpd, desc: TV.IOS ? "Check for app and IPA updates, or roll back to the installed version." : T("Check for app and APK updates, or roll back to the installed version."), rows: updateRows },
                { id: "about", label: T("About & Diagnostics"), icon: "info", desc: T("App version, playback diagnostic logs, crash reports and credits."), rows: aboutRows }
            ]
        };
    }

    /* ---------- Home screen languages & genres (Aura TV) ---------- */
    function hcTypeLabel(type) {
        return type === "movies" ? "Movies Only" : type === "series" ? "Series Only" : "Movies & Series";
    }
    /* Settings > Profiles (js/profiles.js): switch, add, rename, color, Kids, PIN, delete */
    function profilesPage() {
        var P = TV.profiles, rows = [{ section: "Profiles" }], act = P.activeId();
        P.list().forEach(function (p) {
            rows.push({ label: p.name, value: [p.id === act ? "Watching" : "", p.kids ? "Kids" : "", p.pin ? "PIN" : ""].filter(Boolean).join(" · "),
                acc: "chevron", desc: p.kids ? "Kids profile: family, animation and kids titles only. Its PIN (or your own) is needed to leave it and to open Settings." :
                    "Its own Continue Watching, My List, favorites and Home categories. Player and display settings are shared by every profile.",
                run: function () { P.editMenu(p, function () { redraw(); }); } });
        });
        rows.push({ label: "Add a Profile", icon: "plus", acc: "chevron", desc: "An adult profile, or a Kids profile limited to family & animation titles.",
            run: function () { P.createFlow(function () {
                if (TV.homeConfig) TV.save("auraHomeConfig", TV.homeConfig.get());
                pages = [mainPage(), profileHomePage()];
                redraw(0);
            }); } });
        return { title: "Profiles", icon: "star", rows: rows, rebuild: profilesPage };
    }
    // Only the active profile's Home preferences. No device setup or shared credentials.
    function profileHomePage() {
        var page = homeConfigPage();
        page.profileSetup = true;
        page.rebuild = profileHomePage;
        var configured = TV.homeConfig && TV.homeConfig.get().categories.length;
        var finish = { label: configured ? T("Done") : T("Skip"), value: TV.profiles.active().name, run: finishProfile };
        if (configured) page.rows.unshift(finish);
        else {
            var addIdx = -1;
            for (var ri = 0; ri < page.rows.length; ri++) {
                if (page.rows[ri].label && page.rows[ri].label.indexOf("+ Add ") === 0) addIdx = ri;
            }
            if (addIdx >= 0) page.rows.splice(addIdx + 1, 0, finish);
            else page.rows.unshift(finish);
        }
        return page;
    }
    function finishProfile() {
        pages = [mainPage()];
        TV.shell.go("home", true);
    }
    function homeConfigPage() {
        var hc = TV.homeConfig;
        if (!hc) {
            return {
                title: "Home Languages & Genres",
                icon: "star",
                desc: "Home screen settings are unavailable.",
                rows: [],
                rebuild: homeConfigPage
            };
        }
        var cfg = hc.get() || {}, cats = cfg.categories || [], langs = cfg.languages || [], rows = [];
        function traktSortLabel(s) {
            if (s === "popularity") return "TMDB Popularity";
            if (s === "released") return "Release Date";
            if (s === "imdb") return "IMDb Rating";
            if (s === "added") return "Recently Added";
            return "Creator's Original Order";
        }
        function fmtTraktAgo(ts) {
            if (!ts) return "Not yet refreshed";
            var mins = Math.max(0, Math.round((Date.now() - ts) / 60000));
            if (mins < 1) return "Updated just now";
            if (mins < 60) return "Updated " + mins + "m ago";
            var hrs = Math.round(mins / 60);
            if (hrs < 24) return "Updated " + hrs + "h ago";
            return "Updated " + Math.round(hrs / 24) + "d ago";
        }
        rows.push({ section: "Home Categories (in display order)" });
        cats.forEach(function (c, idx) {
            if (c.kind === "trakt") {
                var tName = (hc.traktRowLabel && hc.traktRowLabel(c)) || c.nameOverride || c.listName || "Trakt List";
                var tMedia = c.media || "both";
                var tSort = c.sort || "original";
                var tAvail = c.availableOnly !== false;
                rows.push({
                    label: (idx + 1) + ". " + tName + " (Trakt)",
                    value: hcTypeLabel(tMedia) + " \u00B7 " + traktSortLabel(tSort),
                    acc: "chevron",
                    desc: (c.creator ? ("Public Trakt list by " + c.creator + ". ") : "Trakt list row. ") + "Rename, reorder, sort, filter, refresh, or remove from Home.",
                    run: function () {
                        var items = [];
                        items.push({
                            label: "Rename",
                            run: function () {
                                TV.prompt({
                                    title: "Rename Row",
                                    message: "Choose a custom name for this Home row.",
                                    value: c.nameOverride || c.listName || "",
                                    placeholder: c.listName || "Trakt List",
                                    onOk: function (val) {
                                        hc.updateTraktRow(c.rowId, { nameOverride: String(val || "").trim() });
                                        redraw();
                                    }
                                });
                            }
                        });
                        if (c.nameOverride) {
                            items.push({
                                label: "Reset Name",
                                run: function () {
                                    hc.updateTraktRow(c.rowId, { nameOverride: "" });
                                    redraw();
                                }
                            });
                        }
                        if (idx > 0) items.push({ label: "Move Up", icon: "sort", run: function () { hc.move(idx, -1); redraw(); } });
                        if (idx < cats.length - 1) items.push({ label: "Move Down", icon: "sort", run: function () { hc.move(idx, 1); redraw(); } });
                        items.push({
                            label: "Title Order: " + traktSortLabel(tSort),
                            run: function () {
                                TV.menu("Title Order", [
                                    { label: "Creator's Original Order", check: tSort === "original", run: function () { hc.updateTraktRow(c.rowId, { sort: "original" }); redraw(); } },
                                    { label: "TMDB Popularity", check: tSort === "popularity", run: function () { hc.updateTraktRow(c.rowId, { sort: "popularity" }); redraw(); } },
                                    { label: "Release Date", check: tSort === "released", run: function () { hc.updateTraktRow(c.rowId, { sort: "released" }); redraw(); } },
                                    { label: "IMDb Rating", check: tSort === "imdb", run: function () { hc.updateTraktRow(c.rowId, { sort: "imdb" }); redraw(); } },
                                    { label: "Recently Added", check: tSort === "added", run: function () { hc.updateTraktRow(c.rowId, { sort: "added" }); redraw(); } }
                                ]);
                            }
                        });
                        items.push({
                            label: "Media Type: " + hcTypeLabel(tMedia),
                            run: function () {
                                TV.menu("Media Type", [
                                    { label: "Movies & Series", check: tMedia === "both", run: function () { hc.updateTraktRow(c.rowId, { media: "both" }); redraw(); } },
                                    { label: "Movies Only", check: tMedia === "movies", run: function () { hc.updateTraktRow(c.rowId, { media: "movies" }); redraw(); } },
                                    { label: "Series Only", check: tMedia === "series", run: function () { hc.updateTraktRow(c.rowId, { media: "series" }); redraw(); } }
                                ]);
                            }
                        });
                        items.push({
                            label: "Hide Watched: " + (c.hideWatched ? "On" : "Off"),
                            check: !!c.hideWatched,
                            run: function () { hc.updateTraktRow(c.rowId, { hideWatched: !c.hideWatched }); redraw(); }
                        });
                        items.push({
                            label: "Available Only: " + (tAvail ? "On" : "Off"),
                            check: tAvail,
                            run: function () { hc.updateTraktRow(c.rowId, { availableOnly: !tAvail }); redraw(); }
                        });
                        items.push({
                            label: "Refresh Row",
                            run: function () {
                                if (!TV.trakt || !TV.trakt.refreshRow) { TV.toast("Trakt refresh unavailable"); return; }
                                TV.toast("Refreshing " + tName + "\u2026");
                                TV.trakt.refreshRow(c, true).then(function (r) {
                                    if (r && r.cooledDown) TV.toast(fmtTraktAgo(r.lastUpdated));
                                    else if (r && r.offline) TV.toast("Offline \u00B7 " + fmtTraktAgo(r.lastUpdated));
                                    else TV.toast(fmtTraktAgo((r && r.lastUpdated) || Date.now()));
                                    if (TV.views && TV.views.home && TV.views.home.changed) TV.views.home.changed();
                                    redraw();
                                }, function () {
                                    TV.toast("Could not refresh " + tName);
                                });
                            }
                        });
                        items.push({
                            label: "Remove Row",
                            icon: "trash",
                            danger: true,
                            run: function () {
                                TV.alert({
                                    title: "Remove " + tName + "?",
                                    message: "This removes only the Home row in Aura TV and does not change the list on Trakt.",
                                    buttons: [
                                        { label: "Remove Row", run: function () { hc.removeTraktRow(c.rowId); redraw(); } },
                                        { label: "Cancel", run: function () {} }
                                    ]
                                });
                            }
                        });
                        TV.menu(tName, items);
                    }
                });
                return;
            }
            if (c.kind === "service") {
                var sName = (hc.serviceName && hc.serviceName(c.id)) || ("Service " + c.id);
                rows.push({
                    label: (idx + 1) + ". " + sName + " (Streaming)",
                    value: hcTypeLabel(c.type || "both"),
                    acc: "chevron",
                    desc: "Reorder this streaming service row anywhere on Home, choose Movies or Series, or remove it.",
                    run: function () {
                        var items = [];
                        if (idx > 0) items.push({ label: "Move Up", icon: "sort", run: function () { hc.move(idx, -1); redraw(); } });
                        if (idx < cats.length - 1) items.push({ label: "Move Down", icon: "sort", run: function () { hc.move(idx, 1); redraw(); } });
                        items.push({ label: "Movies & Series", check: !c.type || c.type === "both", run: function () { hc.setServiceType(c.id, "both"); redraw(); } });
                        items.push({ label: "Movies Only", check: c.type === "movies", run: function () { hc.setServiceType(c.id, "movies"); redraw(); } });
                        items.push({ label: "Series Only", check: c.type === "series", run: function () { hc.setServiceType(c.id, "series"); redraw(); } });
                        items.push({ label: "Remove Service", icon: "trash", danger: true, run: function () { hc.removeService(c.id); redraw(); } });
                        TV.menu(sName, items);
                    }
                });
                return;
            }
            if (c.kind === "collection") {
                var cName = (hc.collectionName && hc.collectionName(c.id)) || c.id;
                rows.push({
                    label: (idx + 1) + ". " + cName + " (Collection)",
                    value: "Movies",
                    acc: "chevron",
                    desc: "Reorder this collection anywhere on Home, or remove it.",
                    run: function () {
                        var items = [];
                        if (idx > 0) items.push({ label: "Move Up", icon: "sort", run: function () { hc.move(idx, -1); redraw(); } });
                        if (idx < cats.length - 1) items.push({ label: "Move Down", icon: "sort", run: function () { hc.move(idx, 1); redraw(); } });
                        items.push({ label: "Remove Collection", icon: "trash", danger: true, run: function () { hc.removeCollection(c.id); redraw(); } });
                        TV.menu(cName, items);
                    }
                });
                return;
            }
            if (c.kind === "genre") {
                var gName = hc.genreName(c.id) || ("Genre " + c.id);
                rows.push({
                    label: (idx + 1) + ". " + gName + " (Genre)",
                    value: hcTypeLabel(c.type || "both") + " \u00B7 All Selected Languages",
                    acc: "chevron",
                    desc: "Reorder this genre category anywhere in Home, choose Movies or Series, or remove it.",
                    run: function () {
                        var items = [];
                        if (idx > 0) items.push({ label: "Move Up", icon: "sort", run: function () { hc.move(idx, -1); redraw(); } });
                        if (idx < cats.length - 1) items.push({ label: "Move Down", icon: "sort", run: function () { hc.move(idx, 1); redraw(); } });
                        items.push({ label: "Movies & Series", check: !c.type || c.type === "both", run: function () { hc.setGenreType(c.id, "both"); redraw(); } });
                        items.push({ label: "Movies Only", check: c.type === "movies", run: function () { hc.setGenreType(c.id, "movies"); redraw(); } });
                        items.push({ label: "Series Only", check: c.type === "series", run: function () { hc.setGenreType(c.id, "series"); redraw(); } });
                        items.push({ label: "Remove Genre", icon: "trash", danger: true, run: function () { hc.removeGenreCategory(c.id); redraw(); } });
                        TV.menu(gName + " (Genre)", items);
                    }
                });
                return;
            }
            var gList = c.genres || [];
            var gSummary = gList.length
                ? gList.slice(0, 3).map(function (gid) { return hc.genreName(gid); }).join(", ") + (gList.length > 3 ? " +" + (gList.length - 3) : "")
                : "All Genres";
            rows.push({
                label: (idx + 1) + ". " + hc.langName(c.code),
                value: hcTypeLabel(c.type) + " \u00B7 " + gSummary,
                acc: "chevron",
                desc: "Reorder this language anywhere in Home, choose Movies or Series, filter genres, or remove it.",
                run: function () {
                    var items = [];
                    if (idx > 0) items.push({ label: "Move Up", icon: "sort", run: function () { hc.move(idx, -1); redraw(); } });
                    if (idx < cats.length - 1) items.push({ label: "Move Down", icon: "sort", run: function () { hc.move(idx, 1); redraw(); } });
                    items.push({ label: "Movies & Series", check: !c.type || c.type === "both", run: function () { hc.setType(c.code, "both"); redraw(); } });
                    items.push({ label: "Movies Only", check: c.type === "movies", run: function () { hc.setType(c.code, "movies"); redraw(); } });
                    items.push({ label: "Series Only", check: c.type === "series", run: function () { hc.setType(c.code, "series"); redraw(); } });
                    items.push({ label: "Choose Genres\u2026", run: function () { push(homeGenresPage(c.code)); } });
                    items.push({ label: "Remove Language", icon: "trash", danger: true, run: function () { hc.remove(c.code); redraw(); } });
                    TV.menu(hc.langName(c.code), items);
                }
            });
        });
        rows.push({
            label: "+ Add Language",
            icon: "plus",
            acc: "chevron",
            desc: langs.length ? "Add another language category to the Home screen." : "Add a language category to the Home screen.",
            run: function () {
                var used = {};
                langs.forEach(function (l) { used[l.code] = true; });
                var avail = (hc.LANGUAGES || []).map(function (item) {
                    var c = typeof item === "string" ? item : item.code;
                    var nm = (typeof item === "object" && item && item.name) ? item.name : hc.langName(c);
                    return { code: c, name: nm };
                }).filter(function (item) { return item.code && !used[item.code]; });
                if (!avail.length) { TV.toast("All languages are already added"); return; }
                TV.menu("Add Language", avail.map(function (item) {
                    return { label: item.name, run: function () { hc.add(item.code); redraw(); } };
                }));
            }
        });
        if (langs.length) rows.push({
            label: "+ Add Genre Category",
            icon: "plus",
            acc: "chevron",
            desc: "Add a cross-language genre category (e.g. Latest Thriller Movies & Series across your selected languages).",
            run: function () {
                var used = {};
                cats.forEach(function (c) { if (c.kind === "genre") used[c.id] = true; });
                var avail = (hc.GENRES || []).filter(function (g) { return !used[g.id]; });
                if (!avail.length) { TV.toast("All genre categories are already added"); return; }
                TV.menu("Add Genre Category", avail.map(function (g) {
                    return { label: g.name, run: function () { hc.addGenreCategory(g.id); redraw(); } };
                }));
            }
        });
        if (hc.SERVICES && hc.SERVICES.length) rows.push({
            label: "+ Add Streaming Service",
            icon: "plus",
            acc: "chevron",
            desc: "Optionally add a streaming service row (Netflix, Prime Video, Disney+, Apple TV+, Max and more) to Home. Requires a TMDB key.",
            run: function () {
                var used = {};
                cats.forEach(function (c) { if (c.kind === "service") used[c.id] = true; });
                var avail = hc.SERVICES.filter(function (s) { return !used[s.id]; });
                if (!avail.length) { TV.toast("All streaming services are already added"); return; }
                TV.menu("Add Streaming Service", avail.map(function (s) {
                    return { label: s.name, run: function () { hc.addService(s.id); redraw(); } };
                }));
            }
        });
        if (hc.COLLECTIONS && hc.COLLECTIONS.length) rows.push({
            label: "+ Add Collection",
            icon: "plus",
            acc: "chevron",
            desc: "Optionally add a movie collection or studio saga row (Marvel Studios, Star Wars, Pixar, Lord of the Rings, A24 and more) to Home. Requires a TMDB key.",
            run: function () {
                var kids = !!(TV.profiles && TV.profiles.isKids && TV.profiles.isKids());
                var used = {};
                cats.forEach(function (c) { if (c.kind === "collection") used[c.id] = true; });
                var avail = hc.COLLECTIONS.filter(function (col) { return !used[col.id] && (!kids || col.kids); });
                if (!avail.length) { TV.toast("All collections are already added"); return; }
                TV.menu("Add Collection", avail.map(function (col) {
                    return { label: col.name, run: function () { hc.addCollection(col.id); redraw(); } };
                }));
            }
        });
        if (!(TV.profiles && TV.profiles.isKids && TV.profiles.isKids())) rows.push({
            label: "+ Add Trakt List",
            icon: "plus",
            acc: "chevron",
            desc: "Browse public Popular, Trending, or searched Trakt lists and add them as customizable Home rows.",
            run: function () {
                if (TV.trakt && TV.trakt.configured && TV.trakt.configured()) {
                    TV.trakt.openPicker(function () { redraw(); });
                } else {
                    TV.alert({
                        title: "Trakt Not Configured",
                        message: "A Trakt public Client ID is not configured in this build.",
                        buttons: [{ label: "OK", run: function () {} }]
                    });
                }
            }
        });
        rows.push({ section: "Home Rows" });
        var showMyList = cfg.showMyList !== false;
        rows.push({
            label: "Show My List on Home",
            value: showMyList ? T("On") : T("Off"),
            desc: "Show your saved My List row on the Home screen.",
            run: function () { hc.setFlag("showMyList", !showMyList); redraw(); }
        });
        var showRecommended = cfg.showRecommended !== false;
        rows.push({
            label: "Show Recommended for You",
            value: showRecommended ? T("On") : T("Off"),
            desc: "Show personalized recommendations on the Home screen.",
            run: function () { hc.setFlag("showRecommended", !showRecommended); redraw(); }
        });
        rows.push({
            label: "Reset Home",
            desc: "Clear this profile’s languages and genres and restore the Home row settings.",
            run: function () { hc.reset(); TV.toast("Home reset to default"); redraw(); }
        });
        return {
            title: "Home Languages & Genres",
            icon: "star",
            desc: "Choose which languages, Movies or Series, and genres appear on Home, and sort their order.",
            rows: rows,
            rebuild: homeConfigPage
        };
    }
    function homeGenresPage(code) {
        var hc = TV.homeConfig;
        if (!hc) return homeConfigPage();
        var cfg = hc.get() || {};
        var l = (cfg.languages || []).filter(function (x) { return x.code === code; })[0];
        if (!l) return homeConfigPage();
        var selected = l.genres || [], rows = [];
        rows.push({
            label: "All Genres",
            value: !selected.length ? T("On") : "",
            desc: "Show all genres for " + hc.langName(code) + ".",
            run: function () { hc.clearGenres(code); redraw(); }
        });
        (hc.GENRES || []).forEach(function (g) {
            var gid = typeof g === "string" ? g : g.id;
            var gname = (typeof g === "object" && g && g.name) ? g.name : hc.genreName(gid);
            var on = selected.indexOf(gid) >= 0;
            rows.push({
                label: gname,
                value: on ? T("On") : "",
                desc: "Include or exclude " + gname + " for " + hc.langName(code) + ".",
                run: function () { hc.toggleGenre(code, gid); redraw(); }
            });
        });
        return {
            title: hc.langName(code) + " \u00B7 Genres",
            icon: "star",
            desc: "Select specific genres for " + hc.langName(code) + ", or choose All Genres.",
            rows: rows,
            rebuild: function () { return homeGenresPage(code); }
        };
    }

    /* ---------- languages, subtitles, hidden titles ---------- */
    function countryName(c) {
        var n = { FR: "France", BE: "Belgique / België", CH: "Suisse / Schweiz", CA: "Canada", US: "United States", GB: "United Kingdom", DE: "Deutschland", ES: "España", IT: "Italia", NL: "Nederland", PT: "Portugal", BR: "Brasil" };
        return n[c] || c;
    }
    function langChoices() { return TV.langs.list.map(function (c) { return [c, TV.langs.name(c)]; }); }
    function langLabel(v, subs) {
        if (v === "auto") return subs ? T("Automatic") : T("Screen Language");
        if (v === "orig") return T("Original Version");
        if (v === "off" || v === "none") return subs ? T("Off") : T("None");
        return TV.langs.name(v);
    }
    function choose(title, key, list, after) {
        TV.menu(title, list.map(function (o) {
            // opened on the value in use (the sound delay's list has 41 steps: "None" is in its middle)
            return { label: o[1], check: TV.pref(key) === o[0], focus: TV.pref(key) === o[0], run: function () { TV.setPref(key, o[0]); if (after) after(); redraw(); } };
        }));
    }
    function versionPrefsPage() {
        var vp = TV.load("versionPrefs", null) || {};
        function setVp(k, v) {
            var next = Object.assign({}, TV.load("versionPrefs", null) || {});
            next[k] = v;
            TV.save("versionPrefs", next);
            redraw();
        }
        function pickVp(title, key, opts) {
            TV.menu(title, opts.map(function (o) {
                return { label: o[1], check: (vp[key] || opts[0][0]) === o[0], focus: (vp[key] || opts[0][0]) === o[0], run: function () { setVp(key, o[0]); } };
            }));
        }
        return {
            title: "Version Preferences",
            icon: "quality",
            desc: "Per-profile preferences for automatic stream selection. Manual picks in Versions always take priority.",
            rebuild: versionPrefsPage,
            rows: [
                { label: "Max Resolution", value: { auto: "Automatic (Device Safe)", "4k": "4K (2160p)", "1080p": "1080p", "720p": "720p" }[vp.maxRes || "auto"], acc: "chevron",
                    run: function () { pickVp("Max Resolution", "maxRes", [["auto", "Automatic (Device Safe)"], ["4k", "4K (2160p)"], ["1080p", "1080p"], ["720p", "720p"]]); } },
                { label: "HDR / Format", value: { auto: "Automatic", dv_hdr: "Prefer Dolby Vision / HDR", sdr: "Prefer SDR" }[vp.hdrPref || "auto"], acc: "chevron",
                    run: function () { pickVp("HDR / Format", "hdrPref", [["auto", "Automatic"], ["dv_hdr", "Prefer Dolby Vision / HDR"], ["sdr", "Prefer SDR"]]); } },
                { label: "Max File Size", value: vp.maxSizeGb > 0 ? "\u2264 " + vp.maxSizeGb + " GB" : "No Limit", acc: "chevron",
                    run: function () { pickVp("Max File Size", "maxSizeGb", [[0, "No Limit"], [30, "30 GB"], [15, "15 GB"], [5, "5 GB"]]); } },
                { label: "Preferred Stream Language", value: vp.langPref && vp.langPref !== "auto" ? TV.langs.name(vp.langPref) : "Automatic", acc: "chevron",
                    run: function () { pickVp("Preferred Stream Language", "langPref", [["auto", "Automatic"]].concat(langChoices())); } },
                { label: "Cached Streams", value: vp.cachedOnly ? "Cached Only" : "Prefer Cached",
                    desc: "Prefer verified instant cached streams when ranking versions.",
                    run: function () { setVp("cachedOnly", !vp.cachedOnly); } },
                { label: "Reset Version Preferences", danger: true, run: function () { TV.save("versionPrefs", {}); TV.toast("Version preferences reset"); redraw(); } }
            ]
        };
    }

    function subStylePage() {
        var O = TV.subtitles.options;
        function row(label, key, list) {
            var v = ""; list.forEach(function (o) { if (o[0] === TV.pref(key)) v = T(o[1]); });
            return { label: label, value: v, acc: "chevron", run: function () { choose(label, key, list.map(function (o) { return [o[0], T(o[1])]; }), TV.subtitles.apply); } };
        }
        return { title: T("Subtitle Style"), icon: "cc", desc: T("What subtitles look like in movies and series."), preview: subPreview, rebuild: subStylePage, rows: [
            row(T("Size"), "subSize", O.size), row(T("Colour"), "subColor", O.color), row(T("Background"), "subBg", O.bg), row(T("Position"), "subPos", O.pos)
        ] };
    }
    function subPreview() {
        return "<div class='subprev subSize-" + TV.pref("subSize") + " subColor-" + TV.pref("subColor") + " subBg-" + TV.pref("subBg") + " subPos-" + TV.pref("subPos") + "'>" +
            "<div class='osd__subs'><span>" + esc(T("This is how subtitles look.")) + "</span></div></div>";
    }
    function themesPage() {
        var on = D.themesOn();
        var rows = TV.meta.themes().map(function (t) {
            var hid = on.indexOf(t.id) >= 0;
            return { label: t.name, value: hid ? T("Theme Hidden") : T("Visible"), desc: T("Titles TMDB tags with this theme disappear from Home, the grids, search and More Like This. A title that is not tagged can still appear: hide it with OK held."),
                run: function () {
                    var l = D.themesOn().slice(), i = l.indexOf(t.id);
                    if (i >= 0) l.splice(i, 1); else l.push(t.id);
                    TV.setPref("hiddenThemes", l);
                    TV.toast(i >= 0 ? T("“{name}” shown again", { name: t.name }) : T("“{name}” hidden", { name: t.name }));
                    D.buildThemes();
                    replaceTop(themesPage());
                } };
        });
        return { title: T("Hidden Themes"), icon: "eyeOff", desc: T("Themes you hide disappear from APL TV."), rows: rows, rebuild: themesPage };
    }
    /* Your own XMLTV guides (#26): an address typed with the remote; OK on one removes it */
    function guidesPage() {
        var list = TV.pref("myGuides") || [];
        var rows = list.map(function (u) {
            return { label: u.split("/")[2] || u, desc: u, run: function () {
                TV.alert({ title: T("Remove this guide?"), message: u, buttons: [{ label: T("Cancel") }, { label: T("Remove"), run: function () {
                    TV.setPref("myGuides", (TV.pref("myGuides") || []).filter(function (x) { return x !== u; }));
                    TV.epg.loadAll(true);
                    replaceTop(guidesPage());
                } }] });
            } };
        });
        rows.push({ label: T("Add a Guide"), acc: "chevron", icon: "plus", desc: T("The address of an XMLTV guide, .xml or .xml.gz, for example from epgshare01.online."), run: function () {
            TV.editText({ value: "https://", url: true, title: T("Add a Guide"), onDone: function (t) {
                t = String(t || "").trim();
                if (!/^https?:\/\/\S+\.\S+/i.test(t)) { TV.toast(T("The address must start with http:// or https://")); return; }
                var l = (TV.pref("myGuides") || []).slice();
                if (l.indexOf(t) < 0) l.push(t);
                TV.setPref("myGuides", l);
                TV.toast(T("Guide added: its programmes arrive in a moment"));
                TV.epg.loadAll(true);
                replaceTop(guidesPage());
            } });
        } });
        rows.push(toggleRow(T("Your Guides First"), "myGuidesFirst", T("On: a channel your guide has shows its programmes instead of your provider's. Off: your guides only fill the channels without programmes."),
            function () { TV.epg.loadAll(true); }));
        return { title: T("Your Guides"), desc: T("XMLTV guides you add, for the channels your provider's guide misses."), rows: rows, rebuild: guidesPage };
    }
    /* Countries and Categories: the countries and regions of your playlists, most channels and titles first */
    function countriesPage() {
        var rows = D.offGroups().map(function (g) {
            var all = g.off === g.cats.length;
            return { label: g.name + (g.id && g.name !== g.id ? " (" + g.id + ")" : ""), acc: "chevron",
                value: all ? T("Hidden") : g.off ? T("{n} of {m} hidden", { n: g.off, m: g.cats.length }) : T("Visible"),
                desc: g.id ? T("{n} categories. OK: hide the whole country, or only some of its categories.", { n: g.cats.length }) : T("{n} categories without a country in their name. OK: choose the ones to hide.", { n: g.cats.length }),
                run: function () { push(groupPage(g.id)); } };
        });
        if (!rows.length) rows.push({ label: T("No playlist yet"), desc: T("Add one in Settings.") });
        return { title: T("Countries and Categories"), icon: "eyeOff", desc: T("What you hide here disappears from Live TV, the guide, Movies, Series, Home and search. Your favorite channels stay."), rows: rows, rebuild: countriesPage };
    }
    function groupPage(id) {
        var g = D.offGroups().filter(function (x) { return x.id === id; })[0];
        if (!g) return countriesPage();
        var whole = (TV.pref("hiddenGroups") || []).indexOf(id) >= 0, rows = [], last = "";
        var KIND = { live: T("Live TV"), movie: T("Movies"), series: T("Series") };
        if (id) rows.push({ label: whole ? T("Show Everything from {name}", { name: g.name }) : T("Hide Everything from {name}", { name: g.name }), action: true,
            desc: whole ? T("All its categories come back.") : T("All its categories disappear, and the ones it adds later too."),
            run: function () {
                D.setGroupOff(id, !whole);
                TV.toast(whole ? T("“{name}” shown again", { name: g.name }) : T("“{name}” is hidden", { name: g.name }));
                replaceTop(groupPage(id));
            } });
        g.cats.forEach(function (c) {
            if (c.kind !== last) { last = c.kind; rows.push({ section: KIND[c.kind] || "" }); }
            rows.push({ label: (c.tag ? c.tag + " · " : "") + c.name, value: c.off ? T("Hidden") : T("Visible"),
                desc: (c.kind === "live" ? T("{n} channels.", { n: c.count }) : c.kind === "movie" ? T("{n} movies.", { n: c.count }) : T("{n} series.", { n: c.count })) + " " + T("OK: hide or show this category."),
                run: function () { D.setCatOff(c, !c.off); replaceTop(groupPage(id)); } });
        });
        return { title: g.name, icon: "eyeOff", desc: T("Hidden categories disappear from APL TV. Your favorite channels stay."), rows: rows, rebuild: function () { return groupPage(id); } };
    }
    function hiddenChansPage() {
        var rows = D.hiddenChanList().map(function (h) {
            return { label: h.t, value: new Date(h.at).toLocaleDateString(TV.locale), desc: T("OK: show this channel again."),
                run: function () { D.unhideChan(h.key); TV.toast(T("“{name}” is back", { name: h.t })); replaceTop(hiddenChansPage()); } };
        });
        if (!rows.length) rows.push({ label: T("No hidden channels"), desc: T("Hold OK on a channel, then choose Hide This Channel.") });
        return { title: T("Hidden Channels"), icon: "eyeOff", desc: T("Hidden channels leave your lists, the guide, Home and search. Your favorites and groups keep them. OK on one brings it back."), rows: rows, rebuild: hiddenChansPage };
    }
    function hiddenPage() {
        var rows = D.hiddenList().map(function (h) {
            return { label: h.t, value: h.kind === "series" ? T("Series") : T("Movie"), desc: T("OK: show this title again."),
                run: function () { D.unhide(h.key); TV.toast(T("“{name}” is back", { name: h.t })); replaceTop(hiddenPage()); } };
        });
        if (!rows.length) rows.push({ label: T("No hidden titles"), desc: T("Hold OK on a movie or a series, then choose Hide This Title.") });
        return { title: T("Hidden Titles"), icon: "eyeOff", desc: T("Hidden titles appear nowhere in APL TV. OK on one brings it back."), rows: rows, rebuild: hiddenPage };
    }

    function sourcePage(id) {
        var s = D.sources().filter(function (x) { return x.id === id; })[0];
        if (!s) return mainPage();
        var rows = [];
        /* Off: its channels, movies and series leave APL TV, its catalog stays saved and comes back as it was (#36) */
        rows.push({ label: T("Use This Playlist"), value: s.off ? T("Off") : T("On"),
            desc: T("Off: its channels, movies and series leave APL TV until you turn it on again. Nothing is deleted."),
            run: function () {
                var off = !s.off; s.off = off;
                D.updateSource(id, { off: off });
                if (s.type === "stremio" && TV.stremio) {
                    if (!off && TV.stremio.clearMisses) TV.stremio.clearMisses();
                    else if (TV.stremio.clearHas) TV.stremio.clearHas();
                }
                D.rebuild();
                if (!off && !D.catalogOf(id)) loadWithProgress(s, function () { replaceTop(sourcePage(id)); });
                else replaceTop(sourcePage(id));
            } });
        // how far a big portal has got in the background (#36): drawn again every 2 seconds while it loads
        var ld = D.loadingOf && D.loadingOf(id);
        if (ld) rows.push({ label: T("Loading in the Background"), value: ld.share ? Math.round(ld.share * 100) + " %" : "…", desc: ld.text || "" });
        rows.push({ label: T("Name"), value: s.name, acc: "chevron", run: function (row) {
            edit(row, { value: s.name, onDone: function (v) { if (v) { D.updateSource(id, { name: v }); D.rebuild(); } redraw(); } });
        } });
        if (s.type === "xtream") {
            rows.push({ label: T("Server"), value: s.server });
            rows.push({ label: T("Username"), value: s.user });
            rows.push({ label: T("Password"), value: "••••••••", secret: true });
            if (s.account && s.account.max) rows.push({ label: T("Screens at Once"), value: String(s.account.max) });
        } else if (s.type === "stalker") {
            rows.push({ label: T("Portal Address"), value: String(s.portal || "").replace(/^(https?:\/\/[^\/]+).*$/, "$1/…") });
            rows.push({ label: T("MAC Address"), value: s.mac || "" });
            // a MAG box's serial number and device IDs, for the portals that check them (issue #19)
            [["sn", T("Serial Number")], ["id1", T("Device ID 1")], ["id2", T("Device ID 2")]].forEach(function (k) {
                rows.push({ label: k[1], value: s[k[0]] || T("Not set"), acc: "chevron", desc: T("Only if your provider asks for it: the serial number and device IDs of the MAG box it registered."), run: function (row) {
                    edit(row, { value: s[k[0]] || "", onDone: function (v) {
                        var ch = {}; ch[k[0]] = String(v || "").trim(); s[k[0]] = ch[k[0]];
                        D.updateSource(id, ch);
                        loadWithProgress(s, function () { replaceTop(sourcePage(id)); });
                    } });
                } });
            });
        } else if (s.type === "jellyfin") {
            rows.push({ label: T("Server"), value: s.server });
            rows.push({ label: T("Username"), value: s.user });
            // changed on the server: typed again here, then signed in once with it (js/media.js stops trying by
            // itself after a refusal). Nothing typed (Back closes the keyboard and keeps the text, js/ui.js): a
            // password already set stays as it is, and no sign-in is sent. The page is built again after, so the
            // row and the source's state show what is now true
            rows.push({ label: T("Password"), value: s.pass ? "••••••••" : T("None"), secret: true, acc: "chevron", run: function (row) {
                edit(row, { value: "", secret: true, onCancel: function () { redraw(); }, onDone: function (v) {
                    if (!v && s.pass) { redraw(); return; }
                    s.pass = v; s.refused = false;
                    D.updateSource(id, { pass: v, refused: false });
                    loadWithProgress(s, function () { replaceTop(sourcePage(id)); });
                } });
            } });
        } else if (s.type === "plex") {
            rows.push({ label: T("Server"), value: s.name });
            rows.push({ label: T("Link the Screen Again"), icon: "link", acc: "chevron", desc: T("If Plex asks for it, or after you changed your Plex password."), run: function () { push(plexPage(s.id)); } });
        } else if (s.type === "stremio") {
            rows.push({ label: T("Account"), value: s.email || "Stremio" });
            rows.push({ label: T("How It Works"), icon: "info", acc: "chevron", desc: T("Stremio in APL TV, step by step: addons, their settings, versions, torrents."), run: function () { push(stremioGuidePage(id)); } });
            rows.push({ label: T("Your Addons"), value: String((s.addons || []).length), acc: "chevron", desc: T("See, set up, order or remove the addons of your Stremio account, without Stremio's app."), run: function () { push(addonsPage(id)); } });
            rows.push({ label: T("Add an Addon"), icon: "plus", acc: "chevron", desc: T("From Stremio's catalog in a press, or its link pasted from your phone."), run: function () { push(addAddonPage(id)); } });
            // torrents play only through a Stremio streaming server (Stremio's app on a computer of your network)
            // Samsung: the torrents play through Stremio's app (its engine), which APL TV opens in the background
            if (TV.TIZEN) rows.push(TV.stremio.stremioInstalled()
                ? { label: T("Torrent Engine"), value: T("Stremio on this TV"), desc: T("APL TV opens Stremio in the background when a torrent plays: nothing to do.") }
                : { label: T("Torrent Engine"), value: T("Not Installed"), desc: T("Install the Stremio app from the Samsung store: APL TV plays the torrents with its engine, and opens it in the background when needed.") });
            rows.push({ label: T("Streaming Server"), value: s.server || T("None"), acc: "chevron",
                desc: T("For the torrents: the address of Stremio's app on a computer of your network, like 192.168.1.20:11470. Direct links play without it."),
                run: function (row) { edit(row, { value: s.server || "", url: true, onDone: function (v) { v = String(v || "").trim(); s.server = v; D.updateSource(id, { server: v }); redraw(); } }); } });
            rows.push({ label: T("Link the Screen Again"), icon: "link", acc: "chevron", desc: T("If Stremio asks for it, or to use another Stremio account."), run: function () { push(stremioPage(s.id)); } });
        } else if (s.type === "free") {
            rows.push({ label: T("Where They Come From"), value: "Wikidata", desc: T("Every movie marked public domain on Wikidata (in the United States for most of them) whose video is on the Internet Archive or Wikimedia Commons. Rights differ from one country to another: check yours before showing a movie in public.") });
        } else rows.push({ label: T("Address"), value: s.url.replace(/^(https?:\/\/[^\/]+).*$/, "$1/…") });
        if (!ownLibrary(s)) rows.push({ label: T("TV Guide Address"), value: s.epg ? s.epg.replace(/^(https?:\/\/[^\/]+).*$/, "$1/…") : (s.type === "xtream" ? T("From the server") : T("From the playlist")), acc: "chevron",
            desc: T("An XMLTV address (.xml or .xml.gz), if your provider gives you one."),
            run: function (row) { edit(row, { value: s.epg || "", url: true, onDone: function (v) { D.updateSource(id, { epg: v }); D.rebuild(); TV.epg.loadAll(true); redraw(); } }); } });
        // the subscription's end, for every playlist that gives it (Xtream, Stalker), as OTT Navigator shows it (#36)
        if (s.account && s.account.exp) rows.push({ label: T("Subscription Ends"), value: new Date(s.account.exp).toLocaleDateString(TV.locale) });
        /* The name APL TV gives the provider's server (Reddit: a portal wanted a player's name). Empty: automatic, the
           TV's own, then the players' names if the server refuses it. Not for Stalker (a MAG box's name, always). */
        if (s.type === "xtream" || s.type === "m3u") rows.push({ label: T("User Agent"), value: s.ua || T("Automatic"), acc: "chevron",
            desc: T("The name APL TV gives your provider's server, for its lists and its streams. Empty: automatic (APL TV tries the names players use if the server refuses it)."),
            run: function (row) { edit(row, { value: s.ua || "", onDone: function (v) { v = String(v || "").trim().slice(0, 200); s.ua = v; D.updateSource(id, { ua: v }); redraw(); } }); } });
        rows.push({ label: fmtCount(s), desc: s.error || "" });
        rows.push({ label: T("Refresh Now"), icon: "refresh", run: function () {
            // asked for here: a Jellyfin or Emby server that refused the password gets one more try (even when the
            // refusal came in the background after this page was drawn)
            if (s.type === "jellyfin" || s.type === "stremio") { s.refused = false; D.updateSource(id, { refused: false }); }
            if (s.type === "stremio" && TV.stremio && TV.stremio.clearHas) TV.stremio.clearHas();
            loadWithProgress(s, function () { redraw(); });
        } });
        rows.push({ label: T("Delete This Playlist"), danger: true, run: function () {
            TV.alert({ title: T("Delete “{name}”?", { name: s.name }), message: T("Its channels, favorites and guide will be removed from APL TV."), buttons: [
                { label: T("Cancel") }, { label: T("Delete"), danger: true, run: function () { D.removeSource(id); pop(); } }] });
        } });
        var page = { title: s.name, icon: typeIcon(s), desc: typeLabel(s), rows: rows };
        if (ld) {
            var again = setTimeout(function () { if (pages[pages.length - 1] === page) replaceTop(sourcePage(id)); }, 2000);
            page.onLeave = function () { clearTimeout(again); };
        }
        return page;
    }

    function addPage() {
        return { title: T("Add a Playlist"), icon: "plus", desc: T("Scan the code with your phone to type or paste your playlist there, or use the remote."), rows: [
            { label: T("From Your Phone"), icon: "phone", acc: "chevron", desc: T("Recommended: scan a QR code, then type or paste your playlist on your phone."), run: function () { push(phonePage()); } },
            { label: T("With the Remote"), icon: "keyboard", acc: "chevron", desc: T("Type the address or your Xtream details with the screen's keyboard."), run: function () { push(formPage({ type: "xtream" })); } },
            { label: T("Your Media Server"), icon: "film", acc: "chevron", desc: T("Jellyfin, Emby, Plex or Stremio: the movies and series of your own server or account."), run: function () { push(mediaPage()); } },
            { label: T("Public Domain Movies"), icon: "film", acc: "chevron", desc: T("Hundreds of movies, shorts and cartoons free of rights, from the Internet Archive and Wikimedia Commons. One press."), run: addFree }
        ] };
    }
    /* The Public Domain Movies: nothing to type. Already there: its page. */
    function addFree() {
        var had = D.sources().filter(function (x) { return x.type === "free"; })[0];
        if (had) { push(sourcePage(had.id)); return; }
        addAndLoad({ type: "free" });
    }
    function mediaPage() {
        return { title: T("Your Media Server"), icon: "film", desc: T("Your own movies and series, from the server where you keep them. They play straight from it."), rows: [
            { label: "Jellyfin / Emby", icon: "film", acc: "chevron", desc: T("The server's address, your user name and your password."), run: function () { push(formPage({ type: "jellyfin" })); } },
            { label: "Plex", icon: "film", acc: "chevron", desc: T("A code appears on the screen: type it on plex.tv/link with your phone or computer."), run: function () { push(plexPage()); } },
            { label: "Stremio", icon: "film", acc: "chevron", desc: T("A code appears on the screen: type it on link.stremio.com. The catalogs and streams of your Stremio addons."), run: function () { push(stremioPage()); } }
        ] };
    }

    /* ---------- edit on the phone: a QR code, the phone's page (service.js), its changes applied here ---------- */
    var editTimer = null, editGen = 0;
    function editPhonePage() { return { title: T("Edit on Your Phone"), custom: drawEditPhone, onLeave: stopEditPhone, rows: [] }; }
    // also when the code had not come yet: its answer, coming later, then starts nothing
    function stopEditPhone() { editGen++; if (editTimer) { clearInterval(editTimer); editTimer = null; } TV.helper.editClose(); }
    function drawEditPhone() {
        var myEdit = ++editGen;
        root.innerHTML = "";
        var qr = el("div", "qr");
        var box = el("div", "qr__box", "<div style='width:400px;height:400px;display:flex;align-items:center;justify-content:center;color:#888;font-size:24px'>" + esc(T("Starting…")) + "</div>");
        var url = el("div", "qr__url"), pin = el("div", "qr__pin"), state = el("div", "qr__state");
        qr.appendChild(box); qr.appendChild(url); qr.appendChild(pin); qr.appendChild(state);
        var steps = el("div", "steps");
        steps.innerHTML =
            "<div class='step'><b>1</b><span>" + esc(T("Connect your phone to the same Wi-Fi as the screen.")) + "</span></div>" +
            "<div class='step'><b>2</b><span>" + esc(T("Open the camera and point it at the code. Tap the link that appears.")) + "</span></div>" +
            "<div class='step'><b>3</b><span>" + esc(T("Hide or move categories, make your groups, order your favorites, then tap Send to the TV. You can send as many times as you like.")) + "</span></div>";
        var back = el("div", "btn", esc(T("Done")));
        steps.appendChild(back);
        root.appendChild(qr); root.appendChild(steps);
        nav = new TV.Nav({ onSelect: function () { stopEditPhone(); pop(); } });
        nav.setTiles([back]);
        if (TV.shell.focusOn() !== "view") nav.blur();
        if (editTimer) { clearInterval(editTimer); editTimer = null; }
        TV.helper.editStart(D.editData()).then(function (s) {
            if (myEdit !== editGen) return;
            var link = s.urls && s.urls[0];
            if (!link) throw new Error(T("The screen is not on a network."));
            box.innerHTML = "";
            box.appendChild(TV.qr.canvas(link, 400));
            url.textContent = link.replace(/\?.*$/, "");
            pin.textContent = T("Code: {code}", { code: s.token });
            state.innerHTML = "<i></i>" + esc(T("Waiting for your phone…"));
            var busy = false;
            editTimer = setInterval(function () {
                if (busy) return;
                busy = true;
                TV.helper.editPending(s.token).then(function (r) {
                    busy = false;
                    if (r.expired) { stopEditPhone(); drawEditPhone(); return; }
                    if (!r.data) return;
                    if (D.applyPhoneEdit(r.data)) {
                        state.innerHTML = "<i></i>" + esc(T("Your changes are on the TV ({time})", { time: TV.hhmm(new Date()) }));
                        TV.toast(T("Your changes from the phone are on the TV"));
                    }
                }, function () { busy = false; });
            }, 1500);
        }).catch(function (e) {
            box.innerHTML = "<div style='width:400px;height:400px;display:flex;align-items:center;justify-content:center;text-align:center;color:#555;font-size:24px;padding:20px'>" +
                esc(e.old ? (TV.ANDROID ? T("Editing on the phone needs the new app package (.apk), installed once: the app updates itself, but not its package ({v}). With Downloader, code {code}.", { v: apkVersion() || T("older than 1.0.11"), code: "9141513" }) : T("Editing on the phone needs the new install once (APL Launcher Setup or the new package).")) :
                    T("The phone page could not start ({e}). Use the remote instead.", { e: e.message })) + "</div>";
        });
    }

    // AV Sync: a second each way, every 50 ms (issue #5: "up to 1000 each way, in 50 increments")
    function delaySteps() { var out = []; for (var n = -1000; n <= 1000; n += 50) out.push(n); return out; }
    function delayLabel(n) { return !n ? T("None") : (n > 0 ? "+" : "\u2212") + Math.abs(n) + " ms \u00B7 " + (n > 0 ? T("sound later") : T("sound earlier")); }
    // Android: the sound's delay given to the player at the start and at each change
    (function () {
        var A = global.APLAndroid;
        if (!TV.ANDROID || !A || !A.audioDelay) return;
        try { A.audioDelay(+TV.pref("audioDelay") || 0); } catch (e) {}
        TV.onPref(function (k, v) { if (k === "audioDelay") { try { A.audioDelay(+v || 0); } catch (e) {} } });
    })();
    // Android: the version of the package (.apk), which the automatic updates don't change; "" for a package before 1.0.15
    function apkVersion() { try { var A = global.APLAndroid; return A && A.version ? String(A.version() || "") : ""; } catch (e) { return ""; } }

    /* ---------- Playback Diagnostic Log (Android: Settings > About) ---------- */
    function collectDiagMeta() {
        var mask = (TV.crash && TV.crash.mask) ? TV.crash.mask : function (s) { return String(s || ""); };
        var runVer = (TV.updater && TV.updater.running && TV.updater.running()) || (global.TV_BUILD && global.TV_BUILD.version) || TV.VERSION;
        var dst = { rd: false, tb: false, scrapers: false };
        try {
            if (global.APLAndroid && global.APLAndroid.debridStatus) {
                dst = JSON.parse(global.APLAndroid.debridStatus() || "{}") || dst;
            }
        } catch (e) {}
        var settings = {
            jsVersion: runVer,
            apkVersion: apkVersion(),
            variant: global.TV_VARIANT || "official",
            vodPlayer: TV.IOS ? "KSPlayer" : TV.pref("vodPlayer") === "exo_sdr" ? "exo_sdr" : "media3",
            sdr4kMode: TV.pref("sdr4kMode") === "4k" ? "4k" : "layout",
            sdrColorMode: (TV.pref("sdrColorMode") === "p3" || TV.pref("sdrColorMode") === "bt2020") ? TV.pref("sdrColorMode") : "bt709",
            sdrScene: TV.pref("sdrScene") || "auto",
            sdrWhite: TV.pref("sdrWhite") || "75",
            sdrGamma: TV.pref("sdrGamma") || "22",
            sdrMid: TV.pref("sdrMid") || "0",
            sdrTiming: TV.pref("sdrTiming") || "off",
            sdrShadows: TV.pref("sdrShadows") || "0",
            sdrWinColorMode: TV.pref("sdrWinColorMode") === "wide" ? "wide" : "default",
            dvP7Mode: TV.pref("dvP7Mode") || "native",
            matchFrameRate: TV.pref("matchFrameRate") || "off",
            preferredQuality: TV.pref("preferredQuality") || "highest",
            pictureMode: TV.pref("pictureMode") || "fit",
            audioLang: TV.pref("audioLang") || "auto",
            audioLang2: TV.pref("audioLang2") || "none",
            subLang: TV.pref("subLang") || "auto",
            subLang2: TV.pref("subLang2") || "off",
            audioDelayMs: +TV.pref("audioDelay") || 0,
            displayMode: TV.pref("displayMode") || "auto",
            lightMode: TV.pref("lightMode") || "auto",
            smallDevice: !!TV.SMALL,
            lowRam: !!TV.LOW_RAM,
            ramMb: TV.RAM_MB || 0,
            canUhd: !!(TV.canUhd && TV.canUhd()),
            netSpeed: (TV.netSpeed && TV.netSpeed.label) ? TV.netSpeed.label() : "",
            realDebridConfigured: !!dst.rd,
            torBoxConfigured: !!dst.tb,
            jsonReads: TV.jsonReadStats ? TV.jsonReadStats() : "",
            builtInScrapers: !!dst.scrapers
        };
        var rawLogs = (TV.logs || []).slice(-200), jsLogs = [];
        for (var i = 0; i < rawLogs.length; i++) {
            jsLogs.push(mask(rawLogs[i]));
        }
        return { settings: settings, jsLogs: jsLogs };
    }
    function isMobileDiag() {
        return !!(TV.IOS || (document.body && document.body.classList.contains("is-mobile")));
    }
    function runDiagExport(opts) {
        try {
            // Older Android bridges ignore both flags and publish even a view-only request.
            if (opts && (opts.share || opts.viewOnly) && TV.ANDROID && !TV.IOS &&
                    global.TV_UPDATE && global.TV_UPDATE.cmp(apkVersion(), "1.5.0.76") < 0) {
                return { ok: false, error: "Update the Android app package first." };
            }
            var meta = collectDiagMeta();
            if (opts && opts.share) meta.share = true;
            if (opts && opts.viewOnly) meta.viewOnly = true;
            var raw = global.APLAndroid.exportDiagLog(JSON.stringify(meta));
            return JSON.parse(raw || "{}");
        } catch (e) {
            return { ok: false, error: e && e.message ? e.message : "export failed" };
        }
    }
    function showDiagQrAlert(res) {
        var link = res.urls && res.urls.length ? res.urls[0] : "";
        var kb = res.bytes ? (res.bytes / 1024).toFixed(1) + " KB" : "";
        var node = null;
        if (link && TV.qr && TV.qr.canvas) {
            node = el("div", "alert__qr");
            node.appendChild(TV.qr.canvas(link, 360));
            node.appendChild(el("div", "alert__qrurl", esc(link)));
        }
        var msg = link
            ? "Scan the QR code with your phone or open the link in any browser on the same Wi-Fi to view, copy, or download the .txt log (active 15 min).\n\n"
            : "Connect this device to Wi-Fi to get a browser download link.\n\n";
        if (res.path) msg += "Also saved on device: " + res.path + (kb ? " (" + kb + ")" : "");
        TV.alert({
            title: "Playback Diagnostic Log",
            message: msg,
            node: node,
            buttons: [{ label: T("OK") }]
        });
    }
    function shareDiagNow() {
        var res = runDiagExport({ share: true });
        if (!res || !res.ok) {
            TV.toast("Could not export log: " + (res && res.error ? res.error : "unknown error"), true);
            return;
        }
        if (res.sharePending || res.shared) return;
        if (res.urls && res.urls.length) showDiagQrAlert(res);
        else global.__auraShareFailed();
    }
    global.__auraShareFailed = function () {
        TV.toast("Sharing failed. Choose Download to share by QR code.", true);
        openDiagLogMenu();
    };
    function openDiagLogMenu() {
        var items = [];
        if (isMobileDiag()) {
            items.push({
                label: "Share Diagnostic Log",
                icon: "phone",
                run: shareDiagNow
            });
        }
        items.push(
            {
                label: "Download to Phone / PC (QR + Link)",
                icon: "phone",
                run: function () {
                    var res = runDiagExport();
                    if (!res || !res.ok) {
                        TV.toast("Could not export log: " + (res && res.error ? res.error : "unknown error"), true);
                        return;
                    }
                    showDiagQrAlert(res);
                }
            },
            {
                label: "View Recent Log on Screen",
                icon: "info",
                run: function () {
                    var res = runDiagExport({ viewOnly: true });
                    if (!res || !res.ok) {
                        TV.toast("Could not read log: " + (res && res.error ? res.error : "unknown error"), true);
                        return;
                    }
                    var lines = String(res.tail || "").split(/\r?\n/).slice(-16);
                    var pre = document.createElement("pre");
                    pre.className = "alert__report";
                    pre.textContent = lines.join("\n");
                    TV.alert({
                        title: "Recent Diagnostic Log",
                        node: pre,
                        buttons: [{ label: T("OK") }]
                    });
                }
            },
            {
                label: "Clear Diagnostic Log",
                danger: true,
                run: function () {
                    try { global.APLAndroid.clearVodLog(); } catch (e) {}
                    TV.toast("Diagnostic log cleared");
                }
            }
        );
        TV.menu("Playback Diagnostic Log", items);
    }

    /* ---------- Plex: a code on the screen, typed on plex.tv/link ---------- */
    var plexTimer = null;
    function plexPage(againId) {
        return { title: "Plex", custom: function () { drawPlex(againId); }, onLeave: stopPlex, rows: [] };
    }
    function stopPlex() { clearInterval(plexTimer); plexTimer = null; }
    function drawPlex(againId) {
        root.innerHTML = "";
        var qr = el("div", "qr");
        var box = el("div", "qr__box", "<div style='width:400px;height:400px;display:flex;align-items:center;justify-content:center;color:#888;font-size:24px'>" + esc(T("Starting…")) + "</div>");
        var url = el("div", "qr__url"), pin = el("div", "qr__pin qr__pin--big"), state = el("div", "qr__state");
        qr.appendChild(box); qr.appendChild(url); qr.appendChild(pin); qr.appendChild(state);
        var steps = el("div", "steps");
        steps.innerHTML =
            "<div class='step'><b>1</b><span>" + esc(T("On your phone or computer, go to plex.tv/link (or scan the code) and sign in to Plex.")) + "</span></div>" +
            "<div class='step'><b>2</b><span>" + esc(T("Type the code shown here.")) + "</span></div>" +
            "<div class='step'><b>3</b><span>" + esc(T("APL TV finds your Plex server and loads its movies and series.")) + "</span></div>";
        var back = el("div", "btn", esc(T("Cancel")));
        steps.appendChild(back);
        root.appendChild(qr); root.appendChild(steps);
        nav = new TV.Nav({ onSelect: function () { stopPlex(); pop(); } });
        nav.setTiles([back]);
        if (TV.shell.focusOn() !== "view") nav.blur();
        stopPlex();
        TV.media.plex.pin().then(function (p) {
            box.innerHTML = "";
            box.appendChild(TV.qr.canvas("https://plex.tv/link", 400));
            url.textContent = "plex.tv/link";
            pin.textContent = p.code;
            state.innerHTML = "<i></i>" + esc(T("Waiting for the code…"));
            var t0 = Date.now(), busy = false;
            plexTimer = setInterval(function () {
                if (busy) return;
                if (Date.now() - t0 > 14 * 60000) { stopPlex(); drawPlex(againId); return; }       // a code lasts 15 minutes
                busy = true;
                TV.media.plex.check(p).then(function (token) {
                    busy = false;
                    if (!token || !plexTimer) return;
                    stopPlex();
                    state.innerHTML = "<i></i>" + esc(T("Linked! Finding your server…"));
                    return TV.media.plex.servers(token).then(function (list) { plexChosen(list, token, againId, state); });
                }).catch(function (e) { busy = false; TV.log("plex: " + e.message); });
            }, 2000);
        }).catch(function (e) {
            box.innerHTML = "<div style='width:400px;height:400px;display:flex;align-items:center;justify-content:center;text-align:center;color:#555;font-size:24px;padding:20px'>" +
                esc(T("Plex does not answer right now ({e}).", { e: e.message })) + "</div>";
        });
    }
    function plexChosen(list, token, againId, state) {
        if (!list.length) { state.textContent = T("No Plex server on this account. Is Plex Media Server installed and signed in?"); return; }
        function use(sv) {
            var src = { type: "plex", name: sv.name, token: sv.token, uris: sv.uris, serverId: sv.id, plexToken: token, base: "" };
            if (againId) {
                D.updateSource(againId, { token: sv.token, uris: sv.uris, serverId: sv.id, plexToken: token, base: "" });
                var s = D.sources().filter(function (x) { return x.id === againId; })[0];
                pages = [mainPage()];
                loadWithProgress(s, function () { pages = [mainPage(), sourcePage(againId)]; redraw(); });
                return;
            }
            addAndLoad(src);
        }
        if (list.length === 1) { use(list[0]); return; }
        // several servers (yours, a friend's): you choose
        TV.menu(T("Which Plex Server?"), list.map(function (sv) { return { label: sv.name, icon: "film", run: function () { use(sv); } }; }));
    }

    /* ---------- Stremio: a code on the screen, typed on link.stremio.com ---------- */
    var stremioTimer = null;
    function stremioPage(againId) {
        return { title: "Stremio", custom: function () { drawStremio(againId); }, onLeave: stopStremio, rows: [] };
    }
    function stopStremio() { clearInterval(stremioTimer); stremioTimer = null; }
    function drawStremio(againId) {
        root.innerHTML = "";
        var qr = el("div", "qr");
        var box = el("div", "qr__box", "<div style='width:400px;height:400px;display:flex;align-items:center;justify-content:center;color:#888;font-size:24px'>" + esc(T("Starting…")) + "</div>");
        var url = el("div", "qr__url"), pin = el("div", "qr__pin qr__pin--big"), state = el("div", "qr__state");
        qr.appendChild(box); qr.appendChild(url); qr.appendChild(pin); qr.appendChild(state);
        var steps = el("div", "steps");
        steps.innerHTML =
            "<div class='step'><b>1</b><span>" + esc(T("On your phone or computer, scan the code or go to link.stremio.com, and sign in to Stremio.")) + "</span></div>" +
            "<div class='step'><b>2</b><span>" + esc(T("Type the code shown here, if it asks for it.")) + "</span></div>" +
            "<div class='step'><b>3</b><span>" + esc(T("APL TV loads the catalogs of your Stremio addons. A title plays from the streams they find.")) + "</span></div>" +
            (TV.TIZEN && !TV.stremio.stremioInstalled() ? "<div class='step'><b>4</b><span>" + esc(T("For the torrents, install the Stremio app from the Samsung store too: APL TV opens it in the background when needed.")) + "</span></div>" : "");
        var back = el("div", "btn", esc(T("Cancel")));
        steps.appendChild(back);
        root.appendChild(qr); root.appendChild(steps);
        nav = new TV.Nav({ onSelect: function () { stopStremio(); pop(); } });
        nav.setTiles([back]);
        if (TV.shell.focusOn() !== "view") nav.blur();
        stopStremio();
        TV.stremio.link.create().then(function (p) {
            box.innerHTML = "";
            box.appendChild(TV.qr.canvas(p.link, 400));
            url.textContent = "link.stremio.com";
            pin.textContent = p.code;
            state.innerHTML = "<i></i>" + esc(T("Waiting for the code…"));
            var t0 = Date.now(), busy = false;
            stremioTimer = setInterval(function () {
                if (busy) return;
                if (Date.now() - t0 > 9 * 60000) { stopStremio(); drawStremio(againId); return; }       // a fresh code before this one runs out
                busy = true;
                TV.stremio.link.read(p.code).then(function (key) {
                    busy = false;
                    if (!key || !stremioTimer) return;
                    stopStremio();
                    state.innerHTML = "<i></i>" + esc(T("Linked! Loading your addons…"));
                    return TV.stremio.user(key).then(function (u) {
                        var patch = { authKey: key, email: u.email || "", refused: false };
                        if (againId) {
                            D.updateSource(againId, patch);
                            var s = D.sources().filter(function (x) { return x.id === againId; })[0];
                            pages = [mainPage()];
                            loadWithProgress(s, function () { pages = [mainPage(), sourcePage(againId)]; redraw(); });
                            return;
                        }
                        patch.type = "stremio"; patch.name = "Stremio";
                        addAndLoad(patch);
                    });
                }).catch(function (e) { busy = false; TV.log("stremio link: " + e.message); });
            }, 2500);
        }).catch(function (e) {
            box.innerHTML = "<div style='width:400px;height:400px;display:flex;align-items:center;justify-content:center;text-align:center;color:#555;font-size:24px;padding:20px'>" +
                esc(e.message) + "</div>";
        });
    }


    /* ---------- Stremio: your addons, managed here ---------- */
    function stremioSrc(id) { return D.sources().filter(function (x) { return x.id === id; })[0] || D.sources().filter(function (x) { return x.type === "stremio"; })[0]; }
    /* After a change of addons: the streams follow at once, the catalogs are loaded again in the background */
    function addonsChanged(s, msg) {
        if (msg) TV.toast(msg, true);
        if (TV.stremio && TV.stremio.clearHas) TV.stremio.clearHas();
        D.loadSource(s, function () {}).then(function () { D.rebuild(); }, function (e) { TV.log("stremio reload: " + e.message); });
    }
    function addonFromPhone(id, url, state) {
        var s = stremioSrc(id);
        if (!s) { state.textContent = T("Link your Stremio account first: Add a Playlist › Your Media Server › Stremio."); return; }
        state.innerHTML = "<i></i>" + esc(T("Adding the addon…"));
        TV.stremio.install(s, url).then(function (r) {
            addonsChanged(s, r.replaced ? T("“{name}” is set up", { name: r.name }) : T("“{name}” is added to your Stremio account", { name: r.name }));
            pages = [mainPage(), sourcePage(s.id), addonsPage(s.id)];
            redraw(0);
        }, function (e) { state.textContent = e.message; });
    }
    function stremioGuidePage(id) {
        return { title: T("Stremio in APL TV"), custom: function () { drawGuide(id); }, rows: [] };
    }
    function drawGuide(id) {
        root.innerHTML = "";
        var steps = el("div", "steps steps--wide");
        [T("Addons do everything in Stremio: some give catalogs (what you see), others streams (what plays), others subtitles. APL TV uses the ones of your account, and Stremio's own app is not needed."),
         T("Add an addon from Stremio's catalog in a press, or paste its link from your phone (Add an Addon)."),
         T("Some addons ask for settings (languages, quality, your debrid service): APL TV shows a code that opens their settings page on your phone, then you paste the link it gives you."),
         T("The streams your addons find for a title are its versions: Play takes the best one in your language, Versions on its page lets you choose another."),
         T("Torrents play through the Stremio app's own engine: install Stremio on this TV, APL TV opens it in the background when one plays (a debrid service set in an addon works too)."),
         T("The order of your addons is the order of their streams: move up the ones you trust most.")
        ].forEach(function (t, i) { steps.appendChild(el("div", "step", "<b>" + (i + 1) + "</b><span>" + esc(t) + "</span>")); });
        var row = el("div", "steps__btns"), a = el("div", "btn", esc(T("Your Addons"))), b = el("div", "btn", esc(T("Add an Addon")));
        row.appendChild(a); row.appendChild(b); steps.appendChild(row);
        root.appendChild(steps);
        nav = new TV.Nav({ onSelect: function (i) { replaceTop(i === 0 ? addonsPage(id) : addAddonPage(id)); } });
        nav.setTiles([a, b]);
        if (TV.shell.focusOn() !== "view") nav.blur();
    }
    function addonsPage(id) {
        var s = stremioSrc(id), rows = [];
        if (!s) return mainPage();
        (s.addons || []).forEach(function (a, i) {
            rows.push({ label: a.m.name || a.url, value: TV.stremio.kinds(a.m).join(" · "), acc: "chevron", desc: a.m.description || "", run: function () { addonMenu(s, a, i); } });
        });
        rows.push({ label: T("Add an Addon"), icon: "plus", acc: "chevron", run: function () { push(addAddonPage(s.id)); } });
        return { title: T("Your Addons"), icon: "list", desc: T("The order is the order of their streams. OK on an addon: set it up, move it or remove it."), rows: rows };
    }
    function addonMenu(s, a, i) {
        var n = (s.addons || []).length, items = [];
        function act(p, msg) { p.then(function () { addonsChanged(s, msg); replaceTop(addonsPage(s.id)); }, function (e) { TV.toast(e.message, true); }); }
        if (a.m.configurable) items.push({ label: T("Set Up on Your Phone"), icon: "phone", run: function () { push(configurePage(s.id, a.url, a.m.name)); } });
        if (i > 0) items.push({ label: T("Move Up"), icon: "sort", run: function () { act(TV.stremio.move(s, a.url, -1)); } });
        if (i < n - 1) items.push({ label: T("Move Down"), icon: "sort", run: function () { act(TV.stremio.move(s, a.url, 1)); } });
        if (!a.locked) items.push({ label: T("Remove from Stremio"), icon: "trash", danger: true, run: function () {
            TV.alert({ title: T("Remove “{name}”?", { name: a.m.name }), message: T("It leaves your Stremio account, on every device. You can add it again later."), buttons: [
                { label: T("Cancel") }, { label: T("Remove"), danger: true, run: function () { act(TV.stremio.remove(s, a.url), T("“{name}” is removed", { name: a.m.name })); } }] });
        } });
        if (!items.length) { TV.toast(T("Stremio keeps this addon: it cannot be removed.")); return; }
        TV.menu(a.m.name, items);
    }
    /* Stremio's catalog of addons: the official ones, then the community's by what they give */
    function addAddonPage(id) {
        var s = stremioSrc(id), page = { title: T("Add an Addon"), icon: "plus", desc: T("Stremio's catalog, as its app shows it. An addon that needs settings opens them on your phone first."), rows: [
            { label: T("Paste a Link from Your Phone"), icon: "phone", acc: "chevron", desc: T("An addon's install link, or the address of its manifest (…/manifest.json)."), run: function () { push(phonePage(s && s.id)); } },
            { label: T("Loading…") }] };
        if (!s) return mainPage();
        TV.stremio.catalog().then(function (list) {
            if (pages[pages.length - 1] !== page) return;
            var mine = {}, rows = page.rows.slice(0, 1);
            (s.addons || []).forEach(function (a) { mine[a.url] = 1; });
            function add(a) {
                var need = a.m.behaviorHints && a.m.behaviorHints.configurationRequired;
                rows.push({ label: a.m.name, value: mine[a.url] ? T("Added") : TV.stremio.kinds(a.m).join(" · "), acc: "chevron", desc: String(a.m.description || "").slice(0, 200),
                    run: function () {
                        if (need || (mine[a.url] && TV.stremio.configurable(a.m))) { push(configurePage(s.id, a.url, a.m.name)); return; }
                        if (mine[a.url]) { TV.toast(T("“{name}” is already in your addons", { name: a.m.name })); return; }
                        TV.stremio.install(s, a.url + "/manifest.json").then(function (r) {
                            addonsChanged(s, T("“{name}” is added to your Stremio account", { name: r.name }));
                            replaceTop(addAddonPage(s.id));
                        }, function (e) { TV.toast(e.message, true); });
                    } });
            }
            var groups = [[T("Official"), list.filter(function (a) { return a.official; })],
                          [T("Catalogs"), list.filter(function (a) { return !a.official && /catalog/.test(JSON.stringify(a.m.resources || [])); })],
                          [T("Streams"), list.filter(function (a) { return !a.official && !/catalog/.test(JSON.stringify(a.m.resources || [])) && /stream/.test(JSON.stringify(a.m.resources || [])); })],
                          [T("Subtitles"), list.filter(function (a) { return !a.official && !/catalog|stream/.test(JSON.stringify(a.m.resources || [])) && /subtitles/.test(JSON.stringify(a.m.resources || [])); })]];
            groups.forEach(function (g) { if (!g[1].length) return; rows.push({ section: g[0] }); g[1].forEach(add); });
            page.rows = rows;
            replaceTop(page);
        }, function (e) {
            if (pages[pages.length - 1] !== page) return;
            page.rows = page.rows.slice(0, 1).concat([{ label: e.message }]);
            replaceTop(page);
        });
        return page;
    }
    /* An addon's settings page, opened on the phone; the link it gives is then pasted back here */
    function configurePage(id, url, name) {
        return { title: name, custom: function () { drawConfigure(id, url, name); }, rows: [] };
    }
    function drawConfigure(id, url, name) {
        root.innerHTML = "";
        var link = TV.stremio.configureUrl(url);
        var qr = el("div", "qr"), box = el("div", "qr__box"), u = el("div", "qr__url", esc(link.replace(/^https?:\/\//, "").replace(/^(.{40}).+$/, "$1…")));
        box.appendChild(TV.qr.canvas(link, 400));
        qr.appendChild(box); qr.appendChild(u);
        var steps = el("div", "steps");
        steps.innerHTML =
            "<div class='step'><b>1</b><span>" + esc(T("Scan the code with your phone: the settings page of “{name}” opens.", { name: name })) + "</span></div>" +
            "<div class='step'><b>2</b><span>" + esc(T("Choose your settings, then copy the addon's link it gives you (Copy Link, or hold Install).")) + "</span></div>" +
            "<div class='step'><b>3</b><span>" + esc(T("Then paste it here: Paste the Link, below.")) + "</span></div>";
        var go = el("div", "btn", esc(T("Paste the Link")));
        steps.appendChild(go);
        root.appendChild(qr); root.appendChild(steps);
        nav = new TV.Nav({ onSelect: function () { replaceTop(phonePage(id)); } });
        nav.setTiles([go]);
        if (TV.shell.focusOn() !== "view") nav.blur();
    }

    /* ---------- typing with the remote ---------- */
    function formPage(f) {
        var rows = [];
        rows.push({ label: T("Type"), value: f.type === "xtream" ? "Xtream" : f.type === "stalker" ? T("Stalker Portal (MAG)") : f.type === "jellyfin" ? "Jellyfin / Emby" : "M3U", acc: "chevron",
            desc: T("Xtream: server, username and password. M3U: one address. Stalker: the portal's address and a MAC address. Jellyfin and Emby: your server's address, user name and password."),
            run: function () { f.type = { xtream: "m3u", m3u: "stalker", stalker: "jellyfin", jellyfin: "xtream" }[f.type] || "xtream"; replaceTop(formPage(f)); } });
        function field(label, key, opts) {
            opts = opts || {};
            var shown = f[key] ? (opts.secret ? new Array(Math.min(f[key].length, 12) + 1).join("•") : f[key]) : T("Not set");
            rows.push({ label: label, value: shown, acc: "chevron", desc: opts.desc, run: function (row) {
                edit(row, { value: f[key] || "", secret: opts.secret, url: opts.url, onDone: function (v) { f[key] = v; replaceTop(formPage(f)); } });
            } });
        }
        if (f.type === "xtream") {
            field(T("Server"), "server", { url: true, desc: T("For example http://example.com:8080") });
            field(T("Username"), "user");
            field(T("Password"), "pass", { secret: true });
        } else if (f.type === "stalker") {
            field(T("Portal Address"), "portal", { url: true, desc: T("For example http://example.com:8080/c/") });
            field(T("MAC Address"), "mac", { desc: T("The one your provider registered, like 00:1A:79:12:34:56.") });
            var dev = T("Only if your provider asks for it: the serial number and device IDs of the MAG box it registered.");
            field(T("Serial Number (optional)"), "sn", { desc: dev });
            field(T("Device ID 1 (optional)"), "id1", { desc: dev });
            field(T("Device ID 2 (optional)"), "id2", { desc: dev });
        } else if (f.type === "jellyfin") {
            field(T("Server"), "server", { url: true, desc: T("Your server's address, for example http://192.168.1.20:8096") });
            field(T("Username"), "user");
            field(T("Password"), "pass", { secret: true, desc: T("Leave it empty if this user has none.") });
        } else field(T("Playlist Address"), "url", { url: true, desc: T("The address of your M3U playlist (http://…).") });
        field(T("Name (optional)"), "name");
        if (f.type !== "jellyfin") field(T("TV Guide Address (optional)"), "epg", { url: true, desc: T("An XMLTV address (.xml or .xml.gz), if your provider gives you one.") });
        rows.push({ label: T("Add"), action: true, run: function () { submit(f); } });
        return { title: T("With the Remote"), icon: "keyboard", desc: T("OK on a line opens the keyboard. Done to keep the text."), rows: rows, keep: true };
    }
    function submit(f) {
        var src = { type: f.type, name: f.name || "", epg: f.epg || "" };
        if (f.type === "xtream") {
            var fromUrl = D.xtreamFromUrl(f.server);
            if (fromUrl) { src.server = fromUrl.server; src.user = fromUrl.user; src.pass = fromUrl.pass; }
            else { src.server = f.server; src.user = f.user; src.pass = f.pass; }
            if (!src.server || !src.user || !src.pass) { TV.toast(T("Fill in the server, the username and the password.")); return; }
        } else if (f.type === "stalker") {
            src.portal = f.portal || ""; src.mac = f.mac || "";
            ["sn", "id1", "id2"].forEach(function (k) { if (String(f[k] || "").trim()) src[k] = String(f[k]).trim(); });
            if (!src.portal || !TV.stalker || !TV.stalker.normMac(src.mac)) { TV.toast(T("Fill in the portal's address and a MAC address like 00:1A:79:12:34:56.")); return; }
        } else if (f.type === "jellyfin") {
            src.server = f.server || ""; src.user = f.user || ""; src.pass = f.pass || ""; delete src.epg;
            if (!src.server || !src.user) { TV.toast(T("Fill in the server's address and your user name.")); return; }
        } else {
            src.url = f.url;
            if (!/^https?:\/\//i.test(src.url || "")) { TV.toast(T("The address must start with http:// or https://")); return; }
        }
        addAndLoad(src);
    }
    function addAndLoad(src) {
        var added = D.addSource(src);
        loadWithProgress(added, function (ok) {
            if (!ok) { pages = [mainPage(), sourcePage(added.id)]; if (setupFrom) setupFrom = 1; redraw(); return; }
            if (added.type === "stremio" && TV.stremio) {
                if (TV.stremio.clearMisses) TV.stremio.clearMisses();
                else if (TV.stremio.clearHas) TV.stremio.clearHas();
            }
            if (setupFrom) {
                // the first-run setup: back to its next step, Home filling in behind it
                backToSetup("iptv");
                TV.toast(T("“{name}” is ready", { name: added.name }), true);
                TV.epg.loadAll(true);
                return;
            }
            pages = [mainPage()];
            redraw();
            TV.toast(D.stillComing(added.id) ? T("“{name}” is ready. Its other movies and series keep coming in the background.", { name: added.name }) : T("“{name}” is ready", { name: added.name }), true);
            TV.epg.loadAll(true);
            TV.shell.go(global.TeluguModule ? "telugu" : "home");
        });
    }

    /* ---------- from the phone (QR code) ---------- */
    /* addonFor: a Stremio source's id; keyMode: "debrid" or "tmdb" for a dedicated key-entry screen on the phone */
    function phonePage(addonFor, keyMode) {
        var title = addonFor ? T("Paste an Addon's Link") : keyMode === "debrid" ? "Debrid API Keys (Phone)" : keyMode === "tmdb" ? "TMDB Key (Phone)" : keyMode === "subs" ? "Subtitle API Keys (Phone)" : T("From Your Phone");
        return { title: title, custom: function () { drawPhone(addonFor, keyMode); }, onLeave: stopPhone, rows: [] };
    }
    /* A TMDB key from the phone: checked with TMDB, then kept like one typed in Settings (not over APL Launcher Setup's) */
    function takeTmdbKey(v) {
        v = String(v || "").replace(/\s+/g, "");
        if (!v || TV.meta.keySource() === "setup") return Promise.resolve();
        return TV.meta.testKey(v).then(function (ok) {
            if (!ok) { TV.toast(T("TMDB did not accept this key.")); return; }
            TV.save("tmdbKey", v); TV.meta.setKey(v);
            if (TV.views && TV.views.home && TV.views.home.refresh) TV.views.home.refresh();
            TV.toast(T("TMDB key saved"));
        }, function () {});
    }
    function onTouch() { return !!(document.body && document.body.classList.contains("is-touch")); }
    /* The TMDB key typed on a phone, in the app's dialog; after(saved) */
    function tmdbPrompt(after) {
        keyPrompt({
            title: "TMDB API Key", message: "Paste your TMDB API key (v3 key or v4 Read Access Token). Get a free one at themoviedb.org › Settings › API.", placeholder: "TMDB API key",
            value: TV.meta && TV.meta.key ? TV.meta.key() : "",
            onSave: function (tv) {
                if (!tv) { if (after) after(false); return; }
                TV.toast("Checking API key…");
                takeTmdbKey(tv).then(function () { if (after) after(!!(TV.meta && TV.meta.key && TV.meta.key() === tv)); });
            }
        });
    }
    /* A key typed on this device in the app's own dialog (phones, tablets): a field the phone's keyboard types into,
       Save, Remove Key when one is set, Cancel. A tap outside the dialog or Back cancels; nothing is preselected to
       fire on a stray tap. */
    function keyPrompt(o) {
        return TV.fieldPrompt({ title: o.title, message: o.message, value: o.value, placeholder: o.placeholder, okLabel: "Save",
            extra: o.onRemove ? [{ label: "Remove Key", danger: true, run: o.onRemove }] : [],
            onSave: function (v) { o.onSave(String(v || "").replace(/\s+/g, "")); }, onCancel: o.onCancel });
    }
    /* One debrid key typed on this device: checked with the service, then kept (js/stremio.js auraCall) */
    function verifyDebridKey(service, name, raw) {
        var v = String(raw || "").replace(/\s+/g, "");
        if (!v) return Promise.resolve(false);
        var call = TV.stremio && TV.stremio.auraCall;
        if (!call || !global.APLAndroid.testDebridAsync) {
            global.APLAndroid.setDebridKeys(service === "rd" ? v : null, service === "tb" ? v : null);
            if (TV.stremio && TV.stremio.clearMisses) TV.stremio.clearMisses();
            else if (TV.stremio && TV.stremio.clearHas) TV.stremio.clearHas();
            TV.toast(name + " key saved");
            return Promise.resolve(true);
        }
        TV.toast("Checking " + name + " key…");
        return call(function (reqId) {
            global.APLAndroid.testDebridAsync(reqId, service, v);
        }, 15000).then(function (res) {
            if (!res || !res.ok) { TV.toast("Invalid " + name + " key."); return false; }
            global.APLAndroid.setDebridKeys(service === "rd" ? v : null, service === "tb" ? v : null);
            if (TV.stremio && TV.stremio.clearMisses) TV.stremio.clearMisses();
            else if (TV.stremio && TV.stremio.clearHas) TV.stremio.clearHas();
            TV.toast(name + " key saved");
            return true;
        }, function () {
            TV.toast("Could not verify " + name + " key.");
            return false;
        });
    }
    /* Real-Debrid or TorBox, on a phone: its key in the app's dialog; a wrong key opens the dialog again with it */
    function debridPrompt(service, name, connected, after, typed) {
        keyPrompt({
            title: name,
            message: "Paste your " + name + " API key. " + (service === "rd" ? "Find it at real-debrid.com/apitoken." : "Find it at torbox.app › Settings › API Key."),
            placeholder: name + " API key",
            value: typed || "",
            onSave: function (v) {
                if (!v) { if (after) after(); return; }
                verifyDebridKey(service, name, v).then(function (ok) {
                    if (ok) { if (after) after(true); }
                    else debridPrompt(service, name, connected, after, v);
                });
            },
            onRemove: connected ? function () {
                global.APLAndroid.setDebridKeys(service === "rd" ? "" : null, service === "tb" ? "" : null);
                if (TV.stremio && TV.stremio.clearHas) TV.stremio.clearHas();
                TV.toast("Key removed");
                if (after) after();
            } : null,
            onCancel: function () { if (after) after(); }
        });
    }
    /* Real-Debrid and TorBox side by side (a phone): tap one to type its key */
    function debridChooser(after) {
        var dst = { rd: false, tb: false };
        try { dst = JSON.parse(global.APLAndroid.debridStatus() || "{}") || dst; } catch (e) {}
        TV.menu("Service Provider", [
            { label: "Real-Debrid · " + (dst.rd ? "Connected" : "Not set"), run: function () { debridPrompt("rd", "Real-Debrid", !!dst.rd, after); } },
            { label: "TorBox · " + (dst.tb ? "Connected" : "Not set"), run: function () { debridPrompt("tb", "TorBox", !!dst.tb, after); } }
        ]);
    }
    function takeDebridKeys(rdKey, tbKey) {
        if (!TV.ANDROID || !global.APLAndroid || !global.APLAndroid.setDebridKeys) return Promise.resolve(false);
        var verifyAndSave = verifyDebridKey;
        var rdSent = !!String(rdKey || "").trim(), tbSent = !!String(tbKey || "").trim();
        return Promise.all([verifyAndSave("rd", "Real-Debrid", rdKey), verifyAndSave("tb", "TorBox", tbKey)]).then(function (rs) {
            return !!(rs && (rdSent || tbSent) && (!rdSent || rs[0]) && (!tbSent || rs[1]));
        });
    }
    var phoneGen = 0;
    function drawPhone(addonFor, keyMode) {
        var myPhone = ++phoneGen;
        root.innerHTML = "";
        var qr = el("div", "qr");
        var box = el("div", "qr__box", "<div style='width:400px;height:400px;display:flex;align-items:center;justify-content:center;color:#888;font-size:24px'>" + esc(T("Starting…")) + "</div>");
        var url = el("div", "qr__url"), pin = el("div", "qr__pin"), state = el("div", "qr__state");
        qr.appendChild(box); qr.appendChild(url); qr.appendChild(pin); qr.appendChild(state);
        var steps = el("div", "steps");
        var step3 = addonFor ? T("Choose M3U, paste the addon's link in the address field, then tap Send to the screen.")
            : keyMode === "debrid" ? "Paste your Real-Debrid and/or TorBox API key, then tap Send to the screen."
            : keyMode === "tmdb" ? "Paste your TMDB API key, then tap Send to the screen."
            : keyMode === "subs" ? "Paste your SubDL and/or SubSource API key, then tap Send to the screen."
            : T("Type or paste your Xtream details, your M3U link, or your Jellyfin, Emby or Plex server, then tap Send to the screen.");
        steps.innerHTML =
            "<div class='step'><b>1</b><span>" + esc(T("Connect your phone to the same Wi-Fi as the screen.")) + "</span></div>" +
            "<div class='step'><b>2</b><span>" + esc(T("Open the camera and point it at the code. Tap the link that appears.")) + "</span></div>" +
            "<div class='step'><b>3</b><span>" + esc(step3) + "</span></div>";
        var btnRow = el("div", "steps__btns");
        var tiles = [], handlers = [];
        if (keyMode === "tmdb" || keyMode === "debrid") {
            var localBtn = el("div", "btn btn--primary", esc("Enter on This Device"));
            btnRow.appendChild(localBtn);
            tiles.push(localBtn);
            handlers.push(function () {
                if (keyMode === "tmdb" && onTouch()) {
                    tmdbPrompt(function (ok) { if (ok) { stopPhone(); pop(); } });
                } else if (keyMode === "debrid" && onTouch()) {
                    debridChooser(function (ok) { if (ok) { stopPhone(); pop(); } });
                } else if (keyMode === "tmdb") {
                    TV.editText({ title: "TMDB API Key", value: TV.meta && TV.meta.key ? TV.meta.key() : "", placeholder: "TMDB API key",
                        onDone: function (v) {
                            v = String(v || "").replace(/\s+/g, "");
                            if (!v) return;
                            TV.toast("Checking API key\u2026");
                            takeTmdbKey(v).then(function () {
                                if (TV.meta && TV.meta.key && TV.meta.key() === v) { stopPhone(); pop(); }
                            });
                        } });
                } else if (keyMode === "debrid") {
                    debridChooser(function (ok) { if (ok) { stopPhone(); pop(); } });
                }
            });
        }
        var back = el("div", "btn", esc((addonFor || keyMode) ? T("Back") : onTouch() ? T("Enter IPTV Details") : T("Use the Remote Instead")));
        btnRow.appendChild(back);
        tiles.push(back);
        handlers.push(function () { stopPhone(); if (addonFor || keyMode) pop(); else replaceTop(formPage({ type: "xtream" })); });
        steps.appendChild(btnRow);
        root.appendChild(qr); root.appendChild(steps);
        nav = new TV.Nav({ onSelect: function (i) { if (handlers[i]) handlers[i](); } });
        nav.setTiles(tiles, 0);
        if (TV.shell.focusOn() !== "view") nav.blur();
        TV.helper.session().then(function (s) {
            // left already (Back while the code was coming): that code is closed, the page is not drawn over another
            if (myPhone !== phoneGen) { TV.helper.close(s.token); return; }
            phoneToken = s.token;
            var baseLink = s.urls && s.urls[0];
            if (!baseLink) throw new Error(T("The screen is not on a network."));
            var link = keyMode ? baseLink + (baseLink.indexOf("?") >= 0 ? "&" : "?") + "mode=" + encodeURIComponent(keyMode) : baseLink;
            if (s.pairingKey) link += "#" + s.pairingKey;
            box.innerHTML = "";
            box.appendChild(TV.qr.canvas(link, 400));
            url.textContent = baseLink.replace(/\?.*$/, "");
            pin.textContent = T("Code: {code}", { code: s.token });
            state.innerHTML = "<i></i>" + esc(T("Waiting for your phone…"));
            clearInterval(pollTimer);
            /* One question to the phone page at a time, and its answer only counts while this page and this code are
               still the ones shown: an answer that comes after Back (the code closed, so "expired") started a new code
               over the page left to (1.5.0.12 audit R3) */
            var asking = false, mine = function () { return myPhone === phoneGen && phoneToken === s.token; };
            pollTimer = setInterval(function () {
                if (asking || !mine()) return;
                asking = true;
                TV.helper.pending(s.token).then(function (r) {
                    asking = false;
                    if (!mine() || !r) return;
                    if (r.expired) { stopPhone(); drawPhone(addonFor, keyMode); return; }
                    if (!r.items || !r.items.length) return;
                    stopPhone();
                    var gotGen = phoneGen;              // stopPhone moved it on: still this page while it equals this
                    var it = r.items[r.items.length - 1];
                    // the TMDB / Debrid keys typed on the phone, with the playlist or alone
                    var keyJobs = [];
                    if (it.tmdb) keyJobs.push(takeTmdbKey(it.tmdb));
                    if (it.rdKey || it.tbKey) keyJobs.push(takeDebridKeys(it.rdKey, it.tbKey));
                    if (it.subdlKey) { TV.save("subdlKey", String(it.subdlKey).replace(/\s+/g, "")); TV.toast("SubDL key saved"); }
                    if (it.ssKey) { TV.save("subsourceKey", String(it.ssKey).replace(/\s+/g, "")); TV.toast("SubSource key saved"); }
                    if (it.type === "key") {
                        state.innerHTML = "<i></i>" + esc(T("Received! Loading…"));
                        Promise.all(keyJobs).then(function () {
                            if (gotGen !== phoneGen || !visible) return;
                            if (setupFrom && keyMode) backToSetup(keyMode);
                            else pop();
                        });
                        return;
                    }
                    // Plex from the phone: its code on the screen, to type on plex.tv/link
                    if (it.type === "plex") { replaceTop(plexPage()); return; }
                    if (it.type === "jellyfin") { delete it.epg; if (!it.user && !it.server) return; }
                    // a Stremio addon's link (asked for, or pasted as a playlist): added to your Stremio account
                    if (it.type === "m3u" && TV.stremio && (addonFor || TV.stremio.isAddonUrl(it.url))) { addonFromPhone(addonFor, it.url, state); return; }
                    state.innerHTML = "<i></i>" + esc(T("Received! Loading…"));
                    if (it.type === "xtream") {
                        var x = D.xtreamFromUrl(it.server);
                        if (x) { it.server = x.server; it.user = x.user; it.pass = x.pass; }
                    }
                    addAndLoad(it);
                }).catch(function () { asking = false; });
            }, 1500);
        }).catch(function (e) {
            box.innerHTML = "<div style='width:400px;height:400px;display:flex;align-items:center;justify-content:center;text-align:center;color:#555;font-size:24px;padding:20px'>" +
                esc(onTouch() ? T("Could not start QR setup. Enter details on this device.") : T("The phone page could not start ({e}). Use the remote instead.", { e: e.message })) + "</div>";
        });
    }
    var phoneToken = "";
    function stopPhone() { phoneGen++; clearInterval(pollTimer); pollTimer = null; TV.helper.close(phoneToken); phoneToken = ""; }

    /* ---------- loading, with progress ---------- */
    function loadWithProgress(src, done) {
        var rootA = TV.$("alert");
        rootA.innerHTML = "";
        var box = el("div", "alert__box");
        box.innerHTML = "<div class='osd__spin' style='margin:0 auto 40px'></div><h2 class='alert__title'>" + esc(src.name) + "</h2><p class='alert__msg'></p>";
        rootA.appendChild(box);
        rootA.classList.add("is-open");
        var blocker = { key: function () {} };
        TV.pushNav(blocker);
        var msg = box.querySelector(".alert__msg");
        D.loadSource(src, function (m) { msg.textContent = m; }, true).then(function () {
            rootA.classList.remove("is-open"); TV.popNav(blocker);
            D.rebuild();
            done(true);
        }, function (e) {
            rootA.classList.remove("is-open"); TV.popNav(blocker);
            TV.alert({ title: T("Could not load “{name}”", { name: src.name }), message: e.message + "\n\n" + T("Check the address and your details, then try again.") });
            done(false);
        });
    }
    function refreshAll() {
        var list = D.sources();
        if (!list.length) return;
        var i = 0;
        (function next() {
            if (i >= list.length) { TV.epg.loadAll(true); redraw(); return; }
            loadWithProgress(list[i++], next);
        })();
    }

    /* ---------- drawing ---------- */
    function edit(row, o) {
        var r = row._el;
        r.classList.add("is-editing");
        var v = r.querySelector(".srow__value");
        var lab = r.querySelector(".srow__label");
        TV.editText({ value: o.value, secret: o.secret, url: o.url, title: o.title || (lab ? lab.textContent : ""), message: o.message,
            onInput: function (t) { if (v) v.textContent = o.secret ? new Array(Math.min(t.length, 12) + 1).join("•") : t; },
            onDone: function (t) { r.classList.remove("is-editing"); o.onDone(t); },
            onCancel: function () { r.classList.remove("is-editing"); if (o.onCancel) o.onCancel(); } });
    }
    function push(p) { var cur = pages[pages.length - 1]; if (cur && cur.onLeave) cur.onLeave(); pages.push(p); redraw(0); }
    function pop() {
        if (pages.length === 2 && pages[1].profileSetup) { finishProfile(); return; }
        if (setupFrom && pages.length <= setupFrom + 1) { backToSetup(); return; }
        var cur = pages.pop(); if (cur && cur.onLeave) cur.onLeave();
        if (!pages.length) pages = [mainPage()];
        // pages below are rebuilt (counts, names may have changed)
        // the place in each kept (#48: back from a country's categories, Countries and Categories started again at the top)
        pages = pages.map(function (pg) { if (!pg.rebuild) return pg; var n = pg.rebuild(); n._index = pg._index; return n; });
        var i0 = pages[0]._index;
        pages[0] = mainPage(); pages[0]._index = i0;
        redraw(pages[pages.length - 1]._index || 0);
    }
    function backToSetup(what) {
        var cur = pages[pages.length - 1]; if (cur && cur.onLeave) cur.onLeave();
        setupFrom = 0;
        pages = [mainPage()];
        if (TV.firstRun) TV.firstRun.resume(what);
    }
    function replaceTop(p) { var idx = nav ? nav.index : 0; pages[pages.length - 1] = p; redraw(idx); }
    function renderTwoPane(p, index, keepRow) {
        var cats = p.cats || [];
        catIdx = TV.clamp(catIdx, 0, Math.max(0, cats.length - 1));
        var curCat = cats[catIdx] || { label: "", icon: "gear", desc: "", rows: [] };
        var wasRows = listEl && listEl._sRows, wasCat = listEl && listEl._sCatId;
        var wasLabel = keepRow !== undefined ? keepRow
            : (typeof index !== "number" && nav && wasRows && wasRows[nav.index] && wasCat === curCat.id ? wasRows[nav.index].label : null);
        root.innerHTML = "";
        root.classList.add("is-twopane");
        var wrap = el("div", "set2" + (mobileDrill ? " is-drill" : ""));
        var left = el("div", "set2__left");
        var catsBox = el("div", "set2__cats");
        catEls = []; catIds = [];
        cats.forEach(function (c, i) {
            var b = el("div", "set2__cat" + (i === catIdx ? " is-current" : ""));
            b.innerHTML = (c.icon ? TV.icon(c.icon, 26) : "") +
                "<span class='set2__catinfo'><span class='set2__catlbl'>" + esc(c.label) + "</span>" +
                (c.desc ? "<span class='set2__catsub'>" + esc(c.desc) + "</span>" : "") + "</span>" +
                (c.badge ? "<i class='set2__dot'></i>" : "") +
                "<span class='set2__chev'>" + TV.icon("chevron", 24) + "</span>";
            b._catIdx = i;
            b._catRun = (function (idx) {
                return function () {
                    if (TV.shell && TV.shell.focusOn && TV.shell.focusOn() !== "view") TV.shell.go("settings", true);
                    catIdx = idx;
                    pane = onTouch() ? "right" : "left";
                    mobileDrill = true;
                    redraw(0);
                };
            })(i);
            catsBox.appendChild(b);
            catEls.push(b); catIds.push(c.id);
        });
        catDescEl = el("div", "set2__desc");
        left.appendChild(catsBox);
        left.appendChild(catDescEl);
        var right = el("div", "set2__right");
        rightHeadEl = el("div", "set2__head",
            "<span class='set2__back'>\u2039</span>" +
            (curCat.icon ? TV.icon(curCat.icon, 30) : "") +
            "<span>" + esc(curCat.label) + "</span>");
        rightHeadEl._backRun = function () {
            mobileDrill = false;
            pane = "left";
            redraw(0);
        };
        listWrap = el("div", "sheet__listwrap set2__listwrap");
        listEl = el("div", "sheet__list");
        listWrap.appendChild(listEl);
        right.appendChild(rightHeadEl);
        right.appendChild(listWrap);
        wrap.appendChild(left);
        wrap.appendChild(right);
        root.appendChild(wrap);
        heroDesc = catDescEl;
        var tiles = [], rows = [];
        (curCat.rows || []).forEach(function (r) {
            if (r.section) { listEl.appendChild(el("div", "srow__section", esc(r.section))); return; }
            var e = el("div", "srow" + (r.danger ? " srow--danger" : "") + (r.action ? " srow--action" : ""));
            e.innerHTML = "<span class='srow__label'>" + (r.icon ? TV.icon(r.icon, 28) : "") + "<span>" + esc(r.label) + "</span></span>" +
                (r.value !== undefined ? "<span class='srow__value" + (r.secret ? " is-secret" : "") + "'>" + esc(r.value) + "</span>" : "") +
                (r.acc === "chevron" ? "<span class='srow__acc'>" + TV.icon("chevron", 24) + "</span>" : "");
            r._el = e;
            e._srowIdx = rows.length;
            e._srowRun = (function (rowObj) { return function () { pane = "right"; paintTwoPaneFocus(); if (rowObj.run) rowObj.run(rowObj); }; })(r);
            listEl.appendChild(e);
            tiles.push(e); rows.push(r);
        });
        nav = new TV.Nav({
            onFocus: function (i, t) {
                var r = rows[i];
                catDescEl.textContent = (r && r.desc) || curCat.desc || p.desc || "";
                p._index = i;
                var y = t.offsetTop - 220;
                listEl.style.transform = "translateY(" + (-Math.max(0, y)) + "px)";
            },
            onSelect: function (i) { var r = rows[i]; if (r && r.run) r.run(r); }
        });
        listEl._sNav = nav;
        listEl._sPage = p;
        listEl._sRows = rows;
        listEl._sCatId = curCat.id;
        listEl._sDesc = catDescEl;
        var keep = typeof index === "number" ? index : (wasCat === curCat.id && nav ? (p._index || 0) : 0);
        if (wasLabel != null) {
            var best = -1;
            rows.forEach(function (r, i) { if (r.label === wasLabel && (best < 0 || Math.abs(i - keep) < Math.abs(best - keep))) best = i; });
            if (best >= 0) keep = best;
        }
        nav.setTiles(tiles, Math.min(keep, Math.max(0, tiles.length - 1)));
        paintTwoPaneFocus();
    }
    function paintTwoPaneFocus() {
        var inView = visible && TV.shell && TV.shell.focusOn && TV.shell.focusOn() === "view";
        var p = pages[pages.length - 1];
        if (!p || !p.twoPane) return;
        for (var i = 0; i < catEls.length; i++) {
            catEls[i].classList.toggle("is-current", i === catIdx);
            catEls[i].classList.toggle("is-focused", inView && pane === "left" && i === catIdx);
        }
        if (nav) {
            if (inView && pane === "right") nav.refocus();
            else nav.blur();
        }
        if (pane === "left" && catDescEl) {
            var c = p.cats && p.cats[catIdx];
            catDescEl.textContent = (c && c.desc) || p.desc || "";
        }
    }
    function redraw(index, keepRow) {
        if (!root) build();
        var wasPage = listEl && listEl._sPage, wasRow = keepRow !== undefined ? keepRow
            : (typeof index !== "number" && nav && listEl && listEl._sRows && listEl._sRows[nav.index] ? listEl._sRows[nav.index].label : null);
        var p = pages[pages.length - 1];
        if (p.title === T("Settings")) { p = pages[pages.length - 1] = mainPage(); }
        else if (p.rebuild && !p.custom) { var idx0 = p._index; p = pages[pages.length - 1] = p.rebuild(); p._index = idx0; }
        if (p.custom) { root.classList.remove("is-twopane"); p.custom(); return; }
        if (p.twoPane) { renderTwoPane(p, index, keepRow); return; }
        root.classList.remove("is-twopane");
        if (!heroIcon || !heroIcon.parentNode || !listWrap || !listWrap.parentNode || !root.querySelector(".sheet__hero")) build();
        var keep = typeof index === "number" ? index : (nav ? nav.index : 0);
        heroIcon.innerHTML = p.preview ? p.preview() : TV.icon(p.icon || "gear", 190);
        listEl.innerHTML = "";
        var tiles = [], rows = [];
        p.rows.forEach(function (r) {
            if (r.section) { listEl.appendChild(el("div", "srow__section", esc(r.section))); return; }
            var e = el("div", "srow" + (r.danger ? " srow--danger" : "") + (r.action ? " srow--action" : ""));
            e.innerHTML = "<span class='srow__label'>" + (r.icon ? TV.icon(r.icon, 28) : "") + "<span>" + esc(r.label) + "</span></span>" +
                (r.value !== undefined ? "<span class='srow__value" + (r.secret ? " is-secret" : "") + "'>" + esc(r.value) + "</span>" : "") +
                (r.acc === "chevron" ? "<span class='srow__acc'>" + TV.icon("chevron", 24) + "</span>" : "");
            r._el = e;
            e._srowIdx = rows.length;
            e._srowRun = (function (rowObj) { return function () { if (rowObj.run) rowObj.run(rowObj); }; })(r);
            listEl.appendChild(e);
            tiles.push(e); rows.push(r);
        });
        nav = new TV.Nav({
            onFocus: function (i, t) {
                var r = rows[i];
                heroDesc.textContent = (r && r.desc) || p.desc || "";
                p._index = i;
                var y = t.offsetTop - 300;
                listEl.style.transform = "translateY(" + (-Math.max(0, y)) + "px)";
            },
            onSelect: function (i) { var r = rows[i]; if (r.run) r.run(r); }
        });
        listEl._sNav = nav;
        listEl._sPage = p;
        listEl._sRows = rows;
        listEl._sDesc = heroDesc;
        if (wasRow != null && wasPage && wasPage.title === p.title) { var best = -1; rows.forEach(function (r, i) { if (r.label === wasRow && (best < 0 || Math.abs(i - keep) < Math.abs(best - keep))) best = i; }); if (best >= 0) keep = best; }
        nav.setTiles(tiles, Math.min(keep, tiles.length - 1));
        if (TV.shell.focusOn() !== "view" || !visible) nav.blur();
        if (!tiles.length) heroDesc.textContent = p.desc || "";
    }
    function applyMotion() { document.body.classList.toggle("reduce-motion", !TV.pref("motion")); }
    applyMotion();

    var view = {
        show: function () {
            if (!root) build();
            visible = true;
            TV.bg("", "dark");
            if (!pages.length) pages = [mainPage()];
            if (pages.length === 1 && document.body && document.body.classList.contains("is-portrait")) {
                mobileDrill = false;
                pane = "left";
            }
            redraw();
        },
        hide: function () { visible = false; var p = pages[pages.length - 1]; if (p && p.onLeave) p.onLeave(); if (p && p.custom) pages.pop(); if (pages[1] && pages[1].profileSetup) pages = []; TV.$("bg").classList.remove("is-dark"); },
        enter: function () {
            var p = pages[pages.length - 1];
            if (p && p.twoPane) { paintTwoPaneFocus(); return; }
            if (nav) nav.refocus();
        },
        blur: function () {
            var p = pages[pages.length - 1];
            if (p && p.twoPane) { paintTwoPaneFocus(); return; }
            if (nav) nav.blur();
        },
        key: function (code) {
            var K = TV.KEY, p = pages[pages.length - 1];
            if (p && p.twoPane) {
                var nCats = (p.cats && p.cats.length) || 0;
                if (pane === "left") {
                    if (code === K.UP) {
                        if (catIdx <= 0) return false;
                        catIdx--; TV.sound.tick(); redraw(0); return true;
                    }
                    if (code === K.DOWN) {
                        if (catIdx >= nCats - 1) { TV.sound.edge(); return true; }
                        catIdx++; TV.sound.tick(); redraw(0); return true;
                    }
                    if (code === K.RIGHT) {
                        if (nav && nav.tiles.length) { pane = "right"; TV.sound.tick(); paintTwoPaneFocus(); }
                        else TV.sound.edge();
                        return true;
                    }
                    if (code === K.LEFT) { TV.sound.edge(); return true; }
                    return true;
                }
                if (code === K.LEFT) { pane = "left"; TV.sound.tick(); paintTwoPaneFocus(); return true; }
                if (code === K.RIGHT) { TV.sound.edge(); return true; }
                if (code === K.UP && (!nav || nav.neighbour("up") === -1)) return false;
                if (nav) nav.key(code);
                return true;
            }
            if (!nav) return false;
            if (code === K.UP && nav.neighbour("up") === -1) return false;
            if (code === K.LEFT || code === K.RIGHT) { TV.sound.edge(); return true; }
            nav.key(code);
            return true;
        },
        ok: function () {
            var p = pages[pages.length - 1];
            if (p && p.twoPane && pane === "left") {
                if (nav && nav.tiles.length) { pane = "right"; TV.sound.tick(); paintTwoPaneFocus(); }
                return;
            }
            if (nav) nav.ok();
        },
        backHandled: function () {
            if (pages.length > 1) { pop(); return true; }
            var p = pages[pages.length - 1];
            if (p && p.twoPane && mobileDrill && document.body && document.body.classList.contains("is-portrait")) {
                mobileDrill = false;
                pane = "left";
                redraw(0);
                return true;
            }
            if (p && p.twoPane && pane === "right") { pane = "left"; paintTwoPaneFocus(); return true; }
            return false;
        },
        openPage: function (name) {
            pages = [mainPage(), addPage()];
            if (name === "phone") pages.push(phonePage());
            if (name === "remote") pages.push(formPage({ type: "xtream" }));
            if (name === "media" || name === "plex" || name === "jellyfin" || name === "stremio") pages.push(mediaPage());
            if (name === "plex") pages.push(plexPage());
            if (name === "stremio") pages.push(stremioPage());
            if (name === "jellyfin") pages.push(formPage({ type: "jellyfin" }));
        }
    };

    /* ---------- the first start: how APL TV shows your playlist ----------
       Asked once (also for those who update). The three choices are also in Settings > Playback. Leaving the
       page (Back) or "Keep My Playlist As It Is": everything off, the playlist exactly as the provider made it. */
    TV.playlistSetup = function (done) {
        var opts = [
            { key: "tidyCats", label: T("Sort the Categories"), desc: T("Your screen's language first, adult ones last."), on: true },
            { key: "tidyNames", label: T("Tidy the Names"), desc: T("Country and quality tags (FR|, FHD, 4K…) taken out."), on: true },
            { key: "mergeQuality", label: T("Group HD, FHD and 4K"), desc: T("One card per channel, the best quality first."), on: true }
        ];
        var root = TV.$("alert");
        root.innerHTML = "";
        var box = el("div", "alert__box setup");
        box.appendChild(el("h2", "alert__title", esc(T("How should APL TV show your playlist?"))));
        box.appendChild(el("p", "alert__msg", esc(T("APL TV can tidy your playlist for you, or keep it exactly as your provider made it. You can change this later in Settings."))));
        var list = el("div", "setup__list"), tiles = [];
        opts.forEach(function (o) {
            var r = el("div", "setup__row");
            function paint() { r.innerHTML = "<span class='setup__txt'><b>" + esc(o.label) + "</b><small>" + esc(o.desc) + "</small></span><em>" + esc(o.on ? T("Yes") : T("No")) + "</em>"; }
            paint();
            r._toggle = function () { o.on = !o.on; paint(); TV.sound.tick(); };
            list.appendChild(r); tiles.push(r);
        });
        box.appendChild(list);
        var btns = el("div", "alert__buttons"), ok = el("div", "alert__btn", esc(T("Continue"))), keep = el("div", "alert__btn", esc(T("Keep My Playlist As It Is")));
        btns.appendChild(ok); btns.appendChild(keep);
        box.appendChild(btns);
        tiles.push(ok, keep);
        root.appendChild(box);
        root.classList.add("is-open");
        var nav;
        function finish(apply) {
            root.classList.remove("is-open");
            TV.popNav(nav);
            opts.forEach(function (o) { TV.setPref(o.key, apply ? o.on : false); });
            TV.setPref("setupDone", 1);
            TV.log("playlist setup: " + opts.map(function (o) { return o.key + "=" + (apply ? o.on : false); }).join(" "));
            D.rebuild();
            if (done) done();
        }
        nav = new TV.Nav({ onSelect: function (i) { if (i < opts.length) { tiles[i]._toggle(); return; } finish(i === opts.length); }, onBack: function () { finish(false); } });
        TV.pushNav(nav);
        nav.setTiles(tiles, opts.length);                   // on Continue
    };

    TV.views = TV.views || {};
    TV.views.settings = view;
    TV.settings = TV.settings || {};
    TV.settings.openSources = function () {
        if (TV.profiles && TV.profiles.settingsLocked()) { TV.profiles.unlock(TV.settings.openSources); return; }
        var cur = pages[pages.length - 1];
        if (cur && cur.onLeave) cur.onLeave();
        pages = [mainPage()];
        TV.shell.go("settings", true);
    };
    TV.settings.openHomeConfig = function () {
        if (!TV.homeConfig) return;
        if (TV.profiles && TV.profiles.settingsLocked()) { TV.profiles.unlock(TV.settings.openHomeConfig); return; }
        var cur = pages[pages.length - 1];
        if (cur && cur.onLeave) cur.onLeave();
        pages = [mainPage()];
        TV.shell.go("settings", true);
        push(homeConfigPage());
    };
    TV.settings.openProfiles = function () {
        // a Kids profile with a parent PIN: the page opens once Settings is unlocked
        if (TV.profiles.settingsLocked()) { TV.profiles.unlock(TV.settings.openProfiles); return; }
        var cur = pages[pages.length - 1];
        if (cur && cur.onLeave) cur.onLeave();
        pages = [mainPage()];
        TV.shell.go("settings", true);
        push(profilesPage());
    };
    TV.settings.openTmdb = function () {
        // a phone: the key typed here (no QR code to scan with the same phone)
        if (onTouch() && TV.meta.keySource() !== "setup") { tmdbPrompt(function () { if (visible) redraw(); }); return; }
        var cur = pages[pages.length - 1];
        if (cur && cur.onLeave) cur.onLeave();
        pages = [mainPage()];
        TV.shell.go("settings", true);
        push(phonePage(null, "tmdb"));
    };
    TV.settings.openDebrid = function () {
        // a phone: Real-Debrid and TorBox to tap, each key typed here (no QR code to scan with the same phone)
        if (onTouch() && TV.ANDROID && global.APLAndroid && global.APLAndroid.debridStatus) { debridChooser(function () { if (visible) redraw(); }); return; }
        var cur = pages[pages.length - 1];
        if (cur && cur.onLeave) cur.onLeave();
        pages = [mainPage()];
        TV.shell.go("settings", true);
        push(phonePage(null, "debrid"));
    };
    TV.settings.openAddPlaylist = function () {
        var cur = pages[pages.length - 1];
        if (cur && cur.onLeave) cur.onLeave();
        pages = [mainPage()];
        TV.shell.go("settings", true);
        push(addPage());
    };
    /* The first-run setup (js/firstrun.js) opens these pages; Back from them returns to it */
    TV.settings.openForSetup = function (which) {
        var cur = pages[pages.length - 1];
        if (cur && cur.onLeave) cur.onLeave();
        var p = which === "home" ? homeConfigPage() : which === "phone" ? phonePage()
            : which === "debrid" || which === "tmdb" ? phonePage(null, which)
            : which === "remote" ? formPage({ type: "xtream" }) : mediaPage();
        pages = [mainPage(), p];
        setupFrom = 1;
        if (TV.shell.current() === "settings") { TV.shell.go("settings", true); redraw(0); }
        else TV.shell.go("settings", true);
    };
    TV.settings.inSetup = function () { return !!setupFrom; };
    /* an update check ended (js/updater.js): Settings' main page, if open, shows its Updates part again, the focus on
       the same row (the Install row comes below Check for Updates) */
    TV.settings.updatesChanged = function () {
        var p = pages[pages.length - 1];
        if (!visible || !p || p.title !== T("Settings") || !listEl) return;
        var rows = listEl._sRows || [], r = nav && rows[nav.index];
        redraw(nav ? nav.index : 0, r ? r.label : null);
    };
    TV.settings.openUpdates = function () {
        var cur = pages[pages.length - 1];
        if (cur && cur.onLeave) cur.onLeave();
        pages = [mainPage()];
        catIdx = 6; pane = "right"; mobileDrill = true;
        TV.shell.go("settings", true);
        redraw(0);
    };
    TV.settings.keys = {
        onTouch: onTouch, tmdbPrompt: tmdbPrompt, debridPrompt: debridPrompt, verifyDebridKey: verifyDebridKey,
        takeTmdbKey: takeTmdbKey, takeDebridKeys: takeDebridKeys,
        debridOk: function () { return !!(TV.ANDROID && global.APLAndroid && global.APLAndroid.setDebridKeys && global.APLAndroid.debridStatus); },
        debridStatus: function () { var d = { rd: false, tb: false }; try { d = JSON.parse(global.APLAndroid.debridStatus() || "{}") || d; } catch (e) {} return d; }
    };
    TV.setup = {
        phone: function () { view.openPage("phone"); TV.shell.go("settings", true); },
        remote: function () { view.openPage("remote"); TV.shell.go("settings", true); },
        media: function (which) { view.openPage(which || "media"); TV.shell.go("settings", true); }
    };
})(window);
