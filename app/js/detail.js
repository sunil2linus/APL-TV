/* ============================================================
   detail.js: a movie's or a series' page, Apple TV style.
   The first screen: backdrop, the title's logo, IMDb rating, year,
   genres, runtime, the real plot (TMDB, in your language), the buttons,
   director and cast, all laid out one under the other (nothing can
   overlap, however long the plot is). Below, as you go down: seasons and
   episodes (watched ones ticked), the movie's saga, "More Like This"
   (TMDB's recommendations found in your catalog) and the cast.
   OK held: watched / not watched, hide this title.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, el = TV.el, esc = TV.esc, T = TV.t, D = TV.data;
    var root, inner, bgEl, item = null, meta = null, btnNav = null, zone = "btns", zones = ["btns"], isOpen = false, token = 0;
    var seasons = {}, seasonKeys = [], seasonIndex = 0, seasonEls = [], seasonRow = null, epStrip = null, tmdbTv = 0;
    var certInfo = null, mainEl, sectionEl, castStrip = null, castEl = null, extras = [], extraLists = {}, onCloseCb = null, history = [], lastClosed = null;

    function build() {
        root = TV.$("detail");
        root.innerHTML = "";
        bgEl = el("div", "detail__bg");
        root.appendChild(bgEl);
        root.appendChild(el("div", "detail__scrim"));
        inner = el("div", "detail__in");
        root.appendChild(inner);
    }

    var bgToken = 0;
    /* A better backdrop found later (TMDB's after the playlist's) is taken only while none shows yet: swapping the
       picture under a page already on screen flashed the whole page */
    function laterBg(url) { if (!bgEl.style.backgroundImage) setBg(url); }
    function setBg(url) {
        url = TV.bgUrl ? TV.bgUrl(url, false) : TV.sized(url, "original");
        if (!url) return;
        var myBg = ++bgToken, myTok = token;
        var im = new Image();
        im.onload = function () {
            if (myBg !== bgToken || myTok !== token) return;
            bgEl.style.backgroundImage = TV.cssUrl(url);
            var c = bgEl.querySelector("canvas"); if (c) bgEl.removeChild(c);
        };
        im.src = url;
    }
    /* No backdrop (#49: a portal's series without TMDB, the page was all black): its poster behind, drawn small and
       stretched by the browser, blurred that way without a filter (cheap on an LG), darkened by the page's shade */
    function posterBg(url, my) {
        url = TV.sized(url, "w342");
        if (!url) return;
        var im = new Image();
        im.onload = function () {
            if (my !== token || bgEl.style.backgroundImage) return;
            var c = document.createElement("canvas"), w = 24, h = Math.max(1, Math.round(w * im.height / im.width));
            c.width = w; c.height = h; c.className = "detail__poster";
            try { c.getContext("2d").drawImage(im, 0, 0, w, h); } catch (e) { return; }
            var old = bgEl.querySelector("canvas"); if (old) bgEl.removeChild(old);
            bgEl.appendChild(c);
        };
        im.src = url;
    }

    function open(it, opts) {
        if (!root) build();
        opts = opts || {};
        // Opened from an actor's page or from "More Like This": Back comes back to the title before
        if (opts.push && item && isOpen) history.push(item);
        else if (opts.push && item && !isOpen && lastClosed) history.push(lastClosed);
        else if (!opts.push && !opts.back) history = [];
        item = it; meta = null; pg = null; btnFocus = null; btnMoved = false; btnIds = []; paintedZone = null; certInfo = null; keptTitle = null; keptStrips = {}; titleShown = false; seasons = {}; seasonKeys = []; seasonIndex = 0; epStrip = null; castStrip = null; extras = []; extraLists = {}; zone = "btns"; tmdbTv = 0;
        var my = ++token, wantResume = !!(opts.resume && it.kind === "series");
        isOpen = true;
        root.classList.add("is-open");
        bgEl.style.backgroundImage = "";
        bgToken++;
        setBg(it.backdrop || "");
        var oldC = bgEl.querySelector("canvas"); if (oldC) bgEl.removeChild(oldC);
        if (!it.backdrop && it.poster) posterBg(it.poster, my);
        // what is already known goes into the first frame (its buttons included), so fewer arrive later
        var cachedMeta = TV.meta && TV.meta.known ? TV.meta.known(it) : null;
        if (cachedMeta) {
            meta = cachedMeta;
            if (it.kind === "series") tmdbTv = cachedMeta.tmdbId;
        }
        // Stremio: start scraping immediately on frame 0 if meta or cached TMDB->IMDb mapping is already known
        stremioFor(it, cachedMeta, my);
        draw();
        TV.pushNav(screen);
        var t0 = Date.now();
        if (cachedMeta) {
            if (cachedMeta.backdrop && !it.backdrop) laterBg(cachedMeta.backdrop);
            loadExtras(my);
        }
        function fetchMdbRating(m) {
            if (!TV.mdblist || !TV.mdblist.configured || !TV.mdblist.configured() || !TV.mdblist.ensureRating) return;
            TV.mdblist.ensureRating(it, m).then(function (r) { if (r && my === token && isOpen) drawSoon(); });
        }
        if (cachedMeta || it.tmdb || (it._ref && it._ref.id) || it.imdb) fetchMdbRating(cachedMeta);
        if (!cachedMeta && (it.tmdb || (it._ref && it._ref.id)) && TV.stremio && TV.stremio.imdbOf && TV.stremio.account && TV.stremio.account()) {
            var earlyTid = (it._ref && it._ref.id) || it.tmdb;
            TV.stremio.imdbOf(it.kind === "series" ? "series" : "movie", earlyTid).then(function (imdb) {
                if (my !== token || !imdb || it._sUrl) return;
                stremioFor(it, {
                    imdbId: imdb,
                    title: (it._ref && it._ref.t) || it.title || it.name || "",
                    original: (it._ref && it._ref.o) || "",
                    olang: (it._ref && it._ref.l) || it.tLang || it.wLang || "",
                    year: (it._ref && it._ref.y) || it.year || 0
                }, my);
            });
        }
        // TMDB at once: usually already known from the covers, so the page is complete in its first frame
        function fallbackCinemeta() {
            if (my !== token || it !== item || !TV.stremio || !TV.stremio.account() || !TV.stremio.cinemetaFind) return;
            if (it.kind === "series" ? it._imdb : it._sUrl) return;
            var cleaned = TV.smart && TV.smart.title ? TV.smart.title(it.name || it.title) : { title: it.title || it.name || "", year: it.year || 0 };
            var names = [cleaned.title, it.title, it.name].filter(Boolean);
            if (!names.length) return;
            TV.stremio.cinemetaFind(it.kind === "series" ? "series" : "movie", names, cleaned.year || it.year || 0).then(function (id) {
                if (my !== token || it !== item || !id) return;
                if (it.kind === "series" ? it._imdb : it._sUrl) return;
                stremioFor(it, { imdbId: id, title: cleaned.title || it.title || it.name || "", year: cleaned.year || it.year || 0 }, my);
            }, function () {});
        }
        TV.meta.lookup(it, (it._ref && it._ref.id) || it.tmdb).then(function (m) {
            if (my !== token) return;
            if (!m) { fallbackCinemeta(); return; }
            if (meta) {
                if (!meta.imdbId && m.imdbId) { meta = m; stremioFor(it, m, my); fetchMdbRating(m); }
                else if (!meta.imdbId) fallbackCinemeta();
                return;
            }
            meta = m;
            stremioFor(it, m, my);
            fetchMdbRating(m);
            if (!m.imdbId) fallbackCinemeta();
            if (it.kind === "series") tmdbTv = m.tmdbId;
            if (m.backdrop) laterBg(m.backdrop);
            drawSoon();
            loadExtras(my);
            if (TV.DEV) TV.log("detail complete in " + (Date.now() - t0) + " ms");
        });
        var provider = it.kind === "movie" ? D.vodInfo(it) : D.seriesInfo(it);
        provider.then(function (info) {
            if (my !== token) return null;
            var tmdbId = 0;
            if (it.kind === "movie" && info && info.info) {
                tmdbId = parseInt(info.info.tmdb_id, 10) || 0;
                it._plot = info.info.plot || info.info.description || it._plot || "";
                it._dur = parseInt(info.info.duration_secs, 10) || 0;
                var still = info.info.backdrop_path;
                if (Array.isArray(still)) still = still[0];
                if (!it.backdrop && typeof still === "string" && /^https?:\/\//i.test(still)) { it.backdrop = still; setBg(still); }
            }
            if (it.kind === "series" && info) {
                seasons = info.seasons || {};
                if (it._imdb) setTimeout(function () { addStremioEps(it, my); }, 0);
                seasonKeys = Object.keys(seasons).filter(function (k) { return seasons[k].length; }).sort(function (a, b) { return a - b; });
                tmdbId = parseInt(info.info && (info.info.tmdb || info.info.tmdb_id), 10) || 0;
                if (!it.plot && info.info && info.info.plot) it.plot = info.info.plot;
                var start = startEp();
                if (start) seasonKeys.forEach(function (k, i) { if (seasons[k].indexOf(start.ep) >= 0) seasonIndex = i; });
                else if (seasonKeys.length > 1) seasonIndex = seasonKeys.length - 1;
                // fork: opened from Continue Watching for a series: resume the episode (or play Up Next) straight away
                if (wantResume && start) {
                    wantResume = false;
                    setTimeout(function () { if (my === token) playEp(start.ep, start.next ? 0 : start.pos); }, 0);
                }
                // another version chosen during an episode (its sound in your language): the same episode, where it was
                if (opts.playEp) {
                    var want = opts.playEp, found = null;
                    seasonKeys.forEach(function (k, i) { (seasons[k] || []).forEach(function (e) { if (!found && +e.season === +want.season && +e.episode === +want.episode) { found = e; seasonIndex = i; } }); });
                    opts.playEp = null;
                    if (found) setTimeout(function () { if (my === token) playEp(found, want.pos); }, 0);
                    else TV.toast(T("This episode is not in that version."));
                }
            }
            drawSoon();
            return meta && (!tmdbId || meta.tmdbId === tmdbId) ? meta : TV.meta.lookup(it, tmdbId);
        }).then(function (m) {
            if (my !== token || !m) return;
            var changed = m !== meta;
            meta = m;
            if (it.kind === "series") tmdbTv = m.tmdbId;
            if (changed && m.backdrop) laterBg(m.backdrop);
            if (changed) { drawSoon(); extraLists = {}; loadExtras(my); }
            stremioFor(it, m, my);
            if (it.kind === "series") enrichSeason();
        }).catch(function (e) { TV.log("detail: " + e.message); });
        if (!opts.push && !opts.back) onCloseCb = opts.onClose || null;
    }

    function close() {
        if (history.length) { var prev = history.pop(); playSeq++; token++; open(prev, { back: true }); return; }
        dismiss();
        if (TV.shell) TV.shell.refreshView();
    }

    // A tab selection leaves the whole stack without reopening each recommendation.
    function dismiss() {
        if (!isOpen) return;
        history = [];
        playSeq++;
        token++;
        lastClosed = item;
        isOpen = false;
        root.classList.remove("is-open");
        TV.popNav(screen);
        var cb = onCloseCb;
        onCloseCb = null;
        if (cb) cb();
    }

    /* ---------- the saga and "More Like This", found in your catalog ---------- */
    function loadExtras(my) {
        if (!meta || !meta.tmdbId) return;
        TV.meta.certs(item.kind === "series" ? "tv" : "movie", meta.tmdbId).then(function (c) { if (my === token && c) { certInfo = c; drawSoon(); } });
        var kind = item.kind === "series" ? "tv" : "movie", part = item.kind === "series" ? "series" : "movies", mine = D.versionKey(item);
        function oneEach(found) {
            var seen = {}, out = [];
            found.forEach(function (x) {
                if (D.versionKey(x) === mine || (x._ref && x._ref.id === meta.tmdbId) || D.isHidden(x) || (TV.pref("showAdult") ? false : D.catOf(x).adult)) return;
                var k = x._ref && x._ref.id ? "t" + x._ref.id : D.versionKey(x);
                if (seen[k]) return;
                seen[k] = 1; out.push(x);
            });
            return out;
        }
        if (kind === "movie" && meta.collection) TV.meta.collection(meta.collection.id).then(function (parts) {
            if (my !== token || !parts.length) return null;
            return D.findTitles(part, parts).then(function (found) {
                var l = oneEach(found);
                if (my !== token || !l.length) return;
                extraLists.saga = { title: meta.collection.name || T("The Saga"), items: l };
                drawSoon();
            });
        });
        TV.meta.similar(kind, meta).then(function (list) {
            if (my !== token || !list.length) return null;
            return D.findTitles(part, list).then(function (found) {
                var l = oneEach(found).slice(0, 30);
                if (my !== token || !l.length) return;
                extraLists.similar = { title: T("More Like This"), items: l };
                drawSoon();
            });
        });
        // The director's other movies (a series: its creator's other series)
        var who = (meta.directors || [])[0];
        if (who && who.id) TV.meta.byPerson(who.id, kind).then(function (list) {
            if (my !== token || !list.length) return null;
            return D.findTitles(part, list).then(function (found) {
                var l = oneEach(found).slice(0, 30);
                if (my !== token || !l.length) return;
                extraLists.director = { title: kind === "movie" ? T("Directed by {name}", { name: who.name }) : T("From {name}", { name: who.name }), items: l };
                drawSoon();
            });
        });
    }

    /* ---------- where a series starts again: the episode in progress, or the next one after a watched one ---------- */
    function allEps() { var all = []; seasonKeys.forEach(function (k) { all = all.concat(seasons[k]); }); return all; }
    function startEp() {
        var r = D.resumeOf(item.id), ep = r && r.ep ? findEp(r.ep) : null;
        if (!ep) return null;
        if (r.upNext) return { ep: ep, pos: 0, next: true };                 // set when the episode before was finished
        var er = D.resumeOf(item.id + "|" + ep.id);
        if (D.watched(item, ep)) { var n = nextEp(ep); return n ? { ep: n, pos: 0, next: true } : { ep: ep, pos: 0, next: false }; }
        return { ep: ep, pos: er ? er.pos : (r.pos || 0), next: false };
    }
    function seasonDone(k) { var l = seasons[k] || []; return l.length > 0 && l.every(function (e) { return D.watched(item, e); }); }

    /* ---------- drawing ----------
       The page is drawn again as its parts arrive (TMDB, the age rating, the saga, More Like This…), up to six times
       in its first second. What did not change is kept, not made again: the title (or its logo, which used to show as
       plain text first and then swap) and each row of covers whose titles are the same, so nothing on screen blinks. */
    var btnIds = [], btnFocus = null, btnMoved = false, paintedZone = null;
    var keptTitle = null, keptStrips = {}, titleShown = false, logoOk = TV.logoSeen || (TV.logoSeen = {});
    function titleNode(it, m) {
        var text = (!it.virtual && it.name) ? it.name : (m.title || it.title || it.name), logo = m.logo || "";
        var k = text + "|" + logo + "|" + (meta === null ? 0 : 1);
        if (keptTitle && keptTitle.k === k) return keptTitle.node;
        if (keptTitle && keptTitle.logo && keptTitle.logo === logo && keptTitle.node.tagName === "IMG") { keptTitle.k = k; return keptTitle.node; }
        var title = el("div", "detail__title", esc(text)), box = { k: k, node: title, logo: logo };
        keptTitle = box;
        if (logo && logoOk[logo]) {                   // its logo seen before: straight away
            var im0 = el("img", "detail__logo"); box.node = im0; titleShown = true;
            // seen before but not loading now (offline, gone): the name again, never a broken picture
            im0.onerror = function () {
                delete logoOk[logo];
                if (keptTitle !== box || box.node !== im0) return;
                box.node = title; box.logo = "";
                if (im0.parentNode) im0.parentNode.replaceChild(title, im0);
            };
            im0.src = logo;
            return im0;
        }
        // The name waits a moment, unseen, for the logo (or for TMDB to say there is none), then fades in once
        if (!titleShown && (logo || meta === null)) {
            title.classList.add("is-waiting");
            setTimeout(function () { title.classList.remove("is-waiting"); titleShown = true; }, logo ? 900 : 700);
        } else titleShown = true;
        if (logo) {
            var im = el("img", "detail__logo is-new");
            im.onload = function () {
                logoOk[logo] = 1;
                if (keptTitle !== box) return;
                box.node = im; titleShown = true;
                if (title.parentNode) title.parentNode.replaceChild(im, title);
            };
            im.onerror = function () { if (keptTitle === box) { title.classList.remove("is-waiting"); titleShown = true; } };
            im.src = logo;
        }
        return title;
    }
    function keptStrip(id, items, make, idOf) {
        var sig = items.map(idOf || function (x) { return x && (x.id || ""); }).join(","), was = keptStrips[id];
        if (was && was.sig === sig) return was.strip;
        var s = make();
        keptStrips[id] = { sig: sig, strip: s };
        return s;
    }
    /* The page is made once per title opened (pg) and patched as its parts arrive: the title, the line of facts, the
       plot, the buttons (each kept by what it does), the rows. 1.5.0.4 emptied and made the whole page again up to seven
       times in its first seconds: the buttons blinked and the remote's place could change under the finger. */
    var pg = null;
    function put(node, html) {
        if (node._h !== html) { node._h = html; node.innerHTML = html; }
        node.style.display = html ? "" : "none";
    }
    // Keep already visible badges mounted when certificates, runtime or seasons arrive.
    function putMetadata(node, bits) {
        if (TV.touchOn && TV.touchOn()) { put(node, bits.join("<span class='dot'></span>")); return; }
        var prev = node._bits || [], next = [], hold = document.createElement("div");
        bits.forEach(function (html, i) {
            var old = prev[i], bit;
            if (old && old.html === html) bit = old;
            else {
                hold.innerHTML = html;
                bit = { html: html, el: hold.firstElementChild, sep: i ? el("span", "dot") : null };
                if (old) node.replaceChild(bit.el, old.el);
                else {
                    if (bit.sep) node.appendChild(bit.sep);
                    node.appendChild(bit.el);
                }
                if (old) bit.sep = old.sep;
            }
            next.push(bit);
        });
        for (var i = bits.length; i < prev.length; i++) {
            if (prev[i].sep) node.removeChild(prev[i].sep);
            node.removeChild(prev[i].el);
        }
        node._bits = next;
        node.style.display = bits.length ? "" : "none";
    }
    function makePage() {
        inner.innerHTML = "";
        pg = { main: el("div", "detail__main"), title: null, meta: el("div", "detail__meta"), tag: el("div", "detail__tagline"), desc: el("div", "detail__desc"),
               prog: el("div", "detail__progress"), btns: el("div", "detail__btns"), people: el("div", "detail__people"), section: el("div", "detail__section"),
               btnEls: {}, acts: {}, seasonSig: null, castStrip: null, castEl: null };
        [pg.meta, pg.tag, pg.desc, pg.prog, pg.btns, pg.people].forEach(function (n) { pg.main.appendChild(n); });
        inner.appendChild(pg.main); inner.appendChild(pg.section);
        mainEl = pg.main; sectionEl = pg.section;
        seasonEls = []; seasonRow = null;
        btnNav = new TV.Nav({ onSelect: function (i) { var b = btnNav.tiles[i], a = b && pg.acts[b._act]; btnMoved = true; if (a) a(); } });
    }
    /* children of box in this order, moving only what is out of place; the others go */
    function order(box, nodes) {
        var at = box.firstChild;
        nodes.forEach(function (n) { if (n === at) at = at.nextSibling; else box.insertBefore(n, at); });
        while (at) { var nx = at.nextSibling; box.removeChild(at); at = nx; }
    }
    function draw() {
        var it = item, m = meta || {};
        var keepZone = zone, keep = {};
        if (!pg) makePage();
        // the button the viewer moved to (until then the first: Play once it is there)
        if (btnMoved && btnNav && btnIds.length && btnNav.index >= 0) btnFocus = btnIds[btnNav.index] || btnFocus;
        if (epStrip) keep.eps = epStrip.index;
        if (castStrip) keep.cast = castStrip.index;
        extras.forEach(function (x) { keep[x.id] = x.strip.index; });

        // ---- the first screen: everything one under the other, anchored at the bottom ----
        var tn = titleNode(it, m);
        if (tn.parentNode !== pg.main) {
            if (pg.title && pg.title.parentNode === pg.main) pg.main.replaceChild(tn, pg.title);
            else pg.main.insertBefore(tn, pg.main.firstChild);
        }
        pg.title = tn;
        var bits = [];
        var age = TV.meta.certBadge(certInfo);
        var touch = TV.touchOn && TV.touchOn();
        if (age && touch) bits.push(age);
        var imdbScore = (TV.meta && TV.meta.knownImdb) ? TV.meta.knownImdb(it, m) : (m.imdb || 0);
        if (imdbScore) bits.push(TV.meta.imdbBadge(imdbScore));
        var rtInfo = (TV.meta && TV.meta.knownRt) ? TV.meta.knownRt(it, m) : null;
        if (rtInfo && rtInfo.score && TV.meta.rtBadge) bits.push(TV.meta.rtBadge(rtInfo.score, rtInfo.kind));
        if (m.year || it.year) bits.push("<span>" + (m.year || it.year) + "</span>");
        if (m.genres && m.genres.length) bits.push("<span>" + esc(m.genres.join(", ")) + "</span>");
        else if (it.genre) bits.push("<span>" + esc(it.genre) + "</span>");
        if (it.kind === "movie" && (m.runtime || it._dur)) bits.push("<span>" + esc(TV.runtime(m.runtime || Math.round(it._dur / 60))) + "</span>");
        if (it.kind === "series" && (seasonKeys.length || m.seasons)) { var n = seasonKeys.length || m.seasons; bits.push("<span>" + esc(n > 1 ? T("{n} seasons", { n: n }) : T("1 season")) + "</span>"); }
        var cat = D.catOf(it);
        if (cat.tag) bits.push("<span class='badge'>" + esc(cat.tag) + "</span>");
        if (it.kind === "movie" && D.watched(it)) bits.push("<span class='detail__seen'>" + TV.icon("check", 24) + esc(T("Watched")) + "</span>");
        if (age && !touch) bits.push(age);
        putMetadata(pg.meta, bits);
        put(pg.tag, m.tagline ? esc(m.tagline) : "");
        put(pg.desc, esc(m.overview || it._plot || it.plot || (meta === null ? "" : T("No description available."))));
        pg.desc.style.display = "";

        var r = D.resumeOf(it.id), start = it.kind === "series" ? startEp() : null, prog = "";
        if (it.kind === "movie" && r && r.dur && r.pos >= 10 && !r.done) {
            prog = "<div class='bar'><i style='width:" + Math.round(100 * r.pos / r.dur) + "%'></i></div><span>" +
                esc(T("{n} min left", { n: Math.max(1, Math.round((r.dur - r.pos) / 60)) })) + "</span>";
        }
        if (start && !start.next && start.pos >= 10) {
            var er = D.resumeOf(it.id + "|" + start.ep.id);
            if (er && er.dur) prog = "<div class='bar'><i style='width:" + Math.round(100 * er.pos / er.dur) + "%'></i></div><span>" +
                esc(T("S{s} E{e}", { s: start.ep.season, e: start.ep.episode }) + " · " + T("{n} min left", { n: Math.max(1, Math.round((er.dur - er.pos) / 60)) })) + "</span>";
        }
        put(pg.prog, prog);
        var btns = [], ids = [], seenBtn = {};
        function add(id, cls, html, act) {
            var b = pg.btnEls[id], c = "btn" + (cls ? " " + cls : "");
            if (!b) { b = pg.btnEls[id] = el("div", c); b._act = id; b._cls = c; }
            if (b._cls !== c) { b._cls = c; b.className = c; }
            if (b._h !== html) { b._h = html; b.innerHTML = html; }
            pg.acts[id] = act; seenBtn[id] = 1;
            btns.push(b); ids.push(id);
        }
        var first = null, epSUrl = "";
        if (it.kind === "movie") {
            if (r && r.pos >= 10 && !r.done) {
                add("resume", "btn--primary", TV.icon("play", 28) + esc(T("Resume")), function () { play(it, r.pos); });
                add("restart", "", TV.icon("restart", 28) + esc(T("Start Over")), function () { play(it, 0); });
            } else add("play", "btn--primary", TV.icon("play", 28) + esc(T("Play")), function () { play(it, 0); });
        } else {
            first = start ? start.ep : firstEp();
            if (first) {
                var resuming = start && !start.next && start.pos >= 10;
                var label = resuming ? T("Resume S{s} E{e}", { s: first.season, e: first.episode }) : T("Play S{s} E{e}", { s: first.season, e: first.episode });
                add("play", "btn--primary", TV.icon("play", 28) + esc(label), function () { playEp(first, resuming ? start.pos : 0); });
                epSUrl = TV.stremio && TV.stremio.account() ? prefetchEp(it, first, token) : "";
            }
        }
        var isSeries = it.kind === "series";
        var plVers = playlistVersions(it);
        var activeSUrl = isSeries ? epSUrl : it._sUrl;
        var stVers = isSeries
            ? (epSUrl && it._epSUrl === epSUrl && it._epStreams ? it._epStreams : [])
            : (it._streams || []);
        var stOthers = isSeries
            ? (epSUrl && it._epSUrl === epSUrl && it._epOthers ? it._epOthers : [])
            : (it._others || []);
        // fork: a Stremio movie or series always shows Versions (while its addons answer, and with a single stream), so a stream can be chosen
        var stWait = isSeries
            ? (!!epSUrl && (it._epSUrl !== epSUrl || !it._epStreams))
            : (!!it._sUrl && !it._streams);
        var stUpdating = !!activeSUrl && (stWait || (isSeries ? !!it._epSPending : !!it._sPending));
        function openVersions() {
            if (isSeries) {
                if (!first) { TV.toast(T("Loading…")); return; }
                if (epSUrl) {
                    if (stWait) {
                        TV.toast(T("Loading…"));
                        var p = (it._epSUrl === epSUrl && it._epSPromise) ? it._epSPromise : TV.stremio.versions(epSUrl);
                        p.then(function (res) {
                            if (!isOpen || item !== it) return;
                            var playable = (res && res.playable) || (it._epSUrl === epSUrl && it._epStreams) || [];
                            var others = (res && res.others) || (it._epSUrl === epSUrl && it._epOthers) || [];
                            epVersions(first, epSUrl, playable, others, plVers);
                        }, function (e) {
                            if (!isOpen || item !== it) return;
                            if (plVers.length) epVersions(first, epSUrl, [], [], plVers);
                            else TV.toast((e && e.message) || T("Your Stremio addons found nothing that plays on a TV for this title."));
                        });
                        return;
                    }
                    epVersions(first, epSUrl, stVers, stOthers, plVers);
                    return;
                }
                if (plVers.length > 1) { epVersions(first, "", [], [], plVers); return; }
                TV.toast(T("Your Stremio addons found nothing that plays on a TV for this title."));
                return;
            }
            if (stWait) { TV.toast(T("Loading…")); return; }
            if (!plVers.length && !stVers.length && !stOthers.length) { TV.toast(T("Your Stremio addons found nothing that plays on a TV for this title.")); return; }
            versionsMenu(it, plVers, stVers, stOthers);
        }
        if (plVers.length + stVers.length + stOthers.length > 1 || !!activeSUrl) {
            var vCount = plVers.length + stVers.length + stOthers.length;
            var shownCount = Math.min(99, vCount);
            var cntStr = "(" + shownCount + ")";
            var vCls = "btn--versions" + (stUpdating ? " is-updating" : "");
            var existingV = pg.btnEls.versions;
            if (existingV && existingV.querySelector && existingV.querySelector(".btn__vcnt")) {
                var fullCls = "btn " + vCls + (existingV.classList.contains("is-focused") ? " is-focused" : "");
                if (existingV._cls !== "btn " + vCls) { existingV._cls = "btn " + vCls; existingV.className = fullCls; }
                var vcnt = existingV.querySelector(".btn__vcnt");
                if (existingV._vCnt !== cntStr) {
                    var changedCount = existingV._vCnt !== undefined && existingV._vItem === it.id;
                    existingV._vCnt = cntStr;
                    existingV._vItem = it.id;
                    vcnt.textContent = cntStr;
                    if (changedCount) {
                        vcnt.classList.remove("is-tick");
                        void vcnt.offsetWidth;
                        vcnt.classList.add("is-tick");
                    }
                }
                pg.acts.versions = openVersions;
                seenBtn.versions = 1;
                btns.push(existingV); ids.push("versions");
            } else {
                add("versions", vCls, TV.icon("quality", 28) + "<span class='btn__vlbl'>" + esc(T("Versions")) + "</span><span class='btn__vcnt'>" + esc(cntStr) + "</span>", openVersions);
                pg.btnEls.versions._vCnt = cntStr;
                pg.btnEls.versions._vItem = it.id;
            }
        }
        // its trailer, from TMDB, played inside the app (#39)
        if (m.trailer && TV.video) add("trailer", "", TV.icon("film", 28) + esc(T("Trailer")), function () {
            TV.video.play({ id: m.trailer, title: m.title || it.title || it.name, channel: T("Trailer"), hint: T("OK pause · ◀ ▶ 10 s · Back to the title") });
        });
        var inl = D.inMyList(it.id);
        add("mylist", "", TV.icon(inl ? "check" : "plus", 28) + esc(T("My List")), function () {
            var on = D.toggleMyList(it.id);
            TV.toast(on ? T("Added to My List") : T("Removed from My List"));
            draw();
        });
        if (m.tmdbId && TV.taste.enrich(it, m, TV.homeRef && TV.homeRef(it, m)) && TV.homeTasteChanged) TV.homeTasteChanged();
        var liked = TV.taste.liked(it, m);
        add("like", "btn--like", TV.icon("heart", 27) + esc(liked ? T("Liked") : T("Like")), function () {
            var on = TV.taste.toggle(it, meta, TV.homeRef && TV.homeRef(it, meta));
            if (on === null) { TV.toast(T("Couldn’t save your preference")); return; }
            if (TV.homeTasteChanged) TV.homeTasteChanged();
            TV.toast(on ? T("Liked") : T("Like removed"));
            draw();
        });
        pg.btnEls.like.setAttribute("role", "button");
        pg.btnEls.like.setAttribute("aria-label", T("Like"));
        pg.btnEls.like.setAttribute("aria-pressed", liked ? "true" : "false");
        var disliked = TV.taste.disliked && TV.taste.disliked(it, m);
        add("dislike", "btn--dislike", TV.icon("thumbDown", 27) + esc(disliked ? T("Disliked") : T("Dislike")), function () {
            var on = TV.taste.toggleDislike && TV.taste.toggleDislike(it, meta, TV.homeRef && TV.homeRef(it, meta));
            if (on === null) { TV.toast(T("Couldn’t save your preference")); return; }
            if (TV.homeTasteChanged) TV.homeTasteChanged();
            TV.toast(on ? T("Disliked") : T("Dislike removed"));
            draw();
        });
        pg.btnEls.dislike.setAttribute("role", "button");
        pg.btnEls.dislike.setAttribute("aria-label", T("Dislike"));
        pg.btnEls.dislike.setAttribute("aria-pressed", disliked ? "true" : "false");
        Object.keys(pg.btnEls).forEach(function (id) { if (!seenBtn[id]) { delete pg.btnEls[id]; delete pg.acts[id]; } });
        order(pg.btns, btns);
        var people = [];
        if (m.director && m.director.length) people.push("<b>" + esc(it.kind === "series" ? T("Created by") : T("Director")) + "</b>  " + esc(m.director.join(", ")));
        if (m.cast && m.cast.length) people.push("<b>" + esc(T("Cast")) + "</b>  " + esc(m.cast.slice(0, 6).map(function (c) { return typeof c === "string" ? c : c.name; }).join(", ")));
        put(pg.people, people.join("<br>"));
        /* The button in focus is kept by what it does, not by its place: Versions or Trailer arriving before it used to
           move the focus onto another button (My List became Versions under the remote). A button that went: the one
           before it in the old row that is still there, else the first. */
        var at = btnMoved && btnFocus ? ids.indexOf(btnFocus) : 0;
        if (at < 0) {
            at = 0;
            for (var bi = btnIds.indexOf(btnFocus) - 1; bi >= 0; bi--) { var kk = ids.indexOf(btnIds[bi]); if (kk >= 0) { at = kk; break; } }
        }
        var sameBtns = btnIds.join() === ids.join() && btnNav.tiles.length === btns.length && btnNav.index === at;
        btnIds = ids;
        btnFocus = ids[at] || null;
        if (!sameBtns) btnNav.setTiles(btns, at);

        // ---- below: seasons and episodes, the saga, More Like This, the cast ----
        var parts = [];
        epStrip = null;
        if (it.kind === "series" && seasonKeys.length) {
            var sSig = seasonKeys.map(function (k) { return k + (seasonDone(k) ? "w" : ""); }).join(",");
            if (pg.seasonSig !== sSig || !seasonRow) {
                pg.seasonSig = sSig;
                seasonRow = el("div", "detail__seasons");
                seasonEls = seasonKeys.map(function (k) {
                    var c = el("div", "chip", esc(T("Season {n}", { n: k })) + (seasonDone(k) ? "<span class='chip__seen'>" + TV.icon("check", 22) + "</span>" : ""));
                    seasonRow.appendChild(c);
                    return c;
                });
                var sortChip = el("div", "chip chip--sort", esc(epSortLabel(seasonKeys[seasonIndex])));
                sortChip.addEventListener("click", function (ev) { ev.stopPropagation(); toggleEpSort(); });
                seasonRow.appendChild(sortChip);
                seasonEls.push(sortChip);
            } else if (seasonEls.length > seasonKeys.length) {
                seasonEls[seasonKeys.length].textContent = epSortLabel(seasonKeys[seasonIndex]);
            }
            parts.push(seasonRow);
            var eps = displayEps(seasonKeys[seasonIndex]);
            // the same episodes: the row is kept, and an episode whose name, picture or progress came since is filled again in place
            epStrip = keptStrip("eps:" + seasonKeys[seasonIndex], eps, function () {
                var s0 = new TV.Strip({ items: eps, height: 400, left: 0, width: 1728, gap: 32, make: makeEp, onFocus: function () {} });
                s0.root.className = "detail__eps";
                return s0;
            });
            epStrip.cards.forEach(function (c) { if (c && c._ep && c._sig !== epSig(c._ep)) fillEp(c, c._ep); });
            parts.push(epStrip.root);
            if (keep.eps >= 0 && keep.eps !== undefined) { if (epStrip.index !== Math.min(keep.eps, eps.length - 1)) epStrip.focus(Math.min(keep.eps, eps.length - 1), true); }
            else if (start && eps.length <= 20) { var si = eps.indexOf(start.ep); if (si >= 0) epStrip.focus(si, true); }
            else if (eps.length > 20) epStrip.focus(0, true);
        } else { seasonRow = null; seasonEls = []; }
        extras = [];
        ["saga", "similar", "director"].forEach(function (id) {
            var x = extraLists[id];
            if (!x || !x.items.length) return;
            var s = keptStrip(id, x.items, function () {
                var s0 = new TV.Strip({ title: x.title, items: x.items, height: 440, left: 0, width: 1728, make: function (t) { return TV.card.poster(t); } });
                s0.root.classList.add("detail__row");
                return s0;
            });
            // Same IDs can gain artwork after the initial catalog match. Keep the strip and its focus.
            s.items = x.items;
            s.cards.forEach(function (card, i) {
                var current = x.items[i];
                if (card._item !== current || TV.card.differs(card, current)) TV.card.rebind(card, current);
            });
            parts.push(s.root);
            extras.push({ id: id, strip: s });
            if (keep[id] !== undefined && s.index !== Math.min(keep[id], x.items.length - 1)) s.focus(Math.min(keep[id], x.items.length - 1), true);
        });
        castStrip = null; castEl = null;
        var castList = (m.cast || []).filter(function (c) { return c && typeof c === "object" && c.id; });
        if (castList.length) {
            if (!pg.castEl) { pg.castEl = el("div", "detail__cast"); pg.castEl.appendChild(el("div", "detail__h", esc(T("Cast & Crew")))); }
            castEl = pg.castEl;
            castStrip = keptStrip("cast", castList, function () {
                var s0 = new TV.Strip({ items: castList, height: 300, left: 0, width: 1728, gap: 26, make: makePerson });
                s0.root.className = "detail__caststrip";
                return s0;
            }, function (c) { return c.id; });
            if (castEl.lastChild !== castStrip.root) { if (castEl.childNodes.length > 1) castEl.removeChild(castEl.lastChild); castEl.appendChild(castStrip.root); }
            parts.push(castEl);
            if (keep.cast !== undefined && castStrip.index !== Math.min(keep.cast, castList.length - 1)) castStrip.focus(Math.min(keep.cast, castList.length - 1), true);
        }
        order(pg.section, parts);
        zones = ["btns"];
        if (seasonRow) zones.push("seasons");
        if (epStrip && epStrip.items.length) zones.push("eps");
        extras.forEach(function (x) { zones.push(x.id); });
        if (castStrip) zones.push("cast");
        zone = zones.indexOf(keepZone) >= 0 ? keepZone : "btns";
        paint();
    }
    function epSig(e) {
        var er = D.resumeOf(item.id + "|" + e.id);
        return (e._name || e.title || "") + "|" + (e._still || e.image || "") + "|" + (e.dur || 0) + "|" + (D.watched(item, e) ? "w" : "") + (er && er.dur ? ":" + Math.round(100 * er.pos / er.dur) : "");
    }
    function makeEp(ep) {
        var c = el("div", "ep");
        c._ep = ep;
        fillEp(c, ep);
        c._art = function () {
            c._artUrl = TV.sized(ep._still || ep.image || (meta && meta.backdrop) || item.backdrop || item.poster, "w500");     // the poster rather than black (#49)
            var url = c._artUrl, art = c.firstChild;
            if (url) { var im = new Image(); im.onload = function () { TV.later(function () { if (c._artUrl === url) art.style.backgroundImage = TV.cssUrl(url); }); }; im.src = url; }
        };
        return c;
    }
    /* an episode's card filled (again: its name, picture, length or progress came since), its picture kept until a new one is there */
    function fillEp(c, ep) {
        var sig = epSig(ep), first = !c.firstChild;
        c._sig = sig;
        var art = c.firstChild || el("div", "ep__art"), key = item.id + "|" + ep.id, r = D.resumeOf(key);
        if (first) c.appendChild(art);
        [].slice.call(art.querySelectorAll(".ep__seen, .card__bar")).forEach(function (x) { art.removeChild(x); });
        c.classList.toggle("is-seen", D.watched(item, ep));
        if (D.watched(item, ep)) art.appendChild(el("div", "ep__seen", TV.icon("check", 20) + esc(T("Watched"))));
        else if (r && r.dur) { var b = el("div", "card__bar"); b.innerHTML = "<i style='width:" + Math.round(100 * Math.min(1, r.pos / r.dur)) + "%'></i>"; art.appendChild(b); }
        var n = esc(T("Episode {n}", { n: ep.episode })) + (ep.dur ? " · " + esc(TV.runtime(Math.round(ep.dur / 60))) : "") + (ep.fromStremio ? " · Stremio" : "");
        var t = esc(ep._name || ep.title || T("Episode {n}", { n: ep.episode })), d = esc(ep._plot || ep.plot || "");
        if (first) { c.appendChild(el("div", "ep__n", n)); c.appendChild(el("div", "ep__t", t)); c.appendChild(el("div", "ep__d", d)); }
        else { put(c.childNodes[1], n); put(c.childNodes[2], t); put(c.childNodes[3], d); c.childNodes[3].style.display = ""; }
        // a better picture than the one shown (TMDB's still after the poster): loaded, then swapped
        if (!first && c._artUrl && c._art && TV.sized(ep._still || ep.image || (meta && meta.backdrop) || item.backdrop || item.poster, "w500") !== c._artUrl) c._art();
    }
    var drawFrame = 0;
    function drawSoon() {
        if (drawFrame) return;
        drawFrame = requestAnimationFrame(function () { drawFrame = 0; if (isOpen) draw(); });
    }
    TV.meta.onRating(function (m) { if (isOpen && m === meta) drawSoon(); });      // a rating that came after the page
    function makePerson(c) {
        var d = el("div", "pcard"), ph = el("div", "pcard__photo");
        ph.textContent = String(c.name || "").split(/\s+/).map(function (w) { return w.charAt(0); }).join("").slice(0, 2).toUpperCase();
        d.appendChild(ph);
        d.appendChild(el("div", "pcard__name", esc(c.name)));
        d.appendChild(el("div", "pcard__role", esc(c.role || "")));
        d._art = function () {
            if (!c.photo) return;
            var im = new Image();
            im.onload = function () { ph.textContent = ""; ph.style.backgroundImage = TV.cssUrl(c.photo); };
            im.src = c.photo;
        };
        return d;
    }
    function enrichSeason() {
        var k = seasonKeys[seasonIndex];
        if (!tmdbTv || !k) return;
        var my = token;
        TV.meta.season(tmdbTv, k).then(function (s) {
            if (!s || my !== token) return;
            var changed = false;
            (seasons[k] || []).forEach(function (ep) {
                var x = s.eps[ep.episode];
                if (!x) return;
                ep._name = x.name; ep._plot = x.overview; if (x.still && !ep.image) ep._still = x.still; if (!ep.dur && x.runtime) ep.dur = x.runtime * 60;
                changed = true;
            });
            if (changed && seasonKeys[seasonIndex] === k) drawSoon();
        });
    }
    function extraOf(z) { for (var i = 0; i < extras.length; i++) if (extras[i].id === z) return extras[i]; return null; }
    function stripOf(z) { if (z === "eps") return epStrip; if (z === "cast") return castStrip; var x = extraOf(z); return x ? x.strip : null; }
    function topIn(e) { var y = 0; while (e && e !== inner) { y += e.offsetTop; e = e.offsetParent; } return y; }
    function paint() {
        if (zone === "btns") btnNav.refocus(); else btnNav.blur();
        seasonEls.forEach(function (c, i) { c.classList.toggle("is-current", i === seasonIndex); c.classList.toggle("is-focused", zone === "seasons" && i === seasonIndex); });
        /* Many seasons (#49: 17 on a portal): the row follows the season chosen, the ones past the screen's edge came into
           view no more, and changing season seemed to change nothing */
        var sc = seasonEls[seasonIndex];
        if (seasonRow && sc) {
            var vw = 1728, x = Math.max(0, Math.min(sc.offsetLeft + sc.offsetWidth / 2 - vw / 2, seasonRow.scrollWidth - vw));
            seasonRow.style.transform = x > 0 ? "translateX(" + (-Math.round(x)) + "px)" : "";
        }
        if (epStrip) epStrip.setActive(zone === "eps");
        extras.forEach(function (x) { x.strip.setActive(zone === x.id); });
        if (castStrip) castStrip.setActive(zone === "cast");
        // the row in use comes up under the top of the screen; the first screen when on the buttons
        var target = zone === "seasons" || zone === "eps" ? seasonRow : zone === "cast" ? castEl : (extraOf(zone) ? extraOf(zone).strip.root : null);
        var y = target ? topIn(target) - 110 : 0;
        /* On a phone the finger owns the page's scroll: a redraw (a late stream count, a new row) leaves it where the
           finger put it; only a change of zone (the remote, a tap on a row) moves it */
        var touchUi = document.body && document.body.classList.contains("is-touch");
        if (TV.touchMoving || (touchUi && zone === paintedZone)) return;
        paintedZone = zone;
        inner.style.transform = "translateY(" + (-Math.max(0, y)) + "px)";
    }

    /* A rotation with a title open (js/touch.js TV.onLayout, after its rows of cards were measured again): the row in use
       comes back under the top of the screen, even when it is the same row as before (1.5.0.12 audit R1: More Like This
       was left 52 px above the screen). On the buttons, a page a finger scrolled stays where it was, within the new page. */
    TV.onLayout = TV.onLayout || [];
    TV.onLayout.push(function () {
        if (!isOpen || !inner) return;
        var touchUi = document.body && document.body.classList.contains("is-touch");
        if (touchUi && zone === "btns") {
            var m = (inner.style.transform || "").match(/translate(?:3d)?\(\s*[-\d.]+px\s*,\s*([-\d.]+)px|translateY\(\s*([-\d.]+)px/);
            var y = m ? -parseFloat(m[1] || m[2]) : 0, wrap = inner.parentNode, vh = (wrap && wrap.clientHeight) || 1080;
            var max = Math.max(0, (inner.scrollHeight || 0) - vh + 140);
            if (y > max) inner.style.transform = "translateY(" + (-Math.round(max)) + "px)";
            return;
        }
        paintedZone = null;
        inner.style.transition = "none";
        paint();
        void inner.offsetHeight;
        inner.style.transition = "";
    });

    function effectiveEpOrder(k) {
        var saved = TV.load ? TV.load("epSortOrder", "") : "";
        if (saved === "asc" || saved === "desc") return saved;
        var list = seasons[k] || [];
        return list.length > 20 ? "desc" : "asc";
    }
    function epSortLabel(k) {
        return effectiveEpOrder(k) === "desc" ? "\u21C5 Newest First" : "\u21C5 Oldest First";
    }
    function toggleEpSort() {
        var k = seasonKeys[seasonIndex];
        if (!k) return;
        var curEp = epStrip && epStrip.current ? epStrip.current() : null;
        var curId = curEp && curEp.id;
        var next = effectiveEpOrder(k) === "desc" ? "asc" : "desc";
        if (TV.save) TV.save("epSortOrder", next);
        if (seasonEls[seasonKeys.length]) seasonEls[seasonKeys.length].textContent = epSortLabel(k);
        var eps = displayEps(k);
        if (epStrip) {
            var ni = 0;
            if (curId) {
                for (var i = 0; i < eps.length; i++) if (eps[i] && eps[i].id === curId) { ni = i; break; }
            }
            epStrip.items = eps; epStrip.index = ni; epStrip.scroll = 0; epStrip.build(); epStrip.focus(ni, true);
            Object.keys(keptStrips).forEach(function (kk) { if (keptStrips[kk].strip === epStrip) delete keptStrips[kk]; });
        }
        paint();
    }
    /* Shows with >20 episodes in a season (daily/weekly IPTV shows): newest episode first by default until the viewer chooses.
       Shorter shows (<=20 episodes): ascending order (Ep 1, 2, 3...) by default. */
    function displayEps(k) {
        var list = (seasons[k] || []).slice();
        return effectiveEpOrder(k) === "desc" ? list.reverse() : list;
    }
    function firstEp() { var k = seasonKeys[0]; return k ? seasons[k][0] : null; }
    function findEp(id) { for (var i = 0; i < seasonKeys.length; i++) { var l = seasons[seasonKeys[i]]; for (var j = 0; j < l.length; j++) if (l[j].id === id) return l[j]; } return null; }
    // fork: only treat the next episode as immediately available if it has already aired (future episodes wait for New Episodes)
    function nextEp(ep) { var all = allEps(), i = all.indexOf(ep), nx = i >= 0 ? all[i + 1] || null : null; return nx && !(nx.released && Date.parse(nx.released) > Date.now()) ? nx : null; }

    /* ---------- OK held ---------- */
    function titleMenu() {
        var it = item, items = [];
        if (it.kind === "movie") {
            var done = D.watched(it);
            items.push({ label: done ? T("Mark as Unwatched") : T("Mark as Watched"), icon: "eyeCheck", run: function () { D.markWatched(it, null, !done); draw(); } });
        } else if (seasonKeys.length) {
            var all = allEps(), allDone = all.every(function (e) { return D.watched(it, e); });
            items.push({ label: allDone ? T("Mark Series as Unwatched") : T("Mark Series as Watched"), icon: "eyeCheck", run: function () { D.markWatched(it, all, !allDone); draw(); } });
        }
        items.push({ label: T("Hide This Title"), icon: "eyeOff", run: function () { hide(it); } });
        TV.menu(it.title || it.name, items);
    }
    function epMenu(ep) {
        if (!ep) return;
        var done = D.watched(item, ep), k = seasonKeys[seasonIndex], sd = seasonDone(k);
        var items = [
            { label: done ? T("Mark as Unwatched") : T("Mark as Watched"), icon: "eyeCheck", run: function () { D.markWatched(item, [ep], !done); draw(); } },
            { label: sd ? T("Mark Season {n} as Unwatched", { n: k }) : T("Mark Season {n} as Watched", { n: k }), icon: "eyeCheck", run: function () { D.markWatched(item, seasons[k], !sd); draw(); } }
        ];
        // its versions: the playlist's, then the streams of your Stremio addons (the next episodes then take the same)
        var sUrl = TV.stremio && TV.stremio.account() ? epStremioUrl(ep) : "";
        if (sUrl) items.unshift({ label: T("Versions"), icon: "quality", run: function () {
            TV.toast(T("Loading…"));
            TV.stremio.versions(sUrl).then(function (r) { epVersions(ep, sUrl, r.playable, r.others || [], playlistVersions(item)); }, function (e) { TV.toast(e.message); });
        } });
        TV.menu(T("S{s} E{e}", { s: ep.season, e: ep.episode }) + " · " + (ep._name || ep.title || ""), items);
    }
    function epVersions(ep, sUrl, st, others, plVers) {
        others = others || [];
        var it = item, fromPl = !ep.fromStremio && !isStremio(ep), pref = !fromPl || seriesPrefers(it);
        var pl = fromPl ? (plVers && plVers.length ? plVers : playlistVersions(it)) : [];
        if (!st.length && !others.length && !pl.length) { TV.toast(T("Your Stremio addons found nothing that plays on a TV for this title.")); return; }
        var cur = sUrl && TV.stremio ? TV.stremio.chosen(sUrl) : "";
        var preferBetterSt = false;
        if (!pref && !seriesPrefersIptv(it) && st.length && pl.length) {
            var prefQ = TV.pref("preferredQuality") || "highest";
            var plScore = bestPlaylistScore(it), bestSt = 0;
            st.forEach(function (x) { var q = textQualScore(x.label || ""); if (q > bestSt) bestSt = q; });
            if (prefQ === "1080p") {
                var has1080 = st.some(function (x) { var q = textQualScore(x.label || ""); return q >= 1080 && q < 2160; });
                if ((plScore >= 2160 && has1080) || (plScore < 1080 && bestSt >= 1080)) preferBetterSt = true;
            } else if (prefQ !== "auto") {
                if (bestSt > plScore) preferBetterSt = true;
            }
        }
        var entries = [];
        pl.forEach(function (v) {
            var c = D.catOf(v);
            var lbl = pl.length > 1
                ? ([c.tag, c.name].filter(Boolean).join(" · ") || v.name)
                : (srcName(v) + (c.name ? " · " + c.name : ""));
            var isCur = v === it && !pref && !preferBetterSt;
            entries.push(playlistVersionEntry(v, lbl, isCur, function () {
                setSeriesPrefers(it, "iptv");
                if (sUrl && TV.stremio && TV.stremio.forget) TV.stremio.forget(sUrl);
                if (v !== it) {
                    var vs = it.versions; v.versions = vs;
                    D.preferVersion(v);
                    open(v, { back: true, playEp: { season: ep.season, episode: ep.episode, pos: 0 } });
                    return;
                }
                draw();
                playEp(ep, 0, D.vodUrl(it, ep));
            }));
        });
        st.forEach(function (x) {
            var on = pref && (TV.stremio.isPick ? TV.stremio.isPick(sUrl, x) : (cur ? x.link === cur : x === st[0]));
            entries.push(streamVersionEntry(x, on, function () {
                TV.stremio.choose(sUrl, x);
                if (fromPl) setSeriesPrefers(it, true);
                draw();
                playEp(ep, 0, sUrl);
            }));
        });
        entries.sort(compareVersionEntries);
        if (!pref && preferBetterSt && entries.length && !entries.some(function (e) { return e.item.check; })) {
            entries[0].item.check = true;
        }
        var items = entries.map(function (e) { return e.item; }).concat(othersItems(byQuality(others)));
        if (items.length) items[0].focus = true;
        TV.menu(T("Versions"), items);
    }
    function hide(it) {
        TV.alert({ title: T("Hide “{name}”?", { name: it.title || it.name }), message: T("It will no longer appear anywhere in APL TV. You can bring it back in Settings, Hidden Titles."), buttons: [
            { label: T("Cancel") },
            { label: T("Hide"), run: function () { D.setHidden(it, true); TV.toast(T("“{name}” is hidden", { name: it.title || it.name })); history = []; close(); } }
        ] });
    }


    /* ---------- Stremio in every title's Versions ---------- */
    function isStremio(v) { return /^stremio:/.test(String((v && v.url) || "")); }
    /* The playlist's versions of a title (not the Stremio catalog's copy of it, whose streams come below) */
    function playlistVersions(it) {
        var vs = it.versions && it.versions.length ? it.versions : [it];
        return vs.filter(function (v) { return !isStremio(v); });
    }
    /* A title's Stremio address: its own (a title of your addons' catalogs), its Stremio copy among its versions, or its
       IMDb id from TMDB. A series: kept for its episodes (the IMDb id of the show). */
    function stremioFor(it, m, my) {
        if (!TV.stremio || !TV.stremio.account() || it !== item) return;
        if (TV.teluguMark) TV.teluguMark(it, m);   // fork: a Telugu title's Telugu streams first (js/telugu.js)
        var dTitle = (m && (m.title || m.original)) || (it._ref && (it._ref.t || it._ref.o)) || it.title || it.name || "";
        var dOrig = (m && m.original) || (it._ref && it._ref.o) || "";
        var dLang = (m && (m.olang || m.lang)) || (it._ref && it._ref.l) || it.wLang || "";
        var dYear = (m && m.year) || (it._ref && it._ref.y) || it.year || 0;
        if (TV.stremio.rememberTmdb && (it.tmdb || (it._ref && it._ref.id))) {
            TV.stremio.rememberTmdb(it.kind === "series" ? "series" : "movie", it.tmdb || it._ref.id, dTitle, dYear, dOrig, dLang);
        }
        if (m && m.imdbId && TV.stremio.rememberTitle) TV.stremio.rememberTitle(m.imdbId, dTitle, dYear, dOrig, dLang);
        if (it.kind === "series") {
            var sid = it.seriesId && /^tt\d+$/.test(it.seriesId) && isStremioSrc(it) ? it.seriesId : (m && m.imdbId) || "";
            if (sid && TV.stremio.rememberTitle) TV.stremio.rememberTitle(sid, dTitle, dYear, dOrig, dLang);
            if (TV.vodTrace && m) TV.vodTrace("DETAIL", "series=" + (it.name || it.title) + " year=" + (it.year || "") + " is=" + dTitle + " " + dYear + " tmdb=" + (m.tmdbId || "") + " imdb=" + sid);
            if (sid && it._imdb !== sid) {
                it._imdb = sid;
                if (Object.keys(seasons).length) addStremioEps(it, my);
                if (my === token) drawSoon();
            }
            return;
        }
        var vs = it.versions || [], own = isStremio(it) ? it : vs.filter(isStremio)[0];
        var url = own ? own.url : m && m.imdbId ? TV.stremio.urlFor("movie", m.imdbId) : "";
        if (!url || (it._sUrl === url && (it._streams !== null || it._sPending))) return;
        it._sUrl = url; it._streams = null; it._others = null; it._sPending = true;
        // Always persist results onto `it` even if the user backed out mid-flight, so reopening never gets stuck on Loading
        function got(r) {
            it._streams = (r && r.playable) || [];
            it._others = (r && r.others) || [];
            if (it._onStreamsPart) it._onStreamsPart(it._streams);
            // the page showing this title now, even if it was closed and opened again since this request started
            if (isOpen && item === it) drawSoon();
        }
        it._sPromise = TV.stremio.versions(url, got).then(function (r) {
            it._sPending = false;
            got(r);
        }, function (e) {
            it._sPending = false;
            TV.log("stremio versions: " + e.message);
            it._streams = []; it._others = [];
            if (e.temporary) {
                it._sUrl = url; it._sPromise = null; it._streams = null;
                if (isOpen && item === it) TV.toast(e.message);
            }
            if (isOpen && item === it) drawSoon();
        });
    }
    function isStremioSrc(it) { var s = D.sourceOf(it); return !!s && s.type === "stremio"; }
    function srcName(v) { var s = D.sourceOf(v); return (s && s.name) || T("Playlist"); }
    /* A stream the screen cannot play by itself: said so, with what to do */
    /* A stream this TV cannot play: a torrent without Stremio's app on the TV (install it), a link needing headers */
    function othersItems(list) {
        return list.map(function (x) {
            return {
                label: x.label + " · " + (x.why === "torrent" ? T("Install Stremio") : T("Needs a Streaming Server")),
                badges: [{ text: "IO", kind: "src-io" }],
                run: function () {
                    TV.alert({ title: x.why === "torrent" ? T("A Torrent") : T("A Protected Link"),
                               message: T("To play torrents, install the Stremio app on this TV (APL TV then uses its torrent engine), or set a debrid service in this addon's settings.") });
                }
            };
        });
    }
    var RES_RANK = { "4K": 2160, "2160p": 2160, "1440p": 1440, "1080p": 1080, "720p": 720, "576p": 576, "480p": 480, "360p": 360 };
    var AUDIO_RANK = { "Atmos": 5, "TrueHD": 4, "DTS-HD": 4, "DTS": 3, "DD+": 3, "7.1": 2, "5.1": 1 };
    function resOfText(t) {
        t = String(t || "").replace(/(?:dts|true)[\s._-]*hd/ig, " ");
        if (/(?:^|[^a-z0-9])(2160p?|4k|uhd)(?=$|[^a-z0-9])/i.test(t)) return { label: "4K", rank: 2160 };
        if (/(?:^|[^a-z0-9])(1440p?|2k)(?=$|[^a-z0-9])/i.test(t)) return { label: "1440p", rank: 1440 };
        if (/(?:^|[^a-z0-9])(1080p?|fhd)(?=$|[^a-z0-9])/i.test(t)) return { label: "1080p", rank: 1080 };
        if (/(?:^|[^a-z0-9])(720p?|hd)(?=$|[^a-z0-9])/i.test(t)) return { label: "720p", rank: 720 };
        if (/(?:^|[^a-z0-9])576p?(?=$|[^a-z0-9])/i.test(t)) return { label: "576p", rank: 576 };
        if (/(?:^|[^a-z0-9])(480p?|sd)(?=$|[^a-z0-9])/i.test(t)) return { label: "480p", rank: 480 };
        if (/(?:^|[^a-z0-9])360p?(?=$|[^a-z0-9])/i.test(t)) return { label: "360p", rank: 360 };
        return { label: "", rank: 0 };
    }
    function hdrOfText(t) {
        t = String(t || "");
        if (/(?:^|[^a-z0-9])(dolby[\s._-]*vision|dovi|dv)(?=$|[^a-z0-9])/i.test(t)) return { label: "DV", rank: 3 };
        if (/(?:^|[^a-z0-9])hdr10(?:\+|plus)(?=$|[^a-z0-9])/i.test(t)) return { label: "HDR10+", rank: 2 };
        if (/(?:^|[^a-z0-9])(hdr10|hdr|hlg)(?=$|[^a-z0-9])/i.test(t)) return { label: "HDR", rank: 1 };
        return { label: "", rank: 0 };
    }
    function hdrRankOf(h) {
        if (!h) return 0;
        if (/^DV/i.test(h)) return 3;
        if (/^HDR10\+/i.test(h)) return 2;
        return 1;
    }
    function gigsOfText(t) {
        var m = String(t || "").match(/(\d+(?:[.,]\d+)?)\s*(GB|GiB|MB|MiB|Go|Mo)(?=$|[^a-z0-9])/i);
        if (!m) return 0;
        var n = parseFloat(m[1].replace(",", "."));
        return /^M/i.test(m[2]) ? n / 1024 : n;
    }
    /* fork: the Versions list, best quality first, then the biggest file (Play still takes the best-scored one) */
    function byQuality(list) {
        return list.slice().sort(function (a, b) {
            return resOfText(b.label).rank - resOfText(a.label).rank ||
                hdrOfText(b.label).rank - hdrOfText(a.label).rank ||
                gigsOfText(b.label) - gigsOfText(a.label) ||
                (b.te || 0) - (a.te || 0) ||
                (b.score || 0) - (a.score || 0);
        });
    }
    function isNativeStream(x) {
        return !!(x && (/^debrid:\/\//i.test(String(x.link || "")) || /^Aura\b/i.test(String(x.addon || ""))));
    }
    function playlistSourceBadge(v) {
        var s = D.sourceOf(v);
        if (s && s.type === "plex") return { text: "PLEX", kind: "src-iptv" };
        if (s && s.type === "jellyfin") return { text: "JF", kind: "src-iptv" };
        return { text: "IPTV", kind: "src-iptv" };
    }
    function streamDisplayName(x) {
        var rawName = String((x && x.s && x.s.name) || "").replace(/\s*\n\s*/g, " ").trim();
        var addon = String((x && x.addon) || "").replace(/\s*\n\s*/g, " ").trim();
        var use = (!addon || /^(Aura Scrapers|AIOStreams\b)/i.test(addon)) && rawName ? rawName : (addon || rawName);
        use = use.replace(/\|\s*ElfHosted/ig, "")
                 .replace(/\b(2160p|4k|uhd|1440p|2k|1080p|fhd|720p|576p|480p|360p)\b/ig, "")
                 .replace(/[\u26A1\u23F3]/g, "")
                 .replace(/\s{2,}/g, " ").trim();
        return use || addon || rawName || String((x && x.label) || "");
    }
    function compareVersionEntries(a, b) {
        return (b.res - a.res)
            || (b.hdr - a.hdr)
            || (a.uncached - b.uncached)
            || (b.gigs - a.gigs)
            || (b.audio - a.audio)
            || (b.te - a.te)
            || (b.score - a.score);
    }
    function playlistVersionEntry(v, lbl, on, runFn) {
        var c = D.catOf(v);
        var metaText = [v.name, c.tag, c.name].filter(Boolean).join(" ");
        var r = resOfText(metaText), h = hdrOfText(metaText);
        var badges = [playlistSourceBadge(v)];
        if (r.label) badges.push({ text: r.label, kind: "res" });
        if (h.label) badges.push({ text: h.label, kind: "hdr" });
        return {
            te: 0, res: r.rank, hdr: h.rank, uncached: 0, gigs: 0, audio: 0, score: 0,
            item: { label: lbl, badges: badges, check: !!on, run: runFn }
        };
    }
    function streamVersionEntry(x, on, runFn) {
        var info = TV.stremio && TV.stremio.parseBadges ? TV.stremio.parseBadges(x) : null;
        var rawFull = String((x && x.s && x.s.name) || "") + " " + String((x && x.s && x.s.title) || "") + " " +
            String((x && x.s && x.s.description) || "") + " " + String((x && x.label) || "");
        var fallbackRes = resOfText(rawFull), fallbackHdr = hdrOfText(rawFull);
        var resText = (info && info.res) || fallbackRes.label;
        var resRank = (resText && RES_RANK[resText]) || fallbackRes.rank;
        var hdrText = (info && info.hdr) || fallbackHdr.label;
        var hdrRank = hdrRankOf(hdrText) || fallbackHdr.rank;
        var isUncached = info && typeof info.uncached === "boolean"
            ? info.uncached
            : /\b(download|uncached|not cached)\b|\u23F3/i.test(rawFull);
        var isCached = info ? !!info.cached : (!isUncached && (/\u26A1|\u2705|\[(?:RD|TB|AD|PM|DL|ED|OC|PK|DB|TR)\s*(?:\+|\u26A1)\]|\b(?:instant|cached)\b/i.test(rawFull) || isNativeStream(x)));
        var gigs = (info && info.gigs) || gigsOfText(rawFull);
        var sizeStr = (info && info.size) || (String((x && x.label) || "").match(/(\d+(?:[.,]\d+)?\s*(?:GB|GiB|MB|MiB))(?=$|[^a-z0-9])/i) || ["", ""])[1];
        var badges = [isNativeStream(x) ? { text: "OD", kind: "src-od" } : { text: "IO", kind: "src-io" }];
        if (resText) badges.push({ text: resText, kind: "res" });
        if (hdrText) badges.push({ text: hdrText, kind: "hdr" });
        if (info && info.audio) badges.push({ text: info.audio, kind: "audio" });
        if (isCached) badges.push({ text: "\u26A1 Cached", kind: "cached" });
        if (info && info.langs && info.langs.length) badges.push({ text: info.langs.slice(0, 2).join("/"), kind: "lang" });
        var lbl = streamDisplayName(x);
        return {
            te: (x && x.te) || 0,
            res: resRank,
            hdr: hdrRank,
            uncached: isUncached ? 1 : 0,
            gigs: gigs,
            audio: (info && info.audio && AUDIO_RANK[info.audio]) || 0,
            score: (x && x.score) || 0,
            item: { label: lbl, badges: badges, rightText: sizeStr || "", check: !!on, run: runFn }
        };
    }
    function versionsMenu(it, pl, st, others) {
        others = others || [];
        var url = it._sUrl, pref = url && TV.stremio.prefers(url);
        var useStreamByDefault = !!url && !!st.length && playUrl(it) === url;
        var entries = [];
        pl.forEach(function (v) {
            var c = D.catOf(v);
            var lbl = [c.tag, c.name].filter(Boolean).join(" · ") || v.name;
            entries.push(playlistVersionEntry(v, lbl, v === item && !pref && !useStreamByDefault, function () {
                if (url) TV.stremio.forget(url);
                if (v !== item) {
                    var vs = it.versions; v.versions = vs;
                    D.preferVersion(v);
                    item = v;
                }
                var r = D.resumeOf(v.id);
                play(v, r && r.pos >= 10 && !r.done ? r.pos : 0, D.vodUrl(v));
            }));
        });
        st.forEach(function (x) {
            var on = pref ? TV.stremio.isPick(url, x) : false;
            entries.push(streamVersionEntry(x, on, function () {
                // fork: selecting a version immediately starts playing it (no need to go back and press Play)
                TV.stremio.choose(url, x);
                var r = D.resumeOf(it.id);
                play(it, r && r.pos >= 10 && !r.done ? r.pos : 0, url);
            }));
        });
        entries.sort(compareVersionEntries);
        if (!pref && useStreamByDefault && entries.length && !entries.some(function (e) { return e.item.check; })) {
            entries[0].item.check = true;
        }
        var items = entries.map(function (e) { return e.item; }).concat(othersItems(byQuality(others)));
        if (items.length) items[0].focus = true;
        TV.menu(T("Versions"), items);
    }
    /* Quality rank helper: prefer higher-resolution / HDR / DV scraper stream over lower-quality IPTV copy */
    function textQualScore(t) {
        t = String(t || "");
        var q = /\b(2160p?|4k|uhd)\b/i.test(t) ? 2160 : /\b(1440p?|2k)\b/i.test(t) ? 1440 : /\b(1080p?|fhd)\b/i.test(t) ? 1080 : /\b(720p?|hd)\b/i.test(t) ? 720 : /\b(sd|480p?|576p?)\b/i.test(t) ? 480 : 0;
        var hdr = /\b(dolby ?vision|dovi|dv)\b/i.test(t) ? 20 : /\bhdr(10\+?)?\b/i.test(t) ? 10 : 0;
        return q + hdr;
    }
    function bestPlaylistScore(it) {
        var pl = playlistVersions(it), best = 0;
        pl.forEach(function (v) {
            var s = textQualScore(v.name || v.title || "");
            if (!s) s = 1080;
            if (s > best) best = s;
        });
        return best;
    }
    /* Play: highest quality link by default (e.g. 4K scraper/Stremio over 1080p IPTV), or user's chosen version */
    function playUrl(it) {
        if (TV.teluguPlayUrl && TV.teluguPlayUrl(it, playlistVersions(it))) return it._sUrl;   // fork: a better Telugu stream (js/telugu.js)
        if (it._sUrl && (TV.stremio.prefers(it._sUrl) || !playlistVersions(it).length)) return it._sUrl;
        if (it._sUrl && it._streams && it._streams.length) {
            var prefQ = TV.pref("preferredQuality") || "highest";
            var plScore = bestPlaylistScore(it);
            var bestSt = 0;
            it._streams.forEach(function (x) { var q = textQualScore(x.label || ""); if (q > bestSt) bestSt = q; });
            if (prefQ === "1080p") {
                var has1080Addon = it._streams.some(function (x) { var q = textQualScore(x.label || ""); return q >= 1080 && q < 2160; });
                if ((plScore >= 2160 && has1080Addon) || (plScore < 1080 && bestSt >= 1080)) return it._sUrl;
            } else if (prefQ !== "auto") {
                if (bestSt > plScore) return it._sUrl;
            }
        }
        return D.vodUrl(it);
    }
    /* A series of the playlist: an episode's Stremio address, prefetch, and whether Stremio or IPTV was chosen */
    function epStremioUrl(ep) {
        if (isStremio(ep)) return ep.url;
        return item && item._imdb && TV.stremio ? TV.stremio.urlFor("series", item._imdb + ":" + ep.season + ":" + ep.episode) : "";
    }
    function prefetchEp(it, ep, my) {
        if (!it || it.kind !== "series" || !ep || it !== item || !TV.stremio || !TV.stremio.account()) return "";
        var epSUrl = epStremioUrl(ep);
        if (!epSUrl) return "";
        if (it._epSUrl === epSUrl && (it._epStreams !== null || it._epSPending)) return epSUrl;
        it._epSUrl = epSUrl;
        it._epStreams = null;
        it._epOthers = null;
        it._epSPending = true;
        function got(r) {
            if (it._epSUrl !== epSUrl) return;
            it._epStreams = (r && r.playable) || [];
            it._epOthers = (r && r.others) || [];
            if (isOpen && item === it) drawSoon();
        }
        it._epSPromise = TV.stremio.versions(epSUrl, got).then(function (r) {
            if (it._epSUrl !== epSUrl) return r;
            it._epSPending = false;
            got(r);
            return r;
        }, function (e) {
            if (it._epSUrl !== epSUrl) throw e;
            it._epSPending = false;
            TV.log("stremio ep versions: " + (e && e.message || e));
            it._epStreams = []; it._epOthers = [];
            if (e && e.temporary) {
                it._epSPromise = null; it._epStreams = null;
            }
            if (isOpen && item === it) drawSoon();
            throw e;
        });
        // Prevent unhandled rejection when prefetched passively in the background
        it._epSPromise.catch(function () {});
        return epSUrl;
    }
    function seriesPrefs() { return TV.load("stremioSeries", {}) || {}; }
    function seriesPrefers(it) { var v = seriesPrefs()[it.id]; return v === 1 || v === true; }
    function seriesPrefersIptv(it) { return seriesPrefs()[it.id] === -1; }
    function setSeriesPrefers(it, mode) {
        var p = seriesPrefs(), k = Object.keys(p);
        if (mode === true || mode === 1) { if (k.length > 300) delete p[k[0]]; p[it.id] = 1; }
        else if (mode === "iptv" || mode === -1) { if (k.length > 300) delete p[k[0]]; p[it.id] = -1; }
        else delete p[it.id];
        TV.save("stremioSeries", p);
    }
    /* The episodes your playlist misses, from Stremio (a whole season too): they play from Stremio */
    function addStremioEps(it, my) {
        TV.stremio.episodes(it._imdb).then(function (list) {
            if (my !== token || it !== item || !list.length) return;
            var have = {}, added = 0;
            Object.keys(seasons).forEach(function (k) { seasons[k].forEach(function (e) { have[(+e.season) + ":" + (+e.episode)] = 1; }); });
            var now = Date.now();
            list.forEach(function (e) {
                if (have[e.season + ":" + e.episode] || (e.released && Date.parse(e.released) > now)) return;
                e.fromStremio = true;
                (seasons[e.season] = seasons[e.season] || []).push(e);
                added++;
            });
            if (!added) return;
            Object.keys(seasons).forEach(function (k) { seasons[k].sort(function (a, b) { return a.episode - b.episode; }); });
            var cur = seasonKeys[seasonIndex], wasLatest = seasonIndex === seasonKeys.length - 1;
            seasonKeys = Object.keys(seasons).filter(function (k) { return seasons[k].length; }).sort(function (a, b) { return a - b; });
            seasonIndex = wasLatest && !startEp() ? Math.max(0, seasonKeys.length - 1) : Math.max(0, seasonKeys.indexOf(cur));
            drawSoon();
        });
    }

    /* ---------- playing (stremio.resolve tries up to 5 debrid/addon links; alts adds single cross-source fallback) ---------- */
    function buildMovieAlts(it, primaryUrl) {
        var alts = [];
        var usingStremio = !!it._sUrl && primaryUrl === it._sUrl;
        var plUrl = playlistVersions(it).length ? D.vodUrl(it) : "";
        if (usingStremio) {
            // stremio.resolve() already tries up to 5 scraper/addon links; only fall back to IPTV playlist if all fail
            if (plUrl && plUrl !== primaryUrl) alts.push({ url: plUrl, label: "IPTV playlist" });
        } else {
            // Starting with IPTV playlist: fall back to scraper/Stremio (which tries up to 5 links) if IPTV fails
            if (it._sUrl && it._sUrl !== primaryUrl) alts.push({ url: it._sUrl, label: "Scraper / Stremio" });
        }
        return alts.length ? alts : null;
    }
    function launchMovie(it, start, explicitUrl) {
        var title = (meta && meta.title) || it.title || it.name;
        var url = explicitUrl || playUrl(it), alts = it.kind === "movie" ? buildMovieAlts(it, url) : null;
        var total = 1 + (alts ? alts.length : 0), tryNum = 1;
        TV.osd.vod({ url: url, item: it, title: title, sub: it.year ? String(it.year) : "", resumeKey: it.id, start: start || 0, alts: alts,
                     onAlt: alts ? function (a) { tryNum++; TV.toast("Trying next link (" + tryNum + "/" + total + ")…"); } : null,
                     onClose: function () { if (isOpen) draw(); } });
    }
    var playSeq = 0;
    function play(it, start, explicitUrl) {
        var myPlay = ++playSeq, myTok = token, wasOpen = isOpen;
        // Explicit version picked from Versions menu: honor exact source immediately, never re-rank or reuse old streamUrl
        if (explicitUrl) {
            launchMovie(it, start, explicitUrl);
            return;
        }
        // Fast-path Continue Watching / Resume: replay the exact working link saved from last session immediately
        if (start > 0 && it && it.kind === "movie") {
            var prev = D.resumeOf(it.id);
            if (prev && prev.streamUrl) {
                var title = (meta && meta.title) || it.title || it.name;
                if (!it._sUrl && TV.stremio && TV.stremio.account && TV.stremio.account()) {
                    var rImdb = (meta && meta.imdbId) || "", rTid = (it._ref && it._ref.id) || it.tmdb || "";
                    if (rImdb) it._sUrl = TV.stremio.urlFor("movie", rImdb);
                    else if (rTid) it._sUrl = TV.stremio.urlFor("movie", "tmdb:" + rTid);
                }
                var fbUrl = playUrl(it);
                var alts = [];
                if (fbUrl && fbUrl !== prev.streamUrl) alts.push({ url: fbUrl, label: "Fallback" });
                var moreAlts = buildMovieAlts(it, fbUrl) || [];
                moreAlts.forEach(function (a) { if (a.url !== prev.streamUrl && a.url !== fbUrl) alts.push(a); });
                TV.osd.vod({ url: prev.streamUrl, streamText: prev.streamText || "", item: it, title: title, sub: it.year ? String(it.year) : "", resumeKey: it.id, start: start,
                             alts: alts.length ? alts : null,
                             onAlt: alts.length ? function () { TV.toast("Saved link unavailable · finding next…"); } : null,
                             onClose: function () { if (isOpen) draw(); } });
                return;
            }
        }
        // If user presses Play before scrapers/Stremio finish loading (e.g. immediately on Detail or from Home Hero),
        // wait briefly (up to 5 s) so a 4K scraper/Debrid stream is chosen over a 1080p IPTV copy.
        var canScrape = it && it.kind === "movie" && TV.stremio && TV.stremio.account && TV.stremio.account();
        if (canScrape && !it._streams) {
            TV.toast("Finding highest quality stream…");
            var settled = false, earlyTimer = null;
            var go = function () {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                clearTimeout(earlyTimer);
                it._onStreamsPart = null;
                if (myPlay !== playSeq || (wasOpen && (!isOpen || myTok !== token))) return;
                launchMovie(it, start);
            };
            var timer = setTimeout(go, 5000);
            var onPart = function (list) {
                if (settled || !list || !list.length) return;
                var prefQ2 = TV.pref("preferredQuality") || "highest";
                var wantHit = prefQ2 === "1080p"
                    ? list.some(function (x) { var q = textQualScore(x.label || ""); return q >= 1080 && q < 2160; })
                    : list.some(function (x) { return textQualScore(x.label || "") >= 2160; });
                if (wantHit) { go(); return; }
                if (!earlyTimer) earlyTimer = setTimeout(go, 1200);
            };
            if (it._sPromise) {
                it._onStreamsPart = onPart;
                it._sPromise.then(go, go);
                return;
            }
            var knownM = (meta && meta.imdbId) ? meta : (TV.meta && TV.meta.known ? TV.meta.known(it) : null);
            var pTid = (it._ref && it._ref.id) || it.tmdb || "";
            var lookup = (knownM && knownM.imdbId) ? Promise.resolve(knownM)
                : (pTid && TV.stremio.imdbOf) ? TV.stremio.imdbOf("movie", pTid, null, true).then(function (im) {
                    return im ? { imdbId: im, title: (it._ref && it._ref.t) || it.title || it.name || "", original: (it._ref && it._ref.o) || "", olang: (it._ref && it._ref.l) || it.tLang || it.wLang || "", year: (it._ref && it._ref.y) || it.year || 0 }
                        : (TV.meta && TV.meta.lookup ? TV.meta.lookup(it, pTid) : null);
                })
                : (TV.meta && TV.meta.lookup ? TV.meta.lookup(it, pTid) : Promise.resolve(null));
            lookup.then(function (m) {
                var sUrl = it._sUrl || (m && m.imdbId ? TV.stremio.urlFor("movie", m.imdbId) : "");
                if (!sUrl) { go(); return; }
                it._sUrl = sUrl;
                if (TV.stremio.rememberTitle && m && m.imdbId) TV.stremio.rememberTitle(m.imdbId, (m && m.title) || it.title || it.name || "", (m && m.year) || it.year || 0, (m && m.original) || (it._ref && it._ref.o) || "", (m && (m.olang || m.lang)) || (it._ref && it._ref.l) || "");
                TV.stremio.versions(sUrl, function (r) {
                    it._streams = (r && r.playable) || [];
                    it._others = (r && r.others) || [];
                    onPart(it._streams);
                }).then(function (r) {
                    it._streams = (r && r.playable) || [];
                    it._others = (r && r.others) || [];
                    go();
                }, go);
            }, go);
            return;
        }
        launchMovie(it, start);
    }
    function playEp(ep, start, via) {
        var it = item, title = (meta && meta.title) || it.title || it.name;
        var sub = T("S{s} E{e}", { s: ep.season, e: ep.episode }) + ((ep._name || ep.title) ? " · " + (ep._name || ep.title) : "");
        var key = it.id + "|" + ep.id, n = nextEp(ep), all = allEps(), p = all[all.indexOf(ep) - 1] || null;
        function label(e) { return T("S{s} E{e}", { s: e.season, e: e.episode }) + ((e._name || e.title) ? " · " + (e._name || e.title) : ""); }
        if (!start) { var r = D.resumeOf(key); if (r && !r.done && r.pos >= 10) start = r.pos; }
        var epSUrl = TV.stremio && TV.stremio.account() ? epStremioUrl(ep) : "";
        if (!epSUrl && TV.stremio && TV.stremio.account() && meta && meta.imdbId) {
            epSUrl = TV.stremio.urlFor("series", meta.imdbId + ":" + ep.season + ":" + ep.episode);
        }
        var plUrl = !ep.fromStremio && !isStremio(ep) ? D.vodUrl(it, ep) : "";
        var preferBetterSt = false;
        if (!via && !ep.fromStremio && !isStremio(ep) && !seriesPrefers(it) && !seriesPrefersIptv(it) && epSUrl && plUrl
                && it._epSUrl === epSUrl && it._epStreams && it._epStreams.length) {
            var prefQ = TV.pref("preferredQuality") || "highest";
            var plScore = bestPlaylistScore(it);
            var bestSt = 0;
            it._epStreams.forEach(function (x) { var q = textQualScore(x.label || ""); if (q > bestSt) bestSt = q; });
            if (prefQ === "1080p") {
                var has1080Addon = it._epStreams.some(function (x) { var q = textQualScore(x.label || ""); return q >= 1080 && q < 2160; });
                if ((plScore >= 2160 && has1080Addon) || (plScore < 1080 && bestSt >= 1080)) preferBetterSt = true;
            } else if (prefQ !== "auto") {
                if (bestSt > plScore) preferBetterSt = true;
            }
        }
        var url = via || (ep.fromStremio || isStremio(ep) ? ep.url : (seriesPrefers(it) || preferBetterSt) && epSUrl) || plUrl || epSUrl;
        var alts = [];
        if (url === plUrl && epSUrl && epSUrl !== url) alts.push({ url: epSUrl, label: "Scraper link" });
        else if (url !== plUrl && plUrl) alts.push({ url: plUrl, label: "IPTV playlist" });
        if (!via && start > 0) {
            var erSaved = D.resumeOf(key);
            if (erSaved && erSaved.streamUrl && erSaved.streamUrl !== url) {
                alts.unshift({ url: url, label: "Fallback" });
                url = erSaved.streamUrl;
            }
        }
        TV.osd.vod({ url: url, item: it, ep: ep, title: title, sub: sub, resumeKey: key, start: start || 0,
            alts: alts.length ? alts : null,
            onAlt: alts.length ? function () { TV.toast("Link failed · trying fallback…"); } : null,
            next: n ? { ep: n, label: label(n) } : null,
            prev: p ? { ep: p, label: label(p) } : null,
            onEpisode: function (e) { playEp(e, 0); },
            onClose: function () { if (isOpen) draw(); } });
    }

    var screen = {
        key: function (code) {
            var K = TV.KEY, zi = zones.indexOf(zone);
            if (TV.isBack(code)) { if (zone !== "btns") { zone = "btns"; paint(); return; } close(); return; }
            if (code === K.DOWN) { var sd = stripOf(zone); if (sd && sd.holdHoriz) sd.holdHoriz(0); if (zi < zones.length - 1) { zone = zones[zi + 1]; TV.sound.tick(); paint(); } else TV.sound.edge(); return; }
            if (code === K.UP) { var su = stripOf(zone); if (su && su.holdHoriz) su.holdHoriz(0); if (zi > 0) { zone = zones[zi - 1]; TV.sound.tick(); paint(); } else TV.sound.edge(); return; }
            if (zone === "btns") { btnMoved = true; btnNav.key(code); return; }
            if (zone === "seasons") {
                if (code === K.LEFT || code === K.RIGHT) {
                    var maxIdx = seasonEls.length - 1;
                    var n = seasonIndex + (code === K.LEFT ? -1 : 1);
                    if (n < 0 || n > maxIdx) { TV.sound.edge(); return; }
                    seasonIndex = n; TV.sound.tick();
                    if (seasonIndex < seasonKeys.length) {
                        var eps = displayEps(seasonKeys[seasonIndex]);
                        epStrip.items = eps; epStrip.index = 0; epStrip.scroll = 0; epStrip.build(); epStrip.focus(0, true);
                        Object.keys(keptStrips).forEach(function (k) { if (keptStrips[k].strip === epStrip) delete keptStrips[k]; });
                        enrichSeason();
                    }
                    paint();
                }
                return;
            }
            var s = stripOf(zone);
            if (s && (code === K.LEFT || code === K.RIGHT)) { if (!s.move(code === K.LEFT ? -1 : 1)) TV.sound.edge(); }
        },
        ok: function () {
            if (zone === "btns") { btnNav.ok(); return; }
            if (zone === "seasons") {
                if (seasonIndex >= seasonKeys.length) { toggleEpSort(); return; }
                if (zones.indexOf("eps") >= 0) { zone = "eps"; paint(); }
                return;
            }
            if (zone === "cast") { var who = castStrip && castStrip.current(); if (who) TV.person.open(who, item); return; }
            if (zone === "eps") { var ep = epStrip && epStrip.current(); if (ep) playEp(ep, 0); return; }
            var x = extraOf(zone), t = x && x.strip.current();
            if (t) open(t, { push: true });
        },
        canHold: function () { return zone === "btns" || zone === "eps" || !!extraOf(zone); },
        holdHoriz: function (dir) { var s = stripOf(zone); return !!(s && s.holdHoriz && s.holdHoriz(dir)); },
        longOk: function () {
            if (zone === "eps") { epMenu(epStrip && epStrip.current()); return; }
            var x = extraOf(zone);
            if (x) { var t = x.strip.current(); if (t) TV.titleMenu(t, function () { extraLists = {}; loadExtras(token); drawSoon(); }); return; }
            titleMenu();
        }
    };

    // your Stremio addons were found to play more titles: the rows under the title are made again
    D.onChange(function (w) { if (w === "virtual" && isOpen && meta) { extraLists = {}; loadExtras(token); } });

    function hasVersions(vodObj) {
        if (!vodObj || !vodObj.item) return false;
        var it = vodObj.item;
        var pl = playlistVersions(it);
        if (pl.length > 1) return true;
        if (it._sUrl || it._imdb || (it._streams && it._streams.length) || (it._epStreams && it._epStreams.length)) return true;
        return !!(vodObj.alts && vodObj.alts.length);
    }
    function nextRecoveryCandidate(vodObj, failedMap) {
        if (!vodObj || !vodObj.item) return null;
        failedMap = failedMap || {};
        var it = vodObj.item, sUrl = vodObj.ep ? epStremioUrl(vodObj.ep) : it._sUrl;
        if (sUrl && TV.stremio && TV.stremio.rankedCandidates) {
            var cands = TV.stremio.rankedCandidates(sUrl, failedMap);
            if (cands && cands.length) return { url: sUrl, stream: cands[0], label: cands[0].label || "Next Version" };
        }
        var pl = playlistVersions(it);
        for (var i = 0; i < pl.length; i++) {
            var u = vodObj.ep ? D.vodUrl(pl[i], vodObj.ep) : D.vodUrl(pl[i]);
            if (u && !failedMap[u]) return { url: u, item: pl[i], label: pl[i].name || "Playlist Version" };
        }
        var alts = vodObj.alts || [];
        for (var j = 0; j < alts.length; j++) {
            if (alts[j] && alts[j].url && !failedMap[alts[j].url]) return alts[j];
        }
        return null;
    }
    function openVersionsForVod(vodObj) {
        if (!vodObj || !vodObj.item) return;
        var it = vodObj.item, pl = playlistVersions(it);
        if (vodObj.ep) {
            var epSUrl = epStremioUrl(vodObj.ep);
            epVersions(vodObj.ep, epSUrl, (it._epSUrl === epSUrl && it._epStreams) || [], (it._epSUrl === epSUrl && it._epOthers) || [], pl);
        } else {
            versionsMenu(it, pl, it._streams || [], it._others || []);
        }
    }

    TV.detail = { open: open, close: close, dismiss: dismiss, isOpen: function () { return isOpen; },
        hasVersions: hasVersions, nextRecoveryCandidate: nextRecoveryCandidate, openVersionsForVod: openVersionsForVod,
        play: function (it, start) { if (it.kind === "movie") { item = it; meta = null; TV.meta.lookup(it).then(function (m) { meta = m; }); play(it, start); } else open(it); },
        /* Another version of what is playing (its sound in your language): the movie, or the same episode, at that moment */
        playVersion: function (v, ep, pos) {
            if (v.kind === "movie" || !ep) { item = v; meta = null; TV.meta.lookup(v).then(function (m) { meta = m; }); play(v, pos); if (isOpen) draw(); return; }
            open(v, { back: true, playEp: { season: ep.season, episode: ep.episode, pos: pos } });
        } };
})(window);
