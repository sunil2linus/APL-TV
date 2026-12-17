// Phase 5: Guide, Live TV list and the live bar keep their rows and icons
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
const watch=sel=>`(()=>{window.__rm=0;const t=document.querySelectorAll('${sel}');new MutationObserver(rs=>{for(const r of rs)for(const n of r.removedNodes)if(n.nodeType===1&&(n.matches('${sel}')||n.querySelector&&n.querySelector('${sel}')))window.__rm++;}).observe(document.body,{childList:true,subtree:true});return t.length})()`;
for(const dev of ['tv','land']){
 {const {page,ctx}=await L.open(dev);await page.evaluate(()=>TV.shell.go('guide'));await page.waitForTimeout(800);
  await page.evaluate(()=>{TV.shell.toView&&TV.shell.toView();TV.views.guide.enter&&TV.views.guide.enter();});await page.waitForTimeout(300);
  await L.key(page,'DOWN',1,300);
  const n=await page.evaluate(watch('.grow'));
  await L.key(page,'DOWN',1,300);
  const r=await page.evaluate(()=>({rm:window.__rm,foc:!!document.querySelector('.gcell.is-focused')}));
  ck(dev+' Guide: one Down inside the drawn rows replaces none',n>0&&r.rm===0&&r.foc,{n,r});
  await L.key(page,'DOWN',30,60);await page.waitForTimeout(300);
  const r2=await page.evaluate(()=>{const f=document.querySelector('.gcell.is-focused');const b=f&&f.getBoundingClientRect();return {foc:!!f,y:b&&Math.round(b.top),h:innerHeight}});
  ck(dev+' Guide: 30 Downs, focus still on screen',r2.foc&&r2.y>0&&r2.y<r2.h,r2);
  await ctx.close();}
 if(dev==='tv'){const {page,ctx}=await L.open(dev);await page.evaluate(()=>TV.shell.go('live'));await page.waitForTimeout(900);
  const n=await page.evaluate(watch('.tvlive__ch'));
  await page.evaluate(()=>{TV.views.live.refresh&&TV.views.live.refresh();});await page.waitForTimeout(900);
  const r=await page.evaluate(()=>window.__rm);
  ck('Live TV: a guide refresh keeps the channel rows',n>0&&r===0,{n,r});
  await ctx.close();}
 {const {page,ctx}=await L.open(dev);
  await page.evaluate(()=>{const c=qa.catalog.live.chans;TV.osd.live(c[0],c.slice(0,5),()=>{},()=>{});});await page.waitForTimeout(700);
  await page.evaluate(()=>{document.getElementById('osd').classList.add('is-shown');window.__logo=document.querySelector('.osd__logo');});
  await L.key(page,'LEFT',1,250);await page.evaluate(()=>{window.__logo=document.querySelector('.osd__logo');});await L.key(page,'RIGHT',1,250);await L.key(page,'RIGHT',1,250);
  const r=await page.evaluate(()=>({same:document.querySelector('.osd__logo')===window.__logo,icons:document.querySelectorAll('.osd__liveicons .pv__btn').length,foc:[...document.querySelectorAll('.osd__liveicons .pv__btn')].findIndex(b=>b.classList.contains('is-focused'))}));
  ck(dev+' live bar: moving into the icons keeps the logo, focus moves',r.same&&r.icons>0&&r.foc===1,r);
  await ctx.close();}
}
await L.close();process.exit(fails?1:0)})();
