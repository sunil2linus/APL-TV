// Real Home shelves, synthetic Android remote, no external requests.
const assert = require('node:assert/strict');
const L = require('./lib');

(async () => {
    const { page, ctx } = await L.open('tv');
    const logo = await page.evaluate(async () => {
        const el = document.querySelector('.boot__logo');
        el.style.animation = 'none';
        void el.offsetWidth;
        el.style.animation = '';
        const a = el.getAnimations()[0];
        a.pause();
        return [0, 0.25, 0.6, 1].map(t => {
            a.currentTime = a.effect.getTiming().duration * t;
            const b = el.getBoundingClientRect();
            return [b.width, b.height, b.x, b.y];
        });
    });
    assert.ok(logo[0][0] > 100);
    logo.forEach(box => assert.deepEqual(box, logo[0]));
    await L.mountHome(page, {extraRows: 15, hero: true});
    await page.evaluate(() => {
        TV.shell.toView();
        qa.home = document.querySelector('#v-home .home');
        qa.idx = () => Array.from(qa.home.querySelectorAll('.row')).findIndex(row => row.classList.contains('is-active'));
        qa.y = () => new DOMMatrixReadOnly(getComputedStyle(qa.home).transform).m42;
    });
    const idx = () => page.evaluate(() => qa.idx());
    await L.key(page, 'DOWN', 1, 500);
    const first = await idx();
    await L.key(page, 'DOWN', 1, 500);
    assert.equal(await idx(), first + 1, 'tap moves only one row');
    async function hold(direction, duration) {
        return page.evaluate(async ({direction, duration}) => {
            const key = TV.KEY[direction], start = qa.idx();
            __aplKey('keydown', key, false);
            const repeat = setInterval(() => __aplKey('keydown', key, true), 72);
            const samples = [];
            await new Promise(done => {
                const t = performance.now();
                requestAnimationFrame(function sample(now) {
                    if (now - t > 410) samples.push([qa.idx(), qa.y()]);
                    if (now - t >= duration) return done();
                    requestAnimationFrame(sample);
                });
            });
            clearInterval(repeat);
            __aplKey('keyup', key, false);
            const stop = qa.idx();
            await new Promise(done => setTimeout(done, 450));
            const row = qa.home.querySelector('.row.is-active');
            return {start, stop, end: qa.idx(), samples,
                aligned: row && Math.round(row.getBoundingClientRect().top + parseFloat(getComputedStyle(row).paddingTop)),
                focus: qa.home.querySelectorAll('.is-active .card.is-focused').length};
        }, {direction, duration});
    }
    for (const direction of ['DOWN', 'UP']) {
        const d = direction === 'DOWN' ? 1 : -1;
        const r = await hold(direction, d === 1 ? 1650 : 920);
        const delta = r.samples.slice(1).map((p, i) => d * (r.samples[i][1] - p[1]));
        console.log(direction, r.start, r.stop, r.end, 'frames', delta.length, 'aligned', r.aligned);
        assert.ok((r.stop - r.start) * d >= 2);
        assert.equal(r.end, r.stop, 'release stops on the focused row');
        assert.equal(r.focus, 1);
        assert.ok(Math.abs(r.aligned - 380) <= 1, r.aligned);
        assert.ok(delta.length > 5 && delta.every(x => x > 0), JSON.stringify(delta));
    }
    const beforeHold = await idx();
    await page.evaluate(() => {
        TV.detail.open = it => { qa.opened = it.id; };
        __aplKey('keydown', 40, false);
    });
    await page.waitForTimeout(750);
    const selected = await page.evaluate(() => {
        const id = qa.home.querySelector('.is-active .card.is-focused')._vodItem.id;
        __aplKey('keydown', 13, false);
        __aplKey('keyup', 13, false);
        __aplKey('keyup', 40, false);
        return [id, qa.idx()];
    });
    await page.waitForTimeout(350);
    assert.ok(selected[1] > beforeHold);
    assert.deepEqual(await page.evaluate(() => [qa.opened, qa.idx()]), selected, 'OK during a hold opens the focused title');
    await page.evaluate(() => __aplKey('keydown', 40, false));
    await page.waitForTimeout(600);
    await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', {configurable:true, value:true});
        document.dispatchEvent(new Event('visibilitychange'));
        const now = Date.now();
        Date.now = () => now + 18 * 3600000;
        delete document.hidden;
        document.dispatchEvent(new Event('visibilitychange'));
    });
    const wake = await page.evaluate(() => [TV.wakeDelay(), TV.wokeAt === TV.keyAt, qa.idx()]);
    assert.deepEqual(wake.slice(0,2), [5000, true]);
    await page.waitForTimeout(450);
    assert.equal(await idx(), wake[2], 'no movement after losing the release in standby');
    const gaps = await page.evaluate(() => {
        const now = Date.now();
        Date.now = () => now + 6000;
        const after = TV.wakeDelay();
        Date.now = () => now + 18 * 3600000;
        return [after, TV.wakeDelay()];
    });
    assert.deepEqual(gaps, [0, 5000], 'resume even when visibilitychange was skipped');
    await L.key(page, 'UP', 1, 450);
    assert.equal(await idx(), wake[2] - 1, 'first key after wake is responsive');
    await page.evaluate(() => {
        document.body.classList.add('reduce-motion');
        __aplKey('keydown', 38, false);
    });
    await page.waitForTimeout(750);
    await page.evaluate(() => __aplKey('keyup', 38, false));
    assert.equal(await idx(), wake[2] - 2, 'reduced motion skips continuous animation');
    assert.deepEqual(await page.evaluate(() => qa.errors), []);
    await ctx.close();
    console.log('OK logo, taps, continuous holds, release, standby and timer gap');
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(L.close);
