/* Trakt account linking: per-profile credential vault, device/PKCE pairing, serialized refresh. ES5. */
(function (global) {
    "use strict";
    var TV = global.TV = global.TV || {};

    var ACCOUNT_ID = "main";
    var DEFAULT_OPTS = { scrobble: false, history: false, resume: false, watchlistLink: false };
    var mem = Object.create(null);        // session-only + read cache: vaultKey -> creds object
    var optsCache = Object.create(null);  // profileId -> opts
    var refreshLocks = Object.create(null);
    var accountEpoch = Object.create(null);
    var pairing = null;                   // { cancelled, timer, profileId }
    var sessionOnly = false;
    var listeners = [];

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
    function epoch(pid) { return accountEpoch[pid] || 0; }
    function bump(pid) { accountEpoch[pid] = epoch(pid) + 1; return accountEpoch[pid]; }
    function vaultKey(pid, aid) { return "traktAcct:" + pid + ":" + (aid || ACCOUNT_ID); }
    function optsKey(pid) { return "traktAcctOpts:" + pid; }

    function redact(msg) {
        var s = String(msg || "");
        s = s.replace(/(access_token|refresh_token|device_code|code_verifier|client_secret|code|token)(["'\s:=]+)[A-Za-z0-9._~\-]{6,}/gi, "$1$2[redacted]");
        s = s.replace(/Bearer\s+[A-Za-z0-9._~\-]+/gi, "Bearer [redacted]");
        return s;
    }
    function mkErr(msg, status) {
        var e = new Error(redact(msg));
        e.status = status || 0;
        return e;
    }

    /* ---------- Vault ---------- */
    function secureAvail() {
        return !!(global.APLAndroid && typeof global.APLAndroid.secureGet === "function" && typeof global.APLAndroid.secureSet === "function");
    }
    function rawGet(k) {
        try {
            if (secureAvail()) return global.APLAndroid.secureGet(k) || "";
            return (global.localStorage && global.localStorage.getItem("aura.sec." + k)) || "";
        } catch (e) { return ""; }
    }
    function rawSet(k, v) {
        try {
            if (secureAvail()) { global.APLAndroid.secureSet(k, v || ""); return; }
            if (!global.localStorage) return;
            if (v) global.localStorage.setItem("aura.sec." + k, v);
            else global.localStorage.removeItem("aura.sec." + k);
        } catch (e) {}
    }
    function readCreds(pid) {
        var k = vaultKey(pid);
        if (mem[k]) return mem[k];
        if (sessionOnly) return null;
        var raw = rawGet(k), o = null;
        if (raw) { try { o = JSON.parse(raw); } catch (e) { o = null; } }
        if (o && o.accessToken) { mem[k] = o; return o; }
        return null;
    }
    function writeCreds(pid, c) {
        var k = vaultKey(pid);
        mem[k] = c; // single atomic object: access+refresh+expiry persisted together
        if (!sessionOnly) rawSet(k, JSON.stringify(c));
    }
    function clearCreds(pid) {
        var k = vaultKey(pid);
        delete mem[k];
        rawSet(k, "");
    }

    function setSessionOnly(b) {
        var pid = profileId(), c = readCreds(pid);
        sessionOnly = !!b;
        if (c) {
            if (sessionOnly) rawSet(vaultKey(pid), "");
            else rawSet(vaultKey(pid), JSON.stringify(c));
        }
        return sessionOnly;
    }
    function isSessionOnly() { return sessionOnly; }

    /* ---------- Opt-in flags ---------- */
    function getOpts() {
        var pid = profileId();
        if (optsCache[pid]) return JSON.parse(JSON.stringify(optsCache[pid]));
        var o = {}, saved = null;
        try { saved = JSON.parse(rawGet(optsKey(pid)) || "null"); } catch (e) {}
        Object.keys(DEFAULT_OPTS).forEach(function (k) { o[k] = !!(saved && saved[k]) ; });
        optsCache[pid] = o;
        return JSON.parse(JSON.stringify(o));
    }
    function setOpt(k, v) {
        if (!Object.prototype.hasOwnProperty.call(DEFAULT_OPTS, k)) return false;
        var pid = profileId();
        if (v && (isKids() || !isConnected())) return false;
        var o = getOpts();
        o[k] = !!v;
        optsCache[pid] = o;
        rawSet(optsKey(pid), JSON.stringify(o));
        notify();
        return true;
    }
    function resetOpts(pid) {
        delete optsCache[pid];
        rawSet(optsKey(pid), "");
    }

    function onChange(fn) { if (typeof fn === "function") listeners.push(fn); }
    function notify() {
        for (var i = 0; i < listeners.length; i++) { try { listeners[i](); } catch (e) {} }
    }

    function isConnected() {
        if (isKids()) return false;
        return !!readCreds(profileId());
    }
    function status() {
        var c = isKids() ? null : readCreds(profileId());
        return { connected: !!c, kids: isKids(), sessionOnly: sessionOnly, username: (c && c.username) || "", expiresAt: (c && c.expiresAt) || 0 };
    }

    /* ---------- OAuth HTTP ---------- */
    function base() { return TV.trakt && TV.trakt.apiBase ? TV.trakt.apiBase() : "https://api.trakt.tv"; }
    function cid() { return TV.trakt && TV.trakt.clientId ? TV.trakt.clientId() : ""; }
    function secret() { return ""; } // never ship a client secret; device and PKCE flows do not need it
    function oauthPost(path, body, timeout) {
        var headers = { "Content-Type": "application/json", "trakt-api-version": "2", "trakt-api-key": cid() || "aura-dev-fixture" };
        return TV.http(base() + path, { method: "POST", headers: headers, body: JSON.stringify(body || {}), timeout: timeout || 15000, noProxy: true, noShare: true }).then(function (r) {
            var data = null;
            if (r && r.text) { try { data = JSON.parse(r.text); } catch (e) { data = null; } }
            return { status: (r && r.status) || 0, data: data };
        }, function (e) { throw mkErr((e && e.message) || "Trakt network error", 0); });
    }

    function storeTokens(pid, d, prev) {
        var now = Date.now();
        var created = (d.created_at ? d.created_at * 1000 : now);
        var c = {
            accessToken: String(d.access_token),
            refreshToken: String(d.refresh_token || (prev && prev.refreshToken) || ""),
            expiresAt: created + (parseInt(d.expires_in, 10) || 7776000) * 1000,
            username: (prev && prev.username) || ""
        };
        writeCreds(pid, c);
        return c;
    }

    /* ---------- Device pairing ---------- */
    function cancelPair() {
        if (pairing) {
            pairing.cancelled = true;
            if (pairing.timer) clearTimeout(pairing.timer);
            pairing = null;
        }
    }
    if (TV.profiles && TV.profiles.onChange) {
        TV.profiles.onChange(function () { cancelPair(); });
    }

    function startDevicePair(onState) {
        if (isKids()) return Promise.reject(mkErr("Trakt linking is not available on Kids profiles", 403));
        cancelPair();
        var pid = profileId(), myEpoch = epoch(pid);
        var session = { cancelled: false, timer: null, profileId: pid };
        pairing = session;
        function emit(s) { if (typeof onState === "function" && !session.cancelled) { try { onState(s); } catch (e) {} } }
        function alive() { return !session.cancelled && pairing === session && profileId() === pid && epoch(pid) === myEpoch; }

        return oauthPost("/oauth/device/code", { client_id: cid() }).then(function (r) {
            if (!alive()) throw mkErr("cancelled", 0);
            if (r.status < 200 || r.status >= 300 || !r.data || !r.data.device_code) throw mkErr("Trakt pairing failed (HTTP " + r.status + ")", r.status);
            var d = r.data;
            var info = { device_code: d.device_code, user_code: d.user_code, verification_url: d.verification_url, expires_in: d.expires_in, interval: d.interval || 5 };
            var interval = Math.max(1, info.interval);
            var deadline = Date.now() + info.expires_in * 1000;
            emit({ state: "code", user_code: info.user_code, verification_url: info.verification_url, expires_in: info.expires_in, interval: interval, deadline: deadline });
            return new Promise(function (resolve, reject) {
                function fail(msg, st) { if (pairing === session) pairing = null; emit({ state: "error", message: redact(msg) }); reject(mkErr(msg, st)); }
                function poll() {
                    session.timer = null;
                    if (!alive()) { reject(mkErr("cancelled", 0)); return; }
                    if (Date.now() >= deadline) { fail("Pairing code expired", 410); return; }
                    oauthPost("/oauth/device/token", { code: info.device_code, client_id: cid() }).then(function (t) {
                        if (!alive()) { reject(mkErr("cancelled", 0)); return; }
                        if (t.status === 200 && t.data && t.data.access_token) {
                            storeTokens(pid, t.data, null);
                            resetOpts(pid); // connecting never enables uploads
                            if (pairing === session) pairing = null;
                            emit({ state: "connected" });
                            notify();
                            fetchProfileName(pid);
                            resolve({ connected: true });
                            return;
                        }
                        if (t.status === 400) { session.timer = setTimeout(poll, interval * 1000); return; }
                        if (t.status === 429) { interval += 1; emit({ state: "slow_down", interval: interval }); session.timer = setTimeout(poll, interval * 1000); return; }
                        if (t.status === 404 || t.status === 410 || t.status === 418 || t.status === 409 || t.status === expiredStatus) {
                            fail(t.status === 418 ? "Pairing denied" : "Pairing code invalid or expired", t.status);
                            return;
                        }
                        session.timer = setTimeout(poll, interval * 1000);
                    }, function () {
                        if (!alive()) { reject(mkErr("cancelled", 0)); return; }
                        session.timer = setTimeout(poll, interval * 1000);
                    });
                }
                session.timer = setTimeout(poll, interval * 1000);
            });
        });
    }
    var expiredStatus = 410;

    function fetchProfileName(pid) {
        authedRequest("/users/settings", { priority: false, noCoalesce: true }).then(function (r) {
            var c = readCreds(pid);
            var u = r && r.data && r.data.user && (r.data.user.username || (r.data.user.ids && r.data.user.ids.slug));
            if (c && u) { c.username = String(u); writeCreds(pid, c); notify(); }
        }, function () {});
    }

    /* ---------- PKCE (mobile) ---------- */
    function b64url(bytes) {
        var s = "";
        for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
        return global.btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }
    function randomBytes(n) {
        var a = new Uint8Array(n);
        if (global.crypto && global.crypto.getRandomValues) global.crypto.getRandomValues(a);
        else throw mkErr("Secure random unavailable", 0);
        return a;
    }
    function generatePkce() {
        var verifier = b64url(randomBytes(48));
        var enc = [];
        for (var i = 0; i < verifier.length; i++) enc.push(verifier.charCodeAt(i));
        var data = new Uint8Array(enc);
        if (!(global.crypto && global.crypto.subtle && global.crypto.subtle.digest)) return Promise.reject(mkErr("SHA-256 unavailable", 0));
        return global.crypto.subtle.digest("SHA-256", data).then(function (h) {
            return { code_verifier: verifier, code_challenge: b64url(new Uint8Array(h)), code_challenge_method: "S256", state: b64url(randomBytes(16)) };
        });
    }
    function pkceAuthUrl(pkce, redirectUri) {
        return "https://trakt.tv/oauth/authorize?response_type=code&client_id=" + encodeURIComponent(cid()) +
            "&redirect_uri=" + encodeURIComponent(redirectUri) + "&code_challenge=" + encodeURIComponent(pkce.code_challenge) +
            "&code_challenge_method=S256&state=" + encodeURIComponent(pkce.state);
    }
    function exchangePkceCode(code, redirectUri, verifier) {
        if (isKids()) return Promise.reject(mkErr("Trakt linking is not available on Kids profiles", 403));
        var pid = profileId(), myEpoch = epoch(pid);
        if (!verifier) return Promise.reject(mkErr("Missing code verifier", 0));
        return oauthPost("/oauth/token", {
            code: code, client_id: cid(), redirect_uri: redirectUri, grant_type: "authorization_code", code_verifier: verifier
        }).then(function (r) {
            if (profileId() !== pid || epoch(pid) !== myEpoch) throw mkErr("cancelled", 0);
            if (r.status !== 200 || !r.data || !r.data.access_token) throw mkErr("Trakt sign-in failed (HTTP " + r.status + ")", r.status);
            storeTokens(pid, r.data, null);
            resetOpts(pid);
            notify();
            fetchProfileName(pid);
            return { connected: true };
        });
    }

    /* ---------- Refresh (single-use token, serialized) ---------- */
    function refreshToken(pid) {
        pid = pid || profileId();
        if (refreshLocks[pid]) return refreshLocks[pid];
        var c = readCreds(pid);
        if (!c || !c.refreshToken) return Promise.reject(mkErr("Not connected", 401));
        var myEpoch = epoch(pid);
        var p = oauthPost("/oauth/token", {
            refresh_token: c.refreshToken, client_id: cid(), grant_type: "refresh_token", redirect_uri: "urn:ietf:wg:oauth:2.0:oob"
        }).then(function (r) {
            if (epoch(pid) !== myEpoch) throw mkErr("cancelled", 0);
            if (r.status === 200 && r.data && r.data.access_token) {
                return storeTokens(pid, r.data, c);
            }
            if (r.status === 400 || r.status === 401 || r.status === 403) {
                clearCreds(pid);
                bump(pid);
                notify();
                throw mkErr("Trakt session expired; please reconnect", 401);
            }
            throw mkErr("Trakt refresh failed (HTTP " + r.status + ")", r.status);
        });
        refreshLocks[pid] = p;
        var rel = function () { if (refreshLocks[pid] === p) delete refreshLocks[pid]; };
        p.then(rel, rel);
        return p;
    }
    function getValidToken(pid) {
        pid = pid || profileId();
        if (isKids()) return Promise.reject(mkErr("Not available on Kids profiles", 403));
        var c = readCreds(pid);
        if (!c) return Promise.reject(mkErr("Not connected", 401));
        if (refreshLocks[pid]) return refreshLocks[pid].then(function (n) { return n.accessToken; });
        if (c.expiresAt && c.expiresAt - Date.now() < 5 * 60 * 1000) return refreshToken(pid).then(function (n) { return n.accessToken; });
        return Promise.resolve(c.accessToken);
    }

    function authedRequest(path, opts) {
        opts = opts || {};
        var pid = profileId();
        if (isKids()) return Promise.reject(mkErr("Not available on Kids profiles", 403));
        var myEpoch = epoch(pid);
        function send(token) {
            var o = {}, k;
            for (k in opts) if (Object.prototype.hasOwnProperty.call(opts, k)) o[k] = opts[k];
            o.token = token;
            o.scope = "private";
            return TV.trakt.request(path, o);
        }
        function guard(r) {
            if (epoch(pid) !== myEpoch || profileId() !== pid) throw mkErr("cancelled", 0);
            return r;
        }
        return getValidToken(pid).then(function (tok) {
            if (epoch(pid) !== myEpoch) throw mkErr("cancelled", 0);
            return send(tok).then(guard, function (e) {
                if (epoch(pid) !== myEpoch) throw mkErr("cancelled", 0);
                if (e && e.status === 401) {
                    return refreshToken(pid).then(function (n) { return send(n.accessToken).then(guard); });
                }
                throw e;
            });
        });
    }

    /* ---------- Disconnect / purge ---------- */
    function purgeHomeRows() {
        try {
            if (!TV.homeConfig || !TV.homeConfig.get) return;
            var cfg = TV.homeConfig.get();
            var cats = (cfg && cfg.categories) || [];
            for (var i = cats.length - 1; i >= 0; i--) {
                var c = cats[i];
                if (c && c.kind === "trakt" && c.scope === "private") {
                    if (TV.homeConfig.removeTraktRow) TV.homeConfig.removeTraktRow(c.rowId || c.id);
                    else cats.splice(i, 1);
                }
            }
            if (!TV.homeConfig.removeTraktRow && TV.homeConfig.save) TV.homeConfig.save(cfg);
        } catch (e) {}
    }
    function purgePersonalCaches(pid) {
        try {
            if (TV.idb && TV.idb.del) {
                ["trakt:private:" + pid, "traktq:" + pid, "traktq:" + pid + ":" + ACCOUNT_ID, "traktSyncState:" + pid, "traktw:" + pid].forEach(function (k) { TV.idb.del(k); });
            }
        } catch (e) {}
        try { if (TV.traktSync && TV.traktSync.onDisconnect) TV.traktSync.onDisconnect(pid); } catch (e3) {}
        try { if (TV.trakt && TV.trakt.purgePersonal) TV.trakt.purgePersonal(pid); } catch (e2) {}
    }
    function disconnect(opts) {
        opts = opts || {};
        var pid = opts.profileId || profileId();
        var c = readCreds(pid);
        cancelPair();
        bump(pid);
        delete refreshLocks[pid];
        var revoke = Promise.resolve();
        if (c && c.accessToken && !opts.skipRevoke) {
            revoke = oauthPost("/oauth/revoke", { token: c.accessToken, client_id: cid() }, 8000).then(function () {}, function () {});
        }
        clearCreds(pid);
        resetOpts(pid);
        purgePersonalCaches(pid);
        if (pid === profileId()) purgeHomeRows();
        if (TV.trakt && TV.trakt.bumpGen) TV.trakt.bumpGen();
        notify();
        return revoke.then(function () { return { connected: false }; });
    }
    function onProfileRemoved(pid) {
        pid = String(pid);
        if (pairing && pairing.profileId === pid) cancelPair();
        bump(pid);
        delete refreshLocks[pid];
        clearCreds(pid);
        resetOpts(pid);
        purgePersonalCaches(pid);
        notify();
    }

    /* ---------- Connect UI ---------- */
    function openConnectUI(onDone) {
        if (!global.document || !document.body) return;
        var esc = TV.esc || function (s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[c]; }); };
        var root = document.createElement("div");
        root.className = "tconn is-open";
        document.body.appendChild(root);
        var closed = false, timer = null, deadline = 0, view = { phase: "start" };
        var touch = !!(global.matchMedia && global.matchMedia("(pointer: coarse)").matches);

        function close(result) {
            if (closed) return;
            closed = true;
            if (timer) clearInterval(timer);
            cancelPair();
            if (TV.popNav) TV.popNav(nav);
            if (root.parentNode) root.parentNode.removeChild(root);
            if (typeof onDone === "function") { try { onDone(result || { connected: isConnected() }); } catch (e) {} }
        }
        function render() {
            var h = '<div class="tconn__sheet"><div class="tconn__title">Connect Trakt</div>';
            if (isKids()) {
                h += '<div class="tconn__msg">Trakt is not available on Kids profiles.</div>';
            } else if (view.phase === "code") {
                var left = Math.max(0, Math.round((deadline - Date.now()) / 1000));
                h += '<div class="tconn__msg">On another device open</div><div class="tconn__url">' + esc(view.verification_url) + '</div>' +
                    '<div class="tconn__msg">and enter code</div><div class="tconn__code">' + esc(view.user_code) + '</div>' +
                    '<div class="tconn__qr"></div><div class="tconn__time">Expires in ' + Math.floor(left / 60) + ':' + ("0" + (left % 60)).slice(-2) + '</div>';
            } else if (view.phase === "error") {
                h += '<div class="tconn__msg">' + esc(view.message) + '</div>';
            } else if (view.phase === "connected") {
                h += '<div class="tconn__msg">Connected. History upload and sync stay off until you enable them.</div>';
            } else {
                h += '<div class="tconn__msg">Starting...</div>';
            }
            h += '<div class="tconn__actions">';
            if (touch && !isKids() && view.phase !== "connected") h += '<button class="tconn__btn" data-act="pkce">Sign in on this device</button>';
            h += '<button class="tconn__btn is-focused" data-act="cancel">' + (view.phase === "connected" ? "Done" : "Cancel") + '</button></div></div>';
            root.innerHTML = h;
            if (view.phase === "code" && TV.qr && TV.qr.canvas) {
                try {
                    var holder = root.querySelector(".tconn__qr");
                    var url = view.verification_url + (view.verification_url.indexOf("?") < 0 ? "/" + encodeURIComponent(view.user_code) : "");
                    if (holder) holder.appendChild(TV.qr.canvas(url, 6));
                } catch (e) {}
            }
        }
        function startPkce() {
            var redirect = (global.APLAndroid && global.APLAndroid.traktRedirectUri) || "urn:ietf:wg:oauth:2.0:oob";
            generatePkce().then(function (p) {
                view.pkce = p; view.redirect = redirect;
                try { global.open(pkceAuthUrl(p, redirect), "_blank"); } catch (e) {}
                if (TV.prompt) {
                    TV.prompt({ title: "Paste Trakt authorization code", value: "", onDone: function (code) {
                        code = String(code || "").trim();
                        if (!code) return;
                        exchangePkceCode(code, redirect, p.code_verifier).then(function () {
                            view = { phase: "connected" }; render();
                        }, function (e) { view = { phase: "error", message: e.message }; render(); });
                    } });
                }
            }, function (e) { view = { phase: "error", message: e.message }; render(); });
        }
        root.addEventListener("click", function (ev) {
            var t = ev.target;
            while (t && t !== root) {
                var a = t.getAttribute && t.getAttribute("data-act");
                if (a === "cancel") { close({ connected: isConnected() }); return; }
                if (a === "pkce") { startPkce(); return; }
                t = t.parentNode;
            }
        });
        var nav = { key: function (code) {
            if ((TV.isBack && TV.isBack(code)) || code === 13) { close({ connected: isConnected() }); }
            return true;
        } };
        if (TV.pushNav) TV.pushNav(nav);
        render();
        if (isKids()) return;
        timer = setInterval(function () { if (view.phase === "code") render(); }, 1000);
        startDevicePair(function (s) {
            if (closed) return;
            if (s.state === "code") { view = { phase: "code", user_code: s.user_code, verification_url: s.verification_url }; deadline = s.deadline; render(); }
            else if (s.state === "connected") { view = { phase: "connected" }; render(); }
            else if (s.state === "error") { view = { phase: "error", message: s.message }; render(); }
        }).then(function () {}, function () {});
    }

    TV.traktAccount = {
        isConnected: isConnected,
        username: function () { var c = isKids() ? null : readCreds(profileId()); return (c && c.username) || ''; },
        lastSync: function () { return (TV.traktSync && TV.traktSync.lastSync) ? TV.traktSync.lastSync() : 0; },
        pendingCount: function () { return (TV.traktSync && TV.traktSync.pendingCount) ? TV.traktSync.pendingCount() : 0; },
        syncNow: function (cb) {
            if (TV.traktSync && TV.traktSync.syncNow) return TV.traktSync.syncNow(cb);
            if (typeof cb === 'function') setTimeout(function () { cb(null, { synced: 0 }); }, 0);
            return Promise.resolve({ synced: 0 });
        },
        status: status,
        onChange: onChange,
        getOpts: getOpts,
        setOpt: setOpt,
        setSessionOnly: setSessionOnly,
        isSessionOnly: isSessionOnly,
        startDevicePair: startDevicePair,
        cancelPair: cancelPair,
        openConnectUI: openConnectUI,
        generatePkce: generatePkce,
        pkceAuthUrl: pkceAuthUrl,
        exchangePkceCode: exchangePkceCode,
        getValidToken: getValidToken,
        refreshToken: refreshToken,
        authedRequest: authedRequest,
        disconnect: disconnect,
        onProfileRemoved: onProfileRemoved,
        accountEpoch: epoch,
        redact: redact
    };
})(window);
