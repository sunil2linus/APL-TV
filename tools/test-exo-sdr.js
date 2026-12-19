// Run the real player wrapper with a recording Android bridge. No network or real keys.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(__dirname + "/../app/js/player.js", "utf8");
const noop = () => {};
function trial(preference, live, available) {
    let current;
    const opens = [], errors = [], timers = [];
    const av = new Proxy({
        open(url) { current = { url }; opens.push(current); },
        setStreamingProperty(k, v) { current[k] = v; },
        setListener(listener) { current.listener = listener; },
        prepareAsync(ok, fail) { current.fail = fail; }
    }, { get: (obj, key) => obj[key] || noop });
    const TV = {ANDROID:true, pref:k => k === "vodPlayer" ? preference : null, onPref:noop, load:(k,d)=>d,
        save:noop, log:noop, toast:noop, t:s=>s};
    const window = {TV, webapis:{avplay:av}, APLAndroid: available == null ? {} : {supportsExoSdr:()=>available}};
    vm.runInNewContext(source, {window, document:{addEventListener:noop,body:{classList:{toggle:noop}}},
        setTimeout:(fn,ms)=>{ timers.push({fn,ms}); return timers.length; }, clearTimeout:noop,
        setInterval:noop, clearInterval:noop, console});
    TV.player.play("https://example.invalid/movie.mkv", {live,start:21,onError:e=>errors.push(e)});
    assert.deepEqual(errors, []);
    assert.equal(opens[0].AURA_LIVE, "1");
    assert.ok(opens[0].fail);
    return {opens, errors, timers, player: TV.player};
}
for (const args of [["media3",false,true],["mpv",false,true],[undefined,false,true],
                    ["exo_sdr",true,true],["exo_sdr",false,false],["exo_sdr",false,null]]) {
    assert.equal(trial(...args).opens[0].AURA_EXO_SDR, undefined);
}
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
console.log("ExoPlayer defaults, Live TV, legacy preferences, capability and one-shot fallback checks passed");
