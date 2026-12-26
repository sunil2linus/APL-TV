// Press-and-hold during mobile playback opens the player menu (including experimental SDR controls & Stream Info).
const assert = require('node:assert/strict');
const L = require('./lib');

async function holdPicture(page, holdMs = 750) {
    const { width, height } = page.viewportSize();
    const x = width / 2, y = height * 0.4;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await page.waitForTimeout(holdMs);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    await page.waitForTimeout(350);
}

async function run(dev) {
    const { page, ctx } = await L.open(dev);
    await page.evaluate(() => {
        qa.toneCalls = [];
        qa.brightCalls = 0;
        qa.volCalls = 0;
        const base = window.APLAndroid;
        window.APLAndroid = new Proxy(base, {
            get(target, prop) {
                if (prop === 'supportsExoSdr') return () => true;
                if (prop === 'toneSession') return () => 7;
                if (prop === 'adjustTone') return (id, vals) => { qa.toneCalls.push({ id, vals }); return true; };
                if (prop === 'setBrightness') return () => { qa.brightCalls++; };
                if (prop === 'setVolume') return () => { qa.volCalls++; };
                return target[prop];
            }
        });
        TV.setPref('vodPlayer', 'exo_sdr');
        TV.osd.vod({ title: 'HDR Demo', url: 'https://test.invalid/hdr.mkv', id: 'hdr1', item: { id: 'hdr1', kind: 'movie' } });
    });
    await page.waitForFunction(() => TV.player.state() === 'PLAYING', null, { timeout: 5000 });
    await page.waitForFunction(() => !document.getElementById('osd').classList.contains('is-shown'), null, { timeout: 8000 });

    // 1. Short tap shows controls only, never the press-and-hold menu.
    const { width, height } = page.viewportSize();
    await page.touchscreen.tap(width / 2, height * 0.4);
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => document.getElementById('menu').classList.contains('is-open')), false, dev + ': short tap does not open menu');
    await page.waitForFunction(() => !document.getElementById('osd').classList.contains('is-shown'), null, { timeout: 8000 });

    // 2. Vertical brightness swipe cancels long press and does not open the menu.
    await L.drag(page, width * 0.2, height * 0.5, 0, -140, 12, 50);
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => document.getElementById('menu').classList.contains('is-open')), false, dev + ': brightness swipe does not open menu');

    // 3. Long press (~900ms, held past the 500ms trigger) opens vodMenu and stays open after release.
    await holdPicture(page, 900);
    assert.equal(await page.evaluate(() => document.getElementById('menu').classList.contains('is-open')), true, dev + ': long press opens VOD menu');
    const labels = await page.evaluate(() => [...document.querySelectorAll('#menu .menu__item .menu__label')].map(el => el.textContent.trim()));
    assert.ok(labels.includes('Adjust SDR picture'), dev + ': menu includes Adjust SDR picture');
    assert.ok(labels.includes('Stream Info'), dev + ': menu includes Stream Info');

    // 3b. Scrolling inside an open menu (e.g. Versions / hold menu) must never trigger brightness or volume gestures.
    const countsBefore = await page.evaluate(() => [qa.brightCalls, qa.volCalls]);
    const panelBox = await page.locator('#menu .menu__panel').boundingBox();
    await L.drag(page, panelBox.x + panelBox.width * 0.25, panelBox.y + panelBox.height * 0.6, 0, -120, 8, 20);
    await L.drag(page, panelBox.x + panelBox.width * 0.75, panelBox.y + panelBox.height * 0.6, 0, -120, 8, 20);
    await page.waitForTimeout(200);
    assert.deepEqual(await page.evaluate(() => [qa.brightCalls, qa.volCalls]), countsBefore, dev + ': menu scroll never triggers brightness/volume');
    assert.equal(await page.evaluate(() => !!(document.querySelector('.vlc__hud.is-on'))), false, dev + ': no brightness/volume HUD over menu');

    // 4. Tap "Adjust SDR picture" -> live tone overlay opens and responds to touch arrows.
    await L.tapEl(page, '#menu .menu__item', labels.indexOf('Adjust SDR picture'));
    assert.ok(await page.locator('.osd__pop.is-on.is-tone').isVisible(), dev + ': SDR tone panel opens from hold menu');
    await L.tapEl(page, '.osd__pop.is-tone .tone-step[data-step="1"]', 0);
    assert.ok(await page.evaluate(() => qa.toneCalls.length >= 1), dev + ': tone adjustment applies via touch');
    await L.key(page, 'RETURN');
    await page.waitForTimeout(250);

    // 5. Long press again -> tap "Stream Info" -> experimental player switch is accessible.
    await holdPicture(page, 700);
    assert.equal(await page.evaluate(() => document.getElementById('menu').classList.contains('is-open')), true, dev + ': second long press opens VOD menu');
    await L.tapEl(page, '#menu .menu__item', labels.indexOf('Stream Info'));
    assert.ok(await page.locator('.osd__pop.is-on.is-info').isVisible(), dev + ': Stream Info opens from hold menu');
    const infoFirst = await page.evaluate(() => {
        const el = document.querySelector('.osd__pop.is-info .osd__popitem .osd__poptxt b');
        return el ? el.textContent.trim() : '';
    });
    assert.match(infoFirst, /ExoPlayer/, dev + ': Stream Info includes ExoPlayer engine switcher');
    await page.evaluate(() => TV.osd.close());

    // 6. Live TV playback: long press opens liveMenu.
    await page.evaluate(() => {
        const c = qa.catalog.live.chans;
        TV.osd.live(c[0], c.slice(0, 5), () => {}, () => {});
    });
    await page.waitForTimeout(400);
    await holdPicture(page, 750);
    assert.equal(await page.evaluate(() => document.getElementById('menu').classList.contains('is-open')), true, dev + ': long press opens Live TV menu');
    await L.key(page, 'RETURN');
    await page.evaluate(() => TV.osd.close());

    assert.deepEqual(await page.evaluate(() => qa.errors), [], dev + ': no page errors');
    console.log('PASS mobile player press-and-hold menu', dev);
    await ctx.close();
}

(async () => {
    for (const dev of ['port', 'land']) await run(dev);
})().catch(e => { console.error('FAIL', e); process.exitCode = 1; }).finally(L.close);
