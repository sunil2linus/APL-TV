const L=require('./lib.js');
(async()=>{const {page}=await L.open('tv');await L.mountHome(page);
const r=await page.evaluate(async()=>{const w=t=>new Promise(r=>setTimeout(r,t));
 const it=qaRows[0].items[2],o={};
 TV.data.markWatched(it,null,true); await w(600); o.on=document.querySelectorAll('.card__seen').length;
 TV.data.markWatched(it,null,false); await w(600); o.off=document.querySelectorAll('.card__seen').length;
 TV.data.setResume(it.id,{pos:300,dur:1000,item:it.id}); TV.data.resumeChanged(); await w(600); o.bar=document.querySelectorAll('.card__bar').length;
 return o;});
const ok=r.on===1&&r.off===0&&r.bar===1;console.log((ok?"PASS":"FAIL")+" watched ticks update in place "+JSON.stringify(r));if(!ok)process.exitCode=1;await L.close();})();
