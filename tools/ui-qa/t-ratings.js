// The IMDb badge on every cover that has a rating (1.5.0.93 showed it only for titles whose TMDB page was already in
// memory), asked for with little: no TMDB page per cover, nothing while the remote moves, nothing twice.
const assert = require('node:assert/strict');
const L = require('./lib');

(async () => {
    const { page, ctx } = await L.open('tv');
    await page.evaluate(() => {
        window.net = { urls: [], helper: [], moving: 0 };
        TV.meta.setKey('offline');
        const fetchJSON = TV.fetchJSON;
        TV.fetchJSON = (u, o) => {
            if (!/themoviedb|cinemeta/.test(u)) return fetchJSON(u, o);
            net.urls.push(u);
            if (/external_ids\?/.test(u) && Date.now() - TV.keyAt < 1000) net.moving++;       // the rating lane's own
            let m = /\/(movie|tv)\/(\d+)\/external_ids/.exec(u);
            if (m) return Promise.resolve({ imdb_id: +m[2] % 10 === 9 ? '' : 'tt' + (1000000 + +m[2]) });
            if (/cinemeta.*\/meta\//.test(u)) return Promise.resolve({ meta: { imdbRating: '6.6' } });
            if (/\/search\/movie/.test(u)) return Promise.resolve({ results: [{ id: 777, title: 'Playlist Film', release_date: '2024-01-01', original_language: 'en' }] });
            if (/\/movie\/777\?/.test(u)) return Promise.resolve({ id: 777, title: 'Playlist Film', release_date: '2024-01-01', original_language: 'en', imdb_id: 'tt1000777' });
            return Promise.resolve({ results: [] });
        };
        // the daily file: titles ending in 8 have no rating yet
        TV.helper.imdb = ids => { net.helper.push(ids); const o = {}; ids.forEach(i => { if (+i.slice(2) % 10 !== 8) o[i] = 5 + (+i.slice(2) % 40) / 10; }); return Promise.resolve(o); };
    });
    await L.mountHome(page);
    // the Home's rows as the TMDB feeds make them, with a picture and a year
    await page.evaluate(() => {
        const dress = b => (x, i) => Object.assign({}, x, { id: 'v' + b + '_' + i, tmdb: String(b + i), virtual: true, _ref: { id: b + i } });
        qaRows[0].all = qaRows[0].all.map(dress(100)); qaRows[0].items = qaRows[0].items.map(dress(100)); qaRows[1].items = qaRows[1].items.map(dress(300));
        qaRows[1].items[1] = { id: 'pl1', name: 'Playlist Film (2024)', title: 'Playlist Film', kind: 'movie', year: 2024, poster: '/icon.png?pl' };
        qaRows[1].items[2] = { id: 'st1', name: 'Linked', title: 'Linked', kind: 'movie', sid: 'tt5000001', year: 2024, poster: '/icon.png?st' };
        qaRows.push({ title: 'Continue', kind: 'wide', items: [qaRows[0].items[3]].map(x => Object.assign({}, x, { id: 'w3' })), make: x => TV.card.wide(x, { sub: '12 min left', progress: 0.4 }) });
        qaView.changed();
    });
    const row = n => page.evaluate(n => [...document.querySelectorAll('#v-home .row')][n]._strip.cards.map(c => { const b = c.querySelector('.card__rate .imdb span'); return b ? b.textContent : ''; }).slice(0, qaRows[n].items.length), n);
    await page.waitForTimeout(6000);
    const want = await page.evaluate(() => qaRows.map(r => r.items.map(x => {
        const id = x.id === 'pl1' ? 777 : x.id === 'st1' ? 4000001 : +x.tmdb, d = id % 10;
        return d === 9 || d === 8 ? '' : (5 + ((1000000 + id) % 40) / 10).toFixed(1);
    })));
    assert.deepEqual(await row(0), want[0], 'first row');
    assert.deepEqual(await row(1), want[1], 'second row, with a playlist title and a Stremio one');
    assert.deepEqual(await row(2), want[2], 'wide card');
    const net = await page.evaluate(() => net);
    assert.ok(net.helper.length <= 3, 'ratings asked together: ' + net.helper.length);
    const pages = net.urls.filter(u => /append_to_response/.test(u) && !/\/777\?/.test(u)).length;
    assert.ok(pages <= 4, 'no TMDB page per cover, only the banner and the selected title: ' + pages);
    assert.equal(new Set(net.urls).size, net.urls.length, 'nothing asked twice');
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    // drawn again: at once, from what is kept
    const again = await page.evaluate(() => { const n = net.urls.length + net.helper.length, c = TV.card.poster(qaRows[0].items[0]); c._art(); return [!!c.querySelector('.card__rate .imdb'), net.urls.length + net.helper.length - n]; });
    assert.deepEqual(again, [true, 0]);
    // See All: nothing is asked while the remote walks, then the covers on screen get theirs
    await page.evaluate(() => { net.moving = 0; TV.shell.toView(); });
    assert.ok(await L.openSeeAll(page));
    await L.key(page, 'DOWN', 8, 250);
    assert.equal(await page.evaluate(() => net.moving), 0, 'no rating asked during a run');
    await page.waitForTimeout(6000);
    const grid = await page.evaluate(() => [...document.querySelectorAll('.wgrid .card--poster')].filter(c => { const r = c.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }).map(c => [+c._item.tmdb % 10, !!c.querySelector('.card__rate .imdb')]));
    assert.ok(grid.length > 10 && grid.every(([d, on]) => on === (d < 8)), JSON.stringify(grid));
    // a helper that cannot answer: Cinemeta
    const cine = await page.evaluate(async () => {
        TV.helper.imdb = () => Promise.reject(new Error('imdb: HTTP 502'));
        const c = TV.card.poster({ id: 'z', name: 'Z', title: 'Z', kind: 'movie', virtual: true, tmdb: '9001', _ref: { id: 9001 }, year: 2025, poster: '/icon.png?z' });
        document.body.appendChild(c); TV.keyAt = 0; c._art();
        await new Promise(r => setTimeout(r, 4500));
        const t = c.querySelector('.card__rate').textContent; c.remove(); return t;
    });
    assert.equal(cine, 'IMDb6.6');
    assert.deepEqual(await page.evaluate(() => qa.errors), []);
    await ctx.close();
    console.log('OK ratings on every cover that has one: feeds, playlist, Stremio, wide cards, See All, helper down');
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(L.close);
