/* tools/test-netspeed.js: the connection-speed checks, run by node (CI: .github/workflows/ci.yml).
   js/netspeed.js: which player readings count (buffer filling or stalled, not a full buffer topping up), the rolling
   average (each play weighs half, a long play counts once), the size budget; js/stremio.js resolve: streams the
   connection keeps up with go first, a manual pick still wins.
   node tools/test-netspeed.js */
"use strict";
var fs = require("fs"), path = require("path"), vm = require("vm");
var root = path.join(__dirname, "..", "app", "js");

var store = {}, now = 1e12, cur = null, stats = {}, buffering = false, mockHttp = null;
var TV = {
    ANDROID: true, smart: {}, t: function (s) { return s; }, lang: "en",
    load: function (k, d) { return k in store ? store[k] : d; }, save: function (k, v) { store[k] = v; }, drop: function (k) { delete store[k]; },
    debounce: function () { return function () {}; }, log: function () {}, toast: function () {}, pref: function () { return "highest"; },
    fetchJSON: function () { return Promise.reject(new Error("offline")); },
    http: function (u, o) { return mockHttp(u, o); },
    vodBudget: { wait: function () { return 0; }, note: function () {}, reserve: function () { return 0; }, delay: function () { return 0; }, activeHolds: function () { return []; } },
    data: { sources: function () { return mockSources; }, onChange: function () {} }, meta: { enabled: function () { return false; } },
    player: { current: function () { return cur; }, stats: function () { return stats; }, isBuffering: function () { return buffering; } }
};
var mockSources = [];
var FakeDate = function () { return new Date(now); }; FakeDate.now = function () { return now; };
var sandbox = { window: { TV: TV }, console: console, setTimeout: setTimeout, clearTimeout: clearTimeout, setInterval: function () { return 0; }, Promise: Promise, Date: FakeDate };
sandbox.window.window = sandbox.window;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, "stremio.js"), "utf8"), sandbox, { filename: "stremio.js" });
vm.runInContext(fs.readFileSync(path.join(root, "netspeed.js"), "utf8"), sandbox, { filename: "netspeed.js" });
var NS = TV.netSpeed, S = TV.stremio;

var fails = 0, n = 0;
function eq(what, got, want) {
    n++;
    if (JSON.stringify(got) !== JSON.stringify(want)) { fails++; console.log("FAIL " + what + ": got " + JSON.stringify(got) + ", want " + JSON.stringify(want)); }
}
function step(bwMbps, buf, ms) { now += ms || 3000; stats = { bandwidth: bwMbps * 1e6, buffered: buf }; NS._test.tick(); }
function play(token, url) { cur = { url: url || "https://tb.cdn.example/f.mkv", token: token, opts: { live: false, _via: "stremio:st1:movie:tt1" } }; }
function stop() { cur = null; now += 3000; NS._test.tick(); }

// ---- passive measuring ----
eq("nothing measured: no estimate, stale", [NS.estimate(), NS.stale(), NS.budgetGigs("movie")], [0, true, 0]);
play(1);
step(80, 0); step(80, 2); step(80, 4);                 // warm-up (8 s): not counted
step(80, 6); step(82, 10); step(78, 15);               // buffer filling: counted
step(20, 15); step(20, 15);                            // buffer full, topping up at the stream's bitrate: not counted
stop();
eq("first play: its median", NS.estimate(), 80);
eq("fresh after a play", NS.stale(), false);

play(2);
step(200, 0); step(200, 2); step(200, 4); step(200, 8); step(200, 14); step(200, 20);
stop();
eq("an upgrade shows at once, half weight", NS.estimate(), 140);
play(3);
step(200, 0); step(200, 2); step(200, 4); step(200, 8); step(200, 14); step(200, 20);
stop();
eq("second play after the upgrade", NS.estimate(), 170);

// a long play commits now and then but counts once
play(4);
step(50, 0); step(50, 0);
for (var i = 0; i < 45; i++) { buffering = true; step(50, 0); }
buffering = false;
stop();
eq("a long stalled play counts once (170 -> 110)", NS.estimate(), 110);

// a local torrent engine, a live channel, a link still being asked: never counted
var before = NS.estimate();
cur = { url: "http://127.0.0.1:11470/x/0", token: 5, opts: { live: false, _via: "stremio:st1:movie:tt1" } };
step(900, 0); step(900, 0); step(900, 1); step(900, 5); step(900, 10); step(900, 15); stop();
cur = { url: "https://iptv.example/live.ts", token: 6, opts: { live: true } };
step(900, 0); step(900, 0); step(900, 1); step(900, 5); step(900, 10); step(900, 15); stop();
eq("local engine and live channels ignored", NS.estimate(), before);

