// node tools/test-ui-recovery.js
// Offline regression cases for poster lifetimes and signed package availability.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = name => fs.readFileSync(path.join(__dirname, '../app/js', name + '.js'), 'utf8');

function posters(small) {
    const images = [], timers = new Set();
    class Image {
        constructor() { images.push(this); this.naturalWidth = 200; this.naturalHeight = 300; }
        decode() { return {then: (ok, fail) => { this.decoded = ok; this.failed = fail; }}; }
    }
    function el(tag, className, textContent) {
        const children = [];
        return {className, textContent, style: {}, classList: {add(){}, remove(){}, contains(){return false;}},
            appendChild(x) { children.push(x); x.parentNode = this; },
            insertBefore(x) { children.unshift(x); x.parentNode = this; },
            removeChild(x) { children.splice(children.indexOf(x), 1); x.parentNode = null; },
            querySelectorAll() { return []; },
            querySelector(selector) {
                for (const child of children) {
                    if ('.' + child.className === selector) return child;
                    const match = child.querySelector?.(selector);
                    if (match) return match;
                }
            }
        };
    }
    const TV = {SMALL: small, el, esc: String, data: {}, $(){}, hhmm(){}, profileKey: String,
        sized: String, meta:{enabled:()=>false}, artLater:(node, attach)=>attach()};
    const ctx = {TV, Image, navigator: {}, addEventListener(){}, setInterval(){},
        setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); }};
    ctx.window = ctx;
    vm.runInNewContext(read('ui'), ctx);
    const card = (id, poster) => {
        const c = TV.card.poster({id, name: id, poster, year: 2000});
        c._loaded = true;
        c._art();
        return c;
    };
    const cap = small ? 4 : 6;
    const old = Array.from({length: 30}, (_,i) => card('old'+i, '/old'+i));
    const active = images.filter(im => im.src);
    assert.equal(active.length, cap);
    active.forEach(im => im.onload());
    assert.equal(TV.artGate.stats().busy, cap, 'unresolved decodes still own slots');
    assert.equal(TV.artGate.stats().waiting, 30 - cap);
    const current = card('current', '/current');
    TV.card.releaseAll(old);
    assert.equal(TV.artGate.stats().start, cap + 1, 'no orphan jobs started');
    active.forEach(im => im.decoded());
    assert.equal(TV.artGate.stats().busy, 1, 'late callbacks cannot free a reused slot');
    const im = images.at(-1);
    im.onload(); im.decoded();
    const src = c => c.querySelector('.card__img')?.src;
    assert.equal(src(current), '/current');
    TV.card.rebind(current, {id:'current', poster:'/bad', year:''});
    images.at(-1).onerror();
    assert.equal(current._artSub.textContent, '');
    assert.equal(src(current), '/current');
    TV.card.release(current);
    const revisit = card('current','/bad');
    assert.equal(images.at(-1).src, '/current', 'reuse last good URL after eviction');
    images.at(-1).onload(); images.at(-1).decoded();
    assert.equal(src(revisit), '/current');
    const hung = card('stalled','/stalled');
    assert.equal(timers.size, 1);
    [...timers][0]();
    assert.equal(TV.artGate.stats().busy, 0);
    assert.equal(timers.size, 0);
    assert.equal(src(hung), undefined);
}

