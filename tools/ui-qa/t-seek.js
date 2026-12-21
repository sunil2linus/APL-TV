// Exercise the Android touch path, including the next playback tick after a seek.
const assert = require('node:assert/strict');
const L = require('./lib');

async function check(page, label, expected, previewTime) {
    const r = await page.evaluate(() => {
        const bar = document.querySelector('.osd__seek .bar');
        const rect = bar.getBoundingClientRect();
        const dot = bar.querySelector('u').getBoundingClientRect();
        return {
            width: rect.width,
            fill: bar.querySelector('i').getBoundingClientRect().right - rect.left,
            dot: dot.left + dot.width / 2 - rect.left,
            time: document.querySelector('.osd__now').textContent,
            expectedTime: TV.duration(TV.player.position())
        };
    });
    console.log(label, r.fill, r.dot, r.time);
    assert(r.width > 0 && Math.abs(r.dot - r.fill) < 1, label + ': dot must meet the white bar');
    assert(Math.abs(r.fill - expected * r.width) < 2, label + ': fill must match time');
    assert.equal(r.time, previewTime || r.expectedTime);
}

(async () => {
    try {
        const {page, ctx} = await L.open('port');
        await page.evaluate(() => {
            qa.time = 1350000;
            qa.seeks = [];
            APLAndroid.seek = (ms, id) => {
                qa.seeks.push(ms);
                qa.time = ms;
                setTimeout(() => { __aplEvent('seeked', id); __aplEvent('time', ms); }, 10);
            };
            TV.osd.vod({title:'T', url:'https://test.invalid/m.mkv', id:'x', item:{id:'x', kind:'movie'}});
        });
        await page.waitForFunction(() => TV.player.position() === 1350, null, {timeout:5000});
        const cdp = await ctx.newCDPSession(page);
        async function touch(type, ratio) {
            const points = ratio == null ? [] : await page.evaluate(ratio => {
                const bar = document.querySelector('.osd__seek .bar').getBoundingClientRect();
                return [{x:bar.left + ratio * bar.width, y:bar.top + bar.height / 2}];
            }, ratio);
            await cdp.send('Input.dispatchTouchEvent', {type, touchPoints:points});
            await page.waitForTimeout(70);
        }
        await page.waitForTimeout(350);
        await touch('touchStart', 0.25);
        await touch('touchMove', 0.5);
        await touch('touchEnd');
        await check(page, 'drag to half', 0.5);
        await L.setPhone(page, 1733, 780);
        await check(page, 'rotate to landscape', 0.5);
        await touch('touchStart', 0.75);
        await touch('touchEnd');
        await check(page, 'tap forward', 0.75);
        await touch('touchStart', 0.75);
        await touch('touchMove', 0.3);
        await page.waitForTimeout(1600);
        await check(page, 'hold through playback tick', 0.3, '27:00');
        await touch('touchCancel');
        await check(page, 'cancel drag', 0.75);
        assert.equal(await page.evaluate(() => qa.seeks.length), 2);
        await page.evaluate(() => { qa.time = 4320000; __aplEvent('time', qa.time); });
        await page.waitForTimeout(1100);
        await check(page, 'playback after seeking', 0.8);
        await L.key(page, 'RIGHT');
        const remote = await page.evaluate(() => {
            const bar = document.querySelector('.osd__seek .bar');
            const dot = bar.querySelector('u').getBoundingClientRect();
            const bubble = bar.querySelector('.osd__bubble').getBoundingClientRect();
            return bubble.width > 0 && Math.abs(dot.left + dot.width / 2 - bubble.left - bubble.width / 2) < 1;
        });
        assert(remote, 'remote preview bubble stays centered on the seek dot');
        await L.key(page, 'BACKSPACE');
        await check(page, 'cancel remote preview', 0.8);
        await cdp.detach();
        await ctx.close();
    } finally { await L.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
