// Exercise the real remote handler. No delay for carousel settling before OK.
const L=require('./lib'), assert=require('node:assert/strict');
async function run(light) {
    const {page,ctx}=await L.open('tv');
    await page.evaluate(light=>{
        TV.SMALL=light;
        const start=window.setInterval;
        window.setInterval=(fn,ms,...args)=>{
            if(String(fn).includes('heroIndex'))window.heroInterval=ms;
            return start(fn,ms,...args);
        };
        document.body.classList.toggle('is-light',light);
        TV.meta.lookup=async()=>null;
        TV.meta.similar=async()=>[];
        TV.meta.certs=async()=>null;
        TV.data.vodInfo=async()=>({info:{}});
    },light);
    await L.mountHome(page,{extraRows:16,hero:true});
    await page.evaluate(()=>TV.shell.toView());
    assert.equal(await page.evaluate(()=>window.heroInterval),10000);
    const dot=()=>page.evaluate(()=>[...document.querySelectorAll('#v-home .hero__dots i')].findIndex(x=>x.classList.contains('is-on')));
    assert.equal(await dot(),0);
    await page.waitForTimeout(8300);
    assert.equal(await dot(),0);
    await page.waitForFunction(()=>document.querySelector('#v-home .hero__dots i:nth-child(2).is-on'),null,{timeout:2500});
    const loaded=()=>page.evaluate(()=>Array.from(document.querySelectorAll('#v-home .row .card')).filter(x=>x._loaded).length);
    await page.waitForFunction(()=>document.querySelectorAll('#v-home .row .card__img').length===270,null,{timeout:10000});
    assert.equal(await loaded(),270);
    for(const button of [0,1]){
        if(button)await L.key(page,'RIGHT');
        assert.equal(await page.locator('#v-home .hero__btns .btn').nth(button).evaluate(b=>b.classList.contains('is-focused')),true);
        await L.key(page,'DOWN');
        assert.equal(await page.locator('#v-home .row .card.is-focused').count(),1);
        if(!button)await L.key(page,'UP');
    }
    const selected=()=>page.evaluate(()=>document.querySelector('#v-home .row .card.is-focused')._vodItem.id);
    const motion=()=>page.evaluate(()=>{
        const card=document.querySelector('#v-home .row .card.is-focused');
        const s=card.closest('.row')._strip;
        return [s.index,s._tapQueue,getComputedStyle(s.strip).transitionDuration,
            getComputedStyle(card).transitionDuration,getComputedStyle(s.strip).transitionTimingFunction];
    });
    await L.key(page,'RIGHT',1,60);
    assert.deepEqual((await motion()).slice(0,4),[1,0,'0.756s','0.684s']);
    await L.key(page,'RIGHT',2,30);
    assert.deepEqual((await motion()).slice(0,2),[1,2],'rapid taps wait for the next step');
    await L.key(page,'ENTER',1,550);
    assert.equal(await page.locator('.detail__title').first().textContent(),'a 3');
    await L.key(page,'BACKSPACE',1,600);
    assert.equal(await selected(),'a3');
    await L.key(page,'RIGHT',3,50);
    await page.waitForFunction(()=>TV.waveCruising,null,{timeout:1200});
    assert.deepEqual(await motion(),[5,1,'0.26s','0.24s','linear']);
    await page.waitForFunction(()=>!TV.waveCruising,null,{timeout:1200});
    assert.deepEqual((await motion()).slice(0,4),[6,0,'0.756s','0.684s']);
    await page.waitForTimeout(500);
    await L.key(page,'LEFT',2,55);
    await L.key(page,'RIGHT',1,60);
    await page.waitForFunction(()=>document.querySelector('#v-home .row .card.is-focused')._vodItem.id==='a6',null,{timeout:1000});
    await L.key(page,'DOWN',10,235);
    assert.equal(await page.locator('#v-home .home').evaluate(el=>getComputedStyle(el).transitionDuration),'0.756s');
    await page.waitForTimeout(850);
    const box=await page.locator('#v-home .row .card.is-focused').boundingBox();
    assert.ok(box.y>=0&&box.y+box.height<=1080,JSON.stringify(box));
    assert.equal(await loaded(),270);
    assert.equal(await page.locator('#v-home .row:first-child .card__img').count(),15);
    await L.key(page,'UP',10,235);
    await page.waitForSelector('#v-home .row:first-child .card.is-focused .card__img');
    assert.equal(await selected(),'a6');
    assert.equal(await dot(),1,'hero paused during row browsing');
    const posters=await page.evaluate(()=>{
        function source(ram,low,url) {
            TV.RAM_MB=ram;TV.LOW_RAM=low;
            const c=TV.card.poster({id:'quality'+ram,kind:'movie',title:'QA',year:2025,poster:url});
            c._loaded=true;c._art();
            const src=c.querySelector('.card__art')._artWant.url;
            TV.card.release(c);
            return src;
        }
        const base='https://image.tmdb.org/t/p/original/example.jpg';
        return [source(3072,false,base),source(2048,false,base),source(3072,true,base),source(4096,false,'/icon.png')];
    });
    assert.match(posters[0],/\/w500\//);
    assert.match(posters[1],/\/w185\//);
    assert.match(posters[2],/\/w185\//);
    assert.equal(posters[3],'/icon.png');
    assert.deepEqual(await page.evaluate(()=>qa.errors),[]);
    console.log('Passed Light Mode',light,'hero, rapid selection, Back, reversal, row visibility, poster sizing and preloading');
    await ctx.close();
}
(async()=>{for(const light of [false,true]) await run(light);})()
.catch(e=>{console.error(e);process.exitCode=1;}).finally(L.close);
