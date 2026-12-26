// Regression coverage for the ten original v114 acceptance checks.
// Uses isolated storage and offline fixtures. No account or provider required.
const L = require('./lib');
(async () => {
  const {page,ctx} = await L.open('tv');
  const out = await page.evaluate(async () => {
    const o = {};
    const wait = ms => new Promise(r => setTimeout(r,ms));
    const key = name => { __aplKey('keydown', TV.KEY[name],false); __aplKey('keyup', TV.KEY[name],false); };
    o.modules = ['configSync','simkl','mdblist','pip','multiview'].filter(x=>!!TV[x]);
    const snap = TV.configSync.buildSnapshot();
    snap.profiles.push({id:'test-kid',name:'Demo child',kids:true});
    const file = await TV.configSync.encryptExport('offline demo',snap);
    const read = await TV.configSync.decryptImport(file,'offline demo');
    const preview = TV.configSync.previewImport(read);
    const applied = TV.configSync.applyImport(read);
    const hasChild = () => TV.profiles.list().some(p=>p.id==='test-kid');
    o.restore = {previewKids:preview.kidsPreserved,reported:applied,restoredChild:hasChild(),
      storedChild: TV.load('profiles',[]).some(p=>p.id==='test-kid')};
    TV.configSync.rollbackLastImport();
    const originalHttp=TV.http;
    TV.http = async () => ({status:200,text:JSON.stringify([{title:'No local copy',imdb_id:'tt0000000',id:9012345}])});
    const list = await TV.mdblist.rowData({rowId:'demo-only',listId:'12345',availableOnly:true},false);
    o.onlyAvailable = {returned:list.items.length,unmatched:list.items.filter(i=>i._unmatched).length};
    TV.http = originalHttp;
    TV.meta.enabled=()=>true;
    TV.meta.key=()=> 'dummy';
    let calls=0;
    const fetch=TV.fetchJSON;
    TV.fetchJSON=async (url,...args)=>{if(url.includes('/credits')){calls++;return {cast:[{name:'Demo actor', character:'Demo role'}]}}return fetch(url,...args)};
    qa.time=30000;
    TV.osd.vod({url:'https://test.invalid/movie.mkv',title:'Demo',id:'demo',item:{id:'demo',kind:'movie',tmdb:1234}});
    await wait(700);
    o.playback=[];
    for (const [action,ms] of [['ENTER',1550],['ENTER',400],['PAUSE',1550],['ENTER',500]]) {
      key(action); await wait(ms);
      o.playback.push({action,state:TV.player.state(),creditCalls:calls,castVisible:!!document.querySelector('.osd__cast.is-on')});
    }
    o.tvErrors=qa.errors;
    return o;
  });
  await ctx.close();
  const phone = await L.open('port');
  await phone.page.evaluate(()=>{
    APLAndroid.supportsPiP=()=>true;
    qa.entries=0;
    APLAndroid.enterPiP=()=>{qa.entries++;return true};
    qa.frameCalls=0;
    qa.time=30000;
    TV.osd.vod({url:'https://test.invalid/movie.mkv',title:'Demo',id:'demo',item:{id:'demo',kind:'movie'},
      chapters:[{start:0,title:'A'},{start:120,title:'B'}],
      trickplay:{interval:10,urlFor:()=>{qa.frameCalls++; return '/icon.png'}}});
  });
  await phone.page.waitForTimeout(720);
  out.touchPreview=await phone.page.evaluate(()=>{
    TV.osd.previewTouchSeek(0.5);
    const r={time:document.querySelector('.osd__now').textContent,marks:document.querySelectorAll('.osd__chmark').length,
      title:document.querySelector('.osd__bchap').textContent,urlForCalls:qa.frameCalls};
    TV.osd.endTouchSeek();
    return r;
  });
  await L.tapEl(phone.page,'.pv__btn[aria-label="Picture-in-Picture"]');
  out.pip=await phone.page.evaluate(()=>{
    const r={entryCalls:qa.entries};
    TV.pip._onChange(true);
    r.barInPip=getComputedStyle(document.querySelector('.osd__bar')).display;
    TV.pip._onChange(false);
    r.afterReturn=TV.pip.active();
    TV.osd.close();
    return r;
  });
  out.phone=await phone.page.evaluate(async()=>{
    const result={};
    TV.mobile.applyViewport(1080,2400,true);
    result.styles=['--p-txt','--p-tap'].map(k=>document.documentElement.style.getPropertyValue(k));
    const top=document.querySelector('.mtop__btn'),bottom=document.querySelector('.mbot__item');
    result.topBtn=top.getBoundingClientRect().height;
    result.bottomFont=getComputedStyle(bottom).fontSize;
    result.virtualWidth=innerWidth;
    const tiles=[];
    APLAndroid.supportsNativeMultiview=()=>true;
    APLAndroid.mvPlay=(slot,url,x,y,w,h)=>{tiles.push({slot,x,y,w,h});return true};
    const channels=['a','b'].map(id=>({id,name:id,url:'https://test.invalid/'+id}));
    TV.multiview.open(channels);
    result.nativeTiles=tiles;
    result.viewport=[document.documentElement.clientWidth,document.documentElement.clientHeight];
    result.errors=qa.errors;
    TV.multiview.close();
    return result;
  });
  await phone.ctx.close();
  verify(out);
})().catch(e=>{console.error(e);process.exitCode=1}).finally(L.close);

function verify(p) {
  const checks = {
    'No uncaught fixture errors': !p.tvErrors.length && !p.phone.errors.length,
    'Child profile present in memory and storage after successful restore':
      p.restore.reported.ok && p.restore.restoredChild && p.restore.storedChild,
    'Available-only excludes unmatched titles': p.onlyAvailable.unmatched === 0,
    'OK pause opens credits': p.playback[0].state === 'PAUSED' && p.playback[0].castVisible,
    'Dedicated Pause opens credits': p.playback[2].state === 'PAUSED' && p.playback[2].castVisible,
    'OK resume dismisses credits': p.playback[3].state === 'PLAYING' && !p.playback[3].castVisible,
    'Supplied chapter tick renders': p.touchPreview.marks === 1,
    'Touch displays chapter B and requests preview at halfway': p.touchPreview.title==='B' && p.touchPreview.urlForCalls > 0,
    'PiP tap and simulated mode callbacks': p.pip.entryCalls === 1 && p.pip.barInPip === 'none' && !p.pip.afterReturn,
    'Portrait controls at 360 dp reach 13 and 48 dp': parseFloat(p.phone.bottomFont) >= 26 && p.phone.topBtn >= 96
  };
  for(const [name,pass] of Object.entries(checks)) {
    console.log(pass?'PASS':'FAIL',name);
    if(!pass) process.exitCode=1;
  }
}
