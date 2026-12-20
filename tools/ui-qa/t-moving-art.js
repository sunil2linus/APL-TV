// A held Right must not hide already decoded covers. Touch defers cold synopsis calls.
const L=require('./lib'), assert=require('node:assert/strict');
async function run(dev, light) {
    const {page,ctx}=await L.open(dev);
    await page.evaluate(light=>{
        TV.SMALL=light;
        document.body.classList.toggle('is-light',light);
        if (window.__DEV !== 'tv') return;
        const original=HTMLImageElement.prototype.decode;
        HTMLImageElement.prototype.decode=function() {
            if(this.src.endsWith('?a4')) return new Promise(resolve=>{qa.release=resolve;});
            return original.call(this);
        };
    },light);
    await L.mountHome(page);
    await page.evaluate(()=>TV.shell.toView());
    for(let i=0;i<3&&!await page.locator('#v-home .row .card.is-focused').count();i++) await L.key(page,'DOWN');
    await page.waitForTimeout(850);
    if(dev==='tv') {
        await page.evaluate(()=>__aplKey('keydown',TV.KEY.RIGHT,false));
        await page.waitForFunction(()=>TV.waveMoving && qa.release,null,{timeout:2000});
        const held=await page.evaluate(()=>{
            const card=document.querySelector('#v-home .row .card.is-focused');
            return [getComputedStyle(card.closest('.row__strip')).transitionDuration,getComputedStyle(card).transitionDuration];
        });
        assert.deepEqual(held,['0.26s','0.24s']);
        await page.evaluate(()=>qa.release());
        await page.waitForFunction(()=>!!document.querySelector('#v-home .row .card__img[src$="?a4"]'),null,{timeout:1200});
        assert.ok(await page.evaluate(()=>TV.waveMoving));
        await page.evaluate(()=>__aplKey('keyup',TV.KEY.RIGHT,false));
        assert.equal(await page.evaluate(()=>TV.waveMoving),false);
        const selection=()=>page.evaluate(()=>document.querySelector('#v-home .row .card.is-focused')._vodItem.id);
        const released=await selection();
        await page.waitForTimeout(320);
        assert.equal(await selection(),released,'release stops hold');
    } else {
        const point=await page.evaluate(()=>{
            const s=document.querySelector('#v-home .row .card.is-focused').closest('.row')._strip;
            const b=s.cards[1].getBoundingClientRect();
            qa.calls=[];qa.duration=null;
            TV.meta.enabled=()=>true; TV.meta.known=()=>null;
            TV.meta.lookup=async x=>{qa.calls.push([x.id,!!TV.touchMoving]);return null;};
            const wave=s.applyWave;
            s.applyWave=function(pos){
                wave.call(s,pos);
                const c=s.cards[Math.round(pos)];
                if (c && c.classList.contains('is-wave')) qa.duration=getComputedStyle(c).transitionDuration;
            };
            return [Math.min(innerWidth-40,b.left+b.width*.75),Math.min(innerHeight-130,b.top+90)];
        });
        await L.drag(page,point[0],point[1],-Math.min(400,point[0]-35),1,16,18);
        await page.waitForFunction(()=>!TV.touchMoving&&qa.calls.length>0,null,{timeout:3000});
        const result=await page.evaluate(()=>({calls:qa.calls,duration:qa.duration,
            id:document.querySelector('#v-home .row .card.is-focused')._vodItem.id}));
        assert.equal(result.duration,'0s');
        assert.deepEqual(result.calls[0],[result.id,false]);
        assert.ok(result.calls.every(x=>!x[1]));
    }
    assert.deepEqual(await page.evaluate(()=>qa.errors),[]);
    console.log(dev,'Light Mode',light,'passed');
    await ctx.close();
}
(async()=>{for(const light of [false,true]) for(const dev of ['tv','port','land']) await run(dev,light);})()
.catch(e=>{console.error(e);process.exitCode=1;}).finally(L.close);
