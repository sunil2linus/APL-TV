/* Local, profile-scoped Home preferences. Ranking never starts a network request. */
(function (global) {
    "use strict";
    var TV = global.TV, D = TV.data, DAY = 86400000;
    function day() {
        var d = new Date();
        return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY);
    }
    function hash(s) {
        var h = 2166136261;
        for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
        return h >>> 0;
    }
    function idOf(x, m) {
        var id = (x._ref && x._ref.id) || x.tmdb || (m && m.tmdbId);
        return /^\d+$/.test(id || "") ? +id : 0;
    }
    function key(x, m) {
        var id = idOf(x, m);
        return (x.kind === "series" ? "s" : "m") + (id || "@" + hash(String(x.id)));
    }
    function people(m) {
        if (!m) return [];
        return (m.director || []).slice(0, 2).map(function (n) { return "d" + hash(String(n)); })
            .concat((m.cast || []).slice(0, 4).filter(function (a) { return a.id; }).map(function (a) { return "a" + a.id; }));
    }
    function facts(x, m, ref) {
        var r = ref || x._ref || {};
        return { k: key(x, m), id: idOf(x, m), series: x.kind === "series",
            g: (r.g || (m && m.genreIds) || []).slice(0, 4),
            l: r.l || x.tLang || x.wLang || (m && m.olang) || "", p: people(m) };
    }
    function likes() { return TV.load("auraLikes", []) || []; }
    function likeIndex(x, m) {
        var k = key(x, m), local = hash(String(x.id)), a = likes();
        for (var i = 0; i < a.length; i++) if (a[i].k === k || (a[i].local === local && a[i].series === (x.kind === "series"))) return i;
        return -1;
    }
    function toggle(x, m, r) {
        var old = likes(), a = old.slice(), i = likeIndex(x, m);
        if (i >= 0) a.splice(i, 1);
        else {
            var f = facts(x, m, r);
            f.local = hash(String(x.id));
            a.unshift(f);
        }
        if (TV.save("auraLikes", a) === false) { TV.save("auraLikes", old); return null; }
        return i < 0;
    }
    // Tapping before Detail has its metadata must still train the correct title.
    function enrich(x, m, ref) {
        var i = likeIndex(x, m);
        if (i < 0 || !m || !m.tmdbId) return false;
        var a = likes().slice(), old = a[i], f = facts(x, m, ref);
        if (old.id && old.id !== f.id) return false;
        if (old.id && (old.g.length || !f.g.length) && (old.l || !f.l) && (old.p.length || !f.p.length)) return false;
        f.local = old.local;
        if (!f.l) f.l = old.l;
        if (!f.g.length) f.g = old.g;
        if (!f.p.length) f.p = old.p;
        a[i] = f;
        return TV.save("auraLikes", a) !== false;
    }
    function watchWeight(r) {
        if (!r || r.manual) return 0;
        if (r.done || r.upNext) return r.replayed ? 1.45 : 1;
        if (r.pos < 300 || !r.dur) return 0;
        var fraction = r.pos / r.dur;
        return fraction >= 0.85 ? 1 : fraction >= 0.5 ? 0.7 : fraction >= 0.25 ? 0.35 : 0.12;
    }
    // Keep explicit preferences stronger than passive signals. Likes need no minimum watch time.
    function model(history, saved, refFor) {
        var stats = {}, peaks = {}, seeds = [], used = {}, liked = likes(), watched = [], list = [];
        function signal(group, id, amount) {
            if (!id) return;
            var k = group + id;
            stats[k] = (stats[k] || 0) + amount;
            peaks[group] = Math.max(peaks[group] || 0, stats[k]);
        }
        function learn(f, w) {
            signal("l", f.l, w);
            signal("t", f.series ? "s" : "m", w);
            f.g.forEach(function (g) { signal("g", g, w); });
            f.p.forEach(function (p) { signal("p", p, w); });
            return { f: f, weight: w };
        }
        function fromItem(x) {
            var m = TV.meta && TV.meta.known && TV.meta.known(x);
            return facts(x, m, refFor(x, m));
        }
        var explicit = liked.slice(0, 100).map(function (f) { return learn(f, 2); });
        history.map(function (x) { return { x: x, r: D.resumeOf(x.id) }; })
            .filter(function (a) { return watchWeight(a.r) > 0; })
            .sort(function (a, b) { return b.r.at - a.r.at; }).slice(0, 80).forEach(function (a, i) {
                var f = a.r.taste || fromItem(a.x), entry = learn(f, watchWeight(a.r) / (1 + i / 24));
                entry.item = a.x;
                watched.push(entry);
            });
        saved.slice(0, 20).forEach(function (x) { list.push(learn(fromItem(x), 0.5)); });
        watched.sort(function (a, b) { return b.weight - a.weight; });
        function take(entries, limit) {
            for (var i = 0; i < entries.length && limit && seeds.length < 8; i++) {
                var a = entries[i];
                if ((!a.f.id && !a.item) || used[a.f.k]) continue;
                used[a.f.k] = true; seeds.push(a); limit--;
            }
        }
        take(explicit, 3); take(watched, 4); take(list, 1);
        take(watched, 8); take(explicit, 8); take(list, 8);
        function affinity(f) {
            function value(g, id) { return (stats[g + id] || 0) / Math.max(2, peaks[g] || 0); }
            function best(g, ids) { return ids.reduce(function (v, id) { return Math.max(v, value(g, id)); }, 0); }
            return 0.45 * best("g", f.g) + 0.25 * value("l", f.l) + 0.1 * value("t", f.series ? "s" : "m") + 0.2 * best("p", f.p);
        }
        return { seeds: seeds, affinity: affinity, facts: fromItem, liked: liked };
    }
    function vote(r) {
        var n = r.n || 0;
        return ((r.v || 0) * n + 6 * 80) / (n + 80) / 10;
    }
    function popularity(r) { return Math.min(1, Math.log(1 + Math.max(0, r.pop || 0)) / Math.log(151)); }
    function novelty(k, d) { return hash(k + "/" + d + "/" + hash(k)) / 4294967296; }

    function hero(rows, taste, refFor, previous) {
        var today = day(), stored = TV.load("auraHeroDays", {}) || {}, prior = stored.day === today ? stored.prior : stored.ids;
        var seen = {}, blocked = {}, pool = [], selected = [], genres = {}, langs = {}, eligible = {};
        var year = new Date().getFullYear();
        function block(x) { if (x) { blocked[key(x)] = true; blocked["@" + x.id] = true; } }
        rows.forEach(function (row) {
            if (row.kind === "wide") (row.items || []).forEach(function (a) { if (a.resume) block(a.item); });
        });
        var resume = TV.load("resume", {}) || {};
        Object.keys(resume).forEach(function (id) {
            var r = resume[id];
            if (!r || r.ep && id !== r.item || !(r.done || r.upNext || r.pos >= 10)) return;
            blocked["@" + id] = true;
            var m = /\|([ms])t(\d+)$/.exec(id);
            if (m) blocked[m[1] + m[2]] = true;
        });
        // Background discoveries usually leave all nine in place. Avoid rescoring
        // hundreds of items every time the progress counter changes.
        if (previous && previous.length === 9) {
            var live = Object.create(null);
            rows.forEach(function (row) {
                if (!row.hero) return;
                (row.all || row.items || []).forEach(function (x) {
                    if (x && x.backdrop && !x.srvDone) live[x.id] = x;
                });
            });
            if (previous.every(function (x) { return live[x.id] && !blocked[key(x)] && !blocked["@" + x.id]; })) {
                return previous.map(function (x) { return live[x.id]; });
            }
        }
        function consider(x) {
            if (!x || !x.backdrop || x.srvDone || blocked["@" + x.id]) return;
            var k = key(x);
            if (seen[k] || blocked[k]) return;
            seen[k] = true;
            var r = refFor(x) || x._ref || {}, y = +(r.y || x.year) || parseInt(x.released, 10) || 0;
            var f = taste.facts(x), affinity = taste.affinity(f), q = TV.stremio && TV.stremio.badge && f.id ? TV.stremio.badge(x.kind, f.id) : "";
            var date = Date.parse(r.d || x.released || ""), fresh = isFinite(date) ? Math.max(0, Math.min(1, 1 - (Date.now() - date) / (730 * DAY))) : 0.4;
            var quality = /4K|2160|UHD/i.test(q || x.name) ? 10 : /1080|FHD/i.test(q || x.name) ? 7 : 4;
            var art = /w1280|original/.test(x.backdrop) ? 15 : 10;
            var score = 25 * popularity(r) + 20 * vote(r) + 20 * affinity + 15 * fresh + art + quality;
            if (prior && prior.indexOf(k) >= 0) score -= 25;
            var a = { k:k, x:x, score:score, f:f, recent:!y || y >= year - 2, match:affinity,
                gem:vote(r) - 0.35 * popularity(r), random:novelty(k, today) };
            pool.push(a); eligible[k] = a;
        }
        rows.forEach(function (row) {
            if (row.hero) (row.all || row.items || []).slice(0, 45).forEach(consider);
        });
        if (pool.length < 3) rows.forEach(function (row) {
            if (row.kind !== "wide") (row.items || []).forEach(consider);
        });
        var recent = pool.filter(function (a) { return a.recent; });
        if (recent.length) pool = recent;
        function pick(a) {
            selected.push(a); a.picked = true;
            var g = a.f.g[0], l = a.f.l;
            if (g) genres[g] = (genres[g] || 0) + 1;
            if (l) langs[l] = (langs[l] || 0) + 1;
        }
        // Keep already visible slots across discovery waves. Drop entries that became ineligible.
        (previous || []).forEach(function (x) {
            var a = eligible[key(x)];
            if (a && !a.picked && (a.recent || !recent.length)) pick(a);
        });
        while (selected.length < Math.min(9, pool.length)) {
            var slot = selected.length, best, high = -Infinity;
            pool.forEach(function (a) {
                if (a.picked) return;
                var langCount = langs[a.f.l] || 0, genreCount = genres[a.f.g[0]] || 0;
                var bonus = slot < 3 ? 0 : slot < 5 ? 32 * a.match : slot < 7 ? (a.f.l && !langCount ? 50 : 0)
                    : slot === 7 ? 48 * a.gem : 55 * a.random;
                var score = a.score + bonus + 6 * a.random - 4 * langCount - (genreCount >= 3 ? 150 : 3 * genreCount);
                if (score > high) { high = score; best = a; }
            });
            if (!best) break;
            pick(best);
        }
        var ids = selected.map(function (a) { return a.k; });
        if (ids.length && (stored.day !== today || (stored.ids || []).join() !== ids.join())) {
            TV.save("auraHeroDays", { day:today, ids:ids, prior:prior || [] });
        }
        return selected.map(function (a) { return a.x; });
    }
    TV.taste = { day:day, key:key, idOf:idOf, facts:facts, model:model, hero:hero, watchWeight:watchWeight,
        vote:vote, novelty:novelty, enrich:enrich, liked:function (x, m) { return likeIndex(x, m) >= 0; }, toggle:toggle };
})(window);
