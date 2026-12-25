// Milestone 3 UI QA: Settings -> Trakt Account, connect/disconnect, opt-ins, personal picker tabs, profile isolation.
// Zero external network: TV.http is stubbed in-page. Run with NODE_PATH pointing at playwright.
const L = require('./lib');

(async () => {
    let fails = 0;
    const ck = (name, ok, extra) => { console.log(ok ? 'OK  ' : 'FAIL', name, extra === undefined ? '' : JSON.stringify(extra)); if (!ok) fails++; };
    const { page, ctx } = await L.open('tv');
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));

    await page.evaluate(() => {
        TV.DEV = true;
        TV.save('traktClientId', 'qa-client-id');
        window.__calls = [];
        window.__polls = 0;
        TV.http = function (url, o) {
            o = o || {};
            const p = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
            window.__calls.push({ p, method: o.method || 'GET' });
            const R = (s, d) => Promise.resolve({ ok: s < 300, status: s, text: d === undefined ? '' : JSON.stringify(d), headers: {} });
            if (p === '/oauth/device/code') return R(200, { device_code: 'DEVCODEQA123', user_code: 'QA12CODE', verification_url: 'https://trakt.tv/activate', expires_in: 600, interval: 1 });
            if (p === '/oauth/device/token') { window.__polls++; return window.__polls < 2 ? R(400) : R(200, { access_token: 'QAACCESS1', refresh_token: 'QAREFRESH1', expires_in: 7776000 }); }
            if (p === '/oauth/revoke') return R(200, {});
            if (/users\/me\/lists$/.test(p)) return R(200, [{ name: 'My Private Faves', privacy: 'private', item_count: 3, likes: 0, ids: { trakt: 777, slug: 'faves' }, user: { username: 'qauser' } }]);
            if (/likes\/lists/.test(p)) return R(200, []);
            if (/watchlist/.test(p)) return R(200, []);
            return R(200, []);
        };
    });

    const openPage = async () => {
        await page.evaluate(() => { try { for (let i = 0; i < 4; i++) TV.views.settings.backHandled(); } catch (e) {} TV.shell.go('settings', true); });
        await page.waitForTimeout(500);
        await page.evaluate(async () => {
            const w = ms => new Promise(r => setTimeout(r, ms));
            const cats = [...document.querySelectorAll('#v-settings .set2__cat')];
            for (const c of cats) {
                c._catRun && c._catRun(); await w(250);
                const row = [...document.querySelectorAll('#v-settings .srow')].find(e => (e.querySelector('.srow__label') || {}).textContent === 'Trakt Account');
                if (row) { row.click(); await w(400); const lab = [...document.querySelectorAll('#v-settings .srow__label')].map(e => e.textContent); if (lab.some(l => /Connect Trakt|Disconnect|Sync Now/.test(l))) return; }
            }
        });
    };
    const bodyText = () => page.evaluate(() => document.getElementById('v-settings').innerText);

    // 1. disconnected view
    await openPage();
    let txt = await bodyText();
    ck('Trakt Account page shows Connect Trakt when disconnected', /Connect Trakt/.test(txt));

    // 2. connect UI: code + cancel
    const ui = await page.evaluate(async () => {
        const w = ms => new Promise(r => setTimeout(r, ms));
        TV.traktAccount.openConnectUI(() => {});
        await w(700);
        const root = document.querySelector('.tconn');
        const out = { open: !!root, code: !!(root && /QA12CODE/.test(root.innerText)), url: !!(root && /trakt\.tv\/activate/.test(root.innerText)), cancel: !!(root && /Cancel/.test(root.innerText)) };
        const b = root && root.querySelector('[data-act=cancel]'); if (b) b.click();
        await w(200);
        out.closed = !document.querySelector('.tconn');
        return out;
    });
    ck('Connect dialog shows URL, user code, Cancel; closes on Cancel', ui.open && ui.code && ui.url && ui.cancel && ui.closed, ui);
    ck('Cancel left account disconnected', !(await page.evaluate(() => TV.traktAccount.isConnected())));

    // 3. complete pairing -> connected, opt-ins OFF
    const conn = await page.evaluate(async () => {
        await TV.traktAccount.startDevicePair(() => {});
        return { connected: TV.traktAccount.isConnected(), opts: TV.traktAccount.getOpts(), syncCalls: window.__calls.filter(c => /sync/.test(c.p) && c.method !== 'GET').length };
    });
    ck('Connected via device flow; 4 opt-ins default OFF; no uploads', conn.connected && Object.keys(conn.opts).length === 4 && Object.values(conn.opts).every(v => v === false) && conn.syncCalls === 0, conn);

    await openPage();
    txt = await bodyText();
    ck('Connected page lists the 4 opt-ins (Off) and Disconnect', ['Report Live Playback', 'Sync Watch History', 'Sync Resume Progress', 'Link Aura My List', 'Disconnect', 'Sync Now', 'Session-Only'].every(s => txt.includes(s)) && !/Connect Trakt/.test(txt.replace('Disconnect Trakt', '')), txt.slice(0, 200));

    // 4. personal tabs unlock
    const tabs = await page.evaluate(async () => {
        const w = ms => new Promise(r => setTimeout(r, ms));
        TV.trakt.openPicker(() => {});
        await w(500);
        const labels = [...document.querySelectorAll('.tpick .tpick__tab')].map(b => b.textContent.trim());
        const idx = labels.indexOf('My Lists');
        const btn = document.querySelectorAll('.tpick .tpick__tab')[idx];
        if (btn) btn.click();
        await w(700);
        const html = document.querySelector('.tpick') ? document.querySelector('.tpick').innerText : '';
        return { labels, hasList: /My Private Faves/.test(html), html: html.slice(0, 160), calls: window.__calls.some(c => /users\/me\/lists/.test(c.p)) };
    });
    ck('Picker personal tabs present and My Lists loads real list when connected', ['My Lists', 'Liked Lists', 'Watchlist'].every(l => tabs.labels.includes(l)) && tabs.hasList && tabs.calls, tabs);
    await page.evaluate(() => { if (TV.trakt.closePicker) TV.trakt.closePicker(); const e = document.querySelector('.tpick'); if (e && e.parentNode) e.parentNode.removeChild(e); });

    // 5. profile switch isolation
    const iso = await page.evaluate(async () => {
        const orig = TV.profiles.activeId();
        const p2 = TV.profiles.create ? TV.profiles.create({ name: 'QA Two', kids: false }) : null;
        const id2 = p2 && (p2.id || p2);
        if (!id2) return { skipped: true };
        await new Promise(r => TV.profiles.switchTo(id2, r) || setTimeout(r, 300));
        await new Promise(r => setTimeout(r, 300));
        const other = TV.traktAccount.isConnected();
        const otherOpts = TV.traktAccount.getOpts();
        await new Promise(r => TV.profiles.switchTo(orig, r) || setTimeout(r, 300));
        await new Promise(r => setTimeout(r, 300));
        return { other, allOff: Object.values(otherOpts).every(v => !v), back: TV.traktAccount.isConnected() };
    });
    ck('Profile switch isolates account state', !iso.skipped && iso.other === false && iso.allOff && iso.back === true, iso);

    // 6. disconnect via UI-level API (private rows purged, public kept)
    const dis = await page.evaluate(async () => {
        const cfg = TV.homeConfig.get();
        TV.homeConfig.addTraktRow({ listId: '777', scope: 'private', listName: 'P' });
        TV.homeConfig.addTraktRow({ listId: '101', scope: 'public', listName: 'Pub' });
        await TV.traktAccount.disconnect();
        const rows = TV.homeConfig.get().categories.filter(c => c.kind === 'trakt');
        return { connected: TV.traktAccount.isConnected(), scopes: rows.map(r => r.scope), revoked: window.__calls.some(c => c.p === '/oauth/revoke') };
    });
    ck('Disconnect revokes, purges private rows, keeps public', !dis.connected && dis.revoked && dis.scopes.join() === 'public', dis);

    await openPage();
    txt = await bodyText();
    ck('Page returns to Connect Trakt after disconnect', /Connect Trakt/.test(txt));

    ck('No page errors', errors.length === 0, errors);
    await ctx.close();
    await L.close();
    process.exitCode = fails ? 1 : 0;
})().catch(e => { console.error(e); process.exitCode = 1; L.close(); });
