import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { Store } from './store.mjs';
import { createDashboard } from './server.mjs';

const load=name=>JSON.parse(readFileSync(new URL('../examples/dashboard/'+name+'.json',import.meta.url)));
const store=new Store(':memory:');const project=load('project');
store.register(project);store.register({...project,id:'other',name:'Other project'});
store.import(project.id,{commit:'1'.repeat(40),run:'sample-1',staticReport:load('static'),performanceReport:load('performance')});
const token='browser-fixture-'+ 'a'.repeat(40),server=createDashboard(store,token);
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const url='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox'],headless:true});
try{
  const page=await browser.newPage({viewport:{width:1280,height:900}});
  const failures=[];page.on('pageerror',e=>failures.push(e.message));
  await page.route('**/*',route=>new URL(route.request().url()).origin===url?route.continue():route.abort());
  await page.goto(url);await page.locator('#token').fill(token);await page.getByRole('button',{name:'Unlock'}).click();
  await page.locator('#workspace').waitFor({state:'visible'});
  await page.locator('#history .commit').first().waitFor();
  assert.match(await page.locator('#impact').innerText(),/360 sec\/day/);
  assert.match(await page.locator('#trend').innerText(),/20 ms/);
  await page.locator('#history .commit').first().click();await page.locator('#detail').waitFor({state:'visible'});
  assert.match(await page.locator('#review').innerText(),/Inspect changed access paths/);
  await page.locator('#projects').selectOption('other');await page.locator('#history').getByText('No matching review evidence.').waitFor();
  await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth)<=391);
  await page.getByRole('button',{name:'Lock',exact:true}).click();
  assert.equal(await page.locator('#workspace').isVisible(),false);
  assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
  assert.deepEqual(failures,[]);
  console.log('Private dashboard login, project isolation, history, advice, mobile and lock verified.');
}finally{await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));store.close();}
