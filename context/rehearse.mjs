import { parseArgs } from 'node:util';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { readJson, readLocal, requireThat, shape } from './files.mjs';
import { parseStatements, readOnly, MAX_SQL_BYTES } from './ast.mjs';
import { contextualReview, validateSnapshot } from './review.mjs';
import { check } from '../src/check.mjs';
import { runFixture } from '../scripts/disposable-postgres.mjs';

const MAX_STATEMENT = 64 * 1024;
const setupKinds = new Set(['CreateStmt','AlterTableStmt','IndexStmt','InsertStmt','CreateSeqStmt']);
const migrationKinds = new Set(['CreateStmt','AlterTableStmt','IndexStmt','DropStmt','RenameStmt',
  'InsertStmt','UpdateStmt','DeleteStmt','CreateSeqStmt','TruncateStmt']);
const marker = 'GUARD_JSON_END';
const snapshotSQL = readFileSync(new URL('./snapshot.sql',import.meta.url),'utf8');

function accept(items,kinds) {
  for (const item of items) {
    requireThat(kinds.has(item.kind) && Buffer.byteLength(item.source) <= MAX_STATEMENT,
      'Statement kind or size not supported by disposable rehearsal');
    if (item.kind === 'DropStmt') requireThat(['OBJECT_TABLE','OBJECT_INDEX','OBJECT_SEQUENCE'].includes(item.node.removeType),
      'Unsupported DROP object in rehearsal');
  }
}
async function load(path) {
  const sql = readLocal(path,MAX_SQL_BYTES);
  check(sql,'postgres'); // Reject explicit unsafe lexical/session settings first.
  return {sql,items:await parseStatements(sql)};
}
function frames(array) {
  return [String(array.length),...array];
}

async function prepare(manifest) {
  shape(manifest,['version','baseline','migration','queries','failOn'],'Invalid rehearsal manifest');
  requireThat(manifest.version===1 && Array.isArray(manifest.queries) &&
    manifest.queries.length>=1 && manifest.queries.length<=4 &&
    ['warning','error'].includes(manifest.failOn ?? 'warning'),'Invalid rehearsal version, policy or query count');
  const baseline = await load(manifest.baseline);
  const migration = await load(manifest.migration);
  accept(baseline.items,setupKinds);
  accept(migration.items,migrationKinds);
  const queries = [];
  const names = new Set();
  for (const q of manifest.queries) {
    shape(q,['name','sql','minSamples','maxPercent','minMs','failOnScan','maxReadBlocksIncrease','maxTempBlocksIncrease'],
      'Invalid workload configuration');
    requireThat(typeof q.name==='string' && /^[a-z][a-z0-9_-]{0,47}$/.test(q.name) && !names.has(q.name),
      'Use unique opaque query labels');
    names.add(q.name);
    const {items} = await load(q.sql);
    requireThat(items.length===1 && readOnly(items[0]) &&
      Buffer.byteLength(items[0].source)<=MAX_STATEMENT,'Workload must be one read-only SELECT');
    const {minSamples=3,maxPercent=20,minMs=5,failOnScan=true}=q;
    requireThat(Number.isInteger(minSamples)&&minSamples>=3&&minSamples<=5 &&
      [maxPercent,minMs].every(n=>Number.isFinite(n)&&n>=0) &&
      typeof failOnScan==='boolean','Invalid sample count or timing budget');
    for (const n of [q.maxReadBlocksIncrease,q.maxTempBlocksIncrease])
      requireThat(n===undefined||(Number.isSafeInteger(n)&&n>=0&&n<=2**52-1),'Invalid block budget');
    const {sql:ignored,...budget}=q;
    queries.push({...budget,minSamples,maxPercent,minMs,failOnScan,source:items[0].source});
  }
  return {baseline,migration,queries,failOn:manifest.failOn??'warning'};
}

const shell = `
  psql -Xq -v ON_ERROR_STOP=1 -c "CREATE ROLE reviewer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT" </dev/null
  psql -Xq -v ON_ERROR_STOP=1 -c "CREATE DATABASE review OWNER reviewer" </dev/null
  export PGUSER=reviewer PGDATABASE=review
  export PGOPTIONS='-c statement_timeout=5000 -c lock_timeout=1000 -c idle_in_transaction_session_timeout=5000 -c search_path=public,pg_catalog'
  read_frame() { IFS= read -r -d '' "$1"; }
  apply_phase() {
    read_frame count
    for ((i=0;i<count;i++)); do
      read_frame sql
      psql -XAtq -v ON_ERROR_STOP=1 -c "$sql" </dev/null >/tmp/apply.log 2>&1
    done
  }
  capture_phase() {
    read_frame count
    for ((i=0;i<count;i++)); do
      read_frame sql
      PGOPTIONS="$PGOPTIONS -c default_transaction_read_only=on" psql -XAtq -v ON_ERROR_STOP=1 -c "$sql" </dev/null 2>/tmp/query.log
      printf '\\nGUARD_JSON_END\\n'
    done
  }
  apply_phase
  capture_phase
  apply_phase
  capture_phase
`;

