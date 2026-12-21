// Offline ranking tests with the real Home module, synthetic progress and TMDB responses.
const fs=require('node:fs'), vm=require('node:vm'), assert=require('node:assert/strict');
const read=name=>fs.readFileSync(__dirname+'/../app/js/'+name+'.js','utf8');
const db=new Map(), progress={}, events=[], storage=new Map();
let profile='one', history=[], requests=0;
const D={resumeOf:id=>progress[id],myList:()=>[],recentlyWatched:k=>k==='movies'?history:[],
    onChange:cb=>events.push(cb),findTitles:async()=>[]};
const TV={data:D,debounce:f=>f,lang:'en',locale:'en-US',t:x=>x,log:console.log,profileKey:k=>profile+':'+k,
    load:(k,d)=>db.get(profile+k)??d,save:(k,v)=>db.set(profile+k,v),vodBudget:{wait:()=>0},
    vodView:c=>({changed(){},tasteChanged(){},data:c.data}),meta:{img:x=>x,known:()=>null},
    fetchJSON:async()=>{requests++;return {results:[result(900)]};}};
const box=vm.createContext({window:{TV,TV_KEYS:{tmdb:'sample'},localStorage:{
    getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}},document:{hidden:false},console,setInterval(){},setTimeout,clearTimeout});
vm.runInContext(read('taste'),box);
vm.runInContext(read('homevod').replace('    /* ---------- New Episodes', '    TV.qa={completeRecommendations,rankRecommendations,loadRec,getCfg,recItems,resetTaste,lists,rowItems,watchedMoviesLast};\n    /* ---------- New Episodes'),box);
const T=TV.taste, qa=TV.qa, current=new Date().getFullYear();
const item=(i,l='en',g=28)=>({id:'test|mt'+i,tmdb:i,title:'Movie '+i,kind:'movie',year:current,
    backdrop:'w1280',_ref:{id:i,g:[g],l,v:8,n:500,pop:60}});
