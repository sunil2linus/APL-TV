// A tap on the picture brings up the player controls only; Stream Info opens from its button or the INFO key.
const assert = require('node:assert/strict');
const L = require('./lib');

const state = page => page.evaluate(() => ({
    shown: document.getElementById('osd').classList.contains('is-shown'),
    pop: TV.osd.hasPop(),
    player: TV.player.state()
}));
const hide = page => page.waitForFunction(() => !document.getElementById('osd').classList.contains('is-shown'), null, {timeout:8000});
async function tapPicture(page) {
    const {width, height} = page.viewportSize();
    await page.touchscreen.tap(width / 2, height * 0.4);
    await page.waitForTimeout(450);
}

async function run(dev) {
    const {page, ctx} = await L.open(dev);
    await page.evaluate(() => TV.osd.vod({title:'T', url:'https://test.invalid/m.mkv', id:'x', item:{id:'x', kind:'movie'}}));
    await page.waitForFunction(() => TV.player.state() === 'PLAYING', null, {timeout:5000});
    await hide(page);

    await tapPicture(page);
    assert.deepEqual(await state(page), {shown:true, pop:false, player:'PLAYING'}, 'film: a tap shows only the controls');
    await hide(page);

    await tapPicture(page);
    const info = await page.evaluate(() => [...document.querySelectorAll('#osd .pv__btn')].length - 1);
    await L.tapEl(page, '#osd .pv__btn', info);
    assert.ok(await page.locator('.osd__pop.is-info.is-on').isVisible(), 'the Info button opens Stream Info');
    const outside = await page.evaluate(() => {
        const r = document.querySelector('.osd__pop').getBoundingClientRect();
        return r.top > 40 ? [r.left + r.width / 2, r.top / 2] : [r.left / 2, innerHeight * 0.4];
    });
    await page.touchscreen.tap(...outside);
    await page.waitForTimeout(450);
    assert.equal((await state(page)).pop, false, 'a tap outside closes Stream Info');

    await L.key(page, 'INFO');
    assert.ok(await page.locator('.osd__pop.is-info.is-on').isVisible(), 'the remote INFO key still opens Stream Info');
    await page.evaluate(() => TV.osd.close());

    await page.evaluate(() => { const c = qa.catalog.live.chans; TV.osd.live(c[0], c.slice(0, 5), () => {}, () => {}); });
    await page.waitForTimeout(500);
    await hide(page);
    await tapPicture(page);
    const live = await state(page);
    assert.deepEqual([live.shown, live.pop], [true, false], 'live: a tap shows only the controls');
    console.log('OK', dev);
    await ctx.close();
}
(async () => { for (const dev of ['port', 'land']) await run(dev); })()
    .catch(e => { console.error('FAIL', e); process.exitCode = 1; }).finally(L.close);
