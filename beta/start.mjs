import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync,mkdtempSync,rmSync } from 'node:fs';
import { homedir,tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn,spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { Store } from '../dashboard/store.mjs';
import { createDashboard } from '../dashboard/server.mjs';
import { config,evidence,sha } from '../dashboard/benchmark-fixture.mjs';

process.umask(0o077);
const root=fileURLToPath(new URL('../',import.meta.url));
const {values}=parseArgs({options:{'self-test':{type:'boolean'},'no-browser':{type:'boolean'}}});
const selfTest=values['self-test']===true;
const temporary=selfTest?mkdtempSync(join(tmpdir(),'scr-beta-test-')):null;
const directory=temporary??join(process.platform==='win32'?(process.env.LOCALAPPDATA||homedir()):homedir(),'.sql-change-review-beta-0.5.1');
const database=join(directory,'demo.sqlite');
const scenarios=[
  {id:'demo-reservas',name:'DEMO · Reservas',labels:['availability','daily-bookings','resource-lookup'],last:'BLOCK'},
  {id:'demo-pedidos',name:'DEMO · Pedidos',labels:['customer-total','recent-orders','order-search'],last:'PASS'},
  {id:'demo-pagos',name:'DEMO · Pagos',labels:['payment-reconcile','daily-balance','pending-events'],last:'INCOMPLETE'}
];
function seed(s){
  for(const [p,scenario] of scenarios.entries()){
    const c=config(scenario.id,scenario.labels.length);c.name=scenario.name;
    c.queries.forEach((q,i)=>{q.name=scenario.labels[i];});
    s.register(c);
    for(let i=0;i<12;i++){
      const n=i===11&&scenario.last==='BLOCK'?10:i===11?11:i;
      const data=evidence(sha(10000+p*100+i),'demo-'+i,n,scenario.labels.length);
      data.performanceReport.queries.forEach((q,j)=>{q.name=scenario.labels[j];});
      if(i===11&&scenario.last==='INCOMPLETE')delete data.performanceReport;
      const r=s.import(scenario.id,data);
      if(i===11)assert.equal(r.verdict,scenario.last);
    }
  }
}
function engineTest(){
  const engine=join(root,'bin','sql-time-machine'+(process.platform==='win32'?'.exe':''));
  const opts={encoding:'utf8',timeout:15000,windowsHide:true,maxBuffer:2*1024*1024};
  const version=spawnSync(engine,['--version'],opts);
  assert.equal(version.status,0,version.stderr||version.error?.message);
  assert.match(version.stdout,/^sql-time-machine 0\.5\.1\s*$/);
  const r=spawnSync(engine,['--before',join(root,'examples','combined','before.json'),
    '--after',join(root,'examples','combined','after.json'),'--json','--redact','--fail-on-scan'],opts);
  assert.equal(r.status,1,r.stderr||r.error?.message);
  const report=JSON.parse(r.stdout);
  assert.equal(report.tool_version,'0.5.1');
  assert.equal(report.failed,true);
  assert.ok(report.reasons.includes('scan_change'));
  return {version:report.tool_version,beforeMs:report.before.median_ms,afterMs:report.after.median_ms,verdict:'BLOCK'};
}
let store,server;
async function close(){
  if(server){
    const instance=server;server=undefined;
    instance.closeAllConnections();
    if(instance.listening)await new Promise(r=>instance.close(r));
  }
  if(store){store.close();store=undefined;}
}
try{
  assert.ok(Number(process.versions.node.split('.')[0])>=24,'Node.js 24+ required');
  mkdirSync(directory,{recursive:true,mode:0o700});
  store=new Store(database);seed(store);
  const token=randomBytes(32).toString('hex');
  server=createDashboard(store,token);
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
  const url='http://127.0.0.1:'+server.address().port;
  const auth={Authorization:'Bearer '+token};
  const headers={headers:auth,signal:AbortSignal.timeout(10000)};
  const projects=await fetch(url+'/api/projects',headers);
  assert.equal(projects.status,200);
  const list=await projects.json();
  assert.ok(scenarios.every(s=>list.some(p=>p.id===s.id)));
  if(selfTest){
    assert.equal((await fetch(url+'/api/projects')).status,401);
    assert.equal((await fetch(url+'/api/projects',{headers:{...auth,Origin:'https://example.invalid'}})).status,403);
    assert.equal((await fetch(url+'/api/projects',{method:'POST',headers:auth})).status,405);
    assert.equal((await fetch(url+'/')).status,200);
    for(const s of scenarios){
      const response=await fetch(url+'/api/projects/'+s.id+'/reviews',headers);
      const rows=await response.json();
      assert.equal(rows.length,12);assert.equal(rows[0].verdict,s.last);
    }
    const engine=engineTest();
    await close();
    store=new Store(database);seed(store);
    assert.equal(store.projects().reduce((n,p)=>n+p.total,0),36);
    console.log(JSON.stringify({status:'PASS',platform:process.platform,node:process.version,projects:3,reviews:36,
      authentication:'ok',restart:'ok',engine}));
    await close();
  }else{
    console.log('\nSQL CHANGE REVIEW · BETA LOCAL 0.5.1');
    console.log('Datos de demostracion. Sin conexion a produccion ni GitHub App.');
    console.log('\nAbre: '+url+'\nToken de acceso (copia y pega en el panel):\n'+token+'\n');
    console.log('Base de datos local: '+database);
    console.log('Pulsa Ctrl+C para cerrar la aplicacion.');
    if(!values['no-browser']&&process.platform==='win32'){
      const browser=spawn('explorer.exe',[url],{detached:true,stdio:'ignore',windowsHide:true});
      browser.once('error',()=>console.log('Abre manualmente la direccion indicada.'));
      browser.unref();
    }
    let stopping=false;
    for(const signal of ['SIGINT','SIGTERM'])process.on(signal,async()=>{
      if(stopping)return;stopping=true;await close();process.exitCode=0;
    });
  }
}catch(error){
  console.error('Beta local: '+error.message);process.exitCode=2;await close();
}finally{if(temporary)rmSync(temporary,{recursive:true,force:true});}
