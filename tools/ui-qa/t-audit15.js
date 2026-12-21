// 1.5.0.12 audit: R3 (Back during the phone code's polling), A1 (a released card takes no late cover), R4 (old app package)
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
for(const dev of ['tv','port']){
 const {page,ctx}=await L.open(dev);
 // R3
 await page.evaluate(()=>{window.__q={sessions:0,polls:0,waiting:[]};
  TV.helper.session=()=>{__q.sessions++;return Promise.resolve({token:'k'+__q.sessions,urls:['http://192.0.2.1:8765/?k=k'+__q.sessions]});};
  TV.helper.pending=()=>{__q.polls++;return new Promise(r=>__q.waiting.push(r));};
  TV.helper.close=()=>{};
  TV.views.settings.openPage('phone');TV.shell.go('settings');});
 await page.waitForFunction(()=>__q.polls>0,null,{timeout:5000});
 await page.waitForTimeout(1700);
 const polls=await page.evaluate(()=>__q.polls);
 ck(dev+' QR: one question to the phone page at a time',polls===1,{polls});
 await page.evaluate(()=>TV.views.settings.backHandled());await page.waitForTimeout(250);
 await page.evaluate(()=>__q.waiting.forEach(r=>r({items:[],expired:true})));await page.waitForTimeout(500);
 const r=await page.evaluate(()=>({sessions:__q.sessions,qr:!!document.querySelector('#v-settings .qr')}));
 ck(dev+' QR: a late "expired" after Back starts no new code',r.sessions===1&&!r.qr,r);
 // A1
 const a=await page.evaluate(async()=>{let cb=null;TV.meta.enabled=()=>true;TV.meta.want=(it,f)=>{cb=f;};
  const c=TV.card.poster({id:'nop',title:'No Poster',name:'No Poster',kind:'movie'});document.body.appendChild(c);
  c._loaded=true;c._art();TV.card.release(c);
  cb({poster:'/icon.png?late'});await new Promise(r=>setTimeout(r,800));
  return {img:!!c.querySelector('.card__img'),glow:c.classList.contains('has-glow')};});
 ck(dev+' a released card takes no late fallback cover',!a.img&&!a.glow,a);
 await ctx.close();
}
// R4: the updater with an old app package and the current web part
{const {page,ctx}=await L.open('tv');
 const out=await page.evaluate(async()=>{const toasts=[];TV.toast=t=>toasts.push(String(t));TV.ANDROID=true;
  const v=JSON.parse(JSON.stringify(window.TV_BUILD));const man={version:TV.updater.running(),platforms:{android:{reinstall:'1.0.3','package':'1.5.0.12'}},scripts:[],styles:[]};
  const release={body:'Aura TV 1.5.0.12 for Android',assets:[{name:'aura-tv-android.apk',size:1234,state:'uploaded'}]};
  window.fetch=url=>Promise.resolve({ok:true,text:()=>Promise.resolve(JSON.stringify(url.includes('/releases/tags/') ? release : man))});
  const res={};
  APLAndroid.version=()=>'1.5.0.4';await TV.updater.check(true);res.old={prompt:document.querySelector('#alert.is-open .upd__ver')?.textContent,need:TV.updater.packageNeeded()};
  __aplKey('keydown',TV.KEY.BACK,false);__aplKey('keyup',TV.KEY.BACK,false);
  APLAndroid.version=()=>'1.5.0.12';await TV.updater.check(true);res.cur={toast:toasts.slice(-1)[0],need:TV.updater.packageNeeded()};
  return res;});
 ck('updater: an old package is told to install the new APK',/APK Update.*1\.5\.0\.12/.test(out.old.prompt)&&out.old.need==='1.5.0.12',out.old);
 ck('updater: the current package is up to date',/up to date/i.test(out.cur.toast)&&!out.cur.need,out.cur);
 await ctx.close();}
await L.close();process.exit(fails?1:0)})();
