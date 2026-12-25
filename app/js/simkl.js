/* ============================================================
   simkl.js: Simkl per-profile account linking, import preview,
   and mutual-exclusion guard against Trakt auto-sync ping-pong.
   ES5 only. Zero network calls when unused.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV = global.TV || {};
    var mem = Object.create(null);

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
    function clientId() {
        return (global.TV_KEYS && global.TV_KEYS.simkl) || (TV.load ? TV.load("simklClientId", "") : "") || "";
    }
    function apiBase() {
        var b = ((TV.PREVIEW || TV.DEV) && TV.load ? TV.load("simklTest", "") : "") || "https://api.simkl.com";
        return String(b).replace(/\/+$/, "");
    }
    function vaultKey(pid) { return "simklAcct:" + pid; }
    function readCreds(pid) {
        var k = vaultKey(pid);
        if (mem[k]) return mem[k];
        try {
            var raw = (global.APLAndroid && global.APLAndroid.secureGet)
                ? global.APLAndroid.secureGet(k)
                : (global.localStorage && global.localStorage.getItem("aura.sec." + k));
            if (raw) { var o = JSON.parse(raw); if (o && o.accessToken) { mem[k] = o; return o; } }
        } catch (e) {}
        return null;
    }
    function writeCreds(pid, c) {
        var k = vaultKey(pid);
        if (c) mem[k] = c; else delete mem[k];
        try {
            var s = c ? JSON.stringify(c) : "";
            if (global.APLAndroid && global.APLAndroid.secureSet) global.APLAndroid.secureSet(k, s);
            else if (global.localStorage) { if (s) global.localStorage.setItem("aura.sec." + k, s); else global.localStorage.removeItem("aura.sec." + k); }
        } catch (e) {}
    }

    function isConnected() { return !isKids() && !!readCreds(profileId()); }

    // Mutual-exclusion guard: only ONE automatic watch-sync provider (Trakt OR Simkl) per profile
    function traktAutoSyncActive() {
        try {
            if (!TV.traktAccount || !TV.traktAccount.isConnected || !TV.traktAccount.isConnected()) return false;
            var o = TV.traktAccount.getOpts ? TV.traktAccount.getOpts() : {};
            return !!(o.scrobble || o.history || o.resume);
        } catch (e) { return false; }
    }
    function canEnableAutoSync() {
        return isConnected() && !traktAutoSyncActive();
    }

    function startPinPair() {
        if (isKids()) return Promise.reject(new Error("Simkl is unavailable on Kids profiles"));
        var cid = clientId();
        if (!cid) return Promise.reject(new Error("Simkl Client ID is not configured"));
        return TV.http(apiBase() + "/oauth/pin?client_id=" + encodeURIComponent(cid), { timeout: 12000, noProxy: true }).then(function (r) {
            if (!r || r.status < 200 || r.status >= 300) throw new Error("Simkl PIN request failed");
            var d = JSON.parse(r.text || "{}");
            return { user_code: d.user_code || "", verification_url: d.verification_url || "https://simkl.com/pin", expires_in: d.expires_in || 900, interval: d.interval || 5 };
        });
    }

    function pollPin(userCode) {
        if (isKids()) return Promise.reject(new Error("Simkl is unavailable on Kids profiles"));
        var cid = clientId(), pid = profileId();
        return TV.http(apiBase() + "/oauth/pin/" + encodeURIComponent(userCode) + "?client_id=" + encodeURIComponent(cid), { timeout: 12000, noProxy: true }).then(function (r) {
            var d = JSON.parse((r && r.text) || "{}");
            if (d && d.result === "OK" && d.access_token) {
                writeCreds(pid, { accessToken: String(d.access_token), connectedAt: Date.now() });
                return { connected: true };
            }
            return { connected: false, pending: true };
        });
    }

    function previewImport() {
        if (!isConnected()) return Promise.reject(new Error("Simkl not connected"));
        var c = readCreds(profileId()), cid = clientId();
        return TV.http(apiBase() + "/sync/all-items/?extended=full", {
            headers: { "Authorization": "Bearer " + c.accessToken, "simkl-api-key": cid },
            timeout: 15000,
            noProxy: true
        }).then(function (r) {
            if (!r || r.status < 200 || r.status >= 300) throw new Error("Simkl import preview failed");
            var d = JSON.parse(r.text || "{}");
            return {
                movies: Array.isArray(d.movies) ? d.movies.length : 0,
                shows: Array.isArray(d.shows) ? d.shows.length : 0,
                anime: Array.isArray(d.anime) ? d.anime.length : 0
            };
        });
    }

    function disconnect() {
        writeCreds(profileId(), null);
        return { connected: false };
    }

    TV.simkl = {
        configured: function () { return !!clientId(); },
        isConnected: isConnected,
        canEnableAutoSync: canEnableAutoSync,
        traktAutoSyncActive: traktAutoSyncActive,
        startPinPair: startPinPair,
        pollPin: pollPin,
        previewImport: previewImport,
        disconnect: disconnect
    };
})(window);
