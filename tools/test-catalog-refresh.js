// The automatic refresh of an Xtream playlist: new movies must arrive within a day, also on a device with little memory
// and with a big playlist, whose hourly refresh brings the channels only. Real data.js, a fake clock, no network.
const assert = require("node:assert/strict"), fs = require("node:fs"), vm = require("node:vm");
const src = fs.readFileSync(__dirname + "/../app/js/data.js", "utf8"), noop = () => {}, HOUR = 3600e3;

function device({ hot, small, channels, store = {}, idb = {}, clock = { now: Date.UTC(2026, 11, 1) }, panel }) {
    const timers = new Set();
    const later = (fn, ms, every) => { const t = { fn, at: clock.now + (ms || 0), every }; timers.add(t); return t; };
    class FakeDate extends Date { constructor(...a) { super(...(a.length ? a : [clock.now])); } static now() { return clock.now; } }
    const TV = { SMALL: small, ANDROID: true, t: s => s, log: noop, toast: noop, pref: () => false, uid: () => "u", keyAt: 0,
        smart: { title: s => ({ title: s, year: 2026 }), channel: s => ({ name: s, key: s }), isSeparator: () => false, fold: s => s, category: s => ({ name: s }), lang: () => "" },
        load: (k, d) => k in store ? store[k] : d, save: (k, v) => { store[k] = v; }, drop: k => { delete store[k]; }, debounce: f => f,
        idb: { get: async k => idb[k] && structuredClone(idb[k]), set: async (k, v) => { idb[k] = JSON.parse(JSON.stringify(v)); return true; }, del: async k => { delete idb[k]; } },
        fetchJSON: async url => {
            const a = (/action=(\w+)/.exec(url) || [])[1];
            if (!a) return { user_info: { auth: 1 }, server_info: {} };
            if (/category_id=/.test(url)) {
                panel.hot = (panel.hot || 0) + 1;
                if (panel.onHot) panel.onHot(TV);
                if (a === "get_series") return [];
                return panel.movies.map(n => ({ stream_id: n, name: "Movie " + n, category_id: panel.ignores ? "9" : "1" }));
            }
            if (a === "get_vod_streams") { panel.reads++; if (panel.onRead) panel.onRead(store); return panel.movies.map(n => ({ stream_id: n, name: "Movie " + n, category_id: "1" })); }
            if (a === "get_live_streams") return Array.from({ length: channels }, (_, i) => ({ stream_id: i, name: "C" + i, category_id: "1" }));
            return /categories/.test(a) ? [{ category_id: "1", category_name: "Telugu" }] : [];
        } };
    if (hot) TV.homeCategories = kind => TV.data.catalog()[kind].cats;
    const window = { TV };
    vm.runInNewContext(src, Object.assign(window, { window, document: { hidden: false, addEventListener: noop }, console, Date: FakeDate, Promise,
        setTimeout: (f, ms) => later(f, ms), clearTimeout: t => timers.delete(t), setInterval: (f, ms) => later(f, ms, ms), clearInterval: t => timers.delete(t) }));
    async function settle() { for (let i = 0; i < 60; i++) await new Promise(setImmediate); }
    async function run(ms) {
        const end = clock.now + ms;
        for (;;) {
            const t = [...timers].sort((a, b) => a.at - b.at)[0];
            if (!t || t.at > end) break;
            clock.now = Math.max(clock.now, t.at);
            if (t.every) t.at += t.every; else timers.delete(t);
            t.fn(); await settle();
        }
        clock.now = end;
    }
    return { TV, D: TV.data, run, settle, store, idb, clock, titles: () => TV.data.catalog().movies.items.length };
}
const source = () => ({ sources: [{ id: "x", type: "xtream", name: "IPTV", server: "http://panel.invalid", user: "u", pass: "p" }] });

