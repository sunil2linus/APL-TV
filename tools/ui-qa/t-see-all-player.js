// Real view and player JS with the offline Android bridge. No account or network.
const assert = require('node:assert/strict');
const L = require('./lib');
async function run(dev) {
    const {page,ctx} = await L.open(dev);
    await L.mountHome(page);
    await page.evaluate(() => {
        const a = qaRows[0].all;
        Object.assign(a[0], {plot:'', sid:'test'});
        Object.assign(a[1], {plot:'', virtual:true, tmdb:'732'});
        TV.data.vodInfo = async () => ({info:{description:'From provider'}});
        TV.meta.enabled = () => true;
        TV.meta.lookup = it => it === a[1] ? new Promise(ok => {qa.finish=ok;}) : Promise.resolve(null);
    });
    assert.ok(await L.openSeeAll(page));
    const current = '.wgrid .wfocus__slot.is-cur .wfocus__plotin';
    assert.equal(await page.locator(current).textContent(), 'From provider');
    if (dev === 'tv') {
        const room = await page.evaluate(() => {
            const rect = s => document.querySelector('.wgrid '+s).getBoundingClientRect();
            return rect('.card.is-focused').top - rect('.vod__grid').top;
        });
        assert.ok(room >= 50, 'focus top clearance '+room);
    }
    await L.key(page,'RIGHT',1,190);
    await L.key(page,'RIGHT',1,150);
    await page.evaluate(() => qa.finish({overview:'Wrong previous title'}));
    assert.equal(await page.locator(current).textContent(),'Plot of a 2');
    await page.evaluate(() => {
        const x = qaRows[0].all[2];
        const original = qaRows.map;
        qaRows.map = function (cb) {
            const out = original.call(this,cb);
            if (TV.data.inMyList(x.id)) out.push({title:'My List',items:[x],all:[x]});
            return out;
        };
        TV.data.toggleMyList(x.id);
        TV.topNav().key(TV.KEY.RETURN);
    });
    await page.waitForFunction(() => !document.querySelector('.wgrid') && document.querySelector('.rows').textContent.includes('My List'), null, {timeout:2500});
    await page.evaluate(() => {
        APLAndroid.supportsExoSdr=()=>true;
        TV.setPref('vodPlayer','media3');
        TV.shell.go('settings',true);
    });
    await page.waitForTimeout(400);
    await page.locator('#v-settings .set2__cat').filter({hasText:'Playback & Video'}).evaluate(el=>el._catRun());
    const labels = () => page.locator('#v-settings .srow__label').allTextContents();
    assert.ok(!(await labels()).includes('SDR paper white'));
    const pick = async index => page.evaluate(index => {
        const engine = [...document.querySelectorAll('#v-settings .srow')].find(row=>row.querySelector('.srow__label')?.textContent==='VOD Player Engine');
        const old=TV.menu;
        TV.menu = (title,items)=>items[index].run();
        engine._srowRun();
        TV.menu=old;
    }, index);
    await pick(1);
    assert.ok((await labels()).includes('SDR paper white'));
    assert.ok(!(await labels()).some(label=>label.startsWith('Dolby Vision Profile 7')));
    await pick(0);
    assert.ok(!(await labels()).includes('SDR paper white'));
    await page.evaluate(() => {
        TV.osd.vod({title:'Test',url:'https://test.invalid/m.mkv',id:'x',item:{id:'x',kind:'movie'}});
    });
    await page.waitForTimeout(550);
    await page.evaluate(()=>{qa.time=75000;__aplEvent('time',qa.time);});
    await L.key(page,'INFO');
    assert.match(await page.locator('.osd__pop.is-info .is-focused b').textContent({timeout:1500}), /experimental/);
    await L.key(page,'ENTER',1,500);
    assert.deepEqual(await page.evaluate(()=>[TV.player.comparisonEngine(),TV.pref('vodPlayer'),TV.player.position()]),['exo_sdr','media3',75]);
    await L.key(page,'INFO');
    assert.match(await page.locator('.osd__pop.is-info .is-focused b').textContent({timeout:1500}), /default/);
    await L.key(page,'ENTER',1,500);
    assert.equal(await page.evaluate(()=>TV.player.comparisonEngine()),'media3');
    await page.evaluate(() => {
        TV.osd.close();
        qa.attempts=0;
        APLAndroid.resolveDebridAsync = id => {
            qa.attempts++;
            __auraCb(id,{error:'TorBox error (403): API feature not available on your plan.'});
        };
        const url = 'debrid://tb/'+'b'.repeat(40);
        TV.osd.vod({title:'Plan',url,id:'denied',item:{id:'denied',kind:'movie'},alts:[{url}]});
    });
    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(()=>qa.attempts),1);
    assert.ok(await page.locator('#osd').getByText('TorBox denied API access',{exact:true}).isVisible());
    assert.deepEqual(await page.evaluate(()=>qa.errors),[]);
    console.log(dev,'See All, settings and Stream Info checks passed');
    await ctx.close();
}
(async()=>{for (const dev of ['tv','port','land']) await run(dev);})()
    .catch(e=>{console.error(e);process.exitCode=1;}).finally(L.close);
