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
// Closing PiP can dispatch onStop while Android still reports pinned mode.
const stopBody = mainAct.slice(mainAct.indexOf("protected void onStop()"), mainAct.indexOf("protected void onStart()"));
assert.doesNotMatch(stopBody, /isInPictureInPictureMode|if\s*\([^)]*inPip/);
assert.match(stopBody, /player\.suspend\(\)/);
assert.match(mainAct, /if \(visible && player != null\) player\.restore\(\)/);
assert.match(player, /setAudioAttributes\(AudioAttributes\.DEFAULT, !suspended\)/);
assert.match(player, /void suspend\(\)[^}]*suspended = true;[^}]*applyPlayback\(\);[^}]*setAudioAttributes\(AudioAttributes\.DEFAULT, false\)/);
assert.deepEqual(player.match(/exo\.setPlayWhenReady\(.+?\);/g), ["exo.setPlayWhenReady(wantPlay && !suspended);"]);
assert.match(player, /PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS\)[^}]*wantPlay = false;[^}]*event\("focuslost"/);
assert.doesNotMatch(mainAct, /ep\.setAudioAttributes\(/, "Silent Multiview tiles must not claim focus");

// Run the Android bridge with a simulated second player taking audio focus.
const host = { APLAndroid: { open() {}, play() {}, pause() {}, close() {} } };
require("node:vm").runInNewContext(fs.readFileSync(path.join(__dirname, "../app/js/android.js"), "utf8"), { window: host });
const av = host.webapis.avplay;
av.open("test");
av.play();
host.__aplEvent("focussuppressed", true);
assert.equal(av.getState(), "PAUSED");
host.__aplEvent("focussuppressed", false);
assert.equal(av.getState(), "PLAYING");
host.__aplEvent("focussuppressed", true);
av.pause();
host.__aplEvent("focussuppressed", false);
assert.equal(av.getState(), "PAUSED", "User pause survives a transient interruption");
av.play();
host.__aplEvent("focuslost");
assert.equal(av.getState(), "PAUSED");
av.open("second");
host.__aplEvent("focuslost");
host.__aplEvent("prepared");
assert.equal(av.getState(), "PAUSED", "Late ready cannot undo permanent focus loss");
av.play();
assert.equal(av.getState(), "PLAYING");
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

// Player brightness override stays isolated from Android Home / PiP window brightness.
assert.match(mainAct, /private float effectiveWindowBrightness\(\)\s*\{\s*return \(!inPip && resumed && windowBrightness >= 0f && windowBrightness <= 1f\)\s*\?\s*windowBrightness\s*:\s*WindowManager\.LayoutParams\.BRIGHTNESS_OVERRIDE_NONE;/);
assert.match(mainAct, /lp\.screenBrightness = effectiveWindowBrightness\(\);/);
assert.match(mainAct, /onPictureInPictureModeChanged\([^)]*\)\s*\{[\s\S]*?inPip = isInPictureInPictureMode;\s*applyWindowBrightness\(\);/);
assert.match(mainAct, /onPause\(\)\s*\{\s*resumed = false;\s*applyWindowBrightness\(\);/);
assert.match(mainAct, /onResume\(\)\s*\{[\s\S]*?resumed = true;\s*applyWindowBrightness\(\);/);
assert.match(mainAct, /public void setBrightness\(float level\)[\s\S]*?windowBrightness = clamped;\s*runOnUiThread\(MainActivity\.this::applyWindowBrightness\);/);
assert.match(mainAct, /public void resetBrightness\(\)\s*\{\s*windowBrightness = -1f;\s*runOnUiThread\(MainActivity\.this::applyWindowBrightness\);/);

// Native HDR/DV playback dims the video layer itself (below WebView UI/subtitles) and caps HDR headroom on API 35+.
assert.match(player, /boolean isNativeHdr\(\)[\s\S]*?if \(sdrOutput != null && sdrOutput\.configured\) return false;/);
assert.match(mainAct, /private View videoDimmer;/);
assert.match(mainAct, /lp\.setDesiredHdrHeadroom\(/);
assert.match(mainAct, /applyVideoDimmer\(want, nativeHdr\)/);

console.log("ALL v110 MOBILE PIP CHECKS PASS");
