// Milestone 3 synthetic tests: Trakt account linking (app/js/trakt.js + trakt-account.js) in a Node vm sandbox. Zero network.
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

function createHarness() {
    const store = new Map(), idbStore = new Map(), ls = new Map();
    const httpCalls = [], logs = [], listeners = [];
    let handler = async () => ({ ok: true, status: 200, text: '[]', headers: {} });
    let pid = 'p1', kids = false;
    const cfg = { categories: [] };
    const TV = {
        PREVIEW: true, DEV: true, SMALL: false, lang: 'en', t: x => x, debounce: f => f,
        log: (...a) => logs.push(a.map(String).join(' ')),
        load: (k, d) => (store.has(k) ? store.get(k) : d),
        save: (k, v) => { store.set(k, v); },
        profileKey: k => pid + ':' + k,
        profiles: {
            active: () => ({ id: pid, kids }), current: () => ({ id: pid, kids }), id: () => pid,
            isKids: () => kids, onChange: fn => { listeners.push(fn); }
        },
        idb: {
            get: async k => (idbStore.has(k) ? idbStore.get(k) : null),
            set: async (k, v) => { idbStore.set(k, v); },
            del: async k => { idbStore.delete(k); },
            keys: async () => [...idbStore.keys()]
        },
        data: { catalog: () => ({ movies: { cats: [], items: [] }, series: { cats: [], items: [] } }), myList: () => [], onChange() {}, isHidden: () => false, versionKey: x => x.title },
        meta: { enabled: () => false, known: () => null, imdbRating: () => null },
        ratings: { get: () => null, known: () => null },
        homeConfig: {
            get: () => cfg,
            save: c => { cfg.categories = c.categories; },
            removeRow: id => { cfg.categories = cfg.categories.filter(c => c.id !== id); }
        },
        http: async (url, opts) => { httpCalls.push({ url, opts: opts || {}, body: opts && opts.body ? JSON.parse(opts.body) : null }); return handler(url, opts || {}); }
    };
    const win = {
        TV, TV_TRAKT_CLIENT_ID: 'test-client-id', crypto: crypto.webcrypto,
        btoa: s => Buffer.from(s, 'binary').toString('base64'),
        localStorage: { getItem: k => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)), removeItem: k => ls.delete(k) }
    };
    win.window = win;
    const box = vm.createContext({
        window: win, self: win, globalThis: win, TV, console,
        document: { hidden: false, createElement: () => ({ style: {}, classList: { add() {}, remove() {} }, appendChild() {}, setAttribute() {} }), querySelector: () => null, querySelectorAll: () => [] },
        setInterval: () => 0, clearInterval() {}, setTimeout: (f, ms) => setTimeout(f, Math.min(ms || 0, 10)), clearTimeout,
        Promise, Date, Math, JSON, Array, Object, String, Number, Boolean, RegExp, Error, Uint8Array,
        encodeURIComponent, decodeURIComponent, parseInt, isFinite
    });
    for (const n of ['trakt', 'trakt-account']) vm.runInContext(fs.readFileSync(__dirname + '/../app/js/' + n + '.js', 'utf8'), box, { filename: n + '.js' });
    return {
        TV, store, idbStore, ls, httpCalls, logs, cfg,
        setHandler: f => { handler = f; },
        setProfile: (id, k) => { pid = id; kids = !!k; listeners.forEach(f => f()); }
    };
}

const J = (status, data) => ({ ok: status < 300, status, text: data === undefined ? '' : JSON.stringify(data), headers: {} });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0;
const results = [];
async function t(name, fn) {
    try { await fn(); console.log('OK  ', name); } catch (e) { fails++; console.log('FAIL', name, '\n    ', e.message.split('\n')[0]); }
}

