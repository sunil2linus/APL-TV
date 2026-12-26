// Virtual-time run of the real stremio.js with the latencies and rates of the Shield logs. node tools/qa/discovery-sim.js <stremio.js> <n>
const fs=require("fs"),vm=require("vm");let now=1e12,seq=0,q=[];const N=+process.argv[3]||330;
const sT=(f,ms)=>{const e={at:now+Math.max(0,ms||0),f,id:++seq};q.push(e);return e.id},cT=id=>{q=q.filter(e=>e.id!==id)};
class D extends Date{constructor(...a){a.length?super(...a):super(now)}static now(){return now}}
const rnd=k=>{let x=(k*2654435761)>>>0;x^=x>>>15;x=(x*2246822519)>>>0;x^=x>>>13;return (x>>>0)/2**32};
const film={},T=i=>film[i]||(film[i]={torr:rnd(i+9e4)<.49,linked:rnd(i+9e4)<.2,tb:rnd(i+5e4)<.8,kna:rnd(i+3e4)<.08,aio:rnd(i+7e4)<.25});
let asks=[],ban=0,trips=0,aioN=0,holds={};
const torrentio=()=>{asks=asks.filter(t=>t>now-3e5);asks.push(now);if(now<ban){return false}if(asks.length>160){ban=now+18e4;trips++;return false}return true};
const good=(i,n)=>[{name:n+" 1080p",title:"Film"+i+".2025.1080p.WEB-DL",url:"https://c.invalid/"+i}];
let jhold=0;const quiet={v:false};
const store={};const host=u=>new URL(u).hostname;
const TV={ANDROID:true,smart:{},t:s=>s,lang:"en",load:(k,d)=>k in store?store[k]:d,save:(k,v)=>{store[k]=v},debounce:f=>()=>{},fetchJSON:()=>Promise.reject(Error("x")),log(){},toast(){},
 http:u=>new Promise(r=>{const i=+/tt(\d+)/.exec(u)[1]-1e6,t=T(i);if(/torrentio/.test(u)){const ok=torrentio();sT(()=>r(ok?{status:200,text:JSON.stringify({streams:t.linked?good(i,"T"):t.torr?[{name:"T 480p",title:"Film"+i+".2025.480p",url:"https://c.invalid/x"}]:[]})}:{status:429,text:""}),190)}
  else{aioN++;sT(()=>r({status:200,text:JSON.stringify({streams:(t.aio||((t.linked||(t.torr&&(t.tb||t.linked)))&&rnd(i+2e4)<.9))?good(i,"A"):[]})}),1800)}}),
 vodBudget:{wait:u=>Math.max(0,(holds[host(u)]||0)-now),note(u,r){if(r&&r.status===429)holds[host(u)]=now+18e4},reserve:()=>0,delay:()=>0,activeHolds:()=>[]},
 data:{sources:()=>[{id:"s",type:"stremio",authKey:"k",addons:[["https://torrentio.strem.fun/realdebrid=x","Torrentio RD"],["https://aiostreams.elfhosted.com/x","AIOStreams"]].map(([url,name])=>({url,m:{name,resources:["stream"],types:["movie","series"]}}))}],onChange(){}},meta:{enabled:()=>false}};
const window={TV,APLAndroid:{debridStatus:()=>'{"tb":true,"rd":true,"scrapers":true}',setScraperIndexes(j){quiet.v=JSON.parse(j)[0].bg===false},
 scrapeWithStatusAsync(id,type,imdb){const i=+imdb.slice(2)-1e6,t=T(i);let ix=false;if(!quiet.v&&now>=jhold){ix=torrentio();if(!ix)jhold=now+18e4}
  const hit=(ix&&t.torr&&(t.tb||t.linked))||t.kna;sT(()=>window.__auraCb(id,JSON.stringify({streams:hit?good(i,"N"):[],incomplete:false,retryAt:0})),hit&&ix?200:700)}}};window.window=window;
vm.runInNewContext(fs.readFileSync(process.argv[2],"utf8"),{window,console:{log(){}},setTimeout:sT,clearTimeout:cT,Promise,Date:D,URL});
const S=TV.stremio,t0=now;let done=0,yes=[],end=0;
for(let i=1;i<=N;i++){S.rememberTmdb&&S.rememberTmdb("movie",i,"Film"+i,2025,"","en");S.wantHas("movie",i,v=>{done++;end=now;if(v)yes.push((now-t0)/60000)},false,"tt"+(1e6+i))}
(async()=>{while(done<N&&now-t0<6*36e5){for(let k=0;k<6;k++)await new Promise(r=>setImmediate(r));if(!q.length)break;q.sort((a,b)=>a.at-b.at||a.id-b.id);const e=q.shift();now=Math.max(now,e.at);e.f()}
const at = m => yes.filter(x => x <= m).length;
const fullMinutes = (end - t0) / 60000;
console.log('Found', yes.length, 'of', N, 'checked', done,
    'after 2/5/10/15 min', [2, 5, 10, 15].map(at).join(' / '),
    '90% by', yes[Math.floor(yes.length * .9)]?.toFixed(1), 'min',
    'all done', fullMinutes.toFixed(1), 'min',
    'Torrentio refusals', trips, 'AIOStreams asked', aioN);
// Fixed synthetic mix. Its 183 paced fallbacks alone require at least 18.2 minutes.
if (done !== N || trips || (N === 330 && (yes.length !== 190 || fullMinutes > 19 || at(12) < 171))) {
    process.exitCode = 1;
}
})();
