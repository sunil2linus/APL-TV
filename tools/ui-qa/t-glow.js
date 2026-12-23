// The focused cover's glow: a small picture made once, never a live blur (1.5.0.65 redrew one on every frame of a slide).
const assert = require('node:assert/strict');
const L = require('./lib');

(async () => {
    const { page, ctx } = await L.open('tv');
    await L.mountHome(page, { extraRows: 3 });
    await page.evaluate(() => TV.shell.toView());
    for (let i = 0; i < 4 && !await page.evaluate(() => !!document.querySelector('.row .card.is-focused')); i++) await L.key(page, 'DOWN', 1, 500);
    await page.waitForTimeout(1200);
    const state = () => page.evaluate(() => {
        const all = Array.from(document.querySelectorAll('.card__glow'));
        const c = (document.querySelector('.wgrid') || document).querySelector('.card.is-focused');
        const g = c && c.querySelector('.card__glow'), a = c && c.querySelector('.card__art');
        const box = e => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; };
        let px = null;
        if (g) { const x = g.getContext('2d'); px = [x.getImageData(g.width >> 1, g.height >> 1, 1, 1).data[3], x.getImageData(0, 0, 1, 1).data[3]]; }
        return { n: all.length, lit: all.filter(e => +getComputedStyle(e).opacity > 0.01).length, on: g ? +getComputedStyle(g).opacity : 0,
            src: g && g._src === c.querySelector('.card__img').src, px, reach: g && box(g).map((v, i) => Math.round((i < 2 ? -1 : 1) * (v - box(a)[i]))),
            blur: c ? ['::before', '::after'].map(p => getComputedStyle(c, p).filter).concat(g ? getComputedStyle(g).filter : []).filter(f => /blur/.test(f)).length : 0 };
    });
    const check = (s, what) => {
        assert.ok(s.on > 0.7 && s.lit === 1, what + ' ' + JSON.stringify(s));
        assert.equal(s.src, true, what + ': made from the cover shown');
        assert.ok(s.px[0] > 250 && s.px[1] === 0, what + ': solid behind the cover, gone at its edge ' + s.px);
        assert.ok(s.reach.every(r => r > 38 && r < 56), what + ': same reach on every side ' + s.reach);
        assert.equal(s.blur, 0, what + ': no live blur');
        assert.ok(s.n <= 4, what + ': at most four canvases');
    };
    check(await state(), 'first cover');
    for (let i = 0; i < 6; i++) { await L.key(page, 'RIGHT', 1, 900); check(await state(), 'right ' + i); }
    await L.key(page, 'DOWN', 1, 1200);
    check(await state(), 'next row');
    // a cover that gives its picture back gives its glow back too
    assert.equal(await page.evaluate(() => { const c = document.querySelector('.card.is-focused'); TV.card.release(c); return !!c.querySelector('.card__glow'); }), false);
    // See All
    assert.ok(await L.openSeeAll(page));
    await L.key(page, 'DOWN', 1, 1200);
    check(await state(), 'See All');
    // animations off, then Light Mode: none shown, and Light Mode makes none
    assert.equal(await page.evaluate(() => { document.body.classList.add('reduce-motion'); const d = getComputedStyle(document.querySelector('.is-focused .card__glow')).display; document.body.classList.remove('reduce-motion'); return d; }), 'none');
    await page.evaluate(() => { document.querySelectorAll('.card__glow').forEach(e => e.remove()); TV.SMALL = true; document.body.classList.add('is-light'); });
    await L.key(page, 'RIGHT', 2, 500);
    assert.equal((await state()).n, 0, 'Light Mode');
    assert.deepEqual(await page.evaluate(() => qa.errors), []);
    await ctx.close();
    console.log('OK glow on Home, See All, release, animations off and Light Mode');
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(L.close);
