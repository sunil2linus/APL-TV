// 1.5.0.15 audit F7/F8: after Check for Updates the Install row comes on the open page; the phone dialog keeps its
// buttons in sight; an unreadable package version is not called up to date
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
for(const dev of ['tv','land']){
 const {page,ctx}=await L.open(dev);
 const r=await page.evaluate(async()=>{
  const sleep=ms=>new Promise(r=>setTimeout(r,ms)),notes=[];TV.toast=x=>notes.push(x);
  const rows=()=>[...document.querySelectorAll('#v-settings .srow')],byText=s=>rows().find(x=>x.querySelector('.srow__label')?.textContent===s);
  APLAndroid.version=()=>'1.5.0.4';window.TV_UPDATE_RAW='/test/';
  const release={body:'Aura TV 1.5.0.12 for Android',assets:[{name:'aura-tv-android.apk',size:1234,state:'uploaded'}]};
  window.fetch=async url=>({ok:true,status:200,text:async()=>JSON.stringify(url.includes('/releases/tags/') ? release : {version:TV.VERSION,platforms:{android:{package:'1.5.0.12'}}})});
  TV.setPref('packageNeeded','');
  APLAndroid.installApkUpdate=undefined;TV.settings.openUpdates();await sleep(500);
  const before=!!byText('Update Available');
  byText('Check for Updates')._srowRun();await sleep(1200);
  const after=!!byText('Update Available'),note=document.querySelector('#alert.is-open .upd__ver')?.textContent;
  // No native installer on this old Android fixture. Update opens the download dialog.
  __aplKey('keydown',TV.KEY.ENTER,false);__aplKey('keyup',TV.KEY.ENTER,false);await sleep(600);
  const box=document.querySelector('.alert.is-open .alert__box')||document.querySelector('#alert.is-open .alert__box');
  const b=box&&box.getBoundingClientRect(),btns=[...(box?box.querySelectorAll('.alert__btn'):[])].map(x=>{const q=x.getBoundingClientRect();return {t:x.textContent,inView:q.bottom<=innerHeight&&q.top>=0}});
  __aplKey('keydown',TV.KEY.BACK,false);__aplKey('keyup',TV.KEY.BACK,false);await sleep(300);
  APLAndroid.version=()=>'';notes.length=0;byText('Check for Updates')._srowRun();await sleep(1200);
  return {before,after,note,btns,unknown:notes.at(-1)}});
 ck(dev+' Check for Updates: the Install row comes on the open page',!r.before&&r.after&&/1\.5\.0\.12/.test(r.note||''),r);
 ck(dev+' package dialog: every button in sight'+(dev==='land'?', the download page (or its link, 1.5.0.18 audit U1) a tap away':''),r.btns.length&&r.btns.every(b=>b.inView)&&(dev!=='land'||r.btns.some(b=>/Download|Copy the Link/.test(b.t))),r.btns);
 ck(dev+' unreadable package version: not "up to date" alone',/could not be read/.test(r.unknown||''),r.unknown);
 await ctx.close();
}
await L.close();process.exit(fails?1:0)})();
