// Phase 3: grids and rows keep their cards when titles arrive or a page closes
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
const mark=sel=>`(()=>{window.__m=[...document.querySelectorAll('${sel}')];window.__m.forEach(c=>c.__keep=1);return window.__m.length})()`;
const kept=sel=>`(()=>{const now=[...document.querySelectorAll('${sel}')];return {kept:now.filter(c=>c.__keep).length,now:now.length}})()`;
for(const dev of ['tv','port']){
 // See All in Top Rated: one new title arrives (in the middle of the order)
 {const {page,ctx}=await L.open(dev);await L.mountHome(page);await L.openSeeAll(page);
  const n=await page.evaluate(()=>document.querySelectorAll('.wgrid__pills > div').length);
  // switch to Top Rated by remote: up to pills, right to the last, OK, back down
  if(dev==='tv'){await L.key(page,'UP');await L.key(page,'RIGHT',n-1,80);await L.key(page,'ENTER',1,300);await L.key(page,'DOWN',1,300);}
  else await L.tapEl(page,'.wgrid__pills > div',n-1);
  await L.key(page,'DOWN',2,200);
  const sel=await page.evaluate(()=>document.querySelector('.wgrid .card.is-focused .card__cap').textContent);
  const m0=await page.evaluate(mark('.wgrid .vod__gridin > .card'));
  await page.evaluate(()=>{qaExtra.push({id:'zz',title:'zz new',name:'zz new',kind:'movie',poster:'/icon.png?zz',year:2026,rating:8.55,wVote:8.55,plot:'p'});});
  await page.waitForTimeout(1800);   // gridSoon debounce / next update
  await page.evaluate(()=>qaView.probed&&qaView.probed());await page.waitForTimeout(2200);
  const r=await page.evaluate(kept('.wgrid .vod__gridin > .card'));
  const sel2=await page.evaluate(()=>document.querySelector('.wgrid .card.is-focused .card__cap').textContent);
  const has=await page.evaluate(()=>[...document.querySelectorAll('.wgrid .card__cap')].some(c=>c.textContent==='zz new'));
  ck(dev+' See All Top Rated: new title added, other cards kept, focus kept',has&&r.kept>=m0-1&&sel===sel2,{m0,r,sel,sel2,has});
  await ctx.close();}
 // Home row: one title added at the front
 {const {page,ctx}=await L.open(dev);await L.mountHome(page);
  const m0=await page.evaluate(mark('.rows .row:first-child .card'));
  await page.evaluate(()=>{qaRows[0].items=[{id:'new0',title:'new 0',name:'new 0',kind:'movie',poster:'/icon.png?n0',year:2026,rating:7}].concat(qaRows[0].items.slice(0,14));qaView.changed&&qaView.changed();qaView.probed&&qaView.probed();});
  await page.waitForTimeout(2500);
  const r=await page.evaluate(kept('.rows .row:first-child .card'));
  const first=await page.evaluate(()=>document.querySelector('.rows .row:first-child .card__cap').textContent);
  ck(dev+' Home row: a title added, the others keep their cards',first==='new 0'&&r.kept>=m0-2,{m0,r,first});
  await ctx.close();}
 // Movies: open a title and Back, the grid's cards stay
 {const {page,ctx}=await L.open(dev);await page.evaluate(()=>TV.shell.go('movies'));await page.waitForTimeout(800);
  await page.evaluate(()=>TV.shell.toView&&TV.shell.toView());await page.waitForTimeout(300);
  const m0=await page.evaluate(mark('#v-movies .vod__gridin > .card'));
  await L.key(page,'ENTER',1,700);await L.key(page,'BACKSPACE',1,700);
  const r=await page.evaluate(kept('#v-movies .vod__gridin > .card'));
  ck(dev+' Movies: Back from a title keeps the grid cards',m0>0&&r.kept===m0,{m0,r});
  await ctx.close();}
 // Search: one more letter keeps the cards still found
 {const {page,ctx}=await L.open(dev);await page.evaluate(()=>TV.shell.go('search'));await page.waitForTimeout(600);
  const typ=async q=>{await page.evaluate(q=>{const v=TV.views.search;v._qa=v._qa||null;},q);};
  // type through a real keyboard path if present, else set query via the field
  const ok=await page.evaluate(()=>!!document.querySelector('.search__in'));
  await page.evaluate(()=>TV.search.ask('harbor movie 1'));await page.waitForTimeout(800);
  const m0=await page.evaluate(mark('.search__in .card'));
  await page.evaluate(()=>TV.search.ask('harbor movie 12'));await page.waitForTimeout(900);
  const r=await page.evaluate(()=>{const now=[...document.querySelectorAll('.search__in .card')];const before=new Set(window.__m.map(c=>c.querySelector('.card__cap').textContent));
   const still=now.filter(c=>before.has(c.querySelector('.card__cap').textContent));return {still:still.length,kept:still.filter(c=>c.__keep).length,now:now.length}});
  ck(dev+' Search: one more letter keeps the cards of titles still found',m0>0&&r.still>0&&r.kept===r.still,{m0,r});
  await ctx.close();}
}
await L.close();process.exit(fails?1:0)})();
