/* ============================================================
   nav.js: the remote, as in APL Launcher.
   - Screen stack: only the top screen gets the keys. A screen is any
     object with key(code, e) and, optionally, ok(), longOk(), canHold().
     TV.pushNav(screen) when it opens, TV.popNav(screen) when it closes.
   - One press = one action: the M8's remote sends repeats and
     "released, pressed" pairs on a single slightly long press; they only
     count after 600 ms, at a steady pace, and only for the arrows.
   - OK held 600 ms = longOk() (the menu), a short press = ok() on release.
   - TV.Nav: focus by on-screen geometry, for small sets (buttons, menus,
     settings rows). Long lists use the index-based lists of ui.js.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV;
    var KEY = TV.KEY = {
        LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, ENTER: 13,
        RETURN: 10009, ESC: 27, BACKSPACE: 8, EXIT: 10182,
        PLAY: 415, PAUSE: 19, PLAYPAUSE: 10252, STOP: 413, FF: 417, RW: 412, PREV: 10232, NEXT: 10233,
        CH_UP: 427, CH_DOWN: 428, PREV_CH: 10190, CH_LIST: 10073, GUIDE: 458, INFO: 457,
        RED: 403, GREEN: 404, YELLOW: 405, BLUE: 406,
        DONE: 65376, CANCEL: 65385, PAGE_UP: 33, PAGE_DOWN: 34
    };
    // LG remotes (webOS): Back is 461, the channel keys are Page Up / Page Down
    if (TV.WEBOS) { KEY.RETURN = 461; KEY.CH_UP = 33; KEY.CH_DOWN = 34; }
    TV.isBack = function (c) { return c === KEY.RETURN || c === KEY.ESC || c === KEY.BACKSPACE; };
    TV.digit = function (c) { return c >= 48 && c <= 57 ? c - 48 : (c >= 96 && c <= 105 ? c - 96 : -1); };

    /* ---------- one press = one action ---------- */
    var ARROW_HOLD_MS = 450, ARROW_EVERY_MS = 95, REPRESS_GAP_MS = 20, HOLD_MIN_MS = 250;
    var HORIZ_WAVE_MS = 210;
    var lastKey = 0, pressedAt = 0, actedAt = 0, releasedAt = 0;
    var downAt = 0, keyDown = false, upAt = 0;          // wall clock (Date.now) for "is the key held"
    var horizDir = 0, horizActive = false, horizTimer = null, horizScr = null;
    function stopHorizHold() {
        if (horizTimer) { clearTimeout(horizTimer); horizTimer = null; }
        var was = horizActive, scr = horizScr;
        horizDir = 0; horizActive = false; horizScr = null;
        if (was && scr && scr.holdHoriz) { try { scr.holdHoriz(0); } catch (e) {} }
    }
    function startHorizWatch(dir, scr) {
        stopHorizHold();
        if (!scr || !scr.holdHoriz) return;
        horizDir = dir;
        horizScr = scr;
        horizTimer = setTimeout(function () {
            horizTimer = null;
            if (!keyDown || horizDir !== dir || top() !== scr) { horizDir = 0; horizScr = null; return; }
            if (scr.holdHoriz(dir)) horizActive = true;
            else { horizDir = 0; horizScr = null; }
        }, HORIZ_WAVE_MS);
    }
    // A shelf can own the first step as well as the hold. Other views still
    // receive the normal key immediately (including Down from the tab bar).
    var vertical = null;
    function stopVertical() {
        var h = vertical;
        if (!h) return;
        vertical = null;
        clearTimeout(h.timer);
        if (h.active) h.scr.holdVert(0);
    }
    function watchVertical(code, scr) {
        if (!scr.holdVert || vertical) return;
        var dir = code === KEY.DOWN ? 1 : -1;
        var h = vertical = { code: code, scr: scr, active: false };
        if (scr.holdVert(dir, true)) {
            h.active = true;
            return true;
        }
        h.timer = setTimeout(function () {
            if (vertical !== h || !keyDown || top() !== scr || document.hidden) return;
            h.active = scr.holdVert(dir);
        }, 220);
    }
    function isArrow(c) { return c >= KEY.LEFT && c <= KEY.DOWN; }
    function counts(e) {
        var code = e.keyCode, now = e.timeStamp || Date.now();
        var repeat = code === lastKey && (e.repeat || now - releasedAt < REPRESS_GAP_MS);
        if (repeat && !e.repeat && now - pressedAt < HOLD_MIN_MS) repeat = false;
        keyDown = true;
        if (!repeat) { lastKey = code; pressedAt = actedAt = now; downAt = Date.now(); return true; }
        if (horizActive && (code === KEY.LEFT || code === KEY.RIGHT)) return false;
        if (!isArrow(code) || now - pressedAt < ARROW_HOLD_MS || now - actedAt < ARROW_EVERY_MS) return false;
        actedAt = now;
        return true;
    }
    var heldArrow = 0, heldArrowAt = 0, arrowReleaseFns = [];
    function fireArrowRelease() {
        for (var r = 0; r < arrowReleaseFns.length; r++) { try { arrowReleaseFns[r](); } catch (e) {} }
    }
    TV.navArrowHeld = function () {
        if (!heldArrow) return false;
        if (Date.now() - heldArrowAt > 1500) { heldArrow = 0; return false; }
        return true;
    };
    TV.onArrowRelease = function (fn) { if (typeof fn === "function") arrowReleaseFns.push(fn); };
    /* Held = the same key kept down for more than 450 ms. (e.timeStamp counts from the page's start, not
       from 1970: it was compared with Date.now() here, so every press looked held and the steps of the
       timeline grew by themselves.) */
    TV.isHeld = function () { return (keyDown || Date.now() - upAt < 60) && Date.now() - downAt > ARROW_HOLD_MS; };

    /* ---------- motion helpers ----------
       TV.calm(fn, ms): fn runs once no key has come for ms, so the motion of the last press is over
       (programme info, spare cards, pictures and backdrops never interrupt a move).
       TV.lift(a, b, ...): these items (the focused one and its neighbours) become separate layers in
       advance: growing, shrinking and sliding are then only moved by the graphics chip, nothing is
       drawn again. They go back into their row once the remote has been still for a moment. */
    TV.keyAt = 0;
    TV.calm = function (fn, ms) {
        var h = { t: 0, dead: false };
        ms = ms || 300;
        function wait() {
            if (h.dead) return;
            var left = TV.keyAt + ms - Date.now();
            if (left > 0) h.t = setTimeout(wait, left + 5);
            else { h.dead = true; fn(); }
        }
        h.t = setTimeout(wait, 40);
        return h;
    };
    TV.uncalm = function (h) { if (h && h.t !== undefined) { h.dead = true; clearTimeout(h.t); } };
    /* TV.later(fn): a small screen update that can wait (a rating, a year, a picture arriving) is made
       between moves, six at most per frame, instead of at the moment it arrives */
    var laterQ = [], laterWait = false;
    function laterKick() {
        if (laterWait) return;
        laterWait = true;
        TV.calm(function () { requestAnimationFrame(laterRun); }, 220);
    }
    function laterRun() {
        laterWait = false;
        if (!laterQ.length) return;
        if (Date.now() - TV.keyAt < 220) { laterKick(); return; }
        if (TV.mark) TV.mark("later");
        var t0 = Date.now(), n = 0;
        while (laterQ.length && n < 6 && Date.now() - t0 < 6) { n++; try { laterQ.shift()(); } catch (e) {} }
        if (laterQ.length) { laterWait = true; requestAnimationFrame(laterRun); }
    }
    TV.later = function (fn) { laterQ.push(fn); laterKick(); };
    /* TV.artLater(node, fn): a decoded picture put on its card. Pictures have a lane of their own ahead of the other
       small updates: the focused card's first, then the others in order, one or two a frame even while the remote or
       a finger moves (1.5.0.4 held every picture until 220 ms after the last key, behind ratings and years, so the
       focused cover stayed blue during a fast run). A picture whose card has left the screen is dropped. */
    var artQ = [], artWait = false;
    /* 1.5.0.15 (1.5.0.12 audit A3): a picture for a card that gave its picture back (or wants another one now) is
       dropped before it takes a turn; the same card asking twice keeps only its latest; while the remote or a finger
       moves, the newest pictures go first (the cards just come on screen, in the direction of travel), at rest in order */
    /* 1.5.0.16 (1.5.0.15 audit F1): a job is known by the load it came from (its ticket: TV.card's load of a picture),
       not by its URL. 1.5.0.15 compared URLs: a card loading the same picture again after it gave it back had an old
       decode and a new one with the same URL; the old one took the new one's place here, then was refused at paint,
       and the card stayed blue for good. */
    function artStale(job) {
        var n = job.node;
        if (n && n.isConnected === false) return true;
        return !!(job.want && n && n._artWant !== job.want);
    }
    function artRun() {
        artWait = false;
        if (!artQ.length) return;
        // Even during a hold, allow decoded covers to paint promptly, prioritizing the selected row.
        var moving = TV.waveMoving || TV.touchMoving || Date.now() - TV.keyAt < 320;
        var budget = moving ? 3 : 10, t0 = Date.now(), n = 0;
        while (artQ.length && n < budget && Date.now() - t0 < (moving ? 2.5 : 6)) {
            var k = -1;
            for (var i = artQ.length - 1; i >= 0; i--) {
                if (artStale(artQ[i])) { artQ.splice(i, 1); continue; }
                var c = artQ[i].node && artQ[i].node.parentNode;
                if (c && c.classList && c.classList.contains("is-focused")) { k = i; break; }
                if (moving && c && c.parentNode && c.parentNode._strip && c.parentNode._strip.active) k = i;
            }
            if (!artQ.length) break;
            if (k < 0 || k >= artQ.length) k = moving ? artQ.length - 1 : 0;
            var job = artQ.splice(k, 1)[0];
            n++;
            try { job.fn(); } catch (e) {}
        }
        if (artQ.length) { artWait = true; requestAnimationFrame(artRun); }
    }
    TV.artLater = function (node, fn, want) {
        var job = { node: node, fn: fn, want: want || "" };
        if (artStale(job)) return;                 // a late picture never pushes out the one the card wants now
        for (var i = 0; i < artQ.length; i++) if (artQ[i].node === node) { artQ.splice(i, 1); break; }
        artQ.push(job);
        if (!artWait) { artWait = true; requestAnimationFrame(artRun); }
    };
    TV.artPending = function () { return artQ.length; };
    TV.laterPending = function () { return laterQ.length; };

    var lifted = [], liftGen = 0, liftDrop = null, LIFT_MAX = 24;
    TV.lift = function () {
        liftGen++;
        for (var i = 0; i < arguments.length; i++) {
            var e = arguments[i];
            if (!e || !e.classList) continue;
            if (!e._lift) { e.classList.add("is-lift"); lifted.push(e); }
            e._lift = liftGen;
        }
        while (lifted.length > LIFT_MAX) {          // arrow held: the oldest ones, long done moving, go back
            var j = 0;
            while (j < lifted.length && lifted[j]._lift === liftGen) j++;
            if (j >= lifted.length) break;
            var x = lifted.splice(j, 1)[0];
            x._lift = 0; x.classList.remove("is-lift");
        }
        TV.uncalm(liftDrop);
        liftDrop = TV.calm(function () {
            if (TV.mark) TV.mark("unlift");
            var keep = [];
            for (var k = 0; k < lifted.length; k++) {
                var y = lifted[k];
                if (y._lift === liftGen && document.body.contains(y)) keep.push(y);
                else { y._lift = 0; y.classList.remove("is-lift"); }
            }
            lifted = keep;
        }, 700);
    };

    /* ---------- OK held ---------- */
    var LONG_MS = 600, GAP_MS = 45;
    var seenKeyUp = false, swallowEnter = 0, hold = null;

    /* The focused item shrinks a little the moment OK goes down: the answer is seen at once */
    function pressed() {
        var f = document.querySelectorAll(".is-focused"), t = f[f.length - 1];
        if (!t) return;
        t.classList.add("is-pressed");
        setTimeout(function () { t.classList.remove("is-pressed"); }, 140);
    }
    function okShort(scr) { if (scr.ok) scr.ok(); else if (scr.key) scr.key(KEY.ENTER); }
    function holdStart(scr) {
        if (hold) {
            hold.rep = true;
            if (hold.release) { clearTimeout(hold.release); hold.release = null; }
            if (Date.now() - hold.at >= HOLD_MIN_MS) holdFire();
            return;
        }
        var h = hold = { scr: scr, rep: false, release: null, at: Date.now() };
        TV.sound.select();
        pressed();
        if (scr.onHoldStart) scr.onHoldStart();
        h.t = setTimeout(function () {
            if (hold !== h) return;
            if (h.release && !h.rep) return;
            if (!h.rep && !seenKeyUp) { hold = null; okShort(h.scr); return; }
            holdFire();
        }, LONG_MS);
    }
    /* The OK that closed the TV's own keyboard is not an OK for the page behind it */
    TV.swallowEnter = function () { swallowEnter = Date.now(); };
    function holdFire() {
        var h = hold; if (!h) return;
        clearTimeout(h.t); if (h.release) clearTimeout(h.release);
        hold = null;
        if (top() !== h.scr) return;
        swallowEnter = Date.now();
        h.scr.longOk();
    }
    function holdEnd() {
        var h = hold; if (!h) return;
        clearTimeout(h.t); if (h.release) clearTimeout(h.release);
        hold = null;
        if (top() === h.scr) okShort(h.scr);
    }

    /* ---------- screen stack ---------- */
    var stack = [], hotkeys = [];
    function top() { return stack[stack.length - 1] || null; }
    TV.pushNav = function (s) { stopVertical(); stopHorizHold(); var i = stack.indexOf(s); if (i !== -1) stack.splice(i, 1); stack.push(s); };
    TV.popNav = function (s) { stopVertical(); stopHorizHold(); var i = stack.indexOf(s); if (i !== -1) stack.splice(i, 1); };
    TV.topNav = top;
    TV.addHotkey = function (fn) { hotkeys.push(fn); };
    TV.onAnyKey = null;

    global.addEventListener("keydown", function (e) {
        if (TV.wakeDelay) TV.wakeDelay();
        var ae = document.activeElement;
        if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA")) return;   // typing: the field has the keys
        var code = e.keyCode;
        if (vertical && vertical.code !== code) stopVertical();
        if (vertical && vertical.active) { e.preventDefault(); return; }
        if (code !== KEY.ENTER && !counts(e)) { e.preventDefault(); return; }
        TV.keyAt = Date.now();
        if (code === KEY.ENTER && swallowEnter) {
            if (Date.now() - swallowEnter < 450) { swallowEnter = Date.now(); e.preventDefault(); return; }
            swallowEnter = 0;
        }
        if (TV.onAnyKey) TV.onAnyKey(e);
        for (var i = 0; i < hotkeys.length; i++) if (hotkeys[i](code, e) === true) { e.preventDefault(); return; }
        var s = top();
        if (!s) return;
        e.preventDefault();
        // Do not retarget a pending short or long OK with an overlapping D-pad repeat.
        if (hold && hold.scr === s && s.holdHoriz && isArrow(code)) {
            if (hold.release) holdEnd();
            return;
        }
        if (code === KEY.ENTER) {
            // Stop a held arrow before the OK/long-press decision, even if its keyup arrives later.
            stopHorizHold();
            if (s.longOk && (!s.canHold || s.canHold())) { holdStart(s); return; }
            if (!e.repeat) { TV.sound.select(); pressed(); okShort(s); }
            return;
        }
        if (TV.isBack(code)) TV.sound.back();
        var t0 = TV.DEV ? Date.now() : 0;
        if (TV.mark) TV.mark("key");
        if (code === KEY.LEFT || code === KEY.RIGHT) {
            heldArrow = code;
            heldArrowAt = Date.now();
            var hDir = code === KEY.LEFT ? -1 : 1;
            if (!e.repeat && horizDir !== hDir) startHorizWatch(hDir, s);
        } else {
            if (heldArrow) { heldArrow = 0; fireArrowRelease(); }
            stopHorizHold();
        }
        if ((code === KEY.UP || code === KEY.DOWN) && !e.repeat && watchVertical(code, s)) return;
        if (s.key) s.key(code, e);
        // Development builds: how long a press takes to show on screen (two frames later = painted)
        if (TV.DEV && TV.perf) requestAnimationFrame(function () { requestAnimationFrame(function () { TV.perf.key(Date.now() - t0); }); });
    }, false);

    global.addEventListener("keyup", function (e) {
        if (vertical && e.keyCode === vertical.code) stopVertical();
        if (e.keyCode === lastKey) { releasedAt = e.timeStamp || Date.now(); keyDown = false; upAt = Date.now(); }
        if ((e.keyCode === KEY.LEFT && horizDir === -1) || (e.keyCode === KEY.RIGHT && horizDir === 1)) stopHorizHold();
        if (heldArrow && e.keyCode === heldArrow) { heldArrow = 0; fireArrowRelease(); }
        if (e.keyCode !== KEY.ENTER) return;
        seenKeyUp = true;
        if (swallowEnter && Date.now() - swallowEnter < 450) { swallowEnter = Date.now(); return; }
        swallowEnter = 0;
        if (hold) {
            var h = hold;
            if (h.release) clearTimeout(h.release);
            h.release = setTimeout(function () { if (hold === h) holdEnd(); }, GAP_MS);
        }
    }, false);
    function releaseRemote() {
        keyDown = false; lastKey = 0;
        if (heldArrow) { heldArrow = 0; fireArrowRelease(); }
        stopVertical();
        stopHorizHold();
        if (hold) { clearTimeout(hold.t); clearTimeout(hold.release); hold = null; }
    }
    global.addEventListener("blur", releaseRemote, false);
    document.addEventListener("visibilitychange", function () { if (document.hidden) releaseRemote(); });

    // On Android TV a sleeping box may suspend timers without hiding its WebView.
    // Check at the point of use as well as on visibility changes: overdue callbacks
    // can run before the first heartbeat. Keep the first frames free for navigation.
    if (TV.ANDROID && !TV.IOS) {
        var lastTick = Date.now(), hiddenSince = 0;
        TV.wakeDelay = function () {
            if (document.body.classList.contains("is-mobile")) return 0;
            var now = Date.now(), gap = now - (hiddenSince || lastTick);
            if (document.hidden) {
                if (!hiddenSince) hiddenSince = lastTick;
                return 15000;
            }
            hiddenSince = 0;
            lastTick = now;
            if (gap > 60000) {
                TV.wokeAt = TV.keyAt = now;
                releaseRemote();
                if (TV.saver) TV.saver.hide();
                TV.log("TV resumed after " + Math.round(gap / 1000) + " s");
            }
            return TV.wokeAt ? Math.max(0, TV.wokeAt + 5000 - now) : 0;
        };
        document.addEventListener("visibilitychange", TV.wakeDelay);
        setInterval(TV.wakeDelay, 15000);
    }

    /* ---------- geometric focus (small sets) ---------- */
    function Nav(opts) {
        opts = opts || {};
        this.tiles = [];
        this.index = -1;
        this.onFocus = opts.onFocus || function () {};
        this.onSelect = opts.onSelect || function () {};
        this.onBack = opts.onBack || function () {};
        this.onEdge = opts.onEdge || function () {};
        this.onKey = opts.onKey || null;
        this.onLongPress = opts.onLongPress || null;
        this.cross = opts.cross || 3;
        if (this.onLongPress) {
            var self = this;
            this.longOk = function () { if (self.current()) self.onLongPress(self.index, self.current()); };
            this.canHold = opts.canHold ? function () { return opts.canHold(self.index); } : null;
        }
    }
    Nav.prototype.setTiles = function (tiles, keep) {
        var prev = this.current();
        if (prev) prev.classList.remove("is-focused");
        this.tiles = tiles;
        for (var t = 0; t < tiles.length; t++) if (tiles[t]) tiles[t]._tvNav = this;     // js/touch.js: a tap acts on this tile
        var i = typeof keep === "number" ? keep : (keep && this.index >= 0 ? Math.min(this.index, tiles.length - 1) : 0);
        this.index = -1;
        if (tiles.length) this.focus(Math.max(0, Math.min(i, tiles.length - 1)));
    };
    Nav.prototype.current = function () { return this.tiles[this.index] || null; };
    Nav.prototype.focus = function (i) {
        if (i < 0 || i >= this.tiles.length) return;
        var prev = this.tiles[this.index];
        if (prev) prev.classList.remove("is-focused");
        this.index = i;
        TV.lift(this.tiles[i]);
        this.tiles[i].classList.add("is-focused");
        this.onFocus(i, this.tiles[i]);
    };
    Nav.prototype.blur = function () { var c = this.current(); if (c) c.classList.remove("is-focused"); };
    Nav.prototype.refocus = function () { var c = this.current(); if (c) { c.classList.add("is-focused"); this.onFocus(this.index, c); } };
    function box(el) { var r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
    function gap(p, a, b) { return p < a ? a - p : (p > b ? p - b : 0); }
    Nav.prototype.neighbour = function (dir) {
        var from = this.current();
        if (!from) return -1;
        var a = box(from), best = -1, bestScore = Infinity;
        for (var i = 0; i < this.tiles.length; i++) {
            if (i === this.index) continue;
            var c = box(this.tiles[i]), dx = c.x - a.x, dy = c.y - a.y, primary, cross, ok;
            switch (dir) {
                case "left":  ok = dx < -4; primary = -dx; cross = gap(a.y, c.t, c.b) * this.cross + Math.abs(dy) * 0.3; break;
                case "right": ok = dx > 4;  primary = dx;  cross = gap(a.y, c.t, c.b) * this.cross + Math.abs(dy) * 0.3; break;
                case "up":    ok = dy < -4; primary = -dy; cross = gap(a.x, c.l, c.r) * this.cross + Math.abs(dx) * 0.3; break;
                case "down":  ok = dy > 4;  primary = dy;  cross = gap(a.x, c.l, c.r) * this.cross + Math.abs(dx) * 0.3; break;
            }
            if (!ok) continue;
            var score = primary + cross;
            if (score < bestScore) { bestScore = score; best = i; }
        }
        return best;
    };
    Nav.prototype.move = function (dir) {
        var n = this.neighbour(dir);
        if (n !== -1) { this.focus(n); TV.sound.tick(); return true; }
        if (this.onEdge(dir) !== true) TV.sound.edge();
        return false;
    };
    Nav.prototype.ok = function () { if (this.current()) this.onSelect(this.index, this.current()); };
    Nav.prototype.key = function (code, e) {
        if (this.onKey && this.onKey(code, e) === true) return;
        switch (code) {
            case KEY.LEFT: this.move("left"); break;
            case KEY.RIGHT: this.move("right"); break;
            case KEY.UP: this.move("up"); break;
            case KEY.DOWN: this.move("down"); break;
            default: if (TV.isBack(code)) this.onBack();
        }
    };
    TV.Nav = Nav;

    // Mouse (PC preview): click = focus + OK on a Nav's tile
    global.addEventListener("click", function (e) {
        var s = top();
        if (!s || !s.tiles) return;
        for (var el = e.target; el && el !== document; el = el.parentNode) {
            var i = s.tiles.indexOf(el);
            if (i !== -1) { s.focus(i); s.ok(); return; }
        }
    }, false);
    global.addEventListener("blur", stopHorizHold, false);
})(window);
