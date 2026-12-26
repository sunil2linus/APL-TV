// Tests v1.5.0.110 Deliverable 2: Android & iOS Mobile PiP manifest, bridge, lifecycle, OSD gating & Skip Intro return suppression.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const manifest = fs.readFileSync(path.join(__dirname, "..", "android", "app", "src", "main", "AndroidManifest.xml"), "utf8");
const mainAct = fs.readFileSync(path.join(__dirname, "..", "android", "app", "src", "main", "java", "com", "knikt", "apltv", "MainActivity.java"), "utf8");
const osdSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "osd.js"), "utf8");
const tv2Css = fs.readFileSync(path.join(__dirname, "..", "app", "css", "tv2.css"), "utf8");
const coreSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "core.js"), "utf8");

assert.ok(manifest.includes('android:supportsPictureInPicture="true"'), "AndroidManifest declares supportsPictureInPicture");
assert.ok(manifest.includes('android:resizeableActivity="true"'), "AndroidManifest declares resizeableActivity");
assert.ok(mainAct.includes("public boolean supportsPiP()"), "MainActivity exposes supportsPiP()");
assert.ok(mainAct.includes("public boolean enterPiP(int width, int height)"), "MainActivity exposes enterPiP()");
assert.ok(mainAct.includes("onPictureInPictureModeChanged"), "MainActivity handles onPictureInPictureModeChanged");
assert.ok(mainAct.includes("isInPictureInPictureMode()"), "MainActivity onStop preserves playback while in PiP and suspends when dismissed");
assert.ok(mainAct.includes("unregisterReceiver(pipReceiver)"), "MainActivity unregisters PiP broadcast receiver in onDestroy");
assert.ok(coreSrc.includes("pip: '<rect"), "core.js defines pip SVG icon");
assert.ok(osdSrc.includes("TV.pip = {"), "osd.js exposes TV.pip controller");
assert.ok(osdSrc.includes('pipSupported() ? ["pip"] : []'), "VOD icons gate PiP behind pipSupported()");
assert.ok(osdSrc.includes('if (pipSupported()) out.push("pip")'), "Live icons gate PiP behind pipSupported()");
assert.ok(osdSrc.includes("pipReturnedAt && Date.now() - pipReturnedAt < 3000"), "Skip Intro suppressed briefly after PiP return");
assert.ok(mainAct.includes("boolean entered = enterPictureInPictureMode(b.build());"), "MainActivity inspects enterPictureInPictureMode return value");
assert.ok(mainAct.includes("TV.pip._onChange(false)"), "MainActivity notifies JS on PiP denial or error");
assert.ok(tv2Css.includes("body.is-pip .osd__bar"), "tv2.css hides Aura controls in PiP mode");

console.log("ALL v110 MOBILE PIP CHECKS PASS");