// Standard device pairing handler: tokens AT1/RT1.
function pairHandler(extra) {
    let polls = 0;
    return async (url, o) => {
        const p = url.replace(/^https?:\/\/[^/]+/, '');
        if (p === '/oauth/device/code') return J(200, { device_code: 'DEVCODE123456', user_code: 'ABCD1234', verification_url: 'https://trakt.tv/activate', expires_in: 600, interval: 1 });
        if (p === '/oauth/device/token') {
            polls++;
            if (polls === 1) return J(400);
            if (polls === 2) return J(429);
            return J(200, { access_token: 'ACCESSTOKEN1', refresh_token: 'REFRESHTOKEN1', expires_in: 7776000, created_at: Math.floor(Date.now() / 1000) });
        }
        if (extra) return extra(p, o, url);
        return J(200, []);
    };
}
async function connect(h) {
    h.setHandler(pairHandler());
    const states = [];
    await h.TV.traktAccount.startDevicePair(s => states.push(s.state));
    return states;
}

(async () => {
    await t('device pairing: code, pending/429 handling, connect; 4 opt-ins default OFF', async () => {
        const h = createHarness(), A = h.TV.traktAccount;
        const states = await connect(h);
        assert.ok(states.includes('code') && states.includes('connected'));
        assert.equal(A.isConnected(), true);
        assert.deepEqual(A.getOpts(), { scrobble: false, history: false, resume: false, watchlistLink: false });
        assert.ok(h.httpCalls.filter(c => c.url.endsWith('/oauth/device/token')).length >= 3);
        assert.ok(!h.httpCalls.some(c => /\/sync\//.test(c.url)), 'connect must not upload history');
        assert.ok(h.httpCalls.every(c => !c.body || !('client_secret' in c.body)));
    });

    await t('Cancel stops polling immediately', async () => {
        const h = createHarness(), A = h.TV.traktAccount;
        h.setHandler(async url => url.endsWith('/oauth/device/code') ? J(200, { device_code: 'DEVCODE999999', user_code: 'ZZ', verification_url: 'u', expires_in: 600, interval: 1 }) : J(400));
        const p = Promise.race([A.startDevicePair(() => {}).catch(() => 'cancelled'), sleep(300).then(() => 'cancelled')]);
        await sleep(60);
        A.cancelPair();
        const n = h.httpCalls.length;
        assert.equal(await p, 'cancelled');
        await sleep(80);
        assert.equal(h.httpCalls.length, n);
        assert.equal(A.isConnected(), false);
    });

    await t('profile switch mid-pairing cancels polling, no credentials stored', async () => {
        const h = createHarness(), A = h.TV.traktAccount;
        h.setHandler(async url => url.endsWith('/oauth/device/code') ? J(200, { device_code: 'DEVCODE999999', user_code: 'ZZ', verification_url: 'u', expires_in: 600, interval: 1 }) : J(400));
        const p = Promise.race([A.startDevicePair(() => {}).catch(() => 'cancelled'), sleep(300).then(() => 'cancelled')]);
        await sleep(40);
        h.setProfile('p2');
        const n = h.httpCalls.length;
        assert.equal(await p, 'cancelled');
        await sleep(80);
        assert.equal(h.httpCalls.length, n);
        h.setProfile('p1');
        assert.equal(A.isConnected(), false);
    });

    await t('PKCE S256 verifier/challenge and secret-free token exchange', async () => {
        const h = createHarness(), A = h.TV.traktAccount;
        const p = await A.generatePkce();
        assert.equal(p.code_challenge_method, 'S256');
        assert.match(p.code_verifier, /^[A-Za-z0-9_-]{43,128}$/);
        const exp = crypto.createHash('sha256').update(p.code_verifier).digest('base64url');
        assert.equal(p.code_challenge, exp);
        assert.ok(A.pkceAuthUrl(p, 'urn:ietf:wg:oauth:2.0:oob').includes('code_challenge=' + exp));
        h.setHandler(async () => J(200, { access_token: 'PKCEACCESS1', refresh_token: 'PKCEREFRESH1', expires_in: 7776000 }));
        await A.exchangePkceCode('AUTHCODE1', 'urn:ietf:wg:oauth:2.0:oob', p.code_verifier);
        const call = h.httpCalls[0];
        assert.ok(call.url.endsWith('/oauth/token'));
        assert.equal(call.body.grant_type, 'authorization_code');
        assert.equal(call.body.code_verifier, p.code_verifier);
        assert.ok(!('client_secret' in call.body));
        assert.ok(A.isConnected());
        assert.ok(!A.getOpts().history);
    });

    await t('concurrent 401s trigger exactly 1 refresh; rotated tokens persisted atomically', async () => {
        const h = createHarness(), A = h.TV.traktAccount;
        await connect(h);
        let refreshes = 0;
        h.setHandler(async (url, o) => {
            const p = url.replace(/^https?:\/\/[^/]+/, '');
            if (p === '/oauth/token') {
                refreshes++;
                await sleep(20);
                assert.equal(JSON.parse(o.body).refresh_token, 'REFRESHTOKEN1');
                assert.equal(JSON.parse(o.body).grant_type, 'refresh_token');
                return J(200, { access_token: 'ACCESSTOKEN2', refresh_token: 'REFRESHTOKEN2', expires_in: 7776000, created_at: Math.floor(Date.now() / 1000) });
            }
            const auth = (o.headers || {}).Authorization || (o.headers || {}).authorization || '';
            return auth === 'Bearer ACCESSTOKEN2' ? J(200, []) : J(401);
        });
        const rs = await Promise.all([1, 2, 3, 4].map(() => A.authedRequest('/sync/watchlist')));
        assert.equal(rs.length, 4);
        assert.equal(refreshes, 1);
        const raw = [...h.ls.entries()].filter(([k]) => k.startsWith('aura.sec.traktAcct:p1'));
        assert.equal(raw.length, 1);
        const c = JSON.parse(raw[0][1]);
        assert.equal(c.accessToken, 'ACCESSTOKEN2');
        assert.equal(c.refreshToken, 'REFRESHTOKEN2');
        assert.ok(c.expiresAt > Date.now());
    });

    await t('accountEpoch blocks late responses after disconnect / profile switch / profile deletion', async () => {
        for (const how of ['disconnect', 'switch', 'remove']) {
            const h = createHarness(), A = h.TV.traktAccount;
            await connect(h);
            const e0 = A.accountEpoch('p1');
            h.setHandler(async () => { await sleep(40); return J(200, [{ late: true }]); });
            const pr = A.authedRequest('/sync/watchlist').then(() => 'delivered', () => 'blocked');
            await sleep(10);
            if (how === 'disconnect') A.disconnect({ skipRevoke: true });
            else if (how === 'switch') h.setProfile('p2');
            else A.onProfileRemoved('p1');
            assert.equal(await pr, 'blocked', how);
            if (how !== 'switch') assert.ok(A.accountEpoch('p1') > e0, how + ' epoch');
        }
    });

    await t('disconnect revokes, purges creds/opts/caches/private rows; keeps public rows & history', async () => {
        const h = createHarness(), A = h.TV.traktAccount, TV = h.TV;
        await connect(h);
        A.setOpt('history', true);
        assert.equal(A.getOpts().history, true);
        h.cfg.categories = [{ id: 'a', kind: 'trakt', scope: 'private' }, { id: 'b', kind: 'trakt', scope: 'public' }, { id: 'c', kind: 'tmdb' }];
        h.store.set('history', [{ id: 1 }]);
        h.idbStore.set('trakt:private:p1', { x: 1 });
        h.setHandler(async () => J(200, {}));
        await A.disconnect();
        const rev = h.httpCalls.find(c => c.url.endsWith('/oauth/revoke'));
        assert.ok(rev, 'revoke called');
        assert.equal(A.isConnected(), false);
        assert.equal([...h.ls.keys()].filter(k => k.includes('traktAcct:p1')).length, 0);
        assert.equal(A.getOpts().history, false);
        assert.deepEqual(h.cfg.categories.map(c => c.id), ['b', 'c']);
        assert.deepEqual(h.store.get('history'), [{ id: 1 }]);
        assert.equal(h.idbStore.has('trakt:private:p1'), false);
    });

    await t('profile isolation + profile deletion purges credentials', async () => {
        const h = createHarness(), A = h.TV.traktAccount;
        await connect(h);
        h.setProfile('p2');
        assert.equal(A.isConnected(), false);
        h.setProfile('p1');
        assert.equal(A.isConnected(), true);
        A.onProfileRemoved('p1');
        assert.equal(A.isConnected(), false);
        assert.equal([...h.ls.keys()].filter(k => k.includes('p1')).length, 0);
    });

    await t('Kids profile lockout', async () => {
        const h = createHarness(), A = h.TV.traktAccount;
        await connect(h);
        h.setProfile('k1', true);
        assert.equal(A.isConnected(), false);
        assert.equal(A.setOpt('scrobble', true), false);
        await assert.rejects(A.startDevicePair(() => {}));
        await assert.rejects(A.authedRequest('/sync/watchlist'));
        await assert.rejects(A.getValidToken('k1'));
    });

    await t('session-only credentials never hit storage', async () => {
        const h = createHarness(), A = h.TV.traktAccount;
        A.setSessionOnly(true);
        await connect(h);
        assert.equal(A.isConnected(), true);
        assert.equal([...h.ls.keys()].filter(k => k.includes('traktAcct')).length, 0);
    });

    await t('personal lists, liked lists, watchlist, recommendations use authed endpoints', async () => {
        const h = createHarness(), TV = h.TV;
        await connect(h);
        const seen = [];
        h.setHandler(async (url, o) => {
            const p = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
            seen.push({ p, auth: (o.headers || {}).Authorization || (o.headers || {}).authorization });
            return J(200, []);
        });
        await TV.trakt.myLists(1, 20); await TV.trakt.likedLists(1, 20); await TV.trakt.watchlist(1, 20);
        await TV.trakt.recommendations('movies', 10); await TV.trakt.recommendations('shows', 10);
        for (const s of seen) assert.equal(s.auth, 'Bearer ACCESSTOKEN1', s.p);
        const ps = seen.map(s => s.p).join(' ');
        for (const frag of ['/users/me/lists', '/users/me/likes/lists', '/watchlist', '/recommendations/movies', '/recommendations/shows']) assert.ok(ps.includes(frag), frag + ' in ' + ps);
    });

    await t('Watchlist link: preview is read-only; import requires explicit confirmation', async () => {
        const h = createHarness(), TV = h.TV;
        await connect(h);
        h.setHandler(async (url, o) => J(200, []));
        h.httpCalls.length = 0;
        const pv = await TV.trakt.previewWatchlistLink();
        assert.ok(pv && typeof pv === 'object');
        assert.ok(h.httpCalls.every(c => (c.opts.method || 'GET') === 'GET'), 'preview must be GET only');
        await assert.rejects(TV.trakt.applyWatchlistLink('import'));
        await assert.rejects(TV.trakt.applyWatchlistLink('both', {}));
        assert.ok(h.httpCalls.every(c => (c.opts.method || 'GET') === 'GET'), 'no writes without confirmation');
    });

    await t('zero tokens/secrets in logs, saved state, errors', async () => {
        const h = createHarness(), A = h.TV.traktAccount;
        await connect(h);
        h.setHandler(async () => J(500));
        await A.authedRequest('/x').catch(e => h.logs.push(e.message));
        const r = A.redact('failed access_token=ACCESSTOKEN1 Bearer ACCESSTOKEN1 refresh_token: REFRESHTOKEN1');
        assert.ok(!/ACCESSTOKEN1|REFRESHTOKEN1/.test(r), r);
        const blob = h.logs.join('\n') + JSON.stringify([...h.store.entries()]) + JSON.stringify(h.cfg) + JSON.stringify([...h.idbStore.entries()]);
        assert.ok(!/ACCESSTOKEN|REFRESHTOKEN|DEVCODE123456/.test(blob));
    });

    console.log(fails ? fails + ' FAILED' : 'ALL PASS');
    process.exitCode = fails ? 1 : 0;
})();
