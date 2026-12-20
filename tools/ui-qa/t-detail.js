const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
for(const dev of ['tv','port']){
const {page,ctx}=await L.open(dev);
await page.evaluate(()=>{const D=TV.data,M=TV.meta,S=TV.stremio;window.dl={};
 const d=()=>{let r;const p=new Promise(x=>r=x);return {p,r}};dl.meta=d();dl.streams=d();
 D.vodInfo=()=>new Promise(()=>{});M.known=()=>null;M.lookup=()=>dl.meta.p;M.similar=()=>Promise.resolve([1,2,3]);D.findTitles=(p,l)=>Promise.resolve(qa.catalog.movies.items.slice(10,30));M.byPerson=()=>Promise.resolve([1]);M.certs=()=>Promise.resolve(null);
 S.account=()=>true;S.urlFor=(t,id)=>'stremio:src:'+t+':'+id;S.imdbOf=()=>new Promise(()=>{});S.versions=(u,got)=>{dl.calls=(dl.calls||0)+1;dl.got=got;return dl.streams.p};
 window.mv=qa.catalog.movies.items[3]; mv._sUrl=undefined;mv._streams=undefined;
 TV.detail.open(mv);});
await page.waitForTimeout(400);
const btns=()=>page.evaluate(()=>({b:[...document.querySelectorAll('.detail__btns .btn')].map(b=>b.textContent.trim()),f:(document.querySelector('.detail__btns .btn.is-focused')||{}).textContent}));
console.log(dev,'start',JSON.stringify(await btns()));
await L.key(page,'RIGHT',1,200);
console.log(dev,'focus',JSON.stringify(await btns()));
await page.evaluate(()=>dl.meta.r({imdbId:'tt123',tmdbId:5,title:'X',trailer:'abc',overview:'o',directors:[{id:9,name:'Dee'}],cast:Array.from({length:8},(_,i)=>({id:i+1,name:'Actor '+i}))}));
await page.waitForTimeout(400);
let b=await btns(); ck(dev+' My List stays focused after Versions/Trailer arrive',/My List/.test(b.f||''),b);
if(dev==='port'){await L.drag(page,360,1200,0,-500,14,30);await page.waitForTimeout(1200);
 const y0=await page.evaluate(()=>document.querySelector('.detail__in').style.transform);
 await page.evaluate(()=>{mv._streams=null;dl.got&&dl.got({playable:[{url:'z'}],others:[]});});await page.waitForTimeout(300);
 const y1=await page.evaluate(()=>document.querySelector('.detail__in').style.transform);
 ck('port drag position kept after late result',y0===y1&&/-[1-9]/.test(y0),[y0,y1]);}
// stale versions: close + reopen while pending
await L.key(page,'BACKSPACE',1,300);
await page.evaluate(()=>TV.detail.open(mv)); await page.waitForTimeout(300);
await page.evaluate(()=>dl.streams.r({playable:[{url:'a',name:'1080p'},{url:'b',name:'720p'}],others:[]}));
await page.waitForTimeout(400);
b=await btns(); ck(dev+' reopened page shows the playlist and both streams',b.b.some(t=>/^Versions\s*\(3\)$/.test(t)),b);
await ctx.close();}
await L.close();process.exit(fails?1:0)})();
