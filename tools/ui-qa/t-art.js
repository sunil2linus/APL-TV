// Phase 4: pictures first for the focused card, released far away, Home rows load near the focus only
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
for(const dev of ['tv','port']){
 {const {page,ctx}=await L.open(dev);await L.mountHome(page,{n:264,extraRows:8});
  await page.waitForTimeout(600);const imgs=await page.evaluate(()=>[...document.querySelectorAll('.rows .card')].filter(c=>c._loaded).length);
  ck(dev+' Home with 10 rows loads only the rows near the focus',imgs>0&&imgs<=45,{imgs});
  await L.openSeeAll(page);await page.waitForTimeout(500);
  // 14 fast Downs
  for(let i=0;i<14;i++){await L.key(page,'DOWN',1,0);await page.waitForTimeout(89);}
  await page.waitForTimeout(60);
  const r=await page.evaluate(()=>{const c=document.querySelector('.wgrid .card.is-focused');return {img:!!(c&&c.querySelector('.card__img')),art:TV.artPending?TV.artPending():-1}});
  ck(dev+' See All: focused card has its picture right after 14 fast Downs',r.img,r);
  // walk to the end, mounted pictures stay bounded
  for(let i=0;i<80;i++){await L.key(page,'DOWN',1,0);await page.waitForTimeout(40);}
  await page.waitForTimeout(800);
  const m=await page.evaluate(()=>{const f=document.querySelector('.wgrid .card.is-focused');return {img:document.querySelectorAll('.wgrid .card__img').length,cards:document.querySelectorAll('.wgrid .vod__gridin > .card').length,at:f?f._wgridIdx:-1}});
  // 1.5.0.24: See All keeps one band of lines around the focus, so the walk is checked by where the focus got to
  ck(dev+' See All: pictures bounded after a 264-title walk',m.img<=120&&m.at>=200,m);
  await ctx.close();}
 if(dev==='tv'){const {page,ctx}=await L.open(dev);await L.mountHome(page,{first:60});
  await page.evaluate(()=>TV.shell.toView&&TV.shell.toView());
  for(let i=0;i<3;i++){ if(await page.evaluate(()=>!!document.querySelector('.rows .row .card.is-focused')))break; await L.key(page,'DOWN'); }
  for(let i=0;i<32;i++){await L.key(page,'RIGHT',1,50);} await page.waitForTimeout(600);
  const out=await page.evaluate(()=>{const c=document.querySelector('.rows .row .card');return {img:!!c.querySelector('.card__img'),fb:getComputedStyle(c.querySelector('.card__fallback')).display,glow:c.classList.contains('has-glow')}});
  ck('row: a released card shows its name, no glow',!out.img&&out.fb!=='none'&&!out.glow,out);
  for(let i=0;i<32;i++){await L.key(page,'LEFT',1,50);} await page.waitForTimeout(500);
  const back=await page.evaluate(()=>{const c=document.querySelector('.rows .row .card');return {img:!!c.querySelector('.card__img')}});
  ck('row: walking back brings its picture again',back.img,back);
  await ctx.close();}
}
await L.close();process.exit(fails?1:0)})();
