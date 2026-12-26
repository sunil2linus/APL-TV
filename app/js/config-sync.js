/* ============================================================
   config-sync.js: Versioned encrypted configuration export,
   preview, reversible restore, and HTTPS WebDAV transport.
   Uses Web Crypto PBKDF2-SHA256 + AES-256-GCM. Keys never logged.
   ES5 only.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV = global.TV || {};
    var FORMAT = "aura-config-v1";
    var ENC_FORMAT = "aura-config-enc-v1";
    var KDF_ITER = 100000;
    var lastBackup = null;

    function cryptoSubtle() {
        var c = global.crypto || global.msCrypto;
        return c && c.subtle ? c : null;
    }
    function toB64(bytes) {
        var s = "";
        for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
        return global.btoa ? global.btoa(s) : Buffer.from(bytes).toString("base64");
    }
    function fromB64(str) {
        var bin = global.atob ? global.atob(str) : Buffer.from(str, "base64").toString("binary");
        var out = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    }
    function utf8Enc(s) {
        if (global.TextEncoder) return new global.TextEncoder().encode(String(s));
        return new Uint8Array(Buffer.from(String(s), "utf8"));
    }
    function utf8Dec(buf) {
        if (global.TextDecoder) return new global.TextDecoder().decode(buf);
        return Buffer.from(new Uint8Array(buf)).toString("utf8");
    }

    function stripUrlCreds(u) {
        var s = String(u || "").trim();
        if (!s) return "";
        // Remove inline user:pass@ and sensitive query params (password, token, key, apikey)
        s = s.replace(/^(https?:\/\/)[^\/@]+@/i, "$1");
        s = s.replace(/([?&])(pass|password|token|apikey|api_key|key|secret)=[^&]*/gi, "$1$2=");
        return s;
    }

    function sanitizeSource(src) {
        if (!src || typeof src !== "object") return null;
        var o = {
            id: String(src.id || ""),
            type: String(src.type || "m3u"),
            name: String(src.name || ""),
            off: !!src.off
        };
        if (src.server) o.server = stripUrlCreds(src.server);
        if (src.url) o.url = stripUrlCreds(src.url);
        if (src.portal) o.portal = stripUrlCreds(src.portal);
        if (src.user) o.user = String(src.user);
        // Never export passwords, tokens, MACs, or API secrets by default
        o.needsCredentials = !!(src.pass || src.token || (src.url && /[?&](pass|password|token|key)=/i.test(src.url)));
        return o;
    }

    function buildSnapshot() {
        var sources = (TV.data && TV.data.sources ? TV.data.sources() : (TV.load ? TV.load("sources", []) : [])) || [];
        var profiles = (TV.profiles && TV.profiles.list ? TV.profiles.list() : (TV.load ? TV.load("profiles", []) : [])) || [];
        var cleanProfiles = profiles.map(function (p) {
            return {
                id: String(p.id || ""),
                name: String(p.name || ""),
                color: String(p.color || ""),
                kids: !!p.kids
                // Parent PINs and Trakt/Simkl tokens are explicitly excluded
            };
        });
        var homeByProfile = {};
        if (TV.homeConfig && TV.homeConfig.get) {
            homeByProfile.active = TV.homeConfig.get();
        }
        return {
            format: FORMAT,
            exportedAt: Date.now(),
            sources: sources.map(sanitizeSource).filter(Boolean),
            profiles: cleanProfiles,
            homeConfig: homeByProfile
        };
    }

    function deriveKey(c, passphrase, salt) {
        return c.subtle.importKey("raw", utf8Enc(passphrase), { name: "PBKDF2" }, false, ["deriveKey"]).then(function (baseKey) {
            return c.subtle.deriveKey(
                { name: "PBKDF2", salt: salt, iterations: KDF_ITER, hash: "SHA-256" },
                baseKey,
                { name: "AES-GCM", length: 256 },
                false,
                ["encrypt", "decrypt"]
            );
        });
    }

    function encryptExport(passphrase, snap) {
        var pass = String(passphrase || "");
        if (pass.length < 6) return Promise.reject(new Error("Passphrase must be at least 6 characters"));
        var c = cryptoSubtle();
        if (!c) return Promise.reject(new Error("Web Crypto is not available"));
        var payload = snap || buildSnapshot();
        var salt = new Uint8Array(16), iv = new Uint8Array(12);
        c.getRandomValues(salt);
        c.getRandomValues(iv);
        return deriveKey(c, pass, salt).then(function (key) {
            return c.subtle.encrypt({ name: "AES-GCM", iv: iv }, key, utf8Enc(JSON.stringify(payload)));
        }).then(function (ct) {
            return JSON.stringify({
                format: ENC_FORMAT,
                kdf: "PBKDF2-SHA256",
                iter: KDF_ITER,
                salt: toB64(salt),
                iv: toB64(iv),
                ct: toB64(new Uint8Array(ct))
            });
        });
    }

    function decryptImport(raw, passphrase) {
        var env;
        try { env = typeof raw === "string" ? JSON.parse(raw) : raw; } catch (e) { return Promise.reject(new Error("Invalid backup file")); }
        if (!env || env.format !== ENC_FORMAT || !env.salt || !env.iv || !env.ct) {
            return Promise.reject(new Error("Unsupported backup format"));
        }
        var c = cryptoSubtle();
        if (!c) return Promise.reject(new Error("Web Crypto is not available"));
        var salt = fromB64(env.salt), iv = fromB64(env.iv), ct = fromB64(env.ct);
        return deriveKey(c, String(passphrase || ""), salt).then(function (key) {
            return c.subtle.decrypt({ name: "AES-GCM", iv: iv }, key, ct);
        }).then(function (plain) {
            var snap = JSON.parse(utf8Dec(plain));
            if (!snap || snap.format !== FORMAT || !Array.isArray(snap.sources) || !Array.isArray(snap.profiles)) {
                throw new Error("Corrupt configuration payload");
            }
            return snap;
        }, function () {
            throw new Error("Wrong passphrase or corrupt backup");
        });
    }

    function previewImport(snap) {
        if (!snap || snap.format !== FORMAT) return null;
        var curSrc = (TV.data && TV.data.sources ? TV.data.sources() : []) || [];
        var curIds = Object.create(null);
        curSrc.forEach(function (s) { curIds[s.id] = 1; });
        var addedSrc = snap.sources.filter(function (s) { return s && !curIds[s.id]; });
        var needCreds = snap.sources.filter(function (s) { return s && s.needsCredentials; });
        var kidsCount = snap.profiles.filter(function (p) { return p && p.kids; }).length;
        return {
            sourcesTotal: snap.sources.length,
            sourcesAdded: addedSrc.length,
            sourcesNeedCredentials: needCreds.length,
            profilesTotal: snap.profiles.length,
            kidsPreserved: kidsCount
        };
    }

    function applyImport(snap) {
        if (!snap || snap.format !== FORMAT || !Array.isArray(snap.sources) || !Array.isArray(snap.profiles)) {
            return { ok: false, error: "Invalid snapshot" };
        }
        // Capture reversible rollback backup across ALL modified stores before writing
        var prevProfiles = (TV.profiles && TV.profiles.list ? TV.profiles.list() : (TV.load ? TV.load("profiles", []) : [])) || [];
        lastBackup = {
            sources: TV.load ? TV.load("sources", []) : [],
            profiles: JSON.parse(JSON.stringify(prevProfiles)),
            home: TV.homeConfig && TV.homeConfig.get ? TV.homeConfig.get() : null
        };
        try {
            var cur = (TV.load ? TV.load("sources", []) : []) || [];
            var byId = Object.create(null);
            cur.forEach(function (s) { byId[s.id] = s; });
            snap.sources.forEach(function (inc) {
                if (!inc || !inc.id) return;
                if (!byId[inc.id]) cur.push(inc);
            });
            if (TV.save) TV.save("sources", cur);
            if (TV.profiles && TV.profiles.restoreProfiles) {
                TV.profiles.restoreProfiles(snap.profiles);
            } else if (TV.save) {
                var pCur = prevProfiles.slice(), pIds = Object.create(null);
                pCur.forEach(function (p) { pIds[p.id] = 1; });
                snap.profiles.forEach(function (p) {
                    if (p && p.id && !pIds[p.id]) { pIds[p.id] = 1; pCur.push({ id: String(p.id), name: String(p.name || "Profile"), color: String(p.color || ""), kids: !!p.kids }); }
                });
                TV.save("profiles", pCur);
            }
            if (snap.homeConfig && snap.homeConfig.active && TV.homeConfig && TV.homeConfig.save) {
                TV.homeConfig.save(snap.homeConfig.active);
            }
            return { ok: true, reversible: true };
        } catch (e) {
            rollbackLastImport();
            return { ok: false, error: (e && e.message) || "Import failed" };
        }
    }

    function rollbackLastImport() {
        if (!lastBackup) return false;
        if (TV.save) TV.save("sources", lastBackup.sources);
        if (lastBackup.profiles) {
            if (TV.profiles && TV.profiles.replaceProfiles) TV.profiles.replaceProfiles(lastBackup.profiles);
            else if (TV.save) TV.save("profiles", lastBackup.profiles);
        }
        if (lastBackup.home && TV.homeConfig && TV.homeConfig.save) TV.homeConfig.save(lastBackup.home);
        lastBackup = null;
        return true;
    }

    function checkHttps(url) {
        if (!/^https:\/\//i.test(String(url || "").trim())) throw new Error("WebDAV requires HTTPS");
    }
    function webdavPush(url, authHeader, passphrase) {
        try { checkHttps(url); } catch (e) { return Promise.reject(e); }
        return encryptExport(passphrase).then(function (body) {
            var hdrs = { "Content-Type": "application/json" };
            if (authHeader) hdrs.Authorization = authHeader;
            return TV.http(url, { method: "PUT", headers: hdrs, body: body, timeout: 15000, noProxy: true }).then(function (r) {
                if (!r || r.status < 200 || r.status >= 300) throw new Error("WebDAV PUT failed (" + ((r && r.status) || 0) + ")");
                return { ok: true };
            });
        });
    }
    function webdavPull(url, authHeader, passphrase) {
        try { checkHttps(url); } catch (e) { return Promise.reject(e); }
        var hdrs = {};
        if (authHeader) hdrs.Authorization = authHeader;
        return TV.http(url, { method: "GET", headers: hdrs, timeout: 15000, noProxy: true }).then(function (r) {
            if (!r || r.status < 200 || r.status >= 300) throw new Error("WebDAV GET failed (" + ((r && r.status) || 0) + ")");
            return decryptImport(r.text, passphrase);
        });
    }

    TV.configSync = {
        buildSnapshot: buildSnapshot,
        encryptExport: encryptExport,
        decryptImport: decryptImport,
        previewImport: previewImport,
        applyImport: applyImport,
        rollbackLastImport: rollbackLastImport,
        webdavPush: webdavPush,
        webdavPull: webdavPull
    };
})(window);
