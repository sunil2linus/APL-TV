// 1.5.0.12 audit U1 (a corrected title on a kept card), U2 (Movies/Series pills when a series arrives), A2 (one tick, one cover checked)
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
for(const dev of ['tv','port']){
 // U1
 {const {page,ctx}=await L.open(dev);await L.mountHome(page);
  await page.evaluate(()=>{document.querySelectorAll('.rows .row:first-child .card').forEach(c=>c.__keep=1);
   const it=Object.assign({},qaRows[0].items[0],{name:'Updated edition',title:'Updated edition'});
   qaRows[0].items=[it].concat(qaRows[0].items.slice(1)).concat([{id:'x1',title:'x 1',name:'x 1',kind:'movie',poster:'/icon.png?x1',year:2026}]);
   qaView.changed&&qaView.changed();qaView.probed&&qaView.probed();});
  await page.waitForTimeout(2500);
  const r=await page.evaluate(()=>{const cs=[...document.querySelectorAll('.rows .row:first-child .card')];return {cap:cs[0].querySelector('.card__cap').textContent,kept:cs[0].__keep===1,others:cs.filter(c=>c.__keep).length}});
  ck(dev+' Home: a corrected name shows on the kept card',r.cap==='Updated edition'&&r.kept,r);
  await page.evaluate(()=>{const it=Object.assign({},qaRows[0].items[1],{poster:'/icon.png?newpic'});qaRows[0].items=[qaRows[0].items[0],it].concat(qaRows[0].items.slice(2));qaView.changed&&qaView.changed();qaView.probed&&qaView.probed();});
  await page.waitForTimeout(2500);
  const p=await page.evaluate(()=>{const c=document.querySelectorAll('.rows .row:first-child .card')[1];const im=c.querySelector('.card__img');return {kept:c.__keep===1,img:im?im.src:''}});
  // 1.5.0.21: the card stays, its picture swapped once the new one is ready (1.5.0.18 audit A1)
  ck(dev+' Home: a new picture for the same title replaces the old one on the kept card',p.kept&&/\?newpic$/.test(p.img),p);
  await ctx.close();}
 // U2
 {const {page,ctx}=await L.open(dev);await L.mountHome(page);await L.openSeeAll(page);
  const before=await page.evaluate(()=>[...document.querySelectorAll('.wgrid__pills > div')].map(d=>d.textContent));
  await page.evaluate(()=>{qaExtra.push({id:'ser1',title:'A series',name:'A series',kind:'series',poster:'/icon.png?ser',year:2026,rating:7});});
  await page.waitForTimeout(1800);await page.evaluate(()=>qaView.probed&&qaView.probed());await page.waitForTimeout(2200);
  const after=await page.evaluate(()=>[...document.querySelectorAll('.wgrid__pills > div')].map(d=>d.textContent));
  ck(dev+' See All: Movies and Series pills come with the first series',!before.includes('Series')&&after.includes('Series')&&after.includes('Movies'),{before,after});
  // A2
  const n=await page.evaluate(()=>{let n=0;const w=TV.data.watched;TV.data.watched=function(){n++;return w.apply(this,arguments)};
   const it=document.querySelector('.wgrid .card--poster')._item;TV.data.markWatched(it,null,true);TV.data.watched=w;return {n,cards:document.querySelectorAll('.card--poster').length,tick:!!document.querySelector('.wgrid .card--poster .card__seen')}});
  ck(dev+' one title ticked: only its covers checked',n.n>0&&n.n<=4&&n.tick,n);
  await ctx.close();}
}
await L.close();process.exit(fails?1:0)})();
