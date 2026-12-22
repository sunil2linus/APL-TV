// "Latest … Series": a new season of an older show stands at the season's date, not at the show's first one.
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const DAY = 864e5, day = n => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);
const store = new Map([['tmdbKey', 'x']]), cache = new Map();
let calls = [], down = new Set(), iptv = {};
// id -> first air date + seasons, as TMDB has them
const shows = {
    1: { name: 'Brand New', first: day(11), seasons: [[1, day(11)]] },
    2: { name: 'Signal', first: '2016-01-22', seasons: [[0, day(1)], [1, '2016-01-22'], [2, day(15)]] },
    3: { name: 'Family Matters', first: '2024-11-29', seasons: [[1, '2024-11-29'], [2, day(4)]] },
    4: { name: 'Weekly Forever', first: '2010-07-11', seasons: [[1, '2010-07-11']] },
    5: { name: 'Next Month', first: '2020-01-01', seasons: [[1, '2020-01-01'], [2, day(-20)]] },
    6: { name: 'Only Specials', first: '2019-01-01', seasons: [[0, day(3)], [1, '2019-01-01']] },
    7: { name: 'Older New', first: day(40), seasons: [[1, day(40)]] },
    8: { name: 'First', first: '2015-01-01', seasons: [[3, day(2)]] },
    9: { name: 'Second', first: '2015-01-01', seasons: [[2, day(6)]] }
};
const row = id => ({ id, name: shows[id].name, first_air_date: shows[id].first, original_language: 'ko', poster_path: '/p', genre_ids: [18], vote_count: 9 });
async function tmdbReq(u) {
    calls.push(u);
    const one = /\/tv\/(\d+)\?/.exec(u);
    if (one) {
        if (down.has(+one[1])) throw Error('down');
        return { id: +one[1], seasons: shows[one[1]].seasons.map(([season_number, air_date]) => ({ season_number, air_date })) };
    }
    if (!/discover\/tv/.test(u)) return { total_pages: 1, results: [] };
    return { total_pages: 1, results: (/[?&]air_date\.gte=/.test(u) ? /language=ja/.test(u) ? [8, 9] : [6, 5, 4, 3, 2] : [1, 7]).map(row) };
}
const TV = {
    data: { catalog: () => ({ movies: { cats: [] }, series: { cats: [] } }), sources: () => [], onChange() {}, itemsIn: () => [], catOf: x => ({ name: x.cat || '' }), resumeOf: () => null, myList: () => [],
        continueWatching: () => [], isHidden: () => false, recentlyWatched: () => [], watched: () => false, addVirtual: x => x,
        findTitles: async (k, refs) => refs.filter(r => iptv[r.id]).map(r => ({ ...iptv[r.id], _ref: r })) },
    lang: 'en', locale: 'en-US', t: x => x, debounce: f => f, load: (k, d) => store.get(k) ?? d, save: (k, v) => store.set(k, v), profileKey: k => k,
    meta: { enabled: () => false, known: () => null, img: p => p, tmdbReq }, log() {}, vodView: c => ({ ...c, changed() {}, probed() {}, tasteChanged() {} }),
    vodBudget: { wait: () => 0 }, stremio: { account: () => ({ id: 'st' }), knownHas: () => true, wantHas() {}, imdbOf: async () => '' }
};
const box = vm.createContext({ window: { TV, localStorage: { getItem: k => cache.get(k) ?? null, setItem: (k, v) => cache.set(k, v), removeItem: k => cache.delete(k) } },
    document: { hidden: false }, console, setInterval() {}, setTimeout, clearTimeout });
