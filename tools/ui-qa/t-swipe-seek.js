// VLC-style velocity-sensitive & chained horizontal swipe-to-seek, minimal seek-only HUD, and strict brightness/volume isolation.
const assert = require('node:assert/strict');
const L = require('./lib');

async function swipe(page, x0, y0, dx, dy, steps, stepMs, holdBeforeEnd = 0) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
    for (let i = 1; i <= steps; i++) {
        await page.waitForTimeout(stepMs);
        await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchMove',
            touchPoints: [{ x: x0 + (dx * i) / steps, y: y0 + (dy * i) / steps }]
        });
    }
    if (holdBeforeEnd) await page.waitForTimeout(holdBeforeEnd);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
}

async function run(dev) {
    const { page, ctx } = await L.open(dev);
    await page.evaluate(() => {
        qa.seeks = [];
        qa.brightCalls = 0;
        qa.volCalls = 0;
        qa.time = 600000; // start at 10:00 of a 90:00 (5400s) video
        const origSeekTo = TV.player.seekTo;
        TV.player.seekTo = (sec, ok, fail) => {
            qa.seeks.push(Math.round(sec));
            qa.time = Math.round(sec * 1000);
            if (window.__aplEvent) window.__aplEvent('time', qa.time);
            return origSeekTo(sec, ok, fail);
        };
        const base = window.APLAndroid;
        window.APLAndroid = new Proxy(base, {
            get(target, prop) {
                if (prop === 'setBrightness') return () => { qa.brightCalls++; };
                if (prop === 'setVolume') return () => { qa.volCalls++; };
                return target[prop];
            }
        });
        TV.osd.vod({ title: 'Swipe Demo', url: 'https://test.invalid/movie.mkv', id: 'sw1', item: { id: 'sw1', kind: 'movie' } });
    });
    await page.waitForFunction(() => TV.player.state() === 'PLAYING', null, { timeout: 5000 });
    await page.waitForFunction(() => !document.getElementById('osd').classList.contains('is-shown'), null, { timeout: 8000 });

    const { width, height } = page.viewportSize();

    // 1. Slow horizontal swipe (~40% width over ~2.2s): fine control (~10-35s), minimal seek-only HUD, zero brightness/volume triggers
    const cdpSlow = await page.context().newCDPSession(page);
    await cdpSlow.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: width * 0.25, y: height * 0.5 }] });
    for (let i = 1; i <= 14; i++) {
        await page.waitForTimeout(160);
        await cdpSlow.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: width * 0.25 + (width * 0.40 * i) / 14, y: height * 0.5 + 8 }] });
    }
    const hudDuringSwipe = await page.evaluate(() => {
        const osd = document.getElementById('osd');
        const vis = sel => {
            const el = osd.querySelector(sel);
            return el ? getComputedStyle(el).visibility : '';
        };
        return {
            swipeClass: osd.classList.contains('is-swipe-seeking'),
            shown: osd.classList.contains('is-shown'),
            topVis: vis('.pv__top'),
            tabsVis: vis('.pv__tabs'),
            clockVis: vis('.osd__clock'),
            seekVis: vis('.osd__seek'),
            bubbleText: (osd.querySelector('.osd__bubble span') || {}).textContent || '',
            deltaText: (osd.querySelector('.osd__bubble small') || {}).textContent || ''
        };
    });
    assert.equal(hudDuringSwipe.swipeClass, true, dev + ': is-swipe-seeking active');
    assert.equal(hudDuringSwipe.shown, true, dev + ': seekbar shown');
    assert.equal(hudDuringSwipe.topVis, 'hidden', dev + ': title & icons hidden while swipe-seeking');
    assert.equal(hudDuringSwipe.tabsVis, 'hidden', dev + ': tabs hidden while swipe-seeking');
    assert.equal(hudDuringSwipe.clockVis, 'hidden', dev + ': clock hidden while swipe-seeking');
    assert.equal(hudDuringSwipe.seekVis, 'visible', dev + ': seekbar visible');
    assert.ok(hudDuringSwipe.bubbleText.length > 0 && hudDuringSwipe.deltaText.startsWith('+'), dev + ': target time and delta shown');

    await cdpSlow.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdpSlow.detach();
    await page.waitForTimeout(700);
    const afterSlow = await page.evaluate(() => ({ seeks: qa.seeks.slice(), bright: qa.brightCalls, vol: qa.volCalls, shown: document.getElementById('osd').classList.contains('is-shown') }));
    assert.equal(afterSlow.seeks.length, 1, dev + ': slow swipe commits one seek');
    const slowDelta = afterSlow.seeks[0] - 600;
    assert.ok(slowDelta >= 8 && slowDelta <= 65, dev + ': slow swipe fine delta expected 8-65s, got ' + slowDelta + 's');
    assert.equal(afterSlow.bright, 0, dev + ': slow horizontal swipe never changes brightness');
    assert.equal(afterSlow.vol, 0, dev + ': slow horizontal swipe never changes volume');
    assert.equal(afterSlow.shown, false, dev + ': seekbar hides again after commit');

    // 2. Fast horizontal swipe (~55% width in ~180ms): larger jump (2-10 min), zero brightness/volume
    const baseBeforeFast = afterSlow.seeks[0];
    await swipe(page, width * 0.2, height * 0.5, width * 0.55, 10, 6, 30);
    await page.waitForTimeout(950);
    const afterFast = await page.evaluate(() => ({ seeks: qa.seeks.slice(), bright: qa.brightCalls, vol: qa.volCalls }));
    assert.equal(afterFast.seeks.length, 2, dev + ': fast swipe commits one seek');
    const fastDelta = afterFast.seeks[1] - baseBeforeFast;
    assert.ok(fastDelta > slowDelta * 3 && fastDelta >= 120, dev + ': fast swipe jumps much further than slow (' + fastDelta + 's vs ' + slowDelta + 's)');
    assert.equal(afterFast.bright, 0, dev + ': fast swipe never changes brightness');
    assert.equal(afterFast.vol, 0, dev + ': fast swipe never changes volume');

    // 3. Chained fast swipes (3 rapid flicks right within commit window): single seek commit & larger jump than 3x single
    const baseBeforeChain = afterFast.seeks[1];
    await swipe(page, width * 0.2, height * 0.5, width * 0.5, 0, 5, 25);
    await page.waitForTimeout(120);
    await swipe(page, width * 0.2, height * 0.5, width * 0.5, 0, 5, 25);
    await page.waitForTimeout(120);
    await swipe(page, width * 0.2, height * 0.5, width * 0.5, 0, 5, 25);
    await page.waitForTimeout(950);
    const afterChain = await page.evaluate(() => ({ seeks: qa.seeks.slice(), bright: qa.brightCalls, vol: qa.volCalls }));
    assert.equal(afterChain.seeks.length, 3, dev + ': 3 chained swipes commit as ONE seek');
    const chainDelta = afterChain.seeks[2] - baseBeforeChain;
    assert.ok(chainDelta > fastDelta * 2.5, dev + ': chained swipes accelerate (' + chainDelta + 's vs single ' + fastDelta + 's)');
    assert.equal(afterChain.bright, 0);
    assert.equal(afterChain.vol, 0);

    // 4. Diagonal 45-degree swipe on left side: must NOT trigger brightness or volume
    await swipe(page, width * 0.18, height * 0.5, 90, -90, 6, 25);
    await page.waitForTimeout(250);
    assert.deepEqual(await page.evaluate(() => [qa.brightCalls, qa.volCalls]), [0, 0], dev + ': 45-degree diagonal never triggers brightness/volume');

    // 5. Center vertical swipe: must NOT trigger brightness or volume
    await swipe(page, width * 0.5, height * 0.6, 0, -140, 8, 25);
    await page.waitForTimeout(250);
    assert.deepEqual(await page.evaluate(() => [qa.brightCalls, qa.volCalls]), [0, 0], dev + ': center vertical swipe never triggers brightness/volume');

    // 6. Intentional vertical swipes on outer left (brightness) & outer right (volume) still work cleanly
    await swipe(page, width * 0.15, height * 0.6, 0, -140, 8, 25);
    await swipe(page, width * 0.85, height * 0.6, 0, -140, 8, 25);
    await page.waitForTimeout(250);
    const afterVlc = await page.evaluate(() => [qa.brightCalls, qa.volCalls]);
    assert.ok(afterVlc[0] > 0 && afterVlc[1] > 0, dev + ': outer vertical swipes adjust brightness & volume');

    // 7. Rapid double-tap on left/right no longer triggers double-tap seek
    const seeksBeforeTap = await page.evaluate(() => qa.seeks.length);
    await page.touchscreen.tap(width * 0.85, height * 0.4);
    await page.waitForTimeout(120);
    await page.touchscreen.tap(width * 0.85, height * 0.4);
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => qa.seeks.length), seeksBeforeTap, dev + ': double-tap seek removed');

    await page.evaluate(() => TV.osd.close());
    assert.deepEqual(await page.evaluate(() => qa.errors), [], dev + ': no page errors');
    console.log('PASS VLC swipe-seek & axis lock', dev, { slowDelta, fastDelta, chainDelta });
    await ctx.close();
}

(async () => {
    for (const dev of ['port', 'land']) await run(dev);
})().catch(e => { console.error('FAIL', e); process.exitCode = 1; }).finally(L.close);
