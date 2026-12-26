const L=require('./lib');(async()=>{let fails=0;
for(const [a,b] of [['port','land'],['land','port']]){
 const {page,ctx}=await L.open(a);await L.mountHome(page);await L.openSeeAll(page);
 const cols=await page.evaluate(()=>document.body.classList.contains('is-portrait')?3:0);
 // reach index 30 with keys: down then right
 await L.key(page,'DOWN',a==='port'?10:5,150); if(a==='land'){ /* cols measured */ }
 const before=await page.evaluate(()=>{const c=document.querySelector('.wgrid .card.is-focused');return c&&c.querySelector('.card__cap').textContent});
 const S={port:[720,1600],land:[1733,780]}[b]; await page.setViewportSize({width:S[0],height:S[1]}); await page.waitForTimeout(700);
 const r=await page.evaluate(()=>{const c=document.querySelector('.wgrid .card.is-focused'),g=document.querySelector('.wgrid .vod__grid');const cr=c.getBoundingClientRect(),gr=g.getBoundingClientRect();return {name:c.querySelector('.card__cap').textContent,top:Math.round(cr.top-gr.top),cls:document.body.className}});
 await L.key(page,'DOWN',1,300);
 const r2=await page.evaluate(()=>{const c=document.querySelector('.wgrid .card.is-focused'),g=document.querySelector('.wgrid .vod__grid');const cr=c.getBoundingClientRect(),gr=g.getBoundingClientRect();return {name:c.querySelector('.card__cap').textContent,top:Math.round(cr.top-gr.top)}});
 const ok=r.name===before&&Math.abs(r.top)<80&&Math.abs(r2.top)<80; if(!ok)fails++;
 console.log(a,'->',b,ok?'OK':'FAIL',before,JSON.stringify(r),JSON.stringify(r2));
 if(process.env.QA_SHOTS) await page.screenshot({path:process.env.QA_SHOTS+'/rot-'+a+'.png'});await ctx.close();}
await L.close();process.exit(fails?1:0)})();
