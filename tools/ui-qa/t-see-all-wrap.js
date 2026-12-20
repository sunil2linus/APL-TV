// See All has linear horizontal navigation, including a partially filled last row.
const L=require('./lib'),assert=require('node:assert/strict');
async function test(dev){
    const {page,ctx}=await L.open(dev);
    try{
        await L.mountHome(page,{n:19});
        assert.ok(await L.openSeeAll(page));
        const idx=()=>page.locator('.wgrid .card.is-focused').evaluate(c=>c._wgridIdx);
        const cols=await page.evaluate(()=>{
            const cells=[...document.querySelectorAll('.wgrid .vod__gridin > .card')];
            return cells.findIndex(c=>c.offsetTop>cells[0].offsetTop+10);
        });
        assert.ok(cols>1&&cols<19);
        const move=async(dir,n=1)=>L.key(page,dir,n,95);
        await move('LEFT');assert.equal(await idx(),0);
        await move('RIGHT',cols);assert.equal(await idx(),cols);
        await move('LEFT');assert.equal(await idx(),cols-1);
        await move('RIGHT');assert.equal(await idx(),cols);
        const lastStart=Math.floor(18/cols)*cols;
        await move('RIGHT',lastStart-cols);assert.equal(await idx(),lastStart);
        await move('LEFT');assert.equal(await idx(),lastStart-1);
        await move('RIGHT',19-lastStart);assert.equal(await idx(),18);
        await move('RIGHT');assert.equal(await idx(),18);
        await move('BACKSPACE');await page.waitForSelector('.wgrid',{state:'hidden',timeout:2000});
        assert.deepEqual(await page.evaluate(()=>qa.errors),[]);
        console.log('PASS',dev,cols,'columns, row crossings, partial last row, bounds and Back');
    }finally{await ctx.close()}
}
(async()=>{for(const dev of ['tv','port','land','tablet'])await test(dev)})()
.catch(e=>{console.error(e);process.exitCode=1}).finally(L.close);
