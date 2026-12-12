import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, symlinkSync, readFileSync } from 'node:fs';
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

test('CLI, SARIF and Action agree about severity overrides and temporary exceptions', t => {
  const dir = workspace(t);
  const sql = 'DROP TABLE old; CREATE INDEX idx ON orders (a);';
  writeFileSync(join(dir, 'change #1.sql'), sql);
  const baseline = JSON.parse(run(dir, '--json', '.').stdout);
  assert.equal(baseline.version, '0.5.0');
  assert.equal(baseline.blocking, 1);
  const approval = {
    fingerprint: baseline.findings[0].fingerprint, reason: 'DB-42 retired', owner: '@ddl',
    expires: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
  };
  const path = join(dir, 'policy.json');
  writeFileSync(path, JSON.stringify({ version: 1, rules: { PG001: 'error' }, exceptions: [approval] }));
  const args = ['--policy', 'policy.json', '.'];
  const cliRun = run(dir, '--json', ...args);
  assert.equal(cliRun.status, 1);
  const result = JSON.parse(cliRun.stdout);
  assert.equal(result.blocking, 1);
  assert.equal(result.waived, 1);
  assert.equal(result.findings[1].level, 'error');
  assert.equal(result.findings[1].defaultLevel, 'warning');

  const sarif = run(dir, '--sarif', ...args);
  assert.equal(sarif.status, 1);
  const doc = JSON.parse(sarif.stdout);
  assert.equal(doc.version, '2.1.0');
  const records = doc.runs[0].results;
  assert.equal(records[0].locations[0].physicalLocation.artifactLocation.uri, 'change%20%231.sql');
  assert.equal(records[0].suppressions[0].status, 'accepted');
  assert.equal(records[0].partialFingerprints['migrationGuard/v1'], approval.fingerprint);
  assert.equal(records[1].properties.blocking, true);

  const env = { INPUT_PATH: '.', INPUT_DIALECT: 'postgres', INPUT_POLICY: 'policy.json',
    GITHUB_OUTPUT: join(dir, 'outputs') };
  const invoke = () => spawnSync(process.execPath, [action], { cwd: dir, env, encoding: 'utf8' });
  const actionRun = invoke();
  assert.equal(actionRun.status, cliRun.status);
  assert.match(actionRun.stdout, /::notice .*title=DDL001::/);
  assert.match(actionRun.stdout, /::error .*title=PG001::/);
  assert.match(readFileSync(env.GITHUB_OUTPUT, 'utf8'), /blocking=1\nwaived=1/);

  writeFileSync(path, JSON.stringify({ version: 1, exceptions: [approval] }));
  assert.equal(invoke().status, 0);
  assert.equal(run(dir, ...args).status, 0);
  writeFileSync(join(dir, 'change #1.sql'), 'SELECT 1;');
  assert.match(invoke().stdout, /stale exception/);
  assert.equal(run(dir, ...args).status, 1);
  writeFileSync(path, '{}');
  assert.equal(invoke().status, 2);
  assert.equal(run(dir, ...args).status, 2);
});

test('changed-only reads committed blobs, skips unchanged files and checks path existence', t => {
  const dir = workspace(t);
  const git = (...args) => execFileSync('git', ['-c','user.name=Test','-c','user.email=test@example.invalid',...args],
    { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q');
  mkdirSync(join(dir, 'db'));
  writeFileSync(join(dir, 'db', 'legacy.sql'), "SELECT '");
  git('add', '.'); git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  const args = ['--json', '--base', base];
  assert.equal(run(dir, ...args, 'missing').status, 2);
  assert.equal(run(dir, ...args, 'db').status, 0);
  const name = join(dir, 'db', 'new.sql');
  writeFileSync(name, 'DROP TABLE stale;');
  git('add', '.'); git('commit', '-qm', 'new');
  writeFileSync(name, 'SELECT 1;');
  writeFileSync(join(dir, 'db', 'ignored.sql'), 'DROP TABLE untracked;');
  const committed = run(dir, ...args, 'db');
  assert.equal(committed.status, 1, committed.stderr);
  assert.equal(JSON.parse(committed.stdout).files, 1);
  assert.equal(run(join(dir, 'db'), ...args, '.').status, 1);
  assert.equal(run(dir, ...args, 'db/new.sql').status, 1);
  assert.equal(run(dir, '--base', git('rev-parse', 'HEAD^{tree}'), 'db').status, 2);
  git('rm', '-qf', 'db/new.sql'); git('commit', '-qm', 'delete');
  assert.equal(run(dir, ...args, 'db').status, 0);
});

test('a divergent base branch does not turn legacy SQL into a pull request change', t => {
  const dir = workspace(t);
  const git = (...args) => execFileSync('git', ['-c','user.name=Test','-c','user.email=test@example.invalid',...args],
    { cwd: dir, encoding:'utf8' }).trim();
  git('init', '-q');
  writeFileSync(join(dir, 'legacy.sql'), 'DROP TABLE old;');
  git('add', '.'); git('commit', '-qm', 'shared');
  const shared = git('rev-parse', 'HEAD');
  writeFileSync(join(dir, 'legacy.sql'), 'SELECT 1;');
  git('commit', '-qam', 'advance target');
  const target = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'proposal', shared);
  writeFileSync(join(dir, 'new.sql'), 'SELECT 1;');
  git('add', '.'); git('commit', '-qm', 'new');
  const result = run(dir, '--json', '--base', target, '.');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).files, 1);
});

test('invalid paths, ambiguous formats, malformed policies and symlink parents fail closed', t => {
  const dir = workspace(t);
  mkdirSync(join(dir, 'sql'));
  writeFileSync(join(dir, 'sql', 'a.sql'), 'SELECT 1;');
  writeFileSync(join(dir, 'sql', 'policy.json'), '{"version":1}');
  symlinkSync('sql', join(dir, 'other'));
  for (const args of [
    ['other/a.sql'], ['--policy', 'other/policy.json', 'sql'], ['--policy', '../bad', 'sql'],
    ['--policy', 'sql', 'sql'], ['--policy=', 'sql'], ['--base=', 'sql'],
    ['--sarif', '--json', 'sql'], ['--policy', 'missing', 'sql'], ['--fail-on', 'none', 'sql'],
  ]) assert.equal(run(dir, ...args).status, 2, args.join(' '));
});