const result=i=>({id:i,title:'Film '+i,original_language:'en',genre_ids:[28],poster_path:'image',vote_average:7,vote_count:100,release_date:'2022-05-01'});
const model=(watched=[],list=[])=>T.model(watched,list,x=>x._ref);
const seed=item(1);
assert.equal(T.watchWeight({pos:299,dur:600}),0);
assert.equal(T.watchWeight({manual:true,done:true}),0);
assert.ok(T.watchWeight({done:true,replayed:true})>T.watchWeight({done:true}));
progress[seed.id]={done:true,at:42};
assert.equal(model([seed]).seeds[0].weight,1);
assert.equal(model([],[seed]).seeds[0].weight,.5);
assert.ok(T.toggle(seed,null,seed._ref));
assert.equal(model([seed]).seeds.length,1);
assert.equal(model([seed]).seeds[0].weight,2);
assert.ok(T.liked({...seed,id:'second provider'}));
assert.ok(!T.liked({...seed,kind:'series',id:'test|st1'}));
assert.ok(model().affinity({g:[28],l:'en',series:false,p:[]})>model().affinity({g:[18],l:'ko',series:true,p:[]}));
profile='two';assert.equal(model().seeds.length,0);assert.ok(!T.liked(seed));
profile='one';assert.equal(T.toggle(seed),false);
const unknown={kind:'movie',id:'local:2'};
T.toggle(unknown);
assert.ok(T.enrich(unknown,{tmdbId:123,genreIds:[27],olang:'id'}));
assert.equal(model().seeds[0].f.id,123);
T.toggle(unknown);
const movies=Array.from({length:40},(_,i)=>item(i+10));
movies.forEach((x,i)=>{progress[x.id]={done:true,at:i+3};});
assert.equal(model(movies).seeds.length,8);
const rows=['en','ko','id','te'].map((l,i)=>({hero:1,items:Array.from({length:8},(_,j)=>item(1000+i*10+j,l,10+i))}));
rows[0].items.push({...rows[0].items[2],id:'another copy'});
rows[0].items[0].backdrop='';
TV.save('resume',{[rows[1].items[0].id]:{pos:500},[rows[2].items[0].id]:{done:true}});
const draw=(prev=[])=>T.hero(rows,model(),x=>x._ref,prev);
const chosen=draw();
assert.equal(chosen.length,9);
assert.equal(new Set(chosen.map(x=>x.tmdb)).size,9);
assert.ok(chosen.some(x=>x._ref.l==='te'));
assert.ok(chosen.every(x=>x.backdrop && x.tmdb!==1010 && x.tmdb!==1020));
rows[0].items.unshift(item(34567));
assert.deepEqual(draw(chosen).map(x=>x.id),chosen.map(x=>x.id));
assert.equal(qa.getCfg().categories.length,0,'No default content languages');
assert.equal(TV.homeConfig.reset().languages.length,0);
const cfg=TV.homeConfig.add('en'), empty=model();
const ranked=qa.rankRecommendations([
    {kind:'movie',id:31,weight:1,list:[result(65),{...result(70),original_language:'ko'},result(31)]},
    {kind:'movie',id:32,weight:2,list:[result(66)]}
],cfg,empty);
assert.equal(ranked[0].id,66); assert.equal(ranked.length,2);
const full=qa.rankRecommendations([{kind:'movie',id:1,weight:1,list:Array.from({length:80},(_,i)=>result(i+100))}],cfg,empty);
assert.equal(full.filter(x=>!x.localOnly).length,40);
assert.equal(full.filter(x=>x.localOnly).length,40);
const flush=()=>new Promise(ok=>setImmediate(ok));
(async()=>{
    for(let k=0;k<6;k++) await flush();
    requests=0;history=[seed];qa.resetTaste();
    qa.loadRec(()=>{});await flush();
    assert.equal(requests,1);
    T.toggle(seed,null,seed._ref); TV.homeTasteChanged();
    qa.loadRec(()=>{});await flush();
    assert.equal(requests,1,'Like reuses an already fetched page');
    const next=item(33); T.toggle(next,null,next._ref);TV.homeTasteChanged();
    let release;
    TV.fetchJSON=()=>new Promise(r=>{release=r;});
    qa.loadRec(()=>{});await flush();
    profile='two';qa.resetTaste();
    release({results:[result(700)]});await flush();
    assert.ok(!storage.has('two:aura_rec_v1'));
    let probes=0;
    TV.stremio={account:()=>({id:'mock'}),confirmedHas:()=>true,knownHas:()=>null,wantHas:()=>{probes++;}};
    qa.lists.recm=full.slice(40);
    const local=await qa.recItems(false);
    assert.equal(local.length,40);assert.equal(probes,0);
    // Dislike: mutually exclusive with Like, blocks Hero & Recommendations, lowers affinity
    profile='three';
    const hate=item(501,'en',27), love=item(502,'en',35);
    assert.ok(T.toggle(hate,null,hate._ref));
    assert.ok(T.liked(hate));
    assert.ok(T.toggleDislike(hate,null,hate._ref));
    assert.ok(T.disliked(hate) && !T.liked(hate));
    assert.ok(T.toggle(love,null,love._ref));
    const m3=model();
    assert.ok(m3.affinity({g:[27],l:'en',series:false,p:[]}) < m3.affinity({g:[35],l:'en',series:false,p:[]}));
    const recWithHate=qa.rankRecommendations([{kind:'movie',id:31,weight:1,list:[result(501),result(503)]}],cfg,m3);
    assert.ok(recWithHate.every(x=>x.id!==501),'Disliked movie excluded from recommendations');
    const heroRows=[{hero:1,items:[hate,...Array.from({length:10},(_,j)=>item(600+j,'en',35))]}];
    assert.ok(T.hero(heroRows,m3,x=>x._ref,[]).every(x=>x.tmdb!==501),'Disliked movie excluded from Hero');
    // Like frequency & recency gate: stale likes (>21 days) or stopped liking (>=4 watches since) fall back
    profile='four';
    const now=Date.now(), DAY=86400000;
    const oldLiked=item(701,'ko',18);
    T.toggle(oldLiked,null,oldLiked._ref);
    const storedLikes=TV.load('auraLikes',[]);
    storedLikes[0].at=now-35*DAY; TV.save('auraLikes',storedLikes);
    const recentW=[item(702),item(703)];
    recentW.forEach((x,i)=>{progress[x.id]={done:true,at:now-(i+1)*DAY};});
    const staleM=T.model(recentW,[],x=>x._ref,now);
    assert.equal(staleM.likesActive,false,'Likes older than 21 days fall back to watch history');
    assert.ok(staleM.seeds.every(s=>s.f.id!==701));
    // Liked 2 days ago, then watched 4 movies since without liking -> falls back
    storedLikes[0].at=now-2*DAY; TV.save('auraLikes',storedLikes);
    const fourSince=[item(704),item(705),item(706),item(707)];
    fourSince.forEach((x,i)=>{progress[x.id]={done:true,at:now-(i+1)*3600000};});
    assert.equal(T.model(fourSince,[],x=>x._ref,now).likesActive,false,'4+ watches after last like falls back');
    // Active liker (2 recent likes across 4 recent watches, recent like newer than last watch) -> active
    T.toggle(item(708,'en',28),null,item(708,'en',28)._ref);
    assert.equal(T.model(fourSince,[],x=>x._ref,now).likesActive,true,'Frequent recent liker stays active');
    // Recommendations exclude movies released in or before 2005
    const recYears=qa.rankRecommendations([{kind:'movie',id:32,weight:1,list:[
        {...result(901),release_date:'1999-05-01'},
        {...result(902),release_date:'2005-12-31'},
        {...result(903),release_date:'2006-01-15'}
    ]}],cfg,m3);
    assert.deepEqual(Array.from(recYears,x=>x.id),[903],'Only post-2005 recommendations allowed');
    // Watched movies move to the end of Home rows immediately
    const mA=item(801), mB=item(802), mC=item(803);
    TV.save('resume',{[mA.id]:{done:true,at:now}});
    const ordered=qa.watchedMoviesLast([mA,mB,mC]);
    assert.deepEqual(Array.from(ordered,x=>x.tmdb),[802,803,801],'Watched movie moved to end of row');
    // A narrow recommendation page should fill out from the profile's playable Home catalog.
    profile='dense';
    const catalog=Array.from({length:36},(_,i)=>{
        const x=item(1000+i);x._ref.d='2024-08-15';return x;
    });
    for(const x of catalog.slice(0,10))T.toggle(x,null,x._ref);
    T.toggleDislike(catalog[10],null,catalog[10]._ref);
    TV.save('resume',{'other|mt1011':{done:true,manual:true},'other|st1012|ep1':{item:'other|st1012',done:true,ep:'ep1',manual:true},
        legacy:{done:true,taste:{k:'m1013'}},'iptv-14':{done:true,manual:true}});
    D.catalog=()=>({movies:{byId:{'iptv-14':catalog[14]}}});
    D.watched=x=>!!x.srvDone;
    D.isHidden=x=>!!x.hidden;
    catalog[12].kind='series';catalog[12].id='test|st1012';
    catalog[15].srvDone=true;catalog[16].hidden=true;catalog[17]._ref.l='ko';
    catalog[18]._ref.d='2004-01-01';
    qa.resetTaste();
    const dense=model(), initialRequests=requests;
    const row=qa.completeRecommendations([catalog[11],catalog[15],catalog[19]],{a:catalog,b:catalog},cfg,dense);
    assert.equal(row[0].tmdb,1019);
    assert.equal(row.length,15);assert.equal(new Set(row.map(x=>x.tmdb)).size,15);
    assert.ok(row.every(x=>x.tmdb>=1019));
    assert.equal(requests,initialRequests);assert.equal(probes,0);
    assert.equal(qa.completeRecommendations([],{a:catalog},cfg,empty).length,0);
    assert.equal(qa.completeRecommendations([],{a:catalog.slice(0,19)},cfg,dense).length,0);
    TV.save('resume',{});qa.resetTaste();
    assert.equal(qa.completeRecommendations([],{a:[catalog[11]]},cfg,dense).length,1);
    // A full wave of misses must still reach later candidates, once only.
    const calls=[], attempted=new Set();
    TV.stremio={account:()=>({id:'mock'}),knownHas:(k,id)=>attempted.has(id)?false:null,
        wantHas:(k,id,cb)=>{calls.push(id);attempted.add(id);setImmediate(()=>cb(false))}};
    qa.lists.recm=full;qa.lists.recs=[];
    await qa.recItems(false);await new Promise(resolve=>setTimeout(resolve,620));
    assert.equal(calls.length,40);assert.equal(attempted.size,40);
    // Opt-in Streaming Services & Collections: never default, user-selectable, proper TMDB queries
    const fetchedUrls=[];
    TV.fetchJSON=async u=>{fetchedUrls.push(String(u));return String(u).includes('/collection/')?{parts:[result(801)]}:{results:[result(802)]};};
    profile='optin';
    const freshCfg=TV.homeConfig.reset();
    assert.equal(freshCfg.categories.length,0);
    assert.equal(TV.homeConfig.addService(8).categories.length,1);
    assert.equal(TV.homeConfig.setServiceType(8,'series').categories[0].type,'series');
    assert.equal(TV.homeConfig.addCollection('hp').categories.length,2);
    assert.equal(TV.homeConfig.addCollection('mcu').categories.length,3);
    assert.equal(TV.homeConfig.categoryLabel({kind:'service',id:8}),'Netflix');
    assert.equal(TV.homeConfig.categoryLabel({kind:'collection',id:'hp'}),'Harry Potter');
    for(let k=0;k<4;k++) await flush();
    assert.ok(fetchedUrls.some(u=>u.includes('with_watch_providers=8')&&u.includes('watch_region=US')),'Netflix watch provider URL');
    assert.ok(fetchedUrls.some(u=>u.includes('/collection/1241?')),'Harry Potter TMDB collection URL');
    assert.ok(fetchedUrls.some(u=>u.includes('with_companies=420')),'Marvel Studios company URL');
    assert.equal(TV.homeConfig.removeService(8).categories.length,2);
    assert.equal(TV.homeConfig.removeCollection('hp').categories.length,1);
    assert.equal(TV.homeConfig.removeCollection('mcu').categories.length,0);
    console.log('One direct match filled to 15 without extra requests. Watched aliases, manual ticks, episodes, hidden/disliked titles, cold start and 40-probe cap passed.');
    console.log('Likes, Dislikes, frequency fallback, watched-last ordering, undo, late metadata, progress, seeds, hero mix, stability, ranking, profile races, cache, opt-in services/collections and zero-probe backfill passed.');
})().catch(e=>{console.error(e);process.exitCode=1;});
