/* ============================================================
   osd.js: full screen, Apple TV style.
   Live: a glass bar with the channel, its programme, the time left and
   the next one. ▲▼ (or CH+ CH-) zap, OK shows the channel list over the
   picture, Back goes back. ⏮ / PRE-CH: the previous channel. With the
   bar shown, ▶ goes to the Subtitles and Audio buttons.
   Movies and episodes: the title at the bottom left, the timeline, the
   Subtitles and Audio buttons above it on the right (▲), Previous and
   Next episode under it (▼). ◀ ▶ on the timeline: the picture pauses and
   a cursor moves (10 s a press, faster when held); it jumps there when
   you stop, or at once with OK; Back cancels. 0-9 jump to 0-90 %.
   Subtitles: the video's own, or OpenSubtitles (never chosen by itself),
   with a delay you set while watching. Near the end of an episode, the
   next one is offered (the series' picture, no spoiler); it only starts
   by itself if you turned that on.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, el = TV.el, esc = TV.esc, T = TV.t, D = TV.data, K = TV.KEY;
    var root, shade, bar, list, listClip, clock, numBox, stateBox, bufPill, skipPill, errBox, subsBox, popEl, nextEl, rateEl;
    var stepDownAction = null, bufTimer = null, lastSeekAt = 0;
    var skipSegs = [], skipCur = null, skipDismissed = {}, skipGen = 0;
    var skipPosition = null, skipTargetMs = 0;
    var mode = null, open = false, hideTimer = null, clockTimer = null;
    var ch = null, ctx = [], prevCh = null, onClose = null, onZap = null, vlist = null, zapTimer = null;
    var vod = null;            // { item, ep, prev, next, title, sub, resumeKey, art }
    var scrub = null, seekTimer = null, saveTimer = null, subTimer = null, tracksDone = false, holdFrom = 0;
    var zone = "track";        // track | icons | tabs | next | rate   (live: live | icons)
    var iconIndex = 0, tabIndex = 0, pop = null, subsOn = false;
    var ext = null, extTimer = null, delayMs = 0, os = { state: "idle", list: [] };
    var seen = { ms: 0, at: 0 }, nextShown = false, nextTimer = null, nextLeft = 0;
    var rateOpen = false, rateIndex = 0, rateTimer = null, rateDoneTimer = null;
    var streamQ = null, qFor = null, qAsked = false;   // the stream's own qualities (Quality button), read once it plays
    var tsh = null, tsTarget = null, tsJumpTimer = null, tsPoll = 0;   // timeshift (below)

    function build() {
        root = TV.$("osd");
        root.innerHTML = "";
        shade = el("div", "osd__shade");
        subsBox = el("div", "osd__subs");
        bar = el("div", "osd__bar");
        list = el("div", "osd__list");
        clock = el("div", "osd__clock");
        numBox = el("div", "osd__num glass");
        stateBox = el("div", "osd__state glass", "<div class='osd__spin'></div>");
        bufPill = el("div", "osd__bufpill");
        bufPill.addEventListener("click", function (ev) {
            if (!stepDownAction) return;
            ev.stopPropagation();
            stepDownAction();
        });
        skipPill = el("div", "osd__skippill");
        if (global.ResizeObserver) {
            var skipObserver = new global.ResizeObserver(positionSkip);
            skipObserver.observe(bar);
            skipObserver.observe(root);
        }
        skipPill.addEventListener("click", function (ev) {
            if (!skipCur) return;
            ev.stopPropagation();
            doSkipSegment();
        });
        errBox = el("div", "osd__err glass");
        popEl = el("div", "osd__pop");
        nextEl = el("div", "osd__nextcard");
        rateEl = el("div", "osd__rate");
        [shade, subsBox, bar, list, clock, numBox, stateBox, bufPill, skipPill, errBox, popEl, nextEl, rateEl].forEach(function (n) { root.appendChild(n); });
        list.appendChild(el("div", "osd__listhead"));
        listClip = el("div", "osd__listclip");
        list.appendChild(listClip);
        vlist = new TV.VList({ clip: listClip, rowH: 100, viewH: 880, render: renderRow, onFocus: function () {} });
        applySubStyle();
    }
    function renderRow(c) {
        if (listMode === "cats") {
            var r = el("div", "crow crow--cat");
            var ic = c.id === "fav" ? TV.icon("star", 26) : c.mine ? TV.icon("tv", 26) : TV.icon("list", 24);
            r.innerHTML = "<div class='crow__catic'>" + ic + "</div><div class='crow__txt'><div class='crow__name'>" + esc(c.name) + "</div>" +
                (c.count ? "<div class='crow__prog'>" + esc(String(c.count)) + "</div>" : "") + "</div><div class='crow__fav'>" + TV.icon("chevron", 24) + "</div>";
            return r;
        }
        var r = el("div", "crow"), n = TV.epg.now(c), cur = n && n.cur, logo = el("div", "crow__logo");
        TV.logoBox(logo, c);
        r.appendChild(el("div", "crow__num", String(c.num)));
        r.appendChild(logo);
        var txt = el("div", "crow__txt");
        txt.innerHTML = "<div class='crow__name'>" + esc(c.name) + "</div><div class='crow__prog'>" + (cur ? esc(cur[2]) : "&nbsp;") + "</div>" +
            (cur ? "<div class='bar crow__bar'><i style='width:" + Math.round(TV.epg.progress(cur) * 100) + "%'></i></div>" : "");
        r.appendChild(txt);
        if (ch && c.id === ch.id) r.appendChild(el("div", "crow__fav", TV.icon("speaker", 26)));
        return r;
    }

    /* The bar stays while you use it (buttons, a menu, the cursor, paused) */
    function busy() { return root.classList.contains("has-list") || !!scrub || !!swipeSeek || !!pop || zone !== (mode === "live" ? "live" : "track") || (vod && TV.player.state() === "PAUSED") || !!(tsh && tsh.paused) || tsTarget !== null; }
    function show(ms) {
        root.classList.add("is-shown");
        positionSkip();
        clearTimeout(hideTimer);
        if (ms !== 0) hideTimer = setTimeout(function () { if (!busy()) root.classList.remove("is-shown"); }, ms || 1500);
    }
    function positionSkip() {
        if (!skipPill || !skipCur || !root.classList.contains("is-shown")) return;
        // offsetTop ignores the reveal animation, so the pill clears the final bar immediately.
        var clearance = root.clientHeight - bar.offsetTop + 24;
        if (clearance > 24 && clearance < root.clientHeight) {
            skipPill.style.setProperty("--skip-clearance", clearance + "px");
        }
    }
    function hideBar() { clearTimeout(hideTimer); root.classList.remove("is-shown"); }
    function tickClock() { clock.textContent = TV.hhmm(new Date()); }

    function openOsd(m) {
        if (!root) build();
        mode = m; open = true; touchSeek = null;
        listCatName = "";
        zone = m === "live" ? "live" : "track"; iconIndex = 0; tabIndex = 0;
        streamQ = null; qFor = null; qAsked = false;
        closePop(true);
        root.className = "osd is-on" + (m === "vod" ? " osd--vod" : "");
        applySubStyle();
        document.body.classList.add("is-fullscreen");
        try { if (TV.ANDROID && global.APLAndroid && global.APLAndroid.setFullscreen) global.APLAndroid.setFullscreen(true); } catch (e) {}
        try { if (TV.ANDROID && global.APLAndroid && global.APLAndroid.setOrientation) global.APLAndroid.setOrientation("landscape"); } catch (e) {}
        try {
            var pb = TV.pref ? TV.pref("playerBrightness") : null;
            if (typeof pb === "number" && !isNaN(pb) && pb >= 0.01 && pb <= 1) {
                if (global.APLAndroid && global.APLAndroid.setBrightness) global.APLAndroid.setBrightness(pb);
            }
        } catch (e) {}
        errBox.classList.remove("is-on");
        subsBox.innerHTML = "";
        nextEl.classList.remove("is-on");
        if (rateEl) { rateEl.classList.remove("is-on"); rateEl.innerHTML = ""; }
        rateOpen = false; rateIndex = 0; clearTimeout(rateTimer); clearTimeout(rateDoneTimer);
        tickClock(); clearInterval(clockTimer);
        var ticks = 0;
        clockTimer = setInterval(function () {
            if (mode === "vod" && vod) {
                checkNextCard();
                checkSkipPill();
            }
            if (pop && pop.kind === "info") refreshPop();
            watchQualities();
            if (tsh) tsTick();
            var shown = root.classList.contains("is-shown");
            if (shown) tickClock();
            if (!shown) return;
            if (mode === "live") { if (++ticks % 15 === 0 || tsh) drawLive(); } else drawVod();
        }, 1000);
        TV.pushNav(screen);
    }
    /* ---------- Cast on Pause (compact optional credits drawer) ---------- */
    var castEl = null, castTimer = null, castGen = 0, castCache = Object.create(null);
    function hideCast() {
        clearTimeout(castTimer); castTimer = null;
        castGen++;
        if (castEl) { castEl.classList.remove("is-on"); castEl.innerHTML = ""; }
    }
    function scheduleCastOnPause() {
        hideCast();
        if (!open || mode !== "vod" || !vod || !vod.item || pipActive || scrub || touchSeek || swipeSeek || pop || rateOpen || TV.pref("castOnPause") === false) return;
        if (!TV.meta || !TV.meta.enabled || !TV.meta.enabled()) return;
        var myVod = vod, myGen = ++castGen;
        castTimer = setTimeout(function () {
            castTimer = null;
            if (!open || mode !== "vod" || vod !== myVod || myGen !== castGen || pipActive || scrub || pop) return;
            if (TV.player.state() !== "PAUSED") return;
            var it = myVod.item, isEp = !!(myVod.ep && it.kind === "series");
            var tmdbId = it.tmdb || (it._ref && it._ref.id);
            if (!tmdbId) return;
            var cacheKey = (isEp ? ("ep:" + tmdbId + ":" + myVod.ep.season + ":" + myVod.ep.episode) : ("mv:" + tmdbId));
            function showCast(data) {
                if (!open || mode !== "vod" || vod !== myVod || myGen !== castGen || pipActive || scrub || pop || TV.player.state() !== "PAUSED") return;
                if (!data || !data.people || !data.people.length) return;
                if (!castEl) { castEl = el("div", "osd__cast"); root.appendChild(castEl); }
                var hdr = data.fallback ? "Series Cast" : (isEp ? "Episode Cast" : "Cast");
                var chips = data.people.slice(0, 8).map(function (p) {
                    return "<span class='osd__castchip'><b>" + esc(p.name) + "</b>" + (p.role ? " <small>" + esc(p.role) + "</small>" : "") + "</span>";
                }).join("");
                castEl.innerHTML = "<div class='osd__casthdr'>" + esc(hdr) + "</div><div class='osd__castrow'>" + chips + "</div>";
                castEl.classList.add("is-on");
            }
            if (castCache[cacheKey]) { showCast(castCache[cacheKey]); return; }
            var tmdbKey = TV.meta.key ? TV.meta.key() : "";
            if (!tmdbKey) return;
            var q = (tmdbKey.length > 40 && tmdbKey.indexOf(".") > 0) ? "" : ("?api_key=" + encodeURIComponent(tmdbKey));
            var hdrs = q ? {} : { Authorization: "Bearer " + tmdbKey, Accept: "application/json" };
            var epUrl = isEp ? ("https://api.themoviedb.org/3/tv/" + tmdbId + "/season/" + myVod.ep.season + "/episode/" + myVod.ep.episode + "/credits" + q) : "";
            var mainUrl = "https://api.themoviedb.org/3/" + (isEp ? "tv" : "movie") + "/" + tmdbId + "/credits" + q;
            function extract(j) {
                var arr = (j && Array.isArray(j.cast) ? j.cast : []).concat(j && Array.isArray(j.guest_stars) ? j.guest_stars : []);
                var seen = Object.create(null), out = [];
                for (var i = 0; i < arr.length && out.length < 8; i++) {
                    var a = arr[i];
                    if (!a || !a.name || seen[a.name]) continue;
                    seen[a.name] = 1;
                    out.push({ id: a.id || 0, name: a.name, role: a.character || "" });
                }
                return out;
            }
            var reqP = epUrl
                ? TV.fetchJSON(epUrl, { headers: hdrs, timeout: 8000, noProxy: true }).then(function (j) {
                    var people = extract(j);
                    if (people.length) return { people: people, fallback: false };
                    return TV.fetchJSON(mainUrl, { headers: hdrs, timeout: 8000, noProxy: true }).then(function (j2) {
                        return { people: extract(j2), fallback: true };
                    });
                }, function () {
                    return TV.fetchJSON(mainUrl, { headers: hdrs, timeout: 8000, noProxy: true }).then(function (j2) {
                        return { people: extract(j2), fallback: true };
                    });
                })
                : TV.fetchJSON(mainUrl, { headers: hdrs, timeout: 8000, noProxy: true }).then(function (j) {
                    return { people: extract(j), fallback: false };
                });
            reqP.then(function (res) {
                if (res && res.people && res.people.length) {
                    castCache[cacheKey] = res;
                    showCast(res);
                }
            }, function () {});
        }, 1200);
    }

    function closeOsd() {
        open = false;
        hideCast();
        clearTrickCache();
        clearInterval(clockTimer); clearTimeout(hideTimer); clearInterval(saveTimer); clearTimeout(seekTimer); clearTimeout(subTimer);
        stopExt(); clearInterval(nextTimer); clearTimeout(rateTimer); clearTimeout(rateDoneTimer);
        clearSkipPill();
        rateOpen = false;
        if (rateEl) { rateEl.classList.remove("is-on"); rateEl.innerHTML = ""; }
        scrub = null; touchSeek = null; cancelSwipeSeek(true); closePop(true);
        root.className = "osd";
        document.body.classList.remove("is-fullscreen");
        try { if (TV.ANDROID && global.APLAndroid && global.APLAndroid.setFullscreen) global.APLAndroid.setFullscreen(false); } catch (e) {}
        try { if (TV.ANDROID && global.APLAndroid && global.APLAndroid.setOrientation) global.APLAndroid.setOrientation("auto"); } catch (e) {}
        try {
            if (global.APLAndroid && global.APLAndroid.resetBrightness) global.APLAndroid.resetBrightness();
            var dimEl = document.querySelector(".vlc__dim");
            if (dimEl) dimEl.style.opacity = "0";
        } catch (e) {}
        TV.popNav(screen);
    }

    /* ---------- languages ---------- */
    var LANG_ALIASES = {
        fr: "fr fre fra french francais français vf vff vfq vfi", en: "en eng english anglais", es: "es spa spanish espanol español castellano spn", de: "de ger deu german deutsch allemand",
        it: "it ita italian italiano italien", pt: "pt por portuguese portugues português", pb: "pob pb ptbr pt-br", ar: "ar ara arabic arabe", tr: "tr tur turkish turc türkçe turkce",
        nl: "nl dut nld dutch nederlands", ru: "ru rus russian russe", ja: "ja jpn japanese japonais", ko: "ko kor korean coreen coréen", zh: "zh chi zho chinese chinois zht zhe",
        hi: "hi hin hindi", pl: "pl pol polish polski", el: "el gre ell greek", ro: "ro rum ron romanian", sv: "sv swe swedish", he: "he heb hebrew", hu: "hu hun hungarian",
        cs: "cs cze ces czech", da: "da dan danish", fi: "fi fin finnish", no: "no nor nob norwegian", uk: "uk ukr ukrainian", bg: "bg bul bulgarian", hr: "hr hrv croatian",
        sr: "sr srp scc serbian", sl: "sl slv slovenian", sk: "sk slo slk slovak", vi: "vi vie vietnamese", th: "th tha thai", id: "id ind indonesian", ms: "ms may msa malay",
        fa: "fa per fas persian", lt: "lt lit", lv: "lv lav", sq: "sq alb sqi", ta: "ta tam tamil", te: "te tel telugu", kn: "kn kan kannada", ml: "ml mal malayalam"   // fork: Indian languages
    };
    var LANG_NAMES = { fr: "Français", en: "English", es: "Español", de: "Deutsch", it: "Italiano", pt: "Português", pb: "Português (Brasil)", ar: "العربية", tr: "Türkçe", nl: "Nederlands",
                       ru: "Русский", ja: "日本語", ko: "한국어", zh: "中文", hi: "हिन्दी", pl: "Polski", el: "Ελληνικά", ro: "Română", sv: "Svenska", he: "עברית", hu: "Magyar",
                       cs: "Čeština", da: "Dansk", fi: "Suomi", no: "Norsk", uk: "Українська", bg: "Български", hr: "Hrvatski", sr: "Srpski", sl: "Slovenščina", sk: "Slovenčina",
                       vi: "Tiếng Việt", th: "ไทย", id: "Bahasa Indonesia", ms: "Bahasa Melayu", fa: "فارسی", lt: "Lietuvių", lv: "Latviešu", sq: "Shqip", ta: "தமிழ்", te: "తెలుగు", kn: "ಕನ್ನಡ", ml: "മലയാളം" };
    var aliasOf = {};
    Object.keys(LANG_ALIASES).forEach(function (k) { LANG_ALIASES[k].split(" ").forEach(function (a) { aliasOf[a] = k; }); });
    function norm(code) { var c = String(code || "").toLowerCase().trim(); return aliasOf[c] || aliasOf[c.slice(0, 3)] || aliasOf[c.slice(0, 2)] || c; }
    /* A language's name in the app's language (Intl, "Anglais" in French), else in its own (the table); nothing for
       "und" (undetermined), "mul", "zxx" or a code that names nothing */
    var langNames = null;
    function langName(code) {
        var n = norm(code);
        if (!n || n === "und" || n === "mul" || n === "zxx" || n === "mis") return "";
        try {
            if (langNames === null) langNames = global.Intl && Intl.DisplayNames ? new Intl.DisplayNames([TV.locale || TV.lang], { type: "language" }) : false;
            if (langNames && /^[a-z]{2,3}$/.test(n === "pb" ? "pt" : n)) {
                var s = langNames.of(n === "pb" ? "pt-BR" : n);
                if (s && s.toLowerCase() !== n) return s.charAt(0).toUpperCase() + s.slice(1);
            }
        } catch (e) {}
        return LANG_NAMES[n] || (/^[a-z]{2,3}$/.test(n) ? String(code).toUpperCase() : String(code));
    }
    /* A track's line: its language, its own name beside when it says more ("English" + "SDH", "Forced"), its name
       alone when it has no language, "Track 2" only when it has neither */
    function trackLabel(t, i) {
        var l = langName(t.lang), n = String(t.name || "").trim();
        if (!l) return { label: n || T("Track {n}", { n: i + 1 }), sub: "" };
        var f = function (x) { return TV.smart && TV.smart.fold ? TV.smart.fold(x) : String(x || "").toLowerCase(); };
        var same = !n || f(n) === f(l) || f(n) === f(t.lang) || f(langName(n)) === f(l);
        return { label: l, sub: same ? "" : n };
    }
    function wantLang(p) { return p === "auto" ? TV.lang : p; }
    // a subtitle track marked forced: in the file (.mkv), or in its name ("Forced", "Forcés", "Forzados", "Wymuszone")
    function isForced(t) { return !!t.forced || /\bforc|\bforzad|\bforzat|\bwymusz/i.test(String(t.name || "")); }

    /* Audio and subtitles of a new video: your language first, then the second choice (never OpenSubtitles) */
    function applyTrackPrefs() {
        if (tracksDone) return;
        var tr = TV.player.tracks();
        if (!tr.length) return;
        tracksDone = true;
        var audio = tr.filter(function (t) { return t.type === "AUDIO"; }), subs = tr.filter(function (t) { return t.type === "TEXT"; });
        TV.log("tracks: audio " + audio.map(function (a) { return a.lang || "?"; }).join(",") + "; subtitles " + (subs.map(function (s) { return s.lang || "?"; }).join(",") || "none"));
        var chosenAudio = audio[0] || null, curA = TV.player.currentTrack("AUDIO");
        audio.forEach(function (a) { if (a.index === curA) chosenAudio = a; });
        if (audio.length > 1) {
            var wants = [TV.pref("audioLang"), TV.pref("audioLang2")];
            var own = TV.teluguAudio && vod && TV.teluguAudio(vod.item);
            if (own) wants.unshift(own);   // fork: Telugu sound for a South Indian title (js/telugu.js), Korean / Indonesian for those (js/world.js)
            for (var i = 0; i < wants.length; i++) {
                var w = wants[i], hit = null;
                if (!w || w === "none") continue;
                if (w === "orig") hit = audio[0];
                else audio.forEach(function (a) {
                    if (hit) return;
                    var wL = wantLang(w);
                    if (norm(a.lang) === wL) { hit = a; return; }
                    // fork: match language word anywhere in track name (e.g. "[Telugu] AAC 2.0", "Track 3 - Telugu") when lang tag is missing/und
                    if (!a.lang || norm(a.lang) === "und") {
                        var words = String(a.name || "").split(/[^A-Za-z]+/);
                        for (var wi = 0; wi < words.length; wi++) if (words[wi] && norm(words[wi]) === wL) { hit = a; return; }
                    }
                });
                if (hit) { chosenAudio = hit; if (hit.index !== curA) TV.player.selectTrack("AUDIO", hit.index); break; }
            }
        }
        if (audio.length) setTimeout(function () { offerVersion(audio); }, 1500);
        if (ext) return;                                   // OpenSubtitles chosen by you stays
        if (mode === "vod" && vod && TV.subfind && TV.subfind.chosen(vod.item, vod.ep) && TV.pref("subLang") !== "off") {
            TV.player.subtitlesOff(true); subsOn = false;      // an online subtitle you chose for this title, this session
            findOS(false, true);
            return;
        }
        var sw = [TV.pref("subLang"), TV.pref("subLang2")], picked = null, heard = chosenAudio ? norm(chosenAudio.lang) : "";
        /* Forced subtitles (#45): only the lines in another language and the signs. A language asked for gets its full
           subtitles first; with none asked for, the forced ones in the language you hear (or yours) come on by themselves. */
        var full = subs.filter(function (t) { return !isForced(t); }), forced = subs.filter(isForced);
        function first(list, lang) { var hit = null; list.forEach(function (t) { if (!hit && norm(t.lang) === lang) hit = t; }); return hit; }
        for (var j = 0; j < sw.length && !picked && subs.length; j++) {
            var s = sw[j];
            if (!s || s === "off") continue;
            if (s === "auto") { if (heard && heard !== TV.lang) picked = first(full, TV.lang) || first(forced, TV.lang); continue; }
            picked = first(full, s) || first(forced, s);
        }
        if (!picked && forced.length && TV.pref("subLang") !== "off") {   // fork: Off means none at all
            picked = first(forced, heard || TV.lang) || (heard ? null : first(forced, TV.lang));
            if (picked) TV.log("subtitles: the forced ones (" + (picked.lang || "?") + ") on by themselves");
        }
        if (picked) { TV.player.subtitlesOff(false); TV.player.selectTrack("TEXT", picked.index); }
        else {
            TV.player.subtitlesOff(true);
            // fork: when a foreign-language video (e.g. Indonesian/Korean) has no embedded English subtitles, auto-fetch from OpenSubtitles
            var ownL = TV.teluguAudio && vod && TV.teluguAudio(vod.item);
            var wantSub = TV.pref("subLang");
            if (wantSub !== "off" && ((heard && heard !== TV.lang) || (ownL && ownL !== TV.lang) || (wantSub && wantSub !== "auto"))) {
                findOS(true);
            }
        }
        subsOn = !!picked;
    }

    /* ---------- subtitles, drawn by APL TV ---------- */
    var SUB = {
        size: [["s", "Small"], ["m", "Medium"], ["l", "Large"], ["xl", "Extra Large"]],
        color: [["white", "White"], ["yellow", "Yellow"], ["cyan", "Cyan"], ["green", "Green"]],
        bg: [["outline", "Outline"], ["shadow", "Drop Shadow"], ["box", "Translucent Box"], ["solid", "Black Box"]],
        pos: [["low", "Bottom"], ["high", "A Little Higher"]]
    };
    function applySubStyle() {
        if (!root) return;
        ["subSize", "subColor", "subBg", "subPos"].forEach(function (k) {
            var cls = root.className.split(" ").filter(function (c) { return c.indexOf(k + "-") !== 0; });
            cls.push(k + "-" + TV.pref(k));
            root.className = cls.join(" ");
        });
    }
    function cleanSub(t) {
        t = String(t || "").replace(/\{[^}]*\}/g, "").replace(/\\N/g, "\n");
        return esc(t).replace(/&lt;(\/?)(i|b|u)&gt;/gi, "<$1$2>").replace(/&lt;[^&]*?&gt;/g, "").replace(/\r?\n/g, "<br>").trim();
    }
    var lastSub = "";
    function putSub(h) { if (h === lastSub) return; lastSub = h; subsBox.innerHTML = h ? "<span>" + h + "</span>" : ""; }
    function showSub(o) {
        clearTimeout(subTimer);
        var h = cleanSub(o && o.text);
        putSub(h);
        if (h && o.dur > 0) subTimer = setTimeout(function () { putSub(""); }, o.dur + 150);
    }
    function sampleSub() {
        if (!root) build();
        applySubStyle();
        showSub({ text: T("This is how subtitles look."), dur: 4000 });
    }

    /* ---------- OpenSubtitles (through Stremio's public OpenSubtitles service: no account) ---------- */
    var OS = "https://opensubtitles-v3.strem.io/subtitles/";
    /* The subtitles made from this very file. OpenSubtitles knows a video by its fingerprint: its size, and the 64 KB
       at its start and at its end added up as 64-bit numbers. Asked with it, it says which subtitles were timed on
       this exact file (in time from the first line to the last). Only two small pieces of the file are read. */
    function rangeBytes(url, from, to) {
        return new Promise(function (ok, ko) {
            var x = new XMLHttpRequest(), done = false, timer = setTimeout(function () { fail("timeout"); }, 7000);
            function fail(m) { if (done) return; done = true; clearTimeout(timer); try { x.abort(); } catch (e) {} ko(new Error(m)); }
            try {
                x.open("GET", url, true);
                x.responseType = "arraybuffer";
                x.setRequestHeader("Range", "bytes=" + from + "-" + to);
                x.onreadystatechange = function () {
                    if (done) return;
                    // a server that sends the whole movie instead of the piece asked: stopped at once
                    if (x.readyState >= 2 && x.status !== 206) { fail("no range (" + x.status + ")"); return; }
                    if (x.readyState !== 4) return;
                    done = true; clearTimeout(timer);
                    ok({ buf: x.response, total: +(String(x.getResponseHeader("Content-Range") || "").split("/")[1] || 0) });
                };
                x.onprogress = function (e) { if (e.loaded > to - from + 4097) fail("too much"); };
                x.send();
            } catch (e) { fail(e.message); }
        });
    }
    function fileHash(url) {
        return rangeBytes(url, 0, 65535).then(function (a) {
            var size = a.total;
            if (!(size > 131072) || !a.buf || a.buf.byteLength < 65536) throw new Error("no size");
            return rangeBytes(url, size - 65536, size - 1).then(function (b) {
                if (!b.buf || b.buf.byteLength < 65536) throw new Error("no end");
                return { hash: TV.subtitles.hash(size, a.buf, b.buf), size: size };
            });
        });
    }
    /* OpenSubtitles' sum: the size plus every 8 bytes of both pieces as 64-bit numbers, in four 16-bit parts (older
       TVs have no BigInt) */
    function osSum(size, head, tail) {
        var p = [size % 65536, Math.floor(size / 65536) % 65536, Math.floor(size / 4294967296) % 65536, Math.floor(size / 281474976710656) % 65536];
        [head, tail].forEach(function (buf) {
            var v = new DataView(buf, 0, 65536);
            for (var i = 0; i < 65536; i += 8) {
                p[0] += v.getUint16(i, true); p[1] += v.getUint16(i + 2, true) + (p[0] >>> 16); p[0] &= 65535;
                p[2] += v.getUint16(i + 4, true) + (p[1] >>> 16); p[1] &= 65535;
                p[3] = (p[3] + v.getUint16(i + 6, true) + (p[2] >>> 16)) & 65535; p[2] &= 65535;
            }
        });
        var hex = function (n) { return ("000" + n.toString(16)).slice(-4); };
        return hex(p[3]) + hex(p[2]) + hex(p[1]) + hex(p[0]);
    }
    /* Reading the file a second time while it plays is a second connection: never with an account for one screen
       (the provider could stop the movie for it), nor with a server that asks for a player's name */
    function canReadFile() {
        var it = vod && vod.item, url = vod && vod.url;
        if (!it || !url || !/^https?:/i.test(url) || /\.m3u8|\/hls\//i.test(url) || TV.uaFor(url)) return false;
        var s = D.sources().filter(function (x) { return x.id === it.src; })[0];
        if (!s) return false;
        if (s.type === "jellyfin" || s.type === "plex") return true;
        return s.type === "xtream" && !!s.account && +s.account.max >= 2;
    }
    function osTarget() {
        var it = vod && vod.item, direct = it && (/^tt\d+$/.test(String(it.sid || "")) ? it.sid : /^tt\d+$/.test(String(it.seriesId || "")) ? it.seriesId : "");
        function buildUrl(im) {
            if (!im) return null;
            if (vod.ep) return OS + "series/" + im + ":" + vod.ep.season + ":" + vod.ep.episode + ".json";
            return OS + "movie/" + im + ".json";
        }
        if (direct) return Promise.resolve(buildUrl(direct));
        return TV.meta.lookup(it).then(function (m) {
            if (m && m.imdbId) return buildUrl(m.imdbId);
            // fork: fall back to Cinemeta-resolved IMDb id (for regional films like Badut Gendong where TMDB has no IMDb id)
            var tmdbId = (m && m.tmdbId) || (it && (it.tmdb || (it._ref && it._ref.id)));
            if (tmdbId && TV.stremio && TV.stremio.imdbOf) {
                return TV.stremio.imdbOf(vod.ep ? "series" : "movie", tmdbId).then(buildUrl, function () { return null; });
            }
            return null;
        });
    }
    /* A promise that gives up after ms (a lookup that never answers left the search "loading" for ever) */
    function within(p, ms, what) {
        return new Promise(function (ok, ko) {
            var t = setTimeout(function () { ko(new Error(what + " took too long")); }, ms);
            p.then(function (v) { clearTimeout(t); ok(v); }, function (e) { clearTimeout(t); ko(e); });
        });
    }
    /* The title's IMDb id (OpenSubtitles, Stremio addons, SubDL) and TMDB id (SubDL without an IMDb id) */
    function subIds() {
        var it = vod && vod.item, ep = vod && vod.ep;
        var direct = it && (/^tt\d+$/.test(String(it.sid || "")) ? it.sid : /^tt\d+$/.test(String(it.seriesId || "")) ? it.seriesId : "");
        var tm0 = it && (it.tmdb || (it._ref && it._ref.id) || (/^tmdb:\d+$/.test(String(it.sid || "")) ? String(it.sid).slice(5) : "") ||
                         (/^tmdb:\d+$/.test(String(it.seriesId || "")) ? String(it.seriesId).slice(5) : ""));
        // the title, its original title and year too: SubSource and Subtitle Cat are searched by name
        return within(TV.meta.lookup(it), direct ? 5000 : 10000, "TMDB lookup").then(null, function () { return null; }).then(function (m) {
            var tmdb = (m && m.tmdbId) || tm0 || "";
            var ids = { imdb: direct || (m && m.imdbId) || "", tmdb: tmdb, title: (m && m.title) || (it && (it.seriesName || it.name || it.title)) || "",
                        original: (m && m.original) || "", year: (m && m.year) || (it && +it.year) || 0 };
            if (ids.imdb || !tmdb || !TV.stremio || !TV.stremio.imdbOf) return ids;
            return within(TV.stremio.imdbOf(ep ? "series" : "movie", tmdb), 10000, "IMDb lookup").then(function (im) { if (/^tt\d+$/.test(String(im || ""))) ids.imdb = im; return ids; },
                function () { return ids; });
        });
    }
    /* Release-match scoring: match OpenSubtitles release name against the playing stream's source/service/group */
    function streamReleaseHint(my) {
        var bits = [];
        if (TV.stremio && TV.stremio._lastStreamText) bits.push(TV.stremio._lastStreamText);
        if (my && my.url) {
            try { bits.push(decodeURIComponent(String(my.url).split("?")[0].split("/").pop() || "")); }
            catch (e) { bits.push(String(my.url).split("?")[0].split("/").pop() || ""); }
        }
        return bits.join(" ");
    }
    function relSourceOf(s) {
        if (/\b(blu-?ray|bd-?rip|br-?rip|remux)\b/i.test(s)) return "bluray";
        if (/\bweb-?dl\b/i.test(s)) return "webdl";
        if (/\bweb-?rip\b/i.test(s)) return "webrip";
        if (/\bhdtv\b/i.test(s)) return "hdtv";
        if (/\bdvd-?rip\b/i.test(s)) return "dvdrip";
        return "";
    }
    function relServiceOf(s) {
        var m = s.match(/\b(nf|netflix|amzn|amazon|dsnp|disney|atvp|apple|hmax|max|hulu|pcok|peacock|pmtp|paramount|viu|vidio)\b/i);
        if (!m) return "";
        var v = m[1].toLowerCase();
        if (v === "netflix") return "nf";
        if (v === "amazon") return "amzn";
        if (v === "disney") return "dsnp";
        if (v === "apple") return "atvp";
        if (v === "max") return "hmax";
        if (v === "peacock") return "pcok";
        if (v === "paramount") return "pmtp";
        return v;
    }
    function relGroupOf(s) {
        var clean = String(s || "").replace(/\.(mkv|mp4|avi|mov|srt|sub|ass|vtt)$/i, "").trim();
        var m = clean.match(/-([a-z0-9]{2,16})(?:\s*\[[^\]]*\])?$/i);
        if (!m) return "";
        var g = m[1].toLowerCase();
        if (/^(dl|rip|ray|ddp|aac|ac3|eac3|dts|x264|x265|h264|h265|hevc|avc|10bit|hdr|dv|atmos|2160p|1080p|720p)$/i.test(g)) return "";
        return g;
    }
    function releaseMatchScore(subRel, streamHint) {
        var a = String(subRel || ""), b = String(streamHint || "");
        if (!a || !b) return 0;
        var score = 0;
        var sa = relSourceOf(a), sb = relSourceOf(b);
        if (sa && sb) score += (sa === sb ? 30 : (sa === "webdl" && sb === "webrip") || (sa === "webrip" && sb === "webdl") ? 12 : -12);
        var va = relServiceOf(a), vb = relServiceOf(b);
        if (va && vb) score += (va === vb ? 25 : -8);
        var ga = relGroupOf(a), gb = relGroupOf(b);
        if (ga && gb && ga === gb) score += 40;
        var ra = a.match(/\b(2160p|4k|1080p|720p)\b/i), rb = b.match(/\b(2160p|4k|1080p|720p)\b/i);
        if (ra && rb && ra[1].toLowerCase().replace("4k", "2160p") === rb[1].toLowerCase().replace("4k", "2160p")) score += 8;
        if (/\b(cam|hdcam|ts|telesync)\b/i.test(a) && !/\b(cam|hdcam|ts|telesync)\b/i.test(b)) score -= 25;
        return score;
    }

    /* ---------- online subtitles from several providers (js/subfind.js), Kodi a4kSubtitles style ---------- */
    /* The file's fingerprint read by the Android helper (native, two 64 KB Range reads: no CORS, no second
       playback connection held open): for debrid / Stremio links and the sources canReadFile() allows. Never for a
       stream through Stremio's local torrent engine (its last piece would be downloaded first) nor HLS. */
    var helperSubsOld = false, ownLines = [];   // ownLines: the video's own subtitle lines seen on screen (this video)
    function canHashNative() {
        var it = vod && vod.item, url = vod && vod.url;
        if (!TV.ANDROID || !TV.helper || !TV.helper.subsHash || helperSubsOld) return false;
        if (!it || !url || !/^https?:/i.test(url) || /\.m3u8|\/hls\/|^https?:\/\/(127\.0\.0\.1|localhost)[:\/]/i.test(url)) return false;
        var s = D.sourceOf ? D.sourceOf(it) : null;
        if (s && s.type === "stremio") return true;
        return canReadFile();
    }
    function hashOf(my) {
        if (canHashNative()) {
            return TV.helper.subsHash(my.url, TV.uaFor(my.url)).then(function (h) {
                TV.log("subtitles: fingerprint " + h.hash + " (" + h.size + " bytes, " + h.ms + " ms, native)");
                return h;
            }, function (e) {
                if (e.old) helperSubsOld = true;
                if (!canReadFile()) throw e;
                return fileHash(my.url);
            });
        }
        if (canReadFile()) return fileHash(my.url);
        return Promise.reject(new Error("not read for this source"));
    }
    function subOrder() { return [wantLang(TV.pref("subLang") === "off" ? "auto" : TV.pref("subLang")), TV.pref("subLang2"), TV.lang, "en"]; }
    function settle(p) { return p.then(function (v) { return v; }, function (e) { return { err: e }; }); }
    /* autoPick: put the best one on by itself when nothing is on (a video without subtitles in your language);
       replace: put the best one on even over the video's own subtitles (Replace with Online Subtitles) */
    function findOS(autoPick, replace) {
        if (!vod || os.state === "loading") return;
        var cur = os = { state: "loading", list: [], tried: {} };
        refreshPop();
        var my = vod, SF = TV.subfind, said = !autoPick;   // asked by you: every outcome is said
        var hint = streamReleaseHint(my), ep = my.ep || null;
        // never left "Searching…": after 40 s the search ends as failed (a provider or the helper that never answered)
        var guard = setTimeout(function () {
            if (os !== cur || vod !== my) return;
            TV.log("subtitles online: no answer after 40 s");
            os = { state: "error", list: [], tried: {} }; refreshPop();
            if (said) TV.toast("Online subtitles: no answer from the providers. Try again", true);
        }, 40000);
        subIds().then(function (ids) {
            var imdb = ids.imdb, tmdb = ids.tmdb;
            TV.log("subtitles online: imdb " + (imdb || "-") + ", tmdb " + (tmdb || "-") + ", \"" + ids.title + "\" " + (ids.year || ""));
            if (!imdb && !tmdb && !ids.title) throw new Error("no IMDb id or name for this title");
            var order = subOrder(), langs = order.filter(function (l, i) { return l && l !== "off" && l !== "auto" && order.indexOf(l) === i; });
            var ask = function (u) { return TV.fetchJSON(u, { timeout: 15000 }); };
            var acct = TV.stremio && TV.stremio.account ? TV.stremio.account() : null;
            var addons = imdb ? SF.addonBases(acct, ep ? "series" : "movie", ep ? imdb + ":" + ep.season + ":" + ep.episode : imdb) : [];
            var subdlKey = TV.load("subdlKey", ""), ssKey = TV.load("subsourceKey", "");
            var fname = (function () { try { return decodeURIComponent(String(my.url || "").split("?")[0].split("/").pop() || ""); } catch (e) { return ""; } })();
            if (!/\.(mkv|mp4|avi|m4v|mov|ts|webm)$/i.test(fname)) fname = "";
            // the fingerprint first (a few hundred ms), then every provider together
            var gotHash = settle(within(hashOf(my), 9000, "fingerprint").then(null, function (e) { TV.log("subtitles: no fingerprint (" + e.message + ")"); return null; }));
            return gotHash.then(function (h) {
                if (h && h.err) h = null;
                var canZip = !!(TV.ANDROID && TV.helper && TV.helper.subsGet && !helperSubsOld);   // known after the helper answered the fingerprint
                var jobs = [];
                if (imdb) jobs.push(settle(ask(SF.osUrl(imdb, ep, h)).then(function (j) { return SF.fromStremio(j, "opensubtitles", "OpenSubtitles", norm); })));
                if (subdlKey && canZip) jobs.push(settle(ask(SF.subdlUrl(subdlKey, imdb, ep, langs, tmdb)).then(function (j) { return SF.fromSubdl(j, norm); })));
                var by = { imdb: imdb, title: ids.title, original: ids.original, year: ids.year, ep: ep, langs: langs };
                if (ssKey && canZip) jobs.push(settle(SF.subsource(function (u) { return TV.fetchJSON(u, { timeout: 15000, headers: { "X-API-Key": ssKey } }); }, ssKey, by, norm)));
                if (ids.title) jobs.push(settle(SF.subcat(function (u) { return TV.fetchText(u, { timeout: 15000 }); }, by, norm)));
                if (!jobs.length) throw new Error("no IMDb id for this title");
                addons.forEach(function (a) {
                    jobs.push(settle(ask(SF.stremioUrl(a.url, imdb, ep, h, fname)).then(function (j) { return SF.fromStremio(j, "addon", a.name, norm); })));
                });
                return Promise.all(jobs).then(function (res) {
                    var all = [], errs = 0;
                    res.forEach(function (r) { if (r && r.err) { errs++; TV.log("subtitles: a provider failed (" + r.err.message + ")"); } else all = all.concat(r || []); });
                    if (!all.length && errs === res.length) throw new Error("every provider failed" + (res[0] && res[0].err ? " (" + res[0].err.message + ")" : ""));
                    if (!canZip) all = all.filter(function (s) { return !s.zip; });
                    return SF.rank(all, order, function (rel) { return releaseMatchScore(rel, hint); });
                });
            });
        }).then(function (ranked) {
            clearTimeout(guard);
            if (vod !== my || os !== cur) return;
            var list = ranked.map(function (s) {
                var rel = String(s.release || "").replace(/[._]+/g, " ").trim();
                s.name = LANG_NAMES[s.lang] || String(s.lang || "?").toUpperCase();
                s.rawRelease = s.release;
                s.release = rel.length > 52 ? rel.slice(0, 50) + "…" : rel;
                return s;
            });
            var exact = list.filter(function (s) { return s.exact; }).length;
            if (TV.vodTrace) TV.vodTrace("SUBS", "found=" + list.length + " " + list.slice(0, 12).map(function (s) { return s.provider + ":" + s.lang; }).join(","));
            TV.log("subtitles: " + list.length + " found online" + (exact ? ", " + exact + " made for this file" : "") +
                   " (" + ["opensubtitles", "subdl", "subsource", "subcat", "addon"].map(function (p) { return p + " " + list.filter(function (s) { return s.provider === p; }).length; }).join(", ") + ")");
            var want = wantLang(TV.pref("subLang") === "off" ? "auto" : TV.pref("subLang")) || "en";
            var hit = list.length ? (TV.subfind.recall(my.item, my.ep, list) || TV.subfind.best(list, want)) : null;
            os = { state: list.length ? "ready" : "none", list: list, tried: {}, expanded: !!(replace && list.length && !hit) };
            refreshPop();
            if (!list.length) { if (said) TV.toast("No online subtitles found for this video", true); return; }
            if (((autoPick && !ext && !subsOn) || replace) && hit) { useOS(hit, !replace); return; }
            // none in your language (nor English): the others are listed in the menu, never put on by themselves
            if (said) TV.toast("No " + (LANG_NAMES[want] || want.toUpperCase()) + " subtitles online · " + list.length + " in other languages in the list", true);
        }).catch(function (e) {
            clearTimeout(guard);
            if (vod !== my || os !== cur) return;
            TV.log("subtitles online: " + e.message);
            os = { state: "error", list: [], tried: {} };
            refreshPop();
            if (said) TV.toast("Online subtitles: " + e.message, true);
        });
    }
    /* Replace with Online Subtitles: the best online one over the video's own (wrong, foreign or broken) */
    function replaceWithOnline() {
        try {
            if (os.state === "loading") { TV.toast("Still searching online subtitles…"); return; }
            if (os.state === "ready" && os.list.length) {
                var want = wantLang(TV.pref("subLang") === "off" ? "auto" : TV.pref("subLang")) || "en";
                var cur = ext && ext.id, tried = os.tried || {};
                var mine = os.list.filter(function (o) { return o.lang === want || o.lang === "en"; });
                var hit = mine.filter(function (o) { return o.id !== cur && !tried[o.id]; })[0] || mine.filter(function (o) { return o.id !== cur; })[0];
                if (hit) { useOS(hit); return; }
                os.expanded = true;
                TV.toast(mine.length ? "No other " + (LANG_NAMES[want] || want.toUpperCase()) + " subtitles online" : "No " + (LANG_NAMES[want] || want.toUpperCase()) + " subtitles online · the other languages are in the list", true);
                return;
            }
            TV.toast("Searching online subtitles…");
            findOS(false, true);
        } catch (e) {
            TV.log("replace with online subtitles: " + e.message);
            TV.toast("Online subtitles: " + e.message, true);
        }
    }
    function parseSubs(txt) {
        var cues = [], blocks = String(txt || "").replace(/\r/g, "").replace(/^﻿/, "").split(/\n\s*\n/);
        function ms(t) { var m = t.match(/(\d+):(\d+):(\d+)[,.](\d+)/) || t.match(/(\d+):(\d+)[,.](\d+)/); if (!m) return -1; return m.length === 5 ? ((+m[1] * 60 + +m[2]) * 60 + +m[3]) * 1000 + +(m[4] + "00").slice(0, 3) : (+m[1] * 60 + +m[2]) * 1000 + +(m[3] + "00").slice(0, 3); }
        blocks.forEach(function (b) {
            var lines = b.split("\n"), k = 0;
            while (k < lines.length && lines[k].indexOf("-->") < 0) k++;
            if (k >= lines.length) return;
            var p = lines[k].split("-->"), s = ms(p[0]), e = ms(p[1] || "");
            if (s < 0 || e < 0) return;
            cues.push({ s: s, e: e, h: cleanSub(lines.slice(k + 1).join("\n")) });
        });
        return cues.sort(function (a, b) { return a.s - b.s; });
    }
    /* A subtitle file as text: through the Android helper when it is zipped (SubDL) or from another provider than
       OpenSubtitles (the helper opens .zip/.gz and reads Windows-1252 files), else directly */
    function subText(o) {
        var ep = vod && vod.ep ? "S" + ("0" + vod.ep.season).slice(-2) + "E" + ("0" + vod.ep.episode).slice(-2) : "";
        var viaHelper = TV.ANDROID && TV.helper && TV.helper.subsGet && !helperSubsOld && (o.zip || o.provider !== "opensubtitles");
        if (!viaHelper) return TV.fetchText(o.url, { timeout: 20000 });
        return TV.helper.subsGet(o.url, ep, o.key || "").catch(function (e) {
            if (e.old) helperSubsOld = true;
            if (o.zip) throw e;
            return TV.fetchText(o.url, { timeout: 20000 });
        });
    }
    function useOS(o, auto) {
        os.loadingId = o.id; refreshPop();
        var my = vod;
        subText(o).then(function (txt) {
            if (vod !== my) return;
            var cues = parseSubs(txt);
            os.loadingId = null;
            if (TV.vodTrace) TV.vodTrace("SUBS", "use " + (o.provider || "?") + ":" + (o.lang || "?") + " bytes=" + String(txt || "").length + " cues=" + cues.length +
                                         " own=" + (subsOn ? "on" : "off") + " first=" + JSON.stringify(String((cues[0] && cues[0].h) || String(txt || "").slice(0, 60)).replace(/<[^>]*>/g, " ").slice(0, 60)));
            if (!cues.length) { if (os && os.tried) os.tried[o.id] = 1; TV.toast(T("These subtitles could not be read.")); refreshPop(); return; }
            /* The very text of the video's own subtitles (an upload ripped from this same release): nothing would change
               on screen. The next different one is tried; with none left it is kept, and Auto Sync is suggested
               (the same text, only out of time). */
            var same = TV.subfind && TV.subfind.sameText ? TV.subfind.sameText(ownLines, cues) : 0;
            if (TV.vodTrace) TV.vodTrace("SUBS", "same-as-own=" + Math.round(same * 100) + "% of " + ownLines.length + " lines seen");
            if (same >= 0.6) {
                if (os && os.tried) os.tried[o.id] = 1;
                var nextDiff = os && os.list ? os.list.filter(function (x) { return !os.tried[x.id] && (x.lang === o.lang || x.lang === "en"); })[0] : null;
                if (nextDiff) {
                    TV.toast("Same text as the video's own subtitles · trying " + (nextDiff.label || "the next one"), true);
                    useOS(nextDiff, auto);
                    return;
                }
                TV.toast("Every online " + (o.name || "") + " subtitle is the video's own text · if it is out of time, use Auto Sync (Audio)", true);
            }
            TV.player.subtitlesOff(true); subsOn = false;
            var k = o.exact ? 1 : speedOf(o, cues);
            if (k !== 1) cues.forEach(function (c) { c.s = Math.round(c.s * k); c.e = Math.round(c.e * k); });
            ext = { id: o.id, lang: o.lang, cues: cues, name: o.name, at: 0 };
            if (os && os.tried) os.tried[o.id] = 1;
            if (!auto && TV.subfind) TV.subfind.remember(my.item, my.ep, o);   // chosen for this title / episode, this session
            startExt();
            TV.toast(T("Subtitles: {name}", { name: o.name + " · " + (o.label || "OpenSubtitles") }) + (o.exact ? " · " + T("made for this file") : o.relScore >= 25 ? " · Release match" : k !== 1 ? " · " + T("set to this video's speed") : ""));
            closePop();
        }).catch(function (e) { os.loadingId = null; if (os && os.tried) os.tried[o.id] = 1; if (TV.vodTrace) TV.vodTrace("SUBS", "fail " + (o.provider || "?") + ": " + e.message); TV.log("subtitle download (" + (o.label || o.provider) + "): " + e.message); TV.toast(T("These subtitles could not be downloaded.")); refreshPop(); });
    }
    /* Subtitles timed on a copy at another speed drift a little more each minute: a European copy runs at 25 images
       a second, 4 % faster than the film's 23.976 or 24. OpenSubtitles says the speed each one was timed for and the
       screen knows the video's: the times are stretched (or shrunk) to match. Without the speeds, the last line
       ending well after the video does tell it. Never when the result would end after the video. */
    function speedOf(o, cues) {
        var st = TV.player.stats() || {}, vf = +st.fps || 0, dur = (TV.player.duration() || 0) * 1000, last = cues[cues.length - 1].e;
        return TV.subtitles.speed(+o.fps || 0, vf, dur, last);
    }
    function speedFactor(sf, vf, dur, last) {
        var k = 1;
        if (vf > 1000) vf = vf / 1000;
        var pal = function (f) { return Math.abs(f - 25) < 0.06; }, film = function (f) { return Math.abs(f - 23.976) < 0.06 || Math.abs(f - 24) < 0.06; };
        if (sf && vf) { if (pal(sf) && film(vf)) k = 25 / vf; else if (film(sf) && pal(vf)) k = sf / 25; }
        else if (dur > 1200000 && last > dur * 1.025) k = 24 / 25;
        if (k !== 1 && dur > 600000 && last * k > dur + 60000) k = 1;
        if (k !== 1) TV.log("subtitles: timed for " + (sf || "?") + " fps, this video " + (vf || "?") + " fps: times x" + k.toFixed(4));
        return k;
    }
    /* The picture's time between the player's own reports (a few per second) */
    function nowMs() {
        var st = TV.player.state(), base = TV.player.position() * 1000;
        if (seen.ms !== base) { seen.ms = base; seen.at = Date.now(); }
        return st === "PLAYING" ? base + Math.min(1500, Date.now() - seen.at) : base;
    }
    function seekCueIndex(maxEnd, t) {
        var lo = 0, hi = maxEnd.length;
        while (lo < hi) {
            var mid = (lo + hi) >>> 1;
            if (maxEnd[mid] < t) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }
    function ensureMaxEnd(track) {
        var c = track && track.cues;
        if (!c) return null;
        if (track._maxEnd && track._maxEndRef === c && track._maxEndLen === c.length) return track._maxEnd;
        var m = new Array(c.length), run = -Infinity;
        for (var j = 0; j < c.length; j++) {
            var e = c[j] ? c[j].e : -Infinity;
            if (e > run) run = e;
            m[j] = run;
        }
        track._maxEnd = m;
        track._maxEndRef = c;
        track._maxEndLen = c.length;
        return m;
    }
    function tickExt() {
        clearTimeout(extTimer);
        extTimer = null;
        if (!ext) return;
        if (scrub) { extTimer = setTimeout(tickExt, 250); return; }
        var st = TV.player.state();
        var t = nowMs() - delayMs, c = ext.cues, n = c.length, i = ext.at || 0;
        var maxEnd = ensureMaxEnd(ext);
        // Use monotonic running-max end times so nested/overlapping cues are never skipped on rewind or jump
        if ((i > 0 && i <= n && maxEnd[i - 1] >= t) || (i >= n && n && maxEnd[n - 1] >= t)) {
            i = seekCueIndex(maxEnd, t);
        } else if (i < n && maxEnd[i] < t) {
            if (i + 16 < n && maxEnd[i + 16] < t) i = seekCueIndex(maxEnd, t);
            else while (i < n && maxEnd[i] < t) i++;
        }
        ext.at = i;
        var html = "", nextBoundary = Infinity;
        for (var k = i; k < n && c[k].s <= t; k++) {
            if (c[k].e >= t) {
                if (c[k].h) html = html ? html + "<br>" + c[k].h : c[k].h;
                if (c[k].e < nextBoundary) nextBoundary = c[k].e;
            }
        }
        if (k < n && c[k].s < nextBoundary) nextBoundary = c[k].s;
        putSub(html);
        var wait;
        if (st !== "PLAYING") {
            wait = 500;
        } else if (isFinite(nextBoundary)) {
            // Wake at cue start/end; cap at 1000ms to reconcile against unreliable clocks or seeks
            wait = Math.max(40, Math.min(1000, Math.round(nextBoundary - t) + 15));
        } else {
            wait = 1000;
        }
        extTimer = setTimeout(tickExt, wait);
    }
    function startExt() {
        stopExt(true);
        tickExt();
    }
    function stopExt(keep) { clearTimeout(extTimer); extTimer = null; if (!keep) ext = null; }
    /* ---------- On-demand Audio VAD Subtitle Auto Sync ---------- */
    function isDialogueCue(html) {
        var txt = String(html || "").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();
        if (!txt) return false;
        if (/^[\s\[\(♪♫\-–—]*(\[[^\]]*\]|\([^\)]*\)|♪[^♪]*♪?)[\s\[\(♪♫\-–—]*$/.test(txt)) return false;
        if (/opensubtitles|subtitles?\s*by|synced\s*by|translated\s*by|www\.|\.com\b|\.org\b/i.test(txt)) return false;
        // Skip short ALL-CAPS on-screen text / title cards (e.g. "JAKARTA, 1998", "3 YEARS LATER")
        if (txt.length <= 32 && /[A-Z]/.test(txt) && !/[a-z]/.test(txt) && !/[?!]/.test(txt)) return false;
        return true;
    }
    function correlateVad(vad, cues) {
        if (!vad || !Array.isArray(vad.bins) || !cues || !cues.length) return { status: "short" };
        var step = vad.step || 100;
        var raw = vad.bins.filter(function (b) { return Array.isArray(b) && b.length >= 2 && b[0] >= 0; });
        if (vad.passthrough && raw.length < 30) return { status: "passthrough" };
        if (raw.length < 120) return { status: "short" };
        raw.sort(function (a, b) { return a[0] - b[0]; });
        // Keep only the latest contiguous playback segment (drop bins before a seek jump > 2 s)
        var startIdx = raw.length - 1;
        while (startIdx > 0 && (raw[startIdx][0] - raw[startIdx - 1][0]) <= 2000 && (raw[raw.length - 1][0] - raw[startIdx - 1][0]) <= 90000) {
            startIdx--;
        }
        var seg = raw.slice(startIdx);
        var segStart = seg[0][0], segEnd = seg[seg.length - 1][0];
        var N = Math.floor((segEnd - segStart) / step) + 1;
        if (N < 120) return { status: "short" };

        // Dense 100 ms energy array
        var energy = new Array(N);
        for (var i = 0; i < N; i++) energy[i] = 0;
        seg.forEach(function (b) {
            var idx = Math.round((b[0] - segStart) / step);
            if (idx >= 0 && idx < N && b[1] > energy[idx]) energy[idx] = b[1];
        });

        // Adaptive speech threshold from segment distribution
        var sortedE = energy.slice().sort(function (a, b) { return a - b; });
        var p25 = sortedE[Math.floor(N * 0.25)] || 0;
        var p85 = sortedE[Math.floor(N * 0.85)] || 0;
        var thr = Math.max(8, p25 + (p85 - p25) * 0.35);
        var aud = new Array(N), speechBins = 0;
        for (i = 0; i < N; i++) aud[i] = energy[i] >= thr ? 1 : 0;
        // Fill 1-bin (100 ms) micro-gaps inside speech
        for (i = 1; i < N - 1; i++) { if (!aud[i] && aud[i - 1] && aud[i + 1]) aud[i] = 1; }
        var bursts = 0, lastRise = -10;
        for (i = 0; i < N; i++) {
            if (aud[i]) speechBins++;
            if (aud[i] && (i === 0 || !aud[i - 1]) && (i - lastRise) >= 3) { bursts++; lastRise = i; }
        }
        var aMean = speechBins / N;
        if (bursts < 4 || aMean < 0.04 || aMean > 0.96) return { status: "quiet", bursts: bursts };

        // Build binary subtitle timeline over [segStart - MAX_SHIFT, segEnd + MAX_SHIFT]
        var MAX_SHIFT = 30000, pad = Math.floor(MAX_SHIFT / step);
        var subLen = N + pad * 2, subStart = segStart - pad * step;
        var sub = new Array(subLen);
        for (i = 0; i < subLen; i++) sub[i] = 0;
        var dlgCount = 0;
        for (var ci = 0; ci < cues.length; ci++) {
            var c = cues[ci];
            if (c.e < subStart || c.s > subStart + subLen * step) continue;
            if (!isDialogueCue(c.h)) continue;
            dlgCount++;
            var b0 = Math.max(0, Math.floor((c.s - subStart) / step));
            var b1 = Math.min(subLen - 1, Math.ceil((c.e - subStart) / step));
            for (var k = b0; k <= b1; k++) sub[k] = 1;
        }
        if (dlgCount < 3) return { status: "mismatch", score: 0, z: 0 };

        // Precompute audio variance
        var denA = 0;
        for (i = 0; i < N; i++) { var da = aud[i] - aMean; denA += da * da; }
        if (denA < 1e-6) return { status: "quiet", bursts: bursts };

        // Prefix sums of sub for O(1) window mean
        var pref = new Array(subLen + 1);
        pref[0] = 0;
        for (i = 0; i < subLen; i++) pref[i + 1] = pref[i] + sub[i];

        // Evaluate delay d = shift * step (positive delay = subtitles appear later, so aud[t] matches sub[t - d])
        var scores = [], bestScore = -2, bestShift = 0;
        for (var sh = -pad; sh <= pad; sh++) {
            var off = pad - sh;
            var sSum = pref[off + N] - pref[off];
            if (sSum < 3 || sSum > N - 3) { scores.push({ sh: sh, sc: 0 }); continue; }
            var sMean = sSum / N;
            var dot = 0;
            for (i = 0; i < N; i++) { if (aud[i] && sub[off + i]) dot++; }
            var num = dot - N * aMean * sMean;
            var denS = sSum * (1 - sMean);
            var sc = denS > 1e-6 ? num / Math.sqrt(denA * denS) : 0;
            scores.push({ sh: sh, sc: sc });
            if (sc > bestScore) { bestScore = sc; bestShift = sh; }
        }

        // Baseline mean & std outside +/- 2.5 s of best peak
        var excl = Math.round(2500 / step), sum = 0, sum2 = 0, cnt = 0;
        for (i = 0; i < scores.length; i++) {
            if (Math.abs(scores[i].sh - bestShift) <= excl) continue;
            var v = scores[i].sc;
            sum += v; sum2 += v * v; cnt++;
        }
        var mean = cnt ? sum / cnt : 0;
        var std = cnt > 1 ? Math.sqrt(Math.max(0, sum2 / cnt - mean * mean)) : 0;
        var z = std > 1e-6 ? (bestScore - mean) / std : 0;
        var delay = bestShift * step;
        if (bestScore >= 0.22 && z >= 3.0) {
            return { status: "ok", delayMs: delay, score: bestScore, z: z };
        }
        return { status: "mismatch", delayMs: delay, score: bestScore, z: z };
    }
    function tryNextOS() {
        if (!os || !os.list || !os.list.length) { TV.toast("No other subtitles available"); return; }
        var curLang = (ext && ext.lang) || wantLang(TV.pref("subLang") === "off" ? "auto" : TV.pref("subLang")) || "en";
        var tried = os.tried || {};
        var next = os.list.filter(function (o) { return o.lang === curLang && !tried[o.id]; })[0] ||
                   os.list.filter(function (o) { return !tried[o.id]; })[0];
        if (!next) { TV.toast("No more subtitles to try"); return; }
        setDelay(0);
        useOS(next);
    }
    function autoSyncSubs() {
        if (!ext || !ext.cues || !ext.cues.length) {
            TV.toast("Load an OpenSubtitles track first to Auto Sync");
            return;
        }
        if (!global.APLAndroid || !global.APLAndroid.audioVad) {
            TV.toast("Auto Sync requires the latest APK update — use Sync to a Line");
            return;
        }
        var vad = null;
        try { vad = JSON.parse(global.APLAndroid.audioVad() || "{}"); } catch (e) {}
        var res = correlateVad(vad, ext.cues);
        TV.log("subtitles auto-sync: " + JSON.stringify(res));
        if (res.status === "ok") {
            setDelay(res.delayMs);
            closePop();
            TV.toast(T("Subtitles synced ({d})", { d: fmtDelay() }));
            return;
        }
        if (res.status === "passthrough") {
            TV.toast("Auto Sync unavailable with HDMI passthrough — use Sync to a Line");
            return;
        }
        if (res.status === "short") {
            TV.toast("Play for ~15 seconds first, then tap Auto Sync");
            return;
        }
        if (res.status === "quiet") {
            TV.toast("Not enough dialogue yet — try Auto Sync during a talking scene");
            return;
        }
        closePop();
        var btns = [];
        var curLang = (ext && ext.lang) || "en";
        var hasOther = os && os.list && os.list.some(function (o) { return o.lang === curLang && !(os.tried && os.tried[o.id]); });
        if (hasOther) btns.push({ label: "Try Next Subtitle", run: tryNextOS });
        btns.push({ label: T("Sync to a Line"), run: function () { openPop("line"); } });
        btns.push({ label: T("Cancel"), run: function () {} });
        TV.alert({
            title: "Subtitle May Not Match",
            message: "Auto Sync couldn't match this subtitle to the video's audio. It may be for a different release or movie.",
            buttons: btns
        });
    }

    function setDelay(d) {
        delayMs = Math.max(-60000, Math.min(60000, d));
        TV.log("subtitle delay " + delayMs + " ms" + (ext ? " (OpenSubtitles)" : subsOn ? " (the video's own)" : ""));   // to follow it on the LG
        TV.player.subtitleDelay(delayMs);                  // the video's own subtitles move too
        if (ext) tickExt();
        refreshPop();
    }
    function fmtDelay() { var s = delayMs / 1000; return (s > 0 ? "+" : s < 0 ? "−" : "") + Math.abs(s).toFixed(2).replace(".", TV.lang === "fr" || TV.lang === "es" || TV.lang === "pl" || TV.lang === "it" ? "," : ".") + " s"; }

    /* ---------- the menus above the buttons (Apple TV style) ---------- */
    function subsItems() {
        var tr = TV.player.tracks(), subs = tr.filter(function (t) { return t.type === "TEXT"; }), curS = TV.player.currentTrack("TEXT"), items = [];
        items.push({ label: T("Off"), check: !subsOn && !ext, run: function () { TV.player.subtitlesOff(true); subsOn = false; stopExt(); putSub(""); closePop(); } });
        subs.forEach(function (s, i) {
            var tl = trackLabel(s, i);
            items.push({ label: tl.label, sub: tl.sub, check: subsOn && !ext && s.index === curS, run: function () {
                stopExt(); putSub(""); TV.player.subtitlesOff(false); TV.player.selectTrack("TEXT", s.index); subsOn = true; closePop();
            } });
        });
        if (mode === "vod") {
            items.push({ head: "Online Subtitles" });
            if (os.state === "idle") items.push({ label: T("Find Subtitles"), icon: "search", keep: true, run: function () { findOS(false); } });
            else if (os.state === "loading") items.push({ label: T("Searching…"), keep: true, run: function () {} });
            else if (os.state === "none") items.push({ label: T("None found for this video"), keep: true, run: function () {} });
            else if (os.state === "error") items.push({ label: T("Not available right now. Try again"), keep: true, run: function () { findOS(false); } });
            else {
                // your languages first (8 at most); the others behind "Other Languages"
                var mine = os.list.filter(function (o) { return o.rank < 9; }), others = os.list.length - Math.min(mine.length, 8);
                (os.expanded ? os.list.slice(0, 80) : mine.slice(0, 8)).forEach(function (o) {
                    var badge = o.exact ? T("Made for this file") : (o.relScore >= 25 ? "Release match" : "");
                    var subTxt = os.loadingId === o.id ? T("Downloading…") : [o.label && o.provider !== "opensubtitles" ? o.label : "", badge, o.release].filter(Boolean).join(" · ");
                    items.push({ label: o.name, sub: subTxt, check: ext && ext.id === o.id, keep: true, run: function () { useOS(o); } });
                });
                if (!os.expanded && others > 0) items.push({ label: T("Other Languages ({n})", { n: others }), keep: true, run: function () { os.expanded = true; } });
            }
            // SubSource and SubDL are only asked with their (free) keys: said here, where their subtitles would be
            var noKeys = [TV.load("subsourceKey", "") ? "" : "SubSource", TV.load("subdlKey", "") ? "" : "SubDL"].filter(Boolean);
            if (noKeys.length && os.state !== "loading") items.push({ label: "More Sources: " + noKeys.join(", "), sub: "Add a free API key in Settings › API Keys", keep: true, run: function () { TV.toast("Get a free key at " + noKeys.map(function (n) { return n === "SubSource" ? "subsource.net" : "subdl.com"; }).join(" / ") + ", then add it in Settings › API Keys", true); } });
        }
        if (mode === "vod" && os.state !== "loading" && (subsOn || ext || os.state === "ready")) {
            // the video's own subtitles wrong, foreign or broken: one press puts the best online match on
            items.push({ label: "Replace with Online Subtitles", sub: ext ? "Next best match online" : "Best match for this file online", icon: "search", keep: true, run: replaceWithOnline });
        }
        if (ext && os.list && os.list.some(function (o) { return !(os.tried && os.tried[o.id]); })) items.push({ label: "Try Next Subtitle", sub: "The next best online match", keep: true, run: tryNextOS });
        items.push({ head: T("Settings") });
        items.push({ label: T("Delay"), value: fmtDelay(), keep: true, run: function () { openPop("sync"); } });
        if (ext && ext.cues.length && global.APLAndroid && global.APLAndroid.audioVad) {
            items.push({ label: "Auto Sync (Audio)", sub: "Match subtitles to speech automatically", keep: true, run: autoSyncSubs });
        }
        if (ext && ext.cues.length) items.push({ label: T("Sync to a Line"), sub: T("OK the moment you hear it"), keep: true, run: function () { openPop("line"); } });
        items.push({ label: T("Subtitle Style"), run: function () { closePop(); styleMenu(); } });
        return items;
    }
    function audioItems() {
        var tr = TV.player.tracks(), audio = tr.filter(function (t) { return t.type === "AUDIO"; }), curA = TV.player.currentTrack("AUDIO");
        var codecs = { "audio/x-ac3": "Dolby Digital", "audio/ac3": "Dolby Digital", "audio/x-eac3": "Dolby Digital Plus", "audio/eac3": "Dolby Digital Plus", "audio/mpeg": "MPEG",
                       "audio/x-dts": "DTS", "audio/dts": "DTS", "audio/mp4a-latm": "AAC", "audio/aac": "AAC", "audio/x-opus": "Opus", "audio/opus": "Opus", "audio/x-truehd": "Dolby TrueHD" };
        var items;
        if (!audio.length) {
            var st = TV.player.stats() || {};
            items = [{ label: T("Sound of the Video"), sub: [codecName(st.acodec), chName(st.channels)].filter(Boolean).join(" · "), check: true, run: function () { closePop(); } }];
        } else items = audio.map(function (a, i) {
            var cn = codecs[String(a.codec).toLowerCase()] || String(a.codec || "").replace(/^audio\/(x-)?/i, "").toUpperCase();
            var extra = [a.channels ? (a.channels >= 8 ? "7.1" : a.channels >= 6 ? "5.1" : a.channels == 2 ? T("Stereo") : "") : "", cn].filter(Boolean).join(" · ");
            var tl = trackLabel(a, i);
            return { label: tl.label, sub: [tl.sub, extra].filter(Boolean).join(" · "), check: a.index === curA, run: function () {
                TV.player.selectTrack("AUDIO", a.index); TV.log("audio track " + a.index + " (" + a.lang + ")"); closePop();
            } };
        });
        // the language you hear now, for the next movies and episodes
        var now = null;
        audio.forEach(function (a) { if (a.index === curA) now = a; });
        var l = now && norm(now.lang);
        if (audio.length > 1 && l && LANG_NAMES[l] && wantLang(TV.pref("audioLang")) !== l) {
            items.push({ head: T("Settings") });
            items.push({ label: T("Always Start in {lang}", { lang: LANG_NAMES[l] }), sub: T("Movies and series that have it"), run: function () {
                TV.setPref("audioLang", l); TV.toast(T("Audio language: {lang}", { lang: LANG_NAMES[l] })); closePop();
            } });
        }
        return items;
    }

    /* ---------- the sound in your language from another version ----------
       A movie or an episode whose sound is not in the language you want (Settings > Audio Language), when another
       version of the same title is (VF, MULTI…): APL TV offers to switch to it, at the same moment. Asked once per
       title; the version chosen is remembered (like Versions on the title's page). */
    var versionAsked = {};
    function versionLang(v, want) {
        var c = D.catOf(v), text = (v.name || "") + " " + (c.name || "") + " " + (c.raw || "");
        if (/\bMULTI\b/i.test(text)) return 2;
        if (want === "fr" && /\b(VFF|VFQ|VFI|VF|TRUEFRENCH|FRENCH)\b/i.test(text)) return 3;
        if (norm(c.lang) === want && !/\b(VOSTFR|VOSTA|VOST|SUBS?|SUBBED|VO)\b/i.test(text)) return 3;
        return 0;
    }
    function offerVersion(audio) {
        var o = vod, it = o && o.item, vs = it && it.versions, want = wantLang(TV.pref("audioLang"));
        if (!open || !vs || vs.length < 2 || !want || want === "orig" || want === "none" || !LANG_NAMES[want]) return;
        var langs = audio.map(function (a) { return norm(a.lang); }).filter(function (l) { return l && l !== "und"; });
        if (!langs.length || langs.indexOf(want) >= 0) return;            // not known, or already there
        var key = (it.title || it.name || "") + ":" + (it.year || "");
        if (versionAsked[key]) return;
        var best = null, bestScore = 0;
        vs.forEach(function (v) { if (v.id === it.id) return; var sc = versionLang(v, want); if (sc > bestScore) { bestScore = sc; best = v; } });
        if (!best) return;
        versionAsked[key] = 1;
        var c = D.catOf(best), q = (String(best.name || "").match(/\b(4K|UHD|FHD|HD|MULTI|VFF|VFQ|VF|TRUEFRENCH|FRENCH)\b/gi) || []).join(" ");
        var what = [c.tag, q].filter(Boolean).join(" · ") || c.name || best.name, L = LANG_NAMES[want];
        if (TV.lang === "fr" && want === "fr") L = "français";
        TV.log("no " + want + " sound in this version: " + what + " offered");
        TV.alert({ title: T("No {lang} sound in this version", { lang: L }),
            message: T("“{title}” also exists in {lang} ({version}). Switch to it, at the same moment?", { title: o.title, lang: L, version: what }),
            buttons: [{ label: T("Watch in {lang}", { lang: L }), run: function () { switchVersion(best); } }, { label: T("Keep This Version") }] });
    }
    function switchVersion(v) {
        var o = vod;
        if (!o || !TV.detail || !TV.detail.playVersion) return;
        var pos = TV.player.position(), old = o.item, ep = o.ep;
        if (TV.traktSync && o._traktSession) {
            o._switchingVersion = true;
            TV.traktSync.onSeekOrSwitch(o._traktSession, "version");
        }
        v.versions = old.versions;
        D.preferVersion(v);
        TV.log("version switched for the sound");
        finish(true);
        if (!ep) D.forget(old);                            // its place is in the new version now
        setTimeout(function () { TV.detail.playVersion(v, ep, pos); }, 0);
    }

    /* ---------- Quality: the channel's versions (4K, FHD, HD…) and the stream's own qualities ---------- */
    function variantsOf(c) {
        if (!c) return [];
        if (c.variants && c.variants.length > 1) return c.variants;
        for (var i = 0; i < ctx.length; i++) if (ctx[i].variants && ctx[i].variants.some(function (v) { return v.id === c.id; })) return ctx[i].variants;
        /* #44: a channel opened from Favorites (Home's row too) or Recent is one version alone: its others are found in
           its own category, and the channels of the same name in your other categories join them (a "4K" category's
           SKY SPORTS MAIN EVENT beside the UK one's HD and FHD), best first */
        var cat = D.catalog();
        if (vMemo.id === c.id && vMemo.cat === cat) return vMemo.list;
        var mine = [c], seen = {};
        if (TV.pref("mergeQuality") && c.cat) {
            var g = D.channelsIn(c.cat);
            for (var j = 0; j < g.length; j++) if (g[j].variants && g[j].variants.some(function (v) { return v.id === c.id; })) { mine = g[j].variants.slice(); break; }
        }
        mine.forEach(function (v) { seen[v.id] = 1; });
        var key = c.key;
        if (key && cat && TV.pref("mergeQuality")) {
            var hid = D.isChanHidden;
            cat.live.chans.forEach(function (x) {
                if (x.key !== key || seen[x.id] || x.cat === c.cat) return;
                var ct = D.catOf(x);
                if (ct.off || (ct.adult && !TV.pref("showAdult")) || (hid && hid(x))) return;
                seen[x.id] = 1; mine.push(x);
            });
        }
        var rank = TV.smart && TV.smart.qualityRank ? TV.smart.qualityRank : function () { return 0; };
        vMemo = { id: c.id, cat: cat, list: mine.length < 2 ? [] : mine.sort(function (a, b) { return rank(b.q) - rank(a.q); }) };
        return vMemo.list;
    }
    var vMemo = {};
    function hasQuality() { return (mode === "live" && variantsOf(ch).length > 1) || !!(streamQ && streamQ.list.length > 1); }
    function watchQualities() {
        var pc = TV.player.current();
        if (pc !== qFor) { qFor = pc; streamQ = null; qAsked = false; }
        if (!pc || qAsked || TV.player.state() !== "PLAYING") return;
        qAsked = true;
        TV.player.qualities().then(function (q) {
            if (!open || TV.player.current() !== pc) return;
            var had = hasQuality();
            streamQ = q;
            if (q) TV.log("stream qualities: " + q.list.map(function (x) { return x.h ? x.h + "p" : mbps(x.bw); }).join(", ") + (q.native ? " (player)" : ""));
            if (hasQuality() !== had) { if (mode === "live") drawLive(); else { vb = null; drawVod(); } }
        });
    }
    function qName(q) { return q.h ? q.h + "p" + (q.h >= 2000 ? " · 4K" : q.h >= 1080 ? " · Full HD" : q.h >= 720 ? " · HD" : "") : mbps(q.bw); }
    function qualityItems() {
        var items = [], vs = mode === "live" ? variantsOf(ch) : [];
        if (vs.length > 1) {
            items.push({ head: T("Versions of This Channel") });
            vs.forEach(function (v) {
                items.push({ label: v.q || T("Standard"), sub: v.raw || v.name, check: !!ch && v.id === ch.id, run: function () {
                    closePop();
                    if (!ch || v.id === ch.id) return;
                    prevCh = ch; ch = v;
                    errBox.classList.remove("is-on");
                    drawLive(); show();
                    TV.live.playChannel(v, TV.player.FULL); if (onZap) onZap(v);
                } });
            });
        }
        if (streamQ && streamQ.list.length > 1) {
            items.push({ head: T("Stream Quality") });
            var pick = function (id) { return function () { closePop(); streamQ.current = id; stateBox.classList.add("is-on"); TV.player.setQuality(id); show(); }; };
            items.push({ label: T("Automatic"), sub: T("The best your connection allows"), check: streamQ.current === "auto", run: pick("auto") });
            streamQ.list.forEach(function (q) { items.push({ label: qName(q), sub: q.bw ? mbps(q.bw) : "", check: streamQ.current === q.id, run: pick(q.id) }); });
        }
        if (!items.length) items.push({ label: T("Only one quality"), run: function () { closePop(); } });
        return items;
    }

    /* ---------- Stream Info: what plays, as the player sees it (kept current while it is open) ---------- */
    function mbps(b) { b = +b || 0; return b >= 1e6 ? (b / 1e6).toFixed(b >= 1e7 ? 0 : 1) + " Mb/s" : Math.round(b / 1000) + " kb/s"; }
    var CODECS = [[/^(avc|h\.?264|x264)/, "H.264"], [/^(hvc|hev|h\.?265|x265)/, "HEVC"], [/^av0?1/, "AV1"], [/^vp0?9/, "VP9"], [/^vp0?8/, "VP8"],
                  [/^(mpeg2|mp2v|mpeg-2|mpeg2video)/, "MPEG-2"], [/^(mp4a\.(69|6b|40\.34)|mp3|mpga)/, "MP3"], [/^(mp4a|aac|mpeg4-generic)/, "AAC"],
                  [/^(ac-?3|dolby ?digital$)/, "Dolby Digital"], [/^(ec-?3|e-?ac-?3)/, "Dolby Digital Plus"], [/^ac-?4/, "Dolby AC-4"], [/^(true-?hd|mlp)/, "Dolby TrueHD"], [/^(dolby-vision|dv(h|a)[e1v])/, "Dolby Vision"],
                  [/^dts[-.]?(hd|h|l|ma)/, "DTS-HD"], [/^dts/, "DTS"], [/^opus/, "Opus"], [/^flac/, "FLAC"], [/^(mpeg|mp2|mp1)/, "MPEG"], [/^(pcm|lpcm|raw)/, "PCM"]];
    function codecName(c) {
        var x = String(c || "").toLowerCase().replace(/^(video|audio)\//, "").replace(/^(x-|vnd\.)/, "").trim();
        if (!x) return "";
        for (var i = 0; i < CODECS.length; i++) if (CODECS[i][0].test(x)) return CODECS[i][1];
        return x.toUpperCase();
    }
    function chName(n) { n = +n || 0; return n >= 8 ? "7.1" : n >= 6 ? "5.1" : n === 2 ? T("Stereo") : n === 1 ? "Mono" : n ? n + " ch" : ""; }
    function dvProfileOf(c) {
        var m = String(c || "").match(/^(?:dv[ha][e1v]|dav1)\.0?(\d{1,2})/i);
        return m ? "P" + m[1] : "";
    }
    function infoItems() {
        var s = TV.player.stats() || {}, items = [];
        var engine = mode === "vod" && !tsh && TV.player.comparisonEngine && TV.player.comparisonEngine();
        if (engine) {
            items.push({
                label: engine === "exo_sdr" ? "Switch to default ExoPlayer" : "Switch to experimental ExoPlayer SDR",
                sub: "This video only. Resumes here after a brief restart.",
                run: function () {
                    if (mode !== "vod" || TV.player.comparisonEngine() !== engine) return;
                    lastSeekAt = Date.now();  // this intentional restart is not a bandwidth stall
                    if (TV.traktSync && vod && vod._traktSession) TV.traktSync.onSeekOrSwitch(vod._traktSession, "engine");
                    if (!TV.player.comparePlayer(engine, subsOn && !ext)) return;
                    closePop();
                }
            });
        }
        function row(label, value) { if (value) items.push({ label: label, value: value, run: function () {} }); }
        var fps = +s.fps ? Math.round(+s.fps * 100) / 100 : 0;
        row(T("Picture"), s.w ? s.w + " × " + s.h + (fps ? " · " + T("{n} fps", { n: fps }) : "") : "");
        var vc = codecName(s.vcodec), hdr = s.hdr || "", dvp = dvProfileOf(s.vcodec);
        if (dvp && hdr && hdr.indexOf(dvp) < 0 && /dolby vision/i.test(hdr)) hdr += " " + dvp;
        var vf = vc && hdr && hdr.toLowerCase().indexOf(vc.toLowerCase()) === 0 ? hdr : [vc, hdr].filter(Boolean).join(" · ");
        row(T("Video Format"), vf);
        if (s.sdrOutput) row("Video output", s.sdrOutput);
        if (s.sdrDetection) row("SDR detection", s.sdrDetection);
        if (s.sdrBuffer) row("SDR Buffer", s.sdrBuffer);
        if (s.sdrColor) row("SDR Color", s.sdrColor);
        row("Decoder", s.vdec || "");
        row("Decoder Note", s.vdecNote || "");
        row(T("Video Bitrate"), +s.vbitrate > 0 ? mbps(s.vbitrate) : "");
        row(T("Sound"), [codecName(s.acodec), chName(s.channels), +s.rate ? (s.rate >= 1000 ? Math.round(s.rate / 100) / 10 : s.rate) + " kHz" : "", +s.abitrate > 0 ? mbps(s.abitrate) : ""].filter(Boolean).join(" · "));
        row(T("Connection Speed"), +s.bandwidth > 0 ? mbps(s.bandwidth) : "");
        row(T("Buffer"), s.buffered !== undefined && s.buffered >= 0 ? T("{n} s ahead", { n: Math.round(s.buffered) }) : "");
        row(T("Dropped Frames"), s.dropped !== undefined ? String(s.dropped) + (s.frames ? " / " + s.frames : "") : "");
        if (streamQ && streamQ.list.length > 1) row(T("Stream Quality"), streamQ.current === "auto" ? T("Automatic") : qName(streamQ.list.filter(function (q) { return q.id === streamQ.current; })[0] || {}));
        row(T("Stream"), [s.format || "", s.engine || ""].filter(Boolean).join(" · "));
        if (!engine && items.length < 2) items.unshift({ label: T("Waiting for the picture…"), run: function () {} });
        return items;
    }
    /* Picture Size: the whole picture (black bars if needed), stretched to the whole screen, or the shape the video asks for */
    function pictureItems() {
        var cur = TV.pref("pictureMode") || "fit";
        var items = [["fit", T("Fit to Screen"), T("The whole picture, with black bars if it is not 16:9")],
                ["fill", T("Fill the Screen"), T("Stretched to the whole screen, no black bars")],
                ["auto", T("Original Shape"), T("The shape the video asks for: for old 4:3 channels that look squeezed")]].map(function (m) {
            return { label: m[1], sub: m[2], check: m[0] === cur, run: function () { TV.setPref("pictureMode", m[0]); TV.player.setPicture(m[0]); closePop(); } };
        });
        if (mode === "vod" && TV.tone && TV.tone.session()) {
            items.unshift({ label:"Adjust SDR picture", sub:"Gamma, midtones, shadows and brightness", run:openTone });
        }
        return items;
    }

    function openTone() {
        var session = TV.tone.session();
        if (!session) { closePop(); return; }
        clearInterval(lineTimer);
        var before = TV.tone.fields.map(TV.tone.read);
        pop = { kind:"tone", session:session, index:0, before:before, values:before.slice(), compare:false };
        root.classList.add("is-tuning");
        popEl.className = "osd__pop is-on is-tone";
        popEl.innerHTML = "<div class='osd__pophead'>SDR picture</div><div class='osd__poplist'>" +
            TV.tone.fields.map(function (field, i) {
                return "<div class='osd__popitem' data-i='" + i + "'><span class='osd__poptxt'><b>" + esc(field.label) +
                    "</b></span><span class='tone-step' data-step='-1'>‹</span><em></em><span class='tone-step' data-step='1'>›</span></div>";
            }).join("") + ["Compare with saved", "Reset to defaults", "Save and close"].map(function (label, j) {
                return "<div class='osd__popitem tone-action' data-i='" + (TV.tone.fields.length+j) + "'><b>" + label + "</b></div>";
            }).join("") + "</div><div class='osd__pophint'></div>";
        updateTonePanel();
        show(0);
    }

    function updateTonePanel() {
        var listBox = popEl.querySelector(".osd__poplist"), rows = listBox.children;
        var fields = TV.tone.fields, values = pop.compare ? pop.before : pop.values;
        for (var i = 0; i < rows.length; i++) {
            rows[i].classList.toggle("is-focused", i === pop.index);
            if (i < fields.length) {
                var choices = fields[i].options;
                for (var j = 0; j < choices.length; j++) {
                    if (choices[j][0] === values[i]) rows[i].querySelector("em").textContent = choices[j][1];
                }
            }
        }
        rows[fields.length].querySelector("b").textContent = pop.compare ? "Show adjustments" : "Compare with saved";
        rows[fields.length + 2].querySelector("b").textContent = pop.compare ? "Keep saved picture" : "Save and close";
        popEl.querySelector(".osd__pophint").textContent = pop.compare ? "Showing saved picture" :
            (TV.player.state() === "PAUSED" ? "Resume to preview changes" : (touchUi() ? "Tap arrows to adjust · Back cancels" : "◀ ▶ Adjust  ·  Back cancels"));
        var row = rows[pop.index];
        if (row.offsetTop < listBox.scrollTop) listBox.scrollTop = row.offsetTop;
        else if (row.offsetTop + row.offsetHeight > listBox.scrollTop + listBox.clientHeight)
            listBox.scrollTop = row.offsetTop + row.offsetHeight - listBox.clientHeight;
    }

    function toneAction(i, step) {
        if (!pop || pop.kind !== "tone") return;
        var fields = TV.tone.fields;
        if (i < 0 || i >= fields.length + 3) return;
        pop.index = i;
        if (i < fields.length) {
            var choices = fields[i].options, cur = 0;
            for (var j = 0; j < choices.length; j++) if (choices[j][0] === pop.values[i]) cur = j;
            var next = step ? cur + step : (cur+1) % choices.length;
            if (next < 0 || next >= choices.length) { TV.sound.edge(); updateTonePanel(); return; }
            pop.values[i] = choices[next][0];
            pop.compare = false;
        } else if (i === fields.length) {
            pop.compare = !pop.compare;
        } else if (i === fields.length+1) {
            pop.values = fields.map(function (field) { return field.def; });
            pop.compare = false;
        } else if (pop.compare) {
            closePop(); return;
        }
        if (!TV.tone.apply(pop.session, pop.compare ? pop.before : pop.values)) {
            closePop(); TV.toast("SDR controls unavailable for this video"); return;
        }
        if (i === fields.length + 2) {
            var values = pop.values;
            pop.saved = true;
            fields.forEach(function (field, n) { if (TV.tone.read(field) !== values[n]) TV.setPref(field.key, values[n]); });
            closePop(); TV.toast("SDR picture saved"); return;
        }
        updateTonePanel();
    }
    function itemsFor(kind) { return kind === "subs" ? subsItems() : kind === "picture" ? pictureItems() : kind === "quality" ? qualityItems() : kind === "info" ? infoItems() : audioItems(); }
    var POP_TITLE = { subs: "Subtitles", picture: "Picture Size", quality: "Quality", info: "Stream Info", audio: "Audio" };
    var BTN_ICON = { restart: "restart", subs: "cc", audio: "speaker", versions: "list", quality: "quality", picture: "aspect", info: "info" };
    var BTN_LABEL = { restart: "Start Over", subs: "Subtitles", audio: "Audio", versions: "Versions", quality: "Quality", picture: "Picture Size", info: "Stream Info" };
    /* Sync to a line: the next words of the subtitles are shown, OK the moment you hear them said, and the delay is
       set from that (a quarter of a second taken off for the time the thumb takes). ◀ ▶ another line. */
    function lineFrom(t) {
        var c = ext ? ext.cues : [], i = 0;
        while (i < c.length && (c[i].s + delayMs < t || !c[i].h)) i++;
        return Math.min(i, Math.max(0, c.length - 1));
    }
    function lineStep(d) {
        var c = ext ? ext.cues : [], i = pop.line + d;
        while (i >= 0 && i < c.length && !c[i].h) i += d;
        if (i < 0 || i >= c.length) { TV.sound.edge(); return; }
        pop.line = i; TV.sound.tick(); refreshPop();
    }
    function lineHeard() {
        var c = ext && ext.cues[pop.line];
        if (!c) return;
        setDelay(Math.round((nowMs() - c.s - 250) / 50) * 50);
        TV.toast(T("Subtitles synced ({d})", { d: fmtDelay() }));
        openPop("subs");
    }
    var lineTimer = null;
    function openPop(kind) {
        clearInterval(lineTimer);
        pop = { kind: kind, index: 0 };
        if (kind === "line") {
            if (!ext || !ext.cues.length) { pop.kind = "subs"; kind = "subs"; }
            else { pop.line = lineFrom(nowMs() + 4000); lineTimer = setInterval(function () { if (pop && pop.kind === "line") refreshPop(); else clearInterval(lineTimer); }, 500); }
        }
        if (kind !== "sync" && kind !== "line") {
            var items = itemsFor(kind);
            for (var i = 0; i < items.length; i++) if (items[i].check) { pop.index = i; break; }
            if (items[pop.index] && items[pop.index].head) pop.index++;
        }
        refreshPop();
        show(0);
    }
    function closePop(silent) {
        if (pop && pop.kind === "tone") {
            root.classList.remove("is-tuning");
            if (!pop.saved) TV.tone.apply(pop.session, pop.before);
        }
        clearInterval(lineTimer);
        pop = null;
        if (popEl) { popEl.classList.remove("is-on"); popEl.innerHTML = ""; }
        // a phone: the button that opened the menu does not stay selected (a later tap would press it again)
        if (touchUi() && (zone === "icons" || zone === "tabs")) zone = mode === "live" ? "live" : "track";
        if (!silent && open) { drawBar(); show(); }
    }
    function touchUi() { return !!(document.body && document.body.classList.contains("is-touch")); }
    /* A tap on the picture, outside the buttons (touch.js): a menu open closes, or a button left selected lets go,
       and nothing else happens (true). Never presses the button that has the focus. False: the tap is the
       picture's own (play / pause). */
    function touchOutside() {
        if (!open) return true;
        if (pop) { closePop(); return true; }
        if (root.classList.contains("has-list")) { closeList(); return true; }
        if (zone === "icons" || zone === "tabs") { zone = mode === "live" ? "live" : "track"; drawBar(); show(); return true; }
        if (rateOpen) return true;
        return zone === "next";
    }
    /* A tap on the picture while the controls are hidden (phones): the controls, and nothing else */
    function touchShow() {
        if (!open || rateOpen) return;
        drawBar(); if (mode === "live") tickClock();
        show(mode === "vod" && TV.player.state() === "PAUSED" ? 0 : 3000);
    }
    function refreshPop() {
        if (pop && pop.kind === "tone") { updateTonePanel(); return; }
        if (!pop || !popEl) return;
        if (pop.kind === "sync") {
            popEl.innerHTML = "<div class='osd__pophead'>" + esc(T("Subtitle Delay")) + "</div><div class='osd__sync'><span>◀</span><b>" + esc(fmtDelay()) + "</b><span>▶</span></div>" +
                "<div class='osd__pophint'>" + esc(T("◀ ▶ 0.25 s (hold: faster) · a later subtitle: ▶ · OK: done")) + "</div>";
            popEl.className = "osd__pop is-on is-sync";
            return;
        }
        if (pop.kind === "line") {
            var cue = ext && ext.cues[pop.line], inS = cue ? Math.round((cue.s + delayMs - nowMs()) / 1000) : 0;
            popEl.innerHTML = "<div class='osd__pophead'>" + esc(T("Sync to a Line")) + "</div><div class='osd__line'><span>◀</span><b>" + (cue ? cue.h : "") + "</b><span>▶</span></div>" +
                "<div class='osd__pophint'>" + esc(T("OK the moment you hear these words")) + "<br>" +
                esc(inS > 0 ? T("Shown in {n} s with the delay of now", { n: inS }) : inS < 0 ? T("Shown {n} s ago with the delay of now", { n: -inS }) : T("Shown now")) + " · " + esc(T("◀ ▶ another line")) + "</div>";
            popEl.className = "osd__pop is-on is-sync is-line";
            return;
        }
        var items = pop.items = itemsFor(pop.kind);
        if (pop.index >= items.length) pop.index = items.length - 1;
        while (items[pop.index] && items[pop.index].head) pop.index++;
        var html = "<div class='osd__pophead'>" + esc(T(POP_TITLE[pop.kind] || "Audio")) + "</div><div class='osd__poplist'>";
        items.forEach(function (it, i) {
            if (it.head) { html += "<div class='osd__popsec'>" + esc(it.head) + "</div>"; return; }
            html += "<div class='osd__popitem" + (i === pop.index ? " is-focused" : "") + "' data-i='" + i + "'><span class='osd__popcheck'>" + (it.check ? TV.icon("check", 24) : "") + "</span>" +
                "<span class='osd__poptxt'><b>" + esc(it.label) + "</b>" + (it.sub ? "<small>" + esc(it.sub) + "</small>" : "") + "</span>" + (it.value ? "<em>" + esc(it.value) + "</em>" : "") + "</div>";
        });
        popEl.innerHTML = html + "</div>";
        popEl.className = "osd__pop is-on" + (pop.kind === "info" ? " is-info" : "");
        var f = popEl.querySelector(".is-focused"), listBox = popEl.querySelector(".osd__poplist");
        if (f && listBox) listBox.scrollTop = Math.max(0, f.offsetTop - listBox.clientHeight / 2 + f.offsetHeight / 2);
    }
    function popKey(code) {
        if (pop.kind === "tone") {
            if (TV.isBack(code)) { closePop(); return; }
            if (code === K.UP || code === K.DOWN) {
                var next = pop.index + (code === K.DOWN ? 1 : -1);
                if (next < 0 || next >= TV.tone.fields.length + 3) { TV.sound.edge(); return; }
                pop.index = next; TV.sound.tick(); updateTonePanel();
            } else if ((code === K.LEFT || code === K.RIGHT) && pop.index < TV.tone.fields.length) {
                toneAction(pop.index, code === K.RIGHT ? 1 : -1);
            } else if (code === K.PLAY || code === K.PLAYPAUSE || code === K.PAUSE) {
                if (code === K.PLAY) TV.player.resume();
                else if (code === K.PAUSE) TV.player.pause();
                else TV.player.toggle();
                updateTonePanel();
            }
            return;
        }
        if (pop.kind === "line") {
            if (code === K.LEFT || code === K.RIGHT) { lineStep(code === K.RIGHT ? 1 : -1); return; }
            if (TV.isBack(code) || code === K.UP || code === K.DOWN) { openPop("subs"); return; }
            return;
        }
        if (pop.kind === "sync") {
            if (code === K.LEFT || code === K.RIGHT) { var step = TV.isHeld() ? 1000 : 250; setDelay(delayMs + (code === K.RIGHT ? step : -step)); TV.sound.tick(); return; }
            if (TV.isBack(code) || code === K.UP || code === K.DOWN) { openPop("subs"); return; }
            return;
        }
        var items = pop.items || [], i = pop.index;
        if (code === K.UP || code === K.DOWN) {
            var d = code === K.UP ? -1 : 1, j = i + d;
            while (items[j] && items[j].head) j += d;
            if (j < 0 || j >= items.length) { TV.sound.edge(); return; }
            pop.index = j; TV.sound.tick(); refreshPop(); return;
        }
        if (TV.isBack(code) || code === K.LEFT || code === K.RIGHT) { closePop(); return; }
    }
    function popOk() {
        if (pop.kind === "tone") { toneAction(pop.index, 0); return; }
        if (pop.kind === "line") { lineHeard(); return; }
        if (pop.kind === "sync") { openPop("subs"); return; }
        var it = pop.items && pop.items[pop.index];
        if (it && it.run) it.run();
        if (it && it.keep && pop) refreshPop();
    }
    /* Subtitle style, from the player: size, colour, background, position (also in Settings) */
    function styleMenu() {
        function pickFrom(key, title) {
            TV.menu(title, SUB[key.replace("sub", "").toLowerCase()].map(function (o) {
                return { label: T(o[1]), check: TV.pref(key) === o[0], run: function () { TV.setPref(key, o[0]); applySubStyle(); sampleSub(); styleMenu(); } };
            }));
        }
        function nameOf(key) { var l = SUB[key.replace("sub", "").toLowerCase()]; for (var i = 0; i < l.length; i++) if (l[i][0] === TV.pref(key)) return T(l[i][1]); return ""; }
        sampleSub();
        TV.menu(T("Subtitle Style"), [
            { label: T("Size") + "  ·  " + nameOf("subSize"), run: function () { pickFrom("subSize", T("Size")); } },
            { label: T("Colour") + "  ·  " + nameOf("subColor"), run: function () { pickFrom("subColor", T("Colour")); } },
            { label: T("Background") + "  ·  " + nameOf("subBg"), run: function () { pickFrom("subBg", T("Background")); } },
            { label: T("Position") + "  ·  " + nameOf("subPos"), run: function () { pickFrom("subPos", T("Position")); } }
        ]);
    }

    var pipActive = false, pipReturnedAt = 0;
    function pipSupported() {
        var a = global.APLAndroid;
        try {
            return !!(TV.ANDROID && !TV.IOS && a && typeof a.setAutoPiPEnabled === "function" &&
                typeof a.supportsPiP === "function" && a.supportsPiP());
        } catch (e) { return false; }
    }
    function syncAutoPip() {
        if (!pipSupported()) return;
        var multi = TV.multiview && TV.multiview.isOpen && TV.multiview.isOpen();
        try { global.APLAndroid.setAutoPiPEnabled(TV.pref("autoPip") !== false && !multi); }
        catch (e) { TV.log("PiP preference unavailable"); }
    }
    if (TV.onPref) TV.onPref(function (key) { if (key === "autoPip") syncAutoPip(); });
    syncAutoPip();
    TV.pip = {
        supported: pipSupported,
        sync: syncAutoPip,
        active: function () { return pipActive; },
        _onChange: function (on) {
            var was = pipActive;
            pipActive = !!on;
            if (document && document.body) document.body.classList.toggle("is-pip", pipActive);
            if (pipActive && open) { cancelSwipeSeek(true); hideBar(); hideSkipPill(); hideCast(); }
            if (!pipActive && was) pipReturnedAt = Date.now();
        }
    };

    /* ---------- live ---------- */
    function liveIcons() {
        var s = TV.player.tracks().filter(function (t) { return t.type === "TEXT"; }).length, out = [];
        if (tsh) out.push("golive");                          // behind live: a button to catch up (no Stop key on many remotes)
        if (tsOn()) out.push("ts");
        if (s) out.push("subs");
        out.push("audio");
        if (hasQuality()) out.push("quality");
        out.push("picture", "info");
        return out;
    }
    function hasVodVersions() {
        return !!(vod && vod.item && ((TV.detail && TV.detail.hasVersions && TV.detail.hasVersions(vod)) || vod.item._sUrl || vod.item._imdb || (vod.item.versions && vod.item.versions.length > 1)));
    }
    function vodIcons() { return ["restart", "subs", "audio"].concat(hasVodVersions() ? ["versions"] : [], hasQuality() ? ["quality"] : [], ["picture", "info"]); }
    /* The live bar is made once per channel and patched: its text when the programme or the minutes change, the
       icons' focus as the remote moves (1.5.0.4 made the logo, the text and every icon again at each step and every
       15 s, every second in timeshift) */
    var lv = null;
    function drawLive() {
        if (!ch) return;
        if (!lv || lv.ch !== ch || lv.bar !== bar || bar.firstChild !== lv.logo) {
            var logo = el("div", "osd__logo");
            TV.logoBox(logo, ch);
            bar.innerHTML = "";
            bar.appendChild(logo);
            lv = { ch: ch, bar: bar, logo: logo, txt: el("div", "osd__txt"), box: null, html: null, iconSig: null };
            bar.appendChild(lv.txt);
        }
        var n = TV.epg.now(ch), cur = n && n.cur, next = n && n.next;
        var html = "<div class='osd__ch'><span class='badge'>" + ch.num + "</span><b>" + esc(ch.name) + "</b>" + (ch.q ? "<span class='badge'>" + esc(ch.q) + "</span>" : "") +
            (D.isFav(ch.id) ? "<span style='color:#ffd60a;display:flex'>" + TV.icon("star", 24) + "</span>" : "") + "</div>" +
            "<div class='osd__title'>" + esc(cur ? cur[2] : T("No programme information")) + "</div>" +
            (cur ? "<div class='osd__time'><span>" + TV.hhmm(cur[0]) + "</span><div class='bar'><i style='width:" + Math.round(TV.epg.progress(cur) * 100) + "%'></i></div><span>" + TV.hhmm(cur[1]) + "</span><span>" +
                esc(T("{n} min left", { n: Math.max(1, Math.round((cur[1] - Date.now()) / 60000)) })) + "</span></div>" : "") +
            (next ? "<div class='osd__next'>" + esc(T("Next")) + " · <b>" + TV.hhmm(next[0]) + "</b>  " + esc(next[2]) + "</div>" : "") + tsLine();
        if (lv.html !== html) { lv.html = html; lv.txt.innerHTML = html; }
        var icons = liveIcons();
        if (iconIndex >= icons.length) iconIndex = Math.max(0, icons.length - 1);
        var sig = icons.join(",") + (tsh && tsh.paused ? "|p" : "");
        if (!icons.length) { if (lv.box && lv.box.parentNode) lv.box.parentNode.removeChild(lv.box); lv.box = null; lv.iconSig = null; return; }
        if (lv.iconSig !== sig || !lv.box) {
            lv.iconSig = sig;
            var box = el("div", "pv__icons osd__liveicons");
            icons.forEach(function (k) {
                if (k === "golive") { box.appendChild(el("div", "pv__btn pv__btn--text", TV.icon("fwd10", 24) + "<span>" + esc(T("Back to Live")) + "</span>")); return; }
                box.appendChild(el("div", "pv__btn", TV.icon(k === "ts" ? (tsh && tsh.paused ? "play" : "pause") : BTN_ICON[k], 30)));
            });
            if (lv.box && lv.box.parentNode) bar.replaceChild(box, lv.box); else bar.appendChild(box);
            lv.box = box;
        }
        for (var i = 0; i < lv.box.childNodes.length; i++) lv.box.childNodes[i].classList.toggle("is-focused", zone === "icons" && i === iconIndex);
    }
    function live(c, context, closeCb, zapCb) {
        ch = c; ctx = context && context.length ? context : [c]; onClose = closeCb; onZap = zapCb;
        vod = null;
        openOsd("live");
        // the spinner as the channel is now (it may have started while the preview was loading), not the last time
        stateBox.classList.toggle("is-on", !!(TV.player.isBuffering() && TV.player.state() !== "PLAYING"));
        drawLive();
        show();
        TV.epg.ensure([c]);
    }
    function zapTo(c) {
        if (!c || (ch && c.id === ch.id)) return;
        if (tsh) tsLive(true);
        prevCh = ch; ch = c;
        errBox.classList.remove("is-on");
        drawLive(); show();
        TV.epg.ensure([c]);
        clearTimeout(zapTimer);
        // A short wait: pressing ▲ three times quickly opens only the third channel
        zapTimer = setTimeout(function () { TV.live.playChannel(c, TV.player.FULL); if (onZap) onZap(c); }, 380);
        if (root.classList.contains("has-list")) { vlist.refresh(); }
    }
    function zap(d) {
        var i = indexIn(ctx, ch);
        if (i < 0) i = 0;
        var n = ctx.length;
        if (n < 2) { TV.sound.edge(); return; }
        TV.sound.tick();
        zapTo(ctx[(i + d + n) % n]);
    }
    function indexIn(arr, c) { for (var i = 0; i < arr.length; i++) if (arr[i].id === c.id || (arr[i].variants && arr[i].variants.some(function (v) { return v.id === c.id; }))) return i; return -1; }
    var listMode = "chans", listCatName = "", listCats = [];
    function openCatList() {
        listMode = "cats";
        listCats = (TV.live && TV.live.categories ? TV.live.categories() : []).filter(function (x) { return x && x.id !== "pick"; });
        var head = list.firstChild;
        head.innerHTML = "<span>" + esc(T("Categories")) + "</span><small>" + listCats.length + "</small>";
        var closeBtn = el("div", "osd__catbtn", "✕");
        closeBtn.addEventListener("click", function (ev) { ev.stopPropagation(); closeList(); });
        head.appendChild(closeBtn);
        root.classList.add("has-list");
        vlist.set(listCats, 0);
        vlist.setActive(true);
        show(0);
    }
    function openList(catObj) {
        listMode = "chans";
        var curName = !catObj && !listCatName && TV.live && TV.live.currentCatName ? TV.live.currentCatName() : "";
        var cat = catObj || D.catOf(ctx[0] || ch);
        var title = (catObj && catObj.name) || listCatName || curName || (cat && cat.name) || T("Channels");
        var head = list.firstChild;
        head.innerHTML = "";
        var backBtn = el("div", "osd__catbtn", "‹ " + esc(T("Categories")));
        backBtn.addEventListener("click", function (ev) { ev.stopPropagation(); openCatList(); });
        var label = el("span", "osd__listtitle", esc(title));
        var cnt = el("small", "", String(ctx.length));
        head.appendChild(backBtn);
        head.appendChild(label);
        head.appendChild(cnt);
        root.classList.add("has-list");
        vlist.set(ctx, Math.max(0, indexIn(ctx, ch)));
        vlist.setActive(true);
        show(0);
        TV.epg.ensure(ctx.slice(Math.max(0, vlist.index - 5), vlist.index + 10));
    }
    function closeList() { listMode = "chans"; root.classList.remove("has-list"); show(1500); }

    function liveMenu() {
        var fav = D.isFav(ch.id);
        var items = [
            { label: fav ? T("Remove from Favorites") : T("Add to Favorites"), icon: fav ? "starLine" : "star", run: function () { var on = D.toggleFav(ch.id); TV.toast(on ? T("“{name}” added to Favorites", { name: ch.name }) : T("“{name}” removed from Favorites", { name: ch.name })); drawLive(); } },
            { label: T("Watch in Multiview"), icon: "grid", run: function () { var c = ch; finish(); TV.multiview.open([c]); } },
            TV.channelHideItem(ch)            // the one you are watching keeps playing; it leaves the lists
        ];
        if (liveIcons().indexOf("subs") >= 0) items.push({ label: T("Subtitles"), icon: "cc", run: function () { openPop("subs"); } });
        items.push({ label: T("Audio"), icon: "speaker", run: function () { openPop("audio"); } });
        if (hasQuality()) items.push({ label: T("Quality"), icon: "quality", run: function () { openPop("quality"); } });
        items.push({ label: T("Stream Info"), icon: "info", run: function () { openPop("info"); } });
        // the provider's replay: the programme on now, from its start (issue #10)
        var pnow = TV.epg.now(ch), pcur = pnow && pnow.cur;
        if (!tsh && pcur && TV.catchup && TV.catchup.can(ch, pcur[0])) items.unshift({ label: T("Start Over"), icon: "restart", run: function () {
            var c = ch, ctx0 = ctx; finish(); TV.catchup.play(c, pcur, function () { TV.live.play(c, ctx0); });
        } });
        if (tsh) items.unshift({ label: T("Back to Live"), icon: "fwd10", run: function () { tsLive(); } });
        else if (tsOn()) items.unshift({ label: T("Pause Live TV"), icon: "pause", run: function () { tsPause(); } });
        sleepItem(items);
        TV.menu(ch.num + "  " + ch.name, items);
    }

    /* ---------- timeshift: pause a channel, go back in it ----------
       ⏯ (or the bar's first button, or OK while paused) pauses: the helper service (js/helper.js) starts keeping the
       channel from that moment and the player then reads it from the service, so the provider sees one connection.
       While behind live: ◀ ▶ 10 s (held: 30 s), ⏯ pause again, ⏹ or Back to Live (menu) to catch up. Another channel,
       or leaving full screen, goes back to live and the service lets the channel go. */
    function tsOn() { return TV.pref("timeshift") !== false && !!TV.helper && !!TV.helper.tsStart && mode === "live"; }
    function tsSource(c) {
        var cur = TV.player.current(), u = (cur && cur.url) || D.streamUrl(c);   // the real address (a portal's already asked)
        if (/^https?:\/\/(127\.0\.0\.1|localhost)[:\/]/i.test(u)) return null;
        // an Xtream channel in HLS: its MPEG-TS address (the service keeps MPEG-TS)
        if (/\.m3u8(\?|$)/i.test(u)) { var src = D.sourceOf(c); if (src && src.type === "xtream") u = u.replace(/\.m3u8(\?|$)/i, ".ts$1"); else return null; }
        return /^https?:\/\//i.test(u) ? u : null;
    }
    /* The moment shown (ms since 1970): where the copy started plus how far the player went in it */
    function tsNow() {
        if (!tsh) return Date.now();
        if (tsh.paused || tsh.start === null || tsh.pos0 === null) return tsh.at;
        return Math.min(Date.now(), tsh.start + Math.max(0, TV.player.position() * 1000 - tsh.pos0));
    }
    function tsPlayFrom(t, thenPause) {
        var my = tsh;
        TV.helper.tsInfo(my.id).then(function (info) {
            if (tsh !== my) return;
            my.from = info.from || my.from; my.segs = info.segs || [];
            var start = my.segs.length ? my.segs[0] : t;
            my.segs.forEach(function (s) { if (s <= t) start = s; });
            my.start = start; my.pos0 = null; my.at = start; my.paused = false; my.wantPause = !!thenPause; my.busy = false;
            stateBox.classList.add("is-on");
            TV.live.playChannel(my.ch, TV.player.FULL, TV.helper.tsUrl(my.id, start), {
                onTime: function (ms) {
                    if (tsh !== my) return;
                    if (my.pos0 === null) my.pos0 = ms;
                    if (my.wantPause) { my.wantPause = false; my.at = tsNow(); my.paused = true; my.pausedAt = Date.now(); TV.player.pause(); stateBox.classList.remove("is-on"); drawLive(); show(0); }
                },
                onError: function () { if (tsh !== my) return false; tsLost(); return true; }
            });
            drawLive(); show(0);
        }, function () { if (tsh === my) tsLost(); });
    }
    function tsPause() {
        if (!tsOn() || !ch) return false;
        if (tsh) {
            if (tsh.busy) return true;
            if (tsh.paused) { tsResume(); return true; }
            tsh.at = tsNow(); tsh.paused = true; tsh.pausedAt = Date.now();
            TV.player.pause(); drawLive(); show(0);
            return true;
        }
        var url = tsSource(ch);
        if (!url) {
            /* the TV can't keep this channel (an M3U's HLS stream): the provider's replay, when it has one, is the way
               back in it; say so instead of a bare "not available" (issue #10) */
            var pn = TV.epg.now(ch), arch = pn && pn.cur && TV.catchup && TV.catchup.can(ch, pn.cur[0]);
            TV.log("timeshift: not for " + ch.name + " (" + (D.sourceOf(ch) || {}).type + ", " + (/\.m3u8/i.test(String((TV.player.current() || {}).url || D.streamUrl(ch))) ? "HLS" : "no address") + ")" + (arch ? ", replay offered" : ""));
            TV.toast(arch ? T("Pause isn't possible on this channel. Its replay is: Start Over in the menu, or a past programme in the TV guide.") : T("Pause is not available for this channel."), !!arch);
            return true;
        }
        var c = ch, t0 = Date.now(), my;
        TV.player.pause();
        my = tsh = { id: null, ch: c, at: t0, from: t0, segs: [], start: null, pos0: null, paused: true, pausedAt: t0, busy: true };
        drawLive(); show(0);
        TV.log("timeshift: pause " + c.name);
        function started(info) {
            if (tsh !== my) { TV.helper.tsStop(); return; }
            my.id = info.id; my.from = info.from || t0;
            tsPlayFrom(t0, true);                          // the first moment kept, paused
        }
        TV.helper.tsStart(url).then(started, function (e) {
            if (tsh !== my) return;
            if (e.old) {
                tsh = null; TV.player.resume(); drawLive();
                TV.toast(TV.ANDROID ? T("Pausing live TV needs the new version of the app (.apk) once.") : T("Pausing live TV needs the new install once (APL Launcher Setup or the new package)."), true);
                return;
            }
            // one connection at a time at some providers: the player lets go, the service tries again
            TV.log("timeshift: " + e.message + ", once more without the player");
            TV.player.stop();
            setTimeout(function () {
                if (tsh !== my) return;
                TV.helper.tsStart(url).then(started, function (e2) {
                    if (tsh !== my) return;
                    TV.log("timeshift: " + e2.message);
                    tsh = null; TV.toast(T("Pause is not available for this channel."));
                    TV.live.playChannel(c, TV.player.FULL); drawLive();
                });
            }, 700);
        });
        return true;
    }
    function tsResume() {
        if (!tsh || tsh.busy || !tsh.paused) return;
        // a short pause: the same stream goes on (the service waited for it); a long one: opened again where it was
        if (tsh.start !== null && tsh.pos0 !== null && Date.now() - tsh.pausedAt < 60000) {
            var pos = TV.player.position() * 1000;
            tsh.start = tsh.at; tsh.pos0 = pos; tsh.paused = false;
            TV.player.resume(); drawLive(); show();
            return;
        }
        tsPlayFrom(tsh.at, false);
    }
    function tsJump(dir) {
        if (!tsh || tsh.busy) return;
        if (tsTarget === null) tsTarget = tsNow();
        var step = TV.isHeld() ? 30000 : 10000;
        tsTarget = Math.max(tsh.from || 0, Math.min(Date.now(), tsTarget + dir * step));
        TV.sound.tick(); drawLive(); show(0);
        clearTimeout(tsJumpTimer);
        tsJumpTimer = setTimeout(function () {
            var t = tsTarget; tsTarget = null;
            if (!tsh || t === null) return;
            if (Date.now() - t < 6000) { tsLive(); return; }       // back at the live edge
            tsPlayFrom(t, false);
        }, 800);
    }
    function tsLive(quiet) {
        if (!tsh) return;
        var c = tsh.ch;
        tsh = null; tsTarget = null; clearTimeout(tsJumpTimer);
        TV.helper.tsStop();
        TV.log("timeshift: back to live");
        if (quiet) return;
        TV.live.playChannel(c, TV.player.FULL);
        if (open) { drawLive(); show(); }
    }
    function tsLost() {
        if (!tsh) return;
        TV.toast(T("The paused channel was lost: back to live."));
        tsLive();
    }
    function tsTick() {
        if (!tsh || !tsh.id || ++tsPoll % 3) return;
        var my = tsh;
        TV.helper.tsInfo(my.id).then(function (i) { if (tsh === my) { my.from = i.from || my.from; my.segs = i.segs || my.segs; if (i.err && !i.live) TV.log("timeshift: " + i.err); } },
                                     function () { if (tsh === my) tsLost(); });
    }
    function tsLine() {
        if (!tsh) return "";
        var now = Date.now(), from = Math.min(tsh.from || now, now - 1000), at = tsTarget !== null ? tsTarget : tsNow(), behind = Math.max(0, now - at);
        var pct = TV.clamp((at - from) / (now - from) * 100, 0, 100);
        var label = tsh.busy ? T("Pausing…") : behind < 4000 ? T("Live") : "−" + TV.duration(Math.round(behind / 1000));
        return "<div class='osd__ts" + (tsh.paused ? " is-paused" : "") + "'><span class='osd__tsicon'>" + TV.icon(tsh.paused ? "pause" : "play", 22) + "</span>" +
            "<div class='bar'><i style='width:" + pct.toFixed(1) + "%'></i></div><b>" + esc(label) + "</b></div>" +
            "<div class='osd__tshint'>" + esc(T("◀ ▶ 10 s  ·  Play/Pause  ·  ▲ Back to Live")) + "</div>";
    }

    function clearBufPill() {
        clearTimeout(bufTimer);
        bufTimer = null;
        stepDownAction = null;
        if (bufPill) { bufPill.classList.remove("is-on"); bufPill.textContent = ""; }
    }
    /* ---------- Skip Intro / Recap / Credits (IntroDB public API) ---------- */
    var INTRODB = "https://api.introdb.app/segments";
    function parseIntroSegments(j) {
        if (!j || typeof j !== "object") return [];
        var defs = [
            { key: "recap", label: "Skip Recap", done: "Skipped recap" },
            { key: "intro", label: "Skip Intro", done: "Skipped intro" },
            { key: "outro", label: "Skip Credits", done: "Skipped credits" }
        ];
        var out = [];
        for (var i = 0; i < defs.length; i++) {
            var d = defs[i], seg = j[d.key];
            if (!seg || typeof seg !== "object") continue;
            var s = typeof seg.start_sec === "number" ? seg.start_sec : (typeof seg.start_ms === "number" ? seg.start_ms / 1000 : NaN);
            var e = typeof seg.end_sec === "number" ? seg.end_sec : (typeof seg.end_ms === "number" ? seg.end_ms / 1000 : NaN);
            if (!isNaN(s) && !isNaN(e) && s >= 0 && e - s >= 3) {
                out.push({ kind: d.key, label: d.label, done: d.done, start: s, end: e });
            }
        }
        return out;
    }
    /* Kept on the device: an episode's marks for 60 days, "none yet" for 3 */
    function introOf(key) {
        var e = (TV.load("introSegs", {}) || {})[key];
        return e && Date.now() - e.at < (e.s.length ? 60 : 3) * 86400000 ? e.s : null;
    }
    function keepIntro(key, segs) {
        var m = TV.load("introSegs", {}) || {}, k;
        m[key] = { at: Date.now(), s: segs };
        k = Object.keys(m);
        if (k.length > 300) k.sort(function (a, b) { return m[a].at - m[b].at; }).slice(0, k.length - 300).forEach(function (x) { delete m[x]; });
        TV.save("introSegs", m);
    }
    function hideSkipPill() {
        skipCur = null;
        if (skipPill) { skipPill.classList.remove("is-on"); skipPill.innerHTML = ""; }
    }
    // position() also returns startup zero and optimistic seek targets. Only a
    // playback tick from this open may activate a segment, even with cached marks.
    function waitForSkipPosition(sec) {
        skipPosition = null;
        skipTargetMs = Math.floor((sec || 0) * 1000);
        hideSkipPill();
    }
    function clearSkipPill() {
        waitForSkipPosition(0);
        skipGen++;
        skipSegs = [];
        skipDismissed = {};
    }
    function fetchSkipSegments(o) {
        if (!o || !o.ep || !(o.ep.season > 0) || !(o.ep.episode > 0) || TV.pref("skipIntro") === false) return;
        var gen = skipGen, s = +o.ep.season, e = +o.ep.episode;
        subIds().then(function (ids) {
            if (gen !== skipGen || vod !== o || !ids || !ids.imdb) return;
            var cacheKey = ids.imdb + ":" + s + ":" + e;
            var kept = introOf(cacheKey);
            if (kept) {
                skipSegs = kept;
                checkSkipPill();
                return;
            }
            var url = INTRODB + "?imdb_id=" + encodeURIComponent(ids.imdb) + "&season=" + s + "&episode=" + e;
            TV.fetchJSON(url, { timeout: 10000 }).then(function (j) {
                var segs = parseIntroSegments(j);
                keepIntro(cacheKey, segs);
                if (gen !== skipGen || vod !== o) return;
                skipSegs = segs;
                if (segs.length) TV.log("introdb: " + cacheKey + " " + segs.map(function (x) { return x.kind + "=" + Math.round(x.start) + "-" + Math.round(x.end) + "s"; }).join(" "));
                checkSkipPill();
            }, function (err) {
                // 404: nobody marked this episode yet. Anything else is a failure: asked again at the next play.
                if (err && err.status === 404) keepIntro(cacheKey, []);
            });
        }, function () {});
    }
    function checkSkipPill() {
        if (pipActive || (pipReturnedAt && Date.now() - pipReturnedAt < 3000) || skipPosition === null || !open || mode !== "vod" || !vod || !skipSegs.length || TV.pref("skipIntro") === false || scrub || touchSeek || swipeSeek || pop || rateOpen || nextShown || (bufPill && bufPill.classList.contains("is-on"))) {
            if (skipCur) hideSkipPill();
            return;
        }
        var p = skipPosition;
        var hit = null;
        for (var i = 0; i < skipSegs.length; i++) {
            var seg = skipSegs[i];
            if (skipDismissed[seg.kind] && p < seg.start - 2) delete skipDismissed[seg.kind];
            if (skipDismissed[seg.kind]) continue;
            if (p >= seg.start && p < seg.end - 1.5) { hit = seg; break; }
        }
        if (!hit) { if (skipCur) hideSkipPill(); return; }
        if (skipCur && skipCur.kind === hit.kind && skipPill && skipPill.classList.contains("is-on")) return;
        skipCur = hit;
        if (!skipPill) return;
        var isTouch = !!(document.body && document.body.classList.contains("is-touch"));
        skipPill.innerHTML = TV.icon("fwd10", 24) + "<span>" + esc(T(hit.label)) + "</span>" + (isTouch ? "" : "<small>OK</small>");
        skipPill.classList.add("is-on");
        positionSkip();
    }
    function doSkipSegment() {
        if (!skipCur || mode !== "vod" || !vod) return;
        var seg = skipCur;
        skipDismissed[seg.kind] = 1;
        hideSkipPill();
        var dur = TV.player.duration ? TV.player.duration() : 0;
        var target = dur > 0 ? Math.min(seg.end, Math.max(0, dur - 1)) : seg.end;
        lastSeekAt = Date.now();
        TV.sound.select();
        TV.player.seekTo(target);
        TV.toast(T(seg.done));
    }
    /* ---------- movies and episodes ---------- */
    function vodPlay(o) {
        vod = o; ch = null; tracksDone = false; subsOn = false; scrub = null; vb = null; ext = null; delayMs = 0; os = { state: "idle", list: [] }; nextShown = false; ownLines = [];
        o._traktSession = o._traktSession || (TV.traktSync && TV.traktSync.createSession ? TV.traktSync.createSession(o) : null);
        o._switchingVersion = false;
        o._failedUrls = o._failedUrls || {};
        o._lastGoodPos = o.start || 0;
        clearBufPill();
        clearSkipPill();
        if (TV.stremio) {
            if (o.streamText) {
                if (TV.stremio.noteStreamMeta) TV.stremio.noteStreamMeta(o.url, o.streamText);
                TV.stremio._lastStreamText = o.streamText;
            } else if (!/^(stremio:|debrid:\/\/)/i.test(String(o.url || ""))) {
                TV.stremio._lastStreamText = "";
            }
        }
        if (TV.ANDROID && global.APLAndroid && global.APLAndroid.vodLog) {
            try {
                var uStr = String(o.url || "");
                var srcKind = /^stremio:/i.test(uStr) ? "stremio"
                    : /^debrid:\/\//i.test(uStr) ? "debrid"
                    : /^https?:/i.test(uStr) ? "http" : "other";
                var metaStr = String(o.streamText || "").replace(/[\r\n]+/g, " ").replace(/(https?|rtsp|rtmp|mms):\/\/\S+/gi, "<url>").trim().slice(0, 140);
                global.APLAndroid.vodLog("PLAY",
                    "vodPlayer=" + (TV.IOS ? "KSPlayer" : TV.pref("vodPlayer") === "exo_sdr" ? "exo_sdr" : "media3")
                    + " sdr4k=" + (TV.pref("sdr4kMode") === "4k" ? "4k" : "layout")
                    + " sdrWide=" + ((TV.pref("sdrColorMode") === "p3" || TV.pref("sdrColorMode") === "bt2020") ? TV.pref("sdrColorMode") : "bt709")
                    + " sdrWcg=" + (TV.pref("sdrWinColorMode") === "wide" ? "wide" : "default")
                    + " dvP7=" + (TV.pref("dvP7Mode") || "native")
                    + " afr=" + (TV.pref("matchFrameRate") || "off")
                    + " qual=" + (TV.pref("preferredQuality") || "highest")
                    + " start=" + Math.round(o.start || 0) + "s"
                    + " src=" + srcKind
                    + " alts=" + ((o.alts && o.alts.length) || 0)
                    + (metaStr ? (" meta=" + metaStr) : ""));
            } catch (eLog) {}
        }
        openOsd("vod");
        fetchSkipSegments(o);
        var start = o.start || 0;
        stateBox.classList.add("is-on");
        var usingAlt = null, playedFrames = 0, lastPosMs = -1, placeholderTries = 0, triedPlaceholder = {}, stremioRetries = 0, bufStalls = [];
        o._activeUrl = o.url;
        function offerStepDown() {
            if (vod !== o || !stateBox.classList.contains("is-on") || playedFrames < 3) return;
            var curUrl = (usingAlt && usingAlt.url) || o._activeUrl || o.url;
            var badLink = o._playedUrl || (TV.stremio && TV.stremio._lastLink) || curUrl;
            if (!/^(stremio:|debrid:\/\/)/i.test(String(curUrl || "")) || !TV.stremio || !TV.stremio.nextStepDown) return;
            var cand = TV.stremio.nextStepDown(curUrl, badLink);
            if (!cand || !cand.stream) return;
            var isTouch = !!(document.body && document.body.classList.contains("is-touch"));
            bufPill.textContent = "\u26A1 " + cand.label + (isTouch ? "" : "  \u00B7  OK");
            bufPill.classList.add("is-on");
            stepDownAction = function () {
                if (vod !== o) return;
                var resumePos = Math.max(0, TV.player.position ? TV.player.position() : 0);
                clearBufPill();
                if (TV.stremio.markFailed && badLink) TV.stremio.markFailed(badLink);
                if (TV.stremio.rememberComfort) TV.stremio.rememberComfort(cand.stream, curUrl);
                if (/^stremio:/i.test(String(curUrl || "")) && TV.stremio.choose) TV.stremio.choose(curUrl, cand.stream);
                popts.start = resumePos;
                popts.forceExo = false;
                playedFrames = 0;
                lastPosMs = -1;
                bufStalls = [];
                stateBox.classList.add("is-on");
                errBox.classList.remove("is-on");
                TV.toast(cand.label + "\u2026");
                TV.player.play(/^stremio:/i.test(String(curUrl || "")) ? curUrl : cand.stream.link, popts);
            };
        }
        var popts = {
            // another address waiting (a replay's): the first one refused is given up at once, not after a minute of tries
            quickFail: !!(o.alts && o.alts.length),
            live: false, start: start, rect: TV.player.FULL, uhd: /\b(4K|UHD|2160P?)\b/i.test((o.item && o.item.name) || "") || /\b(4K|UHD)\b/i.test((TV.data.catOf(o.item || {}).name) || ""),
            onReady: function () { setTimeout(applyTrackPrefs, 0); },
            onPositionPending: waitForSkipPosition,
            onReconnect: function () {
                waitForSkipPosition(0);
                stateBox.classList.add("is-on"); tracksDone = false;
                if (playedFrames < 3) { playedFrames = 0; lastPosMs = -1; }
            },
            onBuffering: function (b) {
                stateBox.classList.toggle("is-on", !!b);
                if (!b) { clearBufPill(); return; }
                if (playedFrames < 3 || Date.now() - lastSeekAt < 4000) return;
                var now = Date.now();
                bufStalls = bufStalls.filter(function (t) { return now - t < 60000; });
                bufStalls.push(now);
                if (bufStalls.length >= 3) {
                    offerStepDown();
                } else if (!bufTimer) {
                    bufTimer = setTimeout(function () { bufTimer = null; offerStepDown(); }, 8000);
                }
            },
            // the picture moves: no spinner and no error left over it (a slow start had shown "timeout" first)
            onPlaying: function () {
                stateBox.classList.remove("is-on"); errBox.classList.remove("is-on"); clearBufPill();
                if (!tracksDone) setTimeout(applyTrackPrefs, 600);
                var curUrl = (usingAlt && usingAlt.url) || o._activeUrl || o.url;
                o._activeUrl = curUrl;
                var isAddonOrDebrid = /^(stremio:|debrid:\/\/)/i.test(String(curUrl || ""));
                o._playedUrl = (isAddonOrDebrid && TV.stremio && TV.stremio._lastLink) ? TV.stremio._lastLink : curUrl;
                // Detect short (<45s) Debrid/Stremio "torrent is being downloaded" placeholder clip on full movies/episodes
                var dur = TV.player.duration ? TV.player.duration() : 0;
                if (isAddonOrDebrid && dur > 0 && dur < 45 && !o.noResume && o.item && (o.item.kind === "movie" || o.item.kind === "series")) {
                    o._isPlaceholder = true;
                    var badLink = o._playedUrl || curUrl;
                    if (TV.stremio && TV.stremio.markFailed && badLink) TV.stremio.markFailed(badLink);
                    var alreadyTried = !!triedPlaceholder[badLink];
                    triedPlaceholder[badLink] = 1;
                    placeholderTries++;
                    TV.log("osd: short (" + Math.round(dur) + "s) Debrid downloading placeholder detected (try " + placeholderTries + ")");
                    if (!alreadyTried && placeholderTries <= 5) {
                        if (o.alts && o.alts.length && vod === o) {
                            var nx = o.alts.shift();
                            usingAlt = nx;
                            o._activeUrl = nx.url;
                            o._isPlaceholder = false;
                            playedFrames = 0;
                            lastPosMs = -1;
                            if (!o.alts.length) popts.quickFail = false;
                            TV.toast("Not cached on Debrid · trying next link…");
                            TV.player.play(nx.url, popts);
                            return;
                        }
                        if (/^stremio:/i.test(String(curUrl || "")) && TV.stremio && TV.stremio.forget) {
                            TV.stremio.forget(curUrl);
                            o._isPlaceholder = false;
                            playedFrames = 0;
                            lastPosMs = -1;
                            TV.toast("Not cached on Debrid · trying next link…");
                            TV.player.play(curUrl, popts);
                            return;
                        }
                    }
                    TV.player.stop();
                    error(T("This video cannot be played."), "Not cached on Debrid", T("Try another version of it, if there is one."));
                    return;
                }
                o._isPlaceholder = false;
                tell("start");
                if (usingAlt && o.onAltPlays) { o.onAltPlays(usingAlt); usingAlt = null; }
            },
            onTime: function (ms) {
                stateBox.classList.remove("is-on"); errBox.classList.remove("is-on"); clearBufPill();
                var curMs = typeof ms === "number" ? ms : -1;
                // Some players start at the beginning for a few ticks before
                // applying the resume seek. Ignore those ticks without a timer.
                if (curMs > 0 && isFinite(curMs) && curMs >= skipTargetMs) {
                    skipTargetMs = 0;
                    skipPosition = curMs / 1000;
                } else skipPosition = null;
                checkSkipPill();
                if (curMs > 0 && curMs > lastPosMs) {
                    lastPosMs = curMs;
                    if (curMs >= 5000) o._lastGoodPos = Math.floor(curMs / 1000);
                    if (++playedFrames >= 3) {
                        popts.quickFail = false;
                        if (playedFrames === 3 && !o._isPlaceholder && TV.traktSync && o._traktSession) {
                            TV.traktSync.onConfirmedStart(o._traktSession, curMs / 1000, TV.player.duration ? TV.player.duration() : 0);
                        }
                    }
                }
            },
            onSubtitle: function (s) { if (s && s.text && !ext && ownLines.length < 200 && ownLines[ownLines.length - 1] !== s.text) ownLines.push(s.text); if (subsOn && !ext) showSub(s); },
            onEnded: function () {
                o.ended = true;
                save(true);
                if (o.next && o.onEpisode && TV.pref("autoNext")) {
                    var n = o.next.ep, cb = o.onEpisode;
                    finish(true);
                    cb(n);
                } else if (!o.ep && o.item && !o.noResume && TV.taste) {
                    openRatePrompt(o);
                } else {
                    finish();
                }
            },
            onError: function (e) {
                waitForSkipPosition(0);
                stateBox.classList.remove("is-on"); clearBufPill();
                // Back in the list of a Stremio title's streams: nothing plays, the player closes
                if (e === "cancelled") { finish(); return; }
                var curUrl = (usingAlt && usingAlt.url) || o._activeUrl || o.url;
                var rateHold = /^(TorBox|Real-Debrid) API cooling down$/.exec(String(e));
                if (rateHold || e === "TorBox API access denied by plan") {
                    var blockedPrefix = rateHold && rateHold[1] === "Real-Debrid" ? "debrid://rd/" : "debrid://tb/";
                    // A direct pick may have an independent IPTV or RD fallback. Never mark a good hash bad.
                    var next = (o.alts || []).filter(function (a) {
                        return a && a.url && !/^stremio:/i.test(a.url) && a.url.toLowerCase().indexOf(blockedPrefix) !== 0;
                    });
                    if (vod === o && next.length) {
                        usingAlt = next.shift();
                        o.alts = next;
                        o._activeUrl = usingAlt.url;
                        if (o.onAlt) o.onAlt(usingAlt);
                        TV.player.play(usingAlt.url, popts);
                        return;
                    }
                    if (rateHold) {
                        error(rateHold[1] + " temporarily unavailable", "Requests are paused to protect your account.",
                            "Try again later or select another provider in Versions.");
                        return;
                    }
                    error("TorBox denied API access", "The current TorBox plan does not allow this request.",
                        "Check your TorBox account and API key, or choose another provider in Versions.");
                    return;
                }
                // Alternate stream fallback: if a Stremio/Debrid link failed before playing stably, mark it failed and auto-try the next link
                // Skip redundant retries when resolve() already exhausted all candidates so o.alts (e.g. IPTV) plays immediately
                var errExhausted = /All available links were uncached|No playable stream found|found nothing that plays on a TV|only found torrents|no longer there/i.test(String(e || ""));
                if (playedFrames < 3 && vod === o && /^(stremio:|debrid:\/\/)/i.test(String(curUrl || "")) && stremioRetries < 4 && !errExhausted && TV.stremio) {
                    var badLink = o._playedUrl || TV.stremio._lastLink || curUrl;
                    stremioRetries++;
                    if (TV.stremio.markFailed && badLink) TV.stremio.markFailed(badLink);
                    if (/^stremio:/i.test(String(curUrl || "")) && TV.stremio.forget) {
                        TV.stremio.forget(curUrl);
                        popts.forceExo = false;
                        playedFrames = 0;
                        lastPosMs = -1;
                        stateBox.classList.add("is-on"); errBox.classList.remove("is-on");
                        TV.toast("Link unavailable \u00B7 trying next\u2026");
                        TV.player.play(curUrl, popts);
                        return;
                    }
                }
                // Only fall back to an alternate link if the current link failed before playing stably
                if (playedFrames < 3 && o.alts && o.alts.length && vod === o) {
                    var a = o.alts.shift();
                    usingAlt = a;
                    o._activeUrl = a.url;
                    playedFrames = 0;
                    lastPosMs = -1;
                    if (!o.alts.length) popts.quickFail = false;
                    if (o.onAlt) o.onAlt(a);
                    stateBox.classList.add("is-on"); errBox.classList.remove("is-on");
                    TV.player.play(a.url, popts);
                    return;
                }
                // a format the screen cannot decode (HEVC 10-bit on a small Android box, AV1 on Shield TV, an old Samsung…)
                var dec = /DECOD|FORMAT_UNSUPPORTED|NOT_SUPPORTED/i.test(String(e));
                // fork: automatically fall back to an external Android video player for this video only (passing English OpenSubtitles URL if available)
                if (dec && global.APLAndroid && typeof global.APLAndroid.openExternal === "function") {
                    var cur = TV.player.current && TV.player.current(), realUrl = (cur && cur.url) || o.url;
                    if (realUrl && /^https?:\/\//i.test(realUrl)) {
                        TV.log("osd: decode failed, opening in external player");
                        var title0 = o.title || "", wantSub = TV.pref("subLang") !== "off";
                        var subPromise = !wantSub ? Promise.resolve("") :
                            (ext && ext.url ? Promise.resolve(ext.url) :
                             osTarget().then(function (u) { return u ? TV.fetchJSON(u, { timeout: 3000 }) : null; }).then(function (j) {
                                 var subs = (j && j.subtitles) || [];
                                 var hit = subs.filter(function (s) { return s && s.url && norm(s.lang) === "en"; })[0];
                                 return hit ? hit.url : "";
                             }, function () { return ""; }));
                        finish();
                        TV.toast("Opening in external player…");
                        Promise.race([subPromise, new Promise(function (r) { setTimeout(function () { r(""); }, 3000); })]).then(function (subUrl) {
                            try { global.APLAndroid.openExternal(realUrl, title0, subUrl || ""); }
                            catch (e2) { global.APLAndroid.openExternal(realUrl, title0); }
                        });
                        return;
                    }
                }
                // refused right after a video of the same provider was left (#27: Next pressed before the end)
                if (/^held /.test(String(e))) { error(T("Your provider still counts the video you just left."), String(e), T("With an account for one screen, wait a few minutes, then try again.")); return; }
                error(dec ? T("This screen cannot decode this video.") : T("This video cannot be played."), String(e),
                      dec ? T("Try another version of it, if there is one.") : T("Try again later, or try another version if there is one."));
            }
        };
        TV.player.play(o.url, popts);
        // the series' (or movie's) picture for the "next episode" card: never a picture of the episode
        o.art = o.item && TV.sized(o.item.backdrop || "", "w780");
        TV.meta.lookup(o.noResume ? null : o.item).then(function (m) {
            if (!m || vod !== o) return;
            if (m.backdrop) o.art = TV.sized(m.backdrop, "w780");
            TV.meta.certs(o.item.kind === "series" ? "tv" : "movie", m.tmdbId).then(function (c) {
                o.age = TV.meta.certBadge(c);
                if (vod === o && vb && vb.age) vb.age.innerHTML = o.age;
            });
        });
        drawVod(); show();
        clearInterval(saveTimer);
        saveTimer = setInterval(function () { save(false); tell("progress"); }, 10000);
    }
    /* Your Jellyfin or Emby server hears where you are: once the picture moves, every 10 s, and once when
       the video stops (other sources: js/media.js sends nothing). A video that never started tells nothing. */
    function tell(event) {
        if (!vod || !TV.media || !TV.media.report || vod.told === "stop") return;
        if (event === "start" ? vod.told : !vod.told) return;
        var dur = TV.player.duration(), key = vod.resumeKey, pos = TV.player.position();
        // not really under way yet (a resume still jumping to its point, Back pressed at once): as save() does,
        // the resume point stays, so the server is told where the video started, never 0
        if (event !== "start" && !vod.ended && pos < 5) { if (event === "progress") return; pos = vod.start || 0; }
        vod.told = event === "stop" ? "stop" : "start";
        // finished: its whole length, so the server counts it as watched with its own settings
        TV.media.report(vod._activeUrl || vod.url, event, vod.ended && dur ? dur : pos).then(function (ok) {
            // the server has where you stopped: marked unwatched there later, it goes here too (js/data.js)
            if (ok && event === "stop" && D.serverHas) D.serverHas([key]);
        });
    }
    /* Where you are, every 10 s. Finished (past 94 %): marked watched; an episode's series then waits on the next one */
    function save(ended) {
        if (!vod || vod.noResume || vod._isPlaceholder) return;
        var pos = TV.player.position(), dur = TV.player.duration();
        var activeUrl = String(vod._activeUrl || vod.url || "");
        var isAddon = /^(stremio:|debrid:\/\/)/i.test(activeUrl);
        var prevR = D.resumeOf ? D.resumeOf(vod.resumeKey) : null;
        if (!dur || pos < 5 || (isAddon && dur < 45) || (prevR && prevR.dur >= 300 && dur < 45)) return;
        var done = ended || (D.finished ? D.finished(pos, dur, !vod.ep) : pos > dur * 0.85), base = { item: vod.item.id, ep: vod.ep ? vod.ep.id : null };
        // Never persist raw HTTP/Xtream URLs containing user/password credentials in history; only keep logical debrid/stremio/media URIs
        var rawStream = String(vod._playedUrl || "");
        var safeStream = /^(debrid:\/\/|stremio:|media:)/i.test(rawStream) ? rawStream : "";
        var rec = done
            ? { pos: dur, dur: dur, item: base.item, ep: base.ep, done: true }
            : { pos: pos, dur: dur, item: base.item, ep: base.ep, epLabel: vod.sub || "" };
        if (safeStream && !done) {
            rec.streamUrl = safeStream;
            var sTxt = (TV.stremio && TV.stremio._lastStreamText) || vod.streamText || "";
            if (sTxt) rec.streamText = String(sTxt).slice(0, 220);
        }
        // Save only small, already available descriptors alongside progress. No lookup on playback.
        if (TV.taste && vod.item && (done || pos >= 300)) {
            if (!vod.tasteFacts) {
                var known = TV.meta && TV.meta.known && TV.meta.known(vod.item);
                vod.tasteFacts = TV.taste.facts(vod.item, known, TV.homeRef && TV.homeRef(vod.item, known));
            }
            rec.taste = vod.tasteFacts;
        }
        var series = null;
        if (vod.ep) {
            if (done && vod.next) series = { taste: rec.taste, pos: 0, dur: 0, item: base.item, ep: vod.next.ep.id, epLabel: vod.next.label, series: true, upNext: true };
            else if (done) series = { taste: rec.taste, pos: dur, dur: dur, item: base.item, ep: base.ep, epLabel: vod.sub || "", series: true, done: true };
            else series = { taste: rec.taste, pos: pos, dur: dur, item: base.item, ep: base.ep, epLabel: vod.sub || "", series: true };
        }
        D.setResume(vod.resumeKey, rec, series && vod.item.id, series);      // both in one write of the history
    }

    /* The bar, built once per video; a press only changes what moved */
    var vb = null, touchSeek = null, swipeSeek = null;
    function vodTabs() {
        var t = [];
        if (vod.ep) {
            if (vod.prev) t.push({ id: "prev", label: T("Previous Episode"), icon: "back10" });
            if (vod.next) t.push({ id: "next", label: T("Next Episode"), icon: "fwd10" });
        } else t.push({ id: "restart", label: T("Start Over"), icon: "restart" });
        return t;
    }
    function buildVodBar() {
        var tabs = vodTabs(), kinds = vodIcons();
        bar.innerHTML = "<div class='pv'><div class='pv__top'><div class='pv__titles'><div class='pv__subline'><span class='pv__age'></span><span class='pv__sub'></span></div><div class='pv__title'></div></div>" +
            "<div class='pv__icons'>" + kinds.map(function (k) { var lb = BTN_LABEL[k] || k; return "<div class='pv__btn' role='button' aria-label='" + esc(lb) + "' title='" + esc(lb) + "'>" + TV.icon(BTN_ICON[k], 30) + "</div>"; }).join("") + "</div></div>" +
            "<div class='osd__seek'><div class='bar'><i></i><em></em><span class='osd__chmarks'></span><b class='osd__bubble'><img class='osd__trick' alt=''><span></span><small></small><strong class='osd__bchap'></strong></b><u></u></div></div>" +
            "<div class='pv__times'><span class='osd__now'></span><span class='pv__pp'></span><span class='pv__end'></span><span class='osd__left'></span></div>" +
            "<div class='pv__tabs'>" + tabs.map(function (t) { return "<div class='pv__tab'>" + esc(t.label) + "</div>"; }).join("") + "</div></div>";
        var q = function (s) { return bar.querySelector(s); };
        vb = { root: bar.firstChild, age: q(".pv__age"), pp: q(".pv__pp"), title: q(".pv__title"), sub: q(".pv__sub"), now: q(".osd__now"), left: q(".osd__left"), end: q(".pv__end"),
               fill: q(".bar i"), range: q(".bar em"), chmarks: q(".osd__chmarks"), bubble: q(".osd__bubble"), trick: q(".osd__trick"), bt: q(".osd__bubble span"), bd: q(".osd__bubble small"), bchap: q(".osd__bchap"), dot: q(".bar u"), seek: q(".osd__seek"),
               icons: [].slice.call(bar.querySelectorAll(".pv__btn")), tabs: [].slice.call(bar.querySelectorAll(".pv__tab")), tabDefs: tabs, kinds: kinds, last: {} };
        vb.title.textContent = vod.title;
        vb.sub.textContent = vod.sub || "";
        vb.age.innerHTML = vod.age || "";
    }
    var trickGen = 0, trickCache = Object.create(null), trickOrder = [], TRICK_MAX = 24, lastBubblePct = 0;
    function clearTrickCache() { trickGen++; trickCache = Object.create(null); trickOrder = []; }
    function positionBubble(pct) {
        if (!vb || !vb.bubble) return;
        lastBubblePct = pct;
        var barW = vb.seek ? vb.seek.clientWidth : 0;
        var bubW = vb.bubble.offsetWidth || 0;
        var clamped = pct;
        if (barW > 0 && bubW > 0) {
            var halfPct = Math.min(50, (bubW / 2 / barW) * 100);
            clamped = TV.clamp(pct, halfPct, 100 - halfPct);
        }
        vb.bubble.style.left = clamped + "%";
    }
    function chapterAt(list, sec) {
        if (!Array.isArray(list) || !list.length) return null;
        var hit = null;
        for (var i = 0; i < list.length; i++) {
            var c = list[i];
            if (c && typeof c.start === "number" && c.start <= sec) hit = c;
            else if (c && c.start > sec) break;
        }
        return hit;
    }
    function renderChapterMarks(dur) {
        if (!vb || !vb.chmarks) return;
        var chs = vod && Array.isArray(vod.chapters) ? vod.chapters : null;
        var sig = (chs && dur > 0) ? (chs.length + ":" + Math.round(dur)) : "";
        if (vb.last.chSig === sig) return;
        vb.last.chSig = sig;
        if (!sig) { vb.chmarks.innerHTML = ""; return; }
        var html = "";
        for (var i = 0; i < chs.length; i++) {
            var s = chs[i] && chs[i].start;
            if (typeof s === "number" && s > 0 && s < dur) {
                html += "<i class='osd__chmark' style='left:" + (TV.clamp(s / dur, 0, 1) * 100).toFixed(2) + "%'></i>";
            }
        }
        vb.chmarks.innerHTML = html;
    }
    function loadTrickFrame(sec) {
        if (!vb || !vb.trick) return;
        // Always bump trickGen so any earlier in-flight frame load is invalidated even on cache hit or missing frame.
        var myGen = ++trickGen, myVod = vod;
        var tp = vod && vod.trickplay;
        if (!tp || typeof tp.urlFor !== "function") { vb.trick.style.display = "none"; return; }
        var step = Math.max(1, tp.interval || 10);
        var bucket = Math.floor(Math.max(0, sec) / step) * step;
        var url = tp.urlFor(bucket);
        if (!url) { vb.trick.style.display = "none"; return; }
        if (trickCache[url]) {
            vb.trick.src = url;
            vb.trick.style.display = "block";
            positionBubble(lastBubblePct);
            return;
        }
        var img = new Image();
        img.onload = function () {
            if (myGen !== trickGen || vod !== myVod || (!scrub && !touchSeek) || !vb || !vb.trick) return;
            trickCache[url] = 1;
            trickOrder.push(url);
            while (trickOrder.length > TRICK_MAX) delete trickCache[trickOrder.shift()];
            vb.trick.src = url;
            vb.trick.style.display = "block";
            positionBubble(lastBubblePct);
        };
        img.onerror = function () { if (myGen === trickGen && vb && vb.trick) { vb.trick.style.display = "none"; positionBubble(lastBubblePct); } };
        img.src = url;
    }
    function put(key, val, fn) { if (vb.last[key] !== val) { vb.last[key] = val; fn(val); } }
    function drawVod() {
        if (!vod) return;
        if (!vb || vb.root.parentNode !== bar) buildVodBar();
        put("pp", TV.player.state() === "PAUSED", function (p) { vb.pp.innerHTML = p ? TV.icon("pause", 22) : ""; });
        drawTimeline();
        put("zone", zone + iconIndex + "/" + tabIndex, function () {
            vb.icons.forEach(function (b, i) { b.classList.toggle("is-focused", zone === "icons" && i === iconIndex); });
            vb.tabs.forEach(function (b, i) { b.classList.toggle("is-focused", zone === "tabs" && i === tabIndex); });
            bar.classList.toggle("is-track", zone === "track");
        });
    }
    function drawTimeline() {
        // A finger on the seekbar previews one position; VLC horizontal swipe-seek and remote
        // scrubbing keep the starting position visible and highlight the proposed jump range.
        var dur = swipeSeek ? swipeSeek.duration : (touchSeek ? touchSeek.duration : TV.player.duration());
        var now = touchSeek ? touchSeek.target : (swipeSeek ? swipeSeek.base : TV.player.position());
        var nowPct = dur ? TV.clamp(now / dur, 0, 1) * 100 : 0;
        var pos = scrub ? scrub.target : (swipeSeek ? swipeSeek.target : now);
        var pct = (scrub || swipeSeek) && dur ? TV.clamp(pos / dur, 0, 1) * 100 : nowPct;
        put("now", TV.duration(pos), function (t) { vb.now.textContent = t; });
        put("left", "-" + TV.duration(Math.max(0, dur - pos)), function (t) { vb.left.textContent = t; });
        put("end", dur ? T("ends at {t}", { t: TV.hhmm(Date.now() + (dur - pos) * 1000) }) : "", function (t) { vb.end.textContent = t; });
        put("fill", nowPct.toFixed(2), function (w) { vb.fill.style.width = w + "%"; });
        put("dot", pct.toFixed(2), function (w) { vb.dot.style.left = w + "%"; });
        put("scrub", !!(scrub || swipeSeek), function (on) { bar.classList.toggle("is-scrubbing", on); vb.seek.classList.toggle("is-scrubbing", on); });
        put("tseek", !!touchSeek, function (on) { bar.classList.toggle("is-touch-seeking", on); vb.seek.classList.toggle("is-touch-seeking", on); });
        renderChapterMarks(dur);
        var previewPos = scrub ? scrub.target : (swipeSeek ? swipeSeek.target : (touchSeek ? touchSeek.target : null));
        if (previewPos !== null) {
            if (scrub || swipeSeek) {
                var target = scrub ? scrub.target : swipeSeek.target;
                var d = Math.round(target - now);
                vb.range.style.left = Math.min(pct, nowPct) + "%"; vb.range.style.width = Math.abs(pct - nowPct) + "%";
                vb.bt.textContent = TV.duration(target);
                vb.bd.textContent = (d >= 0 ? "+" : "−") + TV.duration(Math.abs(d));
            } else {
                vb.bt.textContent = TV.duration(touchSeek.target);
                vb.bd.textContent = "";
            }
            var chap = chapterAt(vod && vod.chapters, previewPos);
            if (vb.bchap) vb.bchap.textContent = chap && chap.title ? chap.title : "";
            positionBubble(pct);
            loadTrickFrame(previewPos);
        } else {
            trickGen++;
            if (vb.bt) vb.bt.textContent = "";
            if (vb.bd) vb.bd.textContent = "";
            if (vb.bchap) vb.bchap.textContent = "";
            if (vb.trick) vb.trick.style.display = "none";
        }
    }
    function cancelSwipeSeek(silent) {
        if (!swipeSeek) return;
        clearTimeout(swipeSeek.timer);
        var wasShown = swipeSeek.wasShown;
        swipeSeek = null;
        if (root) root.classList.remove("is-swipe-seeking");
        if (!silent && open && mode === "vod") {
            drawVod();
            if (!wasShown && TV.player.state() !== "PAUSED") hideBar(); else show();
        }
    }
    function commitSwipeSeek() {
        if (!swipeSeek) return;
        clearTimeout(swipeSeek.timer);
        var s = swipeSeek;
        swipeSeek = null;
        if (root) root.classList.remove("is-swipe-seeking");
        if (!open || mode !== "vod") return;
        if (Math.abs(s.target - s.base) >= 0.5) {
            lastSeekAt = Date.now();
            TV.player.seekTo(TV.clamp(s.target, 0, Math.max(0, s.duration - 2)));
        }
        drawVod();
        if (!s.wasShown && TV.player.state() !== "PAUSED") hideBar(); else show();
    }
    function swipeSeekStart() {
        if (!open || mode !== "vod" || scrub || touchSeek || pop || rateOpen) return null;
        if (!vb || vb.root.parentNode !== bar) buildVodBar();
        if (swipeSeek) {
            clearTimeout(swipeSeek.timer);
            swipeSeek.timer = null;
            return { base: swipeSeek.base, target: swipeSeek.target, duration: swipeSeek.duration };
        }
        var dur = TV.player.duration();
        if (!dur) return null;
        var base = TV.player.position();
        var wasShown = root.classList.contains("is-shown");
        swipeSeek = { base: base, target: base, duration: dur, wasShown: wasShown, timer: null };
        hideCast();
        hideSkipPill();
        root.classList.add("is-swipe-seeking");
        drawVod();
        show(0);
        return { base: base, target: base, duration: dur };
    }
    function swipeSeekMove(deltaSec) {
        if (!swipeSeek || !open || mode !== "vod") return;
        clearTimeout(swipeSeek.timer);
        swipeSeek.timer = null;
        swipeSeek.target = TV.clamp(swipeSeek.target + deltaSec, 0, Math.max(0, swipeSeek.duration - 2));
        drawTimeline();
    }
    function swipeSeekPauseCommit() {
        if (!swipeSeek) return;
        clearTimeout(swipeSeek.timer);
        swipeSeek.timer = null;
    }
    function swipeSeekEnd(cancelled, delayMs) {
        if (!swipeSeek) return;
        clearTimeout(swipeSeek.timer);
        swipeSeek.timer = null;
        if (cancelled) { cancelSwipeSeek(false); return; }
        if (!delayMs || delayMs <= 0) { commitSwipeSeek(); return; }
        swipeSeek.timer = setTimeout(commitSwipeSeek, delayMs);
    }
    function previewTouchSeek(ratio) {
        if (!open || mode !== "vod" || !vb || scrub) return;
        if (!touchSeek) {
            var dur = TV.player.duration();
            if (!dur) return;
            touchSeek = { duration: dur };
            show(0);
        }
        touchSeek.target = ratio * touchSeek.duration;
        drawTimeline();
    }
    function endTouchSeek(cancelled) {
        if (!touchSeek) return;
        var target = touchSeek.target;
        touchSeek = null;
        if (!cancelled && voiceSeek(target)) return;
        drawVod(); show();
    }
    function drawBar() { if (mode === "live") drawLive(); else drawVod(); }
    TV.onLayout = TV.onLayout || [];
    TV.onLayout.push(function () { if (vb && open && mode === "vod") { drawVod(); positionSkip(); } });

    /* ---------- moving in the video: a cursor on the timeline, one jump when you stop ----------
       The picture keeps playing while you choose. Measured on the M8: pausing first made Samsung's player
       block for 2 to 7 s on each jump and start again from a broken picture (squares); a jump while playing
       takes about 0.1 s and starts clean. */
    function seek(dir, big) {
        var dur = TV.player.duration();
        if (!dur || (scrub && scrub.pending)) return;
        if (!scrub) { scrub = { target: TV.player.position() }; holdFrom = 0; }
        var step;
        if (TV.isHeld()) {                                 // held: faster the longer it is held
            if (!holdFrom) holdFrom = Date.now();
            var held = Date.now() - holdFrom;
            step = held < 1500 ? 5 : held < 4000 ? 15 : held < 7000 ? 40 : 90;
        } else { holdFrom = 0; step = big ? 30 : 10; }
        scrub.target = TV.clamp(scrub.target + dir * step, 0, Math.max(0, dur - 2));
        TV.sound.tick();
        drawVod(); show(0);
        clearTimeout(seekTimer);
        seekTimer = setTimeout(commitSeek, 900);
    }
    function jumpTo(fraction) {
        var dur = TV.player.duration();
        if (!dur || (scrub && scrub.pending)) return;
        if (!scrub) scrub = {};
        scrub.target = TV.clamp(dur * fraction, 0, Math.max(0, dur - 2));
        drawVod(); show(0);
        clearTimeout(seekTimer);
        seekTimer = setTimeout(commitSeek, 700);
    }
    /* Samsung's player blocks the app while it seeks (2 to 7 s on a provider's file): the spinner and the
       target time are drawn first, they stay until the picture is there, and presses meanwhile are ignored */
    function commitSeek() {
        lastSeekAt = Date.now();
        clearTimeout(seekTimer);
        if (!scrub || scrub.pending) return;
        var s = scrub;
        putSub("");
        if (Math.abs(s.target - TV.player.position()) < 1) { scrub = null; drawVod(); show(); return; }
        s.pending = true;
        stateBox.classList.add("is-on");
        drawVod(); show(0);
        var t0 = Date.now();
        function done(ok) {
            if (scrub !== s) return;
            scrub = null;
            stateBox.classList.remove("is-on");
            if (!ok) TV.toast(T("This video does not let you move forward or back."));
            if (ext) ext.at = 0;
            if (TV.DEV) TV.log("seek to " + Math.round(s.target) + " s took " + (Date.now() - t0) + " ms");
            drawVod(); show();
        }
        setTimeout(function () { TV.player.seekTo(s.target, function () { done(true); }, function () { done(false); }); }, 40);
        setTimeout(function () { if (scrub === s) done(true); }, 15000);        // the player never answered: unblock
    }
    function cancelSeek() { clearTimeout(seekTimer); if (scrub && scrub.pending) return; scrub = null; drawVod(); show(); }

    /* ---------- episodes: previous, next, and the card near the end (no autoplay unless you want it) ---------- */
    function goEpisode(target) {
        if (!vod || !target || !vod.onEpisode) return;
        save(false);
        var cb = vod.onEpisode;
        finish(true);
        cb(target.ep);
    }
    function checkNextCard() {
        if (!vod.next || nextShown || scrub) return;
        var dur = TV.player.duration(), pos = TV.player.position();
        if (!dur || dur < 300 || dur - pos > 40) return;
        nextShown = true;
        nextEl.innerHTML = "<div class='osd__nextart'" + (vod.art ? " style=\"background-image:url('" + vod.art.replace(/'/g, "%27") + "')\"" : "") + "></div>" +
            "<div class='osd__nexttxt'><small>" + esc(T("Next Episode")) + "</small><b>" + esc(vod.next.label) + "</b>" +
            "<div class='osd__nextbtn'>" + TV.icon("play", 24) + "<span>" + esc(T("Play")) + "</span><i></i></div></div>";
        nextEl.classList.add("is-on");
        zone = "next";
        drawVod(); show();
        if (TV.pref("autoNext")) {
            nextLeft = Math.max(5, Math.min(15, Math.round(dur - pos)));
            var count = nextEl.querySelector(".osd__nextbtn i");
            count.textContent = T("in {n} s", { n: nextLeft });
            clearInterval(nextTimer);
            nextTimer = setInterval(function () {
                if (--nextLeft <= 0) { clearInterval(nextTimer); goEpisode(vod.next); return; }
                count.textContent = T("in {n} s", { n: nextLeft });
            }, 1000);
        }
    }
    function dismissNext() { clearInterval(nextTimer); nextEl.classList.remove("is-on"); if (zone === "next") zone = "track"; drawVod(); show(); }

    /* ---------- End-of-movie front-and-center Like / Dislike prompt ---------- */
    function drawRatePrompt() {
        if (!rateOpen || !rateEl) return;
        var btns = rateEl.querySelectorAll(".osd__ratebtn");
        for (var i = 0; i < btns.length; i++) btns[i].classList.toggle("is-focused", i === rateIndex);
    }
    function actRate(idx) {
        if (!rateOpen || !vod || !vod.item) { finish(true); return; }
        clearTimeout(rateTimer);
        var it = vod.item, m = TV.meta && TV.meta.known ? TV.meta.known(it) : null;
        var ref = TV.homeRef ? TV.homeRef(it, m) : null;
        if (idx === 0) {
            var alreadyLiked = TV.taste.liked(it, m);
            var on = alreadyLiked ? true : TV.taste.toggle(it, m, ref);
            if (on === null) { TV.toast(T("Couldn’t save your preference")); finish(true); return; }
            if (TV.homeTasteChanged) TV.homeTasteChanged();
            TV.toast(T("Liked"));
            var b0 = rateEl.querySelector(".osd__ratebtn--like");
            if (b0) b0.setAttribute("aria-pressed", "true");
            rateDoneTimer = setTimeout(function () { if (open) finish(true); }, 360);
            return;
        }
        if (idx === 1) {
            var alreadyDis = TV.taste.disliked && TV.taste.disliked(it, m);
            var off = alreadyDis ? true : (TV.taste.toggleDislike && TV.taste.toggleDislike(it, m, ref));
            if (off === null) { TV.toast(T("Couldn’t save your preference")); finish(true); return; }
            if (TV.homeTasteChanged) TV.homeTasteChanged();
            TV.toast(T("Disliked"));
            var b1 = rateEl.querySelector(".osd__ratebtn--dislike");
            if (b1) b1.setAttribute("aria-pressed", "true");
            rateDoneTimer = setTimeout(function () { if (open) finish(true); }, 360);
            return;
        }
        finish(true);
    }
    function openRatePrompt(o) {
        if (!rateEl) { finish(); return; }
        tell("stop");
        TV.player.stop();
        D.resumeChanged();
        clearInterval(saveTimer); clearInterval(nextTimer);
        hideBar(); closePop(true); nextEl.classList.remove("is-on");
        stateBox.classList.remove("is-on"); errBox.classList.remove("is-on"); clearBufPill();
        var m = TV.meta && TV.meta.known ? TV.meta.known(o.item) : null;
        var liked = TV.taste.liked(o.item, m), disliked = TV.taste.disliked && TV.taste.disliked(o.item, m);
        rateOpen = true;
        rateIndex = disliked ? 1 : 0;
        zone = "rate";
        rateEl.innerHTML = "<div class='osd__ratebox'>" +
            (o.art ? "<div class='osd__rateart' style=\"background-image:url('" + o.art.replace(/'/g, "%27") + "')\"></div>" : "") +
            "<div class='osd__ratebody'>" +
            "<div class='osd__ratekicker'>" + esc(T("Finished watching")) + "</div>" +
            "<div class='osd__ratetitle'>" + esc(o.title || "") + "</div>" +
            "<div class='osd__ratesub'>" + esc(T("Did you enjoy this movie?")) + "</div>" +
            "<div class='osd__ratebtns'>" +
            "<div class='btn osd__ratebtn osd__ratebtn--like' role='button' aria-pressed='" + (liked ? "true" : "false") + "'>" + TV.icon("heart", 28) + "<span>" + esc(liked ? T("Liked") : T("Like")) + "</span></div>" +
            "<div class='btn osd__ratebtn osd__ratebtn--dislike' role='button' aria-pressed='" + (disliked ? "true" : "false") + "'>" + TV.icon("thumbDown", 28) + "<span>" + esc(disliked ? T("Disliked") : T("Dislike")) + "</span></div>" +
            "<div class='btn osd__ratebtn osd__ratebtn--skip' role='button'><span>" + esc(T("Skip")) + "</span></div>" +
            "</div></div></div>";
        var btns = rateEl.querySelectorAll(".osd__ratebtn");
        for (var i = 0; i < btns.length; i++) {
            (function (idx, btn) {
                btn.addEventListener("click", function (ev) { ev.stopPropagation(); rateIndex = idx; drawRatePrompt(); actRate(idx); });
            })(i, btns[i]);
        }
        rateEl.classList.add("is-on");
        drawRatePrompt();
        clearTimeout(rateTimer);
        rateTimer = setTimeout(function () { if (rateOpen && open) finish(true); }, 25000);
    }

    function vodMenu() {
        var items = [{ label: T("Start Over"), icon: "restart", run: function () { scrub = null; TV.player.seekTo(0); show(); } },
                     { label: T("Subtitles"), icon: "cc", run: function () { openPop("subs"); } },
                     { label: T("Audio"), icon: "speaker", run: function () { openPop("audio"); } }];
        if (hasVodVersions() && TV.detail && TV.detail.openVersionsForVod) items.push({ label: T("Versions"), icon: "list", run: function () { TV.detail.openVersionsForVod(vod); } });
        if (TV.tone && TV.tone.session()) items.push({ label:"Adjust SDR picture", icon:"aspect", run:openTone });
        if (hasQuality()) items.push({ label: T("Quality"), icon: "quality", run: function () { openPop("quality"); } });
        items.push({ label: T("Stream Info"), icon: "info", run: function () { openPop("info"); } });
        if (vod && vod.prev) items.push({ label: T("Previous Episode") + "  ·  " + vod.prev.label, icon: "back10", run: function () { goEpisode(vod.prev); } });
        if (vod && vod.next) items.push({ label: T("Next Episode") + "  ·  " + vod.next.label, icon: "fwd10", run: function () { goEpisode(vod.next); } });
        sleepItem(items);
        TV.menu(vod.title, items);
    }

    /* ---------- sleep timer: the picture stops after 30 min to 2 h, and APL TV goes back to its pages ---------- */
    var sleepAt = 0, sleepTimer = null;
    function sleepItem(items) {
        var left = sleepAt ? Math.max(1, Math.round((sleepAt - Date.now()) / 60000)) : 0;
        items.push({ label: T("Sleep Timer") + (left ? "  ·  " + T("{n} min left", { n: left }) : ""), icon: "moon", run: function () {
            TV.menu(T("Sleep Timer"), [0, 30, 60, 90, 120].map(function (m) {
                return { label: m ? T("In {n} min", { n: m }) : T("Off"), check: m ? false : !sleepAt, run: function () { setSleep(m); } };
            }));
        } });
    }
    function setSleep(min) {
        clearTimeout(sleepTimer); sleepAt = 0;
        if (!min) { TV.toast(T("Sleep timer off")); return; }
        sleepAt = Date.now() + min * 60000;
        sleepTimer = setTimeout(function () { sleepAt = 0; if (open) { finish(); TV.player.stop(); } TV.toast(T("Sleep timer: playback stopped")); }, min * 60000);
        TV.toast(T("Playback stops in {n} min", { n: min }));
    }

    /* ---------- shared ---------- */
    var errBtns = [], errIdx = 0;
    function paintErrBtns() {
        for (var i = 0; i < errBtns.length; i++) errBtns[i].el.classList.toggle("is-focused", zone === "err" && i === errIdx);
    }
    function tryNextVodVersion(cand) {
        if (!vod || !cand || !cand.url) return;
        var o = vod;
        var resumePos = Math.max(o.start || 0, o._lastGoodPos || 0);
        if (TV.traktSync && o._traktSession) TV.traktSync.onSeekOrSwitch(o._traktSession, "recovery");
        if (cand.stream && TV.stremio && TV.stremio.choose) TV.stremio.choose(cand.url, cand.stream);
        errBox.classList.remove("is-on");
        errBtns = [];
        zone = "track";
        o._switchingVersion = true;
        var nextOpts = {
            url: cand.url,
            item: cand.item || o.item,
            ep: o.ep,
            title: o.title,
            sub: o.sub,
            resumeKey: o.resumeKey,
            start: resumePos,
            alts: o.alts,
            next: o.next,
            prev: o.prev,
            onEpisode: o.onEpisode,
            onClose: o.onClose,
            _traktSession: o._traktSession,
            _failedUrls: o._failedUrls
        };
        TV.toast("Trying next version\u2026");
        vodPlay(nextOpts);
    }
    function error(title, detail, hint) {
        errBtns = []; errIdx = 0;
        var html = "<h3>" + esc(title) + "</h3><p>" + esc(hint || T("Try another channel, or try again later.")) + (detail ? "<br><small style='opacity:.6'>" + esc(detail) + "</small>" : "") + "</p>";
        errBox.innerHTML = html;
        if (mode === "vod" && vod) {
            var curU = vod._activeUrl || vod.url;
            if (curU) vod._failedUrls[curU] = 1;
            if (vod._playedUrl) vod._failedUrls[vod._playedUrl] = 1;
            var nextCand = TV.detail && TV.detail.nextRecoveryCandidate ? TV.detail.nextRecoveryCandidate(vod, vod._failedUrls) : null;
            var acts = [];
            if (nextCand) acts.push({ label: "Try Next Version", primary: true, run: function () { tryNextVodVersion(nextCand); } });
            if (hasVodVersions() && TV.detail && TV.detail.openVersionsForVod) acts.push({ label: "Choose Version\u2026", run: function () { TV.detail.openVersionsForVod(vod); } });
            acts.push({ label: "Close", run: function () { finish(); } });
            if (!nextCand && acts.length === 1) {
                errBox.querySelector("p").innerHTML = esc("All available versions failed to play.") + (detail ? "<br><small style='opacity:.6'>" + esc(detail) + "</small>" : "");
            }
            var row = el("div", "osd__errbtns");
            acts.forEach(function (a, i) {
                var b = el("div", "osd__errbtn" + (a.primary ? " is-primary" : ""), esc(a.label));
                b.addEventListener("click", function (ev) { ev.stopPropagation(); a.run(); });
                row.appendChild(b);
                errBtns.push({ el: b, run: a.run });
            });
            errBox.appendChild(row);
            zone = "err";
            paintErrBtns();
        }
        errBox.classList.add("is-on");
        stateBox.classList.remove("is-on");
    }
    function buffering(b) { stateBox.classList.toggle("is-on", !!b); if (!b) errBox.classList.remove("is-on"); }
    function finish(keepPlayer) {
        var last = ch;
        if (tsh) tsLive();                                // the picture under Live TV is live again
        if (mode === "vod") {
            save(false);
            tell("stop");
            if (TV.traktSync && vod && vod._traktSession) {
                TV.traktSync.onStopOrFinish(vod._traktSession, TV.player.position(), TV.player.duration(), !!vod.ended, !!vod._switchingVersion);
            }
            if (!keepPlayer) TV.player.stop();
            D.resumeChanged();
        }
        stopExt(); clearTimeout(subTimer); putSub(""); clearBufPill();     // no subtitle line left on screen after the video
        closeOsd();
        if (TV.pushShelf) TV.pushShelf();
        var cb = onClose; onClose = null;
        if (mode === "vod" && vod && vod.onClose) vod.onClose();
        if (cb) cb(last);
    }

    /* Number keys: the channel number grows as you type, then it opens */
    var numBuf = "", numTimer = null;
    function number(d, done) {
        if (!root) build();
        numBuf = (numBuf + d).slice(-4);
        numBox.textContent = numBuf;
        numBox.classList.add("is-on");
        root.classList.add("is-on");
        clearTimeout(numTimer);
        numTimer = setTimeout(function () {
            var n = parseInt(numBuf, 10); numBuf = "";
            numBox.classList.remove("is-on");
            if (!open) root.classList.remove("is-on");
            done(n);
        }, 1400);
    }

    function liveKey(code) {
        var d = TV.digit(code), shown = root.classList.contains("is-shown");
        if (d >= 0) { number(d, function (n) { var c = TV.live.findNumber(n); if (c) zapTo(c); else TV.toast(T("No channel {n}", { n: n })); }); return; }
        if (root.classList.contains("has-list")) {
            if (code === K.UP) { vlist.move(-1); if (listMode === "chans") TV.epg.ensure(ctx.slice(Math.max(0, vlist.index - 5), vlist.index + 10)); return; }
            if (code === K.DOWN) { vlist.move(1); if (listMode === "chans") TV.epg.ensure(ctx.slice(Math.max(0, vlist.index - 5), vlist.index + 10)); return; }
            if (code === K.LEFT || TV.isBack(code)) {
                if (listMode === "chans" && TV.live && TV.live.categories) { openCatList(); return; }
                closeList();
                return;
            }
            return;
        }
        if (zone === "icons") {
            var icons = liveIcons();
            if (code === K.LEFT) { if (iconIndex > 0) { iconIndex--; TV.sound.tick(); } else { zone = "live"; } drawLive(); show(); return; }
            if (code === K.RIGHT) { if (iconIndex < icons.length - 1) { iconIndex++; TV.sound.tick(); drawLive(); } else TV.sound.edge(); show(); return; }
            if (TV.isBack(code) || code === K.UP || code === K.DOWN) { zone = "live"; drawLive(); show(); return; }
            return;
        }
        // timeshift: ⏯ pauses and resumes, ◀ ▶ (or ⏪ ⏩) 10 s back or forward (held: 30 s), ⏹ back to live
        if ((code === K.PAUSE || code === K.PLAYPAUSE) && !(tsh && tsh.paused) && tsPause()) return;
        if ((code === K.PLAY || code === K.PLAYPAUSE) && tsh && tsh.paused) { tsResume(); return; }
        if (tsh && (code === K.LEFT || code === K.RW)) { tsJump(-1); return; }
        if (tsh && (code === K.RIGHT || code === K.FF)) { tsJump(1); return; }
        if (tsh && code === K.STOP) { tsLive(); return; }
        if (tsh && code === K.UP) { zone = "icons"; iconIndex = 0; TV.sound.tick(); drawLive(); show(0); return; }
        if (code === K.RW && tsOn()) { TV.toast(T("Pause the channel first: APL TV keeps it from that moment.")); return; }
        switch (code) {
            case K.UP: case K.CH_UP: zap(-1); return;
            case K.DOWN: case K.CH_DOWN: zap(1); return;
            case K.RIGHT:
                if (shown && liveIcons().length) { zone = "icons"; iconIndex = 0; TV.sound.tick(); drawLive(); show(0); return; }
                drawLive(); tickClock(); show(); return;
            case K.LEFT: case K.INFO: drawLive(); tickClock(); show(); return;
            case K.PREV_CH: case K.PREV: if (prevCh) zapTo(prevCh); return;
            case K.CH_LIST: openList(); return;
        }
        if (TV.isBack(code)) {
            if (shown) { hideBar(); return; }
            finish();
        }
    }
    function vodKey(code) {
        if (rateOpen) {
            if (code === K.LEFT) { if (rateIndex > 0) { rateIndex--; TV.sound.tick(); drawRatePrompt(); } else TV.sound.edge(); return; }
            if (code === K.RIGHT) { if (rateIndex < 2) { rateIndex++; TV.sound.tick(); drawRatePrompt(); } else TV.sound.edge(); return; }
            if (TV.isBack(code) || code === K.STOP) { finish(true); return; }
            return;
        }
        if (zone === "err" && errBtns.length) {
            if (code === K.LEFT) { if (errIdx > 0) { errIdx--; TV.sound.tick(); paintErrBtns(); } else TV.sound.edge(); return; }
            if (code === K.RIGHT) { if (errIdx < errBtns.length - 1) { errIdx++; TV.sound.tick(); paintErrBtns(); } else TV.sound.edge(); return; }
            if (TV.isBack(code) || code === K.STOP) { finish(); return; }
            return;
        }
        var d = TV.digit(code), shown = root.classList.contains("is-shown");
        if (zone === "next") {
            if (code === K.UP || code === K.LEFT || code === K.RIGHT) { /* the card keeps the focus */ return; }
            if (TV.isBack(code) || code === K.DOWN) { dismissNext(); return; }
        }
        if (d >= 0) { jumpTo(d / 10); return; }
        if (zone === "icons") {
            if (code === K.LEFT) { if (iconIndex > 0) { iconIndex--; TV.sound.tick(); } else TV.sound.edge(); drawVod(); show(0); return; }
            if (code === K.RIGHT) { if (iconIndex < vb.icons.length - 1) { iconIndex++; TV.sound.tick(); } else TV.sound.edge(); drawVod(); show(0); return; }
            if (code === K.DOWN || TV.isBack(code)) { zone = "track"; TV.sound.tick(); drawVod(); show(); return; }
            if (code === K.UP) { TV.sound.edge(); return; }
        }
        if (zone === "tabs") {
            if (code === K.LEFT) { if (tabIndex > 0) { tabIndex--; TV.sound.tick(); } else TV.sound.edge(); drawVod(); show(0); return; }
            if (code === K.RIGHT) { if (tabIndex < vb.tabs.length - 1) { tabIndex++; TV.sound.tick(); } else TV.sound.edge(); drawVod(); show(0); return; }
            if (code === K.UP || TV.isBack(code)) { zone = "track"; TV.sound.tick(); drawVod(); show(); return; }
            if (code === K.DOWN) { TV.sound.edge(); return; }
        }
        switch (code) {
            case K.LEFT: seek(-1); return;
            case K.RIGHT: seek(1); return;
            case K.RW: seek(-1, true); return;
            case K.FF: seek(1, true); return;
            case K.UP:
                if (shown && !scrub) { zone = "icons"; iconIndex = 0; TV.sound.tick(); drawVod(); show(0); return; }
                drawVod(); show(); return;
            case K.DOWN:
                if (shown && !scrub && vb && vb.tabs.length) { zone = "tabs"; tabIndex = vod.next && vod.prev ? 1 : 0; TV.sound.tick(); drawVod(); show(0); return; }
                drawVod(); show(); return;
            case K.INFO: drawVod(); if (!scrub) openPop("info"); else show(); return;
            case K.PLAY: hideCast(); TV.player.resume(); if (TV.traktSync && vod && vod._traktSession) TV.traktSync.onConfirmedStart(vod._traktSession, TV.player.position(), TV.player.duration()); drawVod(); show(); return;
            case K.PAUSE: TV.player.pause(); save(false); scheduleCastOnPause(); if (TV.traktSync && vod && vod._traktSession) TV.traktSync.onPause(vod._traktSession, TV.player.position(), TV.player.duration()); drawVod(); show(0); return;
            case K.PLAYPAUSE:
                TV.player.toggle();
                if (TV.player.state() === "PAUSED") { save(false); scheduleCastOnPause(); if (TV.traktSync && vod && vod._traktSession) TV.traktSync.onPause(vod._traktSession, TV.player.position(), TV.player.duration()); }
                else { hideCast(); if (TV.traktSync && vod && vod._traktSession) TV.traktSync.onConfirmedStart(vod._traktSession, TV.player.position(), TV.player.duration()); }
                drawVod(); show(); return;
            case K.STOP: finish(); return;
            case K.NEXT: if (vod && vod.next) goEpisode(vod.next); return;
            case K.PREV: if (vod && vod.prev) goEpisode(vod.prev); return;
        }
        if (TV.isBack(code)) {
            if (swipeSeek) { cancelSwipeSeek(false); return; }
            if (scrub) { cancelSeek(); return; }
            if (skipCur && !shown) { skipDismissed[skipCur.kind] = 1; hideSkipPill(); return; }
            if (shown && TV.player.state() !== "PAUSED") { hideBar(); return; }
            finish();
        }
    }

    var screen = {
        key: function (code) {
            if (pop) { popKey(code); return; }
            if (mode === "live") liveKey(code); else vodKey(code);
        },
        ok: function () {
            if (pop) { popOk(); return; }
            if (mode === "live") {
                if (zone === "icons") { var k = liveIcons()[iconIndex]; if (k === "golive") { zone = "live"; iconIndex = 0; tsLive(); return; } if (k === "ts") { if (tsh && tsh.paused) tsResume(); else tsPause(); drawLive(); return; } if (k) openPop(k); return; }
                if (tsh && tsh.paused && !root.classList.contains("has-list")) { tsResume(); return; }
                if (root.classList.contains("has-list")) {
                    if (listMode === "cats") {
                        var cat = vlist.current();
                        if (cat) {
                            ctx = D.channelsIn(cat.id) || [];
                            listCatName = cat.name || "";
                            openList(cat);
                        }
                        return;
                    }
                    var c = vlist.current();
                    if (c && ch && c.id === ch.id) closeList();
                    else if (c) {
                        zapTo(c);
                        if (document.body && document.body.classList.contains("is-touch")) { closeList(); show(1500); }
                        else vlist.refresh();
                    }
                    return;
                }
                openList();
                return;
            }
            if (rateOpen) { actRate(rateIndex); return; }
            if (zone === "err" && errBtns[errIdx]) { errBtns[errIdx].run(); return; }
            if (mode === "vod" && stepDownAction && bufPill && bufPill.classList.contains("is-on")) { stepDownAction(); return; }
            if (mode === "vod" && skipCur && zone === "track" && !scrub && skipPill && skipPill.classList.contains("is-on")) { doSkipSegment(); return; }
            if (zone === "next") { goEpisode(vod.next); return; }
            if (zone === "icons") {
                var ik = (vb && vb.kinds[iconIndex]) || "subs";
                if (ik === "restart") { scrub = null; TV.player.seekTo(0); zone = "track"; drawVod(); show(); return; }
                if (ik === "versions") { if (TV.detail && TV.detail.openVersionsForVod) TV.detail.openVersionsForVod(vod); return; }
                openPop(ik);
                return;
            }
            if (zone === "tabs") {
                var t = vb.tabDefs[tabIndex];
                if (t && t.id === "prev") goEpisode(vod.prev);
                else if (t && t.id === "next") goEpisode(vod.next);
                else if (t && t.id === "restart") { TV.player.seekTo(0); zone = "track"; drawVod(); show(); }
                return;
            }
            if (scrub) { commitSeek(); return; }
            TV.player.toggle();
            if (TV.player.state() === "PAUSED") {
                save(false);
                scheduleCastOnPause();
                if (TV.traktSync && vod && vod._traktSession) TV.traktSync.onPause(vod._traktSession, TV.player.position(), TV.player.duration());
            } else {
                hideCast();
                if (TV.traktSync && vod && vod._traktSession) TV.traktSync.onConfirmedStart(vod._traktSession, TV.player.position(), TV.player.duration());
            }
            drawVod(); show(TV.player.state() === "PAUSED" ? 0 : 1500);
        },
        canHold: function () { return !root.classList.contains("has-list") && !scrub && !swipeSeek && !pop && (zone === "track" || zone === "live"); },
        longOk: function () { if (mode === "live") liveMenu(); else vodMenu(); }
    };

    /* For the voice assistant (voice.js): each returns false when it does not apply, so the screen does its own thing */
    function voiceSeek(to) {
        var d = TV.player.duration();
        if (!open || mode !== "vod" || !d || scrub) return false;
        TV.player.seekTo(TV.clamp(to, 0, Math.max(0, d - 2)));
        drawVod(); show();
        return true;
    }
    var voice = {
        mode: function () { return open ? mode : ""; },
        play: function (want) {
            if (!open) return false;
            var st = TV.player.state();
            if ((want && st === "PAUSED") || (!want && st === "PLAYING")) TV.player.toggle();
            if (mode === "vod") {
                if (TV.player.state() === "PAUSED") scheduleCastOnPause(); else hideCast();
                drawVod(); show(TV.player.state() === "PAUSED" ? 0 : 3000);
            }
            return true;
        },
        seekBy: function (sec) { return voiceSeek(TV.player.position() + sec); },
        seekTo: function (sec) { return voiceSeek(sec); },
        step: function (d) {
            if (!open) return false;
            if (mode === "vod") { var ep = d > 0 ? vod && vod.next : vod && vod.prev; if (!ep) return false; goEpisode(ep); return true; }
            zap(d); return true;
        }
    };

    if (global.document && global.document.addEventListener) {
        global.document.addEventListener("visibilitychange", function () {
            if (global.document.hidden && open && mode === "vod" && vod) {
                save(false);
                if (TV.traktSync && vod._traktSession) TV.traktSync.onPause(vod._traktSession, TV.player.position(), TV.player.duration());
            }
        });
    }

    TV.osd = {
        live: live, vod: vodPlay, isOpen: function () { return open; }, activeVod: function () { return open && mode === "vod" ? vod : null; }, buffering: buffering, error: error, number: number,
        openList: function () { if (open && mode === "live" && !root.classList.contains("has-list")) openList(); },
        closeList: function () { if (open && root.classList.contains("has-list")) closeList(); },
        previewTouchSeek: previewTouchSeek, endTouchSeek: endTouchSeek,
        swipeSeekStart: swipeSeekStart, swipeSeekMove: swipeSeekMove, swipeSeekPauseCommit: swipeSeekPauseCommit, swipeSeekEnd: swipeSeekEnd,
        swipeSeeking: function () { return !!swipeSeek; },
        touchBack: function () {
            if (!open || TV.topNav() !== screen) return false;
            if (swipeSeek || pop || scrub || rateOpen || zone === "next" || root.classList.contains("has-list")) {
                screen.key(K.RETURN);
            } else finish();
            return true;
        },
        close: function () { if (open) finish(); }, current: function () { return ch; }, voice: voice,
        toneAction: toneAction, touchOutside: touchOutside, touchShow: touchShow, hasPop: function () { return !!pop; },
        parseIntroSegments: parseIntroSegments
    };
    TV.subtitles = { options: SUB, apply: applySubStyle, sample: sampleSub, hash: osSum, speed: speedFactor, parse: parseSubs, releaseMatchScore: releaseMatchScore, correlateVad: correlateVad };
    TV.langs = { name: function (c) { return LANG_NAMES[c] || c; }, list: ["fr", "en", "es", "de", "it", "pt", "ar", "tr", "nl", "ru", "ja", "ko", "zh", "hi", "pl", "te", "ta", "kn", "ml"] };   // fork: Telugu, Tamil, Kannada, Malayalam
})(window);
