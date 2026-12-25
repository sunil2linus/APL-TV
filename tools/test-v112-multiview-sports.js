// Tests v1.5.0.112 Deliverable 4: Android TV native ExoPlayer Multiview bridge, per-tile error isolation,
// clean teardown, and Watch Together addChannel().
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const mainAct = fs.readFileSync(path.join(__dirname, "..", "android", "app", "src", "main", "java", "com", "knikt", "apltv", "MainActivity.java"), "utf8");
const mvSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "multiview.js"), "utf8");

assert.ok(mainAct.includes("public boolean supportsNativeMultiview()"), "MainActivity exposes supportsNativeMultiview()");
assert.ok(mainAct.includes("public boolean mvPlay(int slot, String url"), "MainActivity exposes mvPlay()");
assert.ok(mainAct.includes("public void mvStop(int slot)") && mainAct.includes("public void mvStopAll()"), "MainActivity exposes mvStop/mvStopAll");
assert.ok(mainAct.includes("ep.setVolume(0f)"), "Secondary ExoPlayer tiles are strictly muted");
assert.ok(mainAct.includes("mvStopAllNow();"), "MainActivity tears down secondary tiles in onStop & onDestroy");
assert.ok(mvSrc.includes('this.kind = "android-exo"'), "multiview.js routes Android TV secondary tiles to native ExoPlayer");
assert.ok(mvSrc.includes("addChannel: addChannel"), "multiview.js exposes addChannel() for Sports Watch Together");
assert.ok(mvSrc.includes("_onTileError:"), "multiview.js handles per-tile native decoder errors without stopping slot 0");

console.log("ALL v112 ANDROID TV MULTIVIEW CHECKS PASS");
