const L=require('./lib');(async()=>{let errs=[];
for(const dev of ['tv','port','land']){const {page,ctx}=await L.open(dev);page.on('pageerror',e=>errs.push(dev+': '+e.message));
 for(const tab of ['movies','series','live','guide','home']){try{await page.evaluate(t=>TV.shell.go(t),tab);await page.waitForTimeout(500);
  await page.evaluate(()=>TV.shell.toView&&TV.shell.toView());await L.key(page,'DOWN',2,120);await L.key(page,'RIGHT',3,120);
  if(tab==='movies'||tab==='series'){await L.key(page,'ENTER',1,600);await L.key(page,'DOWN',2,150);await L.key(page,'UP',2,150);await L.key(page,'BACKSPACE',1,400);}
 }catch(e){errs.push(dev+' '+tab+' '+e.message)}}
 if(process.env.QA_SHOTS) await page.screenshot({path:process.env.QA_SHOTS+'/smoke-'+dev+'.png'});
 errs=errs.concat((await page.evaluate(()=>qa.errors)).map(e=>dev+': '+e));await ctx.close();}
console.log(errs.length?errs.join('\n'):'smoke OK');await L.close();process.exit(errs.length?1:0)})();
