/* ============================================================
   touch.js: native Netflix / Prime Video style touch layer for
   Android phones and tablets.
   - 1:1 free-form horizontal carousel dragging + momentum glide
   - 1:1 free-form vertical page/list scrolling + momentum glide
   - Instant direct tap on tabs, cards, settings rows, buttons, OSD
   - Never switches top tabs on horizontal swipe
   - Activates only on touch/click events; zero impact on TV D-pad
   Strict ES5 only.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV;
    if (!TV || !TV.KEY) return;
    var K = TV.KEY;

    function sendKey(code) {
        var s = TV.topNav();
        if (!s || !s.key) return;
        TV.keyAt = Date.now();
        s.key(code, { keyCode: code, preventDefault: function () {}, stopPropagation: function () {} });
    }

    function sendOk() {
        var s = TV.topNav();
        if (!s) return;
        TV.keyAt = Date.now();
        if (TV.sound && TV.sound.select) TV.sound.select();
        if (s.ok) s.ok();
        else if (s.key) s.key(K.ENTER);
    }

    function sendLongOk() {
        var s = TV.topNav();
        if (!s || !s.longOk) return false;
        TV.keyAt = Date.now();
        if (TV.sound && TV.sound.select) TV.sound.select();
        s.longOk();
        return true;
    }

    /* A tab from the touch bars (top tabs, bottom bar, side drawer). Home: from another tab, back to the tile you
       were on; on Home already, up to the top (js/vodview.js homeTap). */
    function goTab(id) {
        if (!TV.shell || !TV.shell.go) return;
        if (TV.views && TV.views[id]) {
            if (TV.person && TV.person.isOpen()) TV.person.close();
            if (TV.detail && TV.detail.isOpen()) TV.detail.dismiss();
        }
        var hv = TV.views && TV.views.home;
        if (id === "home" && hv && hv.homeTap) {
            var already = !!(TV.shell.current && TV.shell.current() === "home");
            TV.shell.go("home", true);
            if (TV.shell.current && TV.shell.current() === "home") hv.homeTap(already);
            return;
        }
        TV.shell.go(id, true);
    }

    function matches(el, sel) {
        var fn = el && (el.matches || el.msMatchesSelector || el.webkitMatchesSelector);
        return fn ? fn.call(el, sel) : false;
    }

    function closest(el, sel) {
        while (el && el.nodeType === 1) {
            if (matches(el, sel)) return el;
            el = el.parentNode;
        }
        return null;
    }

    function indexOf(list, item) {
        for (var i = 0; i < list.length; i++) {
            if (list[i] === item) return i;
        }
        return -1;
    }

    function activeRoot() {
        var ids = ["menu", "alert", "osd", "person", "match", "detail", "sfav", "sheet", "mvui"];
        for (var i = 0; i < ids.length; i++) {
            var el = TV.$(ids[i]);
            if (el && (el.classList.contains("is-open") || el.classList.contains("is-on"))) return el;
        }
        // the page's own overlays (VOD Diagnostics, See All): a tap outside them does nothing on the page below
        var ov = document.querySelector(".view.is-on .wdiag") || document.querySelector(".view.is-on .wgrid");
        if (ov) return ov;
        return document.querySelector(".view.is-on") || document.body;
    }

    /* A page's own overlay is on top (See All, VOD Diagnostics) and nothing above it */
    function pageOverlay() {
        var r = activeRoot();
        return !!r && (matches(r, ".wgrid") || matches(r, ".wdiag"));
    }

    function ensureViewFocus() {
        if (TV.shell && TV.topNav() === TV.shell.screen && TV.shell.focusOn() === "tabs") {
            TV.shell.toView();
        }
    }

    function readTranslate(el, axis) {
        if (!el) return 0;
        var tr = el.style && el.style.transform;
        if (!tr && global.getComputedStyle) {
            try { tr = global.getComputedStyle(el).transform; } catch (e) { tr = ""; }
        }
        if (!tr || tr === "none") return 0;
        var m3 = tr.match(/translate3d\(\s*([-\d.]+)px\s*,\s*([-\d.]+)px/);
        if (m3) return axis === "x" ? -parseFloat(m3[1]) : -parseFloat(m3[2]);
        if (axis === "x") {
            var mx = tr.match(/translateX\(\s*([-\d.]+)px/);
            if (mx) return -parseFloat(mx[1]);
        } else {
            var my = tr.match(/translateY\(\s*([-\d.]+)px/);
            if (my) return -parseFloat(my[1]);
        }
        var mat = tr.match(/matrix\(([^)]+)\)/);
        if (mat) {
            var parts = mat[1].split(",");
            if (parts.length >= 6) return axis === "x" ? -parseFloat(parts[4]) : -parseFloat(parts[5]);
        }
        return 0;
    }

    /* ---------- Free-form horizontal & vertical scrollers ---------- */
    function findHScroller(target) {
        var row = closest(target, ".row");
        if (row && row._strip) {
            var homePage = closest(row, ".home");
            var activated = false;
            var st = row._strip;
            return {
                el: st.strip,
                strip: st,
                get: function () { return typeof st.dragPos === "number" ? st.dragPos : (st.scroll || 0); },
                set: function (x) {
                    if (!activated && homePage && homePage._vodActivateRow) {
                        activated = true;
                        homePage._vodActivateRow(st);
                    }
                    return st.setScrollPx(x);
                },
                // Home rows come to rest with a card exactly in the focus, then the row moves up under the plot
                snap: st.walkEnd ? function (x) { return st.snapPx(x); } : null,
                done: homePage && homePage._vodSettleRow ? function () { homePage._vodSettleRow(st); } : null
            };
        }
        // See All on a phone: a sideways drag walks the focus along the line at the top (js/vodview.js)
        var gin = closest(target, ".vod__gridin");
        if (gin && gin._vodHDrag && gin._vodSnapOn && gin._vodSnapOn()) return gin._vodHDrag;
        var lc = closest(target, ".lv__cards, .lv__cardin");
        var hl = lc && (matches(lc, ".lv__cardin") ? lc : lc.querySelector(".lv__cardin"));
        if (hl && hl._hlist) {
            return {
                el: hl,
                get: function () { return hl._hlist.scroll || 0; },
                set: function (x) { return hl._hlist.setScrollPx(x); }
            };
        }
        var gr = closest(target, ".guide__rows, .guide__ruler");
        if (gr) {
            var gRows = matches(gr, ".guide__rows") ? gr : (gr.parentNode && gr.parentNode.querySelector(".guide__rows"));
            if (gRows && gRows._guideHScroll) return gRows._guideHScroll;
        }
        var box = closest(target, ".detail__eps, .detail__cast, .detail__seasons, .vod__chips, .lv__chips");
        if (!box) return null;
        var inner = matches(box, ".detail__seasons") ? box : box.querySelector(".detail__epstrip, .detail__caststrip, .vod__chipstrip, .lv__chipstrip");
        if (!inner) return null;
        var cachedMax = Math.max(0, (inner.scrollWidth || 0) - (box.clientWidth || 720) + 120);
        return {
            el: inner,
            get: function () { return Math.max(0, readTranslate(inner, "x")); },
            set: function (x) {
                x = Math.max(0, Math.min(cachedMax, x));
                inner.style.transform = "translate3d(" + (-x).toFixed(1) + "px, 0, 0)";
                return x;
            }
        };
    }

    function findVScroller(target, scope) {
        // Native-scrollable popup / menu lists (.menu__list, .osd__poplist, .mdrawer, .mlive__list): let browser scroll natively at 120fps
        if (closest(target, ".menu__list, .osd__poplist, .mdrawer, .mlive__list, .mlive__cats, .set2__cats")) return null;
        var vlClip = closest(target, ".osd__listclip, .tvlive__cats, .tvlive__chans, .vodsplit__cats");
        if (vlClip) {
            if (vlClip.classList.contains("is-moving-cat")) return null;
            var vlIn = vlClip.firstChild;
            if (vlIn && vlIn._vlist) {
                return {
                    el: vlIn,
                    get: function () { return vlIn._vlist.scroll || 0; },
                    set: function (y) { return vlIn._vlist.setScrollPx(y); }
                };
            }
        }
        var sel = ".sheet__list, .home, .detail__in, .vod__gridin, .search__in, .guide__rows, .sports, .match__scroll, .person__in";
        var el = closest(target, sel);
        if (!el && scope) el = scope.querySelector(sel);
        if (!el) return null;
        if (el._guideScroll) return el._guideScroll;
        if (el._grid) {
            return {
                el: el,
                get: function () { return el._grid.scroll || 0; },
                set: function (y) {
                    var res = el._grid.setScrollPx(y);
                    if (document.body && document.body.classList.contains("is-mobile")) document.body.classList.toggle("is-scrolled", res > 40);
                    return res;
                }
            };
        }
        var wrap = el.parentNode;
        var vh = (wrap && wrap.clientHeight) ? wrap.clientHeight : 1080;
        var sh = el.scrollHeight || el.offsetHeight || 0;
        var vMax = Math.max(0, sh - vh + 140);
        if (el._vodMaxY) vMax = Math.max(vMax, el._vodMaxY());     // Home on a phone: the last row can come up under the plot
        var togglesScrolled = !!(document.body && document.body.classList.contains("is-mobile") && matches(el, ".home, .vod__gridin, .search__in"));
        var lastScrolled = null;
        return {
            el: el,
            snap: el._vodSnapY && el._vodSnapOn && el._vodSnapOn() ? el._vodSnapY : null,
            stops: el._vodStops && el._vodSnapOn && el._vodSnapOn() ? el._vodStops : null,
            get: function () { return Math.max(0, readTranslate(el, "y")); },
            set: function (y) {
                y = Math.max(0, Math.min(vMax, y));
                el.style.transform = "translate3d(0, " + (-y).toFixed(1) + "px, 0)";
                if (typeof el._touchScrollY === "number") el._touchScrollY = y;
                if (el._vodOnTouchScrollY) el._vodOnTouchScrollY(y);
                if (togglesScrolled) {
                    var scOn = y > 40;
                    if (scOn !== lastScrolled) { lastScrolled = scOn; document.body.classList.toggle("is-scrolled", scOn); }
                }
                return y;
            }
        };
    }

    /* Phones: Back on a page scrolled down goes to its top first (js/app.js). False: the page is at its top already,
       or on its way there. */
    var toTop = false;
    TV.touchTop = function () {
        if (!document.body || !document.body.classList.contains("is-mobile") || !TV.shell) return false;
        var view = TV.$("v-" + TV.shell.current());
        if (!view || (toTop && inertiaRaf)) return false;
        var lists = view.querySelectorAll(".home, .vod__gridin, .search__in, .guide__rows, .sports, .sheet__list, .tvlive__chans, .mlive__list, .mlive__cats");
        for (var i = 0; i < lists.length; i++) {
            var el = lists[i];
            if (!el.getClientRects().length) continue;
            if (matches(el, ".mlive__list, .mlive__cats")) {        // these scroll by themselves
                if (el.scrollTop <= 40) continue;
                el.scrollTop = 0;
                return true;
            }
            var sc = findVScroller(el, null), pos = sc ? sc.get() : 0;
            // a Home without the big picture rests with its first row under the plot, a little down the page
            var stops = sc && sc.stops ? sc.stops() : null, rest = stops && stops.length ? stops[0] : 0;
            if (pos <= rest + 40) continue;
            stopInertia();
            // from far down, only the last screens are travelled
            var far = rest + 3 * (document.documentElement.clientHeight || 1080);
            if (pos > far) { sc.set(far); pos = far; }
            sc.stops = null;
            sc.snap = function () { return rest; };
            var v = TV.views && TV.views[TV.shell.current()];
            sc.done = function () { toTop = false; if (stops && v && v.homeTap) v.homeTap(true); };
            toTop = true;
            setMoving(true);
            glideTo(sc, pos, 0, pos);
            return true;
        }
        return false;
    };

    /* ---------- Draggable touch seekbar for fullscreen VOD playback ---------- */
    var seekTrack = null, seekRect = null, seekLastX = 0;
    function clearSeekRect() { seekRect = null; }
    function readSeekRect(track) {
        if (!track || (track.isConnected === false) || !track.getBoundingClientRect) return null;
        var r = track.getBoundingClientRect();
        return (r && r.width > 0) ? r : null;
    }
    function findSeekTrack(target, clientX, clientY) {
        var osdEl = TV.$("osd");
        if (!osdEl || !osdEl.classList.contains("is-on") || !osdEl.classList.contains("is-shown") || !osdEl.classList.contains("osd--vod")) return null;
        var tr = closest(target, ".osd__track, .osd__seek .bar, .osd__seek");
        if (tr && matches(tr, ".osd__seek")) tr = tr.querySelector(".bar") || tr;
        if (!tr && closest(target, ".osd__bar")) {
            var cand = osdEl.querySelector(".osd__seek .bar, .osd__track");
            if (cand && cand.getBoundingClientRect) {
                var r = cand.getBoundingClientRect();
                if (clientX >= r.left - 30 && clientX <= r.right + 30 && Math.abs(clientY - (r.top + r.height / 2)) <= 44) tr = cand;
            }
        }
        return tr;
    }
    function updateSeekVisual(track, clientX, forceMeasure) {
        seekLastX = clientX;
        if (forceMeasure || !seekRect || seekRect.width <= 0 || !track || track.isConnected === false) {
            seekRect = readSeekRect(track);
        }
        if (seekRect && seekRect.width > 0) TV.osd.previewTouchSeek(TV.clamp((clientX - seekRect.left) / seekRect.width, 0, 1));
    }

    var touchStartX = 0, touchStartY = 0, touchLastX = 0, touchLastY = 0, touchLastT = 0;
    var touchAxis = "", touchTracking = false, touchDragged = false, lastDragAt = 0;
    var activeScroller = null, scrollerPos = 0, scrollerStart = 0, velocity = 0, inertiaRaf = 0;
    var dragRaf = 0, dragPending = false, dragTargetPos = 0;
    var longPressTimer = null, longPressFired = false, longPressTarget = null;
    var vlcGesture = "", vlcVal = 0.7, vlcBright = 0.7, vlcVol = 0.6, vlcHud = null, vlcDim = null, vlcTimer = null;
    var swipeSeekChain = 0, swipeSeekDir = 0, swipeSeekEndAt = 0, swipeSeekSpeed = 0, swipeSeekFast = false, swipeSeekPendingTap = false;

    function readVlcLevel(kind) {
        if (kind === "bright") {
            if (global.APLAndroid && global.APLAndroid.getBrightness) {
                try {
                    var b = global.APLAndroid.getBrightness();
                    if (typeof b === "number" && !isNaN(b) && b >= 0) {
                        vlcBright = Math.max(0, Math.min(1, b));
                        return vlcBright;
                    }
                } catch (e) {}
            }
            return vlcBright;
        }
        if (global.APLAndroid && global.APLAndroid.getVolume) {
            try {
                var v = global.APLAndroid.getVolume();
                if (typeof v === "number" && !isNaN(v) && v >= 0) {
                    vlcVol = Math.max(0, Math.min(1, v));
                    return vlcVol;
                }
            } catch (e) {}
        }
        return vlcVol;
    }

    function ensureVlcHud() {
        if (!vlcHud && document.body) {
            vlcHud = document.createElement("div");
            vlcHud.className = "vlc__hud";
            document.body.appendChild(vlcHud);
            vlcDim = document.createElement("div");
            vlcDim.className = "vlc__dim";
            document.body.appendChild(vlcDim);
        }
    }
    function vlcIconSvg(kind, pct) {
        if (kind === "bright") {
            return "<svg viewBox='0 0 24 24' width='28' height='28' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'>" +
                "<circle cx='12' cy='12' r='4'/>" +
                "<path d='M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41'/></svg>";
        }
        if (pct === 0) {
            return "<svg viewBox='0 0 24 24' width='28' height='28' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'>" +
                "<polygon points='11 5 6 9 2 9 2 15 6 15 11 19 11 5'/>" +
                "<line x1='22' y1='9' x2='16' y2='15'/><line x1='16' y1='9' x2='22' y2='15'/></svg>";
        }
        return "<svg viewBox='0 0 24 24' width='28' height='28' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'>" +
            "<polygon points='11 5 6 9 2 9 2 15 6 15 11 19 11 5'/>" +
            "<path d='M15.54 8.46a5 5 0 0 1 0 7.07'/>" +
            (pct > 50 ? "<path d='M19.07 4.93a10 10 0 0 1 0 14.14'/>" : "") + "</svg>";
    }
    function showVlcHud(kind, val) {
        ensureVlcHud();
        if (!vlcHud) return;
        var pct = Math.round(Math.max(0, Math.min(1, val)) * 100);
        vlcHud.innerHTML = "<div class='vlc__icon'>" + vlcIconSvg(kind, pct) + "</div>" +
            "<div class='vlc__bar'><i style='width:" + pct + "%'></i></div>" +
            "<div class='vlc__pct'>" + pct + "%</div>";
        vlcHud.classList.add("is-on");
        clearTimeout(vlcTimer);
        vlcTimer = setTimeout(function () { if (vlcHud) vlcHud.classList.remove("is-on"); }, 900);
    }
    function applyVlcGesture(kind, val) {
        val = Math.max(0, Math.min(1, val));
        vlcVal = val;
        if (kind === "bright") {
            vlcBright = val;
            try { if (TV.setPref) TV.setPref("playerBrightness", Math.max(0.01, val)); } catch (e) {}
            if (global.APLAndroid && global.APLAndroid.setBrightness) {
                try { global.APLAndroid.setBrightness(Math.max(0.01, val)); } catch (e) {}
                if (vlcDim) vlcDim.style.opacity = "0";
            } else {
                ensureVlcHud();
                if (vlcDim) vlcDim.style.opacity = ((1 - val) * 0.75).toFixed(2);
            }
        } else if (kind === "vol") {
            vlcVol = val;
            if (global.APLAndroid && global.APLAndroid.setVolume) {
                try { global.APLAndroid.setVolume(val); } catch (e) {}
            }
        }
        showVlcHud(kind, val);
    }

    function cancelLongPress() {
        if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
        longPressTarget = null;
    }

    function focusHoldTarget(target) {
        var scope = activeRoot();
        var card = closest(target, ".card, .lcard, .ep, .pcard, .crow, .lrow");
        if (!card || !scope.contains(card)) return false;
        ensureViewFocus();
        if (matches(card, ".crow, .lrow")) {
            var vIn = card.parentNode;
            if (vIn && vIn._vlist && typeof card._idx === "number") {
                vIn._vlist.focus(card._idx);
                return true;
            }
            stepGridOrRect(scope, card);
            return true;
        }
        var grid = closest(card, ".vod__gridin");
        if (grid) {
            moveVerticallyToContainer(scope, grid);
            if (grid._grid && typeof card._idx === "number") { grid._grid.focus(card._idx); return true; }
            stepGridOrRect(grid, card);
            return true;
        }
        var liveList = closest(card, ".lv__cardin");
        if (liveList) {
            if (liveList._hlist && typeof card._idx === "number") {
                if (TV.live && TV.live.focusCard) TV.live.focusCard(card._idx);
                else liveList._hlist.focus(card._idx);
                return true;
            }
            moveVerticallyToContainer(scope, liveList);
            stepGridOrRect(liveList, card);
            return true;
        }
        var stripRoot = closest(card, ".row, .detail__eps, .detail__caststrip");
        if (stripRoot) {
            moveVerticallyToContainer(scope, stripRoot);
            if (stripRoot._strip && typeof card._idx === "number") { stripRoot._strip.focus(card._idx); return true; }
            stepToInList(stripRoot.querySelectorAll(".card, .lcard, .ep, .pcard"), card, K.LEFT, K.RIGHT);
            return true;
        }
        return false;
    }

    function cancelDragRaf() {
        if (dragRaf) {
            if (global.cancelAnimationFrame) global.cancelAnimationFrame(dragRaf);
            dragRaf = 0;
        }
        dragPending = false;
    }
    function flushDragNow() {
        if (dragRaf) {
            if (global.cancelAnimationFrame) global.cancelAnimationFrame(dragRaf);
            dragRaf = 0;
        }
        if (dragPending && activeScroller) {
            dragPending = false;
            scrollerPos = activeScroller.set(dragTargetPos);
        } else {
            dragPending = false;
        }
    }
    function scheduleDrag(pos) {
        dragTargetPos = pos;
        dragPending = true;
        if (!global.requestAnimationFrame) { flushDragNow(); return; }
        if (!dragRaf) {
            dragRaf = global.requestAnimationFrame(function () {
                dragRaf = 0;
                if (!dragPending || !activeScroller) { dragPending = false; return; }
                dragPending = false;
                scrollerPos = activeScroller.set(dragTargetPos);
            });
        }
    }
    function stopInertia() {
        cancelDragRaf();
        if (inertiaRaf) {
            if (global.cancelAnimationFrame) global.cancelAnimationFrame(inertiaRaf);
            inertiaRaf = 0;
        }
        if (activeScroller && activeScroller.el) {
            activeScroller.el.classList.remove("is-touch-drag");
        }
    }

    /* Moving: from a drag's first step until its glide comes to rest. The page's own heavy work (a title's plot,
       the focused cover's glow) waits for the rest: TV.onSettle hooks run then (js/vodview.js). */
    TV.onSettle = TV.onSettle || [];
    function setMoving(on) {
        on = !!on;
        if (!!TV.touchMoving === on) return;
        TV.touchMoving = on;
        if (document.body) document.body.classList.toggle("is-touch-moving", on);
        if (!on) for (var i = 0; i < TV.onSettle.length; i++) { try { TV.onSettle[i](); } catch (e) {} }
    }

    function nearestStop(stops, x) {
        var best = stops[0], d = 1e9;
        for (var i = 0; i < stops.length; i++) { var di = Math.abs(stops[i] - x); if (di < d) { d = di; best = stops[i]; } }
        return best;
    }
    /* Where a page of lines (Home's rows, See All's lines) comes to rest. A slow swipe: one line on from where it
       started (or back where it was, for a nudge). A fling: as far as its speed carries, slowing down, and at least
       one line on; always exactly on a line. */
    function pickStop(stops, start, pos, vel) {
        var base = nearestStop(stops, start), i = stops.indexOf(base), dir = pos > start ? 1 : -1;
        var next = stops[Math.max(0, Math.min(stops.length - 1, i + dir))];
        if (Math.abs(vel) > 0.6) {
            var far = nearestStop(stops, pos + vel * 320);
            return dir > 0 ? Math.max(far, next) : Math.min(far, next);
        }
        if (Math.abs(pos - start) < 28) return base;
        return Math.abs(pos - start) > Math.abs(next - start) * 1.3 ? nearestStop(stops, pos) : next;
    }

    /* A scroller with snap(pos) or stops() (Home on a phone: rows and the page; See All) glides to its resting
       place, leaving the finger at the speed the finger had and easing out to a stop: one smooth movement */
    function glideTo(scroller, pos, vel, start) {
        var stops = scroller.stops ? scroller.stops() : null;
        var target = stops && stops.length ? pickStop(stops, start, pos, vel) : scroller.snap(pos + vel * 260);
        var dist = target - pos;
        function finish() {
            inertiaRaf = 0;
            if (scroller.el) scroller.el.classList.remove("is-touch-drag");
            if (scroller.done) scroller.done();
            setMoving(false);
        }
        if (Math.abs(dist) < 0.5) { scroller.set(target); finish(); return; }
        var v = Math.abs(vel), fast = v > 0.6;
        // Apple-style quartic ease-out starts at 4 * dist / duration: matches finger release speed then coasts gently
        var dur = v > 0.05 ? 4 * Math.abs(dist) / v : 520;
        // Shorten only the coast into the selected tile. Keep finger tracking and the snap target.
        dur = 0.9 * Math.max(fast ? 520 : 420, Math.min(fast ? 1150 : 640, dur));
        var t0 = 0;
        if (scroller.el) scroller.el.classList.add("is-touch-drag");
        function frame(ts) {
            if (!t0) t0 = ts;
            var k = Math.min(1, (ts - t0) / dur), e = 1 - Math.pow(1 - k, 4);
            scroller.set(pos + dist * e);
            if (k < 1) { inertiaRaf = global.requestAnimationFrame(frame); return; }
            finish();
        }
        inertiaRaf = global.requestAnimationFrame(frame);
    }

    function startInertia(scroller, pos, vel, start) {
        if (scroller && (scroller.snap || scroller.stops) && global.requestAnimationFrame) { glideTo(scroller, pos, vel, start); return; }
        if (!scroller || Math.abs(vel) < 0.25 || !global.requestAnimationFrame) {
            if (scroller && scroller.el) scroller.el.classList.remove("is-touch-drag");
            setMoving(false);
            return;
        }
        var cur = pos, v = vel, lastTs = 0;
        if (scroller.el) scroller.el.classList.add("is-touch-drag");
        function frame(ts) {
            if (!lastTs) lastTs = ts;
            var dt = Math.min(34, Math.max(8, ts - lastTs));
            lastTs = ts;
            var next = scroller.set(cur + v * dt);
            if (Math.abs(next - cur) < 0.2 || Math.abs(v) < 0.06) {
                inertiaRaf = 0;
                if (scroller.el) scroller.el.classList.remove("is-touch-drag");
                setMoving(false);
                return;
            }
            cur = next;
            v *= Math.pow(0.955, dt / 16);
            inertiaRaf = global.requestAnimationFrame(frame);
        }
        inertiaRaf = global.requestAnimationFrame(frame);
    }

    function markTouch() {
        if (document.body && !document.body.classList.contains("is-touch")) {
            document.body.classList.add("is-touch");
        }
    }

    document.addEventListener("touchstart", function (e) {
        markTouch();
        TV.keyAt = Date.now();
        if (TV.saver && TV.saver.isOn && TV.saver.isOn() && TV.saver.wake) { TV.saver.wake(); }
        stopInertia();
        if (seekTrack) endTouch(true);
        if (!e.touches || e.touches.length !== 1) {
            touchTracking = false;
            cancelLongPress();
            if (TV.osd && TV.osd.swipeSeeking && TV.osd.swipeSeeking()) TV.osd.swipeSeekEnd(true);
            swipeSeekPendingTap = false;
            return;
        }
        // a text field: the phone's own touch (cursor, selection, long press to paste), none of the page's gestures
        if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || closest(e.target, ".tbar"))) {
            touchTracking = false;
            cancelLongPress();
            return;
        }
        if (closest(e.target, ".tvlive__cats.is-moving-cat, .vodsplit__cats.is-moving-cat")) {
            touchTracking = false;
            return;
        }
        var t = e.touches[0];
        swipeSeekPendingTap = !!(TV.osd && TV.osd.swipeSeeking && TV.osd.swipeSeeking());
        if (swipeSeekPendingTap && TV.osd.swipeSeekPauseCommit) TV.osd.swipeSeekPauseCommit();
        var st = swipeSeekPendingTap ? null : findSeekTrack(e.target, t.clientX, t.clientY);
        if (st) {
            seekTrack = st;
            clearSeekRect();
            updateSeekVisual(st, t.clientX, true);
            touchTracking = true;
            touchDragged = false;
            return;
        }
        touchStartX = touchLastX = t.clientX;
        touchStartY = touchLastY = t.clientY;
        touchLastT = Date.now();
        touchAxis = "";
        touchDragged = false;
        activeScroller = null;
        vlcGesture = "";
        velocity = 0;
        touchTracking = true;
        cancelLongPress();
        longPressFired = false;
        var holdEl = closest(e.target, ".card, .lcard, .ep, .pcard, .crow, .lrow");
        if (holdEl) {
            longPressTarget = holdEl;
            longPressTimer = setTimeout(function () {
                longPressTimer = null;
                if (!touchTracking || touchDragged || !longPressTarget) return;
                var tgt = longPressTarget;
                longPressTarget = null;
                if (focusHoldTarget(tgt) && sendLongOk()) {
                    longPressFired = true;
                    touchDragged = true;
                    touchTracking = false;
                    lastDragAt = Date.now();
                }
            }, 500);
        } else {
            var osdEl = TV.$("osd");
            var canHoldOsd = !!(TV.osd && TV.osd.isOpen && TV.osd.isOpen() &&
                !(TV.osd.swipeSeeking && TV.osd.swipeSeeking()) &&
                !(TV.pip && TV.pip.active && TV.pip.active()) &&
                osdEl && osdEl.classList.contains("is-on") && !osdEl.classList.contains("has-list") &&
                osdEl.contains(e.target) &&
                !(osdEl.classList.contains("is-shown") && closest(e.target, ".osd__bar")) &&
                !closest(e.target, ".osd__pop.is-on, .osd__nextcard.is-on, .osd__skippill.is-on, .osd__bufpill.is-on, .osd__err.is-on, .osd__rate.is-on, .mback"));
            if (canHoldOsd) {
                longPressTarget = osdEl;
                longPressTimer = setTimeout(function () {
                    longPressTimer = null;
                    if (!touchTracking || touchDragged || !longPressTarget) return;
                    longPressTarget = null;
                    var s = TV.topNav();
                    if (s && s.longOk && (!s.canHold || s.canHold()) && sendLongOk()) {
                        longPressFired = true;
                        touchDragged = true;
                        touchTracking = false;
                        lastDragAt = Date.now();
                    }
                }, 500);
            }
        }
    }, false);

    document.addEventListener("touchmove", function (e) {
        if (!touchTracking || !e.touches || e.touches.length !== 1) return;
        // VOD Diagnostics scrolls by itself (the page under it stays where it is)
        if (closest(e.target, ".wdiag")) { cancelLongPress(); touchDragged = true; lastDragAt = Date.now(); return; }
        var t = e.touches[0];
        if (seekTrack) {
            if (e.cancelable) e.preventDefault();
            updateSeekVisual(seekTrack, t.clientX);
            touchDragged = true;
            lastDragAt = Date.now();
            TV.keyAt = lastDragAt;
            return;
        }
        var x = t.clientX, y = t.clientY;
        var isFs = !!(document.body && document.body.classList.contains("is-fullscreen"));
        var inNative = isFs
            ? !!closest(e.target, ".menu__list, .osd__poplist")
            : !!closest(e.target, ".menu__list, .osd__poplist, .mdrawer, .mlive__list, .mlive__cats, .set2__cats");
        if (!inNative && e.cancelable) e.preventDefault();
        if (!touchAxis) {
            var tdx = x - touchStartX, tdy = y - touchStartY;
            var adx = Math.abs(tdx), ady = Math.abs(tdy);
            var osdEl = TV.$("osd");
            var menuOpen = !!(TV.$("menu") && TV.$("menu").classList.contains("is-open"));
            var alertOpen = !!(TV.$("alert") && TV.$("alert").classList.contains("is-open"));
            var osdFs = isFs && !menuOpen && !alertOpen && osdEl && osdEl.classList.contains("is-on") && !osdEl.classList.contains("has-list") && osdEl.contains(e.target);
            var inOsdUi = osdFs && !swipeSeekPendingTap && ((osdEl.classList.contains("is-shown") && closest(e.target, ".osd__bar")) || closest(e.target, ".osd__pop.is-on, .osd__nextcard.is-on, .osd__err.is-on, .osd__rate.is-on"));
            if (osdFs && !inOsdUi) {
                var dist = Math.sqrt(tdx * tdx + tdy * tdy);
                if (dist < 16) return;
                cancelLongPress();
                var isVodOsd = osdEl.classList.contains("osd--vod");
                if (isVodOsd && adx > ady * 1.45 && TV.osd && TV.osd.swipeSeekStart) {
                    var wasChaining = swipeSeekPendingTap || (Date.now() - swipeSeekEndAt < 900);
                    var dir = tdx > 0 ? 1 : -1;
                    if (TV.osd.swipeSeekStart()) {
                        if (wasChaining && dir === swipeSeekDir && swipeSeekFast) {
                            swipeSeekChain = Math.min(4, swipeSeekChain + 1);
                        } else if (!wasChaining || dir !== swipeSeekDir) {
                            swipeSeekChain = 0;
                        }
                        swipeSeekDir = dir;
                        swipeSeekSpeed = 0;
                        swipeSeekFast = false;
                        swipeSeekPendingTap = false;
                        touchAxis = "vlc-seek";
                        touchDragged = true;
                        touchLastX = x; touchLastY = y; touchLastT = Date.now(); lastDragAt = touchLastT;
                        return;
                    }
                }
                if (ady > adx * 1.6 && !swipeSeekPendingTap && !(TV.osd && TV.osd.swipeSeeking && TV.osd.swipeSeeking())) {
                    var vw = (document.documentElement && document.documentElement.clientWidth) || 1280;
                    if (touchStartX < vw * 0.35) {
                        vlcGesture = "bright";
                        vlcVal = readVlcLevel("bright");
                        touchAxis = "vlc";
                        touchDragged = true;
                        touchLastX = x; touchLastY = y; touchLastT = Date.now(); lastDragAt = touchLastT;
                        showVlcHud(vlcGesture, vlcVal);
                        return;
                    } else if (touchStartX > vw * 0.65) {
                        vlcGesture = "vol";
                        vlcVal = readVlcLevel("vol");
                        touchAxis = "vlc";
                        touchDragged = true;
                        touchLastX = x; touchLastY = y; touchLastT = Date.now(); lastDragAt = touchLastT;
                        showVlcHud(vlcGesture, vlcVal);
                        return;
                    }
                    touchAxis = "none";
                    touchDragged = true;
                    return;
                }
                // Diagonal / ambiguous travel: wait slightly longer before giving up so brightness/volume never mis-fires
                if (dist < 32) return;
                touchAxis = "none";
                touchDragged = true;
                return;
            }
            if (adx < 6 && ady < 6) return;
            cancelLongPress();
            var scope = activeRoot();
            if (adx > ady) {
                activeScroller = findHScroller(e.target);
                touchAxis = activeScroller ? "x" : "none";
            } else {
                activeScroller = findVScroller(e.target, scope);
                touchAxis = activeScroller ? "y" : "none";
            }
            if (!activeScroller) {
                touchDragged = true;
                return;
            }
            touchDragged = true;
            lastDragAt = Date.now();
            scrollerPos = scrollerStart = dragTargetPos = activeScroller.get();
            dragPending = false;
            if (activeScroller.el) activeScroller.el.classList.add("is-touch-drag");
            setMoving(true);
        }
        if (touchAxis === "vlc-seek") {
            var nowS = Date.now(), dtS = Math.max(8, nowS - touchLastT);
            var dxS = x - touchLastX;
            touchLastX = x; touchLastY = y; touchLastT = nowS; lastDragAt = nowS;
            if (dxS !== 0 && TV.osd && TV.osd.swipeSeekMove) {
                var vwS = (document.documentElement && document.documentElement.clientWidth) || 1280;
                var frac = dxS / vwS;
                var instSpeed = Math.abs(frac) / (dtS / 1000);
                swipeSeekSpeed = swipeSeekSpeed ? (swipeSeekSpeed * 0.65 + instSpeed * 0.35) : instSpeed;
                if (swipeSeekSpeed >= 0.75) swipeSeekFast = true;
                var curDir = dxS > 0 ? 1 : -1;
                if (curDir !== swipeSeekDir) {
                    swipeSeekDir = curDir;
                    swipeSeekChain = 0;
                    swipeSeekFast = false;
                }
                // Slow drag (<=0.12 screens/s): always 40 s/screen (~10-40s fine control, even after fast flicks)
                // Fast swipe (~1.5 screens/s): ~500-540 s/screen (~5-9 min)
                // Chained fast swipes in same direction escalate fast travel: 1x -> 1.75x -> 2.75x -> 4x -> 5.5x
                var tSp = Math.max(0, Math.min(1, (swipeSeekSpeed - 0.12) / 1.48));
                var chainMult = swipeSeekChain <= 0 ? 1 : (swipeSeekChain === 1 ? 1.75 : swipeSeekChain === 2 ? 2.75 : swipeSeekChain === 3 ? 4.0 : 5.5);
                var secPerScreen = 40 + 500 * Math.pow(tSp, 1.35) * chainMult;
                TV.osd.swipeSeekMove(frac * secPerScreen);
            }
            return;
        }
        if (touchAxis === "vlc" && vlcGesture) {
            var vh1 = (document.documentElement && document.documentElement.clientHeight) || 720;
            var dyVlc = touchLastY - y;
            touchLastX = x; touchLastY = y; touchLastT = Date.now(); lastDragAt = touchLastT;
            if (dyVlc !== 0) {
                applyVlcGesture(vlcGesture, vlcVal + dyVlc / Math.max(240, vh1 * 0.65));
            }
            return;
        }
        if (!activeScroller) return;
        var now = Date.now(), dt = Math.max(4, now - touchLastT);
        var delta = touchAxis === "x" ? (touchLastX - x) : (touchLastY - y);
        var nextPos = (dragPending ? dragTargetPos : scrollerPos) + delta;
        scheduleDrag(nextPos);
        velocity = velocity * 0.4 + (delta / dt) * 0.6;
        touchLastX = x;
        touchLastY = y;
        touchLastT = now;
        lastDragAt = now;
    }, { passive: false });

    function endTouch(cancelled) {
        cancelLongPress();
        var wasSwipeSeek = touchAxis === "vlc-seek";
        var wasPendingTap = swipeSeekPendingTap;
        swipeSeekPendingTap = false;
        vlcGesture = "";
        touchAxis = "";
        if (longPressFired) {
            longPressFired = false;
            lastDragAt = Date.now();
        }
        if (wasSwipeSeek) {
            touchTracking = false;
            cancelDragRaf();
            swipeSeekEndAt = Date.now();
            lastDragAt = swipeSeekEndAt;
            if (TV.osd && TV.osd.swipeSeekEnd) TV.osd.swipeSeekEnd(cancelled, swipeSeekFast ? 750 : 450);
            return;
        }
        if (wasPendingTap && TV.osd && TV.osd.swipeSeeking && TV.osd.swipeSeeking()) {
            touchTracking = false;
            cancelDragRaf();
            lastDragAt = Date.now();
            TV.osd.swipeSeekEnd(cancelled, 0);
            return;
        }
        if (!touchTracking) { cancelDragRaf(); return; }
        touchTracking = false;
        if (seekTrack) {
            cancelDragRaf();
            if (!cancelled) updateSeekVisual(seekTrack, seekLastX, true);
            seekTrack = null;
            clearSeekRect();
            lastDragAt = Date.now();
            TV.osd.endTouchSeek(cancelled);
            return;
        }
        if (touchDragged && activeScroller) {
            if (!cancelled) flushDragNow(); else cancelDragRaf();
            lastDragAt = Date.now();
            // a finger that stopped before letting go has no speed left
            var sc = activeScroller, pos = scrollerPos, vel = cancelled || Date.now() - touchLastT > 90 ? 0 : velocity;
            activeScroller = null;
            startInertia(sc, pos, vel, scrollerStart);
        } else {
            cancelDragRaf();
            if (activeScroller && activeScroller.el) activeScroller.el.classList.remove("is-touch-drag");
            activeScroller = null;
            if (!inertiaRaf) setMoving(false);
        }
    }
    document.addEventListener("touchend", function () { endTouch(false); }, false);
    document.addEventListener("touchcancel", function () { endTouch(true); }, false);
    document.addEventListener("visibilitychange", function () { if (document.hidden) { endTouch(true); stopInertia(); setMoving(false); } }, false);
    document.addEventListener("contextmenu", function (e) {
        // a long press in a text field opens Paste / Select all: only the page's own long press is held back
        var tg = e.target;
        if (tg && (tg.tagName === "INPUT" || tg.tagName === "TEXTAREA")) return;
        if (document.body && document.body.classList.contains("is-touch")) e.preventDefault();
    }, false);

    /* ---------- Direct tap & focus helpers ---------- */
    function stepToInList(list, targetEl, decKey, incKey) {
        var targetIdx = indexOf(list, targetEl);
        if (targetIdx < 0) return false;
        var curIdx = -1;
        for (var i = 0; i < list.length; i++) {
            if (list[i].classList.contains("is-focused")) { curIdx = i; break; }
        }
        if (curIdx < 0) return false;
        var diff = targetIdx - curIdx;
        var code = diff > 0 ? incKey : decKey;
        var steps = Math.abs(diff);
        for (var j = 0; j < steps; j++) sendKey(code);
        return true;
    }

    function moveVerticallyToContainer(scope, container) {
        for (var guard = 0; guard < 40; guard++) {
            if (container.querySelector(".is-focused")) return true;
            var cur = scope.querySelector(".is-focused");
            if (!cur) { sendKey(K.DOWN); continue; }
            var curRect = cur.getBoundingClientRect();
            var boxRect = container.getBoundingClientRect();
            sendKey((boxRect.top + boxRect.height / 2) >= (curRect.top + curRect.height / 2) ? K.DOWN : K.UP);
            if (scope.querySelector(".is-focused") === cur) break;
        }
        return !!container.querySelector(".is-focused");
    }

    function stepGridOrRect(scope, targetEl) {
        for (var guard = 0; guard < 35; guard++) {
            if (targetEl.classList.contains("is-focused")) return true;
            var cur = scope.querySelector(".is-focused");
            if (!cur) break;
            var dr, dc;
            if (cur.style && cur.style.top && targetEl.style && targetEl.style.top) {
                dr = parseInt(targetEl.style.top, 10) - parseInt(cur.style.top, 10);
                dc = parseInt(targetEl.style.left || "0", 10) - parseInt(cur.style.left || "0", 10);
            } else {
                var cr = cur.getBoundingClientRect();
                var tr = targetEl.getBoundingClientRect();
                dr = (tr.top + tr.height / 2) - (cr.top + cr.height / 2);
                dc = (tr.left + tr.width / 2) - (cr.left + cr.width / 2);
            }
            if (Math.abs(dr) > 20) sendKey(dr > 0 ? K.DOWN : K.UP);
            else if (Math.abs(dc) > 20) sendKey(dc > 0 ? K.RIGHT : K.LEFT);
            else break;
            if (scope.querySelector(".is-focused") === cur) break;
        }
        return targetEl.classList.contains("is-focused");
    }

    function handleOsdClick(e, target, osdEl) {
        var popEl = osdEl.querySelector(".osd__pop");
        var popItem = closest(target, ".osd__popitem");
        if (popEl && popEl.classList.contains("is-on")) {
            if (popItem) {
                if (popEl.classList.contains("is-tone")) {
                    var arrow = closest(target, ".tone-step");
                    TV.osd.toneAction(Number(popItem.getAttribute("data-i")), arrow ? Number(arrow.getAttribute("data-step")) : 0);
                    return;
                }
                stepToInList(popEl.querySelectorAll(".osd__popitem"), popItem, K.UP, K.DOWN);
                sendOk();
                return;
            }
            // a tap inside the menu but not on an item (its title, a section name): nothing
            if (popEl.contains(target)) return;
            // a tap anywhere else closes the menu, and does nothing more (never the button that opened it)
            if (TV.osd.touchOutside) TV.osd.touchOutside(); else sendKey(K.RETURN);
            return;
        }
        var crow = closest(target, ".crow");
        if (osdEl.classList.contains("has-list") && !crow && !closest(target, ".osd__list")) {
            if (TV.osd.touchOutside) TV.osd.touchOutside(); else sendKey(K.RETURN);
            return;
        }
        if (osdEl.classList.contains("has-list") && crow) {
            var vIn = crow.parentNode;
            if (vIn && vIn._vlist && typeof crow._idx === "number") {
                vIn._vlist.focus(crow._idx);
            } else {
                var listEl = osdEl.querySelector(".osd__list");
                if (listEl) stepGridOrRect(listEl, crow);
            }
            sendOk();
            return;
        }
        if (closest(target, ".osd__nextcard")) { sendOk(); return; }

        var pvBtn = closest(target, ".pv__btn");
        if (pvBtn && osdEl.classList.contains("is-shown")) {
            var iconBox = osdEl.querySelector(".pv__icons");
            if (iconBox && !iconBox.querySelector(".is-focused")) {
                if (osdEl.classList.contains("osd--vod")) {
                    if (osdEl.querySelector(".pv__tabs .is-focused")) sendKey(K.UP);
                    sendKey(K.UP);
                } else { sendKey(K.RIGHT); }
            }
            if (iconBox) stepToInList(iconBox.querySelectorAll(".pv__btn"), pvBtn, K.LEFT, K.RIGHT);
            sendOk();
            return;
        }

        var pvTab = closest(target, ".pv__tab");
        if (pvTab && osdEl.classList.contains("is-shown")) {
            var tabBox = osdEl.querySelector(".pv__tabs");
            if (tabBox && !tabBox.querySelector(".is-focused")) {
                if (osdEl.querySelector(".pv__icons .is-focused")) sendKey(K.DOWN);
                sendKey(K.DOWN);
            }
            if (tabBox) stepToInList(tabBox.querySelectorAll(".pv__tab"), pvTab, K.LEFT, K.RIGHT);
            sendOk();
            return;
        }

        var track = closest(target, ".osd__track, .osd__seek .bar, .osd__seek");
        if (track && matches(track, ".osd__seek")) track = track.querySelector(".bar") || track;
        if (!track && osdEl.classList.contains("osd--vod") && osdEl.classList.contains("is-shown") && closest(target, ".osd__bar")) {
            var candidate = osdEl.querySelector(".osd__seek .bar");
            if (candidate) {
                var cRect = candidate.getBoundingClientRect();
                if (e.clientX >= cRect.left - 20 && e.clientX <= cRect.right + 20 &&
                    Math.abs(e.clientY - (cRect.top + cRect.height / 2)) <= 32) {
                    track = candidate;
                }
            }
        }
        if (track && osdEl.classList.contains("is-shown") && TV.player && TV.player.duration) {
            var dur = TV.player.duration();
            if (dur > 0) {
                var rect = track.getBoundingClientRect();
                var ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / (rect.width || 1)));
                var sec = ratio * dur;
                if (TV.osd.seekTo) TV.osd.seekTo(sec);
                else if (TV.osd.voice && TV.osd.voice.seekTo) TV.osd.voice.seekTo(sec);
                else if (TV.player.seekTo) TV.player.seekTo(sec);
                return;
            }
        }
        // controls hidden: the tap only brings them up (the remote's INFO key would open Stream Info too)
        if (!osdEl.classList.contains("is-shown")) { if (TV.osd.touchShow) TV.osd.touchShow(); return; }
        // a tap on the picture, on no button: a button left selected (CC, Audio…) lets go and is never pressed;
        // with none, the tap plays / pauses as before
        if (TV.osd.touchOutside && TV.osd.touchOutside()) return;
        sendOk();
    }

    document.addEventListener("click", function (e) {
        if (Date.now() - lastDragAt < 280) {
            if (e.preventDefault) e.preventDefault();
            if (e.stopPropagation) e.stopPropagation();
            return;
        }
        var target = e.target;
        if (!target || target.nodeType !== 1) return;
        if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return;

        // 1. Top nav screen with direct TV.Nav tiles (menu, alert, setup, etc.)
        var topScreen = TV.topNav();
        if (topScreen && topScreen.tiles) {
            for (var n = target; n && n !== document; n = n.parentNode) {
                var tileIdx = topScreen.tiles.indexOf(n);
                if (tileIdx !== -1) {
                    if (e.stopPropagation) e.stopPropagation();
                    topScreen.focus(tileIdx);
                    sendOk();
                    return;
                }
            }
        }
        var menuEl = TV.$("menu");
        var alertEl = TV.$("alert");
        /* A tap outside an open menu or dialog closes it, unless that same tap just opened it (a button that opens
           a menu from its own click listener: the click reaches here next and closed it at once) */
        if (menuEl && menuEl.classList.contains("is-open")) {
            if (!closest(target, ".menu__panel") && Date.now() - (menuEl._openedAt || 0) > 350) sendKey(K.RETURN);
            return;
        }
        if (alertEl && alertEl.classList.contains("is-open")) {
            if (!closest(target, ".alert__box") && Date.now() - (alertEl._openedAt || 0) > 350) sendKey(K.RETURN);
            return;
        }

        // 2. OSD overlay (guard: only clicks originating inside #osd so opening Full Screen never triggers openList)
        var osdEl = TV.$("osd");
        if (TV.osd && TV.osd.isOpen && TV.osd.isOpen() && osdEl) {
            if (osdEl.contains(target)) handleOsdClick(e, target, osdEl);
            return;
        }

        // 3. Top bar tabs & standalone Update pill: direct tap switches tab immediately
        var tab = closest(target, ".tab, .top__update");
        if (tab && TV.shell && (topScreen === TV.shell.screen || pageOverlay())) {
            var topEl = TV.$("top");
            if (topEl && topEl.contains(tab)) {
                var tabId = tab.getAttribute("data-tab-id");
                if (tabId && TV.shell.go) {
                    if (TV.sound && TV.sound.select) TV.sound.select();
                    goTab(tabId);
                }
                return;
            }
        }

        var scope = activeRoot();

        // 4. Settings 2-pane category headers (.set2__cat), portrait back header (.set2__head) & rows (.srow)
        var scat = closest(target, ".set2__cat");
        if (scat && scope.contains(scat) && scat._catRun) {
            if (TV.sound && TV.sound.tick) TV.sound.tick();
            scat._catRun();
            return;
        }
        var shead = closest(target, ".set2__head");
        if (shead && scope.contains(shead) && shead._backRun && document.body && document.body.classList.contains("is-portrait")) {
            if (TV.sound && TV.sound.tick) TV.sound.tick();
            shead._backRun();
            return;
        }
        var srow = closest(target, ".srow, .setting");
        if (srow && scope.contains(srow)) {
            if (srow._srowRun) {
                ensureViewFocus();
                var slist = closest(srow, ".sheet__list");
                if (slist) {
                    var prev = slist.querySelector(".srow.is-focused");
                    if (prev) prev.classList.remove("is-focused");
                    srow.classList.add("is-focused");
                    if (slist._sNav && typeof srow._srowIdx === "number") slist._sNav.index = srow._srowIdx;
                    if (slist._sPage && typeof srow._srowIdx === "number") slist._sPage._index = srow._srowIdx;
                    if (slist._sDesc && slist._sRows && slist._sRows[srow._srowIdx]) {
                        slist._sDesc.textContent = slist._sRows[srow._srowIdx].desc || (slist._sPage && slist._sPage.desc) || "";
                    }
                }
                if (TV.sound && TV.sound.select) TV.sound.select();
                srow._srowRun();
                return;
            }
            ensureViewFocus();
            stepToInList(scope.querySelectorAll(".srow, .setting"), srow, K.UP, K.DOWN);
            sendOk();
            return;
        }

        // 5. Home / VOD Strip cards: direct open/play on tap (zero carousel jump!)
        var card = closest(target, ".card, .lcard, .ep, .pcard");
        if (card && scope.contains(card)) {
            var homePage = closest(card, ".home");
            if (card._vodItem && homePage && homePage._vodActivate) {
                var sRoot = closest(card, ".row");
                if (homePage._vodFocusCard && sRoot) homePage._vodFocusCard(sRoot, card);
                if (TV.sound && TV.sound.select) TV.sound.select();
                homePage._vodActivate(card._vodItem);
                return;
            }
            ensureViewFocus();
            var vodGrid = closest(card, ".vod__gridin");
            if (vodGrid) {
                if (vodGrid._wgridOpen && typeof card._wgridIdx === "number") {
                    vodGrid._wgridOpen(card._wgridIdx);
                    return;
                }
                if (!vodGrid.querySelector(".is-focused")) sendKey(K.DOWN);
                if (vodGrid._grid && typeof card._idx === "number") vodGrid._grid.focus(card._idx);
                else stepGridOrRect(vodGrid, card);
                sendOk();
                return;
            }
            var liveList = closest(card, ".lv__cardin");
            if (liveList) {
                if (liveList._hlist && typeof card._idx === "number") {
                    if (TV.live && TV.live.focusCard) TV.live.focusCard(card._idx);
                    else liveList._hlist.focus(card._idx);
                } else {
                    if (!liveList.querySelector(".is-focused")) sendKey(K.DOWN);
                    stepGridOrRect(liveList, card);
                }
                sendOk();
                return;
            }
            var stripRoot = closest(card, ".row, .detail__eps, .detail__caststrip");
            if (stripRoot) {
                moveVerticallyToContainer(scope, stripRoot);
                if (stripRoot._strip && typeof card._idx === "number") stripRoot._strip.focus(card._idx);
                else stepToInList(stripRoot.querySelectorAll(".card, .lcard, .ep, .pcard"), card, K.LEFT, K.RIGHT);
                sendOk();
                return;
            }
        }

        // 5b. A button of a page's own (Settings pages, the empty Home's buttons, the hero's…): the tapped one acts,
        // never the one that happened to have the focus (stepping to it with keys could miss and press that one)
        for (var nt = target; nt && nt !== document && nt.nodeType === 1; nt = nt.parentNode) {
            var tn = nt._tvNav;
            if (!tn || !scope.contains(nt)) continue;
            var ti = tn.tiles ? tn.tiles.indexOf(nt) : -1;
            if (ti < 0) continue;
            ensureViewFocus();
            tn.focus(ti);
            if (TV.sound && TV.sound.select) TV.sound.select();
            TV.keyAt = Date.now();
            tn.ok();
            return;
        }

        // 6. Channel rows (.crow / .lrow) & VOD Diagnostics
        var crowRow = closest(target, ".crow, .lrow");
        if (crowRow && scope.contains(crowRow)) {
            ensureViewFocus();
            stepGridOrRect(scope, crowRow);
            sendOk();
            return;
        }
        // VOD Diagnostics: only its own buttons act (their own listeners); a tap anywhere else never presses the
        // focused one (Check everything again)
        if (closest(target, ".wdiag") || matches(scope, ".wdiag")) return;

        // 7. On-screen keyboard keys
        var kbKey = closest(target, ".kb__key");
        if (kbKey && scope.contains(kbKey)) {
            ensureViewFocus();
            stepGridOrRect(scope, kbKey);
            sendOk();
            return;
        }

        // 8. Menu items / alert buttons
        var modalBtn = closest(target, ".menu__item, .alert__btn");
        if (modalBtn && scope.contains(modalBtn)) {
            if (modalBtn._menuNav && typeof modalBtn._menuIdx === "number") {
                modalBtn._menuNav.focus(modalBtn._menuIdx);
                modalBtn._menuNav.ok();
                return;
            }
            stepToInList(scope.querySelectorAll(".menu__item, .alert__btn"), modalBtn, K.UP, K.DOWN);
            sendOk();
            return;
        }

        // 9. Action buttons (.btn)
        var btn = closest(target, ".btn");
        if (btn && scope.contains(btn)) {
            ensureViewFocus();
            var btnGroup = btn.parentNode;
            if (btnGroup) {
                moveVerticallyToContainer(scope, btnGroup);
                stepGridOrRect(btnGroup, btn);
            }
            sendOk();
            return;
        }

        // 10. Category / season / filter chips (.chip) and See All pills (.wgrid__pills > div)
        var wgPill = closest(target, ".wgrid__pills > div");
        if (wgPill && scope.contains(wgPill)) {
            var pBox = wgPill.parentNode;
            if (pBox && pBox._pillTap) { pBox._pillTap(typeof wgPill._pillIdx === "number" ? wgPill._pillIdx : indexOf(pBox.querySelectorAll("div"), wgPill)); return; }
            if (pBox) {
                var pills = pBox.querySelectorAll("div");
                var pIdx = indexOf(pills, wgPill);
                if (pIdx >= 0) {
                    sendKey(K.UP);
                    for (var pi = 0; pi < pills.length; pi++) sendKey(K.LEFT);
                    for (var pj = 0; pj < pIdx; pj++) sendKey(K.RIGHT);
                    sendOk();
                }
            }
            return;
        }
        var chip = closest(target, ".chip");
        if (chip && scope.contains(chip)) {
            ensureViewFocus();
            var lvChips = closest(chip, ".lv__chips");
            if (lvChips && TV.live && TV.live.selectCat) {
                var lvIdx = indexOf(lvChips.querySelectorAll(".chip"), chip);
                if (lvIdx >= 0) { TV.live.selectCat(lvIdx); return; }
            }
            var chipBox = closest(chip, ".lv__chips, .vod__chips, .detail__seasons, .guide__cat") || chip.parentNode;
            if (chipBox) {
                if (!chipBox.querySelector(".is-focused")) {
                    var inGrid = scope.querySelector(".vod__gridin .is-focused");
                    if (inGrid) {
                        sendKey(K.RETURN);
                        if (!chipBox.querySelector(".is-focused")) sendKey(K.RETURN);
                    }
                    if (!chipBox.querySelector(".is-focused")) moveVerticallyToContainer(scope, chipBox);
                }
                stepToInList(chipBox.querySelectorAll(".chip"), chip, K.LEFT, K.RIGHT);
            }
            sendOk();
            return;
        }

        // 11. Search field tap
        var searchField = closest(target, ".search__field");
        if (searchField && scope.contains(searchField)) {
            ensureViewFocus();
            moveVerticallyToContainer(scope, searchField);
            sendOk();
        }
    }, false);

    /* ---------- Adaptive Mobile Viewport, Safe Areas & Portrait Chrome (Bottom Bar + Side Drawer) ---------- */
    var mTop = null, mBot = null, mDrawer = null, mScrim = null, mTitle = null, mProfile = null, mUpdate = null, mBack = null, backObs = null;
    var drawerOpen = false;
    var OVERLAY_IDS = ["detail", "person", "match", "sfav", "sheet"];
    function hasBackOverlay() {
        for (var i = 0; i < OVERLAY_IDS.length; i++) {
            var ov = TV.$(OVERLAY_IDS[i]);
            if (ov && (ov.classList.contains("is-open") || ov.classList.contains("is-on"))) return true;
        }
        return !!(document.querySelector && (document.querySelector(".view.is-on .wgrid") || document.querySelector(".view.is-on .wdiag")));
    }
    function syncBackBtn() {
        if (!mBack || !document.body || !document.body.classList.contains("is-ios")) return;
        var osdEl = TV.$("osd");
        var osdShown = !!(osdEl && osdEl.classList.contains("is-on") && osdEl.classList.contains("is-shown"));
        var menuOpen = !!((TV.$("menu") && TV.$("menu").classList.contains("is-open")) || (TV.$("alert") && TV.$("alert").classList.contains("is-open")));
        var show = !drawerOpen && !menuOpen && (osdShown || hasBackOverlay());
        mBack.classList.toggle("is-on", show);
    }
    function ensureBackBtn() {
        if (mBack || !document.body || !document.body.classList.contains("is-ios")) return;
        mBack = document.createElement("div");
        mBack.className = "mback";
        mBack.setAttribute("role", "button");
        mBack.setAttribute("aria-label", TV.t ? TV.t("Back") : "Back");
        mBack.innerHTML = "<svg viewBox='0 0 24 24' width='34' height='34' fill='none' stroke='currentColor' stroke-width='2.6' stroke-linecap='round' stroke-linejoin='round'><polyline points='15 18 9 12 15 6'/></svg>";
        mBack.addEventListener("click", function (ev) {
            ev.stopPropagation();
            if (TV.sound && TV.sound.back) TV.sound.back();
            if (!(TV.osd && TV.osd.touchBack && TV.osd.touchBack())) sendKey(K.RETURN);
            setTimeout(syncBackBtn, 60);
        });
        document.body.appendChild(mBack);
        if (global.MutationObserver && !backObs) {
            backObs = new MutationObserver(syncBackBtn);
            var obsIds = OVERLAY_IDS.concat(["osd", "menu", "alert"]);
            for (var i = 0; i < obsIds.length; i++) {
                var node = TV.$(obsIds[i]);
                if (node) backObs.observe(node, { attributes: true, attributeFilter: ["class"] });
            }
            var viewsEl = TV.$("views");
            if (viewsEl) backObs.observe(viewsEl, { childList: true, subtree: true });
        }
        syncBackBtn();
    }
    var ICON_MENU = "<svg viewBox='0 0 24 24' width='34' height='34' fill='none' stroke='currentColor' stroke-width='2.4' stroke-linecap='round'><line x1='4' y1='6' x2='20' y2='6'/><line x1='4' y1='12' x2='20' y2='12'/><line x1='4' y1='18' x2='20' y2='18'/></svg>";
    var ICON_CLOSE = "<svg viewBox='0 0 24 24' width='32' height='32' fill='none' stroke='currentColor' stroke-width='2.4' stroke-linecap='round'><line x1='6' y1='6' x2='18' y2='18'/><line x1='18' y1='6' x2='6' y2='18'/></svg>";
    var ICON_HOME = "<svg viewBox='0 0 24 24' width='30' height='30' fill='none' stroke='currentColor' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'><path d='M3 10.5L12 3l9 7.5'/><path d='M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5'/></svg>";
    var ICON_LIVE = "<svg viewBox='0 0 24 24' width='30' height='30' fill='none' stroke='currentColor' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'><rect x='2' y='6' width='20' height='14' rx='2.5'/><path d='M8 3l4 3 4-3'/></svg>";
    var ICON_FILM = "<svg viewBox='0 0 24 24' width='30' height='30' fill='none' stroke='currentColor' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'><rect x='3' y='4' width='18' height='16' rx='2'/><line x1='7' y1='4' x2='7' y2='20'/><line x1='17' y1='4' x2='17' y2='20'/></svg>";
    var ICON_SERIES = "<svg viewBox='0 0 24 24' width='30' height='30' fill='none' stroke='currentColor' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'><rect x='4' y='5' width='16' height='11' rx='2'/><path d='M8 20h8'/><path d='M12 16v4'/></svg>";
    var BOT_PRIMARY = [
        { id: "home", label: "Home", icon: ICON_HOME },
        { id: "live", label: "Live TV", icon: ICON_LIVE },
        { id: "movies", label: "Movies", icon: ICON_FILM },
        { id: "series", label: "Series", icon: ICON_SERIES }
    ];

    var drawerNav = {
        key: function (code) { if (TV.isBack && TV.isBack(code)) closeDrawer(); },
        ok: function () { closeDrawer(); }
    };
    function openDrawer() {
        if (drawerOpen || !mDrawer) return;
        drawerOpen = true;
        fillDrawer();
        mDrawer.classList.add("is-open");
        if (mScrim) mScrim.classList.add("is-open");
        if (TV.pushNav) TV.pushNav(drawerNav);
        syncBackBtn();
    }
    function closeDrawer() {
        if (!drawerOpen) return;
        drawerOpen = false;
        if (mDrawer) mDrawer.classList.remove("is-open");
        if (mScrim) mScrim.classList.remove("is-open");
        if (TV.popNav) TV.popNav(drawerNav);
        syncBackBtn();
    }

    function ensureMobileChrome() {
        if (mTop || !document.body) return;
        mTop = document.createElement("div");
        mTop.className = "mtop";
        var menuBtn = document.createElement("div");
        menuBtn.className = "mtop__btn";
        menuBtn.setAttribute("role", "button");
        menuBtn.setAttribute("aria-label", TV.t ? TV.t("Menu") : "Menu");
        menuBtn.innerHTML = ICON_MENU;
        menuBtn.addEventListener("click", function (ev) { ev.stopPropagation(); if (drawerOpen) closeDrawer(); else openDrawer(); });
        mTitle = document.createElement("div");
        mTitle.className = "mtop__title";
        mTitle.textContent = "Aura TV";
        var searchBtn = document.createElement("div");
        searchBtn.className = "mtop__btn";
        searchBtn.setAttribute("role", "button");
        searchBtn.setAttribute("aria-label", TV.t ? TV.t("Search") : "Search");
        searchBtn.innerHTML = (TV.icon && TV.icon("search", 32)) || "Q";
        searchBtn.addEventListener("click", function (ev) {
            ev.stopPropagation();
            closeDrawer();
            goTab("search");
        });
        mTop.appendChild(menuBtn);
        mTop.appendChild(mTitle);
        // Search and the profile avatar (js/profiles.js) together on the right
        var mRight = document.createElement("div");
        mRight.className = "mtop__right";
        mRight.appendChild(searchBtn);
        mUpdate = document.createElement("div");
        mUpdate.className = "mtop__btn mtop__update";
        mUpdate.setAttribute("role", "button");
        var updLbl = (TV.t ? TV.t("Update") : "Update");
        mUpdate.setAttribute("aria-label", updLbl);
        mUpdate.style.display = "none";
        mUpdate.innerHTML = ((TV.icon && TV.icon("download", 22)) || "\u2193") + "<span>" + (TV.esc ? TV.esc(updLbl) : updLbl) + "</span>";
        mUpdate.addEventListener("click", function (ev) {
            ev.stopPropagation();
            closeDrawer();
            if (TV.updater && TV.updater.promptUpdate) TV.updater.promptUpdate(true);
        });
        mRight.appendChild(mUpdate);
        if (TV.profiles) {
            mProfile = document.createElement("div");
            mProfile.className = "mtop__btn mtop__profile";
            mProfile.setAttribute("role", "button");
            mProfile.setAttribute("aria-label", "Profile");
            mProfile.innerHTML = TV.profiles.avatar(null, 54);
            mProfile.addEventListener("click", function (ev) {
                ev.stopPropagation();
                closeDrawer();
                TV.profiles.picker();
            });
            mRight.appendChild(mProfile);
        }
        mTop.appendChild(mRight);

        mBot = document.createElement("nav");
        mBot.className = "mbot";
        BOT_PRIMARY.forEach(function (item) {
            var b = document.createElement("div");
            var lbl = TV.t ? TV.t(item.label) : item.label;
            b.className = "mbot__item";
            b.setAttribute("role", "button");
            b.setAttribute("aria-label", lbl);
            b.setAttribute("data-tab-id", item.id);
            b.innerHTML = item.icon + "<span>" + (TV.esc ? TV.esc(lbl) : lbl) + "</span>";
            b.addEventListener("click", function (ev) {
                ev.stopPropagation();
                closeDrawer();
                goTab(item.id);
            });
            mBot.appendChild(b);
        });

        mScrim = document.createElement("div");
        mScrim.className = "mdrawer__scrim";
        mScrim.addEventListener("click", function (ev) { ev.stopPropagation(); closeDrawer(); });

        mDrawer = document.createElement("aside");
        mDrawer.className = "mdrawer";
        mDrawer.addEventListener("click", function (ev) { ev.stopPropagation(); });

        document.body.appendChild(mTop);
        document.body.appendChild(mBot);
        document.body.appendChild(mScrim);
        document.body.appendChild(mDrawer);
    }

    // The drawer's rows as they are now, with the page behind left as scrolled as it was (its bar stays hidden or shown)
    function fillDrawer() {
        var cl = document.body.classList, sc = cl.contains("is-scrolled");
        syncMobileNav();
        if (sc) cl.add("is-scrolled");
    }

    function syncMobileNav() {
        if (document.body) document.body.classList.remove("is-scrolled");
        if (!mTop) return;
        var cur = TV.shell && TV.shell.current ? TV.shell.current() : "home";
        var tabs = TV.shell && TV.shell.tabs ? TV.shell.tabs() : [];
        var curLabel = "Aura TV";
        for (var i = 0; i < tabs.length; i++) {
            if (tabs[i].id === cur) { curLabel = tabs[i].label || "Aura TV"; break; }
        }
        if (mTitle) mTitle.textContent = cur === "home" ? "Aura TV" : curLabel;
        if (mProfile && TV.profiles) mProfile.innerHTML = TV.profiles.avatar(null, 54);
        if (mUpdate) {
            var hasUpd = !!(TV.updater && TV.updater.available && TV.updater.available());
            mUpdate.style.display = hasUpd ? "" : "none";
        }
        syncBackBtn();
        if (mBot) {
            var items = mBot.querySelectorAll(".mbot__item");
            for (var j = 0; j < items.length; j++) {
                items[j].classList.toggle("is-current", items[j].getAttribute("data-tab-id") === cur);
            }
        }
        if (mDrawer && tabs.length) {
            mDrawer.innerHTML = "";
            var head = document.createElement("div");
            head.className = "mdrawer__head";
            head.innerHTML = "<div class='mdrawer__brand'>Aura <span>TV</span></div>";
            var closeBtn = document.createElement("div");
            closeBtn.className = "mtop__btn";
            closeBtn.innerHTML = ICON_CLOSE;
            closeBtn.addEventListener("click", function (ev) { ev.stopPropagation(); closeDrawer(); });
            head.appendChild(closeBtn);
            mDrawer.appendChild(head);
            tabs.forEach(function (t) {
                var row = document.createElement("div");
                row.className = "mdrawer__item" + (t.id === cur ? " is-current" : "");
                var ic = t.id === "profile" && TV.profiles ? TV.profiles.avatar(null, 36) : t.icon && TV.icon ? TV.icon(t.icon, 32) : (t.id === "home" ? ICON_HOME : t.id === "live" ? ICON_LIVE : t.id === "movies" ? ICON_FILM : t.id === "series" ? ICON_SERIES : "");
                row.innerHTML = (ic ? "<span>" + ic + "</span>" : "") + "<span>" + (TV.esc ? TV.esc(t.label || t.id) : (t.label || t.id)) + "</span>";
                row.addEventListener("click", function (ev) {
                    ev.stopPropagation();
                    closeDrawer();
                    goTab(t.id);
                });
                mDrawer.appendChild(row);
            });
        }
    }

    function applyViewport(sw, sh, mobile, insets, logicalWidth) {
        clearSeekRect();
        var html = document.documentElement, body = document.body;
        if (!html || !body) return;
        var isMob = !!mobile;
        var isPort = isMob && sh > sw;
        var isMobLand = isMob && !isPort;
        var orientChanged = body.classList.contains("is-portrait") !== isPort || body.classList.contains("is-mobile-land") !== isMobLand;
        html.classList.toggle("is-mobile", isMob);
        body.classList.toggle("is-mobile", isMob);
        html.classList.toggle("is-portrait", isPort);
        body.classList.toggle("is-portrait", isPort);
        html.classList.toggle("is-mobile-land", isMobLand);
        body.classList.toggle("is-mobile-land", isMobLand);
        if (isMob) body.classList.add("is-touch");
        var meta = document.querySelector("meta[name='viewport']");
        var w = 1920, h = 1080;
        if (isMob && sw > 0 && sh > 0) {
            if (isPort) {
                w = 720;
                h = Math.max(1080, Math.round(720 * sh / sw));
            } else {
                h = 780;
                w = Math.max(1200, Math.round(780 * sw / sh));
            }
        }
        if (html.style && html.style.setProperty) {
            // Keep the virtual aspect ratio when the minimum tablet width wins.
            if (TV.IOS && isMobLand && sw > 0) h = Math.round(w * sh / sw);
            var scale = (isMob && sw > 0) ? (w / sw) : 1;
            var ins = insets && typeof insets === "object" ? insets : null;
            html.style.setProperty("--sat", ins ? Math.round((+ins.t || 0) * scale) + "px" : "0px");
            html.style.setProperty("--sab", ins ? Math.round((+ins.b || 0) * scale) + "px" : "0px");
            html.style.setProperty("--sal", ins ? Math.round((+ins.l || 0) * scale) + "px" : "0px");
            html.style.setProperty("--sar", ins ? Math.round((+ins.r || 0) * scale) + "px" : "0px");
            if (isPort && sw > 0) {
                var lw = (logicalWidth && logicalWidth > 0) ? logicalWidth : sw;
                // iOS (MainViewController.swift) always sends Apple points; Android (MainActivity.java) sends
                // physical pixels plus logicalWidth in dp. When logicalWidth is omitted on non-iOS, convert by DPR
                // (or fall back to physical-phone density when DPR is 1 on a >=1080px phone stage).
                if (!(logicalWidth && logicalWidth > 0) && !TV.IOS) {
                    var dpr = (global.devicePixelRatio && global.devicePixelRatio > 1) ? global.devicePixelRatio : 1;
                    if (dpr > 1) lw = Math.round(lw / dpr);
                    else if (lw >= 1080) lw = Math.round(lw / Math.max(1, Math.round(lw / 360)));
                }
                var pTxt = Math.max(23, Math.ceil(13 * 720 / lw));
                var pTap = Math.max(80, Math.ceil((TV.IOS ? 44 : 48) * 720 / lw));
                html.style.setProperty("--p-txt", pTxt + "px");
                html.style.setProperty("--p-tap", pTap + "px");
            } else if (html.style.removeProperty) {
                html.style.removeProperty("--p-txt");
                html.style.removeProperty("--p-tap");
            }
        }
        if (meta) {
            var content = "width=" + w + ", height=" + h + ", user-scalable=no" + (TV.IOS ? ", viewport-fit=cover" : "");
            if (meta.getAttribute("content") !== content) meta.setAttribute("content", content);
        }
        if (orientChanged && document.querySelectorAll) {
            var grids = document.querySelectorAll(".vod__gridin");
            for (var g = 0; g < grids.length; g++) {
                if (grids[g]._grid && grids[g]._grid.relayout) grids[g]._grid.relayout();
            }
            if (TV.views && TV.views.movies && TV.views.movies.onOrient) TV.views.movies.onOrient(isPort);
            if (TV.views && TV.views.series && TV.views.series.onOrient) TV.views.series.onOrient(isPort);
            if (TV.live && TV.live.syncRect) setTimeout(TV.live.syncRect, 80);
        } else if (TV.live && TV.live.syncRect) {
            setTimeout(TV.live.syncRect, 80);
        }
        if (!isPort) {
            dropSwipe();
            closeDrawer();
        }
        if (isMob) {
            ensureMobileChrome();
            ensureBackBtn();
            syncMobileNav();
            syncBackBtn();
        }
        // The layout's size changed (a rotation, split screen): a glide in progress stops, and each screen that keeps
        // measured sizes (such as See All's line step) measures again once the new layout is drawn
        var lk = w + "x" + h + (isPort ? "p" : "");
        if (layoutKey && lk !== layoutKey) {
            stopInertia(); setMoving(false);
            var fire = function () {
                // every row of cards on the page (Home, a title's episodes, cast and More Like This, Sports…) measures
                // again and brings its focused card back on screen; then each screen's own handler
                var strips = document.querySelectorAll(".row__strip");
                for (var r = 0; r < strips.length; r++) { var s = strips[r]._strip; if (s && s.relayout) { try { s.relayout(); } catch (e) {} } }
                for (var i = 0; i < TV.onLayout.length; i++) { try { TV.onLayout[i](isPort); } catch (e) {} }
            };
            if (global.requestAnimationFrame) global.requestAnimationFrame(function () { global.requestAnimationFrame(fire); }); else setTimeout(fire, 32);
        }
        layoutKey = lk;
    }
    var layoutKey = "";
    TV.onLayout = TV.onLayout || [];

    /* ---------- The side drawer by swipe (portrait) ----------
       From the left edge it opens on every page that has the app's bars, title pages and See All included; with it open,
       a swipe to the left anywhere closes it. It follows the finger. The right edge stays Android's Back.
       Android's own back gesture also starts at the left edge: it takes the touch away from the page (touchcancel) and
       sends a Back key when the finger lifts. That Back belongs to the swipe, so it opens the drawer.
       Where the app keeps Android's gesture away (leftEdge, MainActivity.java: a band 200 dp high, all Android allows,
       kept at the height of the last swipe) the touch stays with the page and Android draws no arrow. There, over a
       dialog or a menu, the page does the Back itself. */
    var EDGE = 80, SLOP = 6, ENOUGH = 40;      // virtual px (720 across)
    var swipe = null;                          // { mode: "open" | "close" | "back", x, y: where it began, dx, vx, at, w, on: it moves the drawer }
    var pendingBack = "", pendingAt = 0;       // what a Back key sent by the current touch means: "open" the drawer, or nothing ("eat")

    // The bottom bar is on screen and nothing (menu, dialog, setup, full-screen video) is over it
    function barsShown() {
        var cl = document.body.classList;
        if (!mBot || !mDrawer || !cl.contains("is-portrait") || cl.contains("is-fullscreen")) return false;
        var r = mBot.getBoundingClientRect();
        if (!r.width || !r.height) return false;
        return !!closest(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2), ".mbot");
    }
    function placeDrawer(dx) {
        var shown = Math.max(0, Math.min(swipe.w, swipe.mode === "open" ? dx : swipe.w + dx));
        mDrawer.style.transform = "translate3d(" + (shown - swipe.w).toFixed(1) + "px, 0, 0)";
        mScrim.style.opacity = (shown / swipe.w).toFixed(3);
    }
    var edgeY = 0;
    function keepEdge() {
        var a = global.APLAndroid, h = document.documentElement.clientHeight;
        if (!TV.IOS && a && a.leftEdge && h) { try { a.leftEdge(edgeY / h); } catch (e) {} }
    }
    function sendBack() {
        if (!global.__aplKey) return;
        global.__aplKey("keydown", K.RETURN, false);
        global.__aplKey("keyup", K.RETURN, false);
    }
    // The finger let go: the drawer glides on from where it is, by its own CSS
    function dropSwipe() {
        var s = swipe;
        swipe = null;
        if (!s || !s.on || s.mode === "back") return;
        mDrawer.classList.remove("is-dragged");
        mScrim.classList.remove("is-dragged");
        void mDrawer.offsetWidth;
        mDrawer.style.transform = "";
        mScrim.style.opacity = "";
    }
    function settleSwipe(go) {
        var s = swipe;
        dropSwipe();
        if (!s || !s.on || !go) return;
        if (s.mode === "open") { openDrawer(); keepEdge(); }
        else if (s.mode === "back") sendBack();
        else closeDrawer();
    }
    global.addEventListener("touchstart", function (ev) {
        settleSwipe(false);
        pendingBack = "";
        if (!document.body || !ev.touches || ev.touches.length !== 1) return;
        var t = ev.touches[0], x = t.clientX, mode = drawerOpen ? "close" : "open";
        edgeY = t.clientY;
        if (!drawerOpen) {
            if (x > EDGE || (TV.IOS && hasBackOverlay())) return;
            if (!barsShown()) {
                var cl = document.body.classList;
                if (TV.IOS || !(global.APLAndroid && global.APLAndroid.leftEdge) || !cl.contains("is-portrait") || cl.contains("is-fullscreen")) return;
                mode = "back";
            }
            if (ev.target && (ev.target.tagName === "INPUT" || ev.target.tagName === "TEXTAREA")) return;
        }
        // with the drawer already open, the same swipe from the left leaves it open
        if (x <= EDGE && mode !== "back") { pendingBack = drawerOpen ? "eat" : "open"; pendingAt = Date.now(); }
        swipe = { mode: mode, x: x, y: t.clientY, dx: 0, vx: 0, at: Date.now(), w: 0, on: false };
    }, { capture: true, passive: true });
    global.addEventListener("touchmove", function (ev) {
        if (drawerOpen && !closest(ev.target, ".mdrawer")) {      // the page behind the drawer stays still
            if (ev.cancelable) ev.preventDefault();
            ev.stopImmediatePropagation();
        }
        if (!swipe) return;
        if (!ev.touches || ev.touches.length !== 1) { settleSwipe(false); return; }
        var t = ev.touches[0], dx = t.clientX - swipe.x, dy = t.clientY - swipe.y, now = Date.now();
        if (!swipe.on) {
            if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
            if (Math.abs(dx) <= Math.abs(dy)) { swipe = null; pendingBack = ""; return; }      // a scroll
            if ((dx > 0) === (swipe.mode === "close")) { swipe = null; return; }
            swipe.on = true;
            endTouch(true);                                       // the rows under the finger don't move with it
            if (swipe.mode === "open") fillDrawer();
            if (swipe.mode !== "back") {
                swipe.w = mDrawer.offsetWidth || 540;
                mDrawer.classList.add("is-dragged");
                mScrim.classList.add("is-dragged");
            }
        }
        if (ev.cancelable) ev.preventDefault();
        ev.stopImmediatePropagation();
        swipe.vx = swipe.vx * 0.4 + (dx - swipe.dx) / Math.max(4, now - swipe.at) * 0.6;
        swipe.dx = dx;
        swipe.at = pendingAt = lastDragAt = now;
        if (swipe.mode !== "back") placeDrawer(dx);
    }, { capture: true, passive: false });
    global.addEventListener("touchend", function () {
        pendingBack = "";                                         // the page kept this touch: no Back comes from it
        if (!swipe) return;
        var way = swipe.mode === "close" ? -1 : 1;
        settleSwipe(swipe.dx * way > ENOUGH && swipe.vx * way > -0.2);        // far enough, and not on its way back
    }, true);
    global.addEventListener("touchcancel", function () {
        pendingAt = Date.now();
        if (!swipe || !swipe.on || swipe.mode === "back") { swipe = null; return; }
        // Android took the swipe over: it did its work already, and the Back that follows does nothing more
        pendingBack = "eat";
        settleSwipe(true);
    }, true);
    global.addEventListener("keydown", function (ev) {
        if (!pendingBack || !TV.isBack || !TV.isBack(ev.keyCode)) return;
        var what = pendingBack;
        pendingBack = "";
        if (Date.now() - pendingAt > 5000) return;
        ev.preventDefault();
        ev.stopImmediatePropagation();
        if (what === "open") { openDrawer(); keepEdge(); }
    }, true);

    // Left-edge swipe right: iOS swipe-back on overlays, or Live TV channel picker in fullscreen
    var edgeStartX = -1, edgeStartY = -1, edgeKind = "";
    document.addEventListener("touchstart", function (ev) {
        if (!document.body || !ev.touches || ev.touches.length !== 1) { edgeStartX = -1; edgeKind = ""; return; }
        var inFsLive = document.body.classList.contains("is-fullscreen") && TV.$("osd") && TV.$("osd").classList.contains("is-on") && !TV.$("osd").classList.contains("osd--vod");
        var inIosBack = TV.IOS && !document.body.classList.contains("is-fullscreen") && !drawerOpen && hasBackOverlay();
        if ((inIosBack && ev.touches[0].clientX <= 48) || (inFsLive && ev.touches[0].clientX <= 64)) {
            edgeStartX = ev.touches[0].clientX;
            edgeStartY = ev.touches[0].clientY;
            edgeKind = inIosBack ? "back" : "live";
        } else {
            edgeStartX = -1;
            edgeKind = "";
        }
    }, { passive: true });
    document.addEventListener("touchmove", function (ev) {
        if (edgeStartX < 0 || !ev.touches || ev.touches.length !== 1) return;
        var dx = ev.touches[0].clientX - edgeStartX;
        var dy = Math.abs(ev.touches[0].clientY - edgeStartY);
        if (dx > 56 && dx > dy * 1.4) {
            var kind = edgeKind;
            edgeStartX = -1;
            edgeKind = "";
            if (kind === "back") {
                if (TV.sound && TV.sound.back) TV.sound.back();
                sendKey(K.RETURN);
                setTimeout(syncBackBtn, 60);
            } else if (TV.osd && TV.osd.openList) TV.osd.openList();
        }
    }, { passive: true });

    // Two-finger pinch Fit/Fill in fullscreen VOD (horizontal swipe-to-seek replaces double-tap seek)
    var pinchStartDist = 0, pinchFired = false;
    function touchDist(t0, t1) {
        var dx = t0.clientX - t1.clientX, dy = t0.clientY - t1.clientY;
        return Math.sqrt(dx * dx + dy * dy);
    }
    document.addEventListener("touchstart", function (ev) {
        if (!ev.touches || ev.touches.length !== 2 || !document.body || !document.body.classList.contains("is-fullscreen")) { pinchStartDist = 0; pinchFired = false; return; }
        var osdEl = TV.$("osd");
        if (!osdEl || !osdEl.classList.contains("is-on") || !osdEl.classList.contains("osd--vod")) return;
        pinchStartDist = touchDist(ev.touches[0], ev.touches[1]);
        pinchFired = false;
    }, { passive: true });
    document.addEventListener("touchmove", function (ev) {
        if (!pinchStartDist || pinchFired || !ev.touches || ev.touches.length !== 2) return;
        var ratio = touchDist(ev.touches[0], ev.touches[1]) / pinchStartDist;
        if (ratio > 1.22 || ratio < 0.80) {
            pinchFired = true;
            lastDragAt = Date.now();
            var mode = ratio > 1.22 ? "fill" : "fit";
            if (TV.setPref) TV.setPref("pictureMode", mode);
            if (TV.player && TV.player.setPicture) TV.player.setPicture(mode);
            if (TV.toast) TV.toast(mode === "fill" ? "Fill the Screen" : "Fit to Screen");
        }
    }, { passive: true });
    document.addEventListener("touchend", function (ev) {
        if (!ev.touches || ev.touches.length < 2) { pinchStartDist = 0; pinchFired = false; }
    }, { passive: true });

    global.__aplViewport = applyViewport;
    TV.mobile = { sync: syncMobileNav, openDrawer: openDrawer, closeDrawer: closeDrawer, applyViewport: applyViewport };

    try {
        if (global.APLAndroid && global.APLAndroid.viewportInfo) {
            var vp = JSON.parse(global.APLAndroid.viewportInfo() || "{}");
            if (vp && vp.w > 0 && vp.h > 0) applyViewport(vp.w, vp.h, !!vp.mobile, vp.insets || null, vp.logicalWidth || 0);
        }
    } catch (e) {}
})(window);
