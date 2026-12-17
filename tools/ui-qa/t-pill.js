const L=require('./lib');(async()=>{let fails=0;
for(const dev of ['port','land']){for(const rowDown of [0,1,6]){
 const {page,ctx}=await L.open(dev);await L.mountHome(page,{mixed:dev==='port'&&rowDown===1});await L.openSeeAll(page);
 await L.key(page,'DOWN',rowDown,150);
 const n=await page.evaluate(()=>document.querySelectorAll('.wgrid__pills > div').length);
 await L.tapEl(page,'.wgrid__pills > div',n-1);
 const r=await page.evaluate(()=>({detail:document.querySelector('#detail.is-open,.detail.is-open')!=null,order:[...document.querySelectorAll('.wgrid__pills > div')].map(d=>d.textContent).pop()}));
 const ok=!r.detail&&/Top Rated/.test(r.order); if(!ok)fails++;
 console.log(dev,'row',rowDown,ok?'OK':'FAIL',JSON.stringify(r));await ctx.close();}}
await L.close();process.exit(fails?1:0)})();
