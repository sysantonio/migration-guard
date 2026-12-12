import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check } from '../src/check.mjs';
import { scan } from '../src/scan.mjs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const rules = (sql, dialect = 'postgres') => check(sql, dialect).findings.map(f => f.rule);

test('unknown operations block by default and maintenance locks are classified', () => {
  for (const sql of ['GRANT SELECT ON t TO reader', 'DISCARD ALL', 'BOGUS command']) {
    assert.equal(check(sql, 'postgres').findings[0].level, 'error');
    assert.deepEqual(rules(sql), ['SQL002']);
  }
  assert.deepEqual(rules('VACUUM FULL t; CLUSTER t USING i; REFRESH MATERIALIZED VIEW v'), ['PG008','PG008','PG008']);
  assert.deepEqual(rules('VACUUM (FULL false) t; REFRESH MATERIALIZED VIEW CONCURRENTLY v'), []);
  assert.deepEqual(rules('REINDEX INDEX CONCURRENTLY i'), []);
});

test('unsupported session changes fail closed without echoing supplied values', () => {
  for (const sql of ["SET standard_conforming_strings=off; SELECT 'x'", "RESET ALL",
    "SELECT set_config('private_marker', 'off', false)", 'SELECT pg_catalog."set_config"(\'private_marker\',\'off\',false)', 'SET SESSION AUTHORIZATION app']) {
    assert.throws(() => check(sql, 'postgres'), /session setting/);
  }
  for (const sql of ["SET sql_mode='NO_BACKSLASH_ESCAPES'", "SET NAMES latin1", "SET @@SESSION.sql_mode='ANSI_QUOTES'", "SET lock_wait_timeout=1, sql_mode='NO_BACKSLASH_ESCAPES'"]) {
    assert.throws(() => check(sql, 'mysql'), /session setting/);
  }
  assert.deepEqual(rules("SET LOCAL lock_timeout='500ms'; RESET lock_timeout; SELECT 'set_config()'"), []);
  assert.deepEqual(rules("SET SESSION lock_wait_timeout=1", 'mysql'), []);
});

test('obvious tautologies are blocked, genuinely filtered writes still pass', () => {
  for (const sql of ['DELETE FROM t WHERE TRUE', 'UPDATE t SET x=0 WHERE ((1=1)) RETURNING id',
    'WITH q AS (DELETE FROM t WHERE TRUE RETURNING id) SELECT * FROM q']) assert.ok(rules(sql).includes('DML001'));
  for (const sql of ['DELETE FROM t WHERE id=1', 'UPDATE t SET x=0 WHERE TRUE AND id=1',
    "DELETE FROM t WHERE flag='TRUE'"]) assert.deepEqual(rules(sql), []);
});

test('deterministic lexical mutations preserve destructive findings and ignore SQL in literals', () => {
  const separators = [' ', '\n', '\r\n', '\t', ' /* review */ '];
  for (const sep of separators) for (const drop of ['DROP', 'drop', 'DrOp']) {
    assert.deepEqual(rules([drop, 'TABLE', '"DROP"'].join(sep) + ';'), ['DDL001']);
    assert.deepEqual(rules('SELECT ' + "'DROP TABLE t;'" + ';' + [drop, 'TABLE', 't'].join(sep)), ['DDL001']);
    assert.deepEqual(rules('ALTER'+sep+'TABLE'+sep+'t'+sep+'DROP'+sep+'COLUMN'+sep+'"a"'), ['DDL001']);
  }
});

test('PR policy is read from target commit even when proposed and dirty policies downgrade rules', t => {
  const dir = mkdtempSync(join(tmpdir(), 'trusted-policy-'));
  const cwd = process.cwd();
  t.after(() => { process.chdir(cwd); rmSync(dir, { recursive: true, force: true }); });
  process.chdir(dir);
  const git = (...args) => execFileSync('git', ['-c','user.name=Test','-c','user.email=test@example.invalid',...args], {encoding:'utf8'}).trim();
  git('init','-q');
  mkdirSync('db');
  writeFileSync('db/01.sql','SELECT 1;');
  writeFileSync('policy.json','{"version":1,"rules":{"PG001":"error"}}');
  git('add','.'); git('commit','-qm','base');
  const base = git('rev-parse','HEAD');
  writeFileSync('db/02.sql','CREATE INDEX ix ON t(id);');
  writeFileSync('policy.json','{"version":1,"rules":{"PG001":"warning"}}');
  git('add','.'); git('commit','-qm','proposal');
  writeFileSync('policy.json','{"version":1}');
  const result = scan({path:'db',dialect:'postgres',base,policy:'policy.json'});
  assert.equal(result.failed,true);
  assert.equal(result.findings[0].level,'error');
  assert.equal(scan({path:'db',dialect:'postgres',policy:'policy.json'}).failed,false);
  writeFileSync('new-policy.json','{"version":1}');
  assert.throws(() => scan({path:'db',dialect:'postgres',base,policy:'new-policy.json'}), /trusted base/);
});

test('Unicode-escaped PostgreSQL tokens cannot silently bypass lightweight review',()=>{
  for(const sql of ['SELECT U&"example"(1);','SELECT U&\'example\';']){
    assert.throws(()=>check(sql,'postgres'),/Unicode-escaped token/);
  }
  assert.equal(check('SELECT \'U&example\';','postgres').statements,1);
});
