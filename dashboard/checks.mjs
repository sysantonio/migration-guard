import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync,createVerify } from 'node:crypto';
import { Store } from './store.mjs';
import { assess,projectConfig } from './model.mjs';
import { createDashboard } from './server.mjs';
import { jwt,publishCheck,currentPullRequest } from './github.mjs';

const commit='1'.repeat(40),base='2'.repeat(40);
const load=name=>JSON.parse(readFileSync(new URL('../examples/dashboard/'+name+'.json',import.meta.url)));
const staticReport=(head=commit,target=null)=>({...load('static'),head,base:target});
const performanceReport=()=>load('performance');
const input=(run='sample-1')=>({commit,run,staticReport:staticReport(),performanceReport:performanceReport()});
test('persistent immutable evidence, isolation, replay and projected privacy',t=>{
  const dir=mkdtempSync(join(tmpdir(),'scr-store-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const db=join(dir,'history.sqlite');
  let s=new Store(db);
  const c=load('project');
  s.register(c);s.register({...c,id:'second',name:'Second'});
  const data=input();
  data.staticReport.privateSQL='private_marker';
  data.performanceReport.queries[0].privatePlan='private_marker';
  const review=s.import(c.id,data);
  assert.equal(review.verdict,'BLOCK');assert.equal(review.queries[0].estimatedExtraSecondsPerDay,360);
  assert.ok(review.queries[0].recommendations.includes('review_access_path'));
  assert.equal(s.import(c.id,data).replayed,true);
  assert.throws(()=>s.import(c.id,{...data,performanceReport:{...data.performanceReport,queries:[]}}));
  const conflict=input();conflict.performanceReport.queries[0].afterMs=21;
  assert.throws(()=>s.import(c.id,conflict),/Conflicting/);
  assert.equal(s.reviews('second').length,0);
  assert.doesNotMatch(JSON.stringify(s.review(review.id)),/private_marker/);
  s.close();s=new Store(db);
  assert.equal(s.review(review.id).verdict,'BLOCK');assert.equal(s.projects()[0].total,1);
  assert.equal(s.reviews(c.id,10,review.id).length,0);
  s.close();
});
test('missing critical evidence cannot pass and project budget is independently enforced',()=>{
  const config=projectConfig(load('project'));
  assert.equal(assess(config,{commit,run:'static-only',staticReport:staticReport()}).verdict,'INCOMPLETE');
  const data=input();
  data.performanceReport.verdict='PASS';data.performanceReport.failed=false;
  data.performanceReport.queries[0].reasons=[];data.performanceReport.queries[0].verdict='PASS';
  const result=assess(config,data);
  assert.equal(result.verdict,'BLOCK');assert.deepEqual(result.queries[0].policyReasons,['timing','scan_change']);
  assert.throws(()=>assess(config,{...data,commit:base}),/revision mismatch/);
  assert.throws(()=>projectConfig({...load('project'),queries:[{name:'bad',minSamples:0}]}));
});
test('dashboard endpoints require operator token and reject cross-origin and writes',async t=>{
  const store=new Store(':memory:');store.register(load('project'));store.import('demo',input());
  const token='x'.repeat(48),server=createDashboard(store,token);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));store.close();});
  const url='http://127.0.0.1:'+server.address().port;
  const auth={Authorization:'Bearer '+token};
  assert.equal((await fetch(url+'/api/projects')).status,401);
  assert.equal((await fetch(url+'/api/projects',{headers:{...auth,Origin:'https://example.invalid'}})).status,403);
  assert.equal((await fetch(url+'/api/projects',{headers:auth,method:'POST'})).status,405);
  const res=await fetch(url+'/api/projects/demo/reviews',{headers:auth});
  assert.equal(res.status,200);assert.equal(res.headers.get('cache-control'),'no-store');
  assert.equal((await res.json())[0].verdict,'BLOCK');
  const page=await fetch(url+'/');assert.equal(page.status,200);
  assert.match(page.headers.get('content-security-policy'),/default-src 'none'/);
});
test('GitHub App JWT, scoped installation and stale revision rejection; no real API calls',async()=>{
  const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const signed=jwt('123',privateKey,1000),parts=signed.split('.');
  assert.equal(JSON.parse(Buffer.from(parts[1],'base64url')).iss,'123');
  assert.equal(createVerify('RSA-SHA256').update(parts.slice(0,2).join('.')).end().verify(publicKey,Buffer.from(parts[2],'base64url')),true);
  const config=projectConfig({...load('project'),repository:'owner/repo',repositoryId:42,installationId:84});
  const review=assess(config,{commit,base,pr:7,run:'sample-1',staticReport:staticReport(commit,base),performanceReport:performanceReport()});
  const calls=[];
  let stale=false,existing=false;
  const request=async(method,path,token,body)=>{
    calls.push({method,path,body});
    if(path==='/app/installations/84/access_tokens'){
      assert.deepEqual(body.repository_ids,[42]);assert.equal(body.permissions.checks,'write');return {token:'mock-token-'+ 'a'.repeat(48)};
    }
    if(path.endsWith('/pulls/7'))return {state:'open',number:7,base:{sha:base,repo:{id:42,full_name:'owner/repo'}},head:{sha:stale?'3'.repeat(40):commit}};
    if(path.includes('/check-runs?'))return {total_count:existing?1:0,check_runs:existing?[{id:12,app:{id:123},external_id:'scr:demo:7:'+commit}]:[]};
    if(path.endsWith('/check-runs')){assert.equal(body.head_sha,commit);assert.equal(body.conclusion,'failure');assert.match(body.output.summary,/order-total/);return{id:12,head_sha:commit};}
    if(path.endsWith('/check-runs/12')){assert.equal(method,'PATCH');return{id:12,head_sha:commit};}
    throw Error('Unexpected mocked route');
  };
  const options={credentials:{appId:'123',key:privateKey},request};
  assert.deepEqual(await currentPullRequest(config,7,options),{commit,base,pr:7});
  assert.equal((await publishCheck(config,review,options)).updated,false);
  existing=true;assert.equal((await publishCheck(config,review,options)).updated,true);
  const before=calls.length;stale=true;await assert.rejects(publishCheck(config,review,options),/revision changed/);
  assert.ok(calls.slice(before).every(c=>!c.path.includes('check-runs')));
});

test('rejects inconsistent static coverage and contradictory performance evidence',()=>{
  const config=projectConfig(load('project'));
  for(const change of [{files:0,matched:1},{files:1,matched:2},{files:0,matched:0}]){
    const data=input();
    Object.assign(data.staticReport,change);
    assert.throws(()=>assess(config,data),/coverage|verdict/);
  }
  const data=input();
  data.performanceReport.queries[0].scanChanges=0;
  assert.throws(()=>assess(config,data),/Scan reason/);
  const wrapped=input();
  wrapped.performanceReport={schemaVersion:1,verdict:'PASS',failed:false,review:performanceReport()};
  assert.throws(()=>assess(config,wrapped),/contradicts/);
});
