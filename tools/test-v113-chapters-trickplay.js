// Tests v1.5.0.113 Deliverable 5: Chapter marks & bounded-cache on-demand trickplay previews in osd.js.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const osdSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "osd.js"), "utf8");
const tv2Css = fs.readFileSync(path.join(__dirname, "..", "app", "css", "tv2.css"), "utf8");

assert.ok(osdSrc.includes("function chapterAt(list, sec)"), "osd.js defines chapterAt()");
assert.ok(osdSrc.includes("function renderChapterMarks(dur)"), "osd.js renders chapter tick marks");
assert.ok(osdSrc.includes("function loadTrickFrame(sec)"), "osd.js loads trickplay frames on demand");
assert.ok(osdSrc.includes("TRICK_MAX = 24"), "trickplay cache is bounded");
assert.ok(osdSrc.includes("clearTrickCache()"), "trickplay cache & in-flight requests cleared on close");
assert.ok(osdSrc.includes("is-touch-seeking"), "osd.js toggles touch-seeking class for bubble visibility");
assert.ok(osdSrc.includes("function positionBubble(pct)"), "osd.js clamps seek preview bubble inside timeline bounds");
assert.ok(tv2Css.includes(".osd__chmark") && tv2Css.includes(".osd__trick"), "tv2.css styles chapter marks and trickplay preview");
assert.ok(tv2Css.includes(".osd__seek.is-touch-seeking .osd__bubble"), "tv2.css shows seek bubble during touch drag");

// Exercise chapterAt() directly
const cStart = osdSrc.indexOf("    function chapterAt(list, sec)");
const cEnd = osdSrc.indexOf("    function renderChapterMarks(", cStart);
const ctx = {};
vm.runInNewContext(osdSrc.slice(cStart, cEnd) + "\nthis._chapterAt = chapterAt;", ctx);
const chs = [{ start: 0, title: "Intro" }, { start: 120, title: "Act I" }, { start: 900, title: "Finale" }];
assert.equal(ctx._chapterAt(chs, 45).title, "Intro");
assert.equal(ctx._chapterAt(chs, 120).title, "Act I");
assert.equal(ctx._chapterAt(chs, 1200).title, "Finale");
assert.equal(ctx._chapterAt([], 10), null);

console.log("ALL v113 CHAPTER MARKS & TRICKPLAY TESTS PASS");
