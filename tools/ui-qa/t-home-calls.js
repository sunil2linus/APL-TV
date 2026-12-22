// Home: a redraw asks Android for the debrid status at most once, and a Home with only a genre has its rows
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
const {page,ctx}=await L.open('tv');
const r=await page.evaluate(async()=>{
 let n=0;const urls=[];window.APLAndroid.debridStatus=()=>{n++;return '{"rd":false,"tb":true,"scrapers":true}'};
 TV.save('tmdbKey','offline');
 TV.meta.tmdbReq=async u=>{urls.push(u);const pg=+(/[?&]page=(\d+)/.exec(u)||[0,1])[1];let h=0;const b=u.replace(/[?&]page=\d+/,'');for(let i=0;i<b.length;i++)h=(h*31+b.charCodeAt(i))|0;const base=(Math.abs(h)%9000)*100+pg*20;
  return {total_pages:5,results:Array.from({length:20},(_,i)=>({id:base+i,title:'T'+(base+i),name:'T'+(base+i),original_language:i%2?'en':'ko',genre_ids:[28],vote_count:300,popularity:100-i,vote_average:8,poster_path:'/p',backdrop_path:'/b',release_date:'2025-04-15',first_air_date:'2025-04-15'}))}};
 TV.stremio.knownHas=()=>true;
 const wait=ms=>new Promise(r=>setTimeout(r,ms)),rows=()=>[...document.querySelectorAll('#v-home .row')].filter(e=>e._strip&&/^Latest/.test(e._strip._title)).map(e=>e._strip._title+':'+e._strip.items.length);
 const set=async c=>{TV.homeConfig.save({categories:c,showRecommended:false});TV.views.home.show();TV.shell.refreshView();await wait(3500);return rows();};
 const out={langs:await set(['en','te','hi','ta'].map(c=>({kind:'lang',code:c,type:'both',genres:[]})))};
 n=0;TV.data.resumeChanged();await wait(1500);out.redraw=n;
 urls.length=0;out.genre=await set([{kind:'genre',id:28,type:'both'}]);
 out.anyLang=urls.length>0&&urls.every(u=>!/with_original_language/.test(u));
 return out;});
ck('four languages, eight rows',r.langs.length===8,r.langs);
ck('one redraw asks Android at most once',r.redraw<=1,r.redraw);
ck('a genre alone fills its rows, in every language',r.genre.length===2&&r.genre.every(x=>+x.split(':')[1]>5)&&r.anyLang,r.genre);
ck('no page errors',(await page.evaluate(()=>qa.errors)).length===0);
await ctx.close();await L.close();process.exitCode=fails?1:0;})().catch(e=>{console.error(e);process.exitCode=1;L.close();});
