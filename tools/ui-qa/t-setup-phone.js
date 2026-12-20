// Exercise the real phone form and receiver. Only the LAN transport and provider responses are simulated.
const L=require('./lib'),assert=require('node:assert/strict');
global.APLTV_NO_START=true;
const {phonePage}=require('../../app/service/service');
async function run(manual){
 const {page:p,ctx}=await L.open('port',{fresh:true});
 p.setDefaultTimeout(5000);
 const tap=async(sel,t)=>{await p.locator(sel).filter({hasText:t}).first().tap();await p.waitForTimeout(350)};
 const btn=t=>tap('.frun__btn',t),row=t=>tap('#v-settings .srow',t);
 const fill=async v=>{await p.locator('.kprompt__in').fill(v);await p.locator('.kprompt__in').press('Enter');await p.waitForTimeout(450)};
 await p.waitForSelector('.frun.is-open .frun__btn');
 await p.evaluate(()=>{
   qa.sent=[];qa.closed=[];qa.keys={};qa.started=0;
   TV.helper.session=async()=>{const token='TEST'+(++qa.started);return {token,urls:['http://192.0.2.1/?k='+token]}};
   TV.helper.close=t=>{if(t)qa.closed.push(t);return Promise.resolve()};
   TV.helper.pending=async()=>qa.sent.shift()||{};
   const orig=TV.qr.canvas;
   TV.qr.canvas=(url,size)=>{const c=orig(url,size);c.dataset.lan=url;return c};
   TV.stremio.auraCall=async()=>({ok:true});
   APLAndroid.setDebridKeys=(r,t)=>{if(r!=null)qa.keys.rd=!!r;if(t!=null)qa.keys.tb=!!t};
   APLAndroid.debridStatus=()=>JSON.stringify(qa.keys);
   TV.meta.testKey=async v=>v==='fixtureKey';
   TV.data.loadSource=async s=>{qa.added=s.name};
 });
 const remote=async(mode,fields)=>{
   const url=await p.locator('canvas[data-lan]:visible').getAttribute('data-lan');
   const u=new URL(url),token=u.searchParams.get('k');
   assert.equal(u.searchParams.get('mode')||'iptv',mode);
   const phone=await ctx.newPage();
   phone.setDefaultTimeout(5000);
   let payload;
   await phone.route('**/*',r=>{
     if(r.request().url()===url)return r.fulfill({contentType:'text/html',body:phonePage('en-US',token,true)});
     if(r.request().url()===u.origin+'/submit'){payload=r.request().postDataJSON();return r.fulfill({status:200,body:'{}'});}
     return r.abort();
   });
   await phone.goto(url);
   assert.equal(await phone.locator('#iptvWrap').isVisible(),mode==='iptv');
   assert.equal(await phone.locator('#debridCard').isVisible(),mode==='debrid');
   assert.equal(await phone.locator('#tmdbCard').isVisible(),mode==='tmdb');
   if(mode==='iptv'){
     await phone.evaluate(()=>{for(const k of ['rdKey','tbKey','tmdb'])document.getElementById(k).value='hidden-autofill'});
     await phone.locator('#bm').tap();
   }
   for(const [key,val] of Object.entries(fields))await phone.locator('#'+key).fill(val);
   await phone.locator('#go').tap();await phone.waitForSelector('#done');
   assert.equal(payload.k,token);
   if(mode==='iptv')for(const k of ['rdKey','tbKey','tmdb','subdlKey','ssKey'])assert.ok(!(k in payload));
   assert.equal(payload.type,mode==='iptv'?'m3u':'key');
   await phone.close();
   await p.evaluate(it=>{delete it.k;qa.sent.push({items:[it]})},payload);
   await p.waitForSelector('.frun.is-open .frun__btn',{timeout:6800});
   assert.ok(await p.evaluate(t=>qa.closed.includes(t),token));
 };
 try{
   await btn('Edit Name');await fill('Test User');await btn('Skip');
   assert.deepEqual(await p.evaluate(()=>TV.homeConfig.get().categories),[]);
   assert.equal(await p.evaluate(()=>TV.load('auraFirstRunSteps').home),'skip');
   if(manual){
     await btn('Enter IPTV');
     await row('Type');await row('Playlist Address');await fill('https://example.invalid/test.m3u');
     await row('Name (optional)');await fill('Fixture');await row(/^Add$/);
     await btn('TorBox');await fill('demo2');
     await btn('Paste TMDB');await fill('bad');
     await btn('Paste TMDB');await fill('fixtureKey');
     await btn('Start Watching');
     assert.deepEqual(await p.evaluate(()=>[TV.firstRun.active(),qa.started,qa.added,qa.keys,TV.meta.key()]),[false,0,'Fixture',{tb:true},'fixtureKey']);
     console.log('OK manual playlist, TorBox, invalid and valid TMDB, no QR session');
     return;
   }
   await btn('Scan');
   await p.waitForSelector('canvas[data-lan]');
   await p.evaluate(()=>qa.sent.push({expired:true}));
   await p.waitForFunction(()=>qa.started===2);
   await L.setPhone(p,1733,780);
   await remote('iptv',{name:'Fixture',url:'https://example.invalid/tv.m3u'});
   assert.equal(await p.evaluate(()=>qa.added),'Fixture');
   await btn('Skip');await btn('Skip');
   await tap('.frun__top','Service Provider');
   await btn('Scan');await remote('debrid',{rdKey:'demo1',tbKey:'demo2'});
   await tap('.frun__top','TMDB Key');
   await btn('Scan');await remote('tmdb',{tmdb:'fixtureKey'});
   assert.deepEqual(await p.evaluate(()=>TV.load('auraFirstRunSteps')),{name:'done',home:'skip',iptv:'done',debrid:'done',tmdb:'done'});
   assert.equal(await p.locator('#toast').evaluate(t=>getComputedStyle(t).pointerEvents),'none');
   await btn('Start Watching');
   const st=await p.evaluate(()=>[TV.firstRun.active(),TV.firstRun.needed(),TV.topNav()?.tiles?.map(t=>t.className),qa.errors,document.querySelector('.frun.is-open')?.innerText.slice(-170)]);
   assert.ok(!st[0]&&!st[1],JSON.stringify(st));
   assert.deepEqual(await p.evaluate(()=>[TV.profiles.active().name,TV.meta.key(),qa.keys,TV.data.sources()[0].name]),['Test User','fixtureKey',{rd:true,tb:true},'Fixture']);
   console.log('OK companion form on second page, session expiry, rotation, M3U, both providers and TMDB');
   await p.evaluate(()=>{TV.settings.openProfiles()});
   await row('Add a Profile');await fill('Another');await tap('#menu.is-open .menu__item','Adult');
   assert.deepEqual(await p.evaluate(()=>TV.homeConfig.get().languages),[]);
   await row('Skip');
   assert.deepEqual(await p.evaluate(()=>[TV.meta.key(),qa.keys,TV.data.sources()[0].name,TV.firstRun.active()]),['fixtureKey',{rd:true,tb:true},'Fixture',false]);
   assert.deepEqual(await p.evaluate(()=>qa.errors),[]);
   console.log('OK shared playlist, TMDB and provider state after profile creation');
 }finally{await ctx.close()}
}
run(true).then(()=>run(false)).catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await L.close();process.exit(process.exitCode||0)});
