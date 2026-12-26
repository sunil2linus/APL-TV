const {chromium}=require('playwright');const fs=require('fs');
const path=require('path');const APP=process.env.APP||path.join(__dirname,'..','..','app'), PORT=+process.env.QA_PORT||18600;
let server;function serve(){if(server)return;const http=require('http');const types={'.js':'application/javascript','.css':'text/css','.html':'text/html','.png':'image/png','.json':'application/json','.svg':'image/svg+xml','.woff2':'font/woff2','.ttf':'font/ttf'};
server=http.createServer((q,r)=>{let p=decodeURIComponent(q.url.split('?')[0]);if(p==='/')p='/index.html';const f=path.join(APP,p);
if(!f.startsWith(APP)||!fs.existsSync(f)||fs.statSync(f).isDirectory()){r.writeHead(404);r.end();return;}
r.writeHead(200,{'Content-Type':types[path.extname(f)]||'application/octet-stream','Cache-Control':'max-age=3600'});fs.createReadStream(f).pipe(r);}).listen(PORT,'127.0.0.1');server.unref();}
const FIX=fs.readFileSync(__dirname+'/fixture.js','utf8'), BR=fs.readFileSync(__dirname+'/bridge.js','utf8');
const sizes={tv:[1920,1080],port:[720,1600],land:[1733,780],tablet:[1536,2048]};
let browser;
async function open(dev,{fresh=false,ios=false}={}){
  serve();browser=browser||await chromium.launch({channel:process.env.QA_BROWSER || undefined});
  const [w,h]=sizes[dev];
  const ctx=await browser.newContext({viewport:{width:w,height:h},isMobile:dev!=='tv',hasTouch:dev!=='tv'});
  const page=await ctx.newPage();
  page.on('pageerror',e=>console.log('[pageerror]',dev,e.message));
  await page.addInitScript('window.__DEV='+JSON.stringify(dev)+';window.__fresh='+fresh+';'+BR+(ios?'window.APLAndroid.platform=()=>"ios";':''));
  await page.route('**/*',async r=>{const u=r.request().url();
    if(!u.startsWith('http://127.0.0.1:'+PORT))return r.abort();
    if(/\/js\/app\.js/.test(u)){const body=FIX+'\n'+fs.readFileSync(APP+'/js/app.js','utf8');return r.fulfill({contentType:'application/javascript',body});}
    return r.continue();});
  await page.goto('http://127.0.0.1:'+PORT+'/index.html');
  await page.waitForFunction(()=>window.TV_BOOT_OK&&TV.shell&&TV.shell.current(),null,{timeout:20000});
  await page.waitForTimeout(600);
  return {page,ctx};
}
async function key(page,name,n=1,gap=120){for(let i=0;i<n;i++){await page.evaluate(k=>{__aplKey('keydown',TV.KEY[k],false);__aplKey('keyup',TV.KEY[k],false)},name);await page.waitForTimeout(gap);}}
async function setPhone(page,w,h){await page.setViewportSize({width:w,height:h});await page.waitForTimeout(400);}
module.exports={open,key,setPhone,close:async()=>{if(browser)await browser.close();browser=null;if(server){server.close();server=null;}}};
// a Home with fake rows; returns after the view is shown
async function mountHome(page,opt={}){
  await page.evaluate(opt=>{
    const pic='/icon.png', Y=new Date().getFullYear();
    const mk=(p,n,kind)=>Array.from({length:n},(_,i)=>({id:p+i,title:p+' '+i,name:p+' '+i,kind:kind||(opt.mixed&&i%2?'series':'movie'),poster:pic+'?'+p+i,year:Y-(i%3),rating:9-i/50,wVote:9-((i*7)%50)/10,plot:'Plot of '+p+' '+i}));
    window.qaRows=[{title:'Row A',kind:'poster',items:mk('a',opt.first||15),all:mk('a',opt.n||90),def:{k:'a'}},{title:'Row B',kind:'poster',items:mk('b',15),all:mk('b',40)}];
    for(let r=0;r<(opt.extraRows||0);r++)qaRows.push({title:'Row '+r,kind:'poster',items:mk('r'+r+'x',15),all:mk('r'+r+'x',15)});
    if(opt.hero) qaRows[0].items.forEach(x=>{x.backdrop=pic;});
    window.qaExtra=[];
    const v=TV.vodView({id:'home',data:()=>Promise.resolve({rows:qaRows.map(r=>Object.assign({},r))}),
      more:()=>Promise.resolve(false),items:()=>Promise.resolve(qaRows[0].all.concat(qaExtra))});
    TV.views.home.hide&&TV.views.home.hide();
    TV.views.home=v; window.qaView=v;
    v.show(); TV.shell.refreshView();
  },opt);
  await page.waitForTimeout(700);
}
async function openSeeAll(page){
  await page.evaluate(()=>{TV.shell.toView&&TV.shell.toView();});
  await page.waitForTimeout(200);
  // first row: walk to its end (See All card) and OK
  for(let i=0;i<3;i++){ if(await page.evaluate(()=>!!document.querySelector('.rows .row .card.is-focused')))break; await key(page,'DOWN'); }
  for(let i=0;i<20;i++){ await key(page,'RIGHT',1,60); }
  await key(page,'ENTER',1,400);
  return page.evaluate(()=>!!document.querySelector('.wgrid'));
}
module.exports.mountHome=mountHome;module.exports.openSeeAll=openSeeAll;
async function tapEl(page,sel,idx=0){const b=await page.evaluate(([s,i])=>{const e=document.querySelectorAll(s)[i];if(!e)return null;const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]},[sel,idx]);if(!b)throw Error('no '+sel);await page.touchscreen.tap(b[0],b[1]);await page.waitForTimeout(450);}
module.exports.tapEl=tapEl;
async function drag(page,x,y,dx,dy,steps=12,ms=16){const c=await page.context().newCDPSession(page);
 await c.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
 for(let i=1;i<=steps;i++){await c.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+dx*i/steps,y:y+dy*i/steps}]});await page.waitForTimeout(ms);}
 await page.waitForTimeout(80);await c.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await c.detach();}
module.exports.drag=drag;
