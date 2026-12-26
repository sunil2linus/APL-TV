// the title page still works by remote and touch after the patch-in-place rewrite
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
for(const dev of ['tv','port']){const {page,ctx}=await L.open(dev);
 await page.evaluate(()=>{const D=TV.data,M=TV.meta;TV.stremio.account=()=>false;
  const eps=s=>Array.from({length:6},(_,i)=>({id:'s'+s+'e'+i,season:s,episode:i+1,title:'S'+s+' Ep '+(i+1),url:'u'+i}));
  D.seriesInfo=()=>Promise.resolve({seasons:{1:eps(1),2:eps(2)},info:{}});M.known=()=>null;M.lookup=()=>Promise.resolve({tmdbId:4,title:'S',cast:[{id:1,name:'A'},{id:2,name:'B'}]});
  M.similar=()=>Promise.resolve([1]);D.findTitles=()=>Promise.resolve(qa.catalog.series.items.slice(5,15));M.certs=()=>Promise.resolve(null);M.season=()=>new Promise(()=>{});
  TV.detail.open(qa.catalog.series.items[1]);});
 await page.waitForTimeout(700);
 // My List toggle keeps focus on My List
 const nb=await page.evaluate(()=>document.querySelectorAll('.detail__btns .btn').length);
 await L.key(page,'RIGHT',nb-3,150);await L.key(page,'ENTER',1,300);
 let f=await page.evaluate(()=>({f:document.querySelector('.detail__btns .btn.is-focused').textContent,in:TV.data.inMyList(qa.catalog.series.items[1].id)}));
 ck(dev+' My List toggled, focus stays',/My List/.test(f.f)&&f.in,f);
 // down: seasons, then switch season with RIGHT, episodes show season 2
 await L.key(page,'DOWN',1,250);await L.key(page,'RIGHT',1,350);
 let e=await page.evaluate(()=>[...document.querySelectorAll('.detail__eps .ep__t')].slice(0,2).map(x=>x.textContent));
 ck(dev+' season switch shows its episodes',/S2/.test(e[0]||''),e);
 await L.key(page,'DOWN',1,250);await L.key(page,'RIGHT',2,200);
 let z=await page.evaluate(()=>({foc:(document.querySelector('.detail__eps .is-focused .ep__t')||{}).textContent}));
 ck(dev+' episode focus moves',/S2 Ep 3/.test(z.foc||''),z);
 await L.key(page,'DOWN',1,250);
 let rowFoc=await page.evaluate(()=>!!document.querySelector('.detail__row .card.is-focused'));
 ck(dev+' More Like This row reachable',rowFoc);
 await L.key(page,'ENTER',1,500);
 let t2=await page.evaluate(()=>document.querySelector('.detail__title,.detail__logo').textContent);
 await L.key(page,'BACKSPACE',1,500);
 let t3=await page.evaluate(()=>({t:(document.querySelector('.detail__title')||{}).textContent,open:document.getElementById('detail').classList.contains('is-open')}));
 const bf=await page.evaluate(()=>document.querySelector('.detail__btns .btn.is-focused').textContent);
 ck(dev+' a reopened title starts on Play',/Play/.test(bf),bf);
 ck(dev+' open a recommendation, Back returns to the series',/series 1$/.test(t3.t||'')&&t3.open&&t2!==t3.t,[t2,t3]);
 if(process.env.QA_SHOTS) await page.screenshot({path:process.env.QA_SHOTS+'/detail-nav-'+dev+'.png'});
 const errs=await page.evaluate(()=>qa.errors);ck(dev+' no script errors',!errs.length,errs);
 await ctx.close();}
await L.close();process.exit(fails?1:0)})();
