// 1.5.0.12 audit R1: a rotation keeps the focused card of a Home row (and of a title's More Like This) on screen
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
const S={port:[720,1600],land:[1733,780]};
const where=sel=>{const c=document.querySelector(sel);if(!c)return null;const r=c.getBoundingClientRect();return {name:(c.querySelector('.card__cap')||c).textContent.slice(0,30),l:Math.round(r.left),r:Math.round(r.right),t:Math.round(r.top),b:Math.round(r.bottom),vw:document.documentElement.clientWidth,vh:innerHeight}};
const inView=p=>p&&p.l>=-2&&p.r<=p.vw+2;
for(const [a,b] of [['land','port'],['port','land']]){
 const {page,ctx}=await L.open(a);await L.mountHome(page,{first:40});
 await page.evaluate(()=>TV.shell.toView&&TV.shell.toView());
 for(let i=0;i<3;i++){ if(await page.evaluate(()=>!!document.querySelector('.rows .row .card.is-focused')))break; await L.key(page,'DOWN'); }
 await L.key(page,'RIGHT',14,80);
 await page.waitForFunction(()=>document.querySelector('.rows .row .card.is-focused')?._idx===14,null,{timeout:5000});
 const before=await page.evaluate(where,'.rows .row .card.is-focused');
 await L.setPhone(page,...S[b]);await page.waitForTimeout(700);
 const after=await page.evaluate(where,'.rows .row .card.is-focused');
 ck(a+'->'+b+' Home row: focused card on screen, same title',after&&after.name===before.name&&inView(after),{before,after});
 await ctx.close();
}
// a title's More Like This (detail strip), 9 cards in
{const {page,ctx}=await L.open('land');
 await page.evaluate(()=>{const pic='/icon.png';const sim=Array.from({length:20},(_,i)=>({id:'s'+i,title:'Sim '+i,name:'Sim '+i,kind:'movie',poster:pic+'?s'+i,year:2020}));
  TV.meta.known=()=>null;TV.meta.lookup=()=>Promise.resolve({tmdbId:5,title:'Main'});TV.meta.certs=()=>Promise.resolve(null);
  TV.meta.similar=()=>Promise.resolve(sim.map((x,i)=>({id:100+i})));TV.data.findTitles=()=>Promise.resolve(sim);
  if(TV.stremio)TV.stremio.imdbOf=()=>Promise.resolve('');
  TV.detail.open({id:'m1',title:'Main',name:'Main',kind:'movie',poster:pic,year:2020,plot:'x',url:'https://test.invalid/m1'});});
 await page.waitForTimeout(500);
 const has=await page.evaluate(()=>!!document.querySelector('#detail .detail__row'));
 if(!has){console.log('skip detail strip (no More Like This in the fixture)');}
 else{
  await L.key(page,'DOWN',1,200);await L.key(page,'RIGHT',9,100);
  await page.waitForFunction(()=>document.querySelector('#detail .detail__row .card.is-focused')?._idx===9,null,{timeout:4000});
  const before=await page.evaluate(where,'#detail .detail__row .card.is-focused');
  await L.setPhone(page,...S.port);await page.waitForTimeout(800);
  const after=await page.evaluate(where,'#detail .detail__row .card.is-focused');
  ck('land->port More Like This: focused card on screen',after&&after.name===before.name&&inView(after)&&after.t>=-2&&after.b<=after.vh+2,{before,after});
 }
 await ctx.close();}
await L.close();process.exit(fails?1:0)})();
