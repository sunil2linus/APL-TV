/* ============================================================
   touch.js: lightweight touch and click layer for mobile/tablet.
   Activates only on click and touch events; zero impact on TV D-pad.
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

    function matches(el, sel) {
        var fn = el.matches || el.msMatchesSelector || el.webkitMatchesSelector;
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
        return document.querySelector(".view.is-on") || document.body;
    }

    function ensureViewFocus() {
        if (TV.shell && TV.topNav() === TV.shell.screen && TV.shell.focusOn() === "tabs") {
            TV.shell.toView();
        }
    }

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
            if (!cur) {
                sendKey(K.DOWN);
                continue;
            }
            var curRect = cur.getBoundingClientRect();
            var boxRect = container.getBoundingClientRect();
            var curMid = curRect.top + curRect.height / 2;
            var boxMid = boxRect.top + boxRect.height / 2;
            sendKey(boxMid >= curMid ? K.DOWN : K.UP);
            var after = scope.querySelector(".is-focused");
            if (after === cur) break;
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
        if (popEl && popEl.classList.contains("is-on") && popItem) {
            stepToInList(popEl.querySelectorAll(".osd__popitem"), popItem, K.UP, K.DOWN);
            sendOk();
            return;
        }

        var crow = closest(target, ".crow");
        if (osdEl.classList.contains("has-list") && crow) {
            var listEl = osdEl.querySelector(".osd__list");
            if (listEl) stepGridOrRect(listEl, crow);
            sendOk();
            return;
        }

        if (closest(target, ".osd__nextcard")) {
            sendOk();
            return;
        }

        var pvBtn = closest(target, ".pv__btn");
        if (pvBtn && osdEl.classList.contains("is-shown")) {
            var iconBox = osdEl.querySelector(".pv__icons");
            if (iconBox && !iconBox.querySelector(".is-focused")) {
                if (osdEl.classList.contains("osd--vod")) {
                    if (osdEl.querySelector(".pv__tabs .is-focused")) sendKey(K.UP);
                    sendKey(K.UP);
                } else {
                    sendKey(K.RIGHT);
                }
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

        if (!osdEl.classList.contains("is-shown")) {
            sendKey(K.INFO);
            return;
        }
        sendOk();
    }

    var touchStartX = 0;
    var touchStartY = 0;
    var touchLastX = 0;
    var touchLastY = 0;
    var touchAxis = "";
    var touchTracking = false;
    var touchDragged = false;
    var lastSwipeAt = 0;
    var STEP_Y = 65;
    var STEP_X = 85;

    document.addEventListener("touchstart", function (e) {
        if (!e.touches || e.touches.length !== 1) {
            touchTracking = false;
            return;
        }
        touchStartX = touchLastX = e.touches[0].clientX;
        touchStartY = touchLastY = e.touches[0].clientY;
        touchAxis = "";
        touchDragged = false;
        touchTracking = true;
    }, false);

    document.addEventListener("touchmove", function (e) {
        if (!touchTracking || !e.touches || e.touches.length !== 1) return;
        var x = e.touches[0].clientX;
        var y = e.touches[0].clientY;
        if (!touchAxis) {
            var tdx = x - touchStartX;
            var tdy = y - touchStartY;
            if (Math.abs(tdx) < 36 && Math.abs(tdy) < 36) return;
            touchAxis = Math.abs(tdy) >= Math.abs(tdx) ? "y" : "x";
            touchDragged = true;
            lastSwipeAt = Date.now();
            if (touchAxis === "y") ensureViewFocus();
        }
        if (e.cancelable) e.preventDefault();
        if (touchAxis === "y") {
            var dy = y - touchLastY;
            while (Math.abs(dy) >= STEP_Y) {
                // Natural mobile scroll: dragging finger UP scrolls DOWN; dragging finger DOWN scrolls UP
                sendKey(dy < 0 ? K.DOWN : K.UP);
                touchLastY += dy < 0 ? -STEP_Y : STEP_Y;
                dy = y - touchLastY;
                lastSwipeAt = Date.now();
            }
        } else if (touchAxis === "x") {
            var dx = x - touchLastX;
            while (Math.abs(dx) >= STEP_X) {
                // Natural horizontal scroll: dragging finger LEFT moves RIGHT; dragging finger RIGHT moves LEFT
                sendKey(dx < 0 ? K.RIGHT : K.LEFT);
                touchLastX += dx < 0 ? -STEP_X : STEP_X;
                dx = x - touchLastX;
                lastSwipeAt = Date.now();
            }
        }
    }, { passive: false });

    document.addEventListener("touchend", function (e) {
        if (!touchTracking) return;
        touchTracking = false;
        if (touchDragged) {
            lastSwipeAt = Date.now();
            return;
        }
        if (!e.changedTouches || !e.changedTouches.length) return;
        var dx = e.changedTouches[0].clientX - touchStartX;
        var dy = e.changedTouches[0].clientY - touchStartY;
        var ax = Math.abs(dx);
        var ay = Math.abs(dy);
        if (ax > 45 && ax > ay) {
            lastSwipeAt = Date.now();
            sendKey(dx < 0 ? K.RIGHT : K.LEFT);
        } else if (ay > 45 && ay > ax) {
            lastSwipeAt = Date.now();
            ensureViewFocus();
            sendKey(dy < 0 ? K.DOWN : K.UP);
        }
    }, false);

    document.addEventListener("click", function (e) {
        if (Date.now() - lastSwipeAt < 300) return;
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
        if (menuEl && menuEl.classList.contains("is-open")) {
            if (!closest(target, ".menu__panel")) sendKey(K.RETURN);
            return;
        }
        if (alertEl && alertEl.classList.contains("is-open")) {
            if (!closest(target, ".alert__box")) sendKey(K.RETURN);
            return;
        }

        // 2. OSD overlay
        var osdEl = TV.$("osd");
        if (TV.osd && TV.osd.isOpen && TV.osd.isOpen() && osdEl) {
            handleOsdClick(e, target, osdEl);
            return;
        }

        // 3. Top bar tabs (direct tap switches tab immediately)
        var tab = closest(target, ".tab");
        if (tab && TV.shell && topScreen === TV.shell.screen) {
            var tabsEl = TV.$("tabs");
            if (tabsEl && tabsEl.contains(tab)) {
                var tabId = tab.getAttribute("data-tab-id");
                if (tabId && TV.shell.go) {
                    if (TV.sound && TV.sound.select) TV.sound.select();
                    TV.shell.go(tabId, true);
                }
                return;
            }
        }

        var scope = activeRoot();

        // 4. Settings rows (.srow / .setting) and channel rows (.crow / .lrow)
        var srow = closest(target, ".srow, .setting");
        if (srow && scope.contains(srow)) {
            ensureViewFocus();
            stepToInList(scope.querySelectorAll(".srow, .setting"), srow, K.UP, K.DOWN);
            sendOk();
            return;
        }
        var crowRow = closest(target, ".crow, .lrow");
        if (crowRow && scope.contains(crowRow)) {
            ensureViewFocus();
            stepGridOrRect(scope, crowRow);
            sendOk();
            return;
        }
        if (closest(target, ".wdiag")) {
            sendOk();
            return;
        }

        // 5. Menu items / alert buttons (if not already handled by topScreen.tiles)
        var modalBtn = closest(target, ".menu__item, .alert__btn");
        if (modalBtn && scope.contains(modalBtn)) {
            stepToInList(scope.querySelectorAll(".menu__item, .alert__btn"), modalBtn, K.UP, K.DOWN);
            sendOk();
            return;
        }

        // 6. Action buttons (.btn)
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

        // 7. Category / season / filter chips (.chip)
        var chip = closest(target, ".chip");
        if (chip && scope.contains(chip)) {
            ensureViewFocus();
            var chipBox = closest(chip, ".lv__chips, .vod__chips, .detail__seasons, .guide__cat") || chip.parentNode;
            if (chipBox) {
                if (!chipBox.querySelector(".is-focused")) {
                    // Jump out of deep VOD grids quickly if needed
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

        // 8. Cards in strips, grids, and horizontal lists
        var card = closest(target, ".card, .lcard, .ep, .pcard");
        if (card && scope.contains(card)) {
            ensureViewFocus();
            var vodGrid = closest(card, ".vod__gridin");
            if (vodGrid) {
                if (!vodGrid.querySelector(".is-focused")) sendKey(K.DOWN);
                stepGridOrRect(vodGrid, card);
                sendOk();
                return;
            }
            var liveList = closest(card, ".lv__cardin");
            if (liveList) {
                if (!liveList.querySelector(".is-focused")) sendKey(K.DOWN);
                stepGridOrRect(liveList, card);
                sendOk();
                return;
            }
            var stripRoot = closest(card, ".row, .detail__eps, .detail__caststrip");
            if (stripRoot) {
                moveVerticallyToContainer(scope, stripRoot);
                stepToInList(stripRoot.querySelectorAll(".card, .lcard, .ep, .pcard"), card, K.LEFT, K.RIGHT);
                sendOk();
                return;
            }
        }

        // 9. Search field tap
        var searchField = closest(target, ".search__field");
        if (searchField && scope.contains(searchField)) {
            ensureViewFocus();
            moveVerticallyToContainer(scope, searchField);
            sendOk();
        }
    }, false);
})(window);
