// Phone, both ways up: Back on a scrolled page goes to its top, the next Back asks to press again to exit.
// With the APK's leftEdge (no Android gesture there), a left-edge swipe over a dialog is Back.
const assert = require('node:assert/strict');
const L = require('./lib');

(async () => {
    let failed = 0;
    for (const dev of ['port', 'land']) {
        const {page, ctx} = await L.open(dev);
        const h = dev === 'port' ? 1600 : 780;
        await page.evaluate(() => { window.said = []; const t = TV.toast; TV.toast = m => { said.push(m); t(m); }; window.exits = 0; TV.exit = () => { exits++; }; });
        await L.mountHome(page, {extraRows: 5, hero: dev === 'land'});      // with the big picture, and without
        const back = async () => { await L.key(page, 'RETURN'); await page.waitForTimeout(700); };
        const state = () => page.evaluate(() => {
            const el = document.querySelector('.view.is-on .home, .view.is-on .vod__gridin');
            const y = el._grid ? el._grid.scroll : el._touchScrollY;
            return {tab: TV.shell.current(), y: Math.abs(Math.round(y)), asked: said.filter(s => /exit/i.test(s)).length, exits};
        });
        const down = async (x = 400) => { await L.drag(page, x, h * 0.8, 0, -h * 0.5, 8); await page.waitForTimeout(900); };
        const check = async (name, fn) => { try { await fn(); console.log('OK   ' + dev + ' ' + name); } catch (e) { failed++; console.log('FAIL ' + dev + ' ' + name + ': ' + e.message.split('\n')[0]); } };

        await check('Home: top first, then the question, then exit', async () => {
            for (let round = 1; round <= 2; round++) {          // the second time, the question was already asked once
                await down(); await down();
                assert.ok((await state()).y > 200, 'scrolled ' + (await state()).y);
                await back();
                let s = await state();
                assert.deepEqual([s.y, s.asked, s.exits], [0, round - 1, 0], 'first Back ' + JSON.stringify(s));
                assert.equal(await page.evaluate(() => document.body.classList.contains('is-scrolled')), false);
                await back();
                s = await state();
                assert.deepEqual([s.y, s.asked, s.exits], [0, round, 0], 'second Back ' + JSON.stringify(s));
            }
            await back();
            assert.equal((await state()).exits, 1);
        });
        await check('Movies: top first, then out of the page', async () => {
            await page.evaluate(() => { said.length = 0; TV.shell.go('movies', true); }); await page.waitForTimeout(500);
            if (dev === 'port') { await L.tapEl(page, '#v-movies .vodsplit__cat'); }
            await down(dev === 'port' ? 400 : 1000);
            assert.ok((await state()).y > 200, 'scrolled ' + JSON.stringify(await state()));
            await back();
            let s = await state();
            assert.deepEqual([s.tab, s.y], ['movies', 0]);
            for (let i = 0; i < 2 && (await state()).tab === 'movies'; i++) await back();
            assert.equal((await state()).tab, 'home');
        });
        if (dev === 'port') await check('left-edge swipe over a dialog is Back', async () => {
            await page.evaluate(() => TV.alert({title: 'Hello', text: 'x', actions: [{label: 'OK'}]})); await page.waitForTimeout(300);
            await L.drag(page, 20, 700, 250, 6); await page.waitForTimeout(400);
            assert.ok(await page.evaluate(() => !TV.$('alert').classList.contains('is-open')));
            assert.ok(await page.evaluate(() => !document.querySelector('.mdrawer.is-open')));
        });
        await ctx.close();
    }
    await L.close();
    process.exitCode = failed ? 1 : 0;
})().catch(e => { console.error('FAIL', e); process.exit(1); });
