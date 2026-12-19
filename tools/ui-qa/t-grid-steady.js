// 1.5.0.15 audit F4 (pills come at rest, not under a still finger), F5 (corrected year / same object / See All corrections)
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
for(const dev of ['port','land']){
 const {page,ctx}=await L.open(dev);await L.mountHome(page);await L.openSeeAll(page);await page.waitForTimeout(600);
 const pos=()=>page.evaluate(()=>({pills:document.querySelectorAll('.wgrid__pills > div').length,top:Math.round(document.querySelector('.wgrid .vod__gridin > .card').getBoundingClientRect().top)}));
 const b=await page.evaluate(()=>{const r=document.querySelector('.wgrid .vod__gridin > .card.is-focused').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]});
 const c=await page.context().newCDPSession(page);
 await c.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:b[0],y:b[1]}]});
 for(let i=1;i<=8;i++){await c.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:b[0],y:b[1]-i*6}]});await page.waitForTimeout(16);}
 await page.waitForTimeout(500);const before=await pos();
 await page.evaluate(()=>{qaExtra.push({id:'ser1',title:'A series',name:'A series',kind:'series',poster:'/icon.png?ser',year:2026,rating:7});});
 await page.waitForTimeout(1800);await page.evaluate(()=>qaView.probed&&qaView.probed());await page.waitForTimeout(1500);
 const held=await pos();
 await c.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await c.detach();
 await page.waitForTimeout(2500);const after=await pos();
 ck(dev+' a series under a still finger: pills and grid stay, pills come at rest',held.pills===before.pills&&held.top===before.top&&after.pills===before.pills+2,{before,held,after});
 await ctx.close();
}
for(const dev of ['tv','port']){
 {const {page,ctx}=await L.open(dev);await L.mountHome(page);await L.openSeeAll(page);await page.waitForTimeout(600);
  await page.evaluate(()=>{window.qaC0=document.querySelector('.wgrid .vod__gridin > .card.is-focused');qaExtra.push(Object.assign({},qaC0._item,{name:'Revised',title:'Revised',year:1999}));});
  await page.waitForTimeout(1800);await page.evaluate(()=>qaView.probed&&qaView.probed());await page.waitForTimeout(2200);
  const r=await page.evaluate(()=>{const c=document.querySelector('.wgrid .vod__gridin > .card.is-focused');return {same:c===qaC0,cap:c.querySelector('.card__cap').textContent,year:c.querySelector('.card__sub').textContent,info:document.querySelector('.wgrid .wfocus__slot.is-cur .wfocus__title')?.textContent,img:!!c.querySelector('.card__img')}});
  ck(dev+' See All: a corrected title shows on its kept card and in its description',r.same&&r.cap==='Revised'&&r.year==='1999'&&r.img&&r.info==='Revised',r);
  await ctx.close();}
 {const {page,ctx}=await L.open(dev);await L.mountHome(page);
  await page.evaluate(()=>{const it=Object.assign({},qaRows[0].items[0],{name:'Corrected',title:'Corrected',year:1999});qaRows[0].items=[it].concat(qaRows[0].items.slice(1));qaView.changed&&qaView.changed();qaView.probed&&qaView.probed();});
  await page.waitForTimeout(2500);
  const a=await page.evaluate(()=>{const c=document.querySelector('.rows .row:first-child .card');return {cap:c.querySelector('.card__cap').textContent,year:c.querySelector('.card__sub').textContent}});
  ck(dev+' Home: a corrected name and year show together',a.cap==='Corrected'&&a.year==='1999',a);
  await page.evaluate(()=>{const it=qaRows[0].items[0];it.name=it.title='Revised';it.year=2001;qaRows[0].items=qaRows[0].items.slice();qaView.changed&&qaView.changed();qaView.probed&&qaView.probed();});
  await page.waitForTimeout(2500);
  const m=await page.evaluate(()=>{const c=document.querySelector('.rows .row:first-child .card');return {cap:c.querySelector('.card__cap').textContent,year:c.querySelector('.card__sub').textContent}});
  ck(dev+' Home: the same title object corrected in place shows',m.cap==='Revised'&&m.year==='2001',m);
  await ctx.close();}
}
await L.close();process.exit(fails?1:0)})();
