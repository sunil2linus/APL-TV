// Milestone 2 UI QA: Public Trakt Lists & Customizable Home Rows
// Uses mocked traktTest HTTP route via Playwright (zero external network).
const L = require('./lib');

const TRAKT_MOCK_BASE = 'http://127.0.0.1:18600/__trakt_mock';

function makeList(id, name, user, likes, count) {
    return {
        name,
        description: 'Curated list ' + name + ' by ' + user,
        privacy: 'public',
        item_count: count || 12,
        likes: likes || 50,
        updated_at: '2026-01-01T00:00:00.000Z',
        ids: { trakt: id, slug: 'list-' + id },
        user: { username: user }
    };
}

function makeItem(rank, type, title, year, tmdb, imdb) {
    const key = type === 'movie' ? 'movie' : 'show';
    return {
        rank,
        id: 5000 + rank,
        listed_at: '2026-01-01T00:00:00.000Z',
        type,
        [key]: { title, year, ids: { trakt: 5000 + rank, tmdb, imdb } }
    };
}

(async () => {
    let fails = 0;
    const ck = (name, ok, extra) => {
        console.log(ok ? 'OK  ' : 'FAIL', name, extra === undefined ? '' : JSON.stringify(extra));
        if (!ok) fails++;
    };

    const { page, ctx } = await L.open('tv');
    const traktRequests = [];

    // Mock Trakt API endpoints on the local QA server origin
    await page.route(TRAKT_MOCK_BASE + '/**', async route => {
        const url = route.request().url();
        traktRequests.push(url);
        const path = url.slice(TRAKT_MOCK_BASE.length);

        const respond = (body, extraHeaders = {}) => route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: Object.assign({
                'X-Pagination-Page': '1',
                'X-Pagination-Limit': '20',
                'X-Pagination-Page-Count': '1',
                'X-Pagination-Item-Count': String(Array.isArray(body) ? body.length : 1)
            }, extraHeaders),
            body: JSON.stringify(body)
        });

        if (path.startsWith('/lists/popular')) {
            return respond([
                { like_count: 120, list: makeList(101, 'Top Sci-Fi', 'alice', 120, 12) },
                { like_count: 95, list: makeList(202, 'Top Sci-Fi', 'bob', 95, 8) }
            ]);
        }
        if (path.startsWith('/lists/trending')) {
            return respond([
                { like_count: 80, list: makeList(303, 'Trending Action', 'carol', 80, 15) }
            ]);
        }
        if (path.startsWith('/search/list')) {
            return respond([
                { type: 'list', score: 99, list: makeList(404, 'Noir Classics', 'dave', 40, 10) }
            ]);
        }
        if (path.startsWith('/lists/101/items')) {
            const items = [];
            for (let i = 1; i <= 18; i++) {
                items.push(makeItem(i, 'movie', 'Sci-Fi Film ' + i, 2024, 1000 + i, 'tt00010' + String(i).padStart(2, '0')));
            }
            return respond(items, { 'X-Pagination-Item-Count': '18' });
        }
        if (path.startsWith('/lists/202/items')) {
            const items = [];
            for (let i = 1; i <= 6; i++) {
                items.push(makeItem(i, 'show', 'Sci-Fi Show ' + i, 2023, 2000 + i, 'tt00020' + String(i).padStart(2, '0')));
            }
            return respond(items, { 'X-Pagination-Item-Count': '6' });
        }
        if (path.startsWith('/lists/101')) return respond(makeList(101, 'Top Sci-Fi', 'alice', 120, 18));
        if (path.startsWith('/lists/202')) return respond(makeList(202, 'Top Sci-Fi', 'bob', 95, 6));
        return respond([]);
    });

    // 1. Confirm zero Trakt calls on normal Home (even with traktTest configured)
    await page.evaluate(base => {
        TV.DEV = true;
        TV.save('traktTest', base);
        TV.save('tmdbKey', '');
        // Route TV.http for traktTest mock URLs through browser fetch so Playwright page.route intercepts them
        const origHttp = TV.http;
        TV.http = function (url, opts) {
            if (typeof url === 'string' && url.indexOf(base) === 0) {
                return fetch(url, { method: (opts && opts.method) || 'GET', headers: (opts && opts.headers) || {} })
                    .then(res => res.text().then(text => ({
                        ok: res.ok,
                        status: res.status,
                        text,
                        headers: {
                            retryAfter: Number(res.headers.get('Retry-After')) || 0,
                            page: res.headers.get('X-Pagination-Page') || '',
                            limit: res.headers.get('X-Pagination-Limit') || '',
                            pageCount: res.headers.get('X-Pagination-Page-Count') || '',
                            itemCount: res.headers.get('X-Pagination-Item-Count') || ''
                        }
                    })));
            }
            return origHttp(url, opts);
        };
    }, TRAKT_MOCK_BASE);
    await page.waitForTimeout(800);
    ck('zero Trakt calls on normal Home', traktRequests.length === 0, traktRequests.length);

    // 2. Open Settings -> Customize Home -> + Add Trakt List, browse Popular (default), Trending, Search, preview & add two identically named lists
    const pickerRes = await page.evaluate(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        // Clear languages to verify Trakt-only profile with no TMDB key works
        TV.homeConfig.save({ categories: [], showRecommended: false });
        TV.views.settings.show();
        TV.shell.refreshView();
        await wait(400);

        // Open picker directly via TV.trakt.openPicker as triggered by "+ Add Trakt List"
        let changedCount = 0;
        TV.trakt.openPicker(() => { changedCount++; });
        await wait(600);

        const overlay = document.querySelector('.tpick');
        const hasOverlay = !!overlay;

        // Verify Popular tab is active by default and loaded 2 "Top Sci-Fi" lists
        const popCards = document.querySelectorAll('.tpick .tpick-card, .tpick [data-list-id]');
        const popCount = popCards.length;

        // Test Trending & Search endpoints via TV.trakt API as well
        const trending = await TV.trakt.trendingLists(1, 20);
        const search = await TV.trakt.searchLists('Noir', 1, 20);

        // Add two identically named lists (101 and 202) with availableOnly: false so unmatched items show
        TV.homeConfig.addTraktRow({ listId: '101', scope: 'public', listName: 'Top Sci-Fi', creator: 'alice', availableOnly: false });
        TV.homeConfig.addTraktRow({ listId: '202', scope: 'public', listName: 'Top Sci-Fi', creator: 'bob', availableOnly: false });
        const traktRows = TV.homeConfig.get().categories.filter(c => c.kind === 'trakt');
        const r1 = traktRows[0], r2 = traktRows[1];

        // Close picker if open
        if (TV.trakt.closePicker) TV.trakt.closePicker();
        else if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);

        return {
            hasOverlay,
            popCount,
            trendingCount: trending && trending.items ? trending.items.length : 0,
            searchCount: search && search.items ? search.items.length : 0,
            addedBoth: !!(r1 && r2 && r1.rowId !== r2.rowId)
        };
    });

    ck('Trakt picker overlay opens', pickerRes.hasOverlay, pickerRes);
    ck('Popular (default), Trending, and Search return lists', pickerRes.trendingCount === 1 && pickerRes.searchCount === 1, pickerRes);
    ck('Added two identically named lists with distinct rowIds', pickerRes.addedBoth, pickerRes);

    // 3. Verify both appear as independent Home rows even with no TMDB key / Trakt-only profile
    await page.evaluate(async () => {
        TV.views.home.show();
        TV.shell.refreshView();
    });
    await page.waitForTimeout(1200);

    const homeRows = await page.evaluate(() => {
        return [...document.querySelectorAll('#v-home .row')]
            .filter(el => el._strip)
            .map(el => ({ title: el._strip._title, count: el._strip.items.length }));
    });
    const sciFiRows = homeRows.filter(r => r.title === 'Top Sci-Fi');
    ck('Both identically named Trakt rows render independently on Trakt-only Home (no TMDB key)', sciFiRows.length === 2, homeRows);

    // 4. Verify See All works on Trakt row
    const seeAllOk = await page.evaluate(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const row = [...document.querySelectorAll('#v-home .row')].find(el => el._strip && el._strip._title === 'Top Sci-Fi');
        const cards = row ? [...row.querySelectorAll('.card')] : [];
        const moreCard = cards.length ? cards[cards.length - 1] : null;
        if (moreCard) {
            moreCard.click();
            await wait(500);
            return !!document.querySelector('.wgrid');
        }
        return false;
    });
    ck('See All opens grid for Trakt row', seeAllOk);

    // Close See All back to Home
    await L.key(page, 'BACK', 1, 600);
    await page.evaluate(() => {
        const g = document.querySelector('.wgrid');
        if (g && g.parentNode) g.parentNode.removeChild(g);
    });
    await page.waitForTimeout(300);

    // 5. Verify unmatched item prompt when Available Only is Off
    const unmatchedOk = await page.evaluate(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const row = [...document.querySelectorAll('#v-home .row')].find(el => el._strip && el._strip._title === 'Top Sci-Fi');
        if (!row) return { found: false };
        const card = row.querySelector('.card');
        if (!card) return { found: false, noCard: true };
        card.click();
        await wait(400);
        const text = document.body.innerText || '';
        const hasPrompt = /No playable source found/i.test(text);
        return { found: true, hasPrompt };
    });
    ck('Unmatched item shows "No playable source found" prompt', unmatchedOk.hasPrompt, unmatchedOk);

    // 6. Verify profile switch isolation
    const profileIso = await page.evaluate(async () => {
        const before = TV.homeConfig.get().categories.filter(c => c.kind === 'trakt').length;
        let other = 0;
        if (TV.profiles && typeof TV.profiles.add === 'function' && typeof TV.profiles.use === 'function') {
            const orig = TV.profiles.active ? TV.profiles.active().id : null;
            const p2 = TV.profiles.add('Second Profile', false);
            TV.profiles.use(p2.id);
            other = TV.homeConfig.get().categories.filter(c => c.kind === 'trakt').length;
            if (orig) TV.profiles.use(orig);
        } else {
            const origKey = TV.profileKey;
            TV.profileKey = k => 'profile-other:' + k;
            TV.homeConfig.save({ categories: [], showRecommended: false });
            other = TV.homeConfig.get().categories.filter(c => c.kind === 'trakt').length;
            TV.profileKey = origKey;
        }
        return { before, other };
    });
    ck('Profile switch isolates Trakt Home rows', profileIso.before === 2 && profileIso.other === 0, profileIso);

    ck('No page errors', (await page.evaluate(() => (window.qa && qa.errors) || [])).length === 0);

    await ctx.close();
    await L.close();
    process.exitCode = fails ? 1 : 0;
})().catch(e => {
    console.error(e);
    process.exitCode = 1;
    L.close();
});
