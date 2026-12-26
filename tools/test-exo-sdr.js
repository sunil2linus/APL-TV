// Run the real player wrapper with a recording Android bridge. No network or real keys.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(__dirname + "/../app/js/player.js", "utf8");
const noop = () => {};
function trial(preference, live, available, extraPrefs) {
    let current;
    const opens = [], errors = [], timers = [], pending = [];
    const av = new Proxy({
        open(url) { current = { url }; opens.push(current); },
        setStreamingProperty(k, v) { current[k] = v; },
        setListener(listener) { current.listener = listener; },
        prepareAsync(ok, fail) { current.fail = fail; current.ready = ok; },
        pause() { current.paused = true; },
        getCurrentStreamInfo() { return [{type:"AUDIO",index:2},{type:"TEXT",index:4}]; },
        setSelectTrack(k,v) { current[k] = v; }
    }, { get: (obj, key) => obj[key] || noop });
    const prefs = Object.assign({ vodPlayer: preference }, extraPrefs || {});
    const TV = {ANDROID:true, pref:k => prefs[k] === undefined ? null : prefs[k], onPref:noop, load:(k,d)=>d,
        save:noop, log:noop, toast:noop, t:s=>s};
    const window = {TV, webapis:{avplay:av}, APLAndroid: available == null ? {} : {supportsExoSdr:()=>available}};
    vm.runInNewContext(source, {window, document:{addEventListener:noop,body:{classList:{toggle:noop}}},
        setTimeout:(fn,ms)=>{ timers.push({fn,ms}); return timers.length; }, clearTimeout:noop,
        setInterval:noop, clearInterval:noop, console});
    TV.player.play("https://example.invalid/movie.mkv", {live,start:21,onPositionPending:s=>pending.push(s),onError:e=>errors.push(e)});
    assert.deepEqual(errors, []);
    assert.equal(opens[0].AURA_LIVE, "1");
    assert.ok(opens[0].fail);
    return {opens, errors, timers, pending, player: TV.player};
}
for (const args of [["media3",false,true],["mpv",false,true],[undefined,false,true],
                    ["exo_sdr",true,true],["exo_sdr",false,false],["exo_sdr",false,null]]) {
    const t = trial(...args, { sdr4kMode: "4k", sdrColorMode: "bt2020", sdrWinColorMode: "wide" });
    assert.equal(t.opens[0].AURA_EXO_SDR, undefined);
    assert.equal(t.opens[0].AURA_SDR_4K, undefined);
    assert.equal(t.opens[0].AURA_SDR_GAMUT, undefined);
    assert.equal(t.opens[0].AURA_SDR_TONE, undefined);
    assert.equal(t.opens[0].AURA_SDR_WIDE, undefined);
    assert.equal(t.opens[0].AURA_SDR_WCG_WIN, undefined);
}
// Independent 4K, gamut (bt709 / p3 / bt2020), and Window WCG toggles must stay cleanly gated.
assert.equal(trial("exo_sdr",false,true).opens[0].AURA_SDR_TONE, "auto,75,0,22,0,0");
assert.equal(trial("exo_sdr",false,true,{sdrScene:"fixed",sdrWhite:"85",sdrShadows:"2"}).opens[0].AURA_SDR_TONE, "fixed,85,2,22,0,0");
assert.equal(trial("exo_sdr",false,true,{sdrGamma:"21",sdrMid:"1",sdrTiming:"on"}).opens[0].AURA_SDR_TONE, "auto,75,0,21,1,1");
assert.equal(trial("exo_sdr",false,true,{sdrGamma:"oops",sdrMid:"77"}).opens[0].AURA_SDR_TONE, "auto,75,0,22,0,0");
const only4k = trial("exo_sdr", false, true, { sdr4kMode: "4k", sdrColorMode: "bt709", sdrWinColorMode: "wide" });
assert.equal(only4k.opens[0].AURA_SDR_4K, "1");
assert.equal(only4k.opens[0].AURA_SDR_GAMUT, "bt709");
assert.equal(only4k.opens[0].AURA_SDR_WIDE, "0");
assert.equal(only4k.opens[0].AURA_SDR_WCG_WIN, "0");
const onlyP3 = trial("exo_sdr", false, true, { sdr4kMode: "4k", sdrColorMode: "p3", sdrWinColorMode: "default" });
assert.equal(onlyP3.opens[0].AURA_SDR_4K, "1");
assert.equal(onlyP3.opens[0].AURA_SDR_GAMUT, "p3");
assert.equal(onlyP3.opens[0].AURA_SDR_WIDE, "1");
assert.equal(onlyP3.opens[0].AURA_SDR_WCG_WIN, "0");
const p3Win = trial("exo_sdr", false, true, { sdr4kMode: "4k", sdrColorMode: "p3", sdrWinColorMode: "wide" });
assert.equal(p3Win.opens[0].AURA_SDR_GAMUT, "p3");
assert.equal(p3Win.opens[0].AURA_SDR_WIDE, "1");
assert.equal(p3Win.opens[0].AURA_SDR_WCG_WIN, "1");
const unknownGamut = trial("exo_sdr", false, true, { sdr4kMode: "4k", sdrColorMode: "weird", sdrWinColorMode: "wide" });
assert.equal(unknownGamut.opens[0].AURA_SDR_GAMUT, "bt709");
assert.equal(unknownGamut.opens[0].AURA_SDR_WIDE, "0");
assert.equal(unknownGamut.opens[0].AURA_SDR_WCG_WIN, "0");
const onlyWide = trial("exo_sdr", false, true, { sdr4kMode: "layout", sdrColorMode: "bt2020", sdrWinColorMode: "default" });
assert.equal(onlyWide.opens[0].AURA_SDR_4K, "0");
assert.equal(onlyWide.opens[0].AURA_SDR_GAMUT, "bt2020");
assert.equal(onlyWide.opens[0].AURA_SDR_WIDE, "1");
assert.equal(onlyWide.opens[0].AURA_SDR_WCG_WIN, "0");
const allOn = trial("exo_sdr", false, true, { sdr4kMode: "4k", sdrColorMode: "bt2020", sdrWinColorMode: "wide" });
assert.equal(allOn.opens[0].AURA_SDR_4K, "1");
assert.equal(allOn.opens[0].AURA_SDR_GAMUT, "bt2020");
assert.equal(allOn.opens[0].AURA_SDR_WIDE, "1");
assert.equal(allOn.opens[0].AURA_SDR_WCG_WIN, "1");
allOn.opens[0].listener.onerror("SDR_BLANK_OUTPUT");
assert.equal(allOn.opens.length, 2);
assert.equal(allOn.opens[1].AURA_EXO_SDR, undefined);
assert.equal(allOn.opens[1].AURA_SDR_4K, undefined);
assert.equal(allOn.opens[1].AURA_SDR_GAMUT, undefined);
assert.equal(allOn.opens[1].AURA_SDR_WIDE, undefined);
assert.equal(allOn.opens[1].AURA_SDR_WCG_WIN, undefined);
for (const failure of ["prepare","runtime","timeout","missing-yuv","blank-output"]) {
    const {opens,errors,timers} = trial("exo_sdr",false,true);
    const original = opens[0];
    assert.equal(original.AURA_EXO_SDR,"1");
    if (failure === "prepare") original.fail("ERROR_CODE_VIDEO_FRAME_PROCESSOR_INIT_FAILED");
    if (failure === "blank-output") original.listener.onerror("SDR_BLANK_OUTPUT");
    if (failure === "runtime") original.listener.onerror("SDR_NO_FRAME");
    if (failure === "missing-yuv") original.listener.onerror("SDR_NO_YUV_TARGET");
    if (failure === "timeout") timers.find(t=>t.ms===40000).fn();
    assert.equal(opens.length,2);
    assert.equal(opens[1].url,original.url);
    assert.equal(opens[1].AURA_START_MS,"21000");
    assert.equal(opens[1].AURA_EXO_SDR,undefined);
    assert.deepEqual(errors,[]);
    original.listener.onerror("SDR_NO_FRAME");
    opens[1].listener.onerror("ERROR_CODE_DECODING_FAILED");
    assert.equal(opens.length,2);
    assert.equal(errors.length,1);
}
// A late surface failure resumes at the live playback clock, not the saved bookmark.
const running = trial("exo_sdr",false,true);
running.opens[0].listener.oncurrentplaytime(42750);
running.opens[0].listener.onerror("SDR_BLANK_OUTPUT");
assert.equal(running.opens.length,2);
assert.equal(running.opens[1].AURA_START_MS,"42750");
assert.equal(running.opens[1].AURA_EXO_SDR,undefined);
assert.deepEqual(running.errors,[]);
// An error delivered after leaving the film cannot reopen it over a new live session.
const changed = trial("exo_sdr",false,true);
changed.player.play("https://example.invalid/live.m3u8",{live:true});
changed.opens[0].listener.onerror("SDR_BLANK_OUTPUT");
assert.equal(changed.opens.length,2);
assert.equal(changed.opens[1].AURA_EXO_SDR,undefined);
assert.equal(changed.opens[1].url,"https://example.invalid/live.m3u8");
const offline = trial("exo_sdr",false,true);
offline.opens[0].listener.onerror("ERROR_CODE_IO_NETWORK_CONNECTION_FAILED");
assert.equal(offline.opens.length,1);
assert.equal(offline.errors.length,0);
// Network failures retain the ordinary reconnect path and the preferred renderer.
offline.timers.find(t=>t.ms===3000).fn();
assert.equal(offline.opens[1].AURA_EXO_SDR,"1");
// Comparison stays on the resolved stream, carries pause and tracks, and never changes preferences.
for (const pref of ["media3", "exo_sdr"]) {
    const {player,opens,pending} = trial(pref,false,true);
    assert.deepEqual(pending,[21]);
    assert.equal(player.comparisonEngine(),"");
    opens[0].listener.oncurrentplaytime(75432);
    player.pause();
    assert.equal(player.comparisonEngine(),pref);
    assert.equal(player.comparePlayer(pref,true),true);
    assert.equal(player.comparePlayer(pref,true),false);
    assert.equal(opens[1].url,opens[0].url);
    assert.equal(opens[1].AURA_START_MS,"75432");
    assert.deepEqual(pending,[21,75.432]);
    assert.equal(opens[1].AURA_EXO_SDR,pref === "media3" ? "1" : undefined);
    opens[1].ready();
    opens[1].listener.oncurrentplaytime(75433);
    assert.equal(opens[1].paused,true);
    assert.equal(opens[1].AUDIO,2);
    assert.equal(opens[1].TEXT,4);
    assert.equal(player.comparePlayer(player.comparisonEngine(),false),true);
    assert.equal(opens[2].AURA_EXO_SDR,opens[0].AURA_EXO_SDR);
    player.seekTo(10);
    assert.deepEqual(pending,[21,75.432,75.433,10]);
    player.play("https://example.invalid/next.mkv",{live:false});
    assert.equal(opens[3].AURA_EXO_SDR,opens[0].AURA_EXO_SDR);
}
const compareFail = trial("media3",false,true);
compareFail.opens[0].listener.oncurrentplaytime(12000);
compareFail.player.comparePlayer("media3",false);
compareFail.opens[1].listener.onerror("SDR_BLANK_OUTPUT");
assert.equal(compareFail.opens[2].AURA_START_MS,"12000");
assert.deepEqual(compareFail.pending,[21,12,12]);
assert.equal(compareFail.opens[2].AURA_EXO_SDR,undefined);
for (const t of [trial("exo_sdr",true,true),trial("media3",false,false)]) {
    t.opens[0].listener.oncurrentplaytime(12000);
    assert.equal(t.player.comparisonEngine(),"");
    assert.equal(t.player.comparePlayer("media3",false),false);
}
console.log("ExoPlayer defaults, Live TV, legacy preferences, capability and one-shot fallback checks passed");
// A video whose picture this device cannot decode says so, naming the format; a playable one says nothing.
{
    const toasts = [];
    const TV = {log:noop, toast:m=>toasts.push(m), t:(m,v)=>m.replace("{format}", v ? v.format : "")};
    const window = {TV, APLAndroid:new Proxy({}, {get:()=>noop}), addEventListener:noop};
    vm.runInNewContext(fs.readFileSync(__dirname + "/../app/js/android.js", "utf8"), {window, TV, console, JSON,
        document:{addEventListener:noop}, navigator:{userAgent:""}, setTimeout:noop, clearTimeout:noop});
    window.__aplEvent("info", {tracks:"video HEVC", noAudio:"", noVideo:""});
    assert.deepEqual(toasts, []);
    window.__aplEvent("info", {tracks:"video Dolby Vision", noAudio:"", noVideo:"Dolby Vision P5"});
    assert.equal(toasts.length, 1);
    assert.match(toasts[0], /cannot show the picture of this video \(Dolby Vision P5\)/);
}
// Experimental SDR always routes through RgbToneMap (enabling live gamma/tone controls on mobile
// as well as Shield TV) and uses RESIZE_MODE_ZOOM for Fill so FinalShaderProgramWrapper fills edge-to-edge.
{
    const sdrOutput = fs.readFileSync(__dirname + "/../android/app/src/main/java/com/knikt/apltv/SdrOutput.java", "utf8");
    const playerJava = fs.readFileSync(__dirname + "/../android/app/src/main/java/com/knikt/apltv/Player.java", "utf8");
    assert.match(sdrOutput, /void selectPath\(\)[\s\S]*?rgb = true;/, "SdrOutput always uses RgbToneMap for tone controls");
    assert.match(playerJava, /void method\(String m\)[\s\S]*?AspectRatioFrameLayout\.RESIZE_MODE_ZOOM[\s\S]*?AspectRatioFrameLayout\.RESIZE_MODE_FIT/, "Player.method uses RESIZE_MODE_ZOOM for Fill");
}
