// Tests P6: P6.1 Live TV timer gating, P6.2 external subtitle cursor + cue-boundary scheduling,
// and P6.3 touch seekbar cached bounds + 0/25/50/75/100% alignment before & after rotation.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// ---------- P6.2: External Subtitle Cursor & Cue-Boundary Scheduling ----------
function testSubtitles() {
    const osdSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "osd.js"), "utf8");
    // Extract seekCueIndex + tickExt + startExt + stopExt directly from osd.js
    const startIdx = osdSrc.indexOf("    function seekCueIndex(");
    const endIdx = osdSrc.indexOf("    /* ---------- On-demand Audio VAD", startIdx);
    assert.ok(startIdx > 0 && endIdx > startIdx, "found subtitle scheduler block in osd.js");
    const block = osdSrc.slice(startIdx, endIdx);

    let posSec = 0, state = "PLAYING", lastSub = "", lastWait = 0, timers = 0;
    const ctx = {
        ext: null,
        extTimer: null,
        delayMs: 0,
        scrub: null,
        TV: { player: { state: () => state, position: () => posSec } },
        nowMs: () => posSec * 1000,
        putSub: (h) => { lastSub = h; },
        setTimeout: (fn, ms) => { lastWait = ms; timers++; return timers; },
        clearTimeout: () => {}
    };
    vm.runInNewContext(block + "\nthis._api = { startExt, stopExt, tickExt };", ctx);

    // Build 2,000 cues across a 2-hour movie, including an overlapping pair at cue 500-501
    const cues = [];
    for (let i = 0; i < 2000; i++) {
        cues.push({ s: i * 3500 + 1000, e: i * 3500 + 2500, h: "Cue " + i });
    }
    // Make cue 501 overlap cue 500
    cues[501].s = cues[500].s + 400;
    cues[501].e = cues[500].e + 800;

    ctx.ext = { cues, at: 0 };

    // Jump to cue 500 start (forward binary search)
    posSec = (cues[500].s + 100) / 1000;
    ctx._api.startExt();
    assert.equal(lastSub, "Cue 500");
    assert.equal(ctx.ext.at, 500);
    // Next boundary should be cue 501 start (~300ms + 15ms)
    assert.ok(lastWait >= 250 && lastWait <= 360, `wakes at overlapping cue start (${lastWait}ms)`);

    // Inside overlap (both cue 500 and cue 501 active)
    posSec = (cues[501].s + 100) / 1000;
    ctx._api.tickExt();
    assert.equal(lastSub, "Cue 500<br>Cue 501", "renders overlapping cues together");

    // Normal silent gap after cue 501 (before cue 502): cursor MUST stay at 502 (never reset to 0!)
    posSec = (cues[501].e + 200) / 1000;
    ctx._api.tickExt();
    assert.equal(lastSub, "");
    assert.equal(ctx.ext.at, 502, "preserves cursor in normal silent gap without rescanning from 0");

    // Bounded fallback when gap is > 1000ms
    posSec = (cues[502].s - 3000) / 1000;
    // Note: cues[501].e is already < t; check wait <= 1000
    cues[503].s = cues[502].e + 5000;
    posSec = (cues[502].e + 200) / 1000;
    ctx._api.tickExt();
    assert.equal(lastWait, 1000, "caps wait at 1000ms for clock reconciliation");

    // Backward seek (discontinuity) binary-searches cleanly
    posSec = (cues[10].s + 100) / 1000;
    ctx._api.tickExt();
    assert.equal(ctx.ext.at, 10);
    assert.equal(lastSub, "Cue 10");

    // Paused state throttles to 500ms
    state = "PAUSED";
    ctx._api.tickExt();
    assert.equal(lastWait, 500, "paused state throttles timer to 500ms");

    // Delay shift updates cue immediately
    state = "PLAYING";
    ctx.delayMs = -3500; // shifts effective t forward by 3500ms -> cue 11
    ctx._api.tickExt();
    assert.equal(ctx.ext.at, 11);
    assert.equal(lastSub, "Cue 11");

    // Finding 5 regression: nested cue (0-10s containing 1-2s) survives rewind from 11s -> 5s
    ctx.ext = { cues: [{ s: 0, e: 10000, h: "Long" }, { s: 1000, e: 2000, h: "Short" }], at: 0 };
    posSec = 11;
    ctx._api.startExt();
    assert.equal(lastSub, "");
    posSec = 5;
    ctx._api.tickExt();
    assert.equal(lastSub, "Long", "nested outer cue is restored after rewind from 11s to 5s");
    assert.equal(ctx.ext.at, 0);

    console.log("OK   P6.2 external subtitle cursor preservation, nested cue rewind, overlap, binary seek, pause & delay");
}