async function packages() {
    const boot = read('boot');
    const cmp = vm.runInNewContext('(' + boot.slice(boot.indexOf('function cmp('), boot.indexOf('function readBundle(')) + ')');
    const prefs = {}, messages = [];
    let release, calls = 0;
    const need = '1.5.0.20';
    const TV = {ANDROID:true, PLATFORM:'android', pref:k=>prefs[k], setPref:(k,v)=>prefs[k]=v,
        t:(s,values)=>s.replace(/\{(\w+)\}/g, (_,key)=>values[key]), toast:s=>messages.push(s)};
    const ctx = {TV, TV_UPDATE:{running:'1.5.0.12',cmp}, TV_UPDATE_RAW:'fixture/', APLAndroid:{version:()=>'1.5.0.12'},
        setTimeout(fn, ms) { if (ms !== 30000) return setTimeout(fn, ms); }, clearTimeout, setInterval(){}, fetch:async url=>{
            if (url.includes('/releases/tags/')) {
                calls++;
                if (!release) throw Error('offline');
                return {ok:true,text:async()=>JSON.stringify(release)};
            }
            return {ok:true,text:async()=>JSON.stringify({version:'1.5.0.23',platforms:{android:{package:need}}})};
        }};
    ctx.window = ctx;
    vm.runInNewContext(read('updater'), ctx);
    const apk = {name:'aura-tv-android.apk', state:'uploaded', size:1234};
    const body = 'Aura TV 1.5.0.23 for Android';
    for (release of [null, {body:'Aura TV 1.5.0.12 for Android', assets:[apk]},
        {body:'Aura TV 1.5.0.20 for Android', assets:[apk]},
        {body,assets:[]}, {body,assets:[{...apk,state:'new'}]}, {body,assets:[{...apk,size:0}]}]) {
        await TV.updater.check(true);
        assert.equal(TV.updater.packageNeeded(), '');
        assert.equal(TV.updater.available(), null, 'wait for the complete APK instead of offering an intermediate update');
        assert.match(messages.at(-1), /not confirmed/);
        assert.equal(prefs.packageToldV2, undefined);
    }
    release = {body,assets:[apk]};
    await TV.updater.check(false);
    assert.equal(TV.updater.packageNeeded(), '1.5.0.23');
    assert.match(messages.at(-1), /1\.5\.0\.23 or newer/);
    const before = [calls,messages.length];
    await TV.updater.check(false);
    assert.deepEqual([calls,messages.length], before, 'no repeat request or reminder');
}

async function foregroundAndRetry() {
    const boot = read('boot');
    const cmp = vm.runInNewContext('(' + boot.slice(boot.indexOf('function cmp('), boot.indexOf('function readBundle(')) + ')');
    const prefs = { autoUpdate: true };
    const listeners = {};
    let now = 1000000;
    let release = { body: 'Aura TV 1.5.0.12 for Android', assets: [{ name: 'aura-tv-android.apk', state: 'uploaded', size: 1234 }] };
    let manifest = { version: '1.5.0.25', platforms: { android: { package: '1.5.0.25', off: true } } };
    let scheduled = [];
    let manifestFetches = 0;
    const TV = {
        ANDROID: true, PLATFORM: 'android', pref: k => prefs[k], setPref: (k, v) => prefs[k] = v,
        t: (s, values) => s.replace(/\{(\w+)\}/g, (_, key) => values[key]), toast: () => {}, log: () => {}
    };
    const doc = { hidden: false, addEventListener: (ev, fn) => { listeners['doc:' + ev] = fn; } };
    const FakeDate = function () { return new Date(now); };
    FakeDate.now = () => now;
    const ctx = {
        TV, TV_UPDATE: { running: '1.5.0.12', cmp }, TV_UPDATE_RAW: 'fixture/',
        APLAndroid: { version: () => '1.5.0.12' }, document: doc, Date: FakeDate,
        addEventListener: (ev, fn) => { listeners['win:' + ev] = fn; },
        setTimeout: (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; },
        clearTimeout: () => {}, setInterval: () => {},
        fetch: async url => {
            if (url.includes('/releases/tags/')) return { ok: true, text: async () => JSON.stringify(release) };
            manifestFetches++;
            return { ok: true, text: async () => JSON.stringify(manifest) };
        }
    };
    ctx.window = ctx;
    vm.runInNewContext(read('updater'), ctx);

    // Initial check while APK is still building schedules a 2-minute retry instead of waiting 6 hours.
    scheduled = [];
    await TV.updater.check(false);
    assert.equal(TV.updater.available(), null);
    assert.ok(scheduled.some(t => t.ms === 120000), 'schedules 2-minute retry for pending APK build');

    // Foreground switch within 60s is throttled.
    const fetchesBefore = manifestFetches;
    now += 30000;
    listeners['doc:visibilitychange']();
    await Promise.resolve();
    assert.equal(manifestFetches, fetchesBefore, 'throttles foreground check within 60s');

    // After 60s, returning to foreground picks up the newly published APK immediately.
    release = { body: 'Aura TV 1.5.0.25 for Android', assets: [{ name: 'aura-tv-android.apk', state: 'uploaded', size: 1234 }] };
    now += 35000;
    listeners['doc:visibilitychange']();
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(TV.updater.available() && [TV.updater.available().kind, TV.updater.available().version], ['apk', '1.5.0.25'], 'foreground resume detects newly published APK');
}
posters(false);
posters(true);
Promise.all([packages(), foregroundAndRetry()]).then(()=>console.log('UI recovery tests passed')).catch(err=>{console.error(err);process.exitCode=1;});
