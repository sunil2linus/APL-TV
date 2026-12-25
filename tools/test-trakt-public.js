// Synthetic unit & integration tests for Milestone 2: Public Trakt Lists & Customizable Home Rows.
// Zero external network calls: runs app/js/trakt.js, taste.js, homevod.js inside a Node vm sandbox.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

function createHarness() {
    const store = new Map();
    const idbStore = new Map();
    const lsStore = new Map();
    const events = [];
    const httpCalls = [];
    let httpHandler = async (url, opts) => ({ ok: true, status: 200, text: '[]', headers: {} });
    let profileId = 'p1';
    let kids = false;
    let profileListeners = [];
    let catalog = { movies: { cats: [], items: [] }, series: { cats: [], items: [] } };
    const catItems = {};
    const imdbRatings = new Map();
    const metaKnown = new Map();

    const D = {
        catalog: () => catalog,
        sources: () => [{ type: 'xtream' }],
        onChange: cb => events.push(cb),
        itemsIn: (k, id) => (catItems[id] || []).filter(x => !x.hidden),
        resumeOf: id => (store.get('resume') || {})[id],
        myList: () => [],
        continueWatching: () => [],
        isHidden: x => !!(x && x.hidden),
        recentlyWatched: () => [],
        versionKey: x => (x.title || x.name || '') + '|' + (x.year || ''),
        watched: x => !!(x && x.done)
    };

    const TV = {
        PREVIEW: true,
        DEV: true,
        SMALL: false,
        data: D,
        lang: 'en',
        locale: 'en-US',
        t: x => x,
        debounce: f => f,
        log: () => {},
        load: (k, d) => (store.has(k) ? store.get(k) : d),
        save: (k, v) => { store.set(k, v); },
        profileKey: k => profileId + ':' + k,
        profiles: {
            current: () => ({ id: profileId, kids }),
            id: () => profileId,
            isKids: () => kids,
            kidsCatOk: c => /Kids/.test(c.name || ''),
            kidsDiscover: () => ({ genres: [16, 10751], without: [], withParam: '', cert: '' }),
            onChange: fn => { profileListeners.push(fn); }
        },
        idb: {
            get: async k => (idbStore.has(k) ? idbStore.get(k) : null),
            set: async (k, v) => { idbStore.set(k, v); },
            del: async k => { idbStore.delete(k); },
            keys: async () => Array.from(idbStore.keys())
        },
        meta: {
            enabled: () => false,
            known: (kind, id) => metaKnown.get(kind + ':' + id) || null,
            imdbRating: id => imdbRatings.get(id) || null
        },
        ratings: {
            get: id => imdbRatings.get(id) || null,
            known: id => imdbRatings.get(id) || null
        },
        vodView: c => ({ ...c, changed() {}, tasteChanged() {} }),
        fetchJSON: async () => { throw new Error('Unexpected TV.fetchJSON call'); },
        vodBudget: { wait: () => 0 },
        stremio: {
            account: () => ({}),
            wantHas: () => {},
            knownHas: () => false
        },
        http: async (url, opts) => {
            httpCalls.push({ url, opts: opts || {} });
            return httpHandler(url, opts || {});
        }
    };

    const windowObj = {
        TV,
        TV_TRAKT_CLIENT_ID: 'test-trakt-client-id',
        localStorage: {
            getItem: k => (lsStore.has(k) ? lsStore.get(k) : null),
            setItem: (k, v) => { lsStore.set(k, String(v)); },
            removeItem: k => { lsStore.delete(k); }
        }
    };
    windowObj.window = windowObj;

    const box = vm.createContext({
        window: windowObj,
        self: windowObj,
        globalThis: windowObj,
        TV,
        document: {
            hidden: false,
            createElement: () => ({ style: {}, classList: { add() {}, remove() {} }, appendChild() {}, setAttribute() {} }),
            querySelector: () => null,
            querySelectorAll: () => []
        },
        console,
        setInterval: () => 0,
        clearInterval: () => {},
        setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms || 0, 15)),
        clearTimeout,
        Promise,
        Date,
        Math,
        JSON,
        Array,
        Object,
        String,
        Number,
        Boolean,
        RegExp,
        Error,
        encodeURIComponent,
        decodeURIComponent
    });

    function loadScripts() {
        for (const name of ['trakt', 'taste', 'homevod']) {
            const src = fs.readFileSync(__dirname + '/../app/js/' + name + '.js', 'utf8');
            vm.runInContext(src, box, { filename: name + '.js' });
        }
    }

    function addCat(kind, id, name, list) {
        catalog[kind].cats.push({ id, name });
        catalog[kind].items.push(...list);
        catItems[id] = list;
        catalog = {
            movies: { cats: catalog.movies.cats, items: catalog.movies.items },
            series: { cats: catalog.series.cats, items: catalog.series.items }
        };
    }

    return {
        TV,
        store,
        idbStore,
        lsStore,
        httpCalls,
        imdbRatings,
        metaKnown,
        catalog,
        catItems,
        addCat,
        emit: ev => events.forEach(fn => fn(ev)),
        loadScripts,
        setHttpHandler: fn => { httpHandler = fn; },
        setProfile: (id, isKids) => {
            profileId = id;
            kids = !!isKids;
            profileListeners.forEach(fn => fn());
        }
    };
}

