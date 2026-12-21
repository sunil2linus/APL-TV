// Real Home renderer, offline M3U fixture and simulated guide.
const L = require('./lib'), assert = require('node:assert/strict');
async function run(dev) {
    const {page:p,ctx} = await L.open(dev);
    p.setDefaultTimeout(5500);
    try {
        if (dev === 'tv') {
            const fields = await p.evaluate(async()=>{
                const D=TV.data, y=new Date().getFullYear(), orig=TV.fetchJSON, calls=[];
                const m=await D.parseM3U('#EXTM3U\n#EXTINF:-1 tvg-language="Telugu" tvg-genre="Comedy" tvg-rating="8" tvg-year="'+y+'" tvg-description="Short plot" group-title="General",First\nhttps://fixture.invalid/movie/1.mp4\n',{id:'demo'},()=>{});
                TV.fetchJSON=async url=>{
                    const action=new URL(url).searchParams.get('action');
                    calls.push(action);
                    if (!action) return {user_info:{auth:1}};
                    if (action.endsWith('_categories')) return [{category_id:1,category_name:'English'}];
                    if (action==='get_vod_streams') return [{stream_id:3,category_id:1,name:'Feature',plot:'Overview',genre:'Action',backdrop_path:['https://fixture.invalid/art.jpg']}];
                    if (action==='get_series') return [{series_id:4,category_id:1,name:'Episodes',year:y,backdrop_path:'https://fixture.invalid/still.jpg'}];
                    return [];
                };
                try {
                    const src={type:'xtream',id:'demo',name:'Demo',server:'https://fixture.invalid',user:'demo',pass:'fixture'};
                    const x=await D.loadSource(src,()=>{});
                    const round=(part,k)=>D.unpack(D.pack(part,k,'demo'),k,'demo').items[0];
                    const movie=round(x.movies,'movies'),series=round(x.series,'series'),list=round(m.movies,'movies');
                    return [movie.plot,movie.genre,movie.backdrop,series.backdrop,series.year===y,list.iptvLang,list.genre,list.rating,list.plot,calls.length];
                } finally {TV.fetchJSON=orig}
            });
            assert.deepEqual(fields,['Overview','Action','https://fixture.invalid/art.jpg','https://fixture.invalid/still.jpg',true,'telugu','Comedy',8,'Short plot',7]);
            console.log('OK M3U and Xtream metadata survive catalog packing, no per-title calls');
        }
        const titles = () => p.locator('#v-home .row__title').allTextContents();
        await p.evaluate(() => {
            for (const kind of ['movies','series']) {
                const part = qa.catalog[kind];
                part.cats[0].name = 'IN | Telugu';
                part.cats.push({...part.cats[0],id:'fx:hi'+kind,name:'Hindi '+kind});
                part.items.forEach((x,i) => {
                    x.year = new Date().getFullYear();
                    if (i % 2) x.cat = part.cats[1].id;
                });
            }
            TV.data.rebuild(); TV.homeConfig.add('te'); TV.homeConfig.add('hi');
            TV.shell.go('home',true); TV.shell.toView();
        });
        await p.waitForFunction(()=>document.querySelectorAll('#v-home .row__title').length>=5);
        const rows = await titles();
        for (const l of ['Telugu','Hindi']) for (const k of ['Movies','Series'])
            assert.ok(rows.some(t=>t.includes(l+' '+k)),JSON.stringify(rows));
        assert.equal(await p.locator('#v-home .hero__btns .btn').count(),2);
        await p.waitForFunction(()=>document.querySelector('#bg .is-poster-bg.is-on'));
        if (process.env.HOME_SHOTS) await p.screenshot({path:process.env.HOME_SHOTS+'/home-'+dev+'.png'});
        await p.evaluate(()=>{
            const D = TV.data, c = qa.catalog;
            for(const k of ['movies','series']) c[k].items=[];
            c.live.chans[1].cname=c.live.chans[1].name='ESPN Sports';
            D.rebuild(); D.toggleFav(c.live.chans[0].id); D.pushRecent(c.live.chans[2].id);
            TV.live.play=(ch,list)=>{qa.channel=[ch.id,list.length]};
            TV.shell.go('home',true); TV.shell.toView();
        });
        await p.waitForFunction(()=>document.querySelectorAll('#v-home .card--channel').length>0);
        await p.waitForTimeout(500);
        const live = await titles();
        for (const label of ['Live TV','Favorites','Recently Watched Channels','Sports'])
            assert.ok(live.includes(label),JSON.stringify(live));
        assert.equal(await p.locator('#v-home .hero__btns:visible').count(),0);
        await p.waitForFunction(()=>document.querySelector('#v-home .wfocus .is-cur .wfocus__title')?.textContent.includes('Show 0'));
        if(process.env.HOME_SHOTS) await p.screenshot({path:process.env.HOME_SHOTS+'/live-'+dev+'.png'});
        if (dev==='tv') await L.key(p,'ENTER');
        else await p.locator('#v-home .card--channel').first().tap();
        await p.waitForFunction(()=>qa.channel);
        assert.deepEqual(await p.evaluate(()=>qa.channel),['fx|live0',1]);
        assert.deepEqual(await p.evaluate(()=>qa.errors),[]);
        console.log('OK',dev,'IPTV-only language rows, hero, Live TV rows and tune');
    } finally {await ctx.close()}
}
(async()=>{for(const dev of ['tv','port','land','tablet'])await run(dev)})()
.catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await L.close();process.exit(process.exitCode||0)});
