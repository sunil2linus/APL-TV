// Exercise the real Home row, tab bar and remote. Drive one timer tick per assertion.
const assert = require('node:assert/strict');
const L = require('./lib');

async function run(dev, ios = false, episodes = false) {
    const { page, ctx } = await L.open(dev, {ios});
    await page.evaluate(episodes => {
        const start = window.setInterval;
        window.setInterval = (fn, ms, ...args) => {
            if (!String(fn).includes('heroIndex')) return start(fn, ms, ...args);
            qa.tick = fn;
            qa.interval = ms;
            return start(fn, 600000);
        };
        const movies = qa.catalog.movies.items;
        TV.data.continueWatching = () => movies.slice(0, 8).map((item, i) =>
            ({item, resume:{pos:100+i, dur:500}}));
        TV.detail.play = (item, pos) => { qa.played = [item.id, pos]; };
        TV.taste.hero = rows => {
            if (episodes) rows.find(row => row.title === 'New Episodes').items =
                [{item:qa.catalog.series.items[0], newEp:{season:1, episode:2}}];
            return movies.slice(10, 13).map(item => ({...item, backdrop:item.poster}));
        };
        TV.views.home.tasteChanged();
        TV.shell.go('home', false);
        TV.shell.refreshView();
    }, episodes);
    await page.waitForFunction(() => qa.tick && document.querySelector('#v-home .card--wide'), null, {timeout:5000});
    assert.equal(await page.evaluate(() => qa.interval), 10000);
    const tick = () => page.evaluate(() => {
        qa.tick();
        const hero = document.querySelector('#v-home .hero');
        return [hero.querySelector('.hero__title').textContent,
            [...hero.querySelectorAll('.hero__dots i')].findIndex(e => e.classList.contains('is-on')),
            hero.querySelectorAll('.is-focused').length, getComputedStyle(hero).opacity];
    });
    assert.deepEqual(await tick(), ['Harbor movie 11', 1, 0, '1']);
    assert.equal(await page.evaluate(() => TV.shell.focusOn()), 'tabs');
    if (dev === 'tv') {
        assert.equal(await page.locator('#tabs [data-tab-id="home"].is-focused').count(), 1);
        await L.key(page, 'DOWN');
        await L.key(page, 'RIGHT');
        assert.deepEqual(await tick(), ['Harbor movie 12', 2, 1, '1']);
        assert.equal(await page.locator('#v-home .hero__btns .btn.is-focused').textContent(), 'More Info');
        await L.key(page, 'DOWN', episodes ? 2 : 1, 900);
        await L.key(page, 'RIGHT', 1, 850);
        assert.deepEqual(await tick(), ['Harbor movie 10', 0, 0, '1']);
        const card = page.locator('#v-home .card--wide.is-focused');
        assert.equal(await card.evaluate(c => c._vodItem.item.id), 'fx|movie1');
        const box = await card.boundingBox();
        assert.ok(box.y > 0 && box.y + box.height <= 1080, JSON.stringify(box));
        assert.equal(await page.locator('#v-home .wfocus:visible').count(), 0);
        await L.key(page, 'ENTER');
        assert.deepEqual(await page.evaluate(() => qa.played), ['fx|movie1', 101]);
        if (process.env.HOME_SHOTS) await page.screenshot({path:process.env.HOME_SHOTS+'/resuming-'+episodes+'.png'});
        if (episodes) {
            await L.key(page, 'UP', 1, 850);
            assert.equal(await page.locator('#v-home .row:first-child .card.is-focused:visible').count(), 1);
        }
        await L.key(page, 'UP', 1, 850);
        assert.equal(await page.locator('#v-home .hero__btns .btn.is-focused').textContent(), 'More Info');
        await page.evaluate(() => TV.pushNav(new TV.Nav({})));
        assert.deepEqual(await tick(), ['Harbor movie 10', 0, 1, '1'], 'paused behind an overlay');
    } else {
        const box = await page.locator('#v-home .card--wide').first().boundingBox();
        await L.drag(page, box.x + box.width * 0.9, box.y + box.height / 2, -300, 0);
        await page.waitForTimeout(1000);
        assert.deepEqual(await tick(), ['Harbor movie 12', 2, 0, '1']);
        assert.equal(await page.locator('#v-home .wfocus:visible').count(), 0);
        assert.equal(await page.locator('#v-home .home').evaluate(el => el._touchScrollY), 0);
        assert.ok(await page.locator('#v-home .row:first-child').evaluate(el => el._strip.index > 0));
    }
    assert.deepEqual(await page.evaluate(() => qa.errors), []);
    console.log('Home and Continue Watching rotation passed', dev, ios ? 'iOS' : 'Android', episodes ? 'with New Episodes' : '');
    await ctx.close();
}

(async () => { await run('tv'); await run('tv', false, true); await run('port'); await run('port', true); })()
    .catch(e => { console.error(e); process.exitCode = 1; }).finally(L.close);
