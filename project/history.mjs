import { parseArgs } from 'node:util';
import { lstatSync,readFileSync,writeFileSync,mkdirSync,readdirSync,unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { uniqueKeys } from '../src/policy.mjs';
import { requireThat } from './repository.mjs';

const commitPattern=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const labelPattern=/^[a-z][a-z0-9_-]{0,47}$/;
const reasonCodes=new Set(['insufficient_samples','timing','shared_read_missing','shared_read_increase',
  'temp_written_missing','temp_written_increase','scan_change']);
const numeric=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=1e12;
const count=n=>Number.isInteger(n)&&n>=1&&n<=256;
function read(path,limit=2*1024*1024) {
  const stat=lstatSync(path);
  requireThat(stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=limit,'Expected a bounded regular JSON file');
  const bytes=readFileSync(path);
  requireThat(bytes.length<=limit,'JSON file exceeds limit');
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  const object=JSON.parse(text);uniqueKeys(text);return object;
}
function project(query) {
  const {name,beforeMs,afterMs,beforeSamples,afterSamples,reasons,scanChanges}=query;
  requireThat(labelPattern.test(name)&&numeric(beforeMs)&&numeric(afterMs)&&count(beforeSamples)&&count(afterSamples)&&
    Array.isArray(reasons)&&reasons.length<=reasonCodes.size&&new Set(reasons).size===reasons.length&&
    reasons.every(r=>reasonCodes.has(r))&&Number.isSafeInteger(scanChanges)&&scanChanges>=0&&scanChanges<=8192,
    'Invalid redacted comparison record');
  requireThat(query.verdict===(reasons.length?'BLOCK':'PASS'),'Inconsistent comparison verdict');
  return {name,beforeMs,afterMs,beforeSamples,afterSamples,scanChanges,reasons,verdict:query.verdict};
}
function fromReport(input,name) {
  if(input.schema_version===1 && input.redacted===true) {
    requireThat(typeof name==='string'&&labelPattern.test(name),'Supply an opaque --query label for native reports');
    return [project({name,beforeMs:input.before?.median_ms,afterMs:input.after?.median_ms,
      beforeSamples:input.before?.samples,afterSamples:input.after?.samples,reasons:input.reasons,
      scanChanges:input.scan_changes?.length,verdict:input.failed===true?'BLOCK':input.failed===false?'PASS':null})];
  }
  if(input.verdict==='INCOMPLETE')throw Error('Incomplete rehearsal cannot be recorded');
  const report=input.review??input;
  requireThat(report.schemaVersion===1&&['PASS','BLOCK'].includes(report.verdict)&&
    Array.isArray(report.queries)&&report.queries.length>=1&&report.queries.length<=16,'Expected a combined or redacted native report');
  const rows=report.queries.map(project);
  requireThat(new Set(rows.map(r=>r.name)).size===rows.length,'Duplicate query labels');
  const result=name===undefined?rows:rows.filter(r=>r.name===name);
  requireThat(result.length>0,'Query label not found');return result;
}
function directory(path,create) {
  requireThat(typeof path==='string'&&path.length>0,'Supply a private history directory');
  if(create)mkdirSync(path,{recursive:true,mode:0o700});
  const stat=lstatSync(path);
  requireThat(stat.isDirectory()&&!stat.isSymbolicLink(),'History directory must be a regular directory');
}
function record(dir,commit,report,name) {
  requireThat(typeof commit==='string'&&commitPattern.test(commit),'Supply a full commit SHA');
  const rows=fromReport(read(report),name);directory(dir,true);
  const capturedAt=new Date().toISOString();
  const written=[];
  try {
    for(const row of rows) {
      const file=join(dir,commit+'-'+row.name+'.json');
      writeFileSync(file,JSON.stringify({schemaVersion:1,commit,capturedAt,...row})+'\n',{flag:'wx',mode:0o600});
      written.push(file);
    }
  } catch(error) {for(const file of written)unlinkSync(file);throw error;}
  return rows.length;
}
function series(dir,name) {
  directory(dir,false);
  const files=readdirSync(dir).filter(f=>/^[a-f0-9]{40}(?:[a-f0-9]{24})?-[a-z][a-z0-9_-]{0,47}\.json$/.test(f));
  requireThat(files.length<=4096,'History exceeds 4,096 records');
  return files.map(file=>{
    const row=read(join(dir,file),16*1024);
    requireThat(row.schemaVersion===1&&commitPattern.test(row.commit)&&
      typeof row.capturedAt==='string'&&Number.isFinite(Date.parse(row.capturedAt))&&
      file===row.commit+'-'+row.name+'.json','Invalid history record');
    return {schemaVersion:1,commit:row.commit,capturedAt:new Date(row.capturedAt).toISOString(),...project(row)};
  }).filter(row=>!name||row.name===name).sort((a,b)=>a.capturedAt.localeCompare(b.capturedAt)||
    a.commit.localeCompare(b.commit)||a.name.localeCompare(b.name));
}
try {
  const {values,positionals}=parseArgs({allowPositionals:true,options:{dir:{type:'string'},commit:{type:'string'},
    report:{type:'string'},query:{type:'string'},json:{type:'boolean'},help:{type:'boolean'}}});
  if(values.help)console.log('node project/history.mjs record --dir DIR --commit SHA --report JSON [--query LABEL]\nnode project/history.mjs list --dir DIR [--query LABEL] [--json]');
  else {
    requireThat(positionals.length===1,'Choose record or list');
    if(values.query!==undefined)requireThat(labelPattern.test(values.query),'Invalid query label');
    if(positionals[0]==='record')console.log('Recorded '+record(values.dir,values.commit,values.report,values.query)+' comparison(s)');
    else if(positionals[0]==='list') {
      const rows=series(values.dir,values.query);
      if(values.json)console.log(JSON.stringify(rows));
      else console.log(['COMMIT        QUERY                  BEFORE ms   AFTER ms    VERDICT',
        ...rows.map(r=>r.commit.slice(0,12)+'  '+r.name.padEnd(22)+' '+r.beforeMs.toFixed(3).padStart(10)+' '+r.afterMs.toFixed(3).padStart(10)+'  '+r.verdict)].join('\n'));
    } else throw Error('Unknown history command');
  }
} catch(error){console.error('History incomplete: '+(error.code?'Check files; existing measurements are never overwritten':error.message));process.exitCode=2;}