export async function rehearse(manifest,binary) {
  requireThat(typeof binary==='string' && binary.length>0,'Choose a trusted SQL Time Machine executable');
  const input = await prepare(manifest);
  const names = input.queries.flatMap(q=>Array.from({length:q.minSamples},(_,i)=>[q.name,i+1]));
  const queries = input.queries.flatMap(q=>Array.from({length:q.minSamples},
    ()=> 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+q.source));
  const parts = [
    ...frames(input.baseline.items.map(i=>i.source)),
    ...frames([snapshotSQL,...queries]),
    ...frames(input.migration.items.map(i=>i.source)),
    ...frames(queries),
  ];
  requireThat(parts.every(s=>!s.includes('\0')),'NUL in rehearsal input');
  const output = runFixture(shell,parts.join('\0')+'\0',{redactErrors:true});
  const pieces = output.split(/\nGUARD_JSON_END\n/).map(s=>s.trim()).filter(Boolean);
  requireThat(pieces.length===1+names.length*2,'Incomplete capture from disposable database');
  let snapshot;
  try { snapshot=JSON.parse(pieces.shift()); validateSnapshot(snapshot); }
  catch { throw Error('Invalid catalog capture from disposable database'); }

  // The context model deliberately refuses unsupported transitions. A live
  // rehearsal still provides evidence, but must never hide an incomplete review.
  let context;
  try {
    context = await contextualReview(input.migration.sql,snapshot);
  } catch {
    context = {schemaVersion:1,findings:[],incomplete:true};
  }
  const dir = mkdtempSync(join(tmpdir(),'sql-change-review-'));
  const save = (name,content) => writeFileSync(join(dir,name),content,{flag:'wx',mode:0o600});
  try {
    save('change.sql',input.migration.sql);
    const fileMap = {before:new Map(),after:new Map()};
    for (const [phase,offset] of [['before',0],['after',names.length]]) {
      for (const [index,[name,n]] of names.entries()) {
        const file = phase+'-'+name+'-'+n+'.json';
        save(file,pieces[index+offset]);
        const group=fileMap[phase].get(name)??[];
        group.push(file);
        fileMap[phase].set(name,group);
      }
    }
    const combined = {version:1,migrations:'change.sql',failOn:input.failOn,queries:input.queries.map(q=>{
      const {source,...budget}=q;
      return {...budget,before:fileMap.before.get(q.name),after:fileMap.after.get(q.name)};
    })};
    save('review.json',JSON.stringify(combined));
    const cli=fileURLToPath(new URL('../bin/review.mjs',import.meta.url));
    const child=spawnSync(process.execPath,[cli,'--binary',resolve(binary),'--json','review.json'],
      {cwd:dir,encoding:'utf8',timeout:60000,maxBuffer:2*1024*1024,stdio:['ignore','pipe','pipe']});
    requireThat(!child.error && [0,1].includes(child.status),'Combined review failed or is incomplete');
    const report=JSON.parse(child.stdout);
    requireThat(report.schemaVersion===1&&typeof report.failed==='boolean','Invalid combined review report');
    const contextBlocked=context.findings.some(f=>f.level==='error'||input.failOn==='warning');
    const incomplete=Boolean(context.incomplete);
    const failed=report.failed||contextBlocked;
    return {schemaVersion:1,serverMajor:16,parserMajor:18,
      verdict:incomplete?'INCOMPLETE':failed?'BLOCK':'PASS',failed:failed||incomplete,
      context,review:report};
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

try {
  const {values,positionals}=parseArgs({allowPositionals:true,options:{binary:{type:'string'},help:{type:'boolean'}}});
  if (values.help) console.log('node context/rehearse.mjs --binary PATH MANIFEST.json (trusted reviewed SQL only)');
  else {
    requireThat(positionals.length===1,'Choose one rehearsal manifest');
    const result=await rehearse(readJson(positionals[0],64*1024),values.binary);
    console.log(JSON.stringify(result));
    process.exitCode=result.verdict==='INCOMPLETE'?2:Number(result.failed);
  }
} catch {
  console.error('Rehearsal incomplete: check manifest, reviewed SQL, parser, Docker, resource limits and trusted engine');
  process.exitCode=2;
}