(async () => {
    for (const [name, small, channels] of [["little memory", true, 5], ["big playlist", false, 20001], ["ordinary", false, 5]]) {
        const panel = { movies: [1, 2], reads: 0 }, a = device({ small, channels, store: source(), panel });
        await a.D.start(noop); await a.settle();
        assert.equal(a.titles(), 2, name + ": first load");
        panel.movies.push(3);
        await a.run(26 * HOUR);                     // left on: the channels refresh all along
        assert.equal(a.titles(), 3, name + ": the new movie is there within a day");
        if (name !== "ordinary") assert.equal(panel.reads, 2, name + ": the movies are read once a day only");

        // used a few hours, closed, opened again: the day still counts from the movies, not from the channels
        panel.movies.push(4);
        let d = a;
        for (let i = 0; i < 5; i++) { d = device({ small, channels, store: a.store, idb: a.idb, clock: a.clock, panel }); await d.D.start(noop); await d.run(7 * HOUR); }
        assert.equal(d.titles(), 4, name + ": also with restarts");

        // a catalog saved by an older version has no date for its movies: read again at the first quiet moment
        delete a.idb["cat:x"].vodAt; a.idb["cat:x"].at = a.clock.now - 7 * HOUR; panel.movies.push(5);
        d = device({ small, channels, store: a.store, idb: a.idb, clock: a.clock, panel });
        await d.D.start(noop); await d.run(5 * 60e3);
        assert.equal(d.titles(), 5, name + ": a catalog from before this fix");
    }
    // a full refresh that closed the app is not tried again at every start
    const panel = { movies: [1], reads: 0 }, a = device({ small: true, channels: 5, store: source(), panel });
    await a.D.start(noop); await a.settle();
    a.store.bigRefresh = { id: "x", at: a.clock.now }; panel.reads = 0;
    await a.run(6 * 24 * HOUR); assert.equal(panel.reads, 0, "channels only after a closing");
    await a.run(2 * 24 * HOUR); assert.ok(panel.reads >= 1, "tried again a week later");
    // the hourly check of the Home languages' categories, on those same devices
    for (const [name, small, channels] of [["little memory", true, 5], ["big playlist", false, 20001]]) {
        const panel = { movies: [1, 2], reads: 0 }, a = device({ hot: true, small, channels, store: source(), panel });
        await a.D.start(noop); await a.settle();
        panel.movies.push(3); await a.run(1.5 * HOUR);
        assert.equal(a.titles(), 3, name + ": the new movie is there within the hour");
        assert.equal(panel.reads, 1, name + ": without reading the whole list again");
        const b = device({ hot: true, small, channels, store: a.store, idb: a.idb, clock: a.clock, panel });
        await b.D.start(noop); assert.equal(b.titles(), 3, name + ": and it was saved");
        panel.hot = 0; await b.run(5 * HOUR); assert.ok(panel.hot >= 4 && panel.hot <= 6, name + ": once an hour, asked " + panel.hot);
        assert.equal(b.titles(), 3, name + ": nothing twice");
        panel.movies.shift(); await b.run(26 * HOUR); assert.equal(b.titles(), 2, name + ": a title removed by the provider goes with the daily refresh");
    }
    {   // an ordinary device reads everything each hour already
        const panel = { movies: [1], reads: 0 }, a = device({ hot: true, small: false, channels: 5, store: source(), panel });
        await a.D.start(noop); await a.run(5 * HOUR); assert.equal(panel.hot, undefined);
    }
    {   // a server that ignores the category is not asked again
        const panel = { movies: [1], reads: 0, ignores: true }, a = device({ hot: true, small: true, channels: 5, store: source(), panel });
        await a.D.start(noop); await a.settle(); panel.movies.push(2);
        await a.run(8 * HOUR); assert.equal(panel.hot, 1); assert.equal(a.titles(), 1);
    }
    {   // a video that starts meanwhile stops it; it goes on once the video ends
        let playing = false;
        const panel = { movies: [1], reads: 0 }, a = device({ hot: true, small: true, channels: 5, store: source(), panel });
        a.TV.player = { current: () => playing, isBuffering: () => false };
        await a.D.start(noop); await a.settle();
        playing = true; panel.movies.push(2); await a.run(3 * HOUR); assert.equal(panel.hot, undefined, "nothing during a video");
        playing = false; await a.run(10 * 60e3); assert.equal(a.titles(), 2);
    }
    {   // An overdue background job must not use standby to bypass the quiet period.
        const panel = { movies: [1], reads: 0 }, a = device({ small: false, channels: 5, store: source(), panel });
        await a.D.start(noop); await a.settle();
        panel.movies.push(2);
        a.TV.wakeDelay = () => 15000;
        await a.run(2 * HOUR);
        assert.equal(panel.reads, 1, "no sleeping TV refresh");
        a.TV.wokeAt = a.clock.now;
        a.TV.wakeDelay = () => Math.max(0, a.TV.wokeAt + 5000 - a.clock.now);
        await a.run(40000);
        a.TV.keyAt = a.clock.now;
        await a.run(40000);
        assert.equal(panel.reads, 1, "first key restarts quiet time after the overnight deadline");
        await a.run(15000);
        assert.equal(a.titles(), 2, "maintenance resumes when idle");
    }
    console.log("catalog refresh: OK");
})().catch(e => { console.error(e); process.exit(1); });
