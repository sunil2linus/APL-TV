// 1.5.0.23 audit A4 (P1): a See All whose pictures never answer, then Back and another row's See All: the second grid
// gets its covers at once, as the first grid's loads are given back when it closes (they used to hold every slot)
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
for(const dev of ['tv','port']){
 const {page,ctx}=await L.open(dev);
 // row A's covers past the 15 on Home never answer (Home's own covers still load)
 await page.route(/icon\.png\?a\d+/,r=>{const n=+/\?a(\d+)/.exec(r.request().url())[1];if(n<15)r.continue();});
 await L.mountHome(page,{n:400});await L.openSeeAll(page);await page.waitForTimeout(500);
 await L.key(page,'DOWN',2,200);await page.waitForTimeout(300);
 await L.key(page,'ESC',1,300);
 await L.key(page,'DOWN',1,200);for(let i=0;i<20;i++)await L.key(page,'RIGHT',1,40);
 await L.key(page,'ENTER',1,0);await page.waitForTimeout(1150);
 const r=await page.evaluate(()=>{const g=document.querySelector('.wgrid'),f=g&&g.querySelector('.card.is-focused'),s=TV.artGate.stats();
  return {row:g&&g.querySelector('.wgrid__head').textContent.slice(0,5),imgs:g?g.querySelectorAll('.card__img').length:-1,focImg:!!(f&&f.querySelector('.card__img')),busy:s.busy}});
 ck(dev+': the next See All has its covers after a stalled one closed',r.row==='Row B'&&r.focImg&&r.imgs>=(dev==='tv'?28:12)&&r.busy===0,r);
 await ctx.close();}
await L.close();process.exit(fails?1:0)})();
