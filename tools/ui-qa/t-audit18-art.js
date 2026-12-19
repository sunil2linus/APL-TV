// 1.5.0.18 audit A1 (a new picture for the same title loads behind the old one, which stays if it fails) and M1 (a
// corrected title: in-place object change in See All, a late lookup after a corrected year, the header after a
// correction made while the filters had the focus)
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
for(const dev of ['tv','port','land']){
 // A1
 {const {page,ctx}=await L.open(dev);
  await page.route(/icon\.png\?slow/,async r=>{await new Promise(z=>setTimeout(z,600));r.continue();});
  await page.route(/icon\.png\?gone/,r=>r.fulfill({status:404,body:''}));
  await L.mountHome(page);await page.waitForTimeout(800);
  const img=(i)=>page.evaluate(i=>{const c=document.querySelectorAll('.rows .row:first-child .card')[i];const im=c&&c.querySelector('.card__img');return {keep:c&&c.__keep===1,img:im?im.src.replace(/^.*\?/,''):''}},i);
  await page.evaluate(()=>{document.querySelectorAll('.rows .row:first-child .card').forEach(c=>c.__keep=1);
   const a=Object.assign({},qaRows[0].items[1],{poster:'/icon.png?slow1'}),b=Object.assign({},qaRows[0].items[2],{poster:'/icon.png?gone2'});
   qaRows[0].items=[qaRows[0].items[0],a,b].concat(qaRows[0].items.slice(3));qaView.changed&&qaView.changed();qaView.probed&&qaView.probed();});
  const t0=Date.now();let mid=null;
  for(let k=0;k<40;k++){await page.waitForTimeout(50);const s=await img(1);if(s.img!=='a1'){break;}mid=s;}
  await page.waitForTimeout(2500);
  const end1=await img(1),end2=await img(2);
  ck(dev+' A1: the old picture stays while the new one loads, then the new one, same card',mid&&mid.img==='a1'&&end1.keep&&end1.img==='slow1',{mid,end1});
  ck(dev+' A1: a new picture that fails: the old one stays',end2.keep&&end2.img==='a2',end2);
  await ctx.close();}
 // M1 b: a late lookup after a corrected year
 {const {page,ctx}=await L.open(dev);
  const r=await page.evaluate(async()=>{const sleep=ms=>new Promise(r=>setTimeout(r,ms));
   let cb=null;const en=TV.meta.enabled,want=TV.meta.want;TV.meta.enabled=()=>true;TV.meta.want=(it,f)=>{cb=f};
   const it={id:'late1',name:'Late',title:'Late',kind:'movie',poster:'/icon.png?late'};
   const c=TV.card.poster(it);document.body.appendChild(c);c._loaded=true;c._art();
   TV.card.rebind(c,Object.assign({},it,{year:2021}));
   cb&&cb({year:1994,imdb:7.1});await sleep(400);
   TV.meta.enabled=en;TV.meta.want=want;
   return {year:c.querySelector('.card__sub').textContent,called:!!cb}});
  ck(dev+' M1: a late lookup does not put its year over a corrected one',r.called&&r.year==='2021',r);
  await ctx.close();}
 // M1 a: the same object corrected in place, in See All
 {const {page,ctx}=await L.open(dev);await L.mountHome(page);await L.openSeeAll(page);await page.waitForTimeout(600);
  await page.evaluate(()=>{const o=qaRows[0].all[0];window.qaC0=document.querySelector('.wgrid .vod__gridin > .card.is-focused');o.name='In place';o.title='In place';o.year=1990;});
  await page.waitForTimeout(1800);await page.evaluate(()=>qaView.probed&&qaView.probed());await page.waitForTimeout(2200);
  const r=await page.evaluate(()=>{const c=qaC0;return {cap:c.querySelector('.card__cap').textContent,year:c.querySelector('.card__sub').textContent,info:document.querySelector('.wgrid .wfocus__slot.is-cur .wfocus__title')?.textContent}});
  ck(dev+' M1: a title corrected in place shows on its card and in the header',r.cap==='In place'&&r.year==='1990'&&r.info==='In place',r);
  await ctx.close();}
 // M1 c: Top Rated, focus on the filters, a correction that moves the title, then Down
 if(dev==='tv'){const {page,ctx}=await L.open(dev);
  await page.evaluate(()=>TV.setPref(TV.profileKey('seeAllSort_Row A'),true));
  await L.mountHome(page);await L.openSeeAll(page);await page.waitForTimeout(600);
  await L.key(page,'UP',1,300);
  const inP=await page.evaluate(()=>!document.querySelector('.wgrid .vod__gridin > .card.is-focused'));
  await page.evaluate(()=>{const f=qaRows[0].all.slice().sort((a,b)=>b.wVote-a.wVote)[0];window.qaF=f.id;qaExtra.push(Object.assign({},f,{name:'Harbor fixed',title:'Harbor fixed',wVote:0.5,rating:0.5}));});
  await page.waitForTimeout(1800);await page.evaluate(()=>qaView.probed&&qaView.probed());await page.waitForTimeout(2200);
  await L.key(page,'DOWN',1,500);
  const r=await page.evaluate(()=>{const c=document.querySelector('.wgrid .vod__gridin > .card.is-focused');return {inP:0,cap:c&&c.querySelector('.card__cap').textContent,info:document.querySelector('.wgrid .wfocus__slot.is-cur .wfocus__title')?.textContent}});
  ck(dev+' M1: after a correction made with the filters focused, the header and the tile agree',inP&&r.cap&&r.cap===r.info,r);
  await ctx.close();}
}
await L.close();process.exit(fails?1:0)})();