// ---------- P6.3: Touch Seekbar Cached Bounds & 0/25/50/75/100% Alignment ----------
function testTouchSeekBounds() {
    const touchSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "touch.js"), "utf8");
    const startIdx = touchSrc.indexOf("    /* ---------- Draggable touch seekbar");
    const endIdx = touchSrc.indexOf("    var touchStartX", startIdx);
    assert.ok(startIdx > 0 && endIdx > startIdx, "found touch seekbar block in touch.js");
    const block = touchSrc.slice(startIdx, endIdx);

    let rectReads = 0;
    let rect = { left: 100, top: 900, width: 1000, height: 20 };
    let lastPreview = -1;
    const track = {
        isConnected: true,
        getBoundingClientRect() { rectReads++; return { ...rect }; }
    };
    const ctx = {
        TV: {
            $: () => null,
            clamp: (v, a, b) => Math.max(a, Math.min(b, v)),
            osd: { previewTouchSeek: (r) => { lastPreview = r; } }
        },
        closest: () => null,
        matches: () => false
    };
    vm.runInNewContext(block + "\nthis._api = { updateSeekVisual, clearSeekRect };", ctx);

    // 1. Initial touchstart measures once (forceMeasure=true)
    ctx._api.clearSeekRect();
    ctx._api.updateSeekVisual(track, 100, true);
    assert.equal(rectReads, 1);
    assert.equal(lastPreview, 0);

    // 2. 20 touchmove events across 0/25/50/75/100% reuse cached rect (0 extra layout reads!)
    for (const frac of [0, 0.25, 0.5, 0.75, 1.0]) {
        ctx._api.updateSeekVisual(track, rect.left + rect.width * frac);
        assert.ok(Math.abs(lastPreview - frac) < 1e-9, `exact alignment at ${frac * 100}%`);
    }
    assert.equal(rectReads, 1, "zero extra getBoundingClientRect calls during drag");

    // 3. Rotation / resize invalidates cache -> next move re-measures and aligns accurately
    rect = { left: 40, top: 600, width: 500, height: 20 };
    ctx._api.clearSeekRect();
    for (const frac of [0, 0.25, 0.5, 0.75, 1.0]) {
        ctx._api.updateSeekVisual(track, rect.left + rect.width * frac);
        assert.ok(Math.abs(lastPreview - frac) < 1e-9, `post-rotation alignment at ${frac * 100}%`);
    }
    assert.equal(rectReads, 2, "re-measured exactly once after rotation");

    // 4. Pre-commit recheck forces one fresh read
    ctx._api.updateSeekVisual(track, rect.left + rect.width * 0.5, true);
    assert.equal(rectReads, 3);
    assert.equal(lastPreview, 0.5);

    console.log("OK   P6.3 touch seekbar cached bounds & 0/25/50/75/100% alignment (pre & post rotation)");
}

// ---------- P6.1: Live TV Timer Gating Static & Behavioral Verification ----------
function testLiveTimer() {
    const liveSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "live.js"), "utf8");
    assert.ok(!liveSrc.includes("setInterval(function () { view.refresh(); }, 60000)"), "unconditional 60s setInterval removed from live.js");
    assert.ok(liveSrc.includes("armRefreshTimer()"), "live.js arms timer on show");
    assert.ok(liveSrc.includes("stopRefreshTimer()"), "live.js stops timer on hide/hidden");
    assert.ok(liveSrc.includes('addEventListener("visibilitychange"'), "live.js listens for visibilitychange");
    assert.ok(liveSrc.includes("stopRefreshTimer();\n        if (!built) build();"), "fullScreen stops refresh timer on entry");
    assert.ok(liveSrc.includes("if (canRefreshLive()) { view.refresh(); armRefreshTimer(); }"), "fullScreen onClose refreshes and re-arms timer on return");
    const mvSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "multiview.js"), "utf8");
    assert.ok(mvSrc.includes("TV.views.live.stopTimer()"), "multiview stops live timer on open");

    // Exercise the actual gating block from live.js
    const startIdx = liveSrc.indexOf("    var refreshTimer = null;");
    const endIdx = liveSrc.indexOf("    TV.views = TV.views || {};", startIdx);
    assert.ok(startIdx > 0 && endIdx > startIdx);
    const block = liveSrc.slice(startIdx, endIdx);

    let visible = false, hidden = false, osdOpen = false, mvOpen = false;
    let refreshes = 0, activeTimer = null, visCb = null;
    const ctx = {
        get visible() { return visible; },
        document: {
            get hidden() { return hidden; },
            addEventListener: (ev, fn) => { if (ev === "visibilitychange") visCb = fn; }
        },
        TV: {
            osd: { isOpen: () => osdOpen },
            multiview: { isOpen: () => mvOpen }
        },
        view: { refresh: () => { refreshes++; } },
        setTimeout: (fn) => { activeTimer = fn; return 1; },
        clearTimeout: () => { activeTimer = null; }
    };
    vm.runInNewContext(block + "\nthis._api = { armRefreshTimer, stopRefreshTimer };", ctx);

    // Hidden / not visible -> no timer armed
    ctx._api.armRefreshTimer();
    assert.equal(activeTimer, null, "no timer armed when Live TV not visible");

    // Visible -> 1 timer armed
    visible = true;
    ctx._api.armRefreshTimer();
    assert.ok(typeof activeTimer === "function", "timer armed when Live TV visible");

    // Document goes hidden -> timer cancelled
    hidden = true;
    visCb();
    assert.equal(activeTimer, null, "timer cancelled when document hidden");

    // Document returns visible -> immediate 1 refresh + re-armed
    hidden = false;
    visCb();
    assert.equal(refreshes, 1, "immediate refresh on return from hidden");
    assert.ok(typeof activeTimer === "function", "timer re-armed on return");

    // OSD opens -> timer callback skips refresh and does not re-arm
    osdOpen = true;
    const cb = activeTimer; activeTimer = null; cb();
    assert.equal(refreshes, 1, "no refresh while OSD open");
    assert.equal(activeTimer, null, "timer stays disarmed while OSD open");

    console.log("OK   P6.1 Live TV timer gating (0 idle wakeups, immediate refresh on return)");
}

testLiveTimer();
testSubtitles();
testTouchSeekBounds();
console.log("ALL P6 TIMER, SUBTITLE & TOUCH SEEK TESTS PASS");
