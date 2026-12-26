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
    await L.key(page, 'DOWN', 1, 800);
    const first = await idx();
    await L.key(page, 'DOWN', 1, 800);
    assert.equal(await idx(), first + 1, 'tap moves only one row');
    // Real remote taps usually last several frames. Release well before
    // the old 220ms handoff, even when the remote has sent repeats.
    for (const direction of ['DOWN', 'UP']) {
        const start = await idx();
        const tap = await page.evaluate(async name => {
            const key = TV.KEY[name];
            const info = document.querySelector('#v-home .wfocus');
            const previous = info.querySelector('.is-cur');
            __aplKey('keydown', key, false);
            await new Promise(done => setTimeout(done, 80));
            const kept = info.offsetHeight > 0 && previous.classList.contains('is-cur');
            __aplKey('keydown', key, true);
            await new Promise(done => setTimeout(done, 70));
            __aplKey('keyup', key, false);
            const current = info.querySelector('.is-cur');
            const duration = getComputedStyle(qa.home).transitionDuration;
            const opacity = el => Number(getComputedStyle(el).opacity);
            let mixed = false;
            await new Promise(done => {
                const t = performance.now();
                requestAnimationFrame(function sample(now) {
                    if (info.offsetHeight && opacity(previous) > 0 && opacity(current) > 0) mixed = true;
                    if (now - t >= 330) return done();
                    requestAnimationFrame(sample);
                });
            });
            return {kept, duration, mixed: mixed && previous !== current, final: [opacity(previous), opacity(current)]};
        }, direction);
        assert.deepEqual(tap, {kept: true, duration: '0.756s', mixed: true, final: [0, 1]},
            'a real tap keeps the shelf easing and crossfades the two titles without blanking');
        await page.waitForTimeout(360);
        assert.equal(await idx(), start + (direction === 'DOWN' ? 1 : -1), 'short press lands one row away');
    }
    async function hold(direction, duration) {
        return page.evaluate(async ({direction, duration}) => {
            const key = TV.KEY[direction], start = qa.idx();
            const info = document.querySelector('#v-home .wfocus');
            const original = info.querySelector('.is-cur');
            __aplKey('keydown', key, false);
            const repeat = setInterval(() => __aplKey('keydown', key, true), 72);
            const samples = [];
            await new Promise(done => {
                const t = performance.now();
                requestAnimationFrame(function sample(now) {
                    samples.push([qa.idx(), qa.y(), now - t, info.offsetHeight, original.classList.contains('is-cur')]);
                    if (now - t >= duration) return done();
                    requestAnimationFrame(sample);
                });
            });
            clearInterval(repeat);
            __aplKey('keyup', key, false);
            const stop = qa.idx();
            const fade = getComputedStyle(info.querySelector('.wfocus__stage')).animationName;
            await new Promise(done => setTimeout(done, 450));
            const row = qa.home.querySelector('.row.is-active');
            return {start, stop, end: qa.idx(), samples, fade,
                aligned: row && Math.round(row.getBoundingClientRect().top + parseFloat(getComputedStyle(row).paddingTop)),
                focus: qa.home.querySelectorAll('.is-active .card.is-focused').length};
        }, {direction, duration});
    }
    for (const direction of ['DOWN', 'UP']) {
        const d = direction === 'DOWN' ? 1 : -1;
        const r = await hold(direction, d === 1 ? 1650 : 920);
        // The first CSS frame can precede the start of the transition.
        const moving = r.samples.filter(p => p[2] > 40);
        const delta = moving.slice(1).map((p, i) => d * (moving[i][1] - p[1]));
        console.log(direction, r.start, r.stop, r.end, 'frames', delta.length, 'aligned', r.aligned);
        assert.ok((r.stop - r.start) * d >= 2);
        assert.equal(r.end, r.stop, 'release stops on the focused row');
        assert.equal(r.focus, 1);
        const early = r.samples.filter(p => p[2] < 400);
        assert.ok(early.length >= 3 && early.every(p => p[0] === -1 && p[4]),
            'no intermediate row focus or new synopsis on the first step of a hold');
        assert.ok(r.samples.every(p => p[2] < 250 || !p[3]), 'synopsis hidden during continuous motion');
        assert.equal(r.fade, 'fadeIn', 'synopsis fades back in on release');
        const synopsis = await page.evaluate(() => {
            const box = document.querySelector('#v-home .wfocus');
            const card = qa.home.querySelector('.is-active .card.is-focused');
            return [box.offsetHeight > 0, box.querySelector('.is-cur .wfocus__title').textContent, card._vodItem.title];
        });
        assert.deepEqual(synopsis, [true, synopsis[2], synopsis[2]], 'landed synopsis matches the focused card');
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
        // During a hold OK should select the card nearest the landing line.
        const rows = Array.from(qa.home.querySelectorAll('.row'));
        const distance = row => Math.abs(row.getBoundingClientRect().top + parseFloat(getComputedStyle(row).paddingTop) - 380);
        const nearest = rows.reduce((a,b) => distance(a) < distance(b) ? a : b);
        const id = nearest._strip.cards[nearest._strip.index]._vodItem.id;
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
