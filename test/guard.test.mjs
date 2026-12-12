import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check } from '../src/check.mjs';

const rules = (sql, dialect = 'postgres', wrapped) =>
  check(sql, dialect, wrapped).findings.map(f => f.rule);

test('transaction context follows the file and supports a framework wrapper', () => {
  const create = 'CREATE UNIQUE INDEX CONCURRENTLY idx ON orders(code);';
  assert.deepEqual(rules(create), []);
  assert.deepEqual(rules('BEGIN; ' + create + 'COMMIT; ' + create), ['PG002']);
  assert.deepEqual(rules(create, 'postgres', true), ['PG002']);
  assert.deepEqual(rules('START TRANSACTION; ROLLBACK TO s; DROP INDEX CONCURRENTLY a'), ['DDL002','PG002']);
  assert.deepEqual(rules('BEGIN; ROLLBACK; ' + create), []);
});

test('normal index builds trigger an advisory at the statement line', () => {
  const result = check('-- deploy\r\n\r\nCREATE /*x*/ UNIQUE INDEX IF NOT EXISTS idx ON t (a);','postgres');
  assert.deepEqual(result.findings.map(f => [f.rule, f.line, f.level]), [['PG001',3,'warning']]);
});

test('SQL-looking prose, comments and quoted identifiers do not trigger rules', () => {
  const sql = [
    '/* a /* b */ DROP TABLE x; */ SELECT 1;',
    "SELECT 'Sam''s DROP TABLE z;';",
    'SELECT $body$DROP TABLE x; $body$;',
    'SELECT "DROP", "DELETE"; -- ;',
    "SELECT E'back\\'slash; DROP TABLE x;';",
    'ALTER TABLE "DROP" ADD COLUMN "DROP" text;',
  ].join('\n');
  assert.deepEqual(check(sql, 'postgres'), { statements: 6, findings: [] });
});

test('PG constraints can be validated in a later migration', () => {
  const add = 'ALTER TABLE invoices ADD CONSTRAINT positive CHECK (cost_cents > 0)';
  assert.deepEqual(rules(add), ['PG005']);
  assert.deepEqual(rules(add + ' NOT VALID; ALTER TABLE invoices VALIDATE CONSTRAINT positive;'), []);
  assert.deepEqual(rules('ALTER TABLE tasks ADD FOREIGN KEY (id) REFERENCES jobs(id)'), ['PG005']);
});

test('each ALTER clause has its own line even with nested commas', () => {
  const result = check('ALTER TABLE IF EXISTS "a"."b"\n ADD COLUMN x numeric(10,2),\n DROP COLUMN z,\n ALTER COLUMN y SET DATA TYPE varchar(20);','postgres');
  assert.deepEqual(result.findings.map(f => [f.line,f.rule]), [[3,'DDL001'],[4,'PG003']]);
  assert.deepEqual(rules('ALTER TABLE t ALTER a SET NOT NULL'), ['PG004']);
});

test('column defaults and quoted strings are handled separately', () => {
  assert.deepEqual(rules("ALTER TABLE t ADD c text NOT NULL DEFAULT 'DROP COLUMN z'"), []);
  assert.deepEqual(rules('ALTER TABLE t ADD c text NOT NULL'), ['DDL004']);
  assert.deepEqual(rules('ALTER TABLE t RENAME COLUMN a TO b'), ['DDL003']);
});

test('unbounded writes use only the outer WHERE', () => {
  assert.deepEqual(rules('UPDATE t SET v=(SELECT x FROM a WHERE k=7)'), ['DML001']);
  assert.deepEqual(rules("DELETE FROM x WHERE b = 'quoted where'"), []);
  assert.ok(rules('WITH ids AS (SELECT * FROM items WHERE i=1) DELETE FROM orders').includes('DML001'));
  assert.deepEqual(rules("DELETE FROM x RETURNING 'where'; TRUNCATE t; DROP SCHEMA s;"), ['DML001','DDL001','DDL001']);
});

test('MySQL algorithm and lock choices are scoped to a single table alteration', () => {
  const sql = 'ALTER TABLE `jobs` ADD COLUMN status enum(\'a\',\'b\'), ALGORITHM=INSTANT;';
  assert.deepEqual(rules(sql,'mysql'), []);
  assert.deepEqual(rules('# comment\n' + sql + 'ALTER TABLE t ADD a int','mysql'), ['MY003']);
  assert.deepEqual(rules('ALTER TABLE t ADD a int, ALGORITHM COPY, LOCK=EXCLUSIVE','mysql'), ['MY001','MY002']);
});

test('implicit DDL commit ends the tracked MySQL transaction', () => {
  assert.deepEqual(rules('BEGIN; CREATE TABLE t(a int); CREATE TABLE s(a int);','mysql'), ['MY004']);
  assert.deepEqual(rules('BEGIN; CREATE TEMPORARY TABLE t(a int); ALTER TABLE t ADD b int, ALGORITHM=INPLACE;','mysql'), ['MY004']);
});

test('opaque procedures get a manual review instead of fabricated inner line numbers', () => {
  assert.deepEqual(rules('DO $$ BEGIN DELETE FROM x; END; $$;'), ['SQL001']);
});

test('incomplete lexical input and unsupported client instructions stop the run', () => {
  for (const sql of ["SELECT '", 'SELECT (true;', 'SELECT )', '/*x', 'SELECT $x$', 'ALTER TABLE x', 'SELECT \0']) {
    assert.throws(() => rules(sql));
  }
  assert.throws(() => rules('/*!80000 ALTER TABLE t DROP a */', 'mysql'), /executable/);
  assert.throws(() => rules('DELIMITER //', 'mysql'), /DELIMITER/);
});

test('MySQL partition truncation removes data even without dropping the table', () => {
  assert.ok(rules('ALTER TABLE logs TRUNCATE PARTITION old_logs', 'mysql').includes('DDL001'));
});

test('PostgreSQL reindex and constraint behavior depends on the form used', () => {
  assert.deepEqual(rules('BEGIN; REINDEX INDEX CONCURRENTLY idx; COMMIT;'), ['PG002']);
  assert.deepEqual(rules('REINDEX TABLE payments'), []);
  assert.deepEqual(rules('ALTER TABLE p ADD CONSTRAINT p_name UNIQUE (name)'), ['PG006']);
  assert.deepEqual(rules('ALTER TABLE p ADD PRIMARY KEY USING INDEX idx'), []);
});
