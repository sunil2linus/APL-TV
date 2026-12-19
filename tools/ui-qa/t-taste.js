const L = require('./lib');
const assert = require('node:assert/strict');
async function run(dev) {
    const {page,ctx} = await L.open(dev);
    await page.evaluate(()=>{
        const mv = window.testTitle = qa.catalog.movies.items[2];
        mv.tmdb = 5678;
        TV.data.setResume(mv.id,{item:mv.id,pos:450,dur:5200});
        const m = {trailer:'example',title:mv.title,tmdbId:5678,genreIds:[28,12],olang:'en'};
        TV.meta.known=()=>m; TV.meta.lookup=async()=>m;
        TV.data.vodInfo=async()=>({info:{}}); TV.meta.similar=async()=>[];
        TV.meta.certs=async()=>null;
        mv._sUrl='stremio:test:movie:tt5678';
        mv._streams = Array.from({length:60},()=>({url:'https://test.invalid/sample'}));
        TV.detail.open(mv);
    });
    await page.waitForTimeout(400);
    const sel='.detail__btns .btn--like';
    const count=await page.locator('.detail__btns .btn').count();
    assert.ok(count>=5,'stress fixture buttons '+count);
    if(dev==='tv') await L.key(page,'RIGHT',count-1,105);
    const press=async()=>{
        if (dev==='tv') await L.key(page,'ENTER',1,300);
        else { await page.locator(sel).tap(); await page.waitForTimeout(350); }
    };
    await press();
    const state=await page.evaluate(()=>{
        const b=document.querySelector('.detail__btns .btn--like'), box=b.getBoundingClientRect();
        return {chosen:b.getAttribute('aria-pressed'),focus:b.classList.contains('is-focused'),
            list:TV.data.inMyList(testTitle.id),liked:TV.taste.liked(testTitle),within:box.x>=0 && box.right<=innerWidth && box.bottom<=innerHeight,
            labels:Array.from(b.parentNode.children).map(x=>x.textContent),width:box.width};
    });
    console.log(dev,JSON.stringify(state));
    if(process.env.AURA_QA_OUTPUT) await page.screenshot({path:process.env.AURA_QA_OUTPUT+'/'+dev+'-like.png'});
    assert.equal(state.chosen,'true'); assert.ok(state.liked && !state.list && state.within);
    if(dev==='tv') assert.ok(state.focus);
    await press();
    assert.equal(await page.locator(sel).getAttribute('aria-pressed'),'false');
    assert.deepEqual(await page.evaluate(()=>qa.errors),[]);
    await ctx.close();
}
(async()=>{for(const dev of ['tv','port','land']) await run(dev);})()
.catch(e=>{console.error(e);process.exitCode=1;}).finally(L.close);
