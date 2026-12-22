// Offline Home integration. No TMDB cache, debrid, scraper or HTTP fallback.
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const store = new Map(), cache = new Map(), events = [], items = {}, history = [];
const catalog = { movies:{cats:[]}, series:{cats:[]} };
let kids = false, changeProfile, scans = 0, requests = 0;
const year = new Date().getFullYear();
const D = {
    catalog:()=>catalog, sources:()=>[{type:'xtream'}], onChange:cb=>events.push(cb),
    itemsIn:(k,id)=>{ scans++; return items[id].filter(x=>!x.hidden); },
    resumeOf:id=>(store.get('resume')||{})[id], myList:()=>[], continueWatching:()=>[],
    isHidden:x=>!!x.hidden, recentlyWatched:k=>k==='movies'?history:[],
    versionKey:x=>x.title+'|'+x.year, watched:x=>!!x.done
};
const TV = {
    data:D, lang:'en', locale:'en-US', t:x=>x, debounce:f=>f,
    profiles:{isKids:()=>kids, kidsCatOk:c=>/Kids/.test(c.name), onChange:fn=>{changeProfile=fn},
        kidsDiscover:()=>({genres:[16,10751],without:[],withParam:'',cert:''})},
    load:(k,d)=>store.get(k)??d, save:(k,v)=>store.set(k,v), profileKey:k=>'test:'+k,
    meta:{enabled:()=>false,known:()=>null}, log:console.log, vodView:c=>({...c,changed(){},tasteChanged(){}}),
    fetchJSON:async()=>{requests++;throw Error('Unexpected network request')},
    vodBudget:{wait:()=>0}, stremio:{account:()=>({}),wantHas:()=>{requests++}}
};
const box=vm.createContext({window:{TV,localStorage:{getItem:k=>cache.get(k),setItem:(k,v)=>cache.set(k,v)}},
    document:{hidden:false}, console, setInterval(){},setTimeout,clearTimeout});
for(const name of ['taste','homevod'])
    vm.runInContext(fs.readFileSync(__dirname+'/../app/js/'+name+'.js','utf8'),box);
function add(kind,id,name,n,extra={}) {
    catalog[kind].cats.push({id,name});
    items[id]=Array.from({length:n},(_,i)=>({id:id+i,kind:kind==='movies'?'movie':'series',name:id+i,
        title:id+i,poster:'fixture',added:i,year,cat:id,rating:8,...extra}));
}
add('movies','te','IN | Telugu',20,{genre:'Action'});
add('series','ts','TEL | Series',5,{genre:'Comedy'});
add('movies','hi','Bollywood',6);
add('series','hs','Hindi Web Series',5);
add('series','old','Hindi',1,{year:year-8});
add('movies','unk','Hindi',2,{year:0});
add('movies','en','US | English',3);
add('series','es','ENG | Series',3);
add('movies','adult','Hindi',2);
catalog.movies.cats.at(-1).adult=true;
add('movies','disabled','Hindi',1);
catalog.movies.cats.at(-1).off=true;
add('movies','generic','Library',2,{iptvLang:'hi'});
add('movies','unknown','General',1);
const hc=TV.homeConfig, home=TV.views.home;
// the categories the hourly check asks for (data.js hotRefresh): Home languages only, each language in turn
{
    const all = catalog.movies.cats, cfg = hc.get();
    hc.save({ ...cfg, categories: [{ kind: 'lang', code: 'te', type: 'both', genres: [] }, { kind: 'lang', code: 'hi', type: 'both', genres: [] }] });
    catalog.movies.cats = [{ id: 'a', name: 'IN | Telugu', count: 900 }, { id: 'b', name: 'Telugu 2026', count: 50 }, { id: 'c', name: 'Bollywood', count: 700 }, { id: 'd', name: 'US | English', count: 5 },
        { id: 'e', name: 'Telugu Hidden', count: 1, off: true }, { id: 'f', name: 'Hindi Dubbed', count: 1 }, { id: 'g', name: 'Hindi Adult', count: 1, adult: true }];
    assert.deepEqual(Array.from(TV.homeCategories('movies'), c => c.id), ['b', 'c', 'a']);
    catalog.movies.cats = all; hc.save(cfg);
}
async function load() {
    home.start();
    const {rows}=await home.data();
    return Object.fromEntries(rows.map(r=>[r.title,Array.from(r.all||r.items,x=>x.id)]));
}
(async()=>{
    await load(); assert.equal(scans,0);
    hc.add('te');hc.add('hi');
    let rows=await load(), reads=scans;
    assert.equal(rows['Latest Telugu Movies'].length,20);
    assert.equal(rows['Latest Telugu Series'].length,5);
    assert.equal(rows['Latest Hindi Movies'].length,8);
    assert.equal(rows['Latest Hindi Series'].length,5);
    assert.deepEqual(rows['Recently Added · Hindi Movies'],['unk1','unk0']);
    assert.deepEqual(rows['Recently Added · Hindi Series'],['old0']);
    await load(); assert.equal(scans,reads,'repeat render did not rescan provider categories');
    const seen=items.te[0], like=items.te[1], dislike=items.te[2];
    history.push(seen);TV.save('resume',{te0:{done:true,at:Date.now()}});
    TV.taste.toggle(like,null,TV.homeRef(like));
    TV.taste.toggleDislike(dislike,null,TV.homeRef(dislike));
    items.te[3].hidden=true;
    events.forEach(fn=>fn('hidden'));
    rows=await load();
    const picks=rows['Recommended for You'];
    assert.ok(picks.length>0 && picks.every(id=>!['te0','te1','te2','te3'].includes(id)));
    assert.equal(rows['Latest Telugu Movies'].at(-1),'te0');
    hc.setType('te','series');hc.setType('hi','movies');rows=await load();
    assert.equal(rows['Latest Telugu Movies'],undefined);assert.equal(rows['Latest Hindi Series'],undefined);
    hc.add('en');rows=await load();
    assert.equal(rows['Latest English Movies'].length,3);assert.equal(rows['Latest English Series'].length,3);
    hc.toggleGenre('te',28);rows=await load();assert.equal(rows['Latest Telugu Series'],undefined);
    hc.clearGenres('te');hc.addGenreCategory(35);rows=await load();
    assert.equal(rows['Latest Comedy Series'].length,5);
    add('series','safe','Telugu Kids',2,{genre:'Animation'});
    add('series','blocked','Telugu Kids',2,{genre:'Horror'});
    kids=true;changeProfile();rows=await load();
    assert.deepEqual(rows['Latest Telugu Series'],['safe1','safe0']);
    assert.equal(rows['Latest Hindi Movies'],undefined);
    kids=false;changeProfile();hc.reset();hc.add('en');
    add('movies','bulk','English',10000);
    events.forEach(fn=>fn('catalog'));rows=await load();
    assert.equal(rows['Latest English Movies'].length,60);assert.equal(rows['Latest English Movies'][0],'bulk9999');
    assert.equal(requests,0);
    console.log('IPTV language, media type, genre, profile, recommendation, hidden, date and 10k-title checks passed with no external requests.');
})().catch(e=>{console.error(e);process.exitCode=1});
