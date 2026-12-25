/* Two-way Trakt history, resume, and scrobble sync. Strict ES5. */
(function (global) {
    "use strict";
    var TV = global.TV = global.TV || {};

    var ACCOUNT_ID = "main";
    var outboxMem = Object.create(null);   // pid -> array of pending ops
    var syncStateMem = Object.create(null); // pid -> { lastSync, firstSyncDone, activities }
    var flushing = Object.create(null);    // pid -> boolean
    var retryTimers = Object.create(null); // pid -> timerId
    var syncing = Object.create(null);     // pid -> Promise
    var lastAutoAt = 0;
    var sessionSeq = 0;

    function profileId() {
        try {
            if (TV.profiles && TV.profiles.active) {
                var p = TV.profiles.active();
                if (p && p.id) return String(p.id);
            }
        } catch (e) {}
        return "default";
    }
    function isKids() {
        try { return !!(TV.profiles && TV.profiles.isKids && TV.profiles.isKids()); } catch (e) { return false; }
    }
    function acct() { return TV.traktAccount || null; }
    function isReady() {
        var A = acct();
        return !!(TV.trakt && TV.trakt.configured && TV.trakt.configured() && A && A.isConnected && A.isConnected() && !isKids());
    }
    function opts() {
        var A = acct();
        try { return (A && A.getOpts && A.getOpts()) || {}; } catch (e) { return {}; }
    }
    function anyOptOn(o) {
        o = o || opts();
        return !!(o.scrobble || o.history || o.resume || o.watchlistLink);
    }
    function epoch(pid) {
        var A = acct();
        return (A && A.accountEpoch) ? A.accountEpoch(pid) : 0;
    }
    function outboxKey(pid) { return "traktq:" + pid + ":" + ACCOUNT_ID; }
    function stateKey(pid) { return "traktSyncState:" + pid; }

    /* ---------- Persistent state & outbox ---------- */
    function readState(pid) {
        if (syncStateMem[pid]) return syncStateMem[pid];
        var s = null;
        try {
            var raw = global.localStorage && global.localStorage.getItem("aura." + stateKey(pid));
            if (raw) s = JSON.parse(raw);
        } catch (e) {}
        if (!s || typeof s !== "object") s = { lastSync: 0, firstSyncDone: false, activities: {} };
        syncStateMem[pid] = s;
        return s;
    }
    function saveState(pid, s) {
        syncStateMem[pid] = s;
        try {
            if (global.localStorage) global.localStorage.setItem("aura." + stateKey(pid), JSON.stringify(s));
        } catch (e) {}
    }
    function getOutbox(pid) {
        if (!outboxMem[pid]) outboxMem[pid] = [];
        return outboxMem[pid];
    }
    function loadOutbox(pid) {
        if (outboxMem[pid]) return Promise.resolve(outboxMem[pid]);
        if (!TV.idb || !TV.idb.get) { outboxMem[pid] = []; return Promise.resolve(outboxMem[pid]); }
        return TV.idb.get(outboxKey(pid)).then(function (arr) {
            outboxMem[pid] = Array.isArray(arr) ? arr : [];
            return outboxMem[pid];
        }, function () {
            outboxMem[pid] = [];
            return outboxMem[pid];
        });
    }
    function persistOutbox(pid) {
        var list = getOutbox(pid);
        if (TV.idb && TV.idb.set) {
            try { TV.idb.set(outboxKey(pid), list.slice()); } catch (e) {}
        }
    }

    /* ---------- Canonical media mapping (D2.1) ---------- */
    function cleanImdb(v) {
        var s = String(v || "").trim();
        return /^tt\d+$/.test(s) ? s : "";
    }
    function cleanTmdb(v) {
        var n = parseInt(v, 10);
        return (isFinite(n) && n > 0) ? n : 0;
    }
    function extractIds(item) {
        if (!item || typeof item !== "object") return { imdb: "", tmdb: 0 };
        var m = (TV.meta && TV.meta.known) ? TV.meta.known(item) : null;
        var imdb = cleanImdb(item.imdb) || cleanImdb(item.imdbId) || cleanImdb(item._imdb) ||
            cleanImdb(item.sid) || cleanImdb(item.seriesId) || cleanImdb(m && m.imdbId);
        var tmdb = cleanTmdb(item.tmdb) || cleanTmdb(item._ref && item._ref.id) || cleanTmdb(m && m.tmdbId);
        if (!tmdb && /^tmdb:(\d+)$/.test(String(item.sid || ""))) tmdb = cleanTmdb(String(item.sid).slice(5));
        if (!tmdb && /^tmdb:(\d+)$/.test(String(item.seriesId || ""))) tmdb = cleanTmdb(String(item.seriesId).slice(5));
        return { imdb: imdb, tmdb: tmdb };
    }
    function buildIdsObj(ids) {
        var o = {};
        if (ids.imdb) o.imdb = ids.imdb;
        if (ids.tmdb) o.tmdb = ids.tmdb;
        return (o.imdb || o.tmdb) ? o : null;
    }
    function canonicalPayload(item, ep) {
        if (!item || (item.kind !== "movie" && item.kind !== "series")) return null;
        var ids = buildIdsObj(extractIds(item));
        if (!ids) return null;
        if (item.kind === "movie" || !ep) {
            return { kind: "movie", mediaKey: "m:" + (ids.imdb || ("t" + ids.tmdb)), movie: { ids: ids } };
        }
        var s = parseInt(ep.season, 10), e = parseInt(ep.episode, 10);
        if (!isFinite(s) || s < 0 || !isFinite(e) || e <= 0) return null;
        var epIds = null;
        if (ep.imdb && cleanImdb(ep.imdb)) epIds = { imdb: cleanImdb(ep.imdb) };
        else if (ep.tmdb && cleanTmdb(ep.tmdb)) epIds = { tmdb: cleanTmdb(ep.tmdb) };
        var epObj = { season: s, number: e };
        if (epIds) epObj.ids = epIds;
        return {
            kind: "episode",
            mediaKey: "e:" + (ids.imdb || ("t" + ids.tmdb)) + ":" + s + ":" + e,
            show: { ids: ids },
            episode: epObj
        };
    }

    function clampPct(posSec, durSec) {
        if (!(durSec > 0) || !(posSec >= 0)) return 0;
        var p = (posSec / durSec) * 100;
        if (!isFinite(p)) return 0;
        return Math.round(Math.max(0, Math.min(100, p)) * 100) / 100;
    }

    function scrobbleBody(canon, pct) {
        var body = { progress: pct };
        if (canon.kind === "movie") body.movie = canon.movie;
        else { body.show = canon.show; body.episode = canon.episode; }
        return body;
    }
    function historyBody(canon, watchedAtIso) {
        if (canon.kind === "movie") {
            var m = { ids: canon.movie.ids };
            if (watchedAtIso) m.watched_at = watchedAtIso;
            return { movies: [m] };
        }
        var ep = { number: canon.episode.number };
        if (watchedAtIso) ep.watched_at = watchedAtIso;
        return { shows: [{ ids: canon.show.ids, seasons: [{ number: canon.episode.season, episodes: [ep] }] }] };
    }

    /* ---------- Outbox queue & collapsing (D2.5) ---------- */
    function enqueue(pid, op) {
        var q = getOutbox(pid), i;
        // Never queue scrobble/start offline
        if (op.type === "start") return;
        if (op.type === "pause") {
            for (i = q.length - 1; i >= 0; i--) {
                if (q[i].mediaKey === op.mediaKey && q[i].type === "pause") q.splice(i, 1);
            }
        } else if (op.type === "history_add") {
            for (i = q.length - 1; i >= 0; i--) {
                if (q[i].mediaKey === op.mediaKey && (q[i].type === "pause" || q[i].type === "history_add")) q.splice(i, 1);
            }
        } else if (op.type === "history_remove") {
            for (i = q.length - 1; i >= 0; i--) {
                if (q[i].mediaKey === op.mediaKey && (q[i].type === "history_add" || q[i].type === "history_remove")) q.splice(i, 1);
            }
        }
        op.opId = "op_" + Date.now().toString(36) + "_" + (++sessionSeq);
        op.createdAt = Date.now();
        op.attempts = 0;
        q.push(op);
        if (q.length > 200) q.splice(0, q.length - 200);
        persistOutbox(pid);
    }

    function sendOp(op) {
        var A = acct();
        if (!A || !A.authedRequest) return Promise.reject(new Error("Not connected"));
        var path = op.type === "pause" ? "/scrobble/pause"
            : op.type === "history_add" ? "/sync/history"
            : op.type === "history_remove" ? "/sync/history/remove"
            : op.type === "watchlist_add" ? "/sync/watchlist"
            : op.type === "watchlist_remove" ? "/sync/watchlist/remove" : "";
        if (!path) return Promise.resolve({ ok: true });
        return A.authedRequest(path, { method: "POST", body: op.payload, noCoalesce: true, priority: false });
    }

    function flushOutbox(pid) {
        pid = pid || profileId();
        if (!isReady() || flushing[pid]) return Promise.resolve(0);
        var myEpoch = epoch(pid);
        flushing[pid] = true;
        var sent = 0;
        function step() {
            if (!isReady() || epoch(pid) !== myEpoch || profileId() !== pid) {
                flushing[pid] = false;
                return Promise.resolve(sent);
            }
            var q = getOutbox(pid);
            if (!q.length) { flushing[pid] = false; return Promise.resolve(sent); }
            var op = q[0];
            op.attempts = (op.attempts || 0) + 1;
            return sendOp(op).then(function () {
                if (epoch(pid) !== myEpoch) { flushing[pid] = false; return sent; }
                q.shift();
                persistOutbox(pid);
                sent++;
                return step();
            }, function (err) {
                flushing[pid] = false;
                if (epoch(pid) !== myEpoch) return sent;
                var st = (err && err.status) || 0;
                // Permanent client/validation error: drop bad op so queue is never poisoned
                if (st === 404 || st === 422 || st === 409) {
                    q.shift();
                    persistOutbox(pid);
                    return flushOutbox(pid);
                }
                if (st === 401 || st === 403) return sent;
                // Transient failure (offline, 429, 5xx): schedule jittered backoff retry
                var delay = (err && err.retryAfter) ? err.retryAfter * 1000 : Math.min(120000, Math.pow(2, Math.min(6, op.attempts)) * 1000 + Math.floor(Math.random() * 1000));
                if (retryTimers[pid]) clearTimeout(retryTimers[pid]);
                retryTimers[pid] = setTimeout(function () { retryTimers[pid] = null; flushOutbox(pid); }, delay);
                return sent;
            });
        }
        return loadOutbox(pid).then(step);
    }

    /* ---------- Logical playback session (D1) ---------- */
    function createSession(vodObj) {
        if (!vodObj || vodObj.noResume || !vodObj.item) return null;
        if (vodObj.item.kind !== "movie" && vodObj.item.kind !== "series") return null;
        return {
            id: "ts_" + (++sessionSeq),
            item: vodObj.item,
            ep: vodObj.ep || null,
            started: false,
            stopped: false,
            paused: false,
            lastPosSec: 0,
            lastDurSec: 0,
            lastPauseAt: 0,
            lastPausePct: -1,
            switchingUntil: 0,
            profileId: profileId()
        };
    }

    function onConfirmedStart(session, posSec, durSec) {
        if (!session || session.stopped || !isReady()) return;
        if (!(durSec >= 45)) return;
        var o = opts();
        if (!o.scrobble) return;
        if (posSec >= 2) session.lastPosSec = posSec;
        session.lastDurSec = durSec;
        // Ignore duplicate start calls while already actively playing this session
        if (session.started && !session.paused) return;
        var canon = canonicalPayload(session.item, session.ep);
        if (!canon) return;
        session.started = true;
        session.paused = false;
        var pct = clampPct(posSec, durSec);
        acct().authedRequest("/scrobble/start", { method: "POST", body: scrobbleBody(canon, pct), noCoalesce: true, priority: false }).then(function () {}, function () {});
    }

    function onSeekOrSwitch(session) {
        if (!session) return;
        session.switchingUntil = Date.now() + 8000;
    }

    function onPause(session, posSec, durSec) {
        if (!session || session.stopped || !isReady()) return;
        var o = opts();
        if (!o.scrobble && !o.resume) return;
        if (!(durSec >= 45)) return;
        // Ignore transient zero positions during engine/version switches
        if (posSec < 2 && session.lastPosSec >= 10) return;
        var pct = clampPct(posSec, durSec);
        var now = Date.now();
        if (now - session.lastPauseAt < 15000 && Math.abs(pct - session.lastPausePct) < 0.5) return;
        var canon = canonicalPayload(session.item, session.ep);
        if (!canon) return;
        session.paused = true;
        session.lastPosSec = posSec;
        session.lastDurSec = durSec;
        session.lastPauseAt = now;
        session.lastPausePct = pct;
        var pid = session.profileId || profileId();
        var body = scrobbleBody(canon, pct);
        acct().authedRequest("/scrobble/pause", { method: "POST", body: body, noCoalesce: true, priority: false }).then(function () {}, function () {
            enqueue(pid, { type: "pause", mediaKey: canon.mediaKey, payload: body });
        });
    }

    function onStopOrFinish(session, posSec, durSec, ended, keepForSwitch) {
        if (!session || session.stopped || !isReady()) return;
        if (keepForSwitch && Date.now() < session.switchingUntil) return;
        var o = opts();
        if (!o.scrobble && !o.history && !o.resume) { session.stopped = true; return; }
        var d = durSec > 0 ? durSec : session.lastDurSec;
        var p = (posSec < 2 && session.lastPosSec >= 10 && !ended) ? session.lastPosSec : posSec;
        if (!(d >= 45)) { session.stopped = true; return; }
        var canon = canonicalPayload(session.item, session.ep);
        session.stopped = true;
        if (!canon) return;
        var pct = ended ? 100 : clampPct(p, d);
        var D = TV.data;
        var done = !!(ended || (D && D.finished ? D.finished(p, d, !session.ep) : pct >= 90));
        var pid = session.profileId || profileId();
        if (done) {
            if (o.scrobble) {
                // Trakt /scrobble/stop at >=80% creates 1 history entry automatically; never also call /sync/history
                var stopBody = scrobbleBody(canon, Math.max(80, pct));
                acct().authedRequest("/scrobble/stop", { method: "POST", body: stopBody, noCoalesce: true, priority: false }).then(function () {}, function () {
                    enqueue(pid, { type: "history_add", mediaKey: canon.mediaKey, payload: historyBody(canon, new Date().toISOString()) });
                });
            } else if (o.history) {
                var hBody = historyBody(canon, new Date().toISOString());
                acct().authedRequest("/sync/history", { method: "POST", body: hBody, noCoalesce: true, priority: false }).then(function () {}, function () {
                    enqueue(pid, { type: "history_add", mediaKey: canon.mediaKey, payload: hBody });
                });
            }
        } else if (pct >= 1 && (o.scrobble || o.resume)) {
            // Partial stop (even 80-89% where Aura considers it unfinished): use /scrobble/pause so Trakt keeps resumable progress without premature completion
            var pBody = scrobbleBody(canon, pct);
            acct().authedRequest("/scrobble/pause", { method: "POST", body: pBody, noCoalesce: true, priority: false }).then(function () {}, function () {
                enqueue(pid, { type: "pause", mediaKey: canon.mediaKey, payload: pBody });
            });
        }
    }

    function onManualWatched(item, eps, on, at) {
        if (!isReady()) return;
        var o = opts();
        if (!o.history) return;
        var pid = profileId();
        var list = (eps && eps.length) ? eps : [null];
        var iso = new Date(at || Date.now()).toISOString();
        for (var i = 0; i < list.length; i++) {
            var canon = canonicalPayload(item, list[i]);
            if (!canon) continue;
            enqueue(pid, {
                type: on ? "history_add" : "history_remove",
                mediaKey: canon.mediaKey,
                payload: historyBody(canon, on ? iso : "")
            });
        }
        flushOutbox(pid);
    }

    function onForget() {
        // Removing from Continue Watching stays local unless the user explicitly requests remote removal
    }

    /* ---------- Catalog lookup index for remote pull ---------- */
    function buildCatalogIndex() {
        var idx = { movieImdb: Object.create(null), movieTmdb: Object.create(null), showImdb: Object.create(null), showTmdb: Object.create(null) };
        var cat = TV.data && TV.data.catalog ? TV.data.catalog() : null;
        function addList(arr, isShow) {
            if (!Array.isArray(arr)) return;
            for (var i = 0; i < arr.length; i++) {
                var it = arr[i];
                if (!it) continue;
                var ids = extractIds(it);
                if (isShow) {
                    if (ids.imdb && !idx.showImdb[ids.imdb]) idx.showImdb[ids.imdb] = it;
                    if (ids.tmdb && !idx.showTmdb[ids.tmdb]) idx.showTmdb[ids.tmdb] = it;
                } else {
                    if (ids.imdb && !idx.movieImdb[ids.imdb]) idx.movieImdb[ids.imdb] = it;
                    if (ids.tmdb && !idx.movieTmdb[ids.tmdb]) idx.movieTmdb[ids.tmdb] = it;
                }
            }
        }
        if (cat) {
            addList(cat.movies && cat.movies.items, false);
            addList(cat.series && cat.series.items, true);
        }
        return idx;
    }
    function matchItem(idx, ids, isShow) {
        if (!ids) return null;
        var im = cleanImdb(ids.imdb), tm = cleanTmdb(ids.tmdb);
        if (isShow) return (im && idx.showImdb[im]) || (tm && idx.showTmdb[tm]) || null;
        return (im && idx.movieImdb[im]) || (tm && idx.movieTmdb[tm]) || null;
    }
    function parseTs(s) {
        if (!s) return 0;
        var t = Date.parse(String(s));
        return isFinite(t) && t > 0 ? t : 0;
    }
    function isActivePlayback(itemId, epId) {
        var av = TV.osd && TV.osd.activeVod ? TV.osd.activeVod() : null;
        if (!av || !av.item || av.item.id !== itemId) return false;
        if (epId && av.ep && av.ep.id !== epId) return false;
        return true;
    }
    function findLocalEp(show, s, e) {
        var eps = show && show.eps;
        if (!Array.isArray(eps)) return null;
        for (var i = 0; i < eps.length; i++) {
            if (parseInt(eps[i].season, 10) === s && parseInt(eps[i].episode, 10) === e) return eps[i];
        }
        return null;
    }
    function findNextAiredEp(show, lastS, lastE) {
        var eps = show && show.eps;
        if (!Array.isArray(eps) || !eps.length) return null;
        var sorted = eps.slice().sort(function (a, b) {
            return (parseInt(a.season, 10) - parseInt(b.season, 10)) || (parseInt(a.episode, 10) - parseInt(b.episode, 10));
        });
        var now = Date.now();
        for (var i = 0; i < sorted.length; i++) {
            var ep = sorted[i], s = parseInt(ep.season, 10), e = parseInt(ep.episode, 10);
            if (s > lastS || (s === lastS && e > lastE)) {
                if (ep.released) {
                    var rel = Date.parse(ep.released);
                    if (isFinite(rel) && rel > now) return null;
                }
                return ep;
            }
        }
        return null;
    }

    /* ---------- Incremental pull & conflict resolution (D2.2, D2.4, D2.6) ---------- */
    function applyPull(watchedMovies, watchedShows, playbackMovies, playbackEps) {
        var D = TV.data;
        if (!D || !D.setTraktResumes) return 0;
        var idx = buildCatalogIndex();
        var entries = [];
        var movieWatchedAt = Object.create(null);
        var epWatchedAt = Object.create(null);
        var i, j, k;

        // 1. Watched movies
        for (i = 0; i < (watchedMovies || []).length; i++) {
            var wm = watchedMovies[i];
            if (!wm || !wm.movie) continue;
            var it = matchItem(idx, wm.movie.ids, false);
            if (!it) continue;
            var wAt = parseTs(wm.last_watched_at || wm.last_updated_at) || Date.now();
            movieWatchedAt[it.id] = wAt;
            if (isActivePlayback(it.id, null)) continue;
            var man = D.manualWatchedOf ? D.manualWatchedOf(it.id) : null;
            if (man && man.on === false && man.at > wAt) continue;
            var cur = D.resumeOf ? D.resumeOf(it.id) : null;
            // Deliberate local rewatch newer than remote watch: keep local rewatch progress
            if (cur && cur.replayed && cur.at > wAt) continue;
            if (cur && cur.done && cur.at >= wAt) continue;
            entries.push({ key: it.id, item: it.id, ep: null, pos: it._dur || 7200, dur: it._dur || 7200, done: true, remoteAt: wAt });
        }

        // 2. Playback movies (partial resume)
        for (i = 0; i < (playbackMovies || []).length; i++) {
            var pm = playbackMovies[i];
            if (!pm || !pm.movie) continue;
            var mit = matchItem(idx, pm.movie.ids, false);
            if (!mit) continue;
            var pct = parseFloat(pm.progress);
            if (!isFinite(pct) || pct < 1 || pct >= 95) continue;
            var pAt = parseTs(pm.paused_at) || Date.now();
            if (isActivePlayback(mit.id, null)) continue;
            if (D.forgottenAt && D.forgottenAt(mit.id) >= pAt) continue;
            var mMan = D.manualWatchedOf ? D.manualWatchedOf(mit.id) : null;
            if (mMan && mMan.at > pAt) continue;
            var mCur = D.resumeOf ? D.resumeOf(mit.id) : null;
            if (mCur && mCur.at >= pAt) continue;
            var mw = movieWatchedAt[mit.id] || 0;
            // Completed beats older partial; deliberate rewatch (paused_at > watched_at) restarts progress
            if (mw >= pAt) continue;
            var localDur = (mCur && mCur.dur > 0) ? mCur.dur : (mit._dur > 0 ? mit._dur : 7200);
            var pos = Math.round((pct / 100) * localDur);
            entries.push({
                key: mit.id, item: mit.id, ep: null, pos: pos, dur: localDur,
                progressPct: pct, done: false, replayed: mw > 0 && pAt > mw, remoteAt: pAt
            });
        }

        // 3. Watched shows & episodes + aired Up Next
        for (i = 0; i < (watchedShows || []).length; i++) {
            var ws = watchedShows[i];
            if (!ws || !ws.show) continue;
            var sit = matchItem(idx, ws.show.ids, true);
            if (!sit) continue;
            var highestS = -1, highestE = -1, highestAt = 0;
            var seasons = ws.seasons || [];
            for (j = 0; j < seasons.length; j++) {
                var sn = seasons[j], sNum = parseInt(sn.number, 10);
                var eps = sn.episodes || [];
                for (k = 0; k < eps.length; k++) {
                    var we = eps[k], eNum = parseInt(we.number, 10);
                    var eAt = parseTs(we.last_watched_at) || parseTs(ws.last_watched_at) || Date.now();
                    var lep = findLocalEp(sit, sNum, eNum);
                    if (lep) {
                        var eKey = sit.id + "|" + lep.id;
                        epWatchedAt[eKey] = eAt;
                        if (!isActivePlayback(sit.id, lep.id)) {
                            var eMan = D.manualWatchedOf ? D.manualWatchedOf(eKey) : null;
                            if (!(eMan && eMan.on === false && eMan.at > eAt)) {
                                var eCur = D.resumeOf ? D.resumeOf(eKey) : null;
                                if (!(eCur && eCur.done && eCur.at >= eAt)) {
                                    entries.push({ key: eKey, item: sit.id, ep: lep.id, pos: lep.dur || 2700, dur: lep.dur || 2700, done: true, remoteAt: eAt });
                                }
                            }
                        }
                    }
                    if (sNum > highestS || (sNum === highestS && eNum > highestE)) {
                        highestS = sNum; highestE = eNum; highestAt = Math.max(highestAt, eAt);
                    }
                }
            }
            if (highestS >= 0 && !isActivePlayback(sit.id, null)) {
                var nextEp = findNextAiredEp(sit, highestS, highestE);
                var sCur = D.resumeOf ? D.resumeOf(sit.id) : null;
                if (nextEp && !(sCur && sCur.at >= highestAt)) {
                    entries.push({
                        key: sit.id, item: sit.id, ep: nextEp.id, pos: 0, dur: 0,
                        epLabel: "S" + nextEp.season + " E" + nextEp.episode,
                        series: true, upNext: true, remoteAt: highestAt
                    });
                }
            }
        }

        // 4. Playback episodes (partial resume)
        for (i = 0; i < (playbackEps || []).length; i++) {
            var pe = playbackEps[i];
            if (!pe || !pe.show || !pe.episode) continue;
            var psit = matchItem(idx, pe.show.ids, true);
            if (!psit) continue;
            var plep = findLocalEp(psit, parseInt(pe.episode.season, 10), parseInt(pe.episode.number, 10));
            if (!plep) continue;
            var epct = parseFloat(pe.progress);
            if (!isFinite(epct) || epct < 1 || epct >= 95) continue;
            var epAt = parseTs(pe.paused_at) || Date.now();
            if (isActivePlayback(psit.id, plep.id)) continue;
            if (D.forgottenAt && D.forgottenAt(psit.id) >= epAt) continue;
            var peKey = psit.id + "|" + plep.id;
            if ((epWatchedAt[peKey] || 0) >= epAt) continue;
            var peCur = D.resumeOf ? D.resumeOf(peKey) : null;
            if (peCur && peCur.at >= epAt) continue;
            var epDur = (peCur && peCur.dur > 0) ? peCur.dur : (plep.dur > 0 ? plep.dur : 2700);
            var epos = Math.round((epct / 100) * epDur);
            var lbl = "S" + plep.season + " E" + plep.episode;
            entries.push({ key: peKey, item: psit.id, ep: plep.id, pos: epos, dur: epDur, progressPct: epct, done: false, remoteAt: epAt });
            entries.push({ key: psit.id, item: psit.id, ep: plep.id, pos: epos, dur: epDur, progressPct: epct, epLabel: lbl, series: true, done: false, remoteAt: epAt });
        }

        if (entries.length) D.setTraktResumes(entries);
        return entries.length;
    }

    function syncNow(cb) {
        var pid = profileId();
        if (!isReady() || !anyOptOn()) {
            var empty = { synced: 0 };
            if (typeof cb === "function") setTimeout(function () { cb(null, empty); }, 0);
            return Promise.resolve(empty);
        }
        if (syncing[pid]) return syncing[pid];
        var myEpoch = epoch(pid), o = opts(), st = readState(pid), prevAct = st.activities || {};
        var p = flushOutbox(pid).then(function (pushed) {
            if (epoch(pid) !== myEpoch) return { synced: pushed };
            return acct().authedRequest("/sync/last_activities", { noCoalesce: true, priority: false }).then(function (r) {
                if (epoch(pid) !== myEpoch) return { synced: pushed };
                var act = (r && r.data) || {};
                var wantWM = !!(o.history && act.movies && act.movies.watched_at && act.movies.watched_at !== prevAct.mw);
                var wantWS = !!(o.history && act.episodes && act.episodes.watched_at && act.episodes.watched_at !== prevAct.ew);
                var wantPM = !!(o.resume && act.movies && act.movies.paused_at && act.movies.paused_at !== prevAct.mp);
                var wantPE = !!(o.resume && act.episodes && act.episodes.paused_at && act.episodes.paused_at !== prevAct.ep);
                function fetchOr(cond, path) {
                    if (!cond) return Promise.resolve([]);
                    return acct().authedRequest(path, { noCoalesce: true, priority: false }).then(function (res) {
                        return (res && Array.isArray(res.data)) ? res.data : [];
                    }, function () { return []; });
                }
                return Promise.all([
                    fetchOr(wantWM, "/sync/watched/movies"),
                    fetchOr(wantWS, "/sync/watched/shows"),
                    fetchOr(wantPM, "/sync/playback/movies"),
                    fetchOr(wantPE, "/sync/playback/episodes")
                ]).then(function (arr) {
                    if (epoch(pid) !== myEpoch) return { synced: pushed };
                    var applied = applyPull(arr[0], arr[1], arr[2], arr[3]);
                    st.lastSync = Date.now();
                    st.activities = {
                        mw: (act.movies && act.movies.watched_at) || prevAct.mw || "",
                        ew: (act.episodes && act.episodes.watched_at) || prevAct.ew || "",
                        mp: (act.movies && act.movies.paused_at) || prevAct.mp || "",
                        ep: (act.episodes && act.episodes.paused_at) || prevAct.ep || ""
                    };
                    saveState(pid, st);
                    return { synced: pushed + applied, pushed: pushed, applied: applied };
                });
            });
        }).then(function (res) {
            delete syncing[pid];
            if (typeof cb === "function") { try { cb(null, res); } catch (e) {} }
            return res;
        }, function (err) {
            delete syncing[pid];
            if (typeof cb === "function") { try { cb(err, null); } catch (e) {} }
            return { synced: 0, error: (err && err.message) || "Sync failed" };
        });
        syncing[pid] = p;
        return p;
    }

    /* ---------- First-sync preview (D2.3) ---------- */
    function hasFirstSync() { return !!readState(profileId()).firstSyncDone; }
    function previewFirstSync() {
        var r = (TV.load && TV.load("resume", {})) || {};
        var localWatched = 0, localResume = 0, keys = Object.keys(r);
        for (var i = 0; i < keys.length; i++) {
            var e = r[keys[i]];
            if (!e) continue;
            if (e.done) localWatched++;
            else if (e.pos >= 10) localResume++;
        }
        if (!isReady()) return Promise.resolve({ localWatched: localWatched, localResume: localResume, remoteMovies: 0, remoteShows: 0 });
        return acct().authedRequest("/sync/last_activities", { noCoalesce: true, priority: false }).then(function (res) {
            var d = (res && res.data) || {};
            return {
                localWatched: localWatched,
                localResume: localResume,
                hasRemoteHistory: !!((d.movies && d.movies.watched_at) || (d.episodes && d.episodes.watched_at)),
                hasRemoteResume: !!((d.movies && d.movies.paused_at) || (d.episodes && d.episodes.paused_at))
            };
        }, function () {
            return { localWatched: localWatched, localResume: localResume, hasRemoteHistory: false, hasRemoteResume: false };
        });
    }
    function completeFirstSync(mode) {
        var pid = profileId(), st = readState(pid);
        st.firstSyncDone = true;
        saveState(pid, st);
        if (mode === "import_and_upload" && isReady()) {
            var r = (TV.load && TV.load("resume", {})) || {}, cat = TV.data && TV.data.catalog ? TV.data.catalog() : null;
            var byId = (cat && cat.movies && cat.movies.byId) || {};
            Object.keys(r).forEach(function (k) {
                var e = r[k];
                if (!e || !e.done || e.trakt || k.indexOf("|") >= 0) return;
                var it = byId[e.item];
                var canon = canonicalPayload(it, null);
                if (canon) enqueue(pid, { type: "history_add", mediaKey: canon.mediaKey, payload: historyBody(canon, new Date(e.at || Date.now()).toISOString()) });
            });
        }
        return syncNow();
    }

    function onDisconnect(pid) {
        pid = pid || profileId();
        delete outboxMem[pid];
        delete syncStateMem[pid];
        delete syncing[pid];
        flushing[pid] = false;
        if (retryTimers[pid]) { clearTimeout(retryTimers[pid]); delete retryTimers[pid]; }
        try { if (global.localStorage) global.localStorage.removeItem("aura." + stateKey(pid)); } catch (e) {}
    }

    /* ---------- Startup & foreground return triggers (zero work when unused) ---------- */
    function maybeAutoSync() {
        if (!isReady() || !anyOptOn()) return;
        var now = Date.now();
        if (now - lastAutoAt < 60000) return;
        lastAutoAt = now;
        syncNow();
    }
    if (global.document && global.document.addEventListener) {
        global.document.addEventListener("visibilitychange", function () {
            if (!global.document.hidden) maybeAutoSync();
        });
    }

    TV.traktSync = {
        createSession: createSession,
        onConfirmedStart: onConfirmedStart,
        onSeekOrSwitch: onSeekOrSwitch,
        onPause: onPause,
        onStopOrFinish: onStopOrFinish,
        onManualWatched: onManualWatched,
        onForget: onForget,
        syncNow: syncNow,
        flushOutbox: flushOutbox,
        pendingCount: function () { return getOutbox(profileId()).length; },
        lastSync: function () { return readState(profileId()).lastSync || 0; },
        hasFirstSync: hasFirstSync,
        previewFirstSync: previewFirstSync,
        completeFirstSync: completeFirstSync,
        onDisconnect: onDisconnect,
        canonicalPayload: canonicalPayload,
        applyPull: applyPull
    };
})(window);
