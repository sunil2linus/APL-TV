// 1.5.0.12 audit R2: after a new Top Rated title moves the focus one column, the first sideways swipe moves one cover
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
const foc=()=>{const cs=[...document.querySelectorAll('.wgrid .vod__gridin > .card')];const i=cs.findIndex(c=>c.classList.contains('is-focused'));const c=cs[i];const r=c.getBoundingClientRect();
 return {i,name:c.querySelector('.card__cap').textContent,x:r.left+r.width/2,y:r.top+r.height/2,w:cs[1].offsetLeft-cs[0].offsetLeft}};
for(const dev of ['port','land']){
 const {page,ctx}=await L.open(dev);await L.mountHome(page);await L.openSeeAll(page);
 const n=await page.evaluate(()=>document.querySelectorAll('.wgrid__pills > div').length);
 await L.tapEl(page,'.wgrid__pills > div',n-1);await page.waitForTimeout(400);
 const a=await page.evaluate(foc);
 await page.evaluate(()=>{qaExtra.push({id:'top',title:'top new',name:'top new',kind:'movie',poster:'/icon.png?top',year:2026,rating:9.9,wVote:9.9,plot:'p'});});
 await page.waitForTimeout(1800);await page.evaluate(()=>qaView.probed&&qaView.probed());await page.waitForTimeout(2200);
 const b=await page.evaluate(foc);
 ck(dev+' insert: same title, one column on',b.name===a.name&&b.i===a.i+1,{a,b});
 await L.drag(page,b.x,b.y,-b.w,0,14,16);await page.waitForTimeout(700);
 const c=await page.evaluate(foc);
 ck(dev+' first swipe after the insert moves one cover',c.i===b.i+1,{b:b.i,c:c.i,name:c.name});
 await ctx.close();
}
await L.close();process.exit(fails?1:0)})();
