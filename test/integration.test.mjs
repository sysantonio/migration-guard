import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, symlinkSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const action = fileURLToPath(new URL('../action.mjs', import.meta.url));
function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'migration-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function run(cwd, ...args) {
  return spawnSync(process.execPath, [cli, '--dialect', 'postgres', ...args], { cwd, encoding: 'utf8' });
}

test('warnings can be gated and reports never echo SQL values', t => {
  const dir = workspace(t);
  writeFileSync(join(dir, '01.sql'), "SELECT 'private-marker'; CREATE INDEX idx ON orders (a);");
  const check = run(dir, '--json', '.');
  assert.equal(check.status, 0);
  assert.equal(JSON.parse(check.stdout).findings[0].rule, 'PG001');
  assert.ok(!check.stdout.includes('private-marker'));
  assert.equal(run(dir, '--fail-on', 'warning', '.').status, 1);
  assert.equal(run(dir, '--base', 'wrong', '.').status, 2);
});

test('rejects an empty directory, malformed input, external paths and symlinks', t => {
  const dir = workspace(t);
  assert.equal(run(dir, '.').status, 2);
  assert.equal(run(dir, '..').status, 2);
  writeFileSync(join(dir, 'broken.sql'), "DROP TABLE x; SELECT '");
  assert.equal(run(dir, '--json', '.').status, 2);
  writeFileSync(join(dir, 'broken.sql'), 'SELECT 1;');
  symlinkSync('broken.sql', join(dir, 'other.sql'));
  assert.equal(run(dir, '.').status, 2);
});

test('base SHA selects only the committed files changed in the PR', t => {
  const dir = workspace(t);
  const git = (...args) => execFileSync('git', ['-c','user.name=Test','-c','user.email=test@example.invalid',...args],
    { cwd: dir, encoding: 'utf8' }).trim();
  git('init','-q');
  writeFileSync(join(dir, 'legacy.sql'), 'DROP TABLE old;');
  git('add','.'); git('commit','-qm','before');
  const base = git('rev-parse','HEAD');
  assert.equal(JSON.parse(run(dir, '--json','--base',base,'.').stdout).files, 0);
  writeFileSync(join(dir, 'add field.sql'), 'ALTER TABLE orders ADD a int;');
  git('add','.'); git('commit','-qm','after');
  const change = run(dir, '--base',base,'--json','.');
  assert.equal(change.status, 0);
  assert.equal(JSON.parse(change.stdout).files, 1);
  assert.equal(run(dir,'.').status, 1);
});

test('GitHub annotations encode file names and report the failure to the job', t => {
  const dir = workspace(t);
  writeFileSync(join(dir, 'new,orders.sql'), '-- rollout\nDROP TABLE orders;');
  const env = { INPUT_PATH: '.', INPUT_DIALECT: 'postgres',
    GITHUB_OUTPUT: join(dir,'outputs'), GITHUB_STEP_SUMMARY: join(dir,'summary') };
  const actionRun = spawnSync(process.execPath, [action], { env, cwd: dir, encoding:'utf8' });
  assert.equal(actionRun.status, 1);
  assert.match(actionRun.stdout, /::error file=new%2Corders.sql,line=2,title=DDL001::/);
  assert.match(readFileSync(env.GITHUB_OUTPUT,'utf8'), /files=1\nfindings=1/);
  assert.match(readFileSync(env.GITHUB_STEP_SUMMARY,'utf8'), /Blocked/);
});