eq("stale after three days", (now += 4 * 24 * 3600 * 1000, NS.stale()), true);
// 110 Mbps * 0.75 = 82.5 Mbps ~ 37 GB/h; a movie (2.1 h) ~ 78 GB
eq("movie budget", Math.round(NS.budgetGigs("movie")), 78);
eq("episode budget", Math.round(NS.budgetGigs("series")), 32);
NS.forget();
eq("forget", NS.estimate(), 0);

// ---- resolve: the order of the links tried ----
function streamAddon(url, name) { return { url: url, m: { name: name, resources: ["stream"], types: ["movie", "series"] } }; }
mockSources = [{ id: "st1", type: "stremio", authKey: "k", addons: [streamAddon("https://torrentio.strem.fun", "Torrentio RD")] }];
mockHttp = function () {
    return Promise.resolve({ status: 200, text: JSON.stringify({ streams: [
        { name: "Torrentio 4K", title: "Film.2025.2160p.REMUX.HDR\n💾 62.4 GB", url: "https://cdn.example.com/remux.mkv" },
        { name: "Torrentio 4K", title: "Film.2025.2160p.WEB-DL.HDR\n💾 18.2 GB", url: "https://cdn.example.com/web4k.mkv" },
        { name: "Torrentio 1080p", title: "Film.2025.1080p.BluRay\n💾 9.1 GB", url: "https://cdn.example.com/bd1080.mkv" }
    ] }) });
};
var checks = [];
checks.push(S.resolve("stremio:st1:movie:tt7000001").then(function (u) {
    eq("no speed known: the best stream as before", u, "https://cdn.example.com/remux.mkv");
    store.netSpeed = { mbps: 40, at: now };             // 40 Mbps: ~28 GB a movie
    S.forget("stremio:st1:movie:tt7000001");
    return S.resolve("stremio:st1:movie:tt7000001");
}).then(function (u) {
    eq("40 Mbps: the 18 GB 4K, not the 62 GB remux", u, "https://cdn.example.com/web4k.mkv");
    store.netSpeed = { mbps: 8, at: now };              // nothing fits: the lightest first
    return S.resolve("stremio:st1:movie:tt7000001");
}).then(function (u) {
    eq("8 Mbps: the lightest stream", u, "https://cdn.example.com/bd1080.mkv");
    store.netSpeed = { mbps: 300, at: now };
    return S.resolve("stremio:st1:movie:tt7000001");
}).then(function (u) {
    eq("300 Mbps: back to the remux (never locked low)", u, "https://cdn.example.com/remux.mkv");
}));

// ---- the probe: speed from the first bytes on (the wait for the server is not counted) ----
function FakeXhr() { this.h = {}; }
FakeXhr.prototype.open = function (m, u) { this.u = u; };
FakeXhr.prototype.setRequestHeader = function (k, v) { this.h[k] = v; probeHeaders = this.h; };
FakeXhr.prototype.abort = function () { this.aborted = true; };
FakeXhr.prototype.send = function () {
    var x = this, loaded = 0;
    now += 900;                                                     // server think time
    // 1.2 s of the mock clock, all before the probe's real 40 ms window ends: the result no longer depends on how
    // many real timer ticks fit in 40 ms (Windows timers: ~15 ms, only 400 mock ms came, under the 500 ms the
    // estimate needs; 1.5.0.15 audit)
    for (var k = 0; k < 12 && !x.aborted; k++) {
        now += 100; loaded += 1250000;                              // 1.25 MB per 100 ms = 100 Mbps
        x.onprogress({ loaded: loaded });
    }
};
var probeHeaders = null;
sandbox.XMLHttpRequest = FakeXhr;
checks.push(checks[0].then(function () {
    NS.forget();
    return NS.probe("https://tb.cdn.example/f.mkv", 40);
}).then(function (mbps) {
    eq("probe: 100 Mbps", Math.round(mbps), 100);
    eq("probe asks a range, not the whole file", /^bytes=0-\d+$/.test(probeHeaders.Range), true);
    eq("probe sets the estimate", Math.round(NS.estimate()), 100);
    return NS.probe("debrid://tb/x", 40);
}).then(function (mbps) { eq("probe: not an http link", mbps, 0); }));

Promise.all(checks).then(function () {
    console.log(fails ? fails + " of " + n + " checks failed" : "all " + n + " speed checks passed");
    process.exit(fails ? 1 : 0);
}, function (e) { console.log("FAIL " + (e && e.stack || e)); process.exit(1); });
