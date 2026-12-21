/* Local, profile-scoped Home preferences. Ranking never starts a network request. */
(function (global) {
    "use strict";
    var TV = global.TV, D = TV.data, DAY = 86400000;
    var ACTIVE_LIKE_WINDOW_MS = 21 * DAY, MAX_WATCHES_WITHOUT_LIKE = 4, MIN_LIKE_RATIO = 0.25;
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
    function dislikes() { return TV.load("auraDislikes", []) || []; }
    function findIn(list, x, m) {
        var k = key(x, m), local = hash(String(x.id));
        for (var i = 0; i < list.length; i++) {
            if (list[i].k === k || (list[i].local === local && list[i].series === (x.kind === "series"))) return i;
        }
        return -1;
    }
    function likeIndex(x, m) { return findIn(likes(), x, m); }
    function dislikeIndex(x, m) { return findIn(dislikes(), x, m); }
    function toggleStore(storeKey, otherKey, x, m, r) {
        var old = TV.load(storeKey, []) || [], a = old.slice(), i = findIn(a, x, m);
        var otherOld = TV.load(otherKey, []) || [], other = otherOld.slice(), oi = findIn(other, x, m);
        if (i >= 0) a.splice(i, 1);
        else {
            var f = facts(x, m, r);
            f.local = hash(String(x.id));
            f.at = Date.now();
            a.unshift(f);
            if (oi >= 0) other.splice(oi, 1);
        }
        if (TV.save(storeKey, a) === false) { TV.save(storeKey, old); return null; }
        if (i < 0 && oi >= 0) TV.save(otherKey, other);
        return i < 0;
    }
    function toggle(x, m, r) { return toggleStore("auraLikes", "auraDislikes", x, m, r); }
    function toggleDislike(x, m, r) { return toggleStore("auraDislikes", "auraLikes", x, m, r); }
    function enrichStore(storeKey, x, m, ref) {
        var list = TV.load(storeKey, []) || [], i = findIn(list, x, m);
        if (i < 0 || !m || !m.tmdbId) return false;
        var a = list.slice(), old = a[i], f = facts(x, m, ref);
        if (old.id && old.id !== f.id) return false;
        if (old.id && (old.g.length || !f.g.length) && (old.l || !f.l) && (old.p.length || !f.p.length)) return false;
        f.local = old.local;
        if (old.at) f.at = old.at;
        if (!f.l) f.l = old.l;
        if (!f.g.length) f.g = old.g;
        if (!f.p.length) f.p = old.p;
        a[i] = f;
        return TV.save(storeKey, a) !== false;
    }
    // Tapping before Detail has its metadata must still train the correct title.
    function enrich(x, m, ref) {
        var a = enrichStore("auraLikes", x, m, ref);
        var b = enrichStore("auraDislikes", x, m, ref);
        return a || b;
    }
    function watchWeight(r) {
        if (!r || r.manual) return 0;
        if (r.done || r.upNext) return r.replayed ? 1.45 : 1;
        if (r.pos < 300 || !r.dur) return 0;
        var fraction = r.pos / r.dur;
        return fraction >= 0.85 ? 1 : fraction >= 0.5 ? 0.7 : fraction >= 0.25 ? 0.35 : 0.12;
    }
    // Only weight Likes when the user is actively & regularly liking titles; otherwise fall back to watch history + My List.
    function likesActive(liked, history, now) {
        now = now || Date.now();
        if (!liked || !liked.length) return false;
        var latest = 0, recentLikes = 0;
        for (var i = 0; i < liked.length; i++) {
            var at = (liked[i] && +liked[i].at) || 0;
            if (at > latest) latest = at;
            if (at && now - at <= ACTIVE_LIKE_WINDOW_MS) recentLikes++;
        }
        if (!latest || now - latest > ACTIVE_LIKE_WINDOW_MS || !recentLikes) return false;
        var recentWatches = 0, watchesSince = 0;
        (history || []).forEach(function (x) {
            var r = D.resumeOf(x.id);
            if (watchWeight(r) <= 0) return;
            var wat = +r.at || 0;
            if (wat && now - wat <= ACTIVE_LIKE_WINDOW_MS) recentWatches++;
            if (wat > latest) watchesSince++;
        });
        if (watchesSince >= MAX_WATCHES_WITHOUT_LIKE) return false;
        if (recentWatches >= 3 && (recentLikes / recentWatches) < MIN_LIKE_RATIO) return false;
        return true;
    }
    // Keep explicit preferences stronger than passive signals when active. Explicit dislikes always suppress matching tastes.
    function model(history, saved, refFor, now) {
        var stats = {}, peaks = {}, negStats = {}, negPeaks = {}, seeds = [], used = {};
        var liked = likes(), dislikedList = dislikes(), watched = [], list = [];
        var useLikes = likesActive(liked, history, now);
        function signal(map, pk, group, id, amount) {
            if (!id) return;
            var k = group + id;
            map[k] = (map[k] || 0) + amount;
            pk[group] = Math.max(pk[group] || 0, map[k]);
        }
        function learn(f, w) {
            signal(stats, peaks, "l", f.l, w);
            signal(stats, peaks, "t", f.series ? "s" : "m", w);
            f.g.forEach(function (g) { signal(stats, peaks, "g", g, w); });
            f.p.forEach(function (p) { signal(stats, peaks, "p", p, w); });
            return { f: f, weight: w };
        }
        function learnDislike(f, w) {
            signal(negStats, negPeaks, "l", f.l, w);
            f.g.forEach(function (g) { signal(negStats, negPeaks, "g", g, w); });
            f.p.forEach(function (p) { signal(negStats, negPeaks, "p", p, w); });
        }
        function fromItem(x) {
            var m = TV.meta && TV.meta.known && TV.meta.known(x);
            return facts(x, m, refFor(x, m));
        }
        var dislikedKeys = Object.create(null);
        dislikedList.slice(0, 100).forEach(function (f) { dislikedKeys[f.k] = true; learnDislike(f, 2); });
        var explicit = useLikes ? liked.slice(0, 100).map(function (f) { return learn(f, 2); }) : [];
        history.map(function (x) { return { x: x, r: D.resumeOf(x.id) }; })
            .filter(function (a) { return watchWeight(a.r) > 0; })
            .sort(function (a, b) { return b.r.at - a.r.at; }).slice(0, 80).forEach(function (a, i) {
                var f = a.r.taste || fromItem(a.x);
                if (dislikedKeys[f.k]) return;
                var entry = learn(f, watchWeight(a.r) / (1 + i / 24));
                entry.item = a.x;
                watched.push(entry);
            });
        saved.slice(0, 20).forEach(function (x) {
            var f = fromItem(x);
            if (!dislikedKeys[f.k]) list.push(learn(f, 0.5));
        });
        watched.sort(function (a, b) { return b.weight - a.weight; });
        function take(entries, limit) {
            for (var i = 0; i < entries.length && limit && seeds.length < 8; i++) {
                var a = entries[i];
                if ((!a.f.id && !a.item) || used[a.f.k] || dislikedKeys[a.f.k]) continue;
                used[a.f.k] = true; seeds.push(a); limit--;
            }
        }
        if (useLikes) {
            take(explicit, 3); take(watched, 4); take(list, 1);
            take(watched, 8); take(explicit, 8); take(list, 8);
        } else {
            take(watched, 7); take(list, 1);
            take(watched, 8); take(list, 8);
        }
        function affinity(f) {
            if (dislikedKeys[f.k]) return -1;
            function value(map, pk, g, id) { return (map[g + id] || 0) / Math.max(2, pk[g] || 0); }
            function best(map, pk, g, ids) { return ids.reduce(function (v, id) { return Math.max(v, value(map, pk, g, id)); }, 0); }
            var pos = 0.45 * best(stats, peaks, "g", f.g) + 0.25 * value(stats, peaks, "l", f.l)
                + 0.1 * value(stats, peaks, "t", f.series ? "s" : "m") + 0.2 * best(stats, peaks, "p", f.p);
            var neg = 0.55 * best(negStats, negPeaks, "g", f.g) + 0.15 * value(negStats, negPeaks, "l", f.l)
                + 0.3 * best(negStats, negPeaks, "p", f.p);
            return pos - 0.85 * neg;
        }
        return { seeds: seeds, affinity: affinity, facts: fromItem, liked: liked, disliked: dislikedList, likesActive: useLikes };
    }
    function vote(r) {
        var n = r.n || 0;
        return ((r.v || 0) * n + 6 * 80) / (n + 80) / 10;
    }
    function popularity(r) { return Math.min(1, Math.log(1 + Math.max(0, r.pop || 0)) / Math.log(151)); }
    function novelty(k, d) { return hash(k + "/" + d + "/" + hash(k)) / 4294967296; }

    function hero(rows, taste, refFor, previous, allowPoster) {
        var today = day(), stored = TV.load("auraHeroDays", {}) || {}, prior = stored.day === today ? stored.prior : stored.ids;
        var seen = {}, blocked = {}, pool = [], selected = [], genres = {}, langs = {}, eligible = {};
        var year = new Date().getFullYear();
        function block(x) { if (x) { blocked[key(x)] = true; blocked["@" + x.id] = true; } }
        rows.forEach(function (row) {
            if (row.kind === "wide") (row.items || []).forEach(function (a) { if (a.resume) block(a.item); });
        });
        ((taste && taste.disliked) || dislikes()).forEach(function (f) { if (f && f.k) blocked[f.k] = true; });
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
                    if (x && (x.backdrop || (allowPoster && x.poster)) && !x.srvDone) live[x.id] = x;
                });
            });
            if (previous.every(function (x) { return live[x.id] && !blocked[key(x)] && !blocked["@" + x.id]; })) {
                return previous.map(function (x) { return live[x.id]; });
            }
        }
        function consider(x) {
            if (!x || (!x.backdrop && !(allowPoster && x.poster)) || x.srvDone || blocked["@" + x.id]) return;
            var k = key(x);
            if (seen[k] || blocked[k]) return;
            seen[k] = true;
            var r = refFor(x) || x._ref || {}, y = +(r.y || x.year) || parseInt(x.released, 10) || 0;
            var f = taste.facts(x), affinity = taste.affinity(f), q = TV.stremio && TV.stremio.badge && f.id ? TV.stremio.badge(x.kind, f.id) : "";
            var date = Date.parse(r.d || x.released || ""), fresh = isFinite(date) ? Math.max(0, Math.min(1, 1 - (Date.now() - date) / (730 * DAY))) : 0.4;
            var quality = /4K|2160|UHD/i.test(q || x.name) ? 10 : /1080|FHD/i.test(q || x.name) ? 7 : 4;
            var art = /w1280|original/.test(x.backdrop) ? 15 : (x.backdrop ? 10 : 2);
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
        likesActive:likesActive, vote:vote, novelty:novelty, enrich:enrich,
        liked:function (x, m) { return likeIndex(x, m) >= 0; }, toggle:toggle,
        disliked:function (x, m) { return dislikeIndex(x, m) >= 0; }, toggleDislike:toggleDislike };
})(window);
