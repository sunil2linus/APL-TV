// First-run and profile flows with isolated storage and a synthetic second phone.
const L=require('./lib'), assert=require('node:assert/strict');
async function run(dev){
 const {page:p,ctx}=await L.open(dev,{fresh:true}), tv=dev==='tv';
 const wait=ms=>p.waitForTimeout(ms), key=k=>L.key(p,k,1,170);
 p.setDefaultTimeout(5000);
 const tap=async (sel,label)=>{
   const el=p.locator(sel).filter({hasText:label}).first();
   await el.waitFor({state:'visible'});
   if(tv){
     for(let i=0;i<30&&!await el.evaluate(e=>e.classList.contains('is-focused'));i++)
       await key(sel==='.frun__btn'?'RIGHT':'DOWN');
     assert.ok(await el.evaluate(e=>e.classList.contains('is-focused')),label.toString());
     await key('ENTER');
   }else {await el.tap();await wait(320);}
 };
 const btn=t=>tap('.frun__btn',t),row=t=>tap('#v-settings .srow',t),menu=t=>tap('#menu.is-open .menu__item',t);
 const back=async()=>tv?key('BACKSPACE'):tap('.frun__pill.is-on','Back');
 const ready=()=>p.waitForSelector('.frun.is-open .frun__btn');
 try{
   if(dev==='tablet')await L.setPhone(p,1536,2048);
   await ready();
   await p.evaluate(()=>{
     qa.sent=[];qa.closed=[];qa.keys={};qa.qcount=0;
     TV.helper.session=async()=>{const token='QA'+(++qa.qcount);return {token,urls:['http://192.0.2.1/?k='+token]}};
     TV.helper.close=t=>{if(t)qa.closed.push(t);return Promise.resolve()};
     TV.helper.pending=async()=>qa.sent.shift()||{};
     const canvas=TV.qr.canvas;
     TV.qr.canvas=(url,size)=>{const c=canvas(url,size);c.dataset.mode=new URL(url).searchParams.get('mode')||'iptv';return c};
     TV.stremio.auraCall=async()=>({ok:true});
     APLAndroid.setDebridKeys=(r,t)=>{if(r!=null)qa.keys.rd=!!r;if(t!=null)qa.keys.tb=!!t};
     APLAndroid.debridStatus=()=>JSON.stringify(qa.keys);
     TV.meta.testKey=async v=>v==='fixtureKey';
   });
   await btn('Keep');
   assert.deepEqual(await p.evaluate(()=>TV.homeConfig.get().languages),[]);
   assert.equal(await p.locator('.frun__btn').first().textContent(),'Customize Languages & Genres');
   await btn('Customize');
   await row('Add Language');await menu('Telugu');await back();await ready();
   assert.equal(await p.evaluate(()=>TV.homeConfig.get().languages.length),1);
   assert.deepEqual(await p.evaluate(()=>TV.homeConfig.get().languages.map(l=>l.code)),['te']);
   assert.equal(await p.evaluate(()=>qa.qcount),0);
   await btn(tv?'from Phone':'Scan');
   await p.waitForSelector('canvas[data-mode=iptv]');
   await back();await ready();
   assert.ok(await p.evaluate(()=>qa.closed.includes('QA1')));
   await btn(tv?'with Remote':'Enter IPTV');await back();await ready();
   await btn('Media Server');await back();await ready();
   console.log('OK',dev,'fresh install, languages, QR cancellation, manual IPTV and media server routes');
   await btn('Skip');
   if(!tv){
     assert.equal(await p.evaluate(()=>qa.qcount),1);
     await btn('Real-Debrid');await tap('#alert.is-open .alert__btn','Cancel');
     await btn('Scan');
   }
   const qr=async(mode,item)=>{
     const c=p.locator('canvas[data-mode='+mode+']');
     await c.waitFor();
     if(process.env.QA_SHOTS)await p.screenshot({path:process.env.QA_SHOTS+'/'+dev+mode+'.png'});
     const b=await c.boundingBox(),v=p.viewportSize();
     assert.ok(b.width>100&&b.x>=0&&b.y>=0&&b.x+b.width<=v.width+1&&b.y+b.height<=v.height+1,JSON.stringify([b,v]));
     await p.evaluate(it=>qa.sent.push({items:[it]}),item);
     await c.waitFor({state:'hidden',timeout:6500});
     await ready();
   };
   await qr('debrid',{type:'key',rdKey:'fixture1',tbKey:'fixture2'});
   assert.deepEqual(await p.evaluate(()=>qa.keys),{rd:true,tb:true});
   if(!tv)await btn('Scan');
   await qr('tmdb',{type:'key',tmdb:'fixtureKey'});
   await btn('Start Watching');
   assert.deepEqual(await p.evaluate(()=>[TV.firstRun.needed(),TV.firstRun.active(),TV.shell.current()]),[false,false,'home']);
   console.log('OK',dev,'both provider keys, TMDB, Start Watching');
   await p.evaluate(()=>{
     qa.parent=JSON.stringify(TV.homeConfig.get());
     qa.shared=JSON.stringify([TV.meta.key(),TV.data.sources(),qa.keys,TV.load('auraFirstRunSteps')]);
     TV.settings.openProfiles();
     if(__DEV==='tv')TV.editText=o=>o.onDone('Pat');
   });
   const create=async kids=>{
     await row('Add a Profile');
     if(!tv){
       await p.locator('.kprompt__in').fill(kids?'Junior':'Pat');
       await p.locator('.kprompt__in').press('Enter');await wait(350);
     }
     await menu(kids?'Kids':'Adult');
     assert.equal(await p.evaluate(()=>TV.profiles.active().kids),kids);
     assert.equal(await p.locator('.frun.is-open').count(),0);
     await p.waitForSelector('#v-settings .srow:has-text("Add Language")');
     assert.deepEqual(await p.evaluate(()=>TV.homeConfig.get().languages),[]);
   };
   await create(false);
   await row('Add Language');await menu('English');
   assert.equal(await p.evaluate(()=>TV.homeConfig.get().languages.length),1);
   if(tv)await key('BACKSPACE');else await row('Done');
   assert.equal(await p.evaluate(()=>TV.shell.current()),'home');
   await p.evaluate(()=>{qa.adult=TV.profiles.activeId();TV.profiles.switchTo('default');});
   assert.ok(await p.evaluate(()=>qa.parent===JSON.stringify(TV.homeConfig.get())));
   await p.evaluate(()=>{TV.profiles.update('default',{pin:'1234'});TV.settings.openProfiles()});
   await create(true);
   if(tv)await row('Skip');else await key('BACKSPACE');
   assert.deepEqual(await p.evaluate(()=>TV.homeConfig.get().languages),[]);
   assert.ok(await p.evaluate(()=>TV.shell.current()==='home'&&TV.profiles.settingsLocked()));
   assert.ok(await p.evaluate(()=>qa.shared===JSON.stringify([TV.meta.key(),TV.data.sources(),qa.keys,TV.load('auraFirstRunSteps')])));
   await p.evaluate(()=>TV.profiles.switchTo(qa.adult));await key('BACKSPACE');
   assert.ok(await p.evaluate(()=>TV.profiles.active().kids));
   assert.deepEqual(await p.evaluate(()=>qa.errors),[]);
   console.log('OK',dev,'adult and Kids setup, scoped languages, Done/Back, PIN cancellation and shared data');
 }catch(e){
   console.error(dev,await p.evaluate(()=>[document.body.className,TV.shell.current(),document.querySelector('.frun.is-open')?.innerText.slice(-360),document.querySelector('#v-settings')?.innerText.slice(0,220),document.querySelector('#alert.is-open')?.innerText,document.querySelector('#menu.is-open')?.innerText.slice(0,80),qa.errors]));
   if(process.env.QA_SHOTS)await p.screenshot({path:process.env.QA_SHOTS+'/'+dev+'.png'});
   throw e;
 }finally{await ctx.close()}
}
(async()=>{for(const d of process.argv.length>2?process.argv.slice(2):['tv','port','land','tablet'])try{await run(d)}catch(e){console.error('FAIL',d,e.message,e.stack?.split('\n').slice(-4));process.exitCode=1}await L.close()})().catch(e=>{console.error(e);process.exit(1)});
