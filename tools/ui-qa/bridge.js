// init script: Android bridge stand-in + isolated storage. window.__DEV = 'tv' | 'phone'
(function(){
const dev=window.__DEV||'tv', phone=dev!=='tv';
const mem=new Map();
Object.defineProperty(window,'localStorage',{value:{get length(){return mem.size},getItem:k=>mem.has(k)?mem.get(k):null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k),clear:()=>mem.clear(),key:i=>[...mem.keys()][i]}});
const set=(k,v)=>localStorage.setItem('apltv.'+k,JSON.stringify(v));
set('prefs',{setupDone:window.__fresh?0:1,autoUpdate:false,crashReports:'off',sounds:false,startTab:'home',language:'en',autoPreview:false});
if(!window.__fresh) set('auraFirstRunV2',1);
if(!window.__fresh) set('sources',[{type:'m3u',id:'fx',name:'Fixture',url:'https://test.invalid/list',at:Date.now()}]);
const qa=window.qa={errors:[],time:0,stream:''};
addEventListener('error',e=>qa.errors.push(String(e.message).slice(0,200)));
const noop=()=>{};
window.APLAndroid=new Proxy({viewportInfo:()=>JSON.stringify({w:innerWidth,h:innerHeight,mobile:phone,tv:!phone}),isTv:()=>!phone,supportsPiP:()=>phone,setAutoPiPEnabled:on=>{qa.pipEnabled=on},version:()=>'1.5.0.0',
 memory:()=>'{"total":4096}',debridStatus:()=>'{}',canUhd:()=>false,request:()=>'',tracks:()=>'[]',current:()=>'[]',videoTracks:()=>'{}',stats:()=>'{}',
 duration:()=>qa.stream?5400000:0,position:()=>qa.time,open:u=>{qa.stream=u},close:()=>{qa.stream=''},
 prepare:()=>setTimeout(()=>window.__aplEvent&&window.__aplEvent('prepared'),30),play:()=>setTimeout(()=>window.__aplEvent&&window.__aplEvent('time',qa.time||1200),60),
 getVolume:()=>0.5,getBrightness:()=>0.5,debridKeys:()=>false,model:()=>'QA',displayMode:()=>'auto'},
 {get:(o,k)=>k in o?o[k]:noop});
window.addEventListener('resize',()=>window.__aplViewport&&window.__aplViewport(innerWidth,innerHeight,phone));
})();
