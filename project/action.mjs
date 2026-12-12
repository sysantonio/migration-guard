import { appendFileSync,mkdtempSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { projectReview,exitCode } from './repository.mjs';
const e=process.env;
const escape=s=>s.replaceAll('%','%25').replaceAll('\r','%0D').replaceAll('\n','%0A').replaceAll(':','%3A').replaceAll(',','%2C');
try {
  if (!e.INPUT_BASE) throw Error('Missing target commit SHA');
  const r=projectReview(e.INPUT_BASE);
  if (e.RUNNER_TEMP && e.GITHUB_OUTPUT) {
    const dir=mkdtempSync(join(e.RUNNER_TEMP,'sql-change-review-'));
    const path=join(dir,'report.json');
    if (/[\r\n]/.test(path)) throw Error('Unsafe runner path');
    writeFileSync(path,JSON.stringify(r,null,2)+'\n',{flag:'wx',mode:0o600});
    appendFileSync(e.GITHUB_OUTPUT,'report='+path+'\nverdict='+r.verdict+'\n');
  }
  const rows=[];
  for(const f of [...r.incomplete.map(x=>({...x,line:1,rule:'INCOMPLETE',level:'error',message:x.reason,blocking:true})),
    ...r.findings].sort((a,b)=>Number(b.blocking)-Number(a.blocking)).slice(0,40)) {
    console.log('::'+(f.blocking?'error':'notice')+' file='+escape(f.file)+',line='+f.line+',title='+escape(f.rule)+'::'+escape(f.message));
    rows.push('| '+f.file.replace(/[^A-Za-z0-9._/-]/g,'_')+' | '+f.line+' | '+f.rule+' | '+(f.blocking?'blocking':f.level)+' |');
  }
  for(const issue of r.policyIssues.slice(0,10))console.log('::error title=POLICY001::'+escape(issue.type+' exception '+issue.fingerprint));
  const summary=r.verdict+' · '+r.adapter+' · '+r.files+' reviewed files · '+r.blocking+' blockers · '+r.incomplete.length+' incomplete · '+r.policyIssues.length+' policy issues';
  console.log(summary);
  if(e.GITHUB_STEP_SUMMARY)appendFileSync(e.GITHUB_STEP_SUMMARY,
    ['## SQL Change Review',summary,'','| File | Line | Rule | Status |','|---|---:|---|---|',...rows,'',
      'Only committed files were inspected. Review policy and coverage; SQL sidecars are not proof of equivalence.',''].join('\n'));
  process.exitCode=exitCode(r);
} catch {console.log('::error::Project review incomplete; verify trusted base config and Git history');process.exitCode=2;}
