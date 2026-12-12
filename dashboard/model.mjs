import { ruleIds } from '../src/check.mjs';

export const SHA=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
export const LABEL=/^[a-z][a-z0-9_-]{0,47}$/;
const REPO=/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const REASONS=new Set(['insufficient_samples','timing','shared_read_missing','shared_read_increase',
  'temp_written_missing','temp_written_increase','scan_change']);
const ADVICE=new Set(['repeat_capture','review_access_path','investigate_latency','capture_buffers',
  'review_io','review_temp_io','review_estimates','review_tail']);
const levels=new Set(['error','warning']);
const verdicts=new Set(['PASS','BLOCK','SKIP','INCOMPLETE']);
export function need(ok,message) { if(!ok)throw Error(message); }
export const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const label=x=>typeof x==='string'&&LABEL.test(x);
const sha=x=>typeof x==='string'&&SHA.test(x);
const int=(x,max=1000000)=>Number.isSafeInteger(x)&&x>=0&&x<=max;
const number=(x,max=1e12)=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=max;
const delta=x=>x===null||typeof x==='number'&&Number.isFinite(x)&&Math.abs(x)<=2**52;
const known=(x,allowed)=>Array.isArray(x)&&x.length<=allowed.size&&new Set(x).size===x.length&&x.every(y=>allowed.has(y));
function shape(x,keys){need(obj(x)&&Object.keys(x).every(k=>keys.includes(k)),'Unknown or invalid configuration field');}
export function projectConfig(x){
  shape(x,['id','name','repository','repositoryId','installationId','requireStatic','queries']);
  need(label(x.id)&&typeof x.name==='string'&&x.name.trim()===x.name&&x.name.length>=1&&x.name.length<=100&&
    !/[\p{Cc}\p{Cf}]/u.test(x.name),'Invalid project name or ID');
  const requireStatic=x.requireStatic??true;
  need(typeof requireStatic==='boolean','Invalid static review requirement');
  const repository=x.repository??null,repositoryId=x.repositoryId??null,installationId=x.installationId??null;
  need(repository===null||typeof repository==='string'&&REPO.test(repository)&&!repository.split('/').includes('..')&&!repository.split('/').includes('.'),'Invalid GitHub repository');
  need(repositoryId===null&&installationId===null||repository!==null&&Number.isSafeInteger(repositoryId)&&repositoryId>0&&Number.isSafeInteger(installationId)&&installationId>0,'Invalid GitHub App binding');
  need(Array.isArray(x.queries??[])&&(x.queries??[]).length<=16,'Too many query policies');
  const queries=(x.queries??[]).map(q=>{
    shape(q,['name','critical','minSamples','maxPercent','minMs','failOnScan','executionsPerDay']);
    const {name,critical=true,minSamples=3,maxPercent=20,minMs=5,failOnScan=true,executionsPerDay=null}=q;
    need(label(name)&&typeof critical==='boolean'&&int(minSamples,256)&&minSamples>=1&&number(maxPercent,100000)&&number(minMs,86400000)&&typeof failOnScan==='boolean'&&
      (executionsPerDay===null||int(executionsPerDay,1e9)),'Invalid query policy');
    return {name,critical,minSamples,maxPercent,minMs,failOnScan,executionsPerDay};
  });
  need(new Set(queries.map(q=>q.name)).size===queries.length,'Duplicate query policy');
  return {id:x.id,name:x.name,repository,repositoryId,installationId,requireStatic,queries};
}
export function staticEvidence(report,commit,base){
  need(obj(report)&&report.schemaVersion===1&&report.head===commit&&report.base===base&&verdicts.has(report.verdict)&&
    typeof report.failed==='boolean'&&report.failed===['BLOCK','INCOMPLETE'].includes(report.verdict)&&
    int(report.files,4096)&&int(report.matched,4096)&&report.files<=report.matched&&
    int(report.blocking,50000)&&Array.isArray(report.findings)&&report.findings.length<=50000&&
    Array.isArray(report.incomplete)&&report.incomplete.length<=4096&&Array.isArray(report.policyIssues)&&report.policyIssues.length<=50000,
    'Invalid static report or revision mismatch');
  need(report.files+report.incomplete.length===report.matched,'Static coverage does not match reported files');
  const incompletePaths=new Set();
  for(const item of report.incomplete){
    need(obj(item)&&typeof item.file==='string'&&item.file.length>0&&item.file.length<=512&&
      typeof item.reason==='string'&&['nonregular_migration','removed_migration','missing_or_stale_reviewed_sql',
      'invalid_sql_blob','sql_review_incomplete'].includes(item.reason)&&!incompletePaths.has(item.file),'Invalid incomplete evidence');
    incompletePaths.add(item.file);
  }
  for(const issue of report.policyIssues)need(obj(issue)&&['expired','stale'].includes(issue.type)&&
    typeof issue.fingerprint==='string'&&/^[a-f0-9]{64}$/.test(issue.fingerprint),'Invalid policy issue');
  need(report.files>0||report.findings.length===0,'Findings without reviewed files');
  const counts=new Map();
  let blocking=0;
  for(const finding of report.findings){
    need(obj(finding)&&ruleIds.includes(finding.rule)&&levels.has(finding.level)&&typeof finding.blocking==='boolean','Invalid finding');
    if(finding.blocking)blocking++;
    counts.set(finding.rule,(counts.get(finding.rule)??0)+1);
  }
  const expected=report.incomplete.length?'INCOMPLETE':blocking||report.policyIssues.length?'BLOCK':report.matched?'PASS':'SKIP';
  need(blocking===report.blocking&&expected===report.verdict,'Inconsistent static verdict');
  return {verdict:expected,files:report.files,matched:report.matched,blocking,policyIssues:report.policyIssues.length,
    incomplete:report.incomplete.length,rules:[...counts].sort(([a],[b])=>a.localeCompare(b)).map(([rule,count])=>({rule,count}))};
}
function queryEvidence(q){
  need(obj(q)&&label(q.name)&&number(q.beforeMs)&&number(q.afterMs)&&int(q.beforeSamples,256)&&q.beforeSamples>=1&&
    int(q.afterSamples,256)&&q.afterSamples>=1&&known(q.reasons,REASONS)&&int(q.scanChanges,8192)&&
    q.verdict===(q.reasons.length?'BLOCK':'PASS'),'Invalid performance evidence');
  need(!q.reasons.includes('scan_change')||q.scanChanges>0,'Scan reason contradicts evidence');
  const recommendations=q.recommendations??[];
  need(known(recommendations,ADVICE),'Invalid recommendation codes');
  const deltaReadBlocks=q.deltaReadBlocks??null,deltaTempBlocks=q.deltaTempBlocks??null;
  need(delta(deltaReadBlocks)&&delta(deltaTempBlocks),'Invalid block deltas');
  return {name:q.name,beforeMs:q.beforeMs,afterMs:q.afterMs,beforeSamples:q.beforeSamples,afterSamples:q.afterSamples,
    scanChanges:q.scanChanges,reasons:[...q.reasons].sort(),verdict:q.verdict,deltaReadBlocks,deltaTempBlocks,
    recommendations:[...recommendations].sort()};
}
export function performanceEvidence(report,name){
  need(obj(report),'Invalid performance report');
  if(report.schema_version===1){
    need(report.redacted===true&&typeof report.failed==='boolean'&&label(name)&&
      Array.isArray(report.scan_changes)&&Array.isArray(report.recommendations??[]),'Expected a redacted native report and opaque query label');
    const q=queryEvidence({name,beforeMs:report.before?.median_ms,afterMs:report.after?.median_ms,
      beforeSamples:report.before?.samples,afterSamples:report.after?.samples,reasons:report.reasons,
      scanChanges:report.scan_changes.length,verdict:report.failed?'BLOCK':'PASS',
      deltaReadBlocks:report.delta_read_blocks,deltaTempBlocks:report.delta_temp_blocks,
      recommendations:(report.recommendations??[]).map(a=>a?.code)});
    return {incomplete:false,blocked:report.failed,queries:[q]};
  }
  if(report.verdict==='INCOMPLETE')return {incomplete:true,blocked:false,queries:[]};
  if(report.review!==undefined)need(report.schemaVersion===1&&['PASS','BLOCK'].includes(report.verdict)&&
    report.failed===(report.verdict==='BLOCK'),'Invalid rehearsal verdict');
  const r=report.review??report;
  need(obj(r)&&r.schemaVersion===1&&['PASS','BLOCK'].includes(r.verdict)&&typeof r.failed==='boolean'&&
    r.failed===(r.verdict==='BLOCK')&&Array.isArray(r.queries)&&r.queries.length>=1&&r.queries.length<=16,
    'Invalid combined report');
  const queries=r.queries.map(queryEvidence);
  need(new Set(queries.map(q=>q.name)).size===queries.length,'Duplicate query labels');
  need(r.failed||!queries.some(q=>q.verdict==='BLOCK'),'Inconsistent combined verdict');
  if(report.review!==undefined)need(report.failed||!r.failed,'Rehearsal contradicts combined verdict');
  return {incomplete:false,blocked:r.failed||report.verdict==='BLOCK',queries};
}
export function assess(config,input){
  shape(input,['commit','base','pr','run','staticReport','performanceReport','query']);
  const {commit,base=null,pr=null,run}=input;
  need(sha(commit)&&(base===null||sha(base))&&label(run)&&
    (pr===null||Number.isSafeInteger(pr)&&pr>0&&base!==null),'Invalid review identity');
  need(input.staticReport!==undefined||input.performanceReport!==undefined,'Supply review evidence');
  const staticReview=input.staticReport===undefined?null:staticEvidence(input.staticReport,commit,base);
  const perf=input.performanceReport===undefined?null:performanceEvidence(input.performanceReport,input.query);
  const policies=new Map(config.queries.map(q=>[q.name,q]));
  const present=new Set((perf?.queries??[]).map(q=>q.name));
  const missing=config.queries.filter(q=>q.critical&&!present.has(q.name)).map(q=>q.name).sort();
  const queries=(perf?.queries??[]).map(q=>{
    const p=policies.get(q.name);
    const reasons=[];
    if(p){
      if(Math.min(q.beforeSamples,q.afterSamples)<p.minSamples)reasons.push('insufficient_samples');
      if(q.afterMs>q.beforeMs+Math.max(p.minMs,q.beforeMs*p.maxPercent/100))reasons.push('timing');
      if(p.failOnScan&&q.scanChanges>0)reasons.push('scan_change');
    }
    const extra=p?.executionsPerDay==null?null:Math.max(0,q.afterMs-q.beforeMs)*p.executionsPerDay/1000;
    const recommendations=new Set(q.recommendations);
    for(const code of [...q.reasons,...reasons]){
      if(code==='timing')recommendations.add('investigate_latency');
      if(code==='scan_change')recommendations.add('review_access_path');
      if(code==='insufficient_samples')recommendations.add('repeat_capture');
      if(code==='shared_read_increase')recommendations.add('review_io');
      if(code==='temp_written_increase')recommendations.add('review_temp_io');
      if(code.endsWith('_missing'))recommendations.add('capture_buffers');
    }
    return {...q,critical:p?.critical??false,policyReasons:reasons,estimatedExtraSecondsPerDay:extra,
      recommendations:[...recommendations].sort(),effectiveVerdict:q.verdict==='BLOCK'||reasons.length?'BLOCK':'PASS'};
  }).sort((a,b)=>a.name.localeCompare(b.name));
  const incomplete=(config.requireStatic&&(!staticReview||staticReview.verdict==='INCOMPLETE'))||
    staticReview?.verdict==='INCOMPLETE'||perf?.incomplete||missing.length>0;
  const blocked=staticReview?.verdict==='BLOCK'||perf?.blocked||queries.some(q=>q.effectiveVerdict==='BLOCK');
  // Missing required evidence is never reported as a successful review.
  const verdict=incomplete?'INCOMPLETE':blocked?'BLOCK':staticReview?.verdict==='SKIP'&&!queries.length?'SKIP':'PASS';
  return {schemaVersion:1,project:config.id,commit,base,pr,run,verdict,
    staticReview,missingQueries:missing,queries,policy:{requireStatic:config.requireStatic,queries:config.queries}};
}
export const adviceText={
  repeat_capture:'Repeat captures under comparable load.',
  review_access_path:'Inspect changed access paths and test candidate indexes on a copy.',
  investigate_latency:'Reproduce the slowdown; inspect plan and IO before choosing a fix.',
  capture_buffers:'Capture BUFFERS for every sample.',
  review_io:'Check cache state, visited rows and index/query changes.',
  review_temp_io:'Inspect sort/hash spills and cardinality before tuning memory.',
  review_estimates:'Review row estimates and statistics; confirm with repeated plans.',
  review_tail:'Investigate observed p95 behavior; this is advisory.'
};
