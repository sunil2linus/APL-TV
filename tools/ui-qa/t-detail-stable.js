// Phase 2: the title page is made once per open and patched; nothing blinks as its parts arrive
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
for(const dev of ['tv','port']){
const {page,ctx}=await L.open(dev);
await page.evaluate(()=>{const D=TV.data,M=TV.meta,S=TV.stremio;window.dl={};
 const d=()=>{let r;const p=new Promise(x=>r=x);return {p,r}};dl.meta=d();dl.streams=d();dl.sim=d();dl.cert=d();dl.info=d();
 D.vodInfo=()=>dl.info.p;D.seriesInfo=()=>dl.info.p;M.known=()=>null;M.lookup=()=>dl.meta.p;M.similar=()=>dl.sim.p;M.certs=()=>dl.cert.p;M.byPerson=()=>new Promise(()=>{});
 D.findTitles=(p,l)=>Promise.resolve(qa.catalog.movies.items.slice(10,30));
 S.account=()=>true;S.urlFor=(t,id)=>'stremio:src:'+t+':'+id;S.imdbOf=()=>new Promise(()=>{});S.versions=(u,got)=>{dl.got=got;return dl.streams.p};
 window.obs={main:0,btn:0};new MutationObserver(rs=>{for(const r of rs)for(const n of r.removedNodes)if(n.nodeType===1){if(n.matches('.detail__main'))obs.main++;if(n.matches('.btn'))obs.btn++;}}).observe(document.getElementById('detail'),{childList:true,subtree:true});
 window.mv=qa.catalog.movies.items[5];TV.detail.open(mv);});
await page.waitForTimeout(300);
const step=async f=>{await page.evaluate(f);await page.waitForTimeout(160);};
await page.evaluate(()=>{window.__b0=document.querySelector('.detail__btns .btn')});
await step(()=>dl.info.r({info:{plot:'p',duration_secs:5400}}));
await step(()=>dl.meta.r({imdbId:'tt9',imdb:8.2,tmdbId:7,title:'X',overview:'o',cast:[{id:1,name:'A'}]}));
await step(()=>dl.got({playable:[{url:'a'}],others:[]}));
await step(()=>dl.sim.r([1,2]));
await step(()=>dl.got({playable:[{url:'a'},{url:'b'}],others:[]}));
await page.evaluate(()=>{window.badgeBefore=document.querySelector('.detail__meta .imdb')});
await step(()=>dl.cert.r({US:'PG'}));
if(dev==='tv')ck('TV IMDb badge retained when certificate arrives',await page.evaluate(()=>!!window.badgeBefore && window.badgeBefore===document.querySelector('.detail__meta .imdb') && !!document.querySelector('.detail__meta .age')));
await step(()=>dl.streams.r({playable:[{url:'a'},{url:'b'}],others:[]}));
const r=await page.evaluate(()=>({o:obs,b:[...document.querySelectorAll('.detail__btns .btn')].map(b=>b.textContent.trim()),same:document.querySelector('.detail__btns .btn')}));
ck(dev+' main panel never removed',r.o.main===0,r.o);
ck(dev+' Play button node kept through 7 arrivals',await page.evaluate(()=>document.querySelector('.detail__btns .btn')===window.__b0),r.b);
// logo seen before that fails: the name shows
await page.evaluate(()=>{TV.detail.close&&0;TV.logoSeen['/missing-logo.png']=1;const M=TV.meta;M.known=()=>({logo:'/missing-logo.png',title:'Logo Film',tmdbId:3});M.lookup=()=>new Promise(()=>{});TV.detail.open(qa.catalog.movies.items[8]);});
await page.waitForTimeout(800);
const t=await page.evaluate(()=>{const m=document.querySelector('.detail__main');const f=m.firstElementChild;return {tag:f.tagName,cls:f.className,txt:f.textContent}});
ck(dev+' failed known logo falls back to the name',t.tag!=='IMG'&&/Harbor|Logo/.test(t.txt),t);
await ctx.close();}
// series: one episode's TMDB data arrives, the other episode cards stay
{const {page,ctx}=await L.open('tv');
 await page.evaluate(()=>{const D=TV.data,M=TV.meta;window.dl={};const d=()=>{let r;const p=new Promise(x=>r=x);return {p,r}};dl.season=d();
  M.known=()=>({tmdbId:44,title:'S'});M.lookup=()=>Promise.resolve({tmdbId:44,title:'S'});M.similar=()=>Promise.resolve([]);M.certs=()=>Promise.resolve(null);M.season=()=>dl.season.p;
  const eps=Array.from({length:8},(_,i)=>({id:'e'+i,season:1,episode:i+1,title:'Ep '+(i+1),url:'u'+i}));
  D.seriesInfo=()=>Promise.resolve({seasons:{1:eps},info:{tmdb:44}});TV.stremio.account=()=>false;
  window.removedEp=0;new MutationObserver(rs=>{for(const r of rs)for(const n of r.removedNodes)if(n.nodeType===1&&n.matches('.ep'))removedEp++;}).observe(document.getElementById('detail'),{childList:true,subtree:true});
  TV.detail.open(qa.catalog.series.items[2]);});
 await page.waitForTimeout(500);
 const n0=await page.evaluate(()=>{window.__s0=document.querySelector('.detail__eps .ep');return document.querySelectorAll('.detail__eps .ep').length});
 await page.evaluate(()=>dl.season.r({eps:{3:{name:'The Third',overview:'o',still:'/icon.png?s3'}}}));await page.waitForTimeout(400);
 const r=await page.evaluate(()=>({removed:removedEp+(document.querySelector('.detail__eps .ep')===window.__s0?0:100),t:[...document.querySelectorAll('.detail__eps .ep__t')].map(e=>e.textContent).slice(0,4)}));
 ck('series: episode name patched in place, no episode card replaced',n0>0&&r.removed===0&&r.t[2]==='The Third',r);
 await ctx.close();}
await L.close();process.exit(fails?1:0)})();
