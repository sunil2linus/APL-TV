// Local account-denial simulation. Only Android bridge responses and the source catalog are fake.
const assert = require('node:assert/strict');
const vm = require('node:vm'), fs = require('node:fs');
const src = fs.readFileSync(__dirname + '/../app/js/stremio.js','utf8');
function setup(withRd, message) {
    let calls = [], indexes;
    const TV = {
        ANDROID:true, smart:{}, t:s=>s, lang:"en", load:(k,d)=>d, save(){}, pref(){},
        debounce:()=>()=>{}, log(){}, toast(){}, meta:{enabled:()=>false},
        http:async()=>({status:404,text:''}), data:{sources:()=>[],onChange(){}},
        vodBudget:{wait:()=>0,note(){},reserve:()=>0,delay:()=>0,activeHolds:()=>[]}
    };
    const window = {TV, APLAndroid:{
        debridStatus:()=>({scrapers:true,tb:true,rd:withRd}),
        setScraperIndexes:json=>{ indexes = JSON.parse(json); },
        scrapeWithStatusAsync(id) {
            const streams = Array.from({length:7},(_,i)=>({
                title:'Sample.2026.2160p.HDR.HEVC',name:'[TB ⚡] 4K',url:'debrid://tb/'+String(i+1).repeat(40)
            }));
            if (withRd) streams.push({title:'Sample.2026.1080p',name:'[RD] HD',url:'debrid://rd/'+'a'.repeat(40)});
            window.__auraCb(id,{streams,incomplete:false});
        },
        resolveDebridAsync(id,link) {
            const tb = link.startsWith('debrid://tb/');
            calls.push(tb ? 'tb' : 'rd');
            window.__auraCb(id, tb ? (typeof message === 'string' ? {error:message} : message) : {url:'https://test.invalid/video'});
        }
    }};
    vm.runInNewContext(src,{window,console,setTimeout,clearTimeout,Promise});
    return {S:TV.stremio,calls,indexes:()=>indexes};
}
(async()=>{
    const url='stremio:aura-debrid:movie:tt1234567';
    for (const err of ['TorBox API access denied by plan','TorBox error (403): API feature not available on your plan. Please upgrade to a paid plan to access the API.']) {
        const t = setup(false,err);
        await assert.rejects(t.S.resolve(url),/TorBox API access denied by plan/);
        await assert.rejects(t.S.resolve(url),/TorBox API access denied by plan/);
        assert.deepEqual(t.calls,['tb']);
        const multi=setup(true,err);
        assert.equal(await multi.S.resolve(url),'https://test.invalid/video');
        assert.deepEqual(multi.calls,['tb','rd']);
    }
    const denied = setup(true,{error:'TorBox API cooling down',retryAt:Date.now()+60000});
    assert.equal(await denied.S.resolve(url),'https://test.invalid/video');
    assert.deepEqual(denied.calls,['tb','rd']);
    await assert.rejects(denied.S.resolve('debrid://tb/'+'b'.repeat(40)),/cooling down/);
    assert.deepEqual(denied.calls,['tb','rd']);
    const parallel = setup(true,'');
    const rd = 'debrid://rd/'+'c'.repeat(40);
    await Promise.all([parallel.S.resolve(rd),parallel.S.resolve(rd)]);
    assert.deepEqual(parallel.calls,['rd']);
    const t=setup(false,'TorBox error (403): bad file');
    await assert.rejects(t.S.resolve(url),/bad file/);
    assert.equal(t.calls.length,5);
    for (const link of ['http://test.invalid/manifest.json','https://u:p@test.invalid/manifest.json',
        'https://mediafusion.elfhosted.com/test/manifest.json','https://test.invalid/manifest.json?token=secret']) {
        assert.equal(t.S.setMediaFusion(link),false);
    }
    assert.equal(t.S.setMediaFusion('https://test.invalid/profile/manifest.json'),true);
    assert.deepEqual(t.indexes().find(x=>x.name==='MediaFusion'),{name:'MediaFusion',url:'https://test.invalid/profile',bg:false});
    assert.equal(t.S.setMediaFusion(''),true);
    assert.ok(!t.indexes().some(x=>x.name==='MediaFusion'));
    console.log('TorBox account denial, other provider fallback, normal retry & index tests passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
