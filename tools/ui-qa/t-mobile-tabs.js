// Top-level navigation should leave the whole title stack. Ordinary Back stays one level at a time.
const assert = require('node:assert/strict');
const L = require('./lib');

(async () => {
    const failures = [];
    try {
        for (const ios of [false, true]) {
            const {page, ctx} = await L.open('port', {ios});
            assert.equal(await page.evaluate(() => !!TV.IOS), ios);
            await page.evaluate(() => {
                TV.stremio.account = () => false;
                TV.meta.known = () => null;
                TV.meta.lookup = async () => null;
                TV.meta.person = async () => null;
                TV.data.seriesInfo = async () => ({seasons:{}, info:{}});
            });
            for (const tab of ['home', 'live', 'movies', 'movies', 'series', 'home']) {
                await page.evaluate(tab => {
                    const film = qa.catalog.movies.items[0];
                    TV.detail.open(film);
                    if (tab === 'series' || tab === 'live') TV.detail.open(qa.catalog.series.items[0], {push:true});
                    if (tab === 'live') TV.person.open({name:'Example Actor', id:123}, film);
                }, tab);
                await page.locator('.mbot__item[data-tab-id="' + tab + '"]').tap({timeout:3000});
                await page.waitForTimeout(220);
                const state = await page.evaluate(id => ({
                    current: TV.shell.current(),
                    visible: TV.$('v-' + id).classList.contains('is-on') &&
                        document.querySelector('.mbot__item.is-current').getAttribute('data-tab-id') === id,
                    overlay: TV.detail.isOpen() || TV.person.isOpen() || !!document.querySelector('.detail.is-open, .person.is-open, .mback.is-on'),
                    shell: TV.topNav() === TV.shell.screen,
                    errors: qa.errors
                }), tab);
                const label = (ios ? 'iOS' : 'Android') + ' → ' + tab;
                console.log(label, state);
                if (state.current !== tab || !state.visible || state.overlay || !state.shell || state.errors.length) {
                    failures.push(label);
                    break;
                }
            }
            await L.key(page, 'BACKSPACE');
            assert(await page.evaluate(() => !TV.detail.isOpen() && !TV.person.isOpen() && TV.topNav() === TV.shell.screen));
            await ctx.close();
        }
        assert.deepEqual(failures, []);
    } finally { await L.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
