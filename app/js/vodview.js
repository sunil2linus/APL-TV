/* ============================================================
   vodview.js: the page of the fork's VOD tab, shared by js/telugu.js (the
   Telugu app) and js/world.js (APL TV World). Fork feature, in a file of its
   own so the upstream code merges cleanly.

   TV.vodView(cfg) makes the tab's view (for app.js: show, hide, key, ok…):
     a hero of featured titles, then the rows; the title under the focus is
     described at the top (its name, year, rating, language, the best quality
     your addons have, its plot); each poster row ends with a See All card that
     opens the whole list, seven posters a line, with filters (Movies, Series,
     this year, 4K) and an order (newest, top rated) on a line above it.
   cfg:
     id                 the tab's id ("telugu": its section is #v-telugu)
     data()             Promise of { rows: [...], empty: "text when nothing" }; a row:
                        { title, items, kind: "poster" | "wide", sub, make(it), all (See All's list), def, hero (eligible for highlights), keepHero (show highlights above this row) }
     lang(it)           the language's name shown for a title ("" for none)
     kicker(it)         the hero's small line above the title (default "VOD")
     more(def)          Promise of true when the next page of a row's lists was added (See All, near its end)
     items(def)         Promise of the row's whole list as it is now (See All: titles found since)
     start()            called before each drawing (the tab asks for its lists)
     refresh()          Settings > Refresh
   The view's probed() redraws soon (titles found to play), also while you browse:
   each row keeps the title under its focus, and nothing moves while you press keys.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV;

    TV.vodView = function (cfg) {
        var el = TV.el, esc = TV.esc, T = TV.t, D = TV.data;
        var root, page, heroEl, rowsEl, strips = [], zone = -1, featured = [], heroIndex = 0, heroNav = null, heroDay = 0, emptyNav = null, visible = false, dirty = true, heroTimer = null, token = 0;
        var info = null, infoOf = null, lastSpot = null;
        var HERO_SCROLL_LIMIT = 140;
        function build() {
            root = TV.$("v-" + cfg.id);
            root.innerHTML = "";
            page = el("div", "home"); heroEl = el("div", "hero"); rowsEl = el("div", "rows");
            page.style.willChange = "transform";
            page._touchScrollY = 0;
            page._vodActivate = activate;
            page._vodActivateRow = function (stripObj) {
                var idx = strips.indexOf(stripObj);
                if (idx < 0) return;
                if (zone !== idx) {
                    if (zone >= 0 && strips[zone]) {
                        strips[zone].active = false;
                        var prevC = strips[zone].cards[strips[zone].index];
                        if (prevC) prevC.classList.remove("is-focused");
                    }
                    zone = idx;
                }
                stripObj.active = true;
                var keepHero = showsHero();
                page.classList.toggle("is-rows", !keepHero);
                if (visible && !keepHero) bgSoon();
                var curC = stripObj.cards[stripObj.index];
                if (curC) { TV.card.glow(curC); curC.classList.add("is-focused"); }
                if (keepHero) {
                    if (visible) heroBackground(featured[heroIndex]);
                    if (info) info.style.display = "none";
                    return;
                }
                var curIt = stripObj.current();
                if (info && curIt && !curIt.seeAll && !curIt.diag) {
                    info.style.display = "";
                    showInfo(curIt.item || curIt);
                }
            };
            page._vodOnTouchScrollY = function (y) {
                page._touchScrollY = y;
                if (featured.length && y <= HERO_SCROLL_LIMIT) {
                    if (zone >= 0 && strips[zone]) {
                        strips[zone].active = false;
                        var pc = strips[zone].cards[strips[zone].index];
                        if (pc) pc.classList.remove("is-focused");
                    }
                    if (zone !== -1 && visible && featured[heroIndex]) heroBackground(featured[heroIndex]);   // the hero's picture again
                    zone = -1;
                    page.classList.remove("is-rows");
                    if (info) info.style.display = "none";
                    return;
                }
                if (!strips.length) return;
                var targetTop = y + spotY(), best = 0, bestDist = 1e9, tops = stripTops();
                for (var i = 0; i < tops.length; i++) {
                    var d = Math.abs(tops[i] - targetTop);
                    if (d < bestDist) { bestDist = d; best = i; }
                }
                if (zone !== best || (info && info.style.display === "none")) {
                    page._vodActivateRow(strips[best]);
                    artRows();
                }
            };
            /* Phones: a flick of the page comes to rest with a row right under the plot (or the hero at the top),
               a row's own flick brings that row up there too, and the last row can come up that far */
            page._vodSnapY = function (y) {
                var spot = spotY(), tops = stripTops(), best = featured.length ? 0 : -1, bestD = featured.length ? Math.abs(y) : 1e9;
                for (var i = 0; i < tops.length; i++) {
                    var t = Math.max(0, tops[i] - spot), d = Math.abs(t - y);
                    if (d < bestD) { bestD = d; best = t; }
                }
                return best < 0 ? y : best;
            };
            page._vodSnapOn = isMobile;
            page._vodStops = function () {
                var spot = spotY(), tops = stripTops(), out = featured.length ? [0] : [];
                for (var i = 0; i < tops.length; i++) { var t = Math.max(0, tops[i] - spot); if (!out.length || t > out[out.length - 1] + 1) out.push(t); }
                return out;
            };
            page._vodMaxY = function () {
                if (!strips.length || !isMobile()) return 0;
                var tops = stripTops();
                return Math.max(0, tops[tops.length - 1] - spotY());
            };
            page._vodSettleRow = function (st) {
                if (!isMobile()) return;
                var idx = strips.indexOf(st);
                if (idx < 0) return;
                var curY = page._touchScrollY || 0;
                if (idx === zone && showsHero()) return;
                // Portrait phones show 2 rows at once: once in the rows, never yank a lower row
                // up into the top slot when the user swipes it horizontally.
                if (document.body && document.body.classList.contains("is-portrait") && (!featured.length || curY > HERO_SCROLL_LIMIT)) {
                    return;
                }
                var tops = stripTops();
                var to = Math.max(0, tops[idx] - spotY());
                if (Math.abs(to - curY) < 2) return;
                page.classList.remove("is-touch-drag");                 // css/tv.css .home: the page's own 380 ms glide
                page.style.transform = "translate3d(0, " + (-to).toFixed(1) + "px, 0)";
                page._vodOnTouchScrollY(to);
                document.body.classList.toggle("is-scrolled", to > 40);
            };
            page._vodFocusCard = function (stripRoot, cardEl) {
                if (!stripRoot || !stripRoot._strip) return;
                var st = stripRoot._strip, rIdx = strips.indexOf(st);
                if (rIdx >= 0) zone = rIdx;
                var cIdx = st.cards ? st.cards.indexOf(cardEl) : -1;
                if (cIdx >= 0) st.index = cIdx;
            };
            page.appendChild(heroEl); page.appendChild(rowsEl);
            root.appendChild(page);
            // the focused title's plot, above the rows (the rows start at 360 px, lower on a phone: see spotY)
            info = el("div", "wfocus");
            info.style.cssText = "position:absolute;left:0;top:0;width:1920px;height:350px;box-sizing:border-box;padding:70px 500px 0 96px;z-index:3;pointer-events:none;display:none;" +
                "background:linear-gradient(180deg,rgba(6,7,11,0.97) 0%,rgba(6,7,11,0.93) 82%,rgba(6,7,11,0) 100%);text-shadow:0 2px 14px rgba(0,0,0,0.7);";
            root.appendChild(info);
        }

        /* ---------- the focused title, described ---------- */
        /* The best copy known: your addons' best stream ("4K · DV") or your IPTV server's video metadata ("1080p", "4K"…) */
        var iptvQual = {};
        function videoBadge(v) {
            if (!v || typeof v !== "object") return "";
            var w = parseInt(v.width, 10) || 0, h = parseInt(v.height, 10) || 0;
            var q = (w >= 3200 || h >= 1800) ? "4K" : (w >= 2300 || h >= 1300) ? "1440p" : (w >= 1700 || h >= 900) ? "1080p" : (w >= 1100 || h >= 600) ? "720p" : (w > 0 || h > 0) ? "SD" : "";
            if (!q) return "";
            if (/smpte2084|arib-std-b67|bt2020/i.test(String(v.color_transfer || v.color_space || ""))) q += " \u00b7 HDR";
            return q;
        }
        function titleBadge(it) {
            var c = D.catOf ? D.catOf(it) : {}, t = String((it.name || it.title || "") + " " + (c.tag || "") + " " + (c.raw || ""));
            return /\b(2160p|4k|uhd)\b/i.test(t) ? "4K" : /\b(1440p|2k)\b/i.test(t) ? "1440p" : /\b(1080p|fhd)\b/i.test(t) ? "1080p" : /\b720p\b/i.test(t) ? "720p" : "";
        }
        function qRank(b) { return !b ? 0 : (/^4K/.test(b) ? 40 : /^1440p/.test(b) ? 30 : /^1080p/.test(b) ? 20 : /^720p/.test(b) ? 10 : /^WEB/.test(b) ? 6 : /^SD/.test(b) ? 5 : 1) + (/DV/.test(b) ? 2 : /HDR/.test(b) ? 1 : 0); }
        function badge(it) {
            if (!it) return "";
            var S2 = TV.stremio, type = it.kind === "series" ? "series" : "movie", tid = (it._ref && it._ref.id) || it.tmdb || 0;
            var sb = (tid && S2 && S2.badge) ? S2.badge(type, tid) : "";
            var ib = !it.virtual ? (iptvQual[it.id] || titleBadge(it) || ((it.url || it.sid || it.seriesId) ? "IPTV" : "")) : "";
            return qRank(sb) >= qRank(ib) ? (sb || ib) : ib;
        }
        function probeQuality(it, tid, onDone, onPlot) {
            var S2 = TV.stremio, type = it.kind === "series" ? "series" : "movie";
            if (tid && S2 && S2.account && S2.account() && S2.knownHas && S2.knownHas(type, tid) === null) {
                S2.wantHas(type, tid, function () { onDone(); }, true);
            }
            if (!it.virtual && iptvQual[it.id] === undefined && (it.sid || it.seriesId)) {
                iptvQual[it.id] = "";
                var p = it.kind === "movie" ? (D.vodInfo && D.vodInfo(it)) : (D.seriesInfo && D.seriesInfo(it));
                if (p && p.then) p.then(function (r) {
                    var plot = r && r.info && (r.info.plot || r.info.description);
                    if (plot) { it._plot = plot; if (onPlot) onPlot(plot); }
                    var v = null;
                    if (it.kind === "movie") v = r && r.info && r.info.video;
                    else if (r && r.seasons) {
                        var ks = Object.keys(r.seasons).sort(function (a, b) { return a - b; });
                        for (var i = 0; i < ks.length && !v; i++) {
                            var eps = r.seasons[ks[i]] || [];
                            for (var j = 0; j < eps.length && !v; j++) if (eps[j] && eps[j].video) v = eps[j].video;
                        }
                    }
                    var q = videoBadge(v);
                    if (q) { iptvQual[it.id] = q; onDone(); }
                }, function () {});
            }
        }
        /* Crossfade the synopsis cleanly whenever the selected title changes (never blanking while swiping). */
        var infoSig = "";
        function showInfo(it) {
            if (!info || !it || (it === infoOf && infoSig === gridSig(it))) return;
            infoOf = it; infoSig = gridSig(it);
            fillInfo(info, it, function () { return infoOf === it; });
        }
        /* See All's header: the same rule. g.infoSig is what it shows. */
        function headerSig(it) {
            return gridSig(it) + "~" + (it._plot || it.plot || (it._ref && it._ref.ov) || "");
        }
        function gridInfo(g, it, force) {
            if (!it || (!force && g.infoOf === it && g.infoSig === headerSig(it))) return;
            g.infoOf = it; g.infoSig = headerSig(it);
            fillInfo(g.info, it, function () { return grid === g && g.infoOf === it; });
        }
        TV.onSettle = TV.onSettle || [];
        TV.onSettle.push(function () {
            for (var si = 0; si < strips.length; si++) { if (strips[si] && strips[si].clearWave) strips[si].clearWave(); }
            var g = grid;
            if (g) clearGridWave(g);
            var box = g ? g.info : info;
            if (visible && box && box._afterSwipe) {
                var resume = box._afterSwipe;
                box._afterSwipe = null;
                resume();
            }
            if (visible && dirty && !glide && !TV.waveMoving && !TV.touchMoving) render();
        });
        /* Auto-scroll a synopsis that exceeds 4 lines: wait 10 s, scroll slowly (~18 px/s), pause 4 s at bottom, loop */
        function stopPlotScroll(box) {
            if (!box) return;
            if (box._pTimer) { clearTimeout(box._pTimer); box._pTimer = null; }
            if (box._pRaf) { global.cancelAnimationFrame(box._pRaf); box._pRaf = null; }
        }
        function startPlotScroll(box, still, slot) {
            stopPlotScroll(box);
            var scope = slot || box;
            var outer = (slot && slot._pOuter) || scope.querySelector(".wfocus__plot");
            var inner = (slot && slot._pEl) || scope.querySelector(".wfocus__plotin");
            if (!outer || !inner) return;
            inner.style.transform = "translate3d(0, 0, 0)";
            function cycle() {
                if (!still()) { stopPlotScroll(box); return; }
                var max = inner.scrollHeight - outer.clientHeight;
                if (max <= 4) return;
                box._pTimer = setTimeout(function () {
                    box._pTimer = null;
                    if (!still()) return;
                    var t0 = 0, speed = 18;   // ~18 px/s (~2 s per line: slow enough to read comfortably on TV)
                    function step(ts) {
                        if (!still()) { stopPlotScroll(box); return; }
                        if (!t0) t0 = ts;
                        var y = Math.min(max, ((ts - t0) / 1000) * speed);
                        inner.style.transform = "translate3d(0, " + (-y).toFixed(1) + "px, 0)";
                        if (y < max) { box._pRaf = global.requestAnimationFrame(step); return; }
                        box._pRaf = null;
                        box._pTimer = setTimeout(function () {
                            box._pTimer = null;
                            if (!still()) return;
                            inner.style.transform = "translate3d(0, 0, 0)";
                            cycle();
                        }, 4000);
                    }
                    box._pRaf = global.requestAnimationFrame(step);
                }, 9850);
            }
            // Defer scrollHeight measurement past the 720ms carousel glide so forced reflow never stutters motion
            box._pTimer = setTimeout(function () { box._pTimer = null; if (still()) cycle(); }, 780);
        }
        /* box: the name, year, IMDb, Rotten Tomatoes, genres, quality and plot of it (enriched from TMDB/MDBList when focused) */
        function metaHtml(it, m) {
            var bits = [], q = badge(it);
            var yr = (m && m.year) || it.year;
            if (yr) bits.push("<span>" + esc(String(yr)) + "</span>");
            var imdb = (TV.meta && TV.meta.knownImdb) ? TV.meta.knownImdb(it, m) : ((m && m.imdb) || 0);
            if (imdb && TV.meta && TV.meta.imdbBadge) bits.push(TV.meta.imdbBadge(imdb));
            var rt = (TV.meta && TV.meta.knownRt) ? TV.meta.knownRt(it, m) : null;
            if (rt && rt.score && TV.meta && TV.meta.rtBadge) bits.push(TV.meta.rtBadge(rt.score, rt.kind));
            var gs = (m && m.genres && m.genres.length) ? m.genres : (it._genres || (it.genre ? [it.genre] : []));
            if (gs.length) bits.push("<span>" + esc(gs.slice(0, 3).join(", ")) + "</span>");
            var html = bits.join("<span class='dot'></span>");
            if (q) html += " <span style='display:inline-block;margin-left:14px;padding:2px 12px;border:2px solid rgba(255,255,255,0.55);border-radius:8px;font-size:20px;font-weight:700;color:#fff'>" + esc(q) + "</span>";
            return html;
        }
        function makeInfoSlot() {
            var s = el("div", "wfocus__slot");
            s.innerHTML = "<div class='wfocus__title' style='font-size:46px;font-weight:700;letter-spacing:-0.5px;line-height:1.1;margin-bottom:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis'></div>" +
                "<div class='wfocus__meta detail__meta' style='font-size:23px;font-weight:600;color:rgba(255,255,255,0.78);margin-bottom:12px;display:flex;align-items:center;flex-wrap:wrap;gap:0'></div>" +
                "<div class='wfocus__plot' style='font-size:26px;line-height:1.36;color:rgba(255,255,255,0.88);height:142px;overflow:hidden;position:relative'><div class='wfocus__plotin' style='will-change:transform'></div></div>";
            s._tEl = s.querySelector(".wfocus__title");
            s._mEl = s.querySelector(".wfocus__meta");
            s._pOuter = s.querySelector(".wfocus__plot");
            s._pEl = s.querySelector(".wfocus__plotin");
            return s;
        }
        // Warm only neighbors of the final selection. Re-read the row after any catalog updates.
        function warmNeighbors(it, still) {
            var s = strips[zone], i = s && s.index, offsets = [1, -1, 2];
            if (!s || !TV.meta || !TV.meta.enabled()) return;
            function next() {
                neighborTimer = null;
                if (!still() || grid || TV.touchMoving || TV.waveCruising || strips[zone] !== s ||
                        s.index !== i || !s.active || TV.topNav() !== TV.shell.screen) return;
                var current = s.items[i];
                if (!current || (current.item || current) !== it) return;
                var nx = s.items[i + offsets.shift()];
                nx = nx && !nx.seeAll && !nx.diag && !nx.channel ? (nx.item || nx) : null;
                if (nx && nx !== it && !(TV.meta.known && TV.meta.known(nx))) {
                    TV.meta.lookup(nx, nx.tmdb || (nx._ref && nx._ref.id) || undefined);
                }
                if (offsets.length) neighborTimer = setTimeout(next, 140);
            }
            neighborTimer = setTimeout(next, 220);
        }
        var neighborTimer = null;
        function fillInfo(box, it, still) {
            clearTimeout(neighborTimer);
            box._afterSwipe = null;
            stopPlotScroll(box);
            if (box._mTimer) { clearTimeout(box._mTimer); box._mTimer = null; }
            var guide = it.channel && TV.epg.now(it.channel), now = guide && guide.cur;
            var cached = !it.channel && TV.meta && TV.meta.known ? TV.meta.known(it) : null;
            var initPlot = String((cached && cached.overview) || it._plot || it.plot || (it._ref && it._ref.ov) || "").trim();
            var revision = box._revision = (box._revision || 0) + 1;
            var selected = still;
            still = function () { return visible && box._revision === revision && selected(); };
            // Two stacked slots inside a relative stage: when the title changes, the old slot fades out (1 -> 0)
            // at the exact same time the new slot fades in (0 -> 1) with zero blank flash.
            var fresh = !box._stage || !box.contains(box._stage);
            if (fresh) {
                box.innerHTML = "";
                box._stage = el("div", "wfocus__stage");
                box._slots = [makeInfoSlot(), makeInfoSlot()];
                box._cur = 0;
                box._slots[0].classList.add("is-cur");
                box._stage.appendChild(box._slots[0]);
                box._stage.appendChild(box._slots[1]);
                box.appendChild(box._stage);
            }
            var prev = box._slots[box._cur];
            var hadContent = !fresh && !!prev._tEl.textContent;
            var nextIdx = hadContent ? (1 - box._cur) : box._cur;
            var slot = box._slots[nextIdx];
            slot._tEl.textContent = (now && now[2]) || it.title || it.name || "";
            if (it.channel) {
                box._program = now && now[0];
                slot._mEl.textContent = now ? it.channel.name + " · " + TV.hhmm(now[0]) + " – " + TV.hhmm(now[1]) : T("Live TV");
                initPlot = (now && now[3]) || (guide && guide.next && (TV.hhmm(guide.next[0]) + " · " + guide.next[2])) || "";
            } else slot._mEl.innerHTML = metaHtml(it, cached);
            slot._pEl.textContent = initPlot;
            if (nextIdx !== box._cur) {
                prev.classList.remove("is-cur");
                slot.classList.add("is-cur");
                box._cur = nextIdx;
            }
            startPlotScroll(box, still, slot);
            // Local Home already has provider fields. Resolve full details only on open.
            if (it.channel || (cfg.id === "home" && !it.virtual && !TV.meta.enabled())) return;
            var lastM = cached;
            function paintMeta() {
                if (!still()) return;
                if (slot._mEl) slot._mEl.innerHTML = metaHtml(it, lastM);
            }
            function setPlot(txt) {
                if (!still() || !txt) return;
                if (slot._pEl && txt.length > (slot._pEl.textContent || "").length) {
                    slot._pEl.textContent = txt;
                    startPlotScroll(box, still, slot);
                }
            }
            function runMeta() {
                box._mTimer = null;
                if (!still()) return;
                // Paint cached text immediately, but defer cold metadata until the gesture settles.
                if (TV.touchMoving) { box._afterSwipe = runMeta; return; }
                if (TV.waveCruising) { box._mTimer = setTimeout(runMeta, 120); return; }
                if (box === info) warmNeighbors(it, still);
                var tid = (it._ref && it._ref.id) || it.tmdb || 0;
                if (TV.mdblist && TV.mdblist.configured && TV.mdblist.configured() && TV.mdblist.ensureRating) {
                    TV.mdblist.ensureRating(it, lastM).then(function (r) { if (r && still()) paintMeta(); });
                }
                // The provider response already used for the quality badge also carries Detail's plot.
                probeQuality(it, tid, paintMeta, function (text) { if (!initPlot && !(lastM && lastM.overview)) setPlot(text); });
                function missingPlot() {
                    if (!still() || initPlot || slot._pEl.textContent || !it.virtual || !TV.stremio || !TV.stremio.synopsis) return;
                    box._mTimer = setTimeout(function fetchPlot() {
                        box._mTimer = null;
                        if (!still()) return;
                        if (TV.touchMoving) { box._afterSwipe = fetchPlot; return; }
                        if (TV.waveCruising) { box._mTimer = setTimeout(fetchPlot, 120); return; }
                        TV.stremio.synopsis(it).then(function (text) {
                            if (text && still()) { it._plot = text; setPlot(text); }
                        }, function () {});
                    }, 80);
                }
                if (TV.meta && TV.meta.enabled()) {
                    TV.meta.lookup(it, tid || undefined).then(function (m) {
                        if (!still()) return;
                        if (m) {
                            lastM = m;
                            if (m.tmdbId && !it.tmdb) {
                                it.tmdb = m.tmdbId;
                                if (TV.stremio && TV.stremio.rememberTmdb) {
                                    TV.stremio.rememberTmdb(it.kind === "series" ? "series" : "movie", m.tmdbId, m.title || it.title || it.name || "", m.year || it.year || 0, m.original || "", m.olang || m.lang || "");
                                }
                                probeQuality(it, m.tmdbId, paintMeta);
                            }
                            if (m.genres && m.genres.length) it._genres = m.genres;
                            paintMeta();
                            if (TV.mdblist && TV.mdblist.configured && TV.mdblist.configured() && TV.mdblist.ensureRating) {
                                TV.mdblist.ensureRating(it, m).then(function (r) { if (r && still()) paintMeta(); });
                            }
                            if (m.overview) {
                                if (!it.plot || m.overview.length > it.plot.length) it.plot = m.overview;
                                setPlot(m.overview);
                                return;
                            }
                        }
                        missingPlot();
                    }, missingPlot);
                } else missingPlot();
            }
            box._mTimer = setTimeout(runMeta, TV.waveCruising ? 140 : 100);
        }

        /* ---------- the hero ---------- */
        // Continue Watching keeps the featured movie above the selected card.
        // On touch screens a vertical scroll can still take the hero off screen.
        function showsHero() {
            if (!featured.length) return false;
            if (zone === -1) return true;
            var row = strips[zone] && strips[zone]._row;
            return !!(row && row.keepHero && (!isMobile() || page._touchScrollY <= HERO_SCROLL_LIMIT));
        }
        function isTmdbImg(u) { return /image\.tmdb\.org\/t\/p\//i.test(String(u || "")); }
        function heroBackground(it, m) {
            var km = m || (TV.meta && TV.meta.known ? TV.meta.known(it) : null);
            var bg = (km && km.backdrop) || (it && it.backdrop) || "";
            var poster = !bg && ((km && km.poster) || (it && it.poster));
            TV.bg(bg || poster || "", poster ? "poster" : "");
        }
        function drawHero(item) {
            var heroKeep = heroNav && heroNav.index === 1 ? 1 : 0;     // the next featured title keeps Play or More Info in focus
            heroEl.innerHTML = "";
            if (!item) return;
            heroEl.appendChild(el("div", "hero__kicker", esc((cfg.kicker && cfg.kicker(item)) || "VOD")));
            var cachedHero = TV.meta && TV.meta.known ? TV.meta.known(item) : null;
            // its logo, when seen before, straight away; else the name waits unseen a moment for it (no name-then-logo swap)
            var title = el("div", "hero__title", esc(item.title || item.name)), seen = TV.logoSeen || (TV.logoSeen = {});
            if (cachedHero && cachedHero.logo && seen[cachedHero.logo]) { title = el("img", "hero__logo"); title.src = cachedHero.logo; }
            else if (TV.meta.enabled() && (!cachedHero || cachedHero.logo)) { title.classList.add("is-waiting"); setTimeout(function () { title.classList.remove("is-waiting"); }, 900); }
            heroEl.appendChild(title);
            var metaEl = el("div", "hero__meta", metaHtml(item, cachedHero));
            heroEl.appendChild(metaEl);
            var desc = el("div", "hero__desc", esc((cachedHero && cachedHero.overview) || item._plot || item.plot || (item._ref && item._ref.ov) || ""));
            heroEl.appendChild(desc);
            var btns = el("div", "hero__btns"), r = D.resumeOf(item.id);
            var play = el("div", "btn btn--primary", TV.icon("play", 28) + esc(r && !r.done && r.pos >= 10 ? T("Resume") : (item.kind === "series" ? T("Episodes") : T("Play"))));
            var more = el("div", "btn", TV.icon("info", 28) + esc(T("More Info")));
            btns.appendChild(play); btns.appendChild(more);
            heroEl.appendChild(btns);
            var dots = el("div", "hero__dots");
            // Position indicators only. Down goes directly from either action to the first row.
            dots.setAttribute("aria-hidden", "true");
            featured.forEach(function (_, i) { dots.appendChild(el("i", i === heroIndex ? "is-on" : "")); });
            heroEl.appendChild(dots);
            heroNav = new TV.Nav({ onSelect: function (i) { if (i === 0 && item.kind === "movie") TV.detail.play(item, r && !r.done && r.pos >= 10 ? r.pos : 0); else TV.detail.open(item); } });
            heroNav.setTiles([play, more], heroKeep);
            if (zone !== -1 || TV.shell.focusOn() !== "view") heroNav.blur();
            if (visible && showsHero()) heroBackground(item, cachedHero);
            if (TV.mdblist && TV.mdblist.configured && TV.mdblist.configured() && TV.mdblist.ensureRating) {
                TV.mdblist.ensureRating(item, cachedHero).then(function (r) {
                    if (r && featured[heroIndex] === item) metaEl.innerHTML = metaHtml(item, (TV.meta && TV.meta.known ? TV.meta.known(item) : null) || cachedHero);
                });
            }
            if (!TV.meta.enabled()) return;
            TV.meta.lookup(item, item.tmdb || (item._ref && item._ref.id) || undefined).then(function (m) {
                if (!m || featured[heroIndex] !== item) return;
                metaEl.innerHTML = metaHtml(item, m);
                if (TV.mdblist && TV.mdblist.configured && TV.mdblist.configured() && TV.mdblist.ensureRating) {
                    TV.mdblist.ensureRating(item, m).then(function (r) {
                        if (r && featured[heroIndex] === item) metaEl.innerHTML = metaHtml(item, m);
                    });
                }
                if (m.logo && title.tagName !== "IMG") { var im = el("img", "hero__logo is-new"); im.onload = function () { seen[m.logo] = 1; if (title.parentNode) title.parentNode.replaceChild(im, title); }; im.src = m.logo; }
                if (m.overview && !item.plot) desc.textContent = m.overview;
                if (m.backdrop && visible && showsHero() && (!item.backdrop || !isTmdbImg(item.backdrop))) TV.bg(m.backdrop);
            });
        }
        function rotate() {
            clearInterval(heroTimer);
            heroTimer = setInterval(function () {
                if (!visible || document.hidden || glide || (TV.wakeDelay && TV.wakeDelay()) || featured.length < 2 || !showsHero() || TV.topNav() !== TV.shell.screen) return;
                heroIndex = (heroIndex + 1) % featured.length;
                // drawHero keeps the current action only when the hero already has focus.
                drawHero(featured[heroIndex]);
            }, 10000);
        }

        /* ---------- the rows ---------- */
        /* The rows float over a calm backdrop of their own (no picture of the title under the focus): the focused
           cover's ambient glow (css/tv2.css) is the only colour. The hero keeps its picture. */
        var bgSoon = TV.debounce(function () {
            if (visible && zone >= 0 && !showsHero()) TV.bg("");
        }, 120);
        function rowItems(row) {
            var items = row.items || [];
            // a poster row ends with a See All card: the whole list on a page of its own
            if ((row.kind || "poster") === "poster" && items.length) items = items.concat([{ seeAll: true, myList: !!row.myList, title: row.title, all: row.all || items, def: row.def || null, id: "seeall:" + row.title }]);
            return items;
        }
        /* a kept card, for its title's new item (the See All card: its list and count) */
        /* The same title with a new name, year or picture (a feed that corrected an entry, even the same object in
           place): the name and year are put in place together, a new picture makes the card again (false), so a kept
           card never shows the old one (1.5.0.12 audit U1, 1.5.0.15 audit F5). Compared with what the card shows. */
        function reuseCard(c, it) {
            var was = c._vodItem;
            if (it.seeAll) { c._vodItem = it; it._countEl = c.querySelector(".card__seeall"); if (it._countEl) it._countEl.textContent = seeAllText(it); return; }
            if (c._shown) {
                if (TV.card.rebind(c, it) === false) return false;
                if (c._item === was || c._item === it) c._item = it;
            } else if (was && was !== it && c._item) {
                if ((was.poster || "") !== (it.poster || "")) return false;
                var nameOf = function (x) { return (!x.virtual && x.name) ? x.name : (x.title || x.name || ""); };
                if (nameOf(was) !== nameOf(it)) {
                    var cap = c.querySelector(".card__cap"), fb = c.querySelector(".card__fallback");
                    if (cap) cap.textContent = nameOf(it);
                    if (fb) fb.textContent = nameOf(it);
                }
                if (c._item === was) c._item = it;
            }
            c._vodItem = it;
            if (c.classList) c.classList.toggle("is-unmatched", !!(it && it._unmatched));
        }
        function addRow(row) {
            var items = rowItems(row), kind = row.kind || "poster";
            if (!items.length) return;
            var pos = strips.length;
            var s = new TV.Strip({
                title: row.title, sub: row.sub, items: items, kind: kind, height: kind === "poster" ? 440 : 300,
                preloadAll: true,
                artGate: function () { var i = s ? strips.indexOf(s) : -1; return nearRow(i < 0 ? pos : i); },
                make: function (it) {
                    var mk = (s && s._row) || row;
                    var c = it.seeAll ? seeAllCard(it) : mk.make ? mk.make(it) : TV.card.poster(it);
                    if (c) {
                        c._vodItem = it;
                        if (c.classList) c.classList.toggle("is-unmatched", !!(it && it._unmatched));
                    }
                    if (c && it.seeAll) it._countEl = c.querySelector(".card__seeall");
                    return c;
                },
                onFocus: function (i, it) {
                    if (glide || showsHero()) return;
                    var here = visible && strips[zone] === s && info;
                    // See All has no plot: the box goes until a title has the focus again
                    if (it.seeAll || it.diag) { if (here) { infoOf = null; info.style.display = "none"; } return; }
                    bgSoon(it.item || it);
                    if (visible && strips[zone] === s) {
                        if (here && TV.shell.focusOn() === "view") info.style.display = "";
                        showInfo(it.item || it);
                    }
                }
            });
            s._title = row.title;
            s._key = row.key || "";
            s._row = row;
            s.walkEnd = true;               // a finger's drag can bring every title to the focus (js/ui.js setScrollPx)
            if (kind === "poster") s._seeAll = items[items.length - 1];
            strips.push(s);
            return s;
        }
        function seeAllText(it) { return String(it.all.length) + (it.def ? "+" : "") + " titles"; }
        function seeAllCard(it) {
            var c = el("div", "card card--poster");
            c.innerHTML = "<div class='card__art' style='display:flex;flex-direction:column;align-items:center;justify-content:center;background:rgba(255,255,255,0.08);border-radius:14px'>" +
                "<div style='font-size:34px;font-weight:700'>See All</div><div class='card__seeall' style='font-size:22px;opacity:0.7;margin-top:10px'>" + esc(seeAllText(it)) + "</div></div>";
            return c;
        }
        function empty(text, playlist) {
            heroEl.innerHTML = ""; heroEl.style.display = "none"; featured = []; heroNav = null; emptyNav = null;
            var e = el("div", "empty");
            e.style.top = "260px";
            e.innerHTML = "<div class='empty__title'>" + esc(cfg.title || "Home") + "</div><div class='empty__text'>" + esc(text) + "</div>";
            var actions = [];
            // a phone or tablet: the same plain pills in one column, none of them lit up as if chosen already
            var touchUi = !!(TV.touchOn && TV.touchOn());
            if (!playlist && TV.settings && TV.settings.openTmdb) actions.push({ label: "Add TMDB Key", primary: !touchUi && !(TV.meta && TV.meta.enabled && TV.meta.enabled()), run: TV.settings.openTmdb });
            if (!playlist && TV.settings && TV.settings.openDebrid && TV.ANDROID && global.APLAndroid && global.APLAndroid.setDebridKeys) actions.push({ label: "Service Provider", primary: false, run: TV.settings.openDebrid });
            if (!playlist && TV.settings && TV.settings.openAddPlaylist) actions.push({ label: "Add Playlist", primary: false, run: TV.settings.openAddPlaylist });
            if (TV.settings && TV.settings.openHomeConfig) {
                var customize = { label: T("Customize Home"), run: TV.settings.openHomeConfig };
                if (cfg.id === "home" && TV.homeConfig && !TV.homeConfig.get().categories.length) actions.unshift(customize);
                else actions.push(customize);
            }
            if (actions.length) {
                var row = el("div", "hero__btns empty__btns");
                row.style.cssText = "justify-content:center;flex-wrap:wrap;margin-top:34px;gap:18px;";
                var tiles = [];
                actions.forEach(function (act) {
                    var b = el("div", "btn" + (act.primary ? " btn--primary" : ""), esc(act.label));
                    // the tapped pill acts, and its tap stops here (js/touch.js would take it again)
                    b.addEventListener("click", function (ev) { ev.stopPropagation(); act.run(); });
                    row.appendChild(b);
                    tiles.push(b);
                });
                e.appendChild(row);
                emptyNav = new TV.Nav({ onSelect: function (i) { if (actions[i]) actions[i].run(); } });
                emptyNav.setTiles(tiles, 0);
                if (touchUi || !TV.shell || !TV.shell.focusOn || TV.shell.focusOn() !== "view") emptyNav.blur();
            }
            page.appendChild(e);
        }
        /* The rows are kept, not made again: a row whose titles are the same keeps its cards (their pictures, its
           place); only a row that changed is made again, and the hero only when its titles changed. Making the whole
           page again at each change (My List, a title found) reloaded every poster and flickered the page. */
        var rowCache = {}, heroSig = "";
        function rowKey(row) { return (row.kind || "poster") + "|" + (row.key || row.title); }
        // a title's id, and its name and picture: a row whose titles stay but one of them was corrected is not "the same"
        function itemSig(x) { return (x.id || (x.item && x.item.id) || "") + (x.item ? "" : "~" + (x.name || x.title || "") + "~" + (x.year || "") + "~" + (x.poster || "")); }
        function itemsSig(items) { return (items || []).map(itemSig).join(","); }
        function draw(d) {
            var rows = d.rows || [];
            if (heroEl.parentNode !== page || rowsEl.parentNode !== page || page.childNodes.length !== 2) {
                page.innerHTML = ""; page.appendChild(heroEl); page.appendChild(rowsEl);
            }
            var oldCache = rowCache;
            rowCache = {}; strips = []; page._stripTops = null; emptyNav = null;
            var all = [];
            rows.forEach(function (l) { if (l.kind !== "wide") all = all.concat(l.items || []); });
            if (!all.length && !rows.some(function (l) { return (l.items || []).length; })) { rowsEl.innerHTML = ""; heroSig = ""; empty(d.empty || T("Loading…"), d.playlist); return; }
            var today = TV.taste.day();
            var current = featured[heroIndex];
            featured = cfg.hero ? cfg.hero(rows, heroDay === today ? featured : []) :
                all.filter(function (x) { return x && x.backdrop; }).slice(0, 9);
            heroDay = today;
            if (current) {
                for (var hi = 0; hi < featured.length; hi++) if (featured[hi].id === current.id) heroIndex = hi;
            }
            heroIndex = Math.min(heroIndex, Math.max(0, featured.length - 1));
            heroEl.style.display = featured.length ? "" : "none"; rowsEl.style.paddingTop = featured.length ? "0" : "380px";
            var hs = itemsSig(featured);
            if (hs !== heroSig || !heroEl.firstChild) {
                heroSig = hs;
                drawHero(featured[heroIndex]);
                rotate();
            }
            lastRows = rows;
            // last: VOD Diagnostics (what is being checked, what was left out and why; check everything again)
            rows.concat([{ title: "Tools", kind: "wide", items: [{ diag: true, id: "vod-diag", title: "VOD Diagnostics" }], make: diagCard }]).forEach(function (row) {
                if (!(row.items || []).length) return;
                var k = rowKey(row), sig = itemsSig(row.items), was = oldCache[k];
                var s = was && was.sig === sig ? was.strip : null;
                // a poster row with titles added or moved: the same row, its covers kept by title (only new ones made)
                if (!s && was && (row.kind || "poster") === "poster" && was.strip.setItems && (row.items || []).length) {
                    s = was.strip; s._row = row;
                    if (s._title !== row.title) {
                        s._title = row.title;
                        var tEl0 = s.root && s.root.querySelector(".row__title");
                        if (tEl0) tEl0.textContent = row.title;
                    }
                    s.setItems(rowItems(row), reuseCard);
                    s._seeAll = s.items[s.items.length - 1];
                    delete oldCache[k];
                    strips.push(s);
                    rowCache[k] = { sig: sig, strip: s };
                    return;
                }
                if (s) {
                    delete oldCache[k];
                    if (s._title !== row.title) {
                        s._title = row.title;
                        var tEl1 = s.root && s.root.querySelector(".row__title");
                        if (tEl1) tEl1.textContent = row.title;
                    }
                    // the See All card: the whole list behind it and its count, kept up to date in place
                    if (s._seeAll) {
                        s._seeAll.all = row.all || row.items; s._seeAll.def = row.def || null;
                        if (s._seeAll._countEl) s._seeAll._countEl.textContent = seeAllText(s._seeAll);
                    }
                    strips.push(s);
                } else s = addRow(row);
                if (s) rowCache[k] = { sig: sig, strip: s };
            });
            // in order, moving only the rows that are out of place; the rows no longer listed go
            var at = rowsEl.firstChild;
            strips.forEach(function (s) {
                if (s.root === at) at = at.nextSibling;
                else rowsEl.insertBefore(s.root, at);
            });
            Object.keys(oldCache).forEach(function (k) {
                var retired = oldCache[k].strip;
                retired.stopGlide();
                TV.card.releaseAll(retired.cards);
                if (retired.root.parentNode === rowsEl) rowsEl.removeChild(retired.root);
            });
            if (zone >= strips.length) zone = strips.length - 1;
            if (!featured.length && zone === -1) zone = 0;
        }
        var lastSig = "";
        function rowSig(rows) {
            return (rows || []).map(function (r) {
                return (r.key || r.title) + ":" + itemsSig(r.items);
            }).join("|");
        }
        var listChanged = false;
        function render() {
            if (glide || TV.waveMoving || TV.touchMoving) { dirty = true; return; }
            if (page && strips.length && TV.wakeDelay && TV.wakeDelay()) {
                dirty = true;
                if (!document.hidden) settle();
                return;
            }
            listChanged = false;
            dirty = false;
            if (!page) build();
            var mine = ++token;
            if (cfg.start) cfg.start();
            cfg.data().then(function (d) {
                if (mine !== token) return;
                if (glide || TV.waveMoving || TV.touchMoving) { dirty = true; return; }
                lastRows = d.rows || [];
                var sig = rowSig(d.rows) + "|" + TV.taste.day();
                if (sig === lastSig && strips.length) {
                    // the first covers are the same, but a row's whole list (See All) may have grown: its list and count
                    lastRows.forEach(function (row) {
                        var c = rowCache[rowKey(row)], sa = c && c.strip._seeAll;
                        if (!sa || !row.all || sa.all === row.all) return;
                        sa.all = row.all; sa.def = row.def || null;
                        if (sa._countEl) sa._countEl.textContent = seeAllText(sa);
                    });
                    return;
                }
                lastSig = sig;
                var z = zone, keep = where(), prevCount = Object.keys(keep).length;
                draw(d);
                zone = Math.min(z, strips.length - 1);
                back(keep);
                if (zone < 0 && !featured.length) zone = 0;
                // Never leave Home stranded at the bottom Tools (VOD Diagnostics) row when content rows arrive
                if (strips.length > 1 && strips[zone] && strips[zone]._title === "Tools" && prevCount <= 1) {
                    zone = featured.length ? -1 : 0;
                }
                if (TV.shell && TV.shell.focusOn && TV.shell.focusOn() !== "view" && featured.length) {
                    zone = -1;
                }
                if (visible) paint();
            }, function (e) { TV.log(cfg.id + ": " + e.message); });
        }
        /* where each row's focus is (by the row's key/title), to keep it when the rows are drawn again */
        function where() {
            var at = {};
            strips.forEach(function (s, i) { var c = s.current(); at[s._key || s._title] = { id: c && (c.id || (c.item && c.item.id)), i: s.index, on: i === zone }; });
            return at;
        }
        function back(at) {
            strips.forEach(function (s, i) {
                var w = at[s._key || s._title];
                if (!w) return;
                var j = -1;
                s.items.forEach(function (c, k) { if (j < 0 && w.id && (c.id || (c.item && c.item.id)) === w.id) j = k; });
                if (j < 0) j = Math.min(w.i, s.items.length - 1);
                if (j > 0) s.focus(j, true);
                if (w.on) zone = i;
            });
        }
        /* Where a row's title starts. css/tv2.css gives each Home row room above it (padding, taken back by a negative
           margin) so the focused cover's glow is not cut flat by the row's paint containment: the row's box starts
           that much higher than what it shows. */
        var rowPad = -1, spotAt = 0;
        function isMobile() { return !!(document.body && document.body.classList.contains("is-mobile")); }
        /* Where the row in focus starts: under the plot box (380 px on a TV so the row title, scaled 1.13x card,
           and ambient glow stay completely clear of the 350 px synopsis box; on a phone, the box's own bottom as
           css/tv2.css lays it out, read from its style so it is known while the box is hidden) */
        function spotY() {
            if (!isMobile() || !info) return 380;
            var land = document.body.classList.contains("is-portrait") ? "p" : "l";
            if (spotAt && spotAt.k === land) return spotAt.y;
            var cs = global.getComputedStyle(info), y = (parseFloat(cs.top) || 0) + (parseFloat(cs.height) || 0) - 18;
            if (!(y > 100)) return 380;
            spotAt = { k: land, y: y };
            return y;
        }
        function stripTops() {
            if (!strips.length) return [];
            if (!strips[0].root.offsetParent) return strips.map(rowTop);
            if (!page._stripTops || page._stripTops.length !== strips.length) {
                page._stripTops = strips.map(rowTop);
            }
            return page._stripTops;
        }
        function rowTop(s) {
            if (rowPad < 0 && s.root.offsetParent) rowPad = parseFloat(global.getComputedStyle(s.root).paddingTop) || 0;
            return (s.root.offsetTop || 0) + Math.max(0, rowPad);
        }
        // Load every Home poster. Nearest rows start first, then one more row at a time.
        // Keep completed rows available for fast reversals. See All has its own bounded window.
        function nearRow(i) {
            var z = Math.max(0, zone);
            return i >= z - 1 && i <= z + (TV.SMALL ? 1 : 2);
        }
        var artRowTimer = null, preloadTimer = null, glide = null, landingTimer = null;
        function preloadNext() {
            preloadTimer = null;
            if (!visible || document.hidden) return;
            var pause = TV.wakeDelay && TV.wakeDelay();
            if (pause || glide) { preloadTimer = setTimeout(preloadNext, pause || 500); return; }
            var covered = grid || (TV.detail && TV.detail.isOpen && TV.detail.isOpen());
            if (!covered && TV.artGate.stats().waiting < 30) {
                var z = Math.max(0, zone), next = null, distance = Infinity;
                strips.forEach(function (s, i) {
                    if (Math.abs(i - z) >= distance || !s.preloadAll) return;
                    if (s.cards.some(function (c) { return c._art && !c._loaded; })) {
                        next = s; distance = Math.abs(i - z);
                    }
                });
                if (!next) return;
                next.lazy(true);
            }
            preloadTimer = setTimeout(preloadNext, covered ? 1200 : 160);
        }
        function artRows() {
            if (!visible || document.hidden) return;
            strips.forEach(function (s, i) { if (nearRow(i)) s.lazy(); });
            if (!preloadTimer) preloadTimer = setTimeout(preloadNext, 150);
        }
        function artRowsSoon() {
            if (!artRowTimer) artRowTimer = setTimeout(function () { artRowTimer = null; artRows(); }, 60);
        }
        // Use live row positions near the viewport. Distant rows can still have their
        // placeholder height under content-visibility:auto.
        function rowY(i) {
            if (i < 0) return 0;
            if (featured.length && strips[i]._row.keepHero) return 700 - rowTop(strips[i]);
            return Math.min(0, spotY() - rowTop(strips[i]));
        }
        function endLanding() {
            if (!landingTimer) return;
            clearTimeout(landingTimer);
            landingTimer = null;
            page.style.transition = "";
        }
        function finishGlide() {
            if (!glide) return;
            global.cancelAnimationFrame(glide.frame);
            page.classList.remove("is-gliding");
            // A tap is already travelling to the right row with the normal
            // shelf easing. Only a continuous hold needs a short landing.
            if (!glide.tap) {
                var remaining = (glide.y - glide.anchor) * glide.dir;
                var duration = Math.max(145, Math.min(360, Math.round(remaining * 0.65)));
                page.style.transition = "transform " + duration + "ms " + (duration === 145 ? "ease-out" : "cubic-bezier(.25,.2,.4,1)");
                landingTimer = setTimeout(endLanding, duration + 20);
            }
            glide = null;
            lastKey = TV.keyAt = Date.now();
            if (visible) paint();
            if (dirty) settle();
        }
        function glideFrame(now) {
            var g = glide;
            if (!g) return;
            if (TV.wakeDelay) TV.wakeDelay();
            if (!glide) return;
            if (!visible || document.hidden || TV.topNav() !== TV.shell.screen || TV.shell.focusOn() !== "view") { finishGlide(); return; }
            lastKey = TV.keyAt = Date.now();
            if (g.tap) {
                if (now - g.start < 220) {
                    g.frame = global.requestAnimationFrame(glideFrame);
                    return;
                }
                // Take over at this frame's displayed position. Keep the
                // original clock so the glide doesn't accelerate from rest.
                g.tap = false;
                g.y = displayedY(g.y);
                g.time = now;
                page.style.transition = "none";
                if (info) info.style.display = "none";
            }
            // Integrate distance with a gentle ramp-in so row titles stay readable while gliding.
            // Cap long frames so a stall never sends focus flying past the user.
            var dt = Math.max(0, Math.min(50, now - g.time));
            var ramp = Math.min(1, Math.max(0, (now - g.start) / 260));
            var step = dt * (0.9 + 0.7 * ramp);
            g.time = now;
            g.y -= g.dir * step;
            while (true) {
                var next = zone + g.dir;
                if (next < (featured.length ? -1 : 0) || next >= strips.length) {
                    if ((g.y - rowY(zone)) * g.dir <= 0) { finishGlide(); return; }
                    break;
                }
                if ((g.y - (g.anchor + g.target) / 2) * g.dir > 0) break;
                zone = next;
                g.anchor = g.target;
                var ahead = zone + g.dir;
                if (ahead >= -1 && ahead < strips.length) g.target = rowY(ahead);
                // Avoid per-row focus/glow/synopsis churn while gliding; finishGlide() runs paint() once on release.
                artRowsSoon();
            }
            page.style.transform = "translate3d(0, " + g.y.toFixed(2) + "px, 0)";
            g.frame = global.requestAnimationFrame(glideFrame);
        }
        function displayedY(fallback) {
            var matrix = global.getComputedStyle(page).transform;
            var values = matrix.slice(matrix.indexOf("(") + 1, -1).split(",");
            var y = parseFloat(values[values.length === 16 ? 13 : 5]);
            return isFinite(y) ? y : fallback;
        }
        function holdVert(dir, firstStep) {
            if (!dir) { finishGlide(); return true; }
            var first = firstStep ? zone + dir : zone, next = first + dir;
            var body = document.body.classList;
            if (!visible || document.hidden || !strips.length || grid || diag || body.contains("is-touch") || body.contains("reduce-motion") ||
                body.contains("t-noslide") || next < (featured.length ? -1 : 0) || next >= strips.length) return false;
            // Read the displayed position before changing classes. A previous
            // tap can still be settling when the next press arrives.
            var anchor = rowY(first);
            var y = displayedY(rowY(zone));
            // A stationary hero-to-Continue Watching step or a reversal near
            // its target still needs ordinary focus navigation.
            if (firstStep && (y - anchor) * dir < 220) return false;
            var target = rowY(next);
            endLanding();
            if (info) { clearTimeout(info._mTimer); stopPlotScroll(info); infoOf = null; }
            if (zone >= 0 && strips[zone]) strips[zone].setActive(false);
            if (heroNav && zone === -1) heroNav.blur();
            var tNow = global.performance.now();
            glide = { dir: dir, y: y, anchor: anchor, target: target, time: tNow, start: tNow, tap: !!firstStep };
            if (firstStep) {
                // Reserve exactly one row for a tap. Don't focus it or start
                // synopsis work while the same motion can carry on past it.
                zone = first;
                TV.sound.tick();
                scrollTo();
                page.style.transform = "translate3d(0, " + anchor + "px, 0)";
            } else {
                if (info) info.style.display = "none";
                page.style.transition = "none";
                page.style.transform = "translate3d(0, " + y + "px, 0)";
            }
            page.classList.add("is-gliding");        // css/tv2.css sec 12b: no lean on every row passed
            glide.frame = global.requestAnimationFrame(glideFrame);
            return true;
        }
        function scrollTo() {
            artRowsSoon();
            var isTouch = document.body && document.body.classList.contains("is-touch");
            var inView = !TV.shell || !TV.shell.focusOn || TV.shell.focusOn() === "view";
            var rowFocused = zone >= 0 && !!strips[zone];
            var inRows = rowFocused && !showsHero();
            page.classList.toggle("is-rows", inRows);
            document.body.classList.toggle("in-rows", rowFocused && visible && inView);
            if (!isMobile()) {
                // Leave 380px of the 1080px TV layout for the wide row and its captions.
                // New Episodes may precede Continue Watching. Keep it behind the hero.
                var resume = rowFocused && !inRows;
                var offset = resume && zone > 0 ? rowTop(strips[zone]) - rowTop(strips[0]) : 0;
                heroEl.style.transform = offset ? "translateY(" + offset + "px)" : "";
                if (strips[0]) strips[0].root.style.visibility = offset ? "hidden" : "";
                if (glide) return;
                if (resume) {
                    if (info) info.style.display = "none";
                    page.style.transform = "translate3d(0, " + (700 - rowTop(strips[zone])) + "px, 0)";
                    return;
                }
            }
            if (isTouch && typeof page._touchScrollY === "number" && page._touchScrollY > 0) {
                page.style.transform = "translate3d(0, " + (-page._touchScrollY).toFixed(1) + "px, 0)";
                if (info) {
                    var tCur = inRows && strips[zone].current();
                    info.style.display = (inRows && visible && tCur && !tCur.seeAll && !tCur.diag) ? "" : "none";
                    if (tCur && !tCur.seeAll && !tCur.diag) showInfo(tCur.item || tCur);
                }
                return;
            }
            if (info) {
                info.style.display = inRows && visible && inView ? "" : "none";
                var cur = inRows && strips[zone].current();
                if (cur && !cur.seeAll && !cur.diag) showInfo(cur.item || cur);
            }
            if (!inRows) { page.style.transform = "translate3d(0, 0, 0)"; return; }
            /* TV uses content-visibility:auto on #v-home .row, so off-screen rows change height as they enter the
               viewport; always read the active row's live offsetTop on TV so lower rows never drift under .wfocus. */
            var topZ = isMobile() ? stripTops()[zone] : rowTop(strips[zone]);
            if (topZ === undefined) topZ = rowTop(strips[zone]);
            page.style.transform = "translate3d(0, " + Math.min(0, -(topZ - spotY())) + "px, 0)";
        }
        function paint(active) {
            if (!page) return;
            if (active === undefined) active = TV.shell.focusOn() === "view" && visible;
            strips.forEach(function (s, i) { s.setActive(active && i === zone); });
            if (heroNav) { if (active && zone === -1) heroNav.refocus(); else heroNav.blur(); }
            if (emptyNav) { if (active) emptyNav.refocus(); else emptyNav.blur(); }
            scrollTo();
            if (glide) return;
            if (visible && showsHero()) heroBackground(featured[heroIndex]);
            else if (zone >= 0 && visible) TV.bg("");            // the rows: the calm backdrop (bgSoon)
        }
        function openUnmatchedPrompt(it, detailOpts) {
            TV.alert({
                title: (it && (it.title || it.name)) || "Unavailable",
                message: "No playable source found for this title",
                buttons: [
                    {
                        label: "Set Up Sources",
                        run: function () {
                            if (TV.settings && TV.settings.openSources) TV.settings.openSources();
                            else if (TV.shell && TV.shell.go) TV.shell.go("settings", true);
                        }
                    },
                    {
                        label: "More Info",
                        run: function () { TV.detail.open(it, detailOpts); }
                    }
                ]
            });
        }
        function activate(it) {
            if (!it) return;
            if (it.channel) { TV.live.play(it.channel, it.channels); return; }
            if (it.diag) { openDiag(); return; }
            if (it.seeAll) { openGrid(it); return; }
            if (it._unmatched) { openUnmatchedPrompt(it); return; }
            if (it.newEp) { TV.detail.open(it.item, { playEp: { season: it.newEp.season, episode: it.newEp.episode, pos: 0 } }); return; }
            if (it.item) {
                if (it.item._unmatched) { openUnmatchedPrompt(it.item); return; }
                var liveR = (D.resumeOf && D.resumeOf(it.item.id)) || it.resume;
                var startPos = liveR && !liveR.done ? (liveR.pos || 0) : 0;
                if (it.item.kind === "movie") TV.detail.play(it.item, startPos);
                else TV.detail.open(it.item, { resume: true });
                return;
            }
            TV.detail.open(it);
        }

        /* ---------- See All: a row's whole list, seven posters a line; more pages asked near its end ----------
           A line of filters above it (▲ from the first line): All, Movies, Series (a row of both), This Year, 4K, and
           the order: Newest or Top Rated. OK switches one. */
        var grid = null, YEAR = new Date().getFullYear();
        function pillsOf(g) {
            var kinds = {};
            g.src.forEach(function (x) { kinds[x.kind === "series" ? "s" : "m"] = 1; });
            var p = [{ k: "all", t: "All" }];
            if (kinds.s && kinds.m) { p.push({ k: "movie", t: "Movies" }); p.push({ k: "series", t: "Series" }); }
            p.push({ k: "year", t: "This Year" }, { k: "4k", t: "4K" }, { k: "sort", t: "" });
            return p;
        }
        function pillOn(g, p) { return p.k === "all" ? !g.f.kind && !g.f.year && !g.f.k4 : p.k === "movie" || p.k === "series" ? g.f.kind === p.k : p.k === "year" ? g.f.year : p.k === "4k" ? g.f.k4 : false; }
        function drawPills(g) {
            g.pillsEl.innerHTML = "";
            g.pills.forEach(function (p, i) {
                var t = p.k === "sort" ? "Order: " + (g.f.top ? "Top Rated" : "Newest") : p.t, on = pillOn(g, p), foc = g.inPills && g.p === i;
                var b = el("div", "", esc(t));
                b._pillIdx = i;
                b.style.cssText = "display:inline-block;margin-right:16px;padding:8px 22px;border-radius:30px;font-size:22px;font-weight:600;" +
                    (foc ? "background:#fff;color:#000;" : on ? "background:rgba(255,255,255,0.28);color:#fff;" : "background:rgba(255,255,255,0.08);color:rgba(255,255,255,0.75);");
                g.pillsEl.appendChild(b);
            });
            fitPills(g);
        }
        /* Phones: room for the pills. When they wrap to a second line (Movies and Series both there, long labels), the
           plot and the grid move down by what they need (css/tv2.css sec 21, --wgp). Measured only when the labels change. */
        function fitPills(g) {
            if (!isMobile() || !g.info || !g.el.parentNode) return;
            var sig = g.pillsEl.textContent + "|" + document.body.className.indexOf("is-portrait");
            if (g.pillSig === sig) return;
            g.pillSig = sig;
            g.el.style.setProperty("--wgp", "0px");
            var need = Math.ceil(g.pillsEl.getBoundingClientRect().bottom + 10 - g.info.getBoundingClientRect().top);
            if (need > 0) g.el.style.setProperty("--wgp", need + "px");
        }
        function topSortScore(x) {
            return (TV.meta && TV.meta.combinedScore) ? TV.meta.combinedScore(x) : +(x.wVote || x.rating || 0);
        }
        function warmGridRatings(g, resetFocus) {
            if (!g || !g.f || !g.f.top || !TV.mdblist || !TV.mdblist.configured || !TV.mdblist.configured() || !TV.mdblist.fetchBatch) return;
            TV.mdblist.fetchBatch(g.src).then(function (changed) {
                if (!changed || grid !== g || !g.f || !g.f.top) return;
                if (resetFocus && g.i === 0 && !g.inPills && !TV.touchMoving) {
                    refill(g, null);
                    rebindGrid(g);
                    return;
                }
                g.pending = true;
                applyUpdate(g);
            });
        }
        function filtered(g) {
            var f = g.f, out = g.src.filter(function (x) {
                if (f.kind && (x.kind === "series" ? "series" : "movie") !== f.kind) return false;
                if (f.year && +x.year !== YEAR) return false;
                if (f.k4 && !/4K/.test(badge(x))) return false;
                return true;
            });
            if (f.top) out = out.map(function (x, i) { return { x: x, v: topSortScore(x), i: i }; }).sort(function (a, b) { return b.v - a.v || a.i - b.i; }).map(function (o) { return o.x; });
            return out;
        }
        /* See All builds its covers by lines, ahead of the focus: 12 lines to start, and when the focus reaches the
           7th line from the last one built, the lines up to 11 past it (with 4 lines on screen: at line 5 of 12,
           lines 13 to 16 come). Pictures only load around the focus (artWindow, the picture gate). */
        var GRID_START = 12, GRID_AHEAD = 11, GRID_NEAR = 7;
        // Sparse slots keep absolute item indices for touch, sort and paging. Only
        // one contiguous band of complete rows owns DOM nodes. Padding preserves
        // the global scroll coordinate, including while dragging backwards.
        function rowsBehind() { return TV.SMALL ? 16 : 36; }
        function gridAhead(g, line) {
            var cols = gridCols(g), built = Math.ceil(g.cards.length / cols), start = g.first || 0;
            var first = Math.max(0, line - rowsBehind()) * cols;
            if (start % cols || (start && line * cols < start + 8 * cols) ||
                    first > start + 6 * cols || built > line + 1 + GRID_AHEAD + 8) {
                mountBand(g, g.items, first, Math.min(g.items.length, (line + GRID_START) * cols));
            } else if (g.cards.length < g.items.length && line + 1 >= built - GRID_NEAR) {
                addCards(g, (line + 1 + GRID_AHEAD) * cols);
            }
        }
        function gridCols(g) {
            if (document.body && document.body.classList.contains("is-portrait")) return 3;
            if (g && g._cols) return g._cols;
            var start = g.first || 0;
            if (g.cards.length > start + 1) {
                var t0 = g.cards[start].offsetTop;
                for (var c = 1; c < Math.min(g.cards.length - start, 10); c++) {
                    if (g.cards[start + c].offsetTop > t0 + 10) { g._cols = c; return c; }
                }
            }
            if (g.inner && isMobile()) {
                var tracks = getComputedStyle(g.inner).gridTemplateColumns;
                if (tracks && /^[\d.]+px( [\d.]+px)*$/.test(tracks)) {
                    var n = tracks.split(" ").length;
                    if (n > 0) g._cols = n;
                    return n;
                }
            }
            return 7;
        }
        function clearGridWave(g) {
            if (!g || !g._wave || !g._wave.length) return;
            for (var i = 0; i < g._wave.length; i++) {
                var c = g._wave[i];
                if (!c) continue;
                c.classList.remove("is-wave");
                c.style.transform = "";
                c.style.zIndex = "";
                if (c.style.removeProperty) c.style.removeProperty("--wave-g");
            }
            g._wave = null;
        }
        function applyGridWave(g, line, cols, n, pos) {
            var b = document.body;
            if (!g || !b || b.classList.contains("is-light") || b.classList.contains("reduce-motion") || n <= 0) {
                clearGridWave(g);
                return;
            }
            var c0 = TV.clamp(Math.floor(pos), 0, n - 1);
            var c1 = TV.clamp(c0 + 1, 0, n - 1);
            var t = TV.clamp(pos - c0, 0, 1);
            var s = t * t * (3 - 2 * t);
            var card0 = g.cards[line * cols + c0];
            var card1 = c1 !== c0 ? g.cards[line * cols + c1] : null;
            if (g._wave) {
                for (var k = 0; k < g._wave.length; k++) {
                    var p = g._wave[k];
                    if (p && p !== card0 && p !== card1) {
                        p.classList.remove("is-wave");
                        p.style.transform = "";
                        p.style.zIndex = "";
                        if (p.style.removeProperty) p.style.removeProperty("--wave-g");
                    }
                }
            }
            var next = [];
            if (card0) {
                var sc0 = 1 + 0.07 * (1 - s);
                card0.classList.add("is-wave");
                card0.style.transform = "scale(" + sc0.toFixed(4) + ")";
                card0.style.zIndex = s < 0.5 ? "4" : "3";
                next.push(card0);
            }
            if (card1) {
                var sc1 = 1 + 0.07 * s;
                card1.classList.add("is-wave");
                card1.style.transform = "scale(" + sc1.toFixed(4) + ")";
                card1.style.zIndex = s >= 0.5 ? "4" : "3";
                next.push(card1);
            }
            g._wave = next;
        }
        function mountBand(g, next, first, cap) {
            var old = new Map(), cards = [], k;
            for (k = g.first || 0; k < g.cards.length; k++) old.set(g.items[k].id, g.cards[k]);
            for (k = first; k < cap; k++) {
                var it = next[k], c = old.get(it.id) || TV.card.poster(it);
                old.delete(it.id);
                c._wgridIdx = k;
                cards[k] = c;
            }
            // Remove the outgoing rows first. Advancing the band should never
            // detach and reinsert every retained cover just to skip a prefix.
            var gone = [];
            for (k = g.first || 0; k < g.cards.length; k++) {
                var prev = g.cards[k];
                if (cards[prev._wgridIdx] === prev) continue;
                gone.push(prev);
                g.inner.removeChild(prev);
            }
            var at = g.inner.firstChild;
            for (k = first; k < cap; k++) {
                if (cards[k] === at) at = at.nextSibling;
                else g.inner.insertBefore(cards[k], at);
            }
            if (gone.length) TV.card.releaseAll(gone);
            g.first = first; g.items = next; g.cards = cards;
            if (g.held) g.held = g.held.filter(function (h) { return h._loaded; });
            g.inner.style.paddingTop = (first ? first / gridCols(g) * g.step : 0) + "px";
            addCards(g, cap);
        }
        /* The grid's list again (a filter, the order, titles found since): each title still there keeps its cover card
           (and its picture), new ones are made, the ones gone leave. 1.5.0.4 emptied the grid: every cover went back to
           blue and came again. */
        function refill(g, keepId) {
            var next = filtered(g), cols = gridCols(g), j = 0;
            if (keepId) next.forEach(function (x, k) { if (x.id === keepId) j = k; });
            if (g.cards[g.i]) g.cards[g.i].classList.remove("is-focused");
            var line = Math.floor(j / cols), first = Math.max(0, line - rowsBehind()) * cols;
            var cap = Math.min(next.length, Math.max((line + GRID_START) * cols,
                Math.min(g.cards.length, (line + GRID_START + 8) * cols)));
            clearGridWave(g);
            g._cols = 0; g._colW = 0;
            mountBand(g, next, first, cap);
            g.i = 0;
            /* the same title, drawn as it is now: the header keeps it (no redraw). Corrected: drawn again, its new
               identity taken only once its contents are (1.5.0.18 audit M1: the header read the old name) */
            if (g.cards.length) focusGrid(j);
            else { g.info.innerHTML = "<div style='font-size:28px;color:rgba(255,255,255,0.7);margin-top:60px'>No titles with these filters.</div>"; g.infoOf = null; }
        }
        function sameIds(a, b) { if (a.length !== b.length) return false; for (var i = 0; i < a.length; i++) if (a[i].id !== b[i].id) return false; return true; }
        /* Titles found while the grid is browsed: put in once the grid is at rest (not under a moving finger, between
           key presses, or under an open title page), and only if what the grid shows changes */
        function gridSig(x) { return (x.name || x.title || "") + "~" + (x.year || "") + "~" + (x.poster || "") + "~" + topSortScore(x); }
        /* the first series in a list of movies (or the reverse): the Movies / Series filters come, the pill in use stays
           the same pill (1.5.0.12 audit U2). Only at rest, with the list, in one layout pass: 1.5.0.15 put them in as the
           titles arrived and the grid moved 36 px under a finger held still (1.5.0.15 audit F4). */
        function syncPills(g) {
            var np = pillsOf(g);
            if (np.length === g.pills.length) return;
            var curK = g.pills[g.p] && g.pills[g.p].k;
            g.pills = np; g.p = 0;
            np.forEach(function (p, i) { if (p.k === curK) g.p = i; });
            g.pillSig = null;
            drawPills(g);
        }
        /* Refresh a kept card in place when its title changes. */
        function rebindGrid(g) {
            var made = false;
            for (var k = g.first || 0; k < g.cards.length; k++) {
                var c = g.cards[k], it = g.items[k];
                if (!c || !it || !c._item || c._item.id !== it.id) continue;
                // the same object, corrected in place, counts too (1.5.0.18 audit M1): compared with what the card shows
                if (c._item === it && !TV.card.differs(c, it)) continue;
                if (TV.card.rebind(c, it) === false) {
                    var n = TV.card.poster(it);
                    n._wgridIdx = k; n._loaded = false;
                    if (c.classList.contains("is-focused")) n.classList.add("is-focused");
                    if (c.parentNode) c.parentNode.replaceChild(n, c);
                    TV.card.release(c);
                    g.cards[k] = n;
                    if (g.held) g.held = g.held.filter(function (h) { return h !== c; });
                    made = true;
                } else c._item = it;
            }
            // Rating-only edits can change the header without changing a card.
            if (!g.inPills) gridInfo(g, g.items[g.i]);
            if (made) { var cols = gridCols(g), line = Math.floor(g.i / cols); artWindow(g, line, line + 4); }
        }
        function applyUpdate(g) {
            if (grid !== g || !g.pending) return;
            if (TV.touchMoving || TV.topNav() !== gridScreen) { clearTimeout(g.pendT); g.pendT = setTimeout(function () { applyUpdate(g); }, 700); return; }
            if (Date.now() - TV.keyAt < 400) { TV.calm(function () { applyUpdate(g); }, 400); return; }
            g.pending = false;
            syncPills(g);
            var cur = g.items[g.i], plain = !g.f.kind && !g.f.year && !g.f.k4 && !g.f.top;
            if (plain) { g.items = g.src.slice(); rebindGrid(g); addCards(g); focusGrid(g.i); return; }
            if (sameIds(filtered(g), g.items)) { g.items = filtered(g); rebindGrid(g); addCards(g); return; }      // the count line, corrected titles
            refill(g, cur && cur.id);
            rebindGrid(g);
        }
        TV.onSettle = TV.onSettle || [];
        TV.onSettle.push(function () { if (grid && grid.pending) applyUpdate(grid); });
        function openGrid(row) {
            var savedTop = !!TV.pref(TV.profileKey("seeAllSort_" + row.title));
            var g = grid = { row: row, src: row.all.slice(), items: [], cards: [], i: 0, step: 0, done: !row.def || !cfg.more, f: { top: savedTop }, inPills: false, p: 0 };
            g.pills = pillsOf(g);
            g.sigs = {}; g.src.forEach(function (x) { if (x && x.id) g.sigs[x.id] = gridSig(x); });
            g.el = el("div", "wgrid");
            g.el.style.cssText = "position:absolute;left:0;top:0;width:1920px;height:1080px;z-index:20;background:#06070b;";
            g.el.appendChild(el("div", "", "<div class='wgrid__head' style='position:absolute;left:96px;top:40px;font-size:30px;font-weight:700;color:rgba(255,255,255,0.7)'>" + esc(row.title) +
                " <span class='wgrid__n' style='font-size:22px;font-weight:500;color:rgba(255,255,255,0.5);margin-left:14px'></span></div>"));
            g.pillsEl = el("div", "wgrid__pills");
            g.pillsEl.style.cssText = "position:absolute;right:96px;top:34px;";
            // a tap on a pill (js/touch.js) switches that pill itself: it no longer goes through ▲ ◀ ▶ OK, which from
            // a lower line stayed in the grid and opened a title instead (1.5.0.4 audit)
            g.pillsEl._pillTap = function (idx) {
                if (grid !== g || idx < 0 || idx >= g.pills.length) return;
                if (g.cards[g.i]) g.cards[g.i].classList.remove("is-focused");
                g.p = idx;
                pillOk(g);
                g.inPills = false;
                drawPills(g);
                if (g.cards[g.i]) { TV.card.glow(g.cards[g.i]); g.cards[g.i].classList.add("is-focused"); }
                if (TV.sound && TV.sound.select) TV.sound.select();
            };
            g.el.appendChild(g.pillsEl);
            // the focused title, described above the grid (as in the rows)
            g.info = el("div", "wgrid__info");
            g.info.style.cssText = "position:absolute;left:96px;top:92px;width:1320px;height:250px;overflow:hidden;";
            g.el.appendChild(g.info);
            var box = el("div", "vod__grid");
            box.style.top = "350px";
            g.inner = el("div", "vod__gridin");
            g.inner._wgridOpen = function (idx) {
                if (grid !== g || idx < 0 || idx >= g.items.length) return;
                g.inPills = false;
                focusGrid(idx);
                if (TV.sound && TV.sound.select) TV.sound.select();
                var it = g.items[idx];
                if (it) openGridDetail(g, it);
            };
            g.inner._vodOnTouchScrollY = function (y) {
                if (grid !== g) return;
                var cols = gridCols(g), step = g.step || 440;
                var line = Math.max(0, Math.floor(y / step));
                gridAhead(g, line);
                artWindow(g, line, line + 5);
                if (!g.done && line >= Math.floor((g.cards.length - 1) / cols) - 2) more(g);
                if (isMobile()) {
                    // a new line comes into focus at its first cover (as ▼ then the line's start on a TV)
                    var tl = Math.round(y / step);
                    if (tl !== g.tline) { if (g.tline !== undefined) g.col = 0; g.tline = tl; }
                    touchFocus(g, tl * cols + g.col);
                }
            };
            /* Phones: as in the rows, the cover in focus has its plot above the grid. The line at the top of the
               grid is the line in focus (a flick comes to rest with a line there, the last line too); a sideways
               drag walks the focus along that line, one cover a cover's width. A tap still opens the title. */
            g.col = 0;
            g.inner._vodSnapOn = isMobile;
            g.inner._vodStops = function () { var st = g.step || 440, out = []; for (var l = 0; l <= lastLine(g); l++) out.push(l * st); return out; };
            g.inner._vodSnapY = function (y) { var st = g.step || 440; return TV.clamp(Math.round(y / st), 0, lastLine(g)) * st; };
            g.inner._vodMaxY = function () { return isMobile() ? lastLine(g) * (g.step || 440) : 0; };
            g.inner._vodHDrag = {
                el: g.inner,
                get: function () { return g.col * colW(g); },
                set: function (x) {
                    if (grid !== g || !isMobile()) return 0;
                    var cols = gridCols(g), line = Math.floor(g.i / cols), n = Math.min(cols, g.items.length - line * cols), w = colW(g);
                    x = TV.clamp(x, 0, Math.max(0, n - 1) * w);
                    var c = TV.clamp(Math.round(x / w), 0, n - 1);
                    if (c !== g.col || g.inPills) { g.col = c; touchFocus(g, line * cols + c); }
                    if (TV.touchMoving) applyGridWave(g, line, cols, n, x / w); else clearGridWave(g);
                    return x;
                },
                snap: function (x) { var w = colW(g); return Math.round(Math.max(0, x) / w) * w; }
            };
            box.appendChild(g.inner); g.el.appendChild(box);
            root.appendChild(g.el);
            document.body.classList.add("in-rows");
            drawPills(g);
            refill(g);
            TV.pushNav(gridScreen);
            gridUpdate(g);
            warmGridRatings(g, true);
        }
        /* A rotation (or any change of the layout's size): the line step and the columns are measured again and the
           cover in focus is put back at the top line at once, without a slide (1.5.0.4 kept the old step: the focused
           cover ended up ~1,900 px off screen) */
        function relayoutGrid(g) {
            if (grid !== g || !g.cards.length) return;
            clearGridWave(g);
            g.step = 0; g._cols = 0; g._colW = 0; g.pillSig = null;
            // Re-align the first mounted index to the new column count.
            if (g.first) {
                var cols = gridCols(g), line = Math.floor(g.i / cols);
                mountBand(g, g.items, Math.max(0, line - rowsBehind()) * cols,
                    Math.min(g.items.length, (line + GRID_START) * cols));
            }
            fitPills(g);
            var i = g.i;
            g.inner.style.transition = "none";
            focusGrid(i);
            void g.inner.offsetHeight;
            g.inner.style.transition = "";
        }
        TV.onLayout = TV.onLayout || [];
        TV.onLayout.push(function () {
            spotAt = 0; rowPad = -1;
            if (page) page._stripTops = null;
            if (grid) relayoutGrid(grid);
        });
        /* See All's pictures: the lines on screen and a couple around them load; lines far away give theirs back (1.5.0.4
           kept every picture of a 264-title walk) */
        function artWindow(g, line, to) {
            var cols = gridCols(g), lo = Math.max(0, (line - 2) * cols), hi = Math.min(g.cards.length, to * cols);
            g.held = g.held || [];
            for (var k = lo; k < hi; k++) { var c = g.cards[k]; if (c && c._art && !c._loaded) { c._loaded = true; c._art(); g.held.push(c); } }
            /* only the cards holding a picture are looked at (1.5.0.14 walked all 1,000 cards of a long grid at every
               move: 1.5.0.12 audit A2); a card's place is its _wgridIdx (refill keeps it right) */
            var keepLo = (line - 8) * cols, keepHi = (to + 6) * cols, still = [];
            for (var r = 0; r < g.held.length; r++) {
                var h = g.held[r], ix = h._wgridIdx;
                if (!h._loaded) continue;
                if (g.cards[ix] !== h || ix < keepLo || ix >= keepHi) TV.card.release(h); else still.push(h);
            }
            g.held = still;
        }
        function lastLine(g) { return Math.max(0, Math.floor((g.items.length - 1) / gridCols(g))); }
        function colW(g) {
            if (g && g._colW) return g._colW;
            if (g.cards.length > g.first + 1 && g.cards[g.first + 1].offsetTop === g.cards[g.first].offsetTop) {
                var w = g.cards[g.first + 1].offsetLeft - g.cards[g.first].offsetLeft;
                if (w > 0) { g._colW = w; return w; }
            }
            return 240;
        }
        /* the focus on a cover of the grid, the grid left where the finger put it (focusGrid moves it) */
        function touchFocus(g, i) {
            if (grid !== g || !g.cards.length) return;
            clearGridWave(g);
            i = TV.clamp(i, 0, Math.min(g.items.length, g.cards.length) - 1);
            if (g.inPills) { g.inPills = false; drawPills(g); }
            if (g.cards[g.i]) g.cards[g.i].classList.remove("is-focused");
            g.i = i;
            TV.card.glow(g.cards[i]);
            g.cards[i].classList.add("is-focused");
            var it = g.items[i];
            if (it) gridInfo(g, it);
        }
        function addCards(g, limit) {
            var cap = Math.min(g.items.length, limit || Math.max(g.cards.length, GRID_START * gridCols(g)));
            if (cap > g.cards.length) {
                var frag = document.createDocumentFragment();
                for (var k = g.cards.length; k < cap; k++) {
                    var c = TV.card.poster(g.items[k]);
                    c._wgridIdx = k;
                    g.cards.push(c);
                    frag.appendChild(c);
                }
                g.inner.appendChild(frag);
            }
            g.el.querySelector(".wgrid__n").textContent = g.items.length + " titles" + (g.done && g.cards.length >= g.items.length ? "" : " · more as you scroll down");
        }
        function focusGrid(i) {
            var g = grid;
            if (!g || !g.items.length) return;
            clearGridWave(g);
            var cols = gridCols(g);
            i = TV.clamp(i, 0, g.items.length - 1);
            gridAhead(g, Math.floor(i / cols));
            if (!g.cards.length) return;
            i = TV.clamp(i, 0, g.cards.length - 1);
            if (g.cards[g.i]) g.cards[g.i].classList.remove("is-focused");
            g.i = i;
            if (!g.inPills) { TV.card.glow(g.cards[i]); g.cards[i].classList.add("is-focused"); }
            if (!g.step && g.cards.length > g.first + cols) {
                g.step = g.cards[g.first + cols].offsetTop - g.cards[g.first].offsetTop;
                if (g.first) g.inner.style.paddingTop = (g.first / cols * g.step) + "px";
            }
            var line = Math.floor(i / cols), step = g.step || 440;
            g.inner.style.transform = "translate3d(0, " + (-line * step) + "px, 0)";   // the focused line at the top, under its description
            /* a finger's next sideways drag starts from the cover in focus now, wherever the focus came from (a title
               found since that moved it, a filter, the order, the remote). 1.5.0.12 kept the old column: after a Top
               Rated insert the first swipe was spent (1.5.0.12 audit R2). Not under a moving finger: it owns the line. */
            if (!TV.touchMoving) { g.tline = line; g.col = i % cols; }
            var it = g.items[i];
            if (it) gridInfo(g, it);
            artWindow(g, line, line + 4);
            // near the end: the next page of the row's lists
            if (!g.done && g.cards.length >= g.items.length && line >= Math.floor((g.cards.length - 1) / cols) - 2) more(g);
        }
        function more(g) {
            if (g.asking) return;
            g.asking = true;
            cfg.more(g.row.def).then(function (added) {
                g.asking = false;
                if (grid !== g) return;
                if (!added) { g.done = true; addCards(g); return; }
                return gridUpdate(g);
            }, function () { g.asking = false; });
        }
        /* The grid's titles found since: added at its end (the focus stays where it is) */
        function gridUpdate(g) {
            if (!g || !g.row.def || !cfg.items) return Promise.resolve();
            return cfg.items(g.row.def).then(function (list) {
                if (grid !== g) return;
                var have = {}, n0 = g.src.length, fixed = 0;
                g.src.forEach(function (x, i) { have[x.id] = i + 1; });
                (list || []).forEach(function (x) {
                    var at = have[x.id];
                    if (!at) { have[x.id] = g.src.length + 1; g.src.push(x); g.sigs[x.id] = gridSig(x); return; }
                    // a title already here, corrected (its name, year, rating or picture): the new item takes its place
                    // (1.5.0.15 audit F5: See All kept the old name, and the old rating in Top Rated)
                    // compared with the title as the grid last took it (g.sigs), not the object: a feed that corrects
                    // the same object in place looked unchanged (1.5.0.18 audit M1)
                    var o = g.src[at - 1], sig = gridSig(x);
                    if (!o.plot && x.plot) o.plot = x.plot;
                    if (!o._plot && x._plot) o._plot = x._plot;
                    if (g.infoOf === o && !g.inPills && g.infoSig !== headerSig(o)) gridInfo(g, o);
                    if ((g.sigs[x.id] || gridSig(o)) !== sig) { g.src[at - 1] = x; g.sigs[x.id] = sig; fixed++; }
                });
                if (g.src.length === n0 && !fixed) return;
                if (g.row) g.row.all = g.src.slice();
                g.pending = true;
                applyUpdate(g);
                warmGridRatings(g, false);
            });
        }
        var gridSoon = TV.debounce(function () { if (grid) gridUpdate(grid); }, 1500);
        function openGridDetail(g, it) {
            var opts = { onClose: function () {
                if (grid !== g || g.inPills || g.items[g.i] !== it) return;
                var box = g.info, slot = box._slots && box._slots[box._cur];
                // Detail may have populated the provider plot or the metadata cache.
                if (!slot || !slot._pEl.textContent) gridInfo(g, it, true);
            } };
            if (it && it._unmatched) { openUnmatchedPrompt(it, opts); return; }
            TV.detail.open(it, opts);
        }
        function closeGrid() {
            if (!grid) return;
            clearTimeout(grid.pendT);
            clearTimeout(grid.info._mTimer);
            stopPlotScroll(grid.info);
            TV.card.releaseAll(grid.held || []);
            grid.held = [];
            if (grid.el.parentNode) grid.el.parentNode.removeChild(grid.el);
            grid = null;
            TV.popNav(gridScreen);
            if (visible && listChanged) render();
            if (visible) paint(true);
        }
        function pillOk(g) {
            var p = g.pills[g.p], cur = g.items[g.i];
            var resetTop = false;
            if (p.k === "all") g.f = { top: g.f.top };
            else if (p.k === "movie" || p.k === "series") g.f.kind = g.f.kind === p.k ? "" : p.k;
            else if (p.k === "year") g.f.year = !g.f.year;
            else if (p.k === "4k") g.f.k4 = !g.f.k4;
            else if (p.k === "sort") {
                g.f.top = !g.f.top;
                resetTop = true;
                if (g.row && g.row.title) TV.setPref(TV.profileKey("seeAllSort_" + g.row.title), g.f.top);
            }
            drawPills(g);
            refill(g, resetTop ? null : (cur && cur.id));
            if (g.cards[g.i]) g.cards[g.i].classList.remove("is-focused");
            if (p.k === "sort" && g.f.top) warmGridRatings(g, true);
        }
        var gridScreen = {
            key: function (code) {
                var K = TV.KEY, g = grid;
                if (TV.isBack(code)) { closeGrid(); return; }
                if (!g) return;
                if (g.inPills) {
                    if (code === K.LEFT || code === K.RIGHT) {
                        var q = g.p + (code === K.LEFT ? -1 : 1);
                        if (q < 0 || q >= g.pills.length) { TV.sound.edge(); return; }
                        g.p = q; TV.sound.tick(); drawPills(g); return;
                    }
                    if (code === K.DOWN) { if (!g.cards.length) { TV.sound.edge(); return; } g.inPills = false; TV.sound.tick(); drawPills(g); focusGrid(g.i); return; }
                    if (code === K.UP) TV.sound.edge();
                    return;
                }
                var cols = gridCols(g);
                var d = code === K.LEFT ? -1 : code === K.RIGHT ? 1 : code === K.UP ? -cols : code === K.DOWN ? cols : 0;
                if (!d) return;
                if (code === K.UP && g.i < cols) { g.inPills = true; TV.sound.tick(); if (g.cards[g.i]) g.cards[g.i].classList.remove("is-focused"); drawPills(g); return; }
                var n = g.i + d;
                if (code === K.DOWN && n >= g.items.length && Math.floor(g.i / cols) < Math.floor((g.items.length - 1) / cols)) n = g.items.length - 1;
                if (n < 0 || n >= g.items.length) { TV.sound.edge(); return; }
                TV.sound.tick();
                focusGrid(n);
            },
            ok: function () {
                var g = grid;
                if (!g) return;
                if (g.inPills) { pillOk(g); return; }
                var it = g.items[g.i];
                if (it) openGridDetail(g, it);
            },
            longOk: function () { var g = grid, it = g && !g.inPills && g.items[g.i]; if (it) TV.titleMenu(it, function () {}, {}); }
        };

        /* ---------- VOD Diagnostics ----------
           The checks at your addons (under way, found, not found, no IMDb id, failed: asked again in 10 minutes), each
           row's titles shown against the ones TMDB listed, and OK: everything checked and asked of TMDB again. */
        var lastRows = [], diag = null;
        function diagCard() {
            var c = el("div", "card card--wide");
            c.innerHTML = "<div class='card__art' style='display:flex;flex-direction:column;align-items:center;justify-content:center;background:rgba(255,255,255,0.08);border-radius:14px'>" +
                "<div style='font-size:32px;font-weight:700'>VOD Diagnostics</div><div style='font-size:22px;opacity:0.7;margin-top:10px'>What is checked, what is left out</div></div>";
            return c;
        }
        function triggerRecheck() {
            var now = Date.now(), last = TV.load("vodLastRecheck", 0);
            if (last <= now && now - last < 60000) { TV.toast("Please wait a minute before checking again"); return; }
            TV.save("vodLastRecheck", now);
            if (TV.stremio && TV.stremio.clearHas) TV.stremio.clearHas();
            if (cfg.refresh) cfg.refresh(changed);
            dirty = true;
            TV.toast("Checking every title again");
            closeDiag();
            render();
        }
        function fmtRemain(ms) {
            var s = Math.max(1, Math.ceil(ms / 1000));
            return s >= 60 ? Math.floor(s / 60) + "m " + (s % 60) + "s" : s + "s";
        }
        function drawDiag() {
            if (!diag || !diag.body) return;
            var S2 = TV.stremio, acc = S2 && S2.account ? S2.account() : null, st = S2 && S2.hasStats ? S2.hasStats() : null, h = [];
            if (!TV.meta || !TV.meta.enabled || !TV.meta.enabled()) {
                h.push("<div style='font-size:24px;color:#ffd60a;margin-bottom:14px'>No TMDB API key set in Settings.</div>");
            }
            if (!acc) {
                h.push("<div style='font-size:26px;margin-bottom:18px'>No Stremio account or Debrid key set: only your playlists' titles show.</div>");
            } else {
                if (TV.isWifi && !TV.isWifi()) h.push("<div style='font-size:24px;color:#ffd60a;margin-bottom:14px'>Paused on mobile data (resumes on Wi-Fi).</div>");
                else if (TV.player && TV.player.isBuffering && TV.player.isBuffering()) h.push("<div style='font-size:24px;color:#ffd60a;margin-bottom:14px'>Paused while video is buffering.</div>");
                var holds = (TV.vodBudget && TV.vodBudget.activeHolds ? TV.vodBudget.activeHolds() : []).slice();
                if (st && st.nativeHoldMs > 0) holds.push({ host: st.nativeHoldHost || "On-Device Scrapers", ms: st.nativeHoldMs });
                if (holds.length) {
                    h.push("<div style='font-size:23px;color:#ff9f0a;margin-bottom:14px'>Cooling down: " +
                        holds.map(function (x) { return esc(x.host) + " (" + fmtRemain(x.ms) + ")"; }).join(" · ") + "</div>");
                }
                if (st) {
                    var checkLbl = (st.native && !st.streamAddons) ? "Checks" : "Checks at your addons";
                    h.push("<div style='font-size:26px;line-height:1.6'>" + checkLbl + ": <b>" + st.running + "</b> under way, <b>" + st.queue + "</b> waiting" +
                        (st.timeouts ? " · <b>" + st.timeouts + "</b> timed out" : "") + "</div>");
                    h.push("<div style='font-size:26px;line-height:1.6;margin-bottom:10px'>Known: <b>" + st.yes + "</b> playable · <b>" + st.no + "</b> no good stream · <b>" +
                        st.noImdb + "</b> no IMDb id found · <b>" + st.failed + "</b> did not answer</div>");
                    var sourcesList = (st.addons || []).slice();
                    if (st.native) {
                        var natName = "On-Device Scrapers" + (st.nativeProviders && st.nativeProviders.length ? " (" + st.nativeProviders.join(" + ") + ")" : "");
                        sourcesList.push(natName);
                    }
                    if (!st.native && !st.streamAddons) {
                        h.push("<div style='font-size:22px;color:#ff9f0a;margin-bottom:16px'>Stremio is linked, but no video stream addons were found.</div>");
                    } else if (sourcesList.length || (st.down && st.down.length)) {
                        var infoBits = [];
                        if (sourcesList.length) infoBits.push("Probing: " + sourcesList.map(esc).join(", "));
                        if (st.down && st.down.length) infoBits.push("<span style='color:#ff9f0a'>Paused (failing): " + st.down.map(esc).join(", ") + "</span>");
                        h.push("<div style='font-size:20px;color:rgba(255,255,255,0.65);margin-bottom:18px'>" + infoBits.join(" · ") + "</div>");
                    }
                }
            }
            h.push("<div style='font-size:24px;color:rgba(255,255,255,0.6);margin-bottom:8px'>Each row: titles shown / unique TMDB titles</div><div style='columns:2;column-gap:60px;font-size:23px;line-height:1.55'>");
            lastRows.forEach(function (r) { if (r.listed !== undefined) h.push("<div>" + esc(r.title) + ": <b>" + (r.all || r.items || []).length + "</b> / " + r.listed + "</div>"); });
            h.push("</div>");
            var dh = h.join("");
            if (diag.body._h !== dh) { diag.body._h = dh; diag.body.innerHTML = dh; }     // drawn again only when a number changed
        }
        var diagRefreshing = false;
        function refreshDiagRows() {
            if (!diag || diagRefreshing || !cfg.data) return;
            diagRefreshing = true;
            cfg.data(true).then(function (d) {
                diagRefreshing = false;
                if (!diag) return;
                if (d && d.rows) lastRows = d.rows;
                drawDiag();
            }, function () { diagRefreshing = false; });
        }
        function openDiag() {
            diag = { el: el("div", "wdiag") };
            diag.el.style.cssText = "position:absolute;left:0;top:0;width:1920px;height:1080px;box-sizing:border-box;padding:70px 96px;z-index:35;background:#06070b;color:#fff;overflow-y:auto;";
            diag.el.addEventListener("click", function (ev) { ev.stopPropagation(); });
            var top = el("div", "wdiag__top");
            top.style.cssText = "display:flex;align-items:center;justify-content:space-between;margin-bottom:24px;";
            var title = el("div", "", "VOD Diagnostics");
            title.style.cssText = "font-size:44px;font-weight:700;";
            var xBtn = el("div", "wdiag__close", "✕");
            xBtn.setAttribute("role", "button");
            xBtn.setAttribute("aria-label", "Close");
            xBtn.style.cssText = "width:56px;height:56px;border-radius:28px;background:rgba(255,255,255,0.14);color:#fff;font-size:28px;display:flex;align-items:center;justify-content:center;cursor:pointer;";
            xBtn.addEventListener("click", function (ev) { ev.stopPropagation(); closeDiag(); });
            top.appendChild(title);
            top.appendChild(xBtn);
            diag.body = el("div", "wdiag__body");
            var actions = el("div", "wdiag__actions");
            actions.style.cssText = "margin-top:30px;display:flex;align-items:center;flex-wrap:wrap;gap:18px;";
            /* Its buttons are the app's own (.btn) on a TV.Nav, as in every other dialog: ◀ ▶ move between them, ▲ ▼
               scroll the page, OK acts on the one with the focus, which starts on Close (nothing that acts at once
               looks chosen already); a phone shows none focused. */
            var tiles = [], acts = [];
            function addBtn(cls, label, run) {
                var b = el("div", "btn " + cls, esc(label));
                b.setAttribute("role", "button");
                b.addEventListener("click", function (ev) { ev.stopPropagation(); run(); });
                actions.appendChild(b);
                tiles.push(b); acts.push(run);
                return b;
            }
            addBtn("wdiag__recheck", "Check everything again", triggerRecheck);
            if (TV.ANDROID && global.APLAndroid && global.APLAndroid.exportVodLog) {
                addBtn("wdiag__export", "Export Log", function () {
                    try {
                        var isMob = !!(document.body && document.body.classList.contains("is-mobile"));
                        var raw = global.APLAndroid.exportVodLog(isMob);
                        var res = JSON.parse(raw || "{}");
                        if (res && res.ok) TV.toast("Log saved: " + res.path + " (" + Math.round((res.bytes || 0) / 1024) + " KB)", true);
                        else TV.toast((res && res.error) || "Could not export log");
                    } catch (e) { TV.toast("Could not export log"); }
                });
            }
            addBtn("wdiag__close", "Close", closeDiag);
            diag.el.appendChild(top);
            diag.el.appendChild(diag.body);
            diag.el.appendChild(actions);
            root.appendChild(diag.el);
            drawDiag();
            refreshDiagRows();
            var diagTicks = 0;
            diag.timer = setInterval(function () {
                drawDiag();
                if (++diagTicks % 3 === 0) refreshDiagRows();
            }, 1000);
            var d0 = diag;
            d0.nav = new TV.Nav({
                onSelect: function (i) { if (acts[i]) acts[i](); },
                onBack: closeDiag,
                onKey: function (code) {
                    var K = TV.KEY;
                    if (code !== K.UP && code !== K.DOWN) return false;
                    var max = d0.el.scrollHeight - d0.el.clientHeight, y = d0.el.scrollTop + (code === K.UP ? -240 : 240);
                    if (y < 0 && d0.el.scrollTop <= 0 || y > max && d0.el.scrollTop >= max) TV.sound.edge();
                    else { d0.el.scrollTop = Math.max(0, Math.min(max, y)); TV.sound.tick(); }
                    return true;
                }
            });
            d0.nav.setTiles(tiles, tiles.length - 1);
            if (TV.touchOn && TV.touchOn()) d0.nav.blur();
            TV.pushNav(d0.nav);
        }
        function closeDiag() {
            if (!diag) return;
            var d0 = diag;
            clearInterval(d0.timer);
            if (d0.el.parentNode) d0.el.parentNode.removeChild(d0.el);
            diag = null;
            if (d0.nav) TV.popNav(d0.nav);
            if (visible) { if (dirty) render(); else paint(true); }
        }

        /* ---------- redrawn when the data changes ---------- */
        var changed = TV.vodTimer(function () { dirty = true; if (visible && TV.topNav() === TV.shell.screen) render(); }, 220);
        // ignore data.js's own Home-tab list rebuilds ("genre", "trend", "top", "virtual") triggered every 5 s by stremio.js onHas:
        // redrawing the whole VOD DOM every few seconds wipes out poster images mid-load and makes the focused card flicker
        var SKIP_EVT = { genre: 1, trend: 1, top: 1, virtual: 1 };
        D.onChange(function (what) {
            if (what === "resume") { lastSig = ""; dirty = true; }
            if (what === "mylist") {
                // This event covers both Detail and the long-press menu. Back can beat the 220 ms timer.
                listChanged = dirty = true;
                if (grid && grid.row.myList && cfg.myListItems) {
                    var g = grid, cur = g.items[g.i], oldIndex = g.i;
                    g.src = cfg.myListItems();
                    syncPills(g);
                    var remaining = filtered(g);
                    var keep = cur && D.inMyList(cur.id) ? cur : remaining[Math.min(oldIndex, remaining.length - 1)];
                    refill(g, keep && keep.id);
                }
                if (visible && !grid && TV.topNav() === TV.shell.screen) render();
            } else if (!SKIP_EVT[what]) changed();
        });
        // Reuse the existing guide. Home never starts a per-channel lookup.
        function refreshChannels() {
            if (!visible || grid || !strips.length) return;
            strips.forEach(function (s) {
                if (s.items[0] && s.items[0].channel) s.cards.forEach(function (c) { if (c && c._update) c._update(); });
            });
            var it = zone >= 0 && strips[zone] && strips[zone].current();
            if (!glide && it && it.channel && info) {
                var n = TV.epg.now(it.channel);
                if (info._program !== (n && n.cur && n.cur[0])) { infoOf = null; showInfo(it); }
            }
        }
        if (cfg.id === "home" && TV.epg && TV.epg.onUpdate) TV.epg.onUpdate(refreshChannels);
        var homeCfgSub = false;
        function bindHomeConfig() {
            if (!homeCfgSub && TV.homeConfig && TV.homeConfig.onChange) {
                homeCfgSub = true;
                TV.homeConfig.onChange(function () {
                    zone = -1;
                    heroIndex = 0;
                    featured = []; heroSig = "";
                    if (page) page._touchScrollY = 0;
                    lastSig = "";
                    dirty = true;
                    if (visible) changed();
                });
            }
        }
        bindHomeConfig();
        /* New titles found (or gone): redraw promptly when on the Hero, or only after a calm 15 s pause while browsing rows
           so posters finish loading and the focused card never flickers during background probing */
        var lastKey = 0, lastBrowsingRender = 0;
        document.addEventListener("visibilitychange", function () {
            if (!visible) return;
            if (document.hidden) {
                clearTimeout(preloadTimer); preloadTimer = null;
                clearTimeout(artRowTimer); artRowTimer = null;
                return;
            }
            if (dirty) settle();
            artRowsSoon();
        });
        var initialPaint = true;
        var firstResults = TV.vodTimer(function () {
            if (dirty && visible && (zone < 0 || Date.now() - lastKey > 8000) && TV.topNav() === TV.shell.screen) render();
            else settle();
        }, 160);
        var settle = TV.vodTimer(function () {
            if (!dirty || !visible || TV.topNav() !== TV.shell.screen) return;
            var browsing = zone >= 0 && TV.shell.focusOn() === "view";
            if (browsing && Date.now() - lastKey < 8000) { settle(); return; }
            var st = TV.stremio && TV.stremio.hasStats ? TV.stremio.hasStats() : null;
            if (browsing && st && (st.running || st.queue) && strips.length && Date.now() - lastBrowsingRender < 15000) { settle(); return; }
            lastBrowsingRender = Date.now();
            render();
        }, 2200);
        return {
            changed: changed,
            tasteChanged: function () { dirty = true; lastSig = ""; heroDay = 0; changed(); },
            inGrid: function () { return !!grid; },
            probed: function () {
                dirty = true;
                if (initialPaint) { initialPaint = false; firstResults(); }
                else settle();
                gridSoon();
            },
            show: function () { if (!page) build(); bindHomeConfig(); visible = true; if (heroDay !== TV.taste.day()) dirty = true; if (featured.length) rotate(); if (TV.shell && TV.shell.focusOn && TV.shell.focusOn() !== "view" && !(page && page._touchScrollY > 0)) zone = -1; if (dirty || !strips.length) render(); paint(); },
            hide: function () {
                lastSpot = { zone: zone, y: page && typeof page._touchScrollY === "number" ? page._touchScrollY : 0 };
                clearTimeout(neighborTimer); clearTimeout(artRowTimer); artRowTimer = null;
                clearTimeout(preloadTimer); preloadTimer = null;
                finishGlide(); endLanding();
                if (info) { clearTimeout(info._mTimer); info._afterSwipe = null; infoOf = null; }
                stopPlotScroll(info); closeGrid(); closeDiag(); visible = false; clearInterval(heroTimer); document.body.classList.remove("in-rows");
            },
            /* The phone's Home button (touch.js): from another tab, back to the tile you were on; on this tab
               already, up to the top. */
            homeTap: function (already) {
                if (!page) return;
                var hadOverlay = !!grid || !!diag;
                closeGrid(); closeDiag();
                var mobile = document.body && document.body.classList.contains("is-mobile");
                if (already && hadOverlay) { paint(true); return; }        // See All / Diagnostics closed: the tile again
                if (already) {
                    zone = featured.length ? -1 : 0;
                    page._touchScrollY = 0;
                    if (mobile) document.body.classList.remove("is-scrolled");
                    paint(true);
                    return;
                }
                if (lastSpot) {
                    zone = Math.min(lastSpot.zone, strips.length - 1);
                    if (zone < 0 && !featured.length) zone = 0;
                    page._touchScrollY = lastSpot.y || 0;
                    if (zone >= 0 && strips[zone] && !page._touchScrollY && document.body.classList.contains("is-touch")) {
                        // the tile's row back under the plot, as the remote would have left it
                        page._touchScrollY = Math.max(0, rowTop(strips[zone]) - spotY());
                    }
                }
                if (mobile) document.body.classList.toggle("is-scrolled", (page._touchScrollY || 0) > 40);
                paint(true);
            },
            enter: function () { paint(true); },
            blur: function () { finishGlide(); if (zone >= 0 && strips[zone] && strips[zone].holdHoriz) strips[zone].holdHoriz(0); if (featured.length && !(page && page._touchScrollY > 0)) { zone = -1; } paint(false); if (dirty && visible) settle(); },
            holdVert: holdVert,
            holdHoriz: function (dir) {
                if (zone >= 0 && strips[zone] && strips[zone].holdHoriz) return strips[zone].holdHoriz(dir);
                return false;
            },
            key: function (code) {
                var K = TV.KEY;
                lastKey = Date.now();
                endLanding();
                if (!strips.length && !heroNav) {
                    if (!emptyNav) return false;
                    if (code === K.UP) return false;
                    if (code === K.LEFT || code === K.RIGHT) { emptyNav.move(code === K.LEFT ? "left" : "right"); return true; }
                    return false;
                }
                if (code === K.UP) {
                    if (zone >= 0 && strips[zone] && strips[zone].holdHoriz) strips[zone].holdHoriz(0);
                    if (zone === -1) return false;
                    if (zone === 0 && !featured.length) return false;
                    zone--;
                    TV.sound.tick();
                    paint(true);
                    return true;
                }
                if (code === K.DOWN) {
                    if (zone >= 0 && strips[zone] && strips[zone].holdHoriz) strips[zone].holdHoriz(0);
                    if (zone < strips.length - 1) {
                        zone++;
                        TV.sound.tick();
                        paint(true);
                    } else TV.sound.edge();
                    return true;
                }
                if (code === K.LEFT || code === K.RIGHT) {
                    var d = code === K.LEFT ? -1 : 1;
                    if (zone === -1) {
                        if (heroNav) heroNav.move(d < 0 ? "left" : "right");
                        return true;
                    }
                    // the end of a Home row stays there (its last tile is See All): only See All grids wrap to the next line
                    if (!strips[zone].move(d)) TV.sound.edge();
                    return true;
                }
                return false;
            },
            ok: function () {
                if (!strips.length && !heroNav && emptyNav) { emptyNav.ok(); return; }
                if (zone === -1) {
                    if (heroNav) heroNav.ok();
                    return;
                }
                if (strips[zone]) { if (strips[zone].flushTapQueue) strips[zone].flushTapQueue(); activate(strips[zone].current()); }
            },
            canHold: function () { var c = zone >= 0 && strips[zone] && strips[zone].current(); return !!c && !c.seeAll && !c.diag && !c.channel; },
            longOk: function () {
                var it = strips[zone] && strips[zone].current();
                if (it && !it.seeAll && !it.diag && !it.channel) TV.titleMenu(it.item || it, function () { dirty = true; if (visible) render(); }, { continueRow: !!it.item && !it.newEp });
            },
            refresh: function () { if (cfg.refresh) cfg.refresh(changed); }
        };
    };
})(window);
