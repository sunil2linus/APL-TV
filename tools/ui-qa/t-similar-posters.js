// First-open poster path through TMDB recommendations, catalog matches and the real Detail row.
const L=require('./lib'), assert=require('node:assert/strict'), path=require('node:path');
async function run(dev) {
    const {page,ctx}=await L.open(dev);
    const urls=[];
    await page.route('https://image.tmdb.org/**',route=>{
        urls.push(route.request().url());
        return route.fulfill({path:path.join(__dirname,'../../app/icon.png'),contentType:'image/png'});
    });
    await page.evaluate(()=>{
        const M=TV.meta,D=TV.data,x=qa.catalog.movies.items[2];
        M.setKey('fixture');
        const detail={tmdbId:1000,title:x.title,genreIds:[12]};
        M.known=it=>it===x?detail:null;
        M.lookup=async it=>M.known(it);
        M.certs=async()=>null;
        qa.cold=0; M.want=()=>{qa.cold++;};
        D.vodInfo=async()=>({info:{}});
        TV.fetchJSON=async u=>({results:u.includes('/recommendations')&&u.includes('page=1')?
            [1,2,3].map(id=>({id:1000+id,title:'Synthetic suggestion '+id,release_date:'2025-03-02',
                genre_ids:[12],poster_path:'/cover'+id+'.jpg'})):[]});
        const find=D.findTitles;
        D.findTitles=async (kind,list)=>{
            const S=TV.stremio, old=S.account;
            S.account=()=>({id:'fake'}); S.knownHas=()=>true; S.rememberTmdb=()=>{};
            try {
                await find(kind,[{id:1001,t:'Synthetic suggestion 1',y:2025}]); // already cached without art
                const matches=await find(kind,list);
                if(matches[1]) matches[1].poster='/missing-provider.jpg';
                return matches;
            } finally { S.account=old; }
        };
        TV.detail.open(x);
    });
    const row=page.locator('.detail__row').filter({hasText:'More Like This'}).first();
    await row.waitFor({state:'attached',timeout:4500});
    await page.waitForTimeout(1200);
    const art=await row.locator('.card__img').count();
    const info=await page.evaluate(()=>({cold:qa.cold,errors:qa.errors}));
    console.log(dev,art,'posters on first open',urls.length,'image requests',info);
    assert.equal(art,3);
    assert.equal(new Set(urls).size,3);
    assert.equal(urls.length,3);
    assert.deepEqual(info,{cold:0,errors:[]});
    await ctx.close();
}
(async()=>{for(const dev of ['tv','port','land']) await run(dev);})()
.catch(e=>{console.error(e);process.exitCode=1;}).finally(L.close);
