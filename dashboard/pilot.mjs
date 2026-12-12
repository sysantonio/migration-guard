// Uses a real public repository checkout in CI. All commits are local and disposable.
import assert from 'node:assert/strict';
import { spawnSync,execFileSync } from 'node:child_process';
import { readFileSync,appendFileSync,mkdtempSync,rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { Store } from './store.mjs';

const cwd=resolve(process.argv[2]??'');
const tool=p=>fileURLToPath(new URL('../'+p,import.meta.url));
const git=(...args)=>execFileSync('git',['-c','user.name=SCR Pilot','-c','user.email=pilot@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
const run=(p,...args)=>spawnSync(process.execPath,[tool(p),...args],{cwd,encoding:'utf8',timeout:15000});
assert.equal(git('rev-parse','HEAD'),'41440d60cc91383286cc46e1b8731286317e9b83');
assert.match(readFileSync(join(cwd,'schema.sql'),'utf8'),/slotproof_no_overlap/);
const started=Date.now();
const setup=run('project/init.mjs','--adapter','sql','--path','schema.sql','--dialect','postgres','--fail-on','error',
  '--action-ref','v0.5.0');
assert.equal(setup.status,0,setup.stderr);
git('add','.sql-change-review.json','.sql-change-policy.json','.github/workflows/sql-change-review.yml');
git('commit','-qm','Ephemeral pilot setup');
const base=git('rev-parse','HEAD');
const baseline=run('project/cli.mjs');assert.equal(baseline.status,0,baseline.stderr);
const before=JSON.parse(baseline.stdout);assert.equal(before.files,1);
appendFileSync(join(cwd,'schema.sql'),'\nDROP TABLE slotproof_reservations;\n');
git('add','schema.sql');git('commit','-qm','Ephemeral unsafe migration');
const head=git('rev-parse','HEAD');
const candidate=run('project/cli.mjs','--base',base);assert.equal(candidate.status,1,candidate.stderr);
const report=JSON.parse(candidate.stdout);assert.ok(report.findings.some(f=>f.rule==='DDL001'));
const dir=mkdtempSync(join(tmpdir(),'slotproof-pilot-'));const store=new Store(join(dir,'pilot.sqlite'));
try{
  store.register({id:'slotproof-pilot',name:'SlotProof',repository:'sysantonio/slotproof',requireStatic:true,queries:[]});
  assert.equal(store.import('slotproof-pilot',{commit:base,run:'baseline',staticReport:before}).verdict,'PASS');
  assert.equal(store.import('slotproof-pilot',{commit:head,base,run:'candidate',staticReport:report}).verdict,'BLOCK');
  assert.equal(store.reviews('slotproof-pilot').length,2);
  console.log('Real SlotProof checkout: setup, existing schema PASS, destructive candidate BLOCK, persistent review history verified in '+(Date.now()-started)+' ms.');
}finally{store.close();rmSync(dir,{recursive:true,force:true});}
