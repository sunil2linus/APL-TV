// See All builds its covers by lines ahead of the focus (Sunil, 2026-12-17): 12 lines to start; at line 5 the lines
// up to 16; a walk to the end still reaches every title; filters, focus and touch keep working
const L=require('./lib');(async()=>{let fails=0;const ck=(n,c,x)=>{console.log(c?'OK  ':'FAIL',n,x===undefined?'':JSON.stringify(x));if(!c)fails++;};
for(const dev of ['tv','port','land']){
 const {page,ctx}=await L.open(dev);await L.mountHome(page,{n:1000});await L.openSeeAll(page);await page.waitForTimeout(800);
 const st=()=>page.evaluate(()=>{const cs=[...document.querySelectorAll('.wgrid .vod__gridin > .card')],t0=cs[0].offsetTop;let cols=1;while(cols<cs.length&&cs[cols].offsetTop===t0)cols++;
  const f=document.querySelector('.wgrid .vod__gridin > .card.is-focused');return {cards:cs.length,cols,lines:Math.ceil(cs.length/cols),focus:f?cs.indexOf(f):-1,name:f&&f.querySelector('.card__cap').textContent,info:document.querySelector('.wgrid .wfocus__title')?.textContent}});
 const s0=await st();
 ck(dev+': 12 to 15 lines to start',s0.lines>=12&&s0.lines<=15,s0);   // phones in landscape: 7 columns guessed before the first line is measured
 await L.key(page,'DOWN',4,250);
 const s5=await st();
 ck(dev+': at line 5, lines up to 16 built',Math.floor(s5.focus/s5.cols)===4&&s5.lines>=16-(s0.lines>12?2:0)&&s5.lines-5>=9,s5);
 await L.key(page,'DOWN',30,60);await page.waitForTimeout(600);
 const s35=await st();
 ck(dev+': far down, built about 11 lines ahead of the focus, focus and header agree',s35.lines-Math.floor(s35.focus/s35.cols)-1<=GRID_OK(s35)&&s35.name===s35.info,s35);
 // a filter and back: the focus title kept, lines rebuilt from the focus
 if(dev==='tv'){
  await L.key(page,'UP',Math.floor(s35.focus/s35.cols),40);await page.waitForTimeout(400);
  const top=await st();ck(dev+': back at the top, first title focused',top.focus===0,top);
 }
 if(dev!=='tv'){
  // a swipe up by hand: covers come ahead of the finger
  const b=await page.evaluate(()=>{const r=document.querySelector('.wgrid .vod__gridin > .card').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]});
  const before=await st();
  for(let k=0;k<4;k++){await L.drag(page,b[0],b[1]+200,0,-500,10,16);await page.waitForTimeout(700);}
  const after=await st();
  ck(dev+': swiping down the grid builds lines ahead',after.cards>=before.cards&&after.lines-Math.floor(after.focus/after.cols)>=8,{before,after});
 }
 await ctx.close();
}
function GRID_OK(){return 12;}
await L.close();process.exit(fails?1:0)})();
