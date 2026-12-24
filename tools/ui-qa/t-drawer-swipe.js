// Phone, portrait: a swipe from the left edge always opens the side drawer, also when Android's back gesture takes the
// touch and sends Back instead; a swipe to the left closes it; Back from anywhere else is still Back.
const assert = require('node:assert/strict');
const L = require('./lib');

(async () => {
    let failed = 0;
    const {page} = await L.open('port');
    await L.mountHome(page, {extraRows: 5});
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', {type, touchPoints: pts.map(([x, y]) => ({x, y}))});
    const isOpen = () => page.evaluate(() => {
        const r = document.querySelector('.mdrawer').getBoundingClientRect();
        return r.left > -2 ? true : r.right < 2 ? false : 'half (' + r.left + ')';
    });
    const settle = () => page.waitForTimeout(380);
    // Android's gesture: the page sees the start (and perhaps a few moves), loses the touch, then gets Back
    const system = async (x, y, moves, back = true) => {
        await touch('touchStart', [[x, y]]);
        for (const dx of moves) await touch('touchMove', [[x + dx, y + 2]]);
        await touch('touchCancel', []);
        await page.waitForTimeout(150);
        if (back) await L.key(page, 'BACKSPACE');
        await settle();
    };
    const close = async () => { if (await isOpen()) { await page.evaluate(() => TV.mobile.closeDrawer()); await settle(); } };
    const check = async (name, fn) => {
        try { await fn(); console.log('OK   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + ': ' + e.message.split('\n')[0]); }
        await close();
    };
    const opens = async label => {
        for (const y of [60, 500, 1000, 1540]) {
            await L.drag(page, 30, y, 260, 10); await settle();
            assert.equal(await isOpen(), true, label + ' page swipe at y=' + y); await close();
            for (const moves of [[], [14, 30]]) {
                await system(6, y, moves);
                assert.equal(await isOpen(), true, label + ' system swipe at y=' + y + ' moves=' + moves); await close();
            }
        }
    };

    await check('opens at the top of Home, the menu bar shown', () => opens('top'));
    await check('opens in the rows, the menu bar hidden, which stays hidden', async () => {
        await L.drag(page, 400, 1200, 0, -700); await page.waitForTimeout(900);
        const pos = () => page.evaluate(() => [document.body.classList.contains('is-scrolled'), document.querySelector('#v-home .home').style.transform].join());
        const before = await pos();
        assert.match(before, /^true/);
        await opens('rows');
        assert.equal(await pos(), before);
    });
    await check('follows the finger, and goes back when the finger does', async () => {
        await touch('touchStart', [[20, 700]]);
        for (const x of [60, 140, 220, 300]) await touch('touchMove', [[x, 700]]);
        const left = await page.evaluate(() => { const r = document.querySelector('.mdrawer').getBoundingClientRect(); return r.right; });
        assert.ok(Math.abs(left - 280) < 4, 'edge at ' + left);
        for (const x of [220, 120, 40]) await touch('touchMove', [[x, 700]]);
        await touch('touchEnd', []); await settle();
        assert.equal(await isOpen(), false);
    });
    await check('a swipe to the left closes it, on the drawer and beside it', async () => {
        for (const x of [400, 690]) {
            await page.evaluate(() => TV.mobile.openDrawer()); await settle();
            await L.drag(page, x, 700, -200, 8); await settle();
            assert.equal(await isOpen(), false, 'from x=' + x);
            assert.ok(await page.evaluate(() => TV.topNav() === TV.shell.screen));
        }
    });
    await check('Android\'s right-edge gesture closes only the drawer', async () => {
        await page.evaluate(() => { TV.detail.open(qa.catalog.movies.items[0]); TV.mobile.openDrawer(); }); await settle();
        for (const moves of [[], [-14, -40]]) {
            await page.evaluate(() => TV.mobile.openDrawer()); await settle();
            await system(715, 700, moves);
            assert.equal(await isOpen(), false);
            assert.ok(await page.evaluate(() => TV.detail.isOpen()), 'the title page stays');
        }
    });
    await check('opens on a title page; Back from the right edge leaves the page', async () => {
        await page.evaluate(() => { if (!TV.detail.isOpen()) TV.detail.open(qa.catalog.movies.items[0]); }); await settle();
        await opens('title');
        assert.ok(await page.evaluate(() => TV.detail.isOpen()));
        await system(715, 700, []);
        assert.equal(await isOpen(), false);
        assert.equal(await page.evaluate(() => TV.detail.isOpen()), false);
    });
    await check('swiping from the left with it open leaves it open', async () => {
        await page.evaluate(() => TV.mobile.openDrawer()); await settle();
        await system(6, 700, [14, 30]);
        assert.equal(await isOpen(), true);
        await L.key(page, 'BACKSPACE'); await settle();
        assert.equal(await isOpen(), false, 'a Back of its own closes it');
    });
    await check('a scroll or a tap at the left edge does not open it, nor eat the next Back', async () => {
        await L.drag(page, 30, 1200, 12, -300); await page.waitForTimeout(700);
        assert.equal(await isOpen(), false);
        await L.drag(page, 30, 900, 3, 2, 2); await settle();
        await page.evaluate(() => { if (!TV.detail.isOpen()) TV.detail.open(qa.catalog.movies.items[0]); }); await settle();
        await L.key(page, 'BACKSPACE'); await settle();
        assert.equal(await page.evaluate(() => TV.detail.isOpen()), false);
        assert.equal(await isOpen(), false);
    });
    await check('over a dialog, the left edge is Back', async () => {
        await page.evaluate(() => TV.alert({title: 'Hello', text: 'x', actions: [{label: 'OK'}]})); await settle();
        await system(6, 700, [14, 30]);
        assert.equal(await isOpen(), false);
        assert.ok(await page.evaluate(() => !TV.$('alert').classList.contains('is-open')));
    });
    await check('rows still scroll sideways away from the edge', async () => {
        await L.drag(page, 600, 900, -300, 0); await page.waitForTimeout(700);
        await L.drag(page, 200, 900, 200, 0); await settle();
        assert.equal(await isOpen(), false);
    });
    assert.deepEqual(await page.evaluate(() => qa.errors), []);
    await L.close();
    process.exitCode = failed ? 1 : 0;
})().catch(e => { console.error('FAIL', e); process.exit(1); });
