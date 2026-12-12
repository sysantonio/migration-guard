import assert from 'node:assert/strict';
import { mkdtempSync,statSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { Store } from './store.mjs';
import { config,evidence,sha } from './benchmark-fixture.mjs';
const dir=mkdtempSync(join(tmpdir(),'scr-validation-')),db=join(dir,'benchmark.sqlite');
const round=n=>Number(n.toFixed(3));
let s;
function worker(id){
  return new Promise((resolve,reject)=>{
    const p=spawn(process.execPath,[fileURLToPath(new URL('./benchmark-worker.mjs',import.meta.url)),db,String(id)],{stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';const timer=setTimeout(()=>p.kill(),30000);
    p.stdout.on('data',x=>stdout+=x);p.stderr.on('data',x=>stderr+=x);
    p.once('error',error=>{clearTimeout(timer);reject(error);});
    p.once('close',code=>{
      clearTimeout(timer);
      if(code!==0)return reject(Error('Concurrent worker failed: '+stderr.slice(0,1000)));
      try{resolve(JSON.parse(stdout.trim()));}catch(error){reject(error);}
    });
  });
}
try{
  const cpu=process.cpuUsage(),started=performance.now();
  s=new Store(db);
  for(let p=0;p<20;p++){
    const id='project-'+p;s.register(config(id));
    for(let i=0;i<100;i++)s.import(id,evidence(sha(p*100+i+1),'run',i));
  }
  const insertMs=performance.now()-started;
  const timings=[];
  for(let i=0;i<100;i++){
    const started=performance.now();
    const page=s.reviews('project-'+(i%20),50);
    assert.equal(page.length,50);
    assert.equal(s.reviews('project-'+(i%20),50,page.at(-1).id).length,50);
    timings.push(performance.now()-started);
  }
  timings.sort((a,b)=>a-b);
  assert.equal(s.projects().reduce((n,p)=>n+p.total,0),2000);
  s.close();s=undefined;
  const concurrentStarted=performance.now();
  const workers=await Promise.allSettled([0,1,2,3].map(worker));
  for(const w of workers)if(w.status==='rejected')throw w.reason;
  assert.equal(workers.reduce((n,w)=>n+w.value.replayed,0),3);
  const concurrentMs=performance.now()-concurrentStarted;
  s=new Store(db);
  assert.equal(s.projects().find(p=>p.id==='parallel').total,401);
  assert.equal(s.projects().reduce((n,p)=>n+p.total,0),2401);
  assert.equal(s.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  const pages=[];let cursor=Number.MAX_SAFE_INTEGER;
  for(;;){const page=s.reviews('parallel',100,cursor);if(!page.length)break;pages.push(...page.map(r=>r.id));cursor=page.at(-1).id;}
  assert.equal(new Set(pages).size,401);assert.equal(pages.length,401);
  s.close();s=undefined;
  const used=process.cpuUsage(cpu);
  console.log(JSON.stringify({benchmark:'sqlite-generated-v1',projects:21,reviews:2401,query_evidence:19208,
    sequential_imports:2000,insert_ms:round(insertMs),reviews_per_second:round(2000000/insertMs),
    two_page_read_p95_ms:round(timings[94]),concurrent_workers:4,concurrent_unique:401,duplicate_replays:3,
    concurrent_ms:round(concurrentMs),db_bytes:statSync(db).size,
    main_process_max_rss_kib:process.resourceUsage().maxRSS,main_process_cpu_ms:round((used.user+used.system)/1000),
    integrity:'ok',pagination:'ok'}));
}finally{if(s)s.close();rmSync(dir,{recursive:true,force:true});}
