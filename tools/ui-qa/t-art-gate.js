// 1.5.0.18 audit A2: a fast jump through a 1,000-title See All. Covers download a few at a time, loads for cards
// already passed don't start (or are stopped), and the selected cover comes soon after the keys stop.
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
for(const dev of ['tv','light','port']){
 const {page,ctx}=await L.open(dev==='light'?'tv':dev);
 await page.route(/icon\.png\?/,async r=>{await new Promise(z=>setTimeout(z,300));r.continue();});   // a picture takes 300 ms
 if(dev==='light')await page.evaluate(()=>{TV.SMALL=true;document.body.classList.add('is-light');});
 await page.evaluate(()=>{window.qaImg={start:0,peak:0,now:0};const I=window.Image;window.Image=function(){const im=new I();let s='';Object.defineProperty(im,'src',{get:()=>s,set:v=>{if(!v&&im.__on){im.__on=0;qaImg.now--;}s=v;if(v){im.__on=1;qaImg.start++;qaImg.now++;qaImg.peak=Math.max(qaImg.peak,qaImg.now);const d=()=>{if(im.__on){im.__on=0;qaImg.now--;}im.removeEventListener('load',d);im.removeEventListener('error',d)};im.addEventListener('load',d);im.addEventListener('error',d);}HTMLImageElement.prototype.__lookupSetter__('src').call(im,v);}});return im;};});
 await L.mountHome(page,{n:1000});await L.openSeeAll(page);await page.waitForTimeout(1500);
 await page.evaluate(()=>TV.artGate&&TV.artGate.reset());
 await L.key(page,'DOWN',60,12);
 const t0=Date.now();let t=-1;
 for(let k=0;k<60;k++){const ok=await page.evaluate(()=>{const c=document.querySelector('.wgrid .vod__gridin > .card.is-focused');return !!(c&&c.querySelector('.card__img'))});if(ok){t=Date.now()-t0;break;}await page.waitForTimeout(50);}
 await page.waitForTimeout(4000);
 const st=await page.evaluate(()=>({gate:TV.artGate?TV.artGate.stats():null,img:qaImg,cards:document.querySelectorAll('.wgrid .card--poster').length}));
 console.log('  ',dev,JSON.stringify({firstPosterMs:t,...st}));
 if(st.gate){
  // Fixture reports 4 GiB. Four or eight slots plus one focused request.
  const max=dev==='light'?5:9;
  ck(dev+': at most '+max+' covers loading at once',st.gate.peak<=max&&st.img.peak<=max+2,{gate:st.gate.peak,img:st.img.peak});
  ck(dev+': few loads finish for cards already passed',st.gate.late<=st.gate.start*0.15,st.gate);
 }
 await page.waitForTimeout(6000);
 const idle=await page.evaluate(()=>TV.artGate?TV.artGate.stats():{busy:0,waiting:0});
 ck(dev+': nothing left loading or waiting at rest',idle.busy===0&&idle.waiting===0,idle);
 ck(dev+': the selected cover within 900 ms of the last key',t>=0&&t<=900,t);
 await ctx.close();
}
await L.close();process.exit(fails?1:0)})();
