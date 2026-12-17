// See All on a phone: once the covers are scrolled the top bar slides away and the name, filters and plot move up
// into its room, held upright as well as sideways (portrait kept them under the empty bar); the name stays one line
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
for(const dev of ['port','land']){
 const {page,ctx}=await L.open(dev);await L.mountHome(page);await L.openSeeAll(page);await page.waitForTimeout(600);
 const pos=()=>page.evaluate(()=>{const t=s=>{const e=document.querySelector(s);return e?Math.round(e.getBoundingClientRect().top):null};
  const h=document.querySelector('.wgrid .wgrid__head');const bar=document.querySelector(document.body.classList.contains('is-portrait')?'.mtop':'.top');
  return {scrolled:document.body.classList.contains('is-scrolled'),head:t('.wgrid .wgrid__head'),info:t('.wgrid .wgrid__info'),grid:t('.wgrid .vod__grid'),
   headH:Math.round(h.getBoundingClientRect().height),
   barBottom:bar?Math.round(bar.getBoundingClientRect().bottom):0};});
 await page.evaluate(()=>{const h=document.querySelector('.wgrid .wgrid__head');h.firstChild.textContent='Latest Indonesian Movies ';h.querySelector('.wgrid__n').textContent='81 titles · more as you scroll down';});
 const a=await pos();
 const b=await page.evaluate(()=>{const r=document.querySelector('.wgrid .vod__gridin > .card.is-focused').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]});
 await L.drag(page,b[0],b[1]+200,0,-420,14,16);await page.waitForTimeout(900);
 const s=await pos();
 ck(dev+' scrolled: bar gone, plot and filters moved up into its room',s.scrolled&&s.info<a.info-60&&s.head<a.head-60&&s.barBottom<=8,{a,s});
 if(dev==='port')ck(dev+' name and count stay on one line',a.headH<60,a);
 await ctx.close();
}
await L.close();process.exit(fails?1:0)})();
