// prepended to js/app.js: a local catalog and no network
(function(){
const TV=window.TV, old=TV.idb.get, pic='/icon.png';
function group(kind,n){const cat='fx:'+kind;return {cats:[{id:cat,name:'Lib '+kind,kind}],[kind==='live'?'chans':'items']:Array.from({length:n},(_,i)=>({id:'fx|'+kind+i,cat,src:'fx',kind:kind==='live'?'live':kind,key:kind+i,title:'Harbor '+kind+' '+i,name:'Harbor '+kind+' '+i,num:i+1,poster:pic+'?'+kind+i,logo:pic,year:2026,rating:8,added:1e9-i,plot:'A plot '+i,url:'https://test.invalid/'+kind+i,eps:kind==='series'?Array.from({length:8},(_,e)=>({id:'e'+e,season:1,episode:e+1,title:'Ep '+(e+1),url:'https://test.invalid/ep'+e})):undefined}))};}
const c=window.qa.catalog={id:'fx',type:'m3u',at:Date.now(),v:2,live:group('live',60),movies:group('movie',144),series:group('series',40)};
TV.idb.get=k=>k==='cat:fx'?Promise.resolve(c):old.call(TV.idb,k);
TV.http=async()=>({status:503,text:''});
const now=Math.floor(Date.now()/1800000)*1800000;
function show(ch,k){return [now+k*1800000,now+(k+1)*1800000,'Show '+k+' · '+(ch&&ch.num),'desc']}
TV.epg.now=ch=>({cur:show(ch,0),next:show(ch,1)});
TV.epg.range=(ch,a,b)=>Array.from({length:15},(_,i)=>show(ch,i-4)).filter(p=>p[0]<b&&p[1]>a);
TV.epg.ensure=()=>{};TV.epg.loadAll=async()=>{};
})();
