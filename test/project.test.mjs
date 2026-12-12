import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync,spawnSync } from 'node:child_process';
const script=name=>fileURLToPath(new URL('../project/'+name+'.mjs',import.meta.url));
function fixture(t) {
  const cwd=mkdtempSync(join(tmpdir(),'sql-project-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
  git('init','-q');
  const save=(file,data)=>{const path=join(cwd,file);mkdirSync(join(path,'..'),{recursive:true});writeFileSync(path,data);};
  const run=(name,...args)=>spawnSync(process.execPath,[script(name),...args],{cwd,encoding:'utf8'});
  const commit=()=>{git('add','.');git('commit','-qm','fixture');return git('rev-parse','HEAD');};
  return {cwd,git,save,run,commit};
}
test('onboarding detects Prisma, never overwrites and applies the base config to changed blobs',t=>{
  const f=fixture(t);
  f.save('prisma/migrations/one/migration.sql','SELECT 1;');
  const args=['--dialect','postgres'];
  assert.equal(f.run('init',...args,'--dry-run').status,0);
  assert.ok(!existsSync(join(f.cwd,'.sql-change-review.json')));
  const setup=f.run('init',...args);assert.equal(setup.status,0,setup.stderr);
  const workflow=readFileSync(join(f.cwd,'.github/workflows/sql-change-review.yml'),'utf8');
  assert.match(workflow,/pull_request/);assert.match(workflow,/contents: read/);
  assert.match(workflow,/\$\{\{ github.event.pull_request.base.sha \}\}/);
  assert.equal(f.run('init',...args).status,2);
  const base=f.commit();
  f.save('prisma/migrations/two/migration.sql','DROP TABLE orders;');
  const config=JSON.parse(readFileSync(join(f.cwd,'.sql-change-review.json'),'utf8'));
  f.save('.sql-change-review.json',JSON.stringify({...config,path:'elsewhere',failOn:'error'}));
  f.commit();
  f.save('prisma/migrations/two/migration.sql','SELECT 1;');
  const r=f.run('cli','--base',base);assert.equal(r.status,1,r.stderr);
  const report=JSON.parse(r.stdout);
  assert.equal(report.verdict,'BLOCK');assert.equal(report.adapter,'prisma');
  assert.equal(report.findings[0].rule,'DDL001');
  f.git('rm','-qf','prisma/migrations/two/migration.sql');f.commit();
  const deleted=f.run('cli','--base',base);
  // A file added and removed entirely after base is a clean skip; a base migration removal is incomplete.
  assert.equal(deleted.status,0);
  f.git('rm','-qf','prisma/migrations/one/migration.sql');f.commit();
  const missing=f.run('cli','--base',base);assert.equal(missing.status,2,missing.stderr);
  assert.equal(JSON.parse(missing.stdout).incomplete[0].reason,'removed_migration');
});
for(const [adapter,path] of [['flyway','src/main/resources/db/migration/V2__add.sql'],['sql','migrations/2.sql']]) {
  test(adapter+' native SQL migration is checked',t=>{
    const f=fixture(t);f.save(path,'TRUNCATE orders;');
    assert.equal(f.run('init','--adapter',adapter,'--path',path.split('/').slice(0,-1).join('/'),'--dialect','postgres').status,0);
    f.commit();const r=f.run('cli');assert.equal(r.status,1,r.stderr);assert.equal(JSON.parse(r.stdout).findings[0].rule,'DDL001');
  });
}
for(const [adapter,scope,source] of [['laravel','database/migrations','database/migrations/2.php'],['django','.','shop/migrations/0002.py']]) {
  test(adapter+' requires current reviewed SQL without executing framework code',t=>{
    const f=fixture(t);
    f.save(source,'not executable framework code');
    f.save('rendered.sql','ALTER TABLE orders ADD COLUMN note text;');
    assert.equal(f.run('init','--adapter',adapter,'--path',scope,'--dialect','postgres').status,0);
    f.commit();let r=f.run('cli');assert.equal(r.status,2,r.stderr);
    assert.equal(JSON.parse(r.stdout).incomplete[0].reason,'missing_or_stale_reviewed_sql');
    const p=f.run('prepare','--source',source,'--sql','rendered.sql','--dialect','postgres');
    assert.equal(p.status,0,p.stderr);assert.equal(f.run('prepare','--source',source,'--sql','rendered.sql','--dialect','postgres').status,2);
    const base=f.commit();
    assert.equal(f.run('cli').status,0);
    f.save(source,'source changed');f.commit();
    r=f.run('cli','--base',base);assert.equal(r.status,2);
    assert.equal(JSON.parse(r.stdout).incomplete[0].reason,'missing_or_stale_reviewed_sql');
  });
}

test('setup rejects nonexistent scope and partial review cannot hide a missing trusted scope',t=>{
  const f=fixture(t);
  f.save('migrations/01.sql','SELECT 1;');
  assert.equal(f.run('init','--adapter','sql','--path','missing','--dialect','postgres').status,2);
  assert.equal(f.run('init','--adapter','sql','--path','migrations','--dialect','postgres').status,0);
  const config=JSON.parse(readFileSync(join(f.cwd,'.sql-change-review.json'),'utf8'));
  f.save('.sql-change-review.json',JSON.stringify({...config,path:'missing'}));
  const base=f.commit();
  f.save('migrations/02.sql','DROP TABLE orders;');f.commit();
  assert.equal(f.run('cli','--base',base).status,2);
});
