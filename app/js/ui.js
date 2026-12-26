/* ============================================================
   ui.js: interface pieces shared by the screens.
   - VList: a long vertical list (categories, channels) that only builds
     the rows near the focus: 5,000 channels scroll as fast as 50.
   - Strip: a row of cards (Home, search, episodes), scrolled tvOS style.
   - Grid: covers in 7 columns, built row by row as you go down.
   - Cards: cover, wide picture, channel (logo + what's on + progress).
   - Backdrop, menu (OK held), alert, text input (the screen's keyboard).
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, el = TV.el, esc = TV.esc, T = TV.t;

    /* ---------- backdrop ---------- */
    var bgFlip = false, bgUrl = "", bgTimer = null, bgPoster = false;
    TV.bg = function (url, mode) {
        url = TV.bgUrl ? TV.bgUrl(url, mode === "poster") : TV.sized(url, mode === "poster" ? "w780" : "original");
        var b = TV.$("bg");
        b.classList.toggle("is-dark", mode === "dark");
        var poster = mode === "poster";
        if (url === bgUrl && poster === bgPoster) return;
        bgPoster = poster;
        bgUrl = url;
        TV.uncalm(bgTimer);
        if (!url) {
            var a0 = TV.$("bgImgA"), o0 = TV.$("bgImgB");
            if (a0) a0.classList.remove("is-on");
            if (o0) o0.classList.remove("is-on");
            return;
        }
        bgTimer = TV.calm(function () {
            var a = TV.$(bgFlip ? "bgImgA" : "bgImgB"), o = TV.$(bgFlip ? "bgImgB" : "bgImgA");
            var im = new Image();
            im.onload = function () {
                var swap = function () {
                    if (bgUrl !== url) return;
                    TV.calm(function () {
                        if (bgUrl !== url) return;
                        if (TV.mark) TV.mark("bg");
                        a.classList.toggle("is-poster-bg", bgPoster);
                        a.style.backgroundImage = TV.cssUrl(url);
                        a.classList.add("is-on"); o.classList.remove("is-on");
                        bgFlip = !bgFlip;
                    }, 380);
                };
                if (im.decode) im.decode().then(swap, swap); else swap();
            };
            im.src = url;
        }, 380);
    };

    /* ---------- VList ----------
       Rows are placed at their own height (absolute positions): moving one row adds the one coming into view
       and removes the one leaving it, nothing else is rebuilt. Only the row that loses the focus and the one
       that gets it change class. */
    function VList(opts) {
        this.clip = opts.clip;
        this.inner = el("div", "live__list");
        this.inner.style.position = "relative";
        this.clip.appendChild(this.inner);
        this.rowH = opts.rowH;
        this.render = opts.render;
        this.onFocus = opts.onFocus || function () {};
        this.top = opts.top || 0;
        this.items = [];
        this.index = 0;
        this.scroll = 0;
        this.active = false;
        this.rows = {};
        this.marked = -1;
        this.viewH = opts.viewH || 900;
        this.inner._vlist = this;
    }
    VList.prototype.setScrollPx = function (y) {
        var n = this.items.length, rowH = this.rowH;
        if (!n) return 0;
        var vh = (this.clip && this.clip.clientHeight) || this.viewH;
        var max = Math.max(0, this.top + n * rowH - vh + rowH * 0.5);
        y = TV.clamp(y, 0, max);
        this.scroll = y;
        var first = Math.max(0, Math.floor((y - this.top) / rowH) - 3), last = Math.min(n, Math.ceil((y + vh - this.top) / rowH) + 3);
        for (var k in this.rows) { var i = +k; if (i < first || i >= last) { this.inner.removeChild(this.rows[k]); delete this.rows[k]; if (i === this.marked) this.marked = -1; } }
        for (var j = first; j < last; j++) if (!this.rows[j]) this.makeRow(j);
        this.inner.style.transform = "translate3d(0, " + (-y).toFixed(1) + "px, 0)";
        return y;
    };
    VList.prototype.set = function (items, index) {
        this.items = items || [];
        this.index = TV.clamp(index || 0, 0, Math.max(0, this.items.length - 1));
        this.inner.innerHTML = "";
        this.rows = {}; this.marked = -1;
        this.inner.style.height = (this.top + this.items.length * this.rowH) + "px";
        this.scroll = Math.max(0, this.top + this.index * this.rowH - this.viewH / 3);
        this.draw();
    };
    VList.prototype.current = function () { return this.items[this.index]; };
    VList.prototype.makeRow = function (i) {
        var r = this.render(this.items[i], i);
        r._idx = i; r._item = this.items[i];
        r.style.position = "absolute"; r.style.left = "0"; r.style.right = "0";
        r.style.top = (this.top + i * this.rowH) + "px";
        this.rows[i] = r;
        this.inner.appendChild(r);
        return r;
    };
    VList.prototype.draw = function () {
        var n = this.items.length, rowH = this.rowH, y = this.top + this.index * rowH, s = this.scroll;
        if (y - s > this.viewH - rowH * 2.2) s = y - this.viewH + rowH * 2.2;
        if (y - s < rowH * 1.2) s = Math.max(0, y - rowH * 1.2);
        this.scroll = s;
        var first = Math.max(0, Math.floor((s - this.top) / rowH) - 3), last = Math.min(n, Math.ceil((s + this.viewH - this.top) / rowH) + 3);
        for (var k in this.rows) { var i = +k; if (i < first || i >= last) { this.inner.removeChild(this.rows[k]); delete this.rows[k]; if (i === this.marked) this.marked = -1; } }
        for (var j = first; j < last; j++) if (!this.rows[j]) this.makeRow(j);
        this.inner.style.transform = "translateY(" + (-s) + "px)";
        this.mark();
    };
    VList.prototype.mark = function () {
        var old = this.rows[this.marked];
        if (old) { old.classList.remove("is-focused"); old.classList.remove("is-current"); }
        var row = this.rows[this.index];
        if (row) { TV.lift(row); row.classList.toggle("is-focused", this.active); row.classList.toggle("is-current", !this.active); }
        this.marked = this.index;
    };
    VList.prototype.setHead = function (node) { this.head = node; };
    VList.prototype.focus = function (i, silent) {
        if (!this.items.length) return false;
        i = TV.clamp(i, 0, this.items.length - 1);
        var moved = i !== this.index;
        this.index = i;
        this.draw();
        if (!silent) this.onFocus(this.index, this.current());
        return moved;
    };
    VList.prototype.move = function (d) {
        if (!this.items.length) return false;
        var i = this.index + d;
        if (i < 0 || i >= this.items.length) {
            if (Math.abs(d) > 1) i = TV.clamp(i, 0, this.items.length - 1);
            else return false;
        }
        if (i === this.index) return false;
        this.focus(i);
        TV.sound.tick();
        return true;
    };
    VList.prototype.setActive = function (on) { this.active = on; this.mark(); };
    /* The rows on screen made again (new guide data): the others are made when they come into view */
    VList.prototype.refresh = function () {
        // a row that can update itself (row._update, js/live.js: programme, progress, playing) is kept; others made again
        for (var k in this.rows) {
            var r = this.rows[k];
            if (r._update && r._item === this.items[k]) { r._update(); continue; }
            this.inner.removeChild(r); delete this.rows[k];
            if (+k === this.marked) this.marked = -1;
        }
        this.draw();
    };
    VList.prototype.rowOf = function (i) { return this.rows[i] || null; };
    TV.VList = VList;

    /* ---------- HList: a long row of cards (Live TV channels), built as it scrolls ---------- */
    function HList(opts) {
        this.clip = opts.clip;
        this.inner = opts.inner || el("div");
        if (!opts.inner) this.clip.appendChild(this.inner);
        this.step = opts.step; this.viewW = opts.viewW || 1728;
        this.render = opts.render; this.onFocus = opts.onFocus || function () {};
        this.items = []; this.index = 0; this.scroll = 0; this.active = false; this.cards = {}; this.marked = -1; this.spare = null;
        this.anchorIdx = 0; this.anchorId = "";
        this.onWindow = opts.onWindow || null;
        this.inner._hlist = this;
    }
    HList.prototype.liveViewW = function () {
        if (document.body && document.body.classList.contains("is-mobile") && document.documentElement && document.documentElement.clientWidth) {
            return Math.max(320, document.documentElement.clientWidth - (document.body.classList.contains("is-portrait") ? 48 : 96));
        }
        return this.viewW;
    };
    HList.prototype.setScrollPx = function (x) {
        var n = this.items.length, step = this.step, vw = this.liveViewW();
        if (!n) return 0;
        var max = Math.max(0, n * step - vw + step * 0.4);
        x = TV.clamp(x, 0, max);
        this.scroll = x;
        var first = Math.max(0, Math.floor(x / step) - 1), last = Math.min(n, Math.ceil((x + vw) / step) + 2);
        this.fill(first, last, true);
        this.inner.style.transform = "translate3d(" + (-x).toFixed(1) + "px, 0, 0)";
        if (this.onWindow) this.onWindow(Math.max(0, first - 4), Math.min(n, last + 6));
        return x;
    };
    HList.prototype.set = function (items, index) {
        this.items = items || []; this.index = TV.clamp(index || 0, 0, Math.max(0, this.items.length - 1));
        this.inner.innerHTML = ""; this.cards = {}; this.marked = -1;
        this.draw();
    };
    HList.prototype.current = function () { return this.items[this.index]; };
    HList.prototype.draw = function () {
        var n = this.items.length, step = this.step;
        // The focused card stays second from the left once the row has moved, as in the Apple TV app
        this.scroll = Math.max(0, Math.min((this.index - 1) * step, n * step - this.viewW + step * 0.4));
        if (this.scroll < 0 || n * step <= this.viewW) this.scroll = 0;
        // The cards on screen now; spare cards on each side a moment later, once the move is drawn
        var first = Math.max(0, Math.floor(this.scroll / step)), last = Math.min(n, Math.ceil((this.scroll + this.viewW) / step) + 1);
        if (TV.mark) for (var m = first; m < last; m++) if (!this.cards[m]) { TV.mark("make"); break; }
        this.fill(first, last, false);
        this.inner.style.transform = "translateX(" + (-this.scroll) + "px)";
        this.mark();
        var self = this;
        TV.uncalm(this.spare);
        this.spare = TV.calm(function () {
            var a = Math.max(0, first - 3), b = Math.min(n, last + 4), todo = [];
            for (var k in self.cards) { var i = +k; if (i < a || i >= b) { self.inner.removeChild(self.cards[k]); delete self.cards[k]; if (i === self.marked) self.marked = -1; } }
            for (var j = a; j < b; j++) if (!self.cards[j]) todo.push(j);
            var gen = self.gen = (self.gen || 0) + 1;
            (function step() {
                if (self.gen !== gen || !todo.length) return;
                var x = todo.shift();
                if (Date.now() - TV.keyAt < 300) return;   // a new move started: the next calm moment goes on
                if (TV.mark) TV.mark("spare");
                self.fill(x, x + 1, false);
                requestAnimationFrame(step);
            })();
        }, 320);
        if (this.onWindow) this.onWindow(Math.max(0, first - 6), Math.min(n, last + 10));
    };
    HList.prototype.fill = function (first, last, prune) {
        if (prune) for (var k in this.cards) { var i = +k; if (i < first || i >= last) { this.inner.removeChild(this.cards[k]); delete this.cards[k]; if (i === this.marked) this.marked = -1; } }
        for (var j = first; j < last; j++) if (!this.cards[j]) {
            var c = this.render(this.items[j], j);
            c._idx = j;
            c.style.left = (j * this.step) + "px";
            this.cards[j] = c; this.inner.appendChild(c);
            if (j === this.index && this.active) { c.classList.add("is-focused"); this.marked = j; }
        }
    };
    HList.prototype.mark = function () {
        var old = this.cards[this.marked];
        if (old) old.classList.remove("is-focused");
        var c = this.cards[this.index];
        if (c) TV.lift(c);
        if (c && this.active) c.classList.add("is-focused");
        this.marked = this.index;
    };
    HList.prototype.focus = function (i, silent) {
        if (!this.items.length) return;
        this.index = TV.clamp(i, 0, this.items.length - 1);
        this.draw();
        if (!silent) this.onFocus(this.index, this.current());
    };
    HList.prototype.move = function (d) {
        var i = this.index + d;
        if (i < 0 || i >= this.items.length) return false;
        this.focus(i); TV.sound.tick();
        return true;
    };
    HList.prototype.setActive = function (on) { this.active = on; var c = this.cards[this.index]; if (c) c.classList.toggle("is-focused", on); this.marked = this.index; };
    HList.prototype.refresh = function () { for (var k in this.cards) this.inner.removeChild(this.cards[k]); this.cards = {}; this.marked = -1; this.draw(); };
    TV.HList = HList;

    /* ---------- Strip (a row of cards) ---------- */
    function Strip(opts) {
        this.root = el("div", "row");
        this.kind = opts.kind || "poster";
        this.items = opts.items || [];
        this.make = opts.make;
        this.onFocus = opts.onFocus || function () {};
        this.onSelect = opts.onSelect || function () {};
        this.onLong = opts.onLong || null;
        this.artGate = opts.artGate || null;      // false: the row's pictures wait (a Home row far from the focus)
        this.preloadAll = !!opts.preloadAll;      // Home rows (15 tiles): build and load all tile images so scrolling never hits blank placeholders
        this.index = 0; this.scroll = 0; this.active = false;
        this._holdDir = 0; this._cruiseTimer = null; this._tapQueue = 0; this._tapAt = 0; this._lastStepAt = 0; this._cruising = false; this._shownIdx = -1;
        this.gap = opts.gap || 36;
        this.left = opts.left === undefined ? 96 : opts.left;
        this.customLeft = opts.left !== undefined;
        this.width = opts.width || 1920;
        if (opts.title) this.root.appendChild(el("div", "row__title", esc(opts.title) + (opts.sub ? " <small>" + esc(opts.sub) + "</small>" : "")));
        this.clipEl = el("div", "row__clip");
        this.clipEl.style.setProperty("--row-h", (opts.height || 300) + "px");
        this.strip = el("div", "row__strip");
        if (this.customLeft) this.strip.style.left = this.left + "px";
        this.clipEl.appendChild(this.strip);
        this.root.appendChild(this.clipEl);
        this.root._strip = this;
        this.strip._strip = this;
        this.cards = [];
        this.build();
    }
    Strip.prototype.build = function () {
        this.stopGlide(); this.clearWave();
        this.strip.innerHTML = ""; this.cards = []; this._cw = 0; this._lazySlot = -1;
        this.grow(this.preloadAll ? this.items.length : 9);
        this.lazy();
    };
    /* Cards are made as the row is scrolled: a Home with 15 rows does not make 400 cards at once */
    Strip.prototype.grow = function (upTo) {
        for (var i = this.cards.length; i < Math.min(this.items.length, upTo); i++) {
            var c = this.make(this.items[i], i);
            c._idx = i;
            this.cards.push(c); this.strip.appendChild(c);
        }
    };
    Strip.prototype.cardW = function () {         // measured once: reading it on every press made the screen lay out again
        if (!this._cw && this.cards[0]) this._cw = this.cards[0].offsetWidth;
        return this._cw || 230;
    };
    Strip.prototype.step = function () {
        if (!this._step && this.cards.length > 1 && this.cards[1].offsetLeft > this.cards[0].offsetLeft) this._step = this.cards[1].offsetLeft - this.cards[0].offsetLeft;
        return this._step || (this.cardW() + this.gap);
    };
    var mobViewW = 0;
    TV.onLayout = TV.onLayout || [];
    TV.onLayout.push(function () { mobViewW = 0; });
    Strip.prototype.viewW = function () {
        if (!document.body || !document.body.classList.contains("is-mobile")) return this.width;
        if (!mobViewW) mobViewW = (document.documentElement && document.documentElement.clientWidth) || this.width;
        return mobViewW;
    };
    Strip.prototype.leftPad = function () {
        if (this.customLeft) return this.left;
        if (document.body && document.body.classList.contains("is-portrait")) return 24;
        if (document.body && document.body.classList.contains("is-mobile-land")) return 48;
        return this.left;
    };
    Strip.prototype.lazy = function (forceAll) {
        if (this.preloadAll) {
            if (!forceAll && this.artGate && !this.artGate()) return;
            if (this.cards.length < this.items.length) this.grow(this.items.length);
            for (var a = 0; a < this.cards.length; a++) {
                var ac = this.cards[a];
                if (ac && ac._art && !ac._loaded) {
                    ac._loaded = true;
                    ac._art();
                }
            }
            return;
        }
        var w = this.step(), vw = this.viewW(), first = Math.floor(this.scroll / w) - 1, last = first + Math.ceil(vw / w) + 5;
        var keepLo = first - 10, keepHi = last + 10;
        for (var i = 0; i < this.cards.length; i++) {
            var c = this.cards[i];
            if (!c) continue;
            if (i >= first && i < last) {
                if (c._art && !c._loaded && (!this.artGate || this.artGate())) { c._loaded = true; c._art(); }
            } else if (c._loaded && (i < keepLo || i > keepHi)) {
                TV.card.release(c);
            }
        }
    };
    var STEP_MS = 245, RAPID_TAP_MS = 420;
    function waveAllowed() {
        var b = document.body;
        return !!(b && !b.classList.contains("reduce-motion"));
    }
    Strip.prototype.clearWave = function () {
        if (!this._wave || !this._wave.length) return;
        for (var i = 0; i < this._wave.length; i++) {
            var c = this._wave[i];
            if (!c) continue;
            c.classList.remove("is-wave");
            c.style.transform = "";
            c.style.zIndex = "";
        }
        this._wave = null;
    };
    Strip.prototype.setCruising = function (on) {
        on = !!on;
        if (this._cruising === on) return;
        this._cruising = on;
        TV.waveMoving = on;
        TV.waveCruising = on;
        if (this.root && this.root.classList) this.root.classList.toggle("is-cruising", on);
    };
    Strip.prototype.stopGlide = function () {
        if (this._cruiseTimer) { clearTimeout(this._cruiseTimer); this._cruiseTimer = null; }
        this._holdDir = 0;
        this._tapQueue = 0;
        this.setCruising(false);
    };
    Strip.prototype.flushTapQueue = function () {
        if (!this._tapQueue) return;
        var target = TV.clamp(this.index + this._tapQueue, 0, this.items.length - 1);
        this.focus(target);
    };
    Strip.prototype.desiredScroll = function (pos) {
        var w = this.step(), max = this.maxScroll();
        if (max <= 0) return 0;
        var touch = document.body && document.body.classList.contains("is-touch");
        var pad = this.leftPad(), vw = this.viewW(), right = vw - pad - (vw < 900 ? 40 : 140);
        var anchor = touch ? 0 : Math.min(w * 1.15, Math.max(0, right - w) * 0.28);
        return TV.clamp(pos * w - anchor, 0, max);
    };
    Strip.prototype._stepFocus = function (i, silent) {
        if (!this.cards.length) return;
        this.clearWave();
        if (this._refit && this.strip.offsetParent) {
            this.index = TV.clamp(i, 0, this.cards.length - 1);
            this.relayout();
            if (!silent) { this._shownIdx = this.index; this.onFocus(this.index, this.items[this.index], this.cards[this.index]); }
            return;
        }
        if (i >= this.cards.length - 4) this.grow(i + 9);
        i = TV.clamp(i, 0, this.cards.length - 1);
        var c = this.cards[i];
        var w = this.step(), x = i * w;
        if (this.cards[this.index] && this.cards[this.index] !== c) this.cards[this.index].classList.remove("is-focused");
        this.index = i;
        for (var li = i - 2; li <= i + 2; li++) if (this.cards[li]) TV.lift(this.cards[li]);
        if (this.active) { glow(c); c.classList.add("is-focused"); }
        this.scroll = this.desiredScroll(i);
        this.dragPos = this.walkEnd && this.scroll >= this.maxScroll() - 1 ? Math.max(this.scroll, x) : this.scroll;
        this.strip.style.transform = "translate3d(" + (-this.scroll) + "px, 0, 0)";
        this.lazy();
        if (!silent) { this._shownIdx = i; this.onFocus(i, this.items[i], c); }
    };
    Strip.prototype._scheduleCruise = function () {
        if (this._cruiseTimer) return;
        var self = this;
        var wait = Math.max(0, STEP_MS - (Date.now() - (this._lastStepAt || 0)));
        this._cruiseTimer = setTimeout(function () {
            self._cruiseTimer = null;
            self._pumpCruise();
        }, wait);
    };
    Strip.prototype._pumpCruise = function () {
        if (!this.active || !this.cards.length) { this.stopGlide(); return; }
        var d = 0;
        if (this._holdDir !== 0) {
            d = this._holdDir;
            TV.keyAt = Date.now();
        } else if (this._tapQueue !== 0) {
            d = this._tapQueue > 0 ? 1 : -1;
            this._tapQueue -= d;
        } else {
            this.setCruising(false);
            return;
        }
        var nextIdx = this.index + d;
        if (nextIdx < 0 || nextIdx >= this.items.length) {
            this._holdDir = 0;
            this._tapQueue = 0;
            this.setCruising(false);
            TV.sound.edge();
            return;
        }
        var isLast = this._holdDir === 0 && this._tapQueue === 0;
        // On the final landing step, exit linear cruise so the GPU compositor eases smoothly into place
        this.setCruising(!isLast && waveAllowed());
        this._lastStepAt = Date.now();
        this._stepFocus(nextIdx, false);
        TV.sound.tick();
        if (!isLast) this._scheduleCruise();
    };
    Strip.prototype.holdHoriz = function (dir) {
        if (dir !== 0) {
            if (!this.active || !this.cards.length || !waveAllowed()) return false;
            if ((dir < 0 && this.index <= 0) || (dir > 0 && this.index >= this.items.length - 1)) return false;
            this._holdDir = dir;
            this._tapQueue = 0;
            this.setCruising(true);
            this._scheduleCruise();
            return true;
        }
        if (this._holdDir !== 0) {
            this._holdDir = 0;
            if (this._cruiseTimer) { clearTimeout(this._cruiseTimer); this._cruiseTimer = null; }
            this.setCruising(false);
        }
        return true;
    };
    // Lightweight touch-drag emphasis for mobile finger swipes only
    Strip.prototype.applyWave = function (pos) {
        if (!this.active || !waveAllowed() || !this.cards.length) { this.clearWave(); return; }
        var lo = TV.clamp(Math.floor(pos) - 1, 0, this.cards.length - 1);
        var hi = TV.clamp(Math.ceil(pos) + 1, 0, this.cards.length - 1);
        if (this._wave) {
            for (var k = 0; k < this._wave.length; k++) {
                var p = this._wave[k];
                if (p && (p._idx < lo || p._idx > hi)) { p.classList.remove("is-wave"); p.style.transform = ""; }
            }
        }
        var next = [];
        for (var i = lo; i <= hi; i++) {
            var c = this.cards[i];
            if (!c) continue;
            var ad = Math.abs(i - pos);
            var w = ad >= 1 ? 0 : 0.5 * (1 + Math.cos(Math.PI * ad));
            if (!c.classList.contains("is-wave")) c.classList.add("is-wave");
            c.style.transform = w > 0.003 ? "scale(" + (1 + 0.07 * w).toFixed(4) + ")" : "scale(1)";
            next.push(c);
        }
        this._wave = next;
    };
    Strip.prototype.focus = function (i, silent) {
        this.stopGlide();
        this._stepFocus(i, silent);
    };
    Strip.prototype.setActive = function (on) {
        on = !!on;
        if (!on && !this.active) return;
        this.active = on;
        if (!on) { this.stopGlide(); this.clearWave(); }
        if (this.root && this.root.classList) this.root.classList.toggle("is-active", on);
        var c = this.cards[this.index];
        if (c) c.classList.toggle("is-focused", on);
        if (on) this.focus(this.index);
    };
    // Unified 100% GPU compositor navigation: single taps, rapid 2-3 taps, and press-and-hold all run on
    // Chromium's compositor thread with zero 60fps JS rAF loop and immediate focus outline on every card.
    Strip.prototype.move = function (d) {
        var now = Date.now();
        if (waveAllowed() && this.active) {
            if (this._cruising || this._cruiseTimer || (this._tapAt && (now - this._tapAt) < RAPID_TAP_MS)) {
                if ((this._tapQueue > 0 && d < 0) || (this._tapQueue < 0 && d > 0)) this._tapQueue = 0;
                var target = this.index + this._tapQueue + d;
                if (target < 0 || target >= this.items.length) return false;
                this._tapQueue += d;
                this._tapAt = now;
                this._scheduleCruise();
                return true;
            }
        }
        var i = this.index + d;
        if (i < 0 || i >= this.items.length) return false;
        this._tapAt = now;
        this._lastStepAt = now;
        this.focus(i);
        TV.sound.tick();
        return true;
    };
    Strip.prototype.maxScroll = function () {
        return Math.max(0, this.items.length * this.step() - (this.viewW() - this.leftPad() * 2));
    };
    /* A finger's drag (js/touch.js): the card at the row's start is the one in focus. A row made with walkEnd
       (js/vodview.js Home rows) goes on past its end: the row stands still and the focus walks on over its last
       cards, one card a card's width of drag, so every title reaches the focus (and its plot shows at the top).
       Returns where the drag is (beyond the row's end on such a row). */
    Strip.prototype.setScrollPx = function (x) {
        if (!this.items.length) return 0;
        this.stopGlide();
        var w = this.step(), vw = this.viewW();
        var max = this.maxScroll(), vmax = this.walkEnd ? Math.max(max, (this.items.length - 1) * w) : max;
        x = TV.clamp(x, 0, vmax);
        var vis = Math.min(x, max);
        var need = Math.ceil((vis + vw) / w) + 5;
        if (this.walkEnd && x > max) need = this.items.length;
        if (need > this.cards.length) this.grow(need);
        this.scroll = vis;
        this.dragPos = x;
        this._pos = x / w;
        this.strip.style.transform = "translate3d(" + (-vis).toFixed(1) + "px, 0, 0)";
        var slot = Math.floor(vis / w);
        if (slot !== this._lazySlot) { this._lazySlot = slot; this.lazy(); }
        var lead = TV.clamp(Math.round(x / w), 0, this.cards.length - 1);
        if (lead !== this.index) {
            if (this.cards[this.index]) this.cards[this.index].classList.remove("is-focused");
            this.index = lead;
            this._shownIdx = lead;
            if (this.active && this.cards[lead]) { glow(this.cards[lead]); this.cards[lead].classList.add("is-focused"); }
            this.onFocus(lead, this.items[lead], this.cards[lead]);
        }
        if (TV.touchMoving) this.applyWave(x / w); else this.clearWave();
        return x;
    };
    /* Where a drag comes to rest: a card exactly at the row's start (the focus) */
    Strip.prototype.snapPx = function (x) {
        var w = this.step();
        return Math.round(Math.max(0, x) / w) * w;
    };
    Strip.prototype.current = function () { return this.items[this.index]; };
    /* The layout's size changed (a rotation, split screen; js/touch.js TV.onLayout): the card step is measured again and the
       card in focus is put back on screen at once, no slide. 1.5.0.12 kept the old scroll: after a rotation the focused
       card sat at x = 968 on a 720 px wide screen until the next move (1.5.0.12 audit R1). On a touch screen the focused
       card goes back to the row's start, where a finger's drag counts from. */
    Strip.prototype.relayout = function () {
        this._cw = 0; this._step = 0;
        if (!this.items.length || !this.cards.length) return;
        // a row not on screen now (a view under the title page): measured when it is next focused
        if (!this.strip.offsetParent) { this._refit = true; return; }
        this._refit = false;
        var touch = document.body && document.body.classList.contains("is-touch"), i = TV.clamp(this.index, 0, this.cards.length - 1);
        var max = this.maxScroll();
        this.scroll = touch ? Math.min(i * this.step(), max) : TV.clamp(this.scroll, 0, max);
        var st = this.strip.style;
        st.transition = "none";
        this.focus(i, true);
        void this.strip.offsetWidth;
        st.transition = "";
    };
    /* A new list for the row, its cards kept by title: a title still there keeps its card (and its picture), the new
       ones are made, the ones gone leave; the focus stays on its title. 1.5.0.4 made the whole row again when one title
       was added (the covers went blank and came back). reuse(card, item) updates a kept card for its new item. */
    Strip.prototype.setItems = function (items, reuse) {
        var idOf = function (x) { return (x && (x.id || (x.item && x.item.id))) || ""; };
        var self = this, cur = this.items[this.index], curId = idOf(cur), old = {};
        this.cards.forEach(function (c, i) { var k = idOf(self.items[i]); if (k && !old[k]) old[k] = c; });
        var n = this.preloadAll ? items.length : Math.min(items.length, Math.max(this.cards.length, 9)), cards = [];
        for (var i = 0; i < n; i++) {
            var k = idOf(items[i]), c = k && old[k];
            if (c) { delete old[k]; if (reuse && reuse(c, items[i]) === false) { if (c._loaded) TV.card.release(c); c = null; } }
            if (!c) { c = this.make(items[i], i); c._loaded = false; }
            c._idx = i;
            cards.push(c);
        }
        var at = this.strip.firstChild;
        cards.forEach(function (c) { if (c === at) at = at.nextSibling; else self.strip.insertBefore(c, at); });
        while (at) { var nx = at.nextSibling; this.strip.removeChild(at); at = nx; }
        for (var gone in old) if (old[gone]._loaded) TV.card.release(old[gone]);   // cards that left: their pictures go
        this.items = items; this.cards = cards; this._lazySlot = -1;
        var ni = -1;
        if (curId) for (var j = 0; j < items.length; j++) if (idOf(items[j]) === curId) { ni = j; break; }
        if (ni < 0) ni = Math.min(this.index, items.length - 1);
        for (var q = 0; q < cards.length; q++) if (q !== ni) cards[q].classList.remove("is-focused");
        if (ni >= 0) { if (ni >= this.cards.length) this.grow(ni + 3); this.focus(ni, true); }
        else this.lazy();
    };
    TV.Strip = Strip;

    /* ---------- Grid (covers, 7 columns) ---------- */
    function Grid(opts) {
        this.clip = opts.clip;
        this.inner = el("div", "vod__gridin");
        this.inner.style.display = "block";
        this.clip.appendChild(this.inner);
        this.baseCols = opts.cols || 7;
        this.baseCw = opts.cw || 256; this.baseCh = opts.ch || 440;
        this.baseViewH = opts.viewH || 840;
        this.autoCols = !!opts.autoCols;
        this.make = opts.make;
        this.onFocus = opts.onFocus || function () {};
        this.items = []; this.index = 0; this.scroll = 0; this.active = false; this.cards = {}; this.marked = -1; this.spare = null;
        this.anchorIdx = 0; this.anchorId = "";
        this.syncMetrics();
        this.inner._grid = this;
    }
    Grid.prototype.syncMetrics = function () {
        var b = document.body;
        if (b && b.classList.contains("is-portrait")) {
            var docW = (document.documentElement && document.documentElement.clientWidth) || 720;
            var vw = (this.clip && this.clip.clientWidth) || (this.autoCols ? Math.round(docW * 0.72) - 24 : docW - 48);
            this.cols = vw < 580 ? 2 : 3;
            this.cw = Math.floor(vw / this.cols);
            this.ch = vw < 580 ? 378 : 392;
            this.viewH = (this.clip && this.clip.clientHeight) || 1200;
        } else if (b && b.classList.contains("is-mobile-land")) {
            var docLW = (document.documentElement && document.documentElement.clientWidth) || 1560;
            var lw = (this.clip && this.clip.clientWidth) || (this.autoCols ? Math.round(docLW * 0.74) - 52 : docLW - 96);
            this.cols = Math.max(3, Math.min(7, Math.floor(lw / 228)));
            this.cw = Math.floor(lw / this.cols);
            this.ch = 392;
            this.viewH = (this.clip && this.clip.clientHeight) || 560;
        } else if (this.autoCols) {
            var tw = (this.clip && this.clip.clientWidth) || 1400;
            this.cols = Math.max(4, Math.min(this.baseCols, Math.floor(tw / this.baseCw)));
            this.cw = Math.floor(tw / this.cols);
            this.ch = this.baseCh;
            this.viewH = (this.clip && this.clip.clientHeight) || this.baseViewH;
        } else {
            this.cols = this.baseCols;
            this.cw = this.baseCw;
            this.ch = this.baseCh;
            this.viewH = this.baseViewH;
        }
    };
    /* Back on the grid (a title page closed): laid out again only if its size changed; otherwise its cards stay as they
       are (1.5.0.4 made all of them again, and every cover went blank for a moment) */
    Grid.prototype.refit = function () {
        var o = [this.cols, this.cw, this.ch, this.viewH];
        this.syncMetrics();
        if (this.inner.firstChild && o[0] === this.cols && o[1] === this.cw && o[2] === this.ch && o[3] === this.viewH) { this.draw(); return false; }
        this.cols = o[0]; this.cw = o[1]; this.ch = o[2]; this.viewH = o[3];
        this.relayout();
        return true;
    };
    Grid.prototype.relayout = function () {
        var oldCols = this.cols || 1, oldCh = this.ch || 440, oldScroll = this.scroll || 0;
        var visIdx = this.anchorIdx > 0 ? this.anchorIdx : Math.min(Math.max(0, this.items.length - 1), Math.floor(oldScroll / oldCh) * oldCols);
        if (this.anchorId && this.items.length) {
            for (var ai = 0; ai < this.items.length; ai++) {
                if (this.items[ai] && this.items[ai].id === this.anchorId) { visIdx = ai; break; }
            }
        }
        this.syncMetrics();
        if (!this.items.length) return;
        this.inner.innerHTML = ""; this.cards = {}; this.marked = -1;
        this.inner.style.height = Math.ceil(this.items.length / this.cols) * this.ch + "px";
        if (oldScroll > 0 || visIdx > 0) {
            var rows = Math.ceil(this.items.length / this.cols);
            var max = Math.max(0, rows * this.ch - this.viewH + 120);
            this.scroll = TV.clamp(Math.floor(visIdx / this.cols) * this.ch, 0, max);
            var seeFirst = Math.max(0, Math.floor(this.scroll / this.ch) - 1), seeLast = Math.ceil((this.scroll + this.viewH) / this.ch) + 2;
            this.fill(seeFirst, seeLast, true);
            this.inner.style.transform = "translate3d(0, " + (-this.scroll).toFixed(1) + "px, 0)";
        } else {
            this.draw();
        }
    };
    Grid.prototype.setScrollPx = function (y) {
        if (!this.items.length) return 0;
        var rows = Math.ceil(this.items.length / this.cols);
        var max = Math.max(0, rows * this.ch - this.viewH + 120);
        y = TV.clamp(y, 0, max);
        this.scroll = y;
        var topIdx = Math.min(this.items.length - 1, Math.max(0, Math.floor((y + this.ch * 0.25) / this.ch) * this.cols));
        this.anchorIdx = topIdx;
        this.anchorId = (this.items[topIdx] && this.items[topIdx].id) || "";
        var seeFirst = Math.max(0, Math.floor(y / this.ch) - 1), seeLast = Math.ceil((y + this.viewH) / this.ch) + 2;
        this.fill(seeFirst, seeLast, true);
        this.inner.style.transform = "translate3d(0, " + (-y).toFixed(1) + "px, 0)";
        return y;
    };
    Grid.prototype.set = function (items, index) {
        this.syncMetrics();
        this.items = items || []; this.index = TV.clamp(index || 0, 0, Math.max(0, this.items.length - 1));
        this.anchorIdx = this.index;
        this.anchorId = (this.items[this.index] && this.items[this.index].id) || "";
        this.scroll = 0; this.inner.innerHTML = ""; this.cards = {}; this.marked = -1;     // as VList and HList do (#4)
        this.inner.style.height = Math.ceil(this.items.length / this.cols) * this.ch + "px";
        this.draw();
    };
    Grid.prototype.draw = function () {
        var row = Math.floor(this.index / this.cols), y = row * this.ch;
        if (y - this.scroll > this.viewH - this.ch * 1.1) this.scroll = y - this.viewH + this.ch * 1.1;
        if (y - this.scroll < 0) this.scroll = y;
        this.scroll = Math.max(0, this.scroll);
        /* The rows on screen are made now; the spare rows above and below a moment later, once the move is drawn */
        var seeFirst = Math.floor(this.scroll / this.ch), seeLast = Math.ceil((this.scroll + this.viewH) / this.ch);
        this.fill(seeFirst, seeLast);
        var self = this;
        TV.uncalm(this.spare);
        this.spare = TV.calm(function () { self.fillSlowly(Math.max(0, seeFirst - 2), seeLast + 3); }, 320);
        TV.lift(this.cards[this.index]);
        if (this.cards[this.marked]) this.cards[this.marked].classList.remove("is-focused");
        if (this.active) glow(this.cards[this.index]);
        if (this.cards[this.index]) this.cards[this.index].classList.toggle("is-focused", this.active);
        this.marked = this.index;
        this.inner.style.transform = "translateY(" + (-this.scroll) + "px)";
    };
    /* Spare cards made a couple per frame: the screen never has to make a whole row in one frame */
    Grid.prototype.fillSlowly = function (firstRow, lastRow) {
        var self = this, todo = [], keep = {};
        for (var i = Math.max(0, firstRow) * this.cols; i < Math.min(this.items.length, lastRow * this.cols); i++) { keep[i] = 1; if (!this.cards[i]) todo.push(i); }
        for (var k in this.cards) if (!keep[k]) { this.inner.removeChild(this.cards[k]); delete this.cards[k]; }
        var gen = this.gen = (this.gen || 0) + 1;
        (function step() {
            if (self.gen !== gen) return;
            var n = 0;
            if (Date.now() - TV.keyAt < 300) return;       // a new move started: the next draw goes on
            if (TV.mark) TV.mark("spare");
            while (todo.length && n < 2) { var j = todo.shift(); if (!self.cards[j]) { self.fill(Math.floor(j / self.cols), Math.floor(j / self.cols) + 1, false, j); n++; } }
            if (todo.length) requestAnimationFrame(step);
        })();
    };
    Grid.prototype.fill = function (firstRow, lastRow, prune, only) {
        var keep = {};
        for (var i = Math.max(0, firstRow) * this.cols; i < Math.min(this.items.length, lastRow * this.cols); i++) {
            if (only !== undefined && i !== only) continue;
            var c = this.cards[i];
            if (!c) {
                c = this.make(this.items[i], i);
                c._idx = i;
                c.style.position = "absolute";
                c.style.left = (i % this.cols) * this.cw + "px";
                c.style.top = Math.floor(i / this.cols) * this.ch + "px";
                this.inner.appendChild(c);
                if (c._art) c._art();
                this.cards[i] = c;
                if (i === this.index && this.active) c.classList.add("is-focused");
            }
            keep[i] = 1;
        }
        if (prune) for (var k in this.cards) if (!keep[k]) { this.inner.removeChild(this.cards[k]); delete this.cards[k]; }
    };
    Grid.prototype.focus = function (i) {
        if (!this.items.length) return false;
        i = TV.clamp(i, 0, this.items.length - 1);
        var t0 = Date.now(), had = Object.keys(this.cards).length;
        this.index = i; this.draw();
        this.onFocus(i, this.items[i], this.cards[i]);
        if (TV.DEV && Date.now() - t0 > 12) TV.log("grid move " + (Date.now() - t0) + " ms, cards " + had + " -> " + Object.keys(this.cards).length);
        return true;
    };
    Grid.prototype.move = function (dir) {
        var i = this.index, c = this.cols;
        if (dir === "left") { if (i % c === 0) return false; i--; }
        else if (dir === "right") { if (i + 1 >= this.items.length) return false; i++; }
        else if (dir === "up") { if (i < c) return false; i -= c; }
        else if (dir === "down") { if (Math.floor(i / c) >= Math.floor((this.items.length - 1) / c)) return false; i = Math.min(this.items.length - 1, i + c); }
        this.focus(i); TV.sound.tick();
        return true;
    };
    Grid.prototype.setActive = function (on) { this.active = on; if (this.cards[this.index]) this.cards[this.index].classList.toggle("is-focused", on); this.draw(); if (on) this.onFocus(this.index, this.items[this.index], this.cards[this.index]); };
    Grid.prototype.current = function () { return this.items[this.index]; };
    /* The same list with titles added or removed in the background (a genre such as Netflix still being
       found on TMDB): the focused title stays focused, on the same line of the screen, and the covers
       that did not move stay. Returns false when nothing changed. */
    Grid.prototype.update = function (items) {
        items = items || [];
        var old = this.items, cur = old[this.index], oldRow = Math.floor(this.index / this.cols), i;
        if (items.length === old.length) {
            for (i = 0; i < items.length && items[i] === old[i]; i++) {}
            if (i === items.length) return false;
        }
        var idx = cur ? items.indexOf(cur) : -1;
        if (idx < 0 && cur) for (i = 0; i < items.length; i++) if (items[i] && items[i].id === cur.id) { idx = i; break; }
        if (idx < 0) idx = Math.min(this.index, items.length - 1);
        if (this.cards[this.index]) this.cards[this.index].classList.remove("is-focused");
        for (var k in this.cards) if (items[k] !== old[k]) { this.inner.removeChild(this.cards[k]); delete this.cards[k]; }
        this.items = items;
        this.index = Math.max(0, idx);
        this.scroll = Math.max(0, this.scroll + (Math.floor(this.index / this.cols) - oldRow) * this.ch);
        this.inner.style.height = Math.ceil(items.length / this.cols) * this.ch + "px";
        this.marked = -1;
        this.draw();
        return true;
    };
    /* One cover made again (watched, progress): the others stay */
    Grid.prototype.refreshCard = function (i) {
        var c = this.cards[i];
        if (!c) return;
        this.inner.removeChild(c);
        delete this.cards[i];
        var row = Math.floor(i / this.cols);
        this.fill(row, row + 1, false, i);
        if (i === this.index) this.marked = i;
    };
    Grid.prototype.cardAt = function (i) { return this.cards[i]; };
    TV.Grid = Grid;

    // Bounded session fallback. Only URLs are retained, never image elements.
    var covers = new Map();
    if (TV.profiles && TV.profiles.onChange) TV.profiles.onChange(function () { covers.clear(); });
    function rememberCover(key, value) {
        if (!key) return;
        covers.delete(key);
        if (covers.size >= 256) {
            // Give failed replacements priority over ordinary recent successes.
            var oldest = covers.keys().next().value;
            if (covers.get(oldest).bad) {
                var keys = covers.keys(), entry;
                while (!(entry = keys.next()).done) {
                    if (!covers.get(entry.value).bad) { oldest = entry.value; break; }
                }
            }
            covers.delete(oldest);
        }
        covers.set(key, value);
    }

    /* ---------- cards ---------- */
    /* The focused cover's glow (css/tv2.css sec 12): a small soft copy of its picture, drawn once when the focus comes.
       Only its opacity moves after that. 1.5.0.65 blurred the picture live behind it, drawn again on every frame of a
       slide, for every cover of the row. Four canvases go from cover to cover: enough for the ones still fading out. */
    var GLOW_PAD = 42, GLOW_SCALE = 0.14, glows = [], glowMasks = {};
    function glowMask(cw, ch) {
        var k = cw + "x" + ch;
        if (glowMasks[k]) return glowMasks[k];
        var m = el("canvas"), w = m.width = Math.round((cw + 2 * GLOW_PAD) * GLOW_SCALE), h = m.height = Math.round((ch + 2 * GLOW_PAD) * GLOW_SCALE);
        var x = m.getContext("2d"), d = x.createImageData(w, h), core = GLOW_PAD * GLOW_SCALE * 1.7;
        for (var j = 0; j < h; j++) for (var i = 0; i < w; i++) {
            // fades from a little inside the cover to nothing at the canvas's edge, so its corners are round
            var dx = Math.max(0, core - i - 0.5, i + 0.5 - (w - core)), dy = Math.max(0, core - j - 0.5, j + 0.5 - (h - core));
            var a = TV.clamp(1 - Math.sqrt(dx * dx + dy * dy) / core, 0, 1);
            d.data[(j * w + i) * 4 + 3] = Math.round(255 * a * a * (3 - 2 * a));
        }
        x.putImageData(d, 0, 0);
        return (glowMasks[k] = m);
    }
    function glow(card) {
        if (TV.SMALL || !card || !card.classList) return;
        var wide = card.classList.contains("card--wide");
        if (!wide && !card.classList.contains("card--poster")) return;
        var im = card.querySelector(".card__img");
        if (!im || !im.naturalWidth) return;                        // no picture yet: putArt calls again
        var g = card._glow;
        if (g && g.parentNode === card && g._src === im.src) return;
        if (!g || g.parentNode !== card) {
            g = glows.length < 4 ? el("canvas", "card__glow") : glows.shift();
            glows.push(g);
        }
        try {
            var mask = wide ? glowMask(420, 236) : glowMask(230, 345), x = g.getContext("2d");
            var tiny = glow.tiny || (glow.tiny = el("canvas")), t = tiny.getContext("2d");
            tiny.width = wide ? 9 : 6; tiny.height = wide ? 5 : 9;
            t.imageSmoothingQuality = "medium";
            t.drawImage(im, 0, 0, tiny.width, tiny.height);
            g.width = mask.width; g.height = mask.height;           // also clears it
            x.drawImage(tiny, 0, 0, g.width, g.height);
            x.globalCompositeOperation = "destination-in";
            x.drawImage(mask, 0, 0);
        } catch (e) { return; }
        g._src = im.src;
        card._glow = g;
        if (g.parentNode !== card) card.insertBefore(g, card.firstChild);
    }
    function dropGlow(card) {
        var g = card._glow;
        card._glow = null;
        if (g && g.parentNode === card) card.removeChild(g);
    }
    function putArt(node, im) {
        var old = node.querySelector(".card__img");
        if (old) node.removeChild(old);
        im.className = "card__img";
        node.insertBefore(im, node.firstChild);
        // a cover already in focus gets its glow with its picture, the others when the focus comes
        if (node.parentNode && node.parentNode.classList && node.parentNode.classList.contains("is-focused")) glow(node.parentNode);
        var fb = node.querySelector(".card__fallback");
        if (fb) fb.style.display = "none";
    }
    /* The picture gate: how many covers download and decode at once (1.5.0.18 audit A2: a fast jump started every
       cover it passed, 874 at once, 739 finishing for cards already given back, and the selected one came last).
       4 at once in Light Mode, 6 elsewhere, one more for the cover in focus. Waiting loads start newest first (where
       the focus is now), the focused one before all; a load whose card has moved on or given its picture back never
       starts, and one already on its way is stopped (TV.card.release). Only pictures: streams and providers don't
       come here. */
    var gate = { q: [], busy: 0, paused: 0, stats: { start: 0, done: 0, late: 0, cancel: 0, drop: 0, peak: 0 } };
    function gateMax() {
        if (TV.SMALL || TV.LOW_RAM) return 4;
        if (TV.ANDROID) return (TV.RAM_MB && TV.RAM_MB >= 2304) ? 8 : 5;
        return 6;
    }
    function gateRun() {
        if (gate.paused) return;
        for (;;) {
            var live = [];
            for (var i = 0; i < gate.q.length; i++) { if (gate.q[i].stale()) gate.stats.drop++; else live.push(gate.q[i]); }
            gate.q = live;
            if (!live.length) return;
            // the focused cover first; then the newest burst of asks (where the focus is now), in its own order (the
            // line in view before the lines below it)
            var k = 0;
            for (var j = 1; j < live.length; j++) if (live[j].at > live[k].at) k = j;
            for (var f = live.length - 1; f >= 0; f--) if (live[f].focused()) { k = f; break; }
            // An active carousel takes precedence over unvisited Home rows, but never over focus.
            if (!live[k].focused() && !live[k].activeRow() && !(TV.detail && TV.detail.isOpen && TV.detail.isOpen())) {
                for (var a = 0; a < live.length; a++) if (live[a].activeRow()) { k = a; break; }
            }
            var job = live[k];
            if (gate.busy >= gateMax() + (job.focused() ? 1 : 0)) return;
            gate.q.splice(k, 1);
            gate.busy++; if (gate.busy > gate.stats.peak) gate.stats.peak = gate.busy;
            job.start();
        }
    }
    TV.artGate = { stats: function () { var o = {}; for (var k in gate.stats) o[k] = gate.stats[k]; o.busy = gate.busy; o.waiting = gate.q.length; return o; },
                   reset: function () { for (var k in gate.stats) gate.stats[k] = 0; } };
    /* a load on its way that its card no longer wants: stopped, its place in the gate freed */
    function artCancel(want) {
        if (!want || !want.im || want.freed) return;
        var im = want.im;
        im.onload = im.onerror = null;
        if (want.started) { gate.stats.cancel++; try { im.src = ""; } catch (e) {} }
        want.free();
    }
    // Pick one poster size per device (w500 on standard devices, w185 on low-RAM Android), never a second fetch on focus.
    function posterUrl(url) {
        var compact = TV.ANDROID && (TV.LOW_RAM || !TV.RAM_MB || TV.RAM_MB < 2304);
        return TV.sized(url, compact ? "w185" : "w500", true);
    }
    function artLoader(node, url, size, onFail, live, onShown) {
        url = size ? TV.sized(url, size) : posterUrl(url);
        return function () {
            if (live && !live()) return;
            if (!url) { if (onFail) onFail(); return; }
            // the load this card wants now (a ticket of its own, not the URL: the same picture loaded again after the
            // card gave it back is another load): a late picture for an older load is not put
            if (node._artWant) artCancel(node._artWant);   // an older picture still on its way
            var want = node._artWant = { url: url };
            var im = want.im = new Image();
            want.free = function () {
                if (want.freed) return;
                want.freed = true;
                clearTimeout(want.timer);
                if (want.started) gate.busy--;
                else { var at = gate.q.indexOf(want.job); if (at >= 0) gate.q.splice(at, 1); }
                gateRun();
            };
            function current() { return node._artWant === want && (!live || live()); }
            function fail() {
                if (want.freed) return;
                want.free();
                if (current() && onFail) onFail();
            }
            im.onerror = fail;
            im.onload = function () {
                if (want.freed) return;
                if (!current()) { gate.stats.late++; want.free(); return; }
                if (im.naturalWidth < 60 || im.naturalHeight < 60) { fail(); return; }
                if (TV.DEV) {
                    var st = TV._artStats = TV._artStats || { n: 0, w: 0, big: 0, tmdb: 0, max: 0 };
                    st.n++; st.w += im.naturalWidth; if (im.naturalWidth > 400) st.big++; if (url.indexOf("image.tmdb.org") >= 0) st.tmdb++; if (im.naturalWidth > st.max) st.max = im.naturalWidth;
                    if (st.n % 40 === 0) TV.log("art stats: " + st.n + " pictures, average width " + Math.round(st.w / st.n) + " px, wider than 400: " + st.big + ", widest " + st.max + ", from TMDB: " + st.tmdb);
                }
                // Keep the slot until decode settles. Painting has its own frame budget.
                function ready() {
                    if (want.freed) return;
                    gate.stats.done++;
                    want.free();
                    if (!current()) return;
                    TV.artLater(node, function () {
                        if (!current()) return;
                        putArt(node, im);
                        if (onShown) onShown(url);
                    }, want);
                }
                if (!im.decode) { ready(); return; }
                try { im.decode().then(ready, fail); } catch (e) { fail(); }
            };
            want.job = {
                stale: function () { return node._artWant !== want || !!(live && !live()); },
                activeRow: function () {
                    var strip = node.parentNode && node.parentNode.parentNode;
                    return strip && strip._strip && strip._strip.active && strip._strip.preloadAll;
                },
                focused: function () { var c = node.parentNode; return !!(c && c.classList && c.classList.contains("is-focused")); },
                start: function () {
                    want.started = true; gate.stats.start++;
                    want.timer = setTimeout(function () {
                        if (want.freed) return;
                        artCancel(want);
                        if (current() && onFail) onFail();
                    }, 15000);
                    im.src = url;
                },
                at: Math.floor(Date.now() / 50)
            };
            gate.q.push(want.job);
            gateRun();
        };
    }
    /* A movie cover's tick (watched) or progress bar, from its resume point. Drawn when the card is made, and
       again in place on every card on screen when a resume point changes (watched, marked by hand, played on):
       the rows and grids keep their cards while their titles stay the same (js/vodview.js rowCache, detail.js
       keptStrip), so without this a tick only came with a row that happened to be made again. */
    function marks(art, item) {
        if (!art || !item) return;
        var seen = item.kind === "movie" && TV.data.watched(item), r = item.kind === "movie" && !seen ? TV.data.resumeOf(item.id) : null;
        var pct = r && r.dur ? Math.round(100 * r.pos / r.dur) : -1, sig = seen ? "w" : (pct >= 0 ? "p" + pct : "");
        if (art._marks === sig) return;
        art._marks = sig;
        var old = art.querySelectorAll(".card__seen, .card__bar");
        for (var i = 0; i < old.length; i++) art.removeChild(old[i]);
        if (seen) art.appendChild(el("div", "card__seen", TV.icon("check", 22)));
        else if (pct >= 0) { var b = el("div", "card__bar"); b.innerHTML = "<i style='width:" + pct + "%'></i>"; art.appendChild(b); }
    }
    /* ids: only the covers of these titles (one title ticked by hand: 1.5.0.12 checked all 1,009 covers of a long
       grid, 1.5.0.12 audit A2); none: every cover (a video ended, the media server's history, a profile change) */
    function refreshMarks(ids) {
        var want = null;
        if (ids && ids.length) { want = {}; for (var k = 0; k < ids.length; k++) want[ids[k]] = 1; }
        var cards = document.querySelectorAll(".card--poster");
        for (var i = 0; i < cards.length; i++) {
            var c = cards[i];
            if (c._item && c._artBox && (!want || want[c._item.id])) marks(c._artBox, c._item);
        }
    }
    var marksHooked = false;
    function hookMarks() {
        if (marksHooked || !TV.data || !TV.data.onChange) return;
        marksHooked = true;
        TV.data.onChange(function (what, ids) { if (what === "resume") refreshMarks(ids); });
    }
    /* The IMDb badge in a cover's corner. now: put at once (the cover is being put on screen); else between two moves. */
    function setRate(node, r, now, live) {
        if ((live && !live()) || !(r > 0) || node._rate === r) return;
        if (!now) { TV.later(function () { if (!live || live()) setRate(node, r, true, live); }); return; }
        node._rate = r;
        node.innerHTML = TV.meta.imdbBadge(r);
    }
    /* known: the title's TMDB page when it is in memory (its rating is the one the title's page shows) */
    function rateCard(node, item, known, live) {
        if (known && known.imdb) { setRate(node, known.imdb, true, live); return; }
        if (!TV.meta || !TV.meta.rating) return;
        var now = true;
        TV.meta.rating(item, function (r) { setRate(node, r, now, live); }, live);
        now = false;
    }
    TV.card = {
        refreshMarks: refreshMarks,
        glow: glow,
        // Cancel a batch before running any newly freed slot. Otherwise queued work
        // from a screen being discarded can start while its siblings are released.
        releaseAll: function (cards) {
            gate.paused++;
            try { cards.forEach(TV.card.release); }
            finally { gate.paused--; gateRun(); }
        },
        /* what the card shows differs from this item (its name, year or picture) */
        differs: function (c, item) {
            var s = c && c._shown;
            if (!s || !item) return false;
            var name = (!item.virtual && item.name) ? item.name : (item.title || item.name || "");
            return s.poster !== (item.poster || "") || (!!name && s.name !== name) || (item.year !== undefined && s.year !== String(item.year || ""));
        },
        /* A kept poster card for its title's item again (a corrected name, year or picture): put in place, together.
           A new picture loads behind the one shown, which stays until the new one is ready, and stays if it never comes
           (1.5.0.18 audit A1: the card was made again, blank until the new picture came, and the old one was lost when
           it didn't). Never across titles: the caller only rebinds the same id. Cards that are not posters: true. */
        rebind: function (c, item) {
            var s = c && c._shown;
            if (!s || !item) return true;
            c._item = item;
            if (s.poster !== (item.poster || "")) {
                s.poster = item.poster || "";
                // a card with a picture (or one on its way) loads the new one now; the others when they come on screen
                if (c._loaded && c._art) c._art();
            }
            var name = (!item.virtual && item.name) ? item.name : (item.title || item.name || "");
            if (name && s.name !== name) {
                s.name = name;
                var cap = c.querySelector(".card__cap"), fb = c.querySelector(".card__fallback");
                if (cap) cap.textContent = name;
                if (fb) fb.textContent = name;
            }
            var y = item.year ? String(item.year) : "";
            if (item.year !== undefined && s.year !== y) { s.year = y; if (c._artSub) c._artSub.textContent = y; }
            return true;
        },
        /* a card far from the screen gives its picture back (memory): its name shows again, its glow goes, a picture
           still on its way is not put (1.5.0.4 left a blank card with a glow behind it) */
        release: function (c) {
            if (!c) return;
            var img = c.querySelector ? c.querySelector(".card__img") : null;
            var art = c.querySelector ? c.querySelector(".card__art") : null;
            if (!c._loaded && !img && !(art && art._artWant) && !c._artGen) return;
            c._loaded = false;
            /* the card's picture lane starts again: a cover or a TMDB answer for the load before this one is not put
               (1.5.0.12 left a late fallback cover on a card already given back, and never took it back again:
               1.5.0.12 audit A1). A picture left there anyway goes too. */
            c._artGen = (c._artGen || 0) + 1;
            if (art) { artCancel(art._artWant); art._artWant = null; }
            if (img && img.parentNode) { img.src = ""; img.parentNode.removeChild(img); }
            var fb = c.querySelector ? c.querySelector(".card__fallback") : null;
            if (fb) fb.style.display = "";
            dropGlow(c);
        },
        poster: function (item) {
            hookMarks();
            var item0 = item;
            var displayName = (!item.virtual && item.name) ? item.name : (item.title || item.name);
            var c = el("div", "card card--poster"), art = el("div", "card__art");
            art.appendChild(el("div", "card__fallback", esc(displayName)));
            var rate = el("div", "card__rate");
            art.appendChild(rate);
            c.appendChild(art);
            c.appendChild(el("div", "card__cap", esc(displayName)));
            var sub = el("div", "card__sub", item.year ? String(item.year) : "");
            c.appendChild(sub);
            marks(art, item);
            // what the card shows (TV.card.rebind compares the next item with this, not with the item it was made
            // from: a feed that corrected the same object in place left the old caption, 1.5.0.15 audit F5)
            c._shown = { name: displayName, year: item.year ? String(item.year) : "", poster: item.poster || "" };
            c._artSub = sub;
            c._art = function () {
                // The provider's cover first; if it is missing or broken, TMDB's. Only while this load is the card's
                // own (TV.card.release starts a new one), for the item the card has now (TV.card.rebind).
                var item = c._item || item0;
                var refPoster = item._ref && item._ref.p && TV.meta && TV.meta.img ? TV.meta.img(item._ref.p, "w342") : "";
                var found = null, failed = false, swapped = false, gen = c._artGen = (c._artGen || 0) + 1;
                function live() { return c._artGen === gen; }
                var key = item.id && TV.profileKey("cover:" + (item.kind || "") + ":" + item.id);
                var previous = key && covers.get(key), requested = item.poster || refPoster;
                function shown(url) { if (live()) rememberCover(key, { url: url }); }
                function fromTmdb() {
                    var fallback = (found && found.poster) || refPoster;
                    if (live() && failed && fallback && !swapped && posterUrl(fallback) !== posterUrl(requested)) {
                        swapped = true;
                        artLoader(art, fallback, null, null, live, shown)();
                    }
                }
                function restore() {
                    if (!live()) return;
                    failed = true;
                    if (!previous || previous.url === posterUrl(requested)) { fromTmdb(); return; }
                    if (previous.bad !== requested || !(previous.until > Date.now())) {
                        previous = { url: previous.url, bad: requested, until: Date.now() + 60000 };
                        rememberCover(key, previous);
                    }
                    swapped = true;
                    if (art.querySelector(".card__img")) return;
                    artLoader(art, previous.url, null, function () {
                        if (covers.get(key) === previous) covers.delete(key);
                        swapped = false; fromTmdb();
                    }, live)();
                }
                if (!requested || (previous && previous.bad === requested && previous.until > Date.now())) restore();
                else artLoader(art, requested, null, restore, live, shown)();
                var km = TV.meta && TV.meta.enabled() && TV.meta.known ? TV.meta.known(item) : null;
                rateCard(rate, item, km, live);
                if (TV.meta && TV.meta.enabled()) {
                    if (km) {
                        found = km; fromTmdb();
                        if (!c._shown.year && !(c._item && c._item.year) && km.year) sub.textContent = km.year;
                    } else if (!requested || !item.year) {
                        // Only fire background TMDB/Cinemeta lookup for cards missing poster or year (avoids ~180 API calls at boot)
                        TV.meta.want(item, function (m) {
                            if (!m || !live()) return;
                            found = m; fromTmdb();
                            if (m.imdb || (!item.year && m.year)) TV.later(function () {
                                if (!live()) return;
                                setRate(rate, m.imdb, true, live);
                                if (!c._shown.year && !(c._item && c._item.year) && m.year) sub.textContent = m.year;
                            });
                        }, live);
                    }
                }
            };
            c._item = item;
            c._artBox = art;
            return c;
        },
        wide: function (item, opts) {
            opts = opts || {};
            var c = el("div", "card card--wide"), art = el("div", "card__art");
            art.appendChild(el("div", "card__fallback", esc(item.title || item.name)));
            var txt = el("div", "card__wtxt");
            txt.innerHTML = "<div class='card__wtitle'>" + esc(opts.title || item.title || item.name) + "</div><div class='card__wsub'>" + esc(opts.sub || "") + "</div>";
            art.appendChild(txt);
            if (opts.progress) { var b = el("div", "card__bar"); b.innerHTML = "<i style='width:" + Math.round(opts.progress * 100) + "%'></i>"; art.appendChild(b); }
            var rate = el("div", "card__rate");
            art.appendChild(rate);
            c.appendChild(art);
            c._art = function () {
                var gen = c._artGen = (c._artGen || 0) + 1;
                function live() { return c._artGen === gen; }
                var km = TV.meta && TV.meta.enabled() && TV.meta.known ? TV.meta.known(item) : null;
                rateCard(rate, item, km, live);
                var url = opts.image || item.backdrop, failed = !url, found = null, swapped = false;
                function next() {
                    if (!live() || !failed || swapped) return;
                    if (found && found.backdrop) { swapped = true; artLoader(art, found.backdrop, "w780", null, live)(); }
                    else if (found !== null || !(TV.meta.enabled() && (item.kind === "movie" || item.kind === "series"))) { if (item.poster) { swapped = true; artLoader(art, item.poster, null, null, live)(); } }
                }
                if (url) artLoader(art, url, "w780", function () { if (!live()) return; failed = true; next(); }, live)();
                if (TV.meta.enabled() && (item.kind === "movie" || item.kind === "series")) TV.meta.lookup(item).then(function (m) { if (!live()) return; found = m || false; next(); });
                else next();
            };
            c._item = item;
            c._artBox = art;
            return c;
        },
        channel: function (ch) {
            var c = el("div", "card card--channel"), art = el("div", "card__art");
            // a long name without a logo ("EVENT 01 : ALBANIE VS FINLANDE 20:45") in smaller letters, under the LIVE badge
            var txt = " card__logo--txt" + (String(ch.name).length > 16 ? " is-long" : "");
            var logo = el("div", "card__logo" + (ch.logo ? "" : txt), ch.logo ? "" : esc(ch.name));
            art.appendChild(logo);
            var now = el("div", "card__now"), bar = el("div", "card__bar");
            bar.innerHTML = "<i style='width:0'></i>";
            art.appendChild(now); art.appendChild(bar);
            art.appendChild(el("div", "card__live", "<span class='badge badge--live'>" + esc(T("LIVE")) + "</span>"));
            c.appendChild(art);
            c.appendChild(el("div", "card__cap", esc(ch.name)));
            c._art = function () {
                if (ch.logo) { var im = new Image(); im.onload = function () { logo.style.backgroundImage = TV.cssUrl(ch.logo); }; im.onerror = function () { logo.className = "card__logo" + txt; logo.textContent = ch.name; }; im.src = ch.logo; }
            };
            c._update = function () {
                var n = TV.epg.now(ch);
                now.textContent = n && n.cur ? n.cur[2] : "";
                bar.style.display = n && n.cur ? "" : "none";
                bar.firstChild.style.width = Math.round(TV.epg.progress(n && n.cur) * 100) + "%";
            };
            c._update();
            c._item = ch;
            return c;
        }
    };
    var logoOk = {}, logoBad = {}, logoWait = {}, LOGO_BAD_TTL = 5 * 60 * 1000;
    function isLogoBad(u) { return !!(logoBad[u] && Date.now() < logoBad[u]); }
    /* A logo fetched and decoded before its card appears: the move itself then costs nothing */
    TV.prefetchLogo = function (u) {
        if (!u || logoOk[u] || isLogoBad(u) || logoWait[u]) return;
        logoWait[u] = 1;
        var im = new Image();
        im.onload = function () {
            function done() { delete logoBad[u]; logoOk[u] = 1; delete logoWait[u]; }
            if (im.decode) im.decode().then(done, done);
            else done();
        };
        im.onerror = function () { logoBad[u] = Date.now() + LOGO_BAD_TTL; delete logoWait[u]; };
        im.src = u;
    };
    TV.logoBox = function (node, ch, opts) {
        opts = opts || {};
        var noText = !!opts.noTextFallback, onState = opts.onState;
        node.textContent = "";
        node.style.backgroundImage = "";
        var u = (ch && ch.logo) || "";
        node._logoUrl = u;
        if (!u || isLogoBad(u)) {
            if (!noText) node.textContent = (ch && ch.name) || "";
            if (onState) onState(false);
            return;
        }
        if (logoOk[u]) {
            node.style.backgroundImage = TV.cssUrl(u);
            if (onState) onState(true);
            return;
        }
        if (onState) onState(false);
        var im = new Image();
        im.onload = function () {
            delete logoBad[u];
            logoOk[u] = 1;
            if (node._logoUrl !== u) return;
            node.style.backgroundImage = TV.cssUrl(u);
            if (onState) onState(true);
        };
        im.onerror = function () {
            logoBad[u] = Date.now() + LOGO_BAD_TTL;
            if (node._logoUrl !== u) return;
            if (!noText) node.textContent = (ch && ch.name) || "";
            if (onState) onState(false);
        };
        im.src = u;
    };

    /* ---------- menu (OK held) ---------- */
    /* OK held on a movie or a series: More Info, My List, watched, hide it */
    TV.titleMenu = function (it, after, opts) {
        if (!it) return;
        opts = opts || {};
        var D = TV.data, inl = D.inMyList(it.id), name = it.title || it.name;
        function done() { if (after) after(); }
        var items = [
            { label: T("More Info"), icon: "info", run: function () { TV.detail.open(it, { push: TV.detail.isOpen() }); } },
            { label: inl ? T("Remove from My List") : T("Add to My List"), icon: inl ? "check" : "plus", run: function () { var on = D.toggleMyList(it.id); TV.toast(on ? T("Added to My List") : T("Removed from My List")); done(); } }
        ];
        if (it.kind === "movie") {
            var seen = D.watched(it);
            items.push({ label: seen ? T("Mark as Unwatched") : T("Mark as Watched"), icon: "eyeCheck", run: function () { D.markWatched(it, null, !seen); done(); } });
        }
        if (opts.continueRow) items.push({ label: T("Remove from Continue Watching"), icon: "trash", run: function () { D.forget(it); TV.toast(T("Removed from Continue Watching")); done(); } });
        items.push({ label: T("Hide This Title"), icon: "eyeOff", run: function () {
            TV.alert({ title: T("Hide “{name}”?", { name: name }), message: T("It will no longer appear anywhere in APL TV. You can bring it back in Settings, Hidden Titles."), buttons: [
                { label: T("Cancel") },
                { label: T("Hide"), run: function () { D.setHidden(it, true); TV.toast(T("“{name}” is hidden", { name: name })); done(); } }
            ] });
        } });
        TV.menu(name, items);
    };
    /* OK held on a channel: hide it (out of the lists, the guide, Home and search; favorites and groups keep it), or show it
       again where it still is (Favorites, a group of yours) */
    TV.channelHideItem = function (ch, after) {
        var D = TV.data;
        function done() { if (after) after(); }
        if (D.isChanHidden(ch)) return { label: T("Show This Channel Again"), icon: "eyeCheck", run: function () {
            D.setChanHidden(ch, false); TV.toast(T("“{name}” is back", { name: ch.name })); done();
        } };
        return { label: T("Hide This Channel"), icon: "eyeOff", run: function () {
            TV.alert({ title: T("Hide “{name}”?", { name: ch.name }), message: T("It will no longer appear in your channel lists, the guide, Home or search. Your favorites and groups keep it. You can bring it back in Settings, Hidden Channels."), buttons: [
                { label: T("Cancel") },
                { label: T("Hide"), run: function () { D.setChanHidden(ch, true); TV.toast(T("“{name}” is hidden", { name: ch.name })); done(); } }
            ] });
        } };
    };
    /* OK held on a category of the playlist (Live TV, Movies, Series): hide it, or everything from its country */
    TV.categoryMenu = function (c, after) {
        if (!c || !c.kind) return;
        var D = TV.data, name = (c.tag ? c.tag + " · " : "") + c.name;
        function done() { if (after) after(); }
        var items = [{ label: T("Hide This Category"), icon: "eyeOff", run: function () {
            TV.alert({ title: T("Hide “{name}”?", { name: name }), message: T("Its channels, movies and series will no longer appear anywhere in APL TV. You can bring it back in Settings, Countries and Categories."), buttons: [
                { label: T("Cancel") },
                { label: T("Hide"), run: function () { D.setCatOff(c, true); TV.toast(T("“{name}” is hidden", { name: name })); done(); } }
            ] });
        } }];
        if (c.grp) {
            var g = D.offGroups().filter(function (x) { return x.id === c.grp; })[0], country = D.groupLabel ? D.groupLabel(c.grp) : TV.smart.groupName(c.grp);
            items.push({ label: T("Hide Everything from {name}", { name: country }), icon: "eyeOff", run: function () {
                TV.alert({ title: T("Hide everything from {name}?", { name: country }), message: T("Its {n} categories will no longer appear anywhere in APL TV, nor the ones it adds later. You can bring them back in Settings, Countries and Categories.", { n: g ? g.cats.length : 1 }), buttons: [
                    { label: T("Cancel") },
                    { label: T("Hide"), run: function () { D.setGroupOff(c.grp, true); TV.toast(T("“{name}” is hidden", { name: country })); done(); } }
                ] });
            } });
        }
        TV.menu(name, items);
    };
    /* A menu longer than the screen (subtitle languages, versions…) scrolls inside its panel: the title
       stays, the chosen line is always in view, and a half line at the bottom shows there is more. */
    TV.menu = function (title, items, o) {
        var root = TV.$("menu"), panel = root.firstChild;
        panel.innerHTML = "";
        if (title) panel.appendChild(el("div", "menu__title", esc(title)));
        var list = el("div", "menu__list");
        panel.appendChild(list);
        // { header: "…" }: a heading between the choices (a playlist's name, Stremio), never focused
        var tiles = [];
        items.forEach(function (it) {
            if (it.header) { list.appendChild(el("div", "menu__head", esc(it.header))); return; }
            var sw = it.swatch ? "<span class='menu__swatch' style='background:" + esc(it.swatch) + "'></span>" : "";
            var bdg = "";
            if (Array.isArray(it.badges) && it.badges.length) {
                bdg = "<span class='menu__badges'>" + it.badges.map(function (b) {
                    return "<span class='vbadge vbadge--" + esc(b.kind || "meta") + "'>" + esc(b.text) + "</span>";
                }).join("") + "</span>";
            }
            var rt = it.rightText ? "<span class='menu__right'>" + esc(it.rightText) + "</span>" : "";
            var r = el("div", "menu__item" + (it.danger ? " is-danger" : ""), sw + "<span class='menu__label'>" + esc(it.label) + bdg + "</span>" + rt + (it.check ? "<span class='menu__check'>" + TV.icon("check", 30) + "</span>" : (it.icon ? TV.icon(it.icon, 30) : "")));
            list.appendChild(r);
            tiles.push(r);
        });
        items = items.filter(function (it) { return !it.header; });
        function inView(t) {
            var top = t.offsetTop, h = t.offsetHeight, view = list.clientHeight, s = list.scrollTop, room = 44;
            if (list.scrollHeight <= view + 1) return;
            if (top - room < s) list.scrollTop = Math.max(0, top - room);
            else if (top + h + room > s + view) list.scrollTop = top + h + room - view;
        }
        var nav = new TV.Nav({
            onFocus: function (i, t) { inView(t); },
            onSelect: function (i) { close(); if (items[i].run) items[i].run(); },
            onBack: function () { close(); if (o && o.onCancel) o.onCancel(); }
        });
        function close() { root.classList.remove("is-open"); TV.popNav(nav); }
        root.classList.add("is-open"); root._openedAt = Date.now();
        TV.pushNav(nav);
        nav.setTiles(tiles, Math.max(0, items.map(function (x) { return !!x.focus; }).indexOf(true)));
        tiles.forEach(function (t, idx) { t._menuNav = nav; t._menuIdx = idx; });
        return close;
    };

    /* ---------- alert ---------- */
    var closeOpenAlert = null;
    TV.alert = function (o) {
        if (closeOpenAlert) { var prev = closeOpenAlert; closeOpenAlert = null; prev(); }
        var root = TV.$("alert");
        root.innerHTML = "";
        var box = el("div", "alert__box" + (o.boxClass ? " " + o.boxClass : ""));
        box.appendChild(el("h2", "alert__title", esc(o.title || "")));
        if (o.message) box.appendChild(el("p", "alert__msg", esc(o.message)));
        if (o.node) box.appendChild(o.node);                     // a QR code, a picture…
        var btns = el("div", "alert__buttons");
        var buttons = o.buttons || [{ label: T("OK") }];
        var tiles = buttons.map(function (b) { var d = el("div", "alert__btn" + (b.danger ? " is-danger" : ""), esc(b.label)); btns.appendChild(d); return d; });
        box.appendChild(btns);
        root.appendChild(box);
        var closed = false;
        var nav = new TV.Nav({
            onSelect: function (i) {
                var b = buttons[i];
                if (!b.keepOpen) close();
                if (b.run) b.run();
            },
            onBack: function () { close(); if (o.onCancel) o.onCancel(); }
        });
        function close() { if (closed) return; closed = true; if (closeOpenAlert === close) closeOpenAlert = null; root.classList.remove("is-open"); TV.popNav(nav); }
        closeOpenAlert = close;
        root.classList.add("is-open"); root._openedAt = Date.now();
        TV.pushNav(nav);
        nav.setTiles(tiles, o.focus || 0);
        return close;
    };

    /* ---------- a field typed on a phone or tablet, in the app's own dialog ----------
       A real field the phone's keyboard types into: long press pastes, text can be selected and moved through.
       Android: the page takes the keyboard only while editing (MainActivity makePage), so it is asked for here and
       given back at the end. OK (or the keyboard's Enter) keeps the text; Cancel, Back or a tap outside drops it.
       Nothing is preselected to fire on a stray tap. o: title, message, value, placeholder, secret, url, okLabel,
       extra (more buttons: label, danger, run), onSave(text), onCancel */
    function touchOn() { return !!(document.body && document.body.classList.contains("is-touch")); }
    TV.touchOn = touchOn;
    function pageTyping(on) {
        if (TV.ANDROID && global.APLAndroid && global.APLAndroid.editing) { try { global.APLAndroid.editing(!!on); } catch (e) {} }
    }
    TV.fieldPrompt = function (o) {
        var wrap = el("div", "kprompt");
        var inp = document.createElement("input");
        inp.className = "kprompt__in";
        inp.type = o.secret ? "password" : (o.url ? "url" : "text");
        inp.value = o.value || "";
        inp.placeholder = o.placeholder || "";
        inp.setAttribute("autocomplete", "off"); inp.setAttribute("autocapitalize", "off"); inp.setAttribute("autocorrect", "off");
        inp.spellcheck = false;
        wrap.appendChild(inp);
        if (o.secret) {
            var eye = document.createElement("button");
            eye.type = "button";
            eye.className = "kprompt__eye";
            eye.textContent = "Show";
            eye.setAttribute("aria-label", "Show password");
            eye.setAttribute("aria-pressed", "false");
            eye.addEventListener("click", function (ev) {
                ev.stopPropagation();
                var show = inp.type === "password";
                inp.type = show ? "text" : "password";
                eye.textContent = show ? "Hide" : "Show";
                eye.setAttribute("aria-label", show ? "Hide password" : "Show password");
                eye.setAttribute("aria-pressed", show ? "true" : "false");
                try { inp.focus(); } catch (e) {}
            });
            wrap.appendChild(eye);
        }
        var ended = false, close = null;
        function end() {
            if (ended) return false;
            ended = true;
            try { inp.blur(); } catch (e) {}
            pageTyping(false);
            global.removeEventListener("keydown", onBackKey, true);
            return true;
        }
        function save() { if (end()) o.onSave(String(inp.value || "")); }
        function cancel() { if (end() && o.onCancel) o.onCancel(); }
        // Back while the keyboard types into the field: the page's keys skip a field, so it is heard here
        function onBackKey(e) {
            if (e.keyCode === TV.KEY.RETURN || e.keyCode === TV.KEY.ESC) { e.preventDefault(); e.stopPropagation(); if (close) close(); cancel(); }
        }
        var buttons = [{ label: o.okLabel || T("OK"), run: save }];
        (o.extra || []).forEach(function (b) { buttons.push({ label: b.label, danger: b.danger, run: function () { if (end()) b.run(); } }); });
        buttons.push({ label: T("Cancel"), run: cancel });
        close = TV.alert({ title: o.title, message: o.message, node: wrap, buttons: buttons, onCancel: cancel });
        global.addEventListener("keydown", onBackKey, true);
        inp.addEventListener("keydown", function (e) { if (e.keyCode === 13) { e.preventDefault(); e.stopPropagation(); if (TV.swallowEnter) TV.swallowEnter(); if (close) close(); save(); } });
        setTimeout(function () {
            if (ended) return;
            try { inp.focus(); if (inp.setSelectionRange && inp.type !== "url") inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {}
            pageTyping(true);
        }, 300);
        return close;
    };

    /* A phone typing outside a dialog (search, a sports search): a real field in a glass bar at the top, the page
       under it updating as you type. Done, Enter or a tap outside keeps the text; Back keeps it too, like the TV's. */
    function touchBar(o) {
        var before = o.value || "";
        var bar = el("div", "tbar");
        var inp = document.createElement("input");
        inp.className = "tbar__in";
        inp.type = o.secret ? "password" : (o.url ? "url" : "text");
        inp.value = before;
        inp.placeholder = o.placeholder || "";
        inp.setAttribute("autocomplete", "off"); inp.setAttribute("autocapitalize", "off"); inp.setAttribute("autocorrect", "off");
        inp.spellcheck = false;
        var done = el("div", "tbar__done", "Done");
        bar.appendChild(inp); bar.appendChild(done);
        // o.anchor (the search's own field): the bar takes its place, so there is one field, not two
        var anc = o.anchor, ancVis = "";
        if (anc && anc.getBoundingClientRect) {
            var rc = anc.getBoundingClientRect();
            if (rc.height > 0) {
                bar.className = "tbar tbar--at";
                bar.style.top = Math.max(0, Math.round(rc.top)) + "px";
                bar.style.left = Math.round(rc.left) + "px";
                bar.style.width = Math.round(rc.width) + "px";
                inp.style.height = done.style.height = done.style.lineHeight = Math.round(rc.height) + "px";
                ancVis = anc.style.visibility; anc.style.visibility = "hidden";
            } else anc = null;
        }
        document.body.appendChild(bar);
        var finished = false;
        var blocker = { key: function (code) { if (TV.isBack(code) || code === TV.KEY.CANCEL) finish(code !== TV.KEY.CANCEL && code !== 27); return true; } };
        TV.pushNav(blocker);
        function finish(keep) {
            if (finished) return;
            finished = true;
            inp.removeEventListener("blur", onBlur);
            try { inp.blur(); } catch (e) {}
            pageTyping(false);
            TV.popNav(blocker);
            if (bar.parentNode) bar.parentNode.removeChild(bar);
            if (anc) anc.style.visibility = ancVis;
            if (keep) { if (o.onDone) o.onDone(inp.value.trim()); }
            else { if (o.onInput) o.onInput(before); if (o.onCancel) o.onCancel(); }
        }
        function onBlur() { setTimeout(function () { if (document.activeElement !== inp) finish(true); }, 120); }
        // the bar's own taps never reach the page's tap handling (js/touch.js)
        bar.addEventListener("click", function (e) { e.stopPropagation(); if (e.target === done) finish(true); });
        bar.addEventListener("touchstart", function (e) { e.stopPropagation(); }, false);
        inp.addEventListener("keydown", function (e) {
            if (e.keyCode === 13) { e.preventDefault(); e.stopPropagation(); if (TV.swallowEnter) TV.swallowEnter(); finish(true); }
            else if (e.keyCode === TV.KEY.RETURN || e.keyCode === TV.KEY.ESC) { e.preventDefault(); e.stopPropagation(); finish(true); }
        });
        inp.addEventListener("input", function () { if (o.onInput) o.onInput(inp.value); });
        setTimeout(function () {
            if (finished) return;
            try { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {}
            pageTyping(true);
            setTimeout(function () { if (!finished) inp.addEventListener("blur", onBlur); }, 300);
        }, 30);
    }

    /* ---------- text input with the screen's keyboard ----------
       The hidden <input> takes the focus: the Samsung keyboard opens over the app.
       Done (or OK on it) keeps the text, Back / Cancel puts it back. */
    TV.editText = function (o) {
        /* A phone or tablet: a field you can see, paste into and select in (the hidden one below can't). With a
           title, in the app's dialog; else in a bar at the top, over the page that follows the typing. */
        if (touchOn()) {
            if (o.title) {
                TV.fieldPrompt({ title: o.title, message: o.message, value: o.value, placeholder: o.placeholder, secret: o.secret, url: o.url,
                    onSave: function (v) { if (o.onDone) o.onDone(String(v || "").trim()); },
                    onCancel: function () { if (o.onCancel) o.onCancel(); } });
            } else touchBar(o);
            return;
        }
        var inp = TV.$("ime"), before = o.value || "";
        inp.type = o.secret ? "password" : (o.url ? "url" : "text");
        inp.value = before;
        /* Nothing else moves while typing, but Back always ends it (#17): a keyboard that opens in full screen
           (Fire TV's) can take the field's focus before its blur is listened to, and Back then reached nothing. */
        var blocker = { key: function (code) { if (TV.isBack(code) || code === TV.KEY.CANCEL) finish(code !== TV.KEY.CANCEL && code !== 27); return true; } };
        TV.pushNav(blocker);
        var finished = false;
        /* Android with a recent .apk: the keyboard types into a field of Android's own (MainActivity typeText), which
           sends the text here a letter at a time. A keyboard typing into the page waited for the page at every letter,
           and Fire TV's froze while the page was busy (#40). */
        var nat = TV.ANDROID && global.APLAndroid && typeof global.APLAndroid.typeText === "function";
        function finish(keep, fromAndroid) {
            if (finished) return;
            finished = true;
            if (nat) {
                global.__aplTyped = global.__aplTypeEnd = null;
                if (!fromAndroid) { try { global.APLAndroid.typeEnd(); } catch (e) {} }
            }
            inp.removeEventListener("keydown", onKey);
            inp.removeEventListener("input", onInput);
            inp.removeEventListener("blur", onBlur);
            try { inp.blur(); } catch (e) {}
            if (TV.ANDROID && !nat) { try { global.APLAndroid.editing(false); } catch (e) {} }
            TV.popNav(blocker);
            if (keep) { if (o.onDone) o.onDone(inp.value.trim()); }
            else { if (o.onInput) o.onInput(before); if (o.onCancel) o.onCancel(); }
        }
        function onKey(e) {
            var c = e.keyCode;
            if (c === 13 || c === TV.KEY.DONE) { e.preventDefault(); e.stopPropagation(); if (TV.swallowEnter) TV.swallowEnter(); finish(true); }
            else if (c === TV.KEY.CANCEL || c === TV.KEY.RETURN || c === 27) { e.preventDefault(); e.stopPropagation(); if (TV.swallowEnter) TV.swallowEnter(); finish(c === TV.KEY.RETURN ? true : false); }
        }
        function onInput() { if (o.onInput) o.onInput(inp.value); }
        function onBlur() { setTimeout(function () { finish(true); }, 50); }
        if (nat) {
            global.__aplTyped = function (v) { if (finished) return; inp.value = String(v || ""); onInput(); };
            // OK on the keyboard's Done: its key up may still reach the page, which must not open a result
            global.__aplTypeEnd = function (keep, v) { if (finished) return; inp.value = String(v || ""); if (TV.swallowEnter) TV.swallowEnter(); finish(keep, true); };
            try { global.APLAndroid.typeText(before, o.secret ? "secret" : (o.url ? "url" : "text")); return; }
            catch (e) { nat = false; global.__aplTyped = global.__aplTypeEnd = null; }
        }
        inp.addEventListener("keydown", onKey);
        inp.addEventListener("input", onInput);
        setTimeout(function () { inp.addEventListener("blur", onBlur); }, 300);
        // Android: the keys go to the keyboard while typing, and the keyboard is asked to open
        if (TV.ANDROID) { try { global.APLAndroid.editing(true); } catch (e) {} }
        setTimeout(function () { try { inp.focus(); if (inp.setSelectionRange) inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {} }, 30);
    };

    /* A short text typed with the screen's keyboard, shown in a box while you type (a group's name...) */
    TV.prompt = function (o) {
        if (touchOn()) {
            TV.fieldPrompt({ title: o.title, value: o.value || "", placeholder: o.placeholder || "",
                onSave: function (v) { v = String(v || "").trim(); if (v && o.onDone) o.onDone(v); } });
            return;
        }
        var root = TV.$("alert");
        root.innerHTML = "";
        var box = el("div", "alert__box");
        box.appendChild(el("h2", "alert__title", esc(o.title || "")));
        var field = el("div", "alert__field");
        function show(v) { field.innerHTML = v ? esc(v) : "<span class='alert__ph'>" + esc(o.placeholder || "") + "</span>"; }
        show(o.value || "");
        box.appendChild(field);
        box.appendChild(el("p", "alert__msg", esc(T("Type it with the keyboard, then OK."))));
        root.appendChild(box);
        root.classList.add("is-open"); root._openedAt = Date.now();
        TV.editText({ value: o.value || "", onInput: show,
            onDone: function (v) { root.classList.remove("is-open"); v = String(v || "").trim(); if (v && o.onDone) o.onDone(v); },
            onCancel: function () { root.classList.remove("is-open"); } });
    };

    /* ---------- the network, next to the clock (asked on Reddit: some screens lose their connection) ----------
       Wi-Fi, a cable, or a red crossed Wi-Fi when the screen has no network; a message when it goes and when it
       comes back. Samsung: webapis.network; LG: the connection manager; Android and elsewhere: the browser's own. */
    var netState = null, netSub = null;
    function showNet(state) {
        var s = TV.$("status"), n = TV.$("net");
        if (!s) return;
        if (!n) { n = document.createElement("span"); n.id = "net"; s.insertBefore(n, s.firstChild); }
        if (state === netState) return;
        var before = netState;
        netState = state;
        n.className = "status__net" + (state === "off" ? " is-off" : "");
        n.innerHTML = TV.icon(state === "lan" ? "lan" : state === "off" ? "wifiOff" : "wifi", 28);
        TV.log("network: " + state);
        if (before && state === "off") TV.toast(T("No network connection"), true);
        else if (before === "off") TV.toast(T("Connected again"));
    }
    function readNet() {
        if (TV.WEBOS) return;                                  // LG tells it below
        var w = global.webapis && global.webapis.network;
        if (w && w.getActiveConnectionType) {
            try {
                var type = w.getActiveConnectionType(), gw = true;   // 0 none, 1 Wi-Fi, 2 cellular, 3 cable
                try { gw = w.isConnectedToGateway(); } catch (e) {}
                showNet(!type || !gw ? "off" : type === 3 ? "lan" : "wifi");
                return;
            } catch (e) {}
        }
        var c = global.navigator.connection;
        if (global.navigator.onLine === false || (c && c.type === "none")) showNet("off");
        else showNet(c && c.type === "ethernet" ? "lan" : "wifi");
    }
    if (TV.WEBOS && TV.luna) netSub = TV.luna("luna://com.palm.connectionmanager/getStatus", { subscribe: true }, function (m) {
        if (!m || m.returnValue === false || (!m.wired && !m.wifi)) { if (!netState) showNet("wifi"); return; }
        var wired = m.wired && m.wired.state === "connected", wifi = m.wifi && m.wifi.state === "connected";
        showNet(wired ? "lan" : wifi || m.isInternetConnectionAvailable === true ? "wifi" : "off");
    });
    global.addEventListener("online", readNet);
    global.addEventListener("offline", readNet);

    /* ---------- clock ---------- */
    /* Written only when the minute changes: written again every 10 s, the same time made the whole bar at the top
       be painted again (40 ms of an LG G5's graphics chip each time) */
    function tick() { var c = TV.$("clock"), t = TV.hhmm(new Date()); if (c && c.textContent !== t) c.textContent = t; readNet(); }
    tick(); setInterval(tick, 10000);
})(window);
