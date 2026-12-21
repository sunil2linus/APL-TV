// Exercise the touch control path with a simulated native player, including a second session.
const assert = require('node:assert/strict');
const L = require('./lib');
(async () => {
    try {
        for (const dev of ['port', 'land']) {
            const {page, ctx} = await L.open(dev, {ios:true});
            await page.evaluate(() => {
                qa.closed = 0;
                qa.time = 10000;
                TV.meta.lookup = async () => null;
                TV.fetchJSON = async url => url.includes('introdb') ? {intro:{start_sec:2, end_sec:58}} : {};
                TV.osd.vod({title:'Example', url:'https://test.invalid/episode.mkv', id:'x',
                    item:{id:'x', kind:'series', sid:'tt0903747'}, ep:{season:1, episode:1},
                    onClose:() => qa.closed++});
            });
            await page.waitForSelector('.osd.is-shown .osd__skippill.is-on', {timeout:5000});
            assert(await page.evaluate(() => {
                const pill = document.querySelector('.osd__skippill').getBoundingClientRect();
                return pill.bottom <= document.querySelector('.osd__bar').getBoundingClientRect().top;
            }), dev + ' Skip Intro clears the player bar');
            const back = page.locator('.mback.is-on');
            await back.tap({timeout:3000});
            assert.deepEqual(await page.evaluate(() => [TV.osd.isOpen(), qa.closed]), [false,1]);
            await page.evaluate(() => TV.osd.live(qa.catalog.live.chans[0], qa.catalog.live.chans, () => qa.closed++));
            await back.tap({timeout:3000});
            assert.deepEqual(await page.evaluate(() => [TV.osd.isOpen(), qa.closed]), [false,2]);
            console.log('OK', dev, 'Skip Intro clearance, single Back for VOD and Live');
            await ctx.close();
        }
    } finally { await L.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
