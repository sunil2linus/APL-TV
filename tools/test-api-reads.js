// Exercise the real HTTP, JSON and metadata functions. All responses are synthetic.
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const read = name => fs.readFileSync(__dirname + '/../app/js/' + name + '.js','utf8');
let now = 1e9, calls = [], status = 200, body = '{"id":1,"items":[1]}', hold = 0;
class FakeXHR {
    open(method,url) { this.url = url; }
    setRequestHeader() {}
    getResponseHeader() { return '60'; }
    send() {
        calls.push(this.url);
        this.status = status;
        this.responseText = body;
        queueMicrotask(() => { this.readyState = 4; this.onreadystatechange(); });
    }
}
const TV = {
    lang:'en',locale:'en-US',log(){},load:()=>'',smart:{title:title=>({title}),fold:x=>x},
    debounce:f=>f,idb:{get:async()=>null,set(){}},
    vodBudget:{wait:()=>hold,note:(u,e)=>{if(e.status===429) hold=60000;}}
};
const ctx = vm.createContext({TV,window:{TV},Date:{now:()=>now},Promise,XMLHttpRequest:FakeXHR,
    T:x=>x,setTimeout,clearTimeout});
const core = read('core');
vm.runInContext(core.slice(core.indexOf('    TV.http ='),core.indexOf('    /* ---------- time ----------')),ctx);
const get = TV.fetchJSON, tm = 'https://api.themoviedb.org/3/movie/1', live = 'https://sports.invalid/scores';
(async()=>{
    const [a,b] = await Promise.all([get(tm),get(tm)]);
    a.items.push(2);
    assert.equal(b.items.length,1);
    assert.equal((await get(tm)).items.length,1);
    assert.equal(calls.length,1);
    now+=60000; await get(tm);
    assert.equal(calls.length,2);
    const auth = token => ({headers:{Authorization:token}});
    await Promise.all([get(tm,auth('one')),get(tm,auth('two')),get(tm+'?language=fr'),get(tm+'?language=it')]);
    assert.equal(calls.length,6);
    assert.ok(!TV.jsonReadStats().includes('one'));
    TV.clearJsonReads();
    await get(tm); assert.equal(calls.length,7);
    calls=[];
    await Promise.all([get(live),get(live),get(live,{timeout:1234}),get(live,{noProxy:true}),get(live,{provider:true})]);
    assert.equal(calls.length,4);
    await get(live); assert.equal(calls.length,5);
    for (const opts of [{method:'POST'},{body:'x'},{method:'DELETE'},{onprogress(){}},{noShare:true}]) {
        const prior=calls.length;
        await Promise.all([get(live,opts),get(live,opts)]);
        assert.equal(calls.length,prior+2);
    }
    calls=[];
    const raw = opts=>TV.http(live,{...opts,shareRead:true});
    await Promise.all([raw(auth('a')),raw(auth('a')),raw(auth('b')),raw({method:'POST'}),raw({method:'POST'})]);
    assert.equal(calls.length,4);
    await raw(auth('a')); assert.equal(calls.length,5);
    calls=[]; TV.clearJsonReads();
    const stale=get(tm); TV.clearJsonReads(); await stale; await get(tm);
    assert.equal(calls.length,2);
    TV.clearJsonReads(); calls=[];
    body='bad';
    await assert.rejects(get(tm),/bad JSON/);
    body='{"success":false}'; await get(tm); await get(tm);
    status=429;
    await assert.rejects(get(tm),/429/);
    await assert.rejects(get(tm),/cooling/);
    assert.equal(calls.length,4);
    status=200; hold=0; calls=[];
    const cinema = 'https://v3-cinemeta.strem.io/meta/movie/tt42.json';
    body='{"meta":{"id":"tt42"}}';
    await get(cinema,{timeout:12000}); await get(cinema,{timeout:4000});
    assert.equal(calls.length,1);
    now+=120000; await get(cinema); assert.equal(calls.length,2);
    calls=[];
    vm.runInContext(read('meta'),ctx);
    TV.meta.setKey('test');
    body='{"id":42,"external_ids":{"imdb_id":"tt42"},"overview":"Example","title":"Example","meta":{"id":"tt42"}}';
    const m=await TV.meta.lookup({title:'Example',kind:'movie'},42);
    assert.equal(m.imdbId,'tt42');
    assert.equal(await TV.meta.imdbIdOf('movie',42),'tt42');
    assert.equal(calls.length,2);
    body='{"id":42,"imdb_id":"tt999"}';
    assert.equal(await TV.meta.imdbIdOf('series',42),'tt999');
    assert.equal(calls.length,3);
    TV.meta.setKey('changed');
    assert.equal(await TV.meta.imdbIdOf('movie',42),'tt999');
    assert.equal(calls.length,4);
    status=401; await assert.rejects(TV.meta.imdbIdOf('movie',43,false,true));
    status=404; assert.equal(await TV.meta.imdbIdOf('movie',43,false,true),'');
    status=200; calls=[];
    body='{"id":44,"imdb_id":"tt0000044"}';
    const [pOk, bOk] = await Promise.all([TV.meta.imdbIdOf('movie',44,true,false), TV.meta.imdbIdOf('movie',44,false,true)]);
    assert.equal(pOk,'tt0000044');
    assert.equal(bOk,'tt0000044');
    assert.equal(calls.length,1);
    status=503; calls=[];
    const [pFail, bFail] = await Promise.allSettled([TV.meta.imdbIdOf('movie',45,true,false), TV.meta.imdbIdOf('movie',45,false,true)]);
    assert.equal(pFail.status,'fulfilled');
    assert.equal(pFail.value,'');
    assert.equal(bFail.status,'rejected');
    assert.equal(calls.length,1);
    console.log('JSON sharing, mutation isolation, expiry, credentials, movies vs TV, cooldowns and IMDb reuse passed.');
})().catch(e=>{console.error(e);process.exitCode=1;});
