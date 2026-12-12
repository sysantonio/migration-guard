import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { check, ruleIds } from '../src/check.mjs';
import { evaluate, fingerprintFindings, identify, parsePolicy, uniqueKeys } from '../src/policy.mjs';

export const CONFIG = '.sql-change-review.json';
export const POLICY = '.sql-change-policy.json';
export const WORKFLOW = '.github/workflows/sql-change-review.yml';
export const ADAPTERS = ['sql','prisma','flyway','laravel','django'];
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const MiB = 1024*1024;
const text = bytes => new TextDecoder('utf-8',{fatal:true}).decode(bytes);
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export function requireThat(ok,message) { if (!ok) throw Error(message); }
export function safePath(path,allowRoot=false) {
  requireThat(typeof path==='string' && path.length>0 && path.length<=512 &&
    (allowRoot && path==='.' || path.split('/').every(s=>s && s!=='.' && s!=='..' &&
      !/[\\:\0\p{Cc}\p{Cf}]/u.test(s))), 'Invalid relative repository path');
  return path;
}
function git(...args) {
  try {
    return execFileSync('git',['--literal-pathspecs',...args],{stdio:['ignore','pipe','pipe'],maxBuffer:32*MiB,timeout:15000});
  } catch { throw Error('Cannot read Git history or repository limits exceeded'); }
}
export function rootCheck() {
  requireThat(text(git('rev-parse','--show-prefix')).trim()==='', 'Run from the root of the Git repository');
}
export function revision(ref) {
  requireThat(sha.test(ref), 'Expected a full lowercase Git commit SHA');
  requireThat(text(git('cat-file','-t',ref)).trim()==='commit','Expected a commit SHA');
  return ref;
}
function entry(ref,path) {
  safePath(path);
  const raw=text(git('ls-tree','-z','--full-tree',ref,'--',path));
  if (!raw) return null;
  const match=/^(100644|100755) blob ([a-f0-9]{40}|[a-f0-9]{64})\t([^\0]+)\0$/u.exec(raw);
  requireThat(match && match[3]===path,'Migration/config path is not a regular Git blob');
  return match[2];
}
function blob(ref,path,limit=4*MiB) {
  const oid=entry(ref,path);
  requireThat(oid,'Required committed file is missing');
  requireThat(Number(text(git('cat-file','-s',oid)))<=limit,'Committed file exceeds size limit');
  const bytes=git('cat-file','blob',oid);
  requireThat(bytes.length<=limit,'Committed file exceeds size limit');
  return bytes;
}
function json(bytes) {
  const source=text(bytes);
  const value=JSON.parse(source);
  uniqueKeys(source);
  return value;
}
export function validateConfig(c) {
  requireThat(c && typeof c==='object' && !Array.isArray(c) &&
    Object.keys(c).every(k=>['version','adapter','path','dialect','wrapped','failOn','policy'].includes(k)) &&
    c.version===1 && ADAPTERS.includes(c.adapter) && ['postgres','mysql'].includes(c.dialect) &&
    typeof c.wrapped==='boolean' && ['error','warning'].includes(c.failOn), 'Invalid project configuration');
  safePath(c.path,true);
  if (c.policy!==undefined) safePath(c.policy);
  return c;
}
function inScope(file,scope) {
  return scope==='.' || file===scope || file.startsWith(scope+'/');
}
function sourceOf(file,c) {
  if (!inScope(file,c.path)) return null;
  if (c.adapter==='sql') return /\.sql$/i.test(file)?file:null;
  if (c.adapter==='prisma') return /(?:^|\/)migration\.sql$/.test(file)?file:null;
  if (c.adapter==='flyway') return /(?:^|\/)[VR][^/]*__[^/]+\.sql$/i.test(file)?file:null;
  const source=file.replace(/\.review\.(?:sql|json)$/,'');
  if (c.adapter==='laravel') return /\.php$/i.test(source)?source:null;
  return /(?:^|\/)migrations\/[^/]+\.py$/i.test(source) && !source.endsWith('/__init__.py')?source:null;
}
export function projectReview(base) {
  rootCheck();
  const head=revision(text(git('rev-parse','HEAD')).trim());
  const trusted=base===undefined?head:revision(base);
  const c=validateConfig(json(blob(trusted,CONFIG,64*1024)));
  const partial=base!==undefined;
  if(c.path!=='.'){
    const scope=text(git('ls-tree','-z','--full-tree',trusted,'--',c.path));
    requireThat(/^(040000 tree|100(?:644|755) blob) [a-f0-9]{40,64}\t/.test(scope),'Configured migration scope is missing or nonregular in trusted revision');
  }
  const settings=parsePolicy(c.policy===undefined?'{"version":1}':text(blob(trusted,c.policy,MiB)),ruleIds);
  const ancestor=partial?revision(text(git('merge-base',trusted,head)).trim()):head;
  const all=partial?text(git('diff','--name-only','-z','--no-renames','--no-ext-diff','--no-textconv',ancestor,head,'--',c.path)):
    text(git('ls-tree','-r','--name-only','-z','--full-tree',head,'--',c.path));
  const sources=new Set();
  for (const file of all.split('\0').filter(Boolean)) {
    const source=sourceOf(file,c);
    if (source) sources.add(safePath(source));
  }
  requireThat(sources.size<=4096,'Too many migration files');
  requireThat(partial||sources.size>0,'No migrations match the configured adapter/path');
  const findings=[], incomplete=[];
  let files=0,statements=0,bytes=0;
  const sidecar=['laravel','django'].includes(c.adapter);
  for (const source of [...sources].sort()) {
    // Deletions and type changes must not turn a migration into a clean skip.
    let oid;
    try { oid=entry(head,source); } catch { incomplete.push({file:source,reason:'nonregular_migration'}); continue; }
    if (!oid) { incomplete.push({file:source,reason:'removed_migration'}); continue; }
    let sql;
    try {
      if (sidecar) {
        const original=blob(head,source);
        const rendered=blob(head,source+'.review.sql');
        const attestation=json(blob(head,source+'.review.json',16*1024));
        requireThat(attestation?.version===1 && Object.keys(attestation).length===3 &&
          attestation.sourceSha256===digest(original) && attestation.sqlSha256===digest(rendered),'Stale or missing reviewed SQL');
        bytes+=original.length;
        sql=rendered;
      } else sql=blob(head,source);
    } catch { incomplete.push({file:source,reason:sidecar?'missing_or_stale_reviewed_sql':'invalid_sql_blob'}); continue; }
    bytes+=sql.length;
    requireThat(bytes<=32*MiB,'Total reviewed input exceeds 32 MiB');
    let result,projected;
    try {
      result=check(text(sql),c.dialect,c.wrapped,identify);
      requireThat(result.statements>0,'Empty migration');
      const file=sidecar?source+'.review.sql':source;
      projected=fingerprintFindings(result.findings,file,c.dialect,c.wrapped);
    } catch { incomplete.push({file:source,reason:'sql_review_incomplete'}); continue; }
    requireThat(findings.length+projected.length<=50000,'Too many findings');
    for(const f of projected)findings.push(f);
    files++; statements+=result.statements;
  }
  const result=evaluate(findings,c.failOn,settings,partial);
  const verdict=incomplete.length?'INCOMPLETE':result.failed?'BLOCK':sources.size?'PASS':'SKIP';
  return {schemaVersion:1,head,base:partial?trusted:null,adapter:c.adapter,dialect:c.dialect,
    files,statements,matched:sources.size,verdict,failed:verdict==='BLOCK'||verdict==='INCOMPLETE',
    blocking:result.blocking,waived:result.waived,unverified:result.unverified,
    findings:result.findings.map(({file,line,rule,level,message,blocking,fingerprint})=>({file,line,rule,level,message,blocking,fingerprint})),
    policyIssues:result.policyIssues.map(({type,fingerprint})=>({type,fingerprint})),
    incomplete};
}
export function exitCode(report) { return report.verdict==='INCOMPLETE'?2:report.failed?1:0; }
