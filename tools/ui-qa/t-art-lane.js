// 1.5.0.12 audit A2/A3: picture lane drops stale and repeated work; a long See All walk keeps its pictures bounded
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
{const {page,ctx}=await L.open('tv');
 const r=await page.evaluate(async()=>{let ran=0;const nodes=Array.from({length:30},()=>{const c=document.createElement('div'),a=document.createElement('div');c.appendChild(a);document.body.appendChild(c);return a;});
  TV.keyAt=Date.now();                                        // "moving": a small budget per frame
  nodes.forEach((a,i)=>{a._artWant='u'+i;TV.artLater(a,()=>ran++,'u'+i);TV.artLater(a,()=>ran++,'u'+i);});
  const queued=TV.artPending();
  nodes.slice(0,25).forEach(a=>{a._artWant=null;});          // 25 cards gave their picture back
  await new Promise(r=>setTimeout(r,500));
  return {queued,ran,left:TV.artPending()};});
 ck('lane: a card asking twice is queued once',r.queued===30,r);
 ck('lane: pictures for released cards are dropped, the rest put',r.ran===5&&r.left===0,r);
 await ctx.close();}
for(const dev of ['tv','port']){
 const {page,ctx}=await L.open(dev);await L.mountHome(page,{n:1000});await L.openSeeAll(page);
 for(let i=0;i<60;i++){await L.key(page,'DOWN',1,0);await page.waitForTimeout(30);}
 await page.waitForTimeout(900);
 const m=await page.evaluate(()=>({img:document.querySelectorAll('.wgrid .card__img').length,loaded:[...document.querySelectorAll('.wgrid .vod__gridin > .card')].filter(c=>c._loaded).length,foc:!!document.querySelector('.wgrid .card.is-focused .card__img')}));
 ck(dev+' See All 1,000 titles: pictures bounded after a long walk, focused one painted',m.img<=130&&m.loaded<=130&&m.foc,m);
 await ctx.close();}
await L.close();process.exit(fails?1:0)})();
