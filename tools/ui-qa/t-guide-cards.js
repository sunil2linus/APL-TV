// QA for A2 (poster & wide card release guards, shared meta retention) and A3 (Guide single channel name, logo recovery, replay icons).
const assert = require('node:assert/strict');
const L = require('./lib');

(async () => {
    const { page, ctx } = await L.open('tv');

    // (a) Released poster & wide cards reject late ratings / art / lookup writes
    const released = await page.evaluate(async () => {
        TV.meta.setKey('offline');
        TV.keyAt = 0;
        const pending = {};
        const origFetch = TV.fetchJSON;
        TV.fetchJSON = (u, o) => {
            if (!/themoviedb|cinemeta/.test(u)) return origFetch(u, o);
            return new Promise(res => { (pending[u] = pending[u] || []).push(res); });
        };
        const origImdb = TV.helper.imdb;
        let resolveImdb;
        TV.helper.imdb = ids => new Promise(res => { resolveImdb = () => res(Object.fromEntries(ids.map(i => [i, 8.2]))); });

        const pItem = { id: 'rel-p', name: 'Released Poster', title: 'Released Poster', kind: 'movie', virtual: true, tmdb: '8101', _ref: { id: 8101 }, poster: '' };
        const wItem = { id: 'rel-w', name: 'Released Wide', title: 'Released Wide', kind: 'movie', virtual: true, tmdb: '8102', _ref: { id: 8102 }, backdrop: '', poster: '/icon.png?relw' };
        const pc = TV.card.poster(pItem);
        const wc = TV.card.wide(wItem, { sub: '5 min left', progress: 0.2 });
        document.body.append(pc, wc);
        pc._art();
        wc._art();

        // Release both before any async lookup or rating resolves
        TV.card.release(pc);
        TV.card.release(wc);

        // Now resolve all pending TMDB / IMDb promises
        for (const [u, fns] of Object.entries(pending)) {
            const payload = /external_ids/.test(u)
                ? { imdb_id: 'tt8101001' }
                : /search/.test(u)
                    ? { results: [{ id: 8101, title: 'Released', release_date: '2024-01-01', original_language: 'en' }] }
                    : { id: 8101, title: 'Released', release_date: '2024-01-01', original_language: 'en', imdb_id: 'tt8101001', backdrop_path: '/b.jpg', poster_path: '/p.jpg' };
            fns.forEach(fn => fn(payload));
        }
        if (resolveImdb) resolveImdb();
        await new Promise(r => setTimeout(r, 400));

        const res = {
            posterRate: pc.querySelector('.card__rate').textContent,
            posterImg: !!pc.querySelector('.card__img'),
            wideRate: wc.querySelector('.card__rate').textContent,
            wideImg: !!wc.querySelector('.card__img'),
            wideHasArtBox: wc._artBox === wc.querySelector('.card__art')
        };
        pc.remove(); wc.remove();
        TV.fetchJSON = origFetch;
        TV.helper.imdb = origImdb;
        return res;
    });
    assert.equal(released.posterRate, '', 'released poster card must not receive late rating');
    assert.equal(released.posterImg, false, 'released poster card must not receive late art');
    assert.equal(released.wideRate, '', 'released wide card must not receive late rating');
    assert.equal(released.wideImg, false, 'released wide card must not receive late art');
    assert.equal(released.wideHasArtBox, true, 'wide card sets _artBox');

    // (b) Two visible copies of the same title: releasing card 1 still updates card 2
    const shared = await page.evaluate(async () => {
        TV.meta.setKey('offline');
        TV.keyAt = 0;
        const origFetch = TV.fetchJSON;
        TV.fetchJSON = (u, o) => {
            if (!/themoviedb|cinemeta/.test(u)) return origFetch(u, o);
            if (/external_ids/.test(u)) return Promise.resolve({ imdb_id: 'tt8200001' });
            if (/cinemeta/.test(u)) return Promise.resolve({ meta: { imdbRating: '7.9' } });
            return Promise.resolve({ results: [] });
        };
        const origImdb = TV.helper.imdb;
        TV.helper.imdb = ids => Promise.resolve(Object.fromEntries(ids.map(i => [i, 7.9])));

        const item1 = { id: 'sh-1', name: 'Shared Film', title: 'Shared Film', kind: 'movie', virtual: true, tmdb: '8201', _ref: { id: 8201 }, year: 2024, poster: '/icon.png?sh1' };
        const item2 = { id: 'sh-2', name: 'Shared Film', title: 'Shared Film', kind: 'movie', virtual: true, tmdb: '8201', _ref: { id: 8201 }, year: 2024, poster: '/icon.png?sh2' };
        const c1 = TV.card.poster(item1);
        const c2 = TV.card.poster(item2);
        document.body.append(c1, c2);
        c1._art();
        c2._art();
        // Release card 1 and clear dead queue entries; card 2 must still get its rating
        TV.card.release(c1);
        TV.meta.clearQueue();
        await new Promise(r => setTimeout(r, 2500));

        const res = {
            c1Rate: c1.querySelector('.card__rate').textContent,
            c2Rate: c2.querySelector('.card__rate').textContent
        };
        c1.remove(); c2.remove();
        TV.fetchJSON = origFetch;
        TV.helper.imdb = origImdb;
        return res;
    });
    assert.equal(shared.c1Rate, '', 'released copy 1 gets no rating');
    assert.equal(shared.c2Rate, 'IMDb7.9', 'surviving copy 2 still gets rating');

    // (c) Guide missing/broken/recovered logos: single full channel name, no duplicate text, replay icons preserved
    const guideRes = await page.evaluate(async () => {
        const now = Date.now();
        const chans = [
            { id: 'g1', num: 1, name: 'No Logo Channel', logo: '', arch: 3, cat: 'all' },
            { id: 'g2', num: 2, name: 'Broken Logo Channel', logo: '/nonexistent-logo-404.png', arch: 3, cat: 'all' },
            { id: 'g3', num: 3, name: 'Good Logo Channel', logo: '/icon.png?goodlogo', arch: 3, cat: 'all' }
        ];
        TV.data.channelsIn = () => chans;
        TV.epg.range = (ch, from, to) => [
            [now - 30 * 60000, now - 5 * 60000, 'Past Show', '', false],
            [now - 5 * 60000, now + 30 * 60000, 'Live Show', '', false]
        ];
        if (TV.catchup) {
            TV.catchup.archOf = ch => ({ arch: ch.arch || 0 });
            TV.catchup.can = () => true;
        }
        TV.views.guide.show();
        TV.views.guide.key(TV.KEY.LEFT);
        await new Promise(r => setTimeout(r, 400));

        const rows = [...document.querySelectorAll('#v-guide .grow')].map(r => {
            const chEl = r.querySelector('.grow__ch');
            const logo = r.querySelector('.grow__logo');
            const name = r.querySelector('.grow__name');
            const replay = r.querySelector('.gcell.has-replay');
            return {
                noLogo: chEl.classList.contains('is-no-logo'),
                logoText: logo.textContent,
                logoBg: logo.style.backgroundImage,
                nameText: name.textContent,
                hasReplay: !!replay
            };
        });

        // Verify logoBox recovery after 5-minute TTL expires
        const origNow = Date.now;
        Date.now = () => origNow() + 6 * 60 * 1000;
        const testNode = document.createElement('div');
        let recoveredState = null;
        TV.logoBox(testNode, { name: 'Recovered', logo: '/icon.png?goodlogo' }, { noTextFallback: true, onState: ok => { recoveredState = ok; } });
        Date.now = origNow;

        return { rows, recoveredState, testNodeText: testNode.textContent };
    });

    assert.equal(guideRes.rows.length, 3, '3 guide rows rendered');
    // Row 0: missing logo
    assert.equal(guideRes.rows[0].noLogo, true, 'missing logo row has is-no-logo');
    assert.equal(guideRes.rows[0].logoText, '', 'missing logo box has no duplicate text');
    assert.equal(guideRes.rows[0].nameText, 'No Logo Channel', 'missing logo row shows full channel name');
    assert.equal(guideRes.rows[0].hasReplay, true, 'row 0 preserves replay icon');
    // Row 1: broken logo
    assert.equal(guideRes.rows[1].noLogo, true, 'broken logo row has is-no-logo');
    assert.equal(guideRes.rows[1].logoText, '', 'broken logo box has no duplicate text');
    assert.equal(guideRes.rows[1].nameText, 'Broken Logo Channel', 'broken logo row shows full channel name');
    assert.equal(guideRes.rows[1].hasReplay, true, 'row 1 preserves replay icon');
    // Row 2: good logo
    assert.equal(guideRes.rows[2].noLogo, false, 'good logo row does not have is-no-logo');
    assert.ok(guideRes.rows[2].logoBg.includes('goodlogo'), 'good logo row renders background image');
    assert.equal(guideRes.rows[2].logoText, '', 'good logo box has no text');
    assert.equal(guideRes.rows[2].hasReplay, true, 'row 2 preserves replay icon');
    // Recovery
    assert.equal(guideRes.recoveredState, true, 'recovered logo calls onState(true)');
    assert.equal(guideRes.testNodeText, '', 'recovered logo box has no text');

    assert.deepEqual(await page.evaluate(() => qa.errors), [], 'no page errors');
    await ctx.close();
    console.log('OK guide-cards: release guards, shared meta retention, guide single channel name & logo recovery');
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(L.close);
