// 1.5.0.18 audit U1-U3: the phone package dialog keeps the link when the package can't open pages, the reminder
// comes after an upgrade from 1.5.0.15 (its flag ignored), Settings keeps the focused row when the Install row comes
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
for(const dev of ['tv','port','land']){
 const {page,ctx}=await L.open(dev);
 const r=await page.evaluate(async(dev)=>{
  const sleep=ms=>new Promise(r=>setTimeout(r,ms)),notes=[];TV.toast=x=>notes.push(x);
  const rows=()=>[...document.querySelectorAll('#v-settings .srow')],lab=e=>e&&e.querySelector('.srow__label').textContent;
  let opened=[];APLAndroid.openLink=u=>{opened.push(u);return /^https:\/\/www\.youtube\.com\/watch\?v=/.test(u)};   // the 1.5.0.12 bridge
  APLAndroid.version=()=>'1.5.0.4';APLAndroid.isWifi=()=>true;window.TV_UPDATE_RAW='/test/';
  let delay=0;const release={body:'Aura TV 1.5.0.12 for Android',assets:[{name:'aura-tv-android.apk',size:1234,state:'uploaded'}]};
  window.fetch=async url=>{await sleep(delay);return {ok:true,status:200,text:async()=>JSON.stringify(url.includes('/releases/tags/') ? release : {version:TV.VERSION,platforms:{android:{package:'1.5.0.12'}}})}};
  // U2: the 1.5.0.15 updater left packageNotified = the package wanted; an automatic check still tells
  TV.setPref('packageNotified','1.5.0.12');TV.setPref('packageNeeded','');
  await TV.updater.check(false);await sleep(950);
  const told=/1\.5\.0\.12/.test(document.querySelector('#alert.is-open .upd__ver')?.textContent||'');
  __aplKey('keydown',TV.KEY.BACK,false);__aplKey('keyup',TV.KEY.BACK,false);await sleep(300);
  APLAndroid.version=()=>'1.5.0.12';await TV.updater.check(true);notes.length=0;
  APLAndroid.version=()=>'1.5.0.4';
  // U3: a slow check, one Down before it answers: the same row keeps the focus
  TV.setPref('packageNeeded','');
  TV.settings.openUpdates();await sleep(500);
  const ci=rows().findIndex(e=>lab(e)==='Check for Updates');
  const nav=document.querySelector('#v-settings .srow')&&document.querySelector('#v-settings .slist, #v-settings [class*=list]');
  delay=900;rows()[ci]._srowRun();
  const lst=rows()[0].parentNode;lst._sNav.setTiles(rows(),ci);
  __aplKey('keydown',TV.KEY.UP,false);__aplKey('keyup',TV.KEY.UP,false);await sleep(150);
  const fb=lst._sNav.index,before=lab(rows()[fb]);
  await sleep(1400);
  const lst2=rows()[0].parentNode,after=lab(rows()[lst2._sNav.index]),installRow=rows().some(e=>lab(e)==='Update Available');
  __aplKey('keydown',TV.KEY.BACK,false);__aplKey('keyup',TV.KEY.BACK,false);await sleep(300);
  // U1: the package dialog on a phone
  let dlg=null;
  if(dev!=='tv'){
   TV.updater.showPackage();await sleep(400);
   const box=()=>document.querySelector('#alert.is-open .alert__box');
   const btns=()=>[...box().querySelectorAll('.alert__btn')].map(x=>x.textContent);
   const url=()=>{const u=box()&&box().querySelector('.alert__url');return u&&u.textContent};
   const first={btns:btns(),url:url(),sel:getComputedStyle(box().querySelector('.alert__url')).userSelect};
   // a 1.5.0.20 package: the page button; refused anyway: the dialog comes back with the link
   APLAndroid.version=()=>'1.5.0.20';TV.updater.showPackage();await sleep(300);
   const b2=btns();[...box().querySelectorAll('.alert__btn')][0].click&&0;
   const nv=TV.topNav();nv.onSelect?0:0;
   // press OK on the first button
   __aplKey('keydown',TV.KEY.ENTER,false);__aplKey('keyup',TV.KEY.ENTER,false);await sleep(400);
   const after2={open:!!box(),btns:box()&&btns(),url:url(),msg:box()&&box().querySelector('.alert__msg').textContent};
   dlg={first,b2,after2,opened};
  }
  return {told,notes,before,after,installRow,dlg};
 },dev);
 ck(dev+' U2: reminder comes although 1.5.0.15 marked it shown',r.told,r.notes);
 ck(dev+' U3: the focused row stays when the Install row comes',r.installRow&&r.before&&r.before===r.after,{before:r.before,after:r.after,installRow:r.installRow});
 if(r.dlg){
  const d=r.dlg;
  ck(dev+' U1: an old package: no dead button, the link on screen, selectable, Copy and Code',!d.first.btns.includes('Open the Download Page')&&d.first.btns.includes('Copy the Link')&&d.first.btns.includes('Show the Code')&&/github\.com\/sunil2linus\/Aura-TV\/releases/.test(d.first.url||'')&&d.first.sel==='text',d.first);
  ck(dev+' U1: a page-opening package: the button; refused: the dialog stays with the link',d.b2[0]==='Open the Download Page'&&d.after2.open&&/releases/.test(d.after2.url||'')&&/didn't open/.test(d.after2.msg||'')&&d.opened.some(u=>/releases\/tag\/aura-tv-latest/.test(u)),d);
 }
 await ctx.close();
}
await L.close();process.exit(fails?1:0)})();
