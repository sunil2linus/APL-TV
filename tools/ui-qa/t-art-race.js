// 1.5.0.15 audit F1/F2: a card that gives its picture back and asks again gets it, whichever decode ends first;
// an empty filter result gives back the pictures of the cards that left
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
for(const dev of ['tv','port']){
 for(const reverse of [false,true]){
  const {page,ctx}=await L.open(dev);await L.mountHome(page,{n:300});
  // the See All list's first cover: its decodes are held, then finished in the order asked
  await page.evaluate(()=>{qaRows[0].all[0].poster='/icon.png?race';const im=HTMLImageElement.prototype,orig=im.decode;window.qaHeld=[];
   im.decode=function(){if(String(this.src).includes('race'))return new Promise(r=>qaHeld.push(r));return orig.call(this)};});
  await L.openSeeAll(page);await page.waitForTimeout(700);
  const first=await page.evaluate(()=>{window.qaCard=document.querySelector('.wgrid .vod__gridin > .card');return qaHeld.length});
  await L.key(page,'DOWN',14,90);await page.waitForTimeout(500);
  const released=await page.evaluate(()=>!qaCard._loaded);
  await L.key(page,'UP',14,90);await page.waitForTimeout(700);
  const second=await page.evaluate(()=>qaHeld.length);
  await page.evaluate(rev=>{if(rev){qaHeld[1]();qaHeld[0]();}else{qaHeld[0]();qaHeld[1]();}},reverse);
  await page.waitForTimeout(900);
  const r=await page.evaluate(()=>({img:!!qaCard.querySelector('.card__img'),focused:qaCard.classList.contains('is-focused'),loaded:qaCard._loaded,lane:TV.artPending()}));
  ck(dev+(reverse?' newer decode first':' older decode first')+': the cover comes back after a fast return',first===1&&released&&second===2&&r.img&&r.focused,{first,released,second,...r});
  await ctx.close();
 }
 const {page,ctx}=await L.open(dev);await L.mountHome(page);await L.openSeeAll(page);await page.waitForTimeout(900);
 await page.evaluate(()=>{window.qaCards=[...document.querySelectorAll('.wgrid .vod__gridin > .card')];});
 const had=await page.evaluate(()=>qaCards.filter(c=>c.querySelector('.card__img')).length);
 const k4=await page.evaluate(()=>[...document.querySelectorAll('.wgrid__pills > div')].findIndex(d=>d.textContent==='4K'));
 await page.evaluate(i=>document.querySelector('.wgrid__pills')._pillTap(i),k4);await page.waitForTimeout(700);
 const e=await page.evaluate(()=>({cards:document.querySelectorAll('.wgrid .vod__gridin > .card').length,kept:qaCards.filter(c=>c.querySelector('.card__img')).length}));
 ck(dev+' empty 4K result: the covers that left give their pictures back',had>0&&e.cards===0&&e.kept===0,{had,...e});
 await ctx.close();
}
await L.close();process.exit(fails?1:0)})();
