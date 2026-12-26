// Test the real settings row, persistence and Android bridge without a device.
const assert = require('node:assert/strict');
const L = require('./lib');

(async () => {
    for (const device of ['port', 'land', 'tv', 'ios']) {
        const {page, ctx} = await L.open(device === 'ios' ? 'port' : device, {ios: device === 'ios'});
        const supported = device === 'port' || device === 'land';
        assert.equal(await page.evaluate(() => qa.pipEnabled), supported ? true : undefined);
        await page.evaluate(() => TV.shell.go('settings', true));
        const category = page.locator('#v-settings .set2__cat').filter({hasText: 'Playback & Video'});
        await category.evaluate(el => el._catRun());
        const row = page.locator('#v-settings .srow').filter({hasText: 'Picture-in-Picture'});
        assert.equal(await row.count(), supported ? 1 : 0, device);
        if (supported) {
            for (const on of [false, true]) {
                await row.tap();
                await page.waitForFunction(on => qa.pipEnabled === on, on, {timeout: 3000});
                const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('apltv.prefs')).autoPip);
                assert.equal(saved, on, device + ' saved setting');
            }
            await page.evaluate(() => {
                TV.shell.go('live', true);
                TV.pip._onChange(true);
            });
            assert.equal(await page.evaluate(() => TV.pip.active()), true);
            await page.evaluate(() => {
                TV.pip._onChange(false);
                const c = qa.catalog.live.chans;
                TV.osd.live(c[0], c.slice(0,5), () => {}, () => {});
            });
            assert.equal(await page.locator('#osd [aria-label="Picture-in-Picture"]').count(), 0);
            await page.evaluate(() => { TV.pip._onChange(true); });
            assert.equal(await page.locator('.osd__bar').isVisible(), false);
            await page.evaluate(() => { TV.pip._onChange(false); TV.osd.close(); });
        }
        assert.deepEqual(await page.evaluate(() => qa.errors), []);
        console.log('PASS automatic PiP settings', device);
        await ctx.close();
    }
})().catch(error => {console.error(error); process.exitCode = 1;}).finally(L.close);
