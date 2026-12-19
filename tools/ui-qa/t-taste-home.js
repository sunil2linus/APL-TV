// End-to-end Home rendering using local synthetic feeds, including returning from Detail.
const L=require('./lib'),assert=require('node:assert/strict');
(async()=>{
    const {page,ctx}=await L.open('tv');
    await page.evaluate(()=>{
        TV.save('tmdbKey','offline');
        const sample=qa.catalog.movies.items[3];
        sample.tmdb=76;
        window.homeSeed=sample;
        const mm={tmdbId:76,genreIds:[27],olang:'en',title:sample.title};
        TV.meta.known=x=>x===sample?mm:null;
        TV.meta.lookup=async x=>TV.meta.known(x);
        TV.meta.similar=async()=>[];
        TV.meta.certs=async()=>null;
        TV.data.vodInfo=async()=>({info:{}});
        TV.stremio.account=()=>false;
        qa.recCalls=0;
        TV.meta.tmdbReq=async url=>{
            const rec=url.includes('/recommendations?');
            if(rec) qa.recCalls++;
            return {total_pages:1,results:Array.from({length:16},(_,i)=>({
                id:(rec?2000:1000)+i,title:(rec?'Suggestion ':'Catalog ')+String.fromCharCode(65+i),
                original_language:'en',genre_ids:[27+i%4],vote_count:200+i,popularity:150-i,
                vote_average:8,poster_path:'/poster',backdrop_path:'/art',
                release_date:(new Date().getFullYear()-1)+'-04-15'
            }))};
        };
        TV.data.findTitles=async(k,refs)=>refs.map(r=>({id:'library'+r.id,name:r.t,title:r.t,
            src:'fx',kind:'movie',year:r.y,tmdb:r.id,_ref:r,poster:'/icon.png',backdrop:'/icon.png'}));
        TV.homeConfig.save({categories:[{kind:'lang',code:'en',type:'movies',genres:[]}],showRecommended:true});
        TV.views.home.show(); TV.shell.refreshView();
    });
    await page.waitForFunction(()=>document.querySelectorAll('#v-home .hero__dots i').length===9,null,{timeout:6000});
    assert.equal(await page.evaluate(()=>qa.recCalls),0);
    await page.evaluate(()=>TV.detail.open(homeSeed)); await page.waitForTimeout(400);
    const n=await page.locator('.detail__btns .btn').count();
    await L.key(page,'RIGHT',n-1);await L.key(page,'ENTER');await L.key(page,'BACKSPACE',1,500);
    await page.waitForFunction(()=>document.querySelector('#v-home').textContent.includes('Recommended for You'),null,{timeout:6000});
    assert.equal(await page.evaluate(()=>qa.recCalls),1);
    assert.deepEqual(await page.evaluate(()=>qa.errors),[]);
    await ctx.close();
    console.log('Home showed 9 highlights. First Like produced recommendations after Back with 1 simulated request.');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(L.close);