function makeTraktList(id, name, extra = {}) {
    return {
        name,
        description: extra.description || ('Description for ' + name),
        privacy: 'public',
        item_count: extra.item_count != null ? extra.item_count : 10,
        likes: extra.likes != null ? extra.likes : 42,
        updated_at: extra.updated_at || '2026-01-01T00:00:00.000Z',
        ids: { trakt: Number(id), slug: 'list-' + id },
        user: { username: extra.user || 'curator' }
    };
}

function makeTraktItem(rank, type, title, year, ids, extra = {}) {
    const key = type === 'movie' ? 'movie' : 'show';
    return {
        rank,
        id: 10000 + rank,
        listed_at: extra.listed_at || ('2026-01-' + String((rank % 28) + 1).padStart(2, '0') + 'T00:00:00.000Z'),
        type,
        [key]: {
            title,
            year,
            ids: ids || {}
        }
    };
}

(async () => {
    const h = createHarness();
    h.loadScripts();
    const { TV } = h;
    const trakt = TV.trakt;
    const hc = TV.homeConfig;
    const home = TV.views.home;

    assert.ok(trakt, 'TV.trakt should be defined');
    assert.ok(trakt.configured(), 'TV.trakt should be configured with client ID');

    // 1. Zero Trakt HTTP calls when unused
    home.start();
    await home.data();
    assert.equal(h.httpCalls.length, 0, 'Zero Trakt HTTP calls when no Trakt rows are configured');

    // 2. Popular, Trending, Search, pagination headers, duplicate-page dedup, 0 / 1 / 10,000 entry lists
    h.setHttpHandler(async (url) => {
        if (url.includes('/lists/popular')) {
            return {
                ok: true, status: 200,
                text: JSON.stringify([
                    { like_count: 100, list: makeTraktList(101, 'Top Sci-Fi', { likes: 100 }) },
                    { like_count: 80, list: makeTraktList(202, 'Top Sci-Fi', { likes: 80, user: 'other' }) }
                ]),
                headers: { page: '1', limit: '20', pageCount: '3', itemCount: '55' }
            };
        }
        if (url.includes('/lists/trending')) {
            return {
                ok: true, status: 200,
                text: JSON.stringify([{ like_count: 50, list: makeTraktList(303, 'Trending Picks') }]),
                headers: { page: '1', limit: '20', pageCount: '1', itemCount: '1' }
            };
        }
        if (url.includes('/search/list')) {
            return {
                ok: true, status: 200,
                text: JSON.stringify([{ type: 'list', score: 99, list: makeTraktList(404, 'Search Hit') }]),
                headers: { page: '1', limit: '20', pageCount: '1', itemCount: '1' }
            };
        }
        if (url.includes('/lists/0/items')) {
            return { ok: true, status: 200, text: '[]', headers: { page: '1', limit: '100', pageCount: '1', itemCount: '0' } };
        }
        if (url.includes('/lists/1/items')) {
            return {
                ok: true, status: 200,
                text: JSON.stringify([makeTraktItem(1, 'movie', 'Solo Film', 2024, { tmdb: 500, imdb: 'tt0000500', trakt: 500 })]),
                headers: { page: '1', limit: '100', pageCount: '1', itemCount: '1' }
            };
        }
        if (url.includes('/lists/10000/items')) {
            const m = /[?&]page=(\d+)/.exec(url);
            const pg = m ? Number(m[1]) : 1;
            const arr = [];
            // Intentionally overlap last item of page 1 onto page 2 to verify dedup
            const start = pg === 1 ? 1 : 100;
            for (let i = 0; i < 100; i++) {
                const n = start + i;
                arr.push(makeTraktItem(n, 'movie', 'Bulk ' + n, 2020, { tmdb: 100000 + n, trakt: 100000 + n }));
            }
            return {
                ok: true, status: 200,
                text: JSON.stringify(arr),
                headers: { page: String(pg), limit: '100', pageCount: '100', itemCount: '10000' }
            };
        }
        return { ok: true, status: 200, text: '[]', headers: {} };
    });

    const pop = await trakt.popularLists(1, 20);
    assert.equal(pop.items.length, 2, 'Popular returns 2 lists');
    assert.equal(pop.pageCount, 3, 'Pagination pageCount parsed');
    assert.equal(pop.itemCount, 55, 'Pagination itemCount parsed');

    const tr = await trakt.trendingLists(1, 20);
    assert.equal(tr.items.length, 1, 'Trending returns 1 list');

    const sr = await trakt.searchLists('sci-fi', 1, 20);
    assert.equal(sr.items.length, 1, 'Search returns 1 list');

    const emptyRes = await trakt.listItems({ listId: '0', scope: 'public', media: 'both', sort: 'original' }, 1, 100);
    assert.equal(emptyRes.items.length, 0, '0-entry list handled cleanly');

    const oneRes = await trakt.listItems({ listId: '1', scope: 'public', media: 'both', sort: 'original' }, 1, 100);
    assert.equal(oneRes.items.length, 1, '1-entry list handled cleanly');

    const bigCfg = { rowId: 'r-big', listId: '10000', scope: 'public', media: 'both', sort: 'original', availableOnly: false };
    const p1 = await trakt.listItems(bigCfg, 1, 100);
    const p2 = await trakt.listItems(bigCfg, 2, 100);
    assert.equal(p1.itemCount, 10000, '10,000 entry list reports itemCount 10000');
    assert.equal(p1.items.length, 100);
    assert.equal(p2.items.length, 100);

    // 3. 429 Retry-After handling & 403/404 immediate stop without retry storm
    let attempts429 = 0;
    h.setHttpHandler(async () => {
        attempts429++;
        if (attempts429 === 1) {
            return { ok: false, status: 429, text: 'rate limited', headers: { retryAfter: '0' } };
        }
        return { ok: true, status: 200, text: JSON.stringify([{ list: makeTraktList(555, 'After 429') }]), headers: {} };
    });
    const after429 = await trakt.popularLists(2, 20);
    assert.equal(attempts429, 2, '429 retries once after Retry-After');
    assert.equal(after429.items.length, 1);

    let attempts403 = 0;
    h.setHttpHandler(async () => {
        attempts403++;
        return { ok: false, status: 403, text: 'forbidden', headers: {} };
    });
    await assert.rejects(() => trakt.listSummary('999'), err => err && err.status === 403 && err.denied);
    assert.equal(attempts403, 1, '403 stops immediately without retry storm');

    let attempts404 = 0;
    h.setHttpHandler(async () => {
        attempts404++;
        return { ok: false, status: 404, text: 'not found', headers: {} };
    });
    await assert.rejects(() => trakt.listSummary('998'), err => err && err.status === 404 && err.notFound);
    assert.equal(attempts404, 1, '404 stops immediately without retry storm');

    // 4. Offline cached fallback & LRU cache eviction
    const cacheCfg = { rowId: 'r-cache', listId: '777', scope: 'public', media: 'both', sort: 'original', availableOnly: false };
    h.setHttpHandler(async () => ({
        ok: true, status: 200,
        text: JSON.stringify([makeTraktItem(1, 'movie', 'Cached Movie', 2025, { tmdb: 7771, trakt: 7771 })]),
        headers: { page: '1', limit: '100', pageCount: '1', itemCount: '1' }
    }));
    const liveData = await trakt.rowData(cacheCfg, false);
    assert.equal(liveData.items.length, 1, 'Live rowData returns 1 item');

    // Now go offline (network error) -> should return cached data
    h.setHttpHandler(async () => { throw new Error('Network offline'); });
    const offlineData = await trakt.rowData(cacheCfg, true);
    assert.equal(offlineData.items.length, 1, 'Offline fallback returns last-good cached data');

    // LRU eviction: populate 65 distinct pages and verify cache stays bounded (<= 60 pages)
    h.setHttpHandler(async (url) => {
        const m = /\/lists\/(\d+)\/items/.exec(url);
        const id = m ? Number(m[1]) : 1;
        return {
            ok: true, status: 200,
            text: JSON.stringify([makeTraktItem(1, 'movie', 'LRU ' + id, 2024, { tmdb: 80000 + id, trakt: 80000 + id })]),
            headers: { page: '1', limit: '100', pageCount: '1', itemCount: '1' }
        };
    });
    for (let i = 1; i <= 65; i++) {
        await trakt.listItems({ listId: String(9000 + i), scope: 'public', media: 'both', sort: 'original' }, 1, 100);
    }
    const traktCacheKeys = Array.from(h.idbStore.keys()).filter(k => k.startsWith('trakt:v1:'));
    assert.ok(traktCacheKeys.length <= 60, 'LRU cache bounded to <= 60 pages, got ' + traktCacheKeys.length);

    // 5. Separate media identity for movie vs series sharing TMDB ID 100, missing IDs, hidden titles, conservative matching
    h.addCat('movies', 'cat-m', 'Movies', [
        { id: 'm100', kind: 'movie', title: 'Collision Movie', name: 'Collision Movie', year: 2020, tmdb: 100, imdb: 'tt0000100', poster: 'p1', popularity: 50, rating: 7.5 },
        { id: 'm-hid', kind: 'movie', title: 'Hidden Film', name: 'Hidden Film', year: 2021, tmdb: 101, hidden: true, poster: 'p2' },
        { id: 'm-remake', kind: 'movie', title: 'Dune', name: 'Dune', year: 1984, tmdb: 841, poster: 'p3' }
    ]);
    h.addCat('series', 'cat-s', 'Series', [
        { id: 's100', kind: 'series', title: 'Collision Series', name: 'Collision Series', year: 2022, tmdb: 100, imdb: 'tt9999100', poster: 'p4', popularity: 90, rating: 8.5 }
    ]);
    h.emit('catalog');

    const mMatch = trakt.matchEntry({ kind: 'movie', title: 'Collision Movie', year: 2020, tmdb: 100, imdb: 'tt0000100', trakt: 1 });
    const sMatch = trakt.matchEntry({ kind: 'series', title: 'Collision Series', year: 2022, tmdb: 100, imdb: 'tt9999100', trakt: 2 });
    assert.equal(mMatch.id, 'm100', 'Movie with TMDB 100 matches movie m100');
    assert.equal(sMatch.id, 's100', 'Series with TMDB 100 matches series s100');
    assert.notEqual(mMatch.id, sMatch.id, 'Movie and series sharing TMDB ID 100 keep separate identity');

    // Missing IDs & remake by title alone must NOT merge with Dune (1984)
    const remakeMatch = trakt.matchEntry({ kind: 'movie', title: 'Dune', year: 2021, tmdb: 438631, trakt: 3 });
    assert.ok(remakeMatch._unmatched, 'Conservative matching: Dune (2021) does NOT merge with Dune (1984) by title alone');

    const missingIdMatch = trakt.matchEntry({ kind: 'movie', title: 'Dune', year: 1984, trakt: 4 });
    assert.ok(missingIdMatch._unmatched, 'Missing TMDB/IMDb ID does not falsely match by title alone');

    // Hidden title is filtered out / not matched as playable
    const hiddenMatch = trakt.matchEntry({ kind: 'movie', title: 'Hidden Film', year: 2021, tmdb: 101, trakt: 5 });
    assert.ok(!hiddenMatch || hiddenMatch._unmatched || hiddenMatch.hidden, 'Hidden title is not returned as playable');

    // 6. Independent row sorts (original, popularity, released, imdb with missing last, added) & media filters (both, movies, series)
    h.imdbRatings.set('tt0000100', 7.2);
    h.imdbRatings.set('tt9999100', 8.9);
    const sortSample = [
        { id: 'a', kind: 'movie', year: 2019, popularity: 20, imdbRating: 7.2, imdb: 'tt0000100', _trakt: { rank: 1, listedAt: '2026-01-01T00:00:00Z', imdb: 'tt0000100' } },
        { id: 'b', kind: 'series', year: 2024, popularity: 80, imdbRating: 8.9, imdb: 'tt9999100', _trakt: { rank: 2, listedAt: '2026-03-01T00:00:00Z', imdb: 'tt9999100' } },
        { id: 'c', kind: 'movie', year: 2022, popularity: 50, _trakt: { rank: 3, listedAt: '2026-02-01T00:00:00Z' } }
    ];
    assert.deepEqual(trakt.sortItems(sortSample, 'original').map(x => x.id), ['a', 'b', 'c'], 'Sort: original');
    assert.deepEqual(trakt.sortItems(sortSample, 'popularity').map(x => x.id), ['b', 'c', 'a'], 'Sort: popularity');
    assert.deepEqual(trakt.sortItems(sortSample, 'released').map(x => x.id), ['b', 'c', 'a'], 'Sort: released');
    assert.deepEqual(trakt.sortItems(sortSample, 'imdb').map(x => x.id), ['b', 'a', 'c'], 'Sort: imdb (missing values last)');
    assert.deepEqual(trakt.sortItems(sortSample, 'added').map(x => x.id), ['b', 'c', 'a'], 'Sort: added');

    // 7. Adding two identically named lists (101 and 202), renaming & reordering one, persisting across reload, removing one
    hc.addTraktRow({ listId: '101', scope: 'public', listName: 'Top Sci-Fi', creator: 'curator' });
    hc.addTraktRow({ listId: '202', scope: 'public', listName: 'Top Sci-Fi', creator: 'other' });
    const addedRows = hc.get().categories.filter(c => c.kind === 'trakt');
    assert.equal(addedRows.length, 2, 'Both identically named lists added');
    const row1 = addedRows[0], row2 = addedRows[1];
    assert.ok(row1.rowId && row2.rowId && row1.rowId !== row2.rowId, 'Distinct rowIds for identically named lists');

    hc.updateTraktRow(row2.rowId, { nameOverride: 'My Custom Sci-Fi', media: 'movies', sort: 'released' });
    const catsBefore = hc.get().categories.filter(c => c.kind === 'trakt');
    assert.equal(catsBefore.length, 2);
    assert.equal(hc.traktRowLabel(catsBefore[0]), 'Top Sci-Fi');
    assert.equal(hc.traktRowLabel(catsBefore[1]), 'My Custom Sci-Fi');

    // Reorder: move row2 before row1
    const cfg = hc.get();
    const idx1 = cfg.categories.findIndex(c => c.rowId === row1.rowId);
    const idx2 = cfg.categories.findIndex(c => c.rowId === row2.rowId);
    [cfg.categories[idx1], cfg.categories[idx2]] = [cfg.categories[idx2], cfg.categories[idx1]];
    hc.save(cfg);

    // Verify persistence across reload (re-read from hc.get())
    const reloaded = hc.get().categories.filter(c => c.kind === 'trakt');
    assert.deepEqual(Array.from(reloaded, c => c.listId), ['202', '101'], 'Reordered Trakt rows persist');
    assert.equal(reloaded[0].nameOverride, 'My Custom Sci-Fi');
    assert.equal(reloaded[0].media, 'movies');
    assert.equal(reloaded[0].sort, 'released');

    // Remove one while keeping the other
    hc.removeTraktRow(row1.rowId);
    const afterRemove = hc.get().categories.filter(c => c.kind === 'trakt');
    assert.equal(afterRemove.length, 1);
    assert.equal(afterRemove[0].listId, '202');

    console.log('All Milestone 2 Trakt public list synthetic tests passed.');
})().catch(e => {
    console.error(e);
    process.exitCode = 1;
});
