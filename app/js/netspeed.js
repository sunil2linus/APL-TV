/* ============================================================
   netspeed.js: how fast this device downloads a debrid stream (TorBox / Real-Debrid), so Play can take the best
   quality the connection keeps up with.

   - Measured during real playback, from the player's own numbers (ExoPlayer's bandwidth meter, mpv's cache speed),
     only while the buffer is filling or stalled: then the download runs as fast as the line allows, whatever the
     quality that plays. So a 1080p play still measures a faster line, and an upgrade shows on the next play.
   - One value per device (shared by every profile): a rolling average, each play weighing half, so a change of
     connection shows within a play or two. No test runs in the background.
   - No reading, or one older than STALE_MS: a 2-second probe of the link about to play (js/stremio.js resolve).
   ============================================================ */
(function (global) {
    "use strict";
    var TV = global.TV;
    var KEY = "netSpeed";                    // { mbps, at, prev, sid, n }
    var STALE_MS = 3 * 24 * 3600 * 1000;     // older than this: probe once before choosing
    var TICK_MS = 3000, WARMUP_MS = 8000, MAX_MBPS = 2000;
    var HEADROOM = 0.75;                     // a stream's average bitrate within 75 % of the line (bitrate peaks)
    var HOURS = { movie: 2.1, series: 0.85 }; // typical length when the stream's own is unknown

    function load() { var e = TV.load(KEY, null); return e && +e.mbps > 0 ? e : null; }
    function blend(old, cur) { return old > 0 ? old * 0.5 + cur * 0.5 : cur; }

    /* ---------- passive: samples while a debrid / addon stream plays ---------- */
    var sess = null;      // { token, from, samples:[], lastBuf, lastAt }
    function median(a) { var b = a.slice().sort(function (x, y) { return x - y; }), n = b.length; return n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2; }
    /* the session's value replaces its own earlier contribution, so a long play counts once */
    function commit(s, source) {
        if (!s || s.samples.length < 3) return;
        var m = median(s.samples), e = load() || {}, base = e.sid === s.id ? +e.prev || 0 : +e.mbps || 0;
        var v = blend(base, m);
        TV.save(KEY, { mbps: Math.round(v * 10) / 10, at: Date.now(), prev: base, sid: s.id, n: (e.sid === s.id ? +e.n || 1 : (+e.n || 0) + 1), src: source || "play" });
        if (!s.logged || Math.abs(s.logged - v) > v * 0.15) { s.logged = v; TV.log("netspeed: " + Math.round(m) + " Mbps this play, estimate " + Math.round(v) + " Mbps"); }
    }
    function eligible(c) {
        if (!c || !c.opts || c.opts.live) return false;
        if (!/^(stremio:|debrid:\/\/)/i.test(String(c.opts._via || ""))) return false;
        return !/^https?:\/\/(127\.0\.0\.1|localhost)[:\/]/i.test(String(c.url || ""));   // a local torrent engine measures the swarm, not the line
    }
    function tick() {
        var c = TV.player && TV.player.current ? TV.player.current() : null;
        if (!eligible(c) || /^(stremio:|debrid:\/\/)/i.test(String(c.url || ""))) {   // nothing, or the link still being asked
            if (sess && (!c || c.token !== sess.token)) { commit(sess); sess = null; }
            return;
        }
        var now = Date.now();
        if (!sess || sess.token !== c.token) { commit(sess); sess = { id: now + ":" + c.token, token: c.token, from: now, samples: [], lastBuf: null, lastAt: now, ticks: 0 }; }
        var st = null;
        try { st = TV.player.stats(); } catch (e) {}
        if (!st) return;
        var bw = +st.bandwidth || 0, buf = +st.buffered, dt = (now - sess.lastAt) / 1000;
        var grew = sess.lastBuf !== null && isFinite(buf) && dt > 0 && (buf - sess.lastBuf) / dt >= 0.3;
        var stalled = TV.player.isBuffering && TV.player.isBuffering();
        if (isFinite(buf)) sess.lastBuf = buf;
        sess.lastAt = now;
        if (now - sess.from < WARMUP_MS || bw <= 0) return;
        if (!grew && !stalled) return;                 // a full buffer only tops up at the stream's own bitrate
        var mbps = Math.min(MAX_MBPS, bw / 1e6);
        sess.samples.push(mbps);
        if (sess.samples.length > 200) sess.samples.shift();
        if (++sess.ticks % 20 === 0) commit(sess);     // a long play: written now and then, not only at the end
    }
    setInterval(tick, TICK_MS);
    global.addEventListener && global.addEventListener("pagehide", function () { commit(sess); });

    /* ---------- active: a short probe of the link about to play ---------- */
    function probe(url, ms) {
        ms = ms || 2000;
        return new Promise(function (res) {
            if (!/^https?:\/\//i.test(String(url || ""))) { res(0); return; }
            var x = new XMLHttpRequest(), t0 = 0, b0 = 0, tl = 0, bl = 0, done = false, guard;
            function finish() {
                if (done) return;
                done = true; clearTimeout(guard);
                try { x.abort(); } catch (e) {}
                var secs = (tl - t0) / 1000, bytes = bl - b0;
                res(secs >= 0.5 && bytes >= 512 * 1024 ? Math.min(MAX_MBPS, bytes * 8 / secs / 1e6) : 0);
            }
            try {
                x.open("GET", url, true);
                x.setRequestHeader("Range", "bytes=0-" + (64 * 1024 * 1024 - 1));
                x.responseType = "arraybuffer";
                x.onprogress = function (ev) {
                    var now = Date.now();
                    if (!t0) { t0 = now; b0 = ev.loaded; setTimeout(finish, ms); return; }   // from the first bytes: the wait for the server is not speed
                    tl = now; bl = ev.loaded;
                };
                x.onload = x.onerror = x.onabort = function () { finish(); };
                guard = setTimeout(finish, ms + 5000);
                x.send();
            } catch (e) { finish(); }
        }).then(function (mbps) {
            if (mbps > 0) {
                var e = load() || {}, v = blend(+e.mbps || 0, mbps);
                TV.save(KEY, { mbps: Math.round(v * 10) / 10, at: Date.now(), prev: +e.mbps || 0, sid: "", n: (+e.n || 0) + 1, src: "probe" });
                TV.log("netspeed: probe " + Math.round(mbps) + " Mbps, estimate " + Math.round(v) + " Mbps");
            } else TV.log("netspeed: probe gave no reading");
            return mbps;
        });
    }

    /* ---------- what the rest of the app asks ---------- */
    function estimate() { var e = load(); return e ? e.mbps : 0; }
    function stale() { var e = load(); return !e || Date.now() - (+e.at || 0) > STALE_MS; }
    /* the biggest stream (GB) that plays without stalls, for a movie or an episode; 0 = not known */
    function budgetGigs(type) {
        var m = estimate();
        if (!(m > 0)) return 0;
        var gbPerHour = m * HEADROOM * 3600 / 8 / 1000;
        return gbPerHour * (HOURS[type] || HOURS.movie);
    }
    function label() {
        var e = load();
        if (!e) return T("Not measured yet");
        var mins = Math.max(0, Math.round((Date.now() - (+e.at || 0)) / 60000));
        var ago = mins < 60 ? mins + " min" : mins < 2880 ? Math.round(mins / 60) + " h" : Math.round(mins / 1440) + " d";
        return Math.round(e.mbps) + " Mbps · " + ago;
    }
    function T(s) { return TV.t ? TV.t(s) : s; }
    function forget() { TV.drop(KEY); sess = null; }

    TV.netSpeed = { estimate: estimate, stale: stale, budgetGigs: budgetGigs, probe: probe, label: label, forget: forget,
                    _test: { tick: tick, commit: commit, median: median, session: function () { return sess; } } };
})(window);
