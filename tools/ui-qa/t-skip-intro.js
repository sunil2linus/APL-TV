// Drive actual player opens, decoder swaps and the OSD clock separately from playback ticks.
const assert = require('node:assert/strict');
const L = require('./lib');

async function run(dev, ios) {
    const { page, ctx } = await L.open(dev, { ios });
    try {
        await page.evaluate(() => {
            TV.meta.lookup = async () => null;
            TV.fetchJSON = async url => url.includes('introdb') ? {
                intro: {start_sec: 0, end_sec: 60}, outro: {start_sec: 5100, end_sec: 5300}
            } : {};
            APLAndroid.supportsExoSdr = () => !TV.IOS;
            APLAndroid.prepare = APLAndroid.play = () => {};
            APLAndroid.seek = (ms, id) => setTimeout(() => __aplEvent('seeked', id), 1);
            qa.start = start => TV.osd.vod({title:'Example', url:'https://test.invalid/episode.mp4', id:'x',
                item:{id:'x', kind:'series', sid:'tt0903747'}, ep:{season:1, episode:1}, start});
            qa.pill = () => document.querySelector('.osd__skippill.is-on span')?.textContent || '';
            qa.flashes = 0;
            qa.start(720);
            new MutationObserver(records => {
                if (records.some(r => r.addedNodes.length)) qa.flashes++;
            }).observe(document.querySelector('.osd__skippill'), {childList:true});
        });
        const pill = () => page.evaluate(() => qa.pill());
        const time = ms => page.evaluate(ms => { __aplEvent('time', ms); return qa.pill(); }, ms);
        const ready = () => page.evaluate(() => __aplEvent('prepared'));
        const waitForClock = async () => {
            await page.waitForTimeout(1150);
            assert.equal(await pill(), '', 'clock must not treat an opening player as time zero');
        };
        await page.waitForFunction(() => TV.load('introSegs', {})['tt0903747:1:1']);
        assert.equal(await pill(), '', 'fetch completed before resume');
        await ready();
        await waitForClock();
        assert.equal(await time(0), '');
        assert.equal(await time(800), '', 'pre-seek tick at the beginning');
        assert.equal(await time(720000), '');
        if (!ios) {
            for (const engine of ['media3','exo_sdr']) {
                assert.equal(await page.evaluate(e => TV.player.comparePlayer(e, false), engine), true);
                await waitForClock();
                await ready();
                assert.equal(await time(1400), '', engine + ' before resume');
                assert.equal(await time(721000), '');
            }
        }
        assert.equal(await page.evaluate(() => qa.flashes), 0, 'no transient button was inserted');
        await page.evaluate(() => TV.player.seekTo(15));
        await waitForClock();
        assert.equal(await time(15000), 'Skip Intro', 'seeking into the intro');
        if (!ios) {
            assert.equal(await page.evaluate(() => TV.player.comparePlayer('media3', false)), true);
            assert.equal(await pill(), '', 'clear the previous player immediately');
            await ready();
            assert.equal(await time(1000), '');
            assert.equal(await time(15200), 'Skip Intro', 'switch within the intro');
        }
        assert.equal(await time(60000), '', 'past the intro');
        assert.equal(await time(5120000), 'Skip Credits');
        await page.evaluate(() => TV.osd.close());
        await page.evaluate(() => qa.start(25));
        await waitForClock();
        await ready();
        assert.equal(await time(400), '', 'cached intro still waits for resume');
        assert.equal(await time(25000), 'Skip Intro', 'resuming inside a cached intro');
        await page.evaluate(() => TV.osd.close());
        await page.evaluate(() => qa.start(0));
        await waitForClock();
        await ready();
        assert.equal(await time(500), 'Skip Intro', 'fresh start with cached markers');
        assert.deepEqual(await page.evaluate(() => qa.errors), []);
        console.log('OK', dev, ios ? 'iOS' : 'Android', 'resume, playback ticks, seeks and cached intro');
    } finally { await ctx.close(); }
}
(async () => {
    await run('tv', false);
    await run('port', true);
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(L.close);