for (const n of ['taste', 'homevod']) vm.runInContext(fs.readFileSync(__dirname + '/../app/js/' + n + '.js', 'utf8'), box);
const home = TV.views.home, settle = () => new Promise(r => setTimeout(r, 60));
async function names(title) {
    home.start(); await settle();
    const { rows } = await home.data();
    return Array.from(rows.find(r => r.title === title).all, x => x.name);
}
const pick = c => TV.homeConfig.save({ categories: [c], showRecommended: false });
(async () => {
    const want = ['Family Matters', 'Brand New', 'Signal', 'Older New'];
    pick({ kind: 'lang', code: 'ko', type: 'series', genres: [] });
    assert.deepEqual(await names('Latest Korean Series'), want, 'by season date; weekly shows, specials and seasons to come stay out');

    // the show keeps its own year: sources are matched by it
    home.start(); const { rows } = await home.data();
    const sig = rows.find(r => r.title === 'Latest Korean Series').all.find(x => x.name === 'Signal');
    assert.equal(TV.stremio.newSeasonOf(2), 2, 'the season Home asks sources for');
    assert.equal(sig.year, 2016); assert.equal(sig.released, '2016-01-22');

    // an IPTV copy has no air date of its own: it stands where TMDB's date puts it
    iptv[2] = { id: 'ip2', kind: 'series', name: 'Signal', title: 'Signal', year: 2016, added: 1 };
    assert.deepEqual(await names('Latest Korean Series'), want);

    // a dubbed playlist copy never stands in the Korean row: the show itself does when it has a source, else nothing
    const korean = async () => { home.start(); return Array.from((await home.data()).rows.find(r => r.title === 'Latest Korean Series').all, x => x.id); };
    assert.ok((await korean()).includes('ip2'), 'a Korean copy may');
    for (const [name, cat] of [['Signal (Hindi)', 'Korean Series'], ['Signal', 'Korean Hindi Dubbed'], ['Signal', 'Hindi Series'], ['Signal [Dubbed]', 'K-Drama']]) {
        iptv[2] = { ...iptv[2], name, cat };
        let ids = await korean();
        assert.ok(!ids.includes('ip2') && ids.some(i => /st2$/.test(i)), name + ' / ' + cat);
        TV.stremio.knownHas = (t, id) => id !== 2;
        ids = await korean();
        assert.ok(!ids.some(i => i === 'ip2' || /st2$/.test(i)), 'no source: ' + name + ' / ' + cat);
        TV.stremio.knownHas = () => true;
    }
    iptv = {};

    // genre rows too, and a show asked a moment ago is not asked again
    calls = [];
    pick({ kind: 'genre', id: 18, type: 'series' });
    assert.deepEqual(await names('Latest Drama Series'), want);
    assert.equal(calls.filter(u => /\/tv\/\d+\?/.test(u)).length, 0);

    // no show's page answers: the row keeps its other titles and asks again; one page down leaves out only that show
    down = new Set([8, 9]);
    pick({ kind: 'lang', code: 'ja', type: 'series', genres: [] });
    assert.deepEqual(await names('Latest Japanese Series'), ['Brand New', 'Older New']);
    down = new Set([8]);
    assert.deepEqual(await names('Latest Japanese Series'), ['Second', 'Brand New', 'Older New']);
    // the answer was incomplete: asked again after minutes, not 6 hours, and then the missing show is back
    const kept = () => JSON.parse(cache.get('aura_cache_v1_ns_ja_all')), agoMin = () => (Date.now() - kept().at) / 60000;
    assert.ok(agoMin() > 340 && agoMin() < 355, 'next try in 10 minutes');
    const later = () => { const c = kept(); c.at = 0; cache.set('aura_cache_v1_ns_ja_all', JSON.stringify(c)); };
    down = new Set(); later();
    assert.deepEqual(await names('Latest Japanese Series'), ['First', 'Second', 'Brand New', 'Older New']);
    assert.ok(agoMin() < 1);
    // a show already in the row stays when TMDB does not answer for it later (1.5.0.86 lost it for 6 hours)
    const now = Date.now; Date.now = () => now() + 13 * 3600e3;
    vm.runInContext('Date.now = () => ' + (now() + 13 * 3600e3), box);
    down = new Set([8]); later();
    assert.deepEqual(await names('Latest Japanese Series'), ['First', 'Second', 'Brand New', 'Older New']);
    Date.now = now;
    console.log('OK new seasons');
})().catch(e => { console.error(e); process.exitCode = 1; });
