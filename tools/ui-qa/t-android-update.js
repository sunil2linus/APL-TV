// Android update selection and the phone's download / installer controls.
const assert = require('node:assert/strict');
const L = require('./lib');

async function test() {
    const {page, ctx} = await L.open('port');
    const tap = i => L.tapEl(page, '#alert.is-open .upd__btns .alert__btn', i);
    const state = (state, pct) => page.evaluate(st => __aplUpdateState(st), {state, pct});
    const check = (have, min, latest, published, off = false) => page.evaluate(async args => {
        const [have, min, latest, published, off] = args.map(n => typeof n === 'number' ? '1.5.0.' + n : n);
        TV_UPDATE.running = have;
        APLAndroid.version = () => have;
        const manifest = {version: latest, platforms: {android: {package: min, off}}};
        const release = {body: 'Aura TV ' + published + ' for Android',
            assets: [{name:'aura-tv-android.apk', state:'uploaded', size:9000000}]};
        window.fetch = async url => ({ok:true, text:async () =>
            JSON.stringify(url.includes('/releases/tags/') ? release : manifest)});
        await TV.updater.check(true);
        const info = TV.updater.available();
        return info && [info.kind, info.version];
    }, [have, min, latest, published, off]);

    await page.evaluate(() => {
        window.TV_UPDATE_RAW = '/fixture/';
        TV.setPref('autoUpdate', false);
        TV.setPref('packageVerified', '1.5.0.77');
        window.calls = [];
        APLAndroid.installApkUpdate = url => calls.push(url);
        APLAndroid.reopenApkInstaller = () => calls.push('reopen');
    });
    assert.equal(await check(75, 77, 78, 77), null, 'ignore a stale release and cached .77');
    assert.deepEqual(await check(75, 77, 78, 78), ['apk', '1.5.0.78']);
    assert.match(await page.locator('#alert .upd__ver').textContent(), /1\.5\.0\.75 → v1\.5\.0\.78/);
    await tap(0);
    await state('downloading', 42);
    await tap(0);
    await tap(1);
    await state('downloading', 75);
    await page.evaluate(() => TV.updater.promptUpdate(true));
    assert.equal(await page.locator('#alert .upd__pct').textContent(), '75%');
    await state('installing');
    await tap(0);
    await state('ready');
    assert.equal(await page.locator('#alert .upd__primary').textContent(), 'Open installer');
    await tap(0);
    assert.deepEqual(await page.evaluate(() => calls), [
        'https://github.com/sunil2linus/Aura-TV/releases/download/aura-tv-latest/aura-tv-android.apk', 'reopen'
    ], 'one download and one local retry');
    await state('ready');
    await tap(1);
    assert.equal(await check(78, 77, 78, 78), null, 'no follow-up prompt');
    assert.deepEqual(await check(77, 77, 78, 78), ['ota', '1.5.0.78']);
    await tap(1);
    assert.deepEqual(await check(75, 79, 79, 79, true), ['apk', '1.5.0.79'], 'APK still offered with OTA off');

    // Restarted after the download: the kept file opens the installer, an older one is downloaded again
    for (const [have, label, call] of [['1.5.0.79', 'Open installer', 'reopen'], ['1.5.0.78', 'Update', 'download'], ['', 'Update', 'download']]) {
        await page.reload();
        await page.waitForFunction(() => window.TV && TV.updater && TV.$('alert'));
        await page.evaluate(have => {
            window.TV_UPDATE_RAW = '/fixture/';
            TV.setPref('autoUpdate', false);
            window.calls = [];
            APLAndroid.installApkUpdate = () => calls.push('download');
            APLAndroid.reopenApkInstaller = () => calls.push('reopen');
            APLAndroid.readyApkVersion = () => have;
        }, have);
        assert.deepEqual(await check(75, 79, 79, 79), ['apk', '1.5.0.79']);
        assert.equal(await page.locator('#alert .upd__primary').textContent(), label, 'kept file ' + have);
        await page.waitForTimeout(400);          // taps just after the dialog opens are ignored (touch.js)
        await tap(0);
        assert.deepEqual(await page.evaluate(() => calls), [call]);
    }
    await ctx.close();
    console.log('Android direct updates, progress, repeated taps and installer retry passed');
}

test().catch(error => { console.error(error); process.exitCode = 1; }).finally(L.close);
