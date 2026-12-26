// Tests v1.5.0.110 Deliverable 2: Android & iOS Mobile PiP manifest, bridge, lifecycle, OSD gating & Skip Intro return suppression.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const manifest = fs.readFileSync(path.join(__dirname, "..", "android", "app", "src", "main", "AndroidManifest.xml"), "utf8");
const mainAct = fs.readFileSync(path.join(__dirname, "..", "android", "app", "src", "main", "java", "com", "knikt", "apltv", "MainActivity.java"), "utf8");
const player = fs.readFileSync(path.join(__dirname, "..", "android", "app", "src", "main", "java", "com", "knikt", "apltv", "Player.java"), "utf8");
const osdSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "osd.js"), "utf8");
const tv2Css = fs.readFileSync(path.join(__dirname, "..", "app", "css", "tv2.css"), "utf8");
const coreSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "core.js"), "utf8");

assert.ok(manifest.includes('android:supportsPictureInPicture="true"'), "AndroidManifest declares supportsPictureInPicture");
assert.ok(manifest.includes('android:resizeableActivity="true"'), "AndroidManifest declares resizeableActivity");
assert.ok(mainAct.includes("public boolean supportsPiP()"), "MainActivity exposes supportsPiP()");
assert.ok(mainAct.includes("public void setAutoPiPEnabled(boolean enabled)"), "Android accepts saved PiP preference");
assert.ok(mainAct.includes("onPictureInPictureModeChanged"), "MainActivity handles onPictureInPictureModeChanged");
assert.ok(mainAct.includes("isInPictureInPictureMode()"), "MainActivity onStop preserves playback while in PiP and suspends when dismissed");
assert.ok(mainAct.includes("unregisterReceiver(pipReceiver)"), "MainActivity unregisters PiP broadcast receiver in onDestroy");
assert.ok(coreSrc.includes("autoPip: true"), "Automatic PiP starts enabled");
assert.ok(osdSrc.includes("TV.pip = {"), "osd.js exposes TV.pip controller");
assert.doesNotMatch(osdSrc, /"pip"|enterPiP\(/, "No manual PiP player action");
assert.match(osdSrc, /TV\.pref\("autoPip"\) !== false && !multi/);
assert.ok(osdSrc.includes("pipReturnedAt && Date.now() - pipReturnedAt < 3000"), "Skip Intro suppressed briefly after PiP return");
assert.ok(mainAct.includes("boolean entered = enterPictureInPictureMode(b.build());"), "MainActivity inspects enterPictureInPictureMode return value");
assert.ok(mainAct.includes("TV.pip._onChange(false)"), "MainActivity notifies JS on PiP denial or error");
assert.ok(tv2Css.includes("body.is-pip .osd__bar"), "tv2.css hides Aura controls in PiP mode");

// Automatic entry follows the active video and the saved preference.
assert.match(mainAct, /new Player\(this, stage, this::updateAutoPip\)/);
assert.match(mainAct, /autoPipEnabled = enabled;\s*updateAutoPip\(\)/);
assert.match(mainAct, /if \(!autoPipEnabled \|\| player == null/);
assert.match(mainAct, /player\.setPipMode\(inPip\)/);
assert.match(player, /if \(pipMode \|\| full\)/);
assert.match(mainAct, /video != null && canUsePip\(\)/);
assert.match(mainAct, /!isTvDevice\(\)[\s\S]*FEATURE_PICTURE_IN_PICTURE/);
assert.match(mainAct, /setPictureInPictureParams\(b\.setAutoEnterEnabled\(video != null\)\.build\(\)\)/);
assert.match(mainAct, /onUserLeaveHint\(\)[^}]*SDK_INT >= 31 \|\| inPip\) return;[^}]*autoPipVideo\(\)[^}]*enterPiPNow/);
assert.match(player, /!exo\.isPlaying\(\) \|\| suspended/);
assert.match(player, /size\.width > 0 && size\.height > 0/);
assert.match(player, /EVENT_IS_PLAYING_CHANGED[^}]*EVENT_VIDEO_SIZE_CHANGED[^}]*pipChanged\.run\(\)/);
assert.match(player, /exo\.release\(\); exo = null; pipChanged\.run\(\)/);

console.log("ALL v110 MOBILE PIP CHECKS PASS");
