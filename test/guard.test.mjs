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
  assert.deepEqual(rules('REINDEX TABLE payments'), ['PG008']);
  assert.deepEqual(rules('ALTER TABLE p ADD CONSTRAINT p_name UNIQUE (name)'), ['PG006']);
  assert.deepEqual(rules('ALTER TABLE p ADD PRIMARY KEY USING INDEX idx'), []);
});

test('volatile defaults include nested calls but exclude strings and later default changes', () => {
  assert.deepEqual(rules(`ALTER TABLE jobs
    ADD COLUMN stamp timestamptz DEFAULT now(),
    ADD COLUMN note text DEFAULT 'random()',
    ADD COLUMN tag uuid DEFAULT (pg_catalog.gen_random_uuid()),
    ADD COLUMN key bigint GENERATED ALWAYS AS IDENTITY,
    ADD COLUMN old_id serial,
    ALTER COLUMN code SET DEFAULT nextval('codes')`), ['PG007', 'PG007', 'PG007']);
  assert.deepEqual(rules('ALTER TABLE jobs ADD c int NOT NULL DEFAULT (NULL)'), ['DDL004']);
  assert.deepEqual(rules("ALTER TABLE jobs ADD c text DEFAULT 'NULL' NOT NULL"), []);
  assert.deepEqual(rules('ALTER TABLE jobs DROP obsolete CASCADE'), ['DDL001']);
});

test('writes in multiple CTEs have independent WHERE scopes and accurate lines', () => {
  const sql = `WITH RECURSIVE
  recent(k) AS NOT MATERIALIZED (SELECT k FROM other WHERE active),
  moved AS (
    DELETE FROM logs RETURNING *
  ), kept AS (UPDATE journal SET flag = 0 WHERE id = 42)
  UPDATE jobs SET count = (SELECT count(*) FROM moved WHERE valid)`;
  const report = check(sql, 'postgres');
  assert.deepEqual(report.findings.map(f => [f.rule, f.line]), [['DML001', 4], ['DML001', 6]]);
  assert.deepEqual(rules('WITH q AS (SELECT 1) DELETE FROM jobs WHERE id IN (SELECT * FROM q)'), []);
  assert.deepEqual(rules('WITH q AS (DELETE FROM t RETURNING *) SELECT * FROM q WHERE x'), ['DML001']);
  assert.deepEqual(rules("WITH q AS (SELECT 'DELETE FROM t') SELECT * FROM q"), []);
});

test('MySQL standalone indexes and metadata renames follow different release plans', () => {
  assert.deepEqual(rules('CREATE INDEX idx ON t (a)', 'mysql'), ['MY003']);
  assert.deepEqual(rules('CREATE UNIQUE INDEX idx ON t (a) ALGORITHM INPLACE LOCK=NONE', 'mysql'), []);
  assert.deepEqual(rules('BEGIN; CREATE FULLTEXT INDEX i ON t(a) ALGORITHM=COPY LOCK SHARED', 'mysql'),
    ['MY001', 'MY002', 'MY004']);
  assert.deepEqual(rules('DROP INDEX i ON t ALGORITHM=INPLACE LOCK=EXCLUSIVE', 'mysql'), ['DDL002', 'MY002']);
  assert.deepEqual(rules('RENAME TABLE a TO b, c TO d', 'mysql'), ['DDL003']);
  assert.deepEqual(rules('ALTER TABLE t RENAME COLUMN old_name TO new_name', 'mysql'), ['DDL003']);
  assert.deepEqual(rules('BEGIN; TRUNCATE jobs', 'mysql'), ['DDL001', 'MY004']);
});

test('MySQL partition name lists stay attached to their action', () => {
  assert.deepEqual(rules('ALTER TABLE events DROP PARTITION p1, p2', 'mysql'), ['DDL001', 'MY003']);
  assert.deepEqual(rules('ALTER TABLE events REORGANIZE PARTITION p1,p2 INTO (PARTITION p3 VALUES LESS THAN (100))',
    'mysql'), ['MY005', 'MY003']);
  assert.deepEqual(rules('ALTER TABLE events EXCHANGE PARTITION p1 WITH TABLE archive', 'mysql'),
    ['MY005', 'MY003']);
  assert.deepEqual(rules('ALTER TABLE events REMOVE PARTITIONING', 'mysql'), ['MY005', 'MY003']);
});

test('unknown DDL and unsupported CTE shapes require review', () => {
  assert.deepEqual(rules("ALTER TYPE color ADD VALUE 'blue'; CREATE EXTENSION custom; MERGE INTO t"), ['SQL001', 'SQL001', 'SQL001']);
  assert.deepEqual(rules('WITH x AS (SELECT 1) SEARCH DEPTH FIRST BY k SET ord SELECT * FROM x'), ['SQL001']);
  assert.deepEqual(rules('ALTER TABLE t ADD (x int, y int), ALGORITHM=INSTANT', 'mysql'), ['SQL001']);
  assert.deepEqual(rules('BEGIN; REINDEX (VERBOSE, CONCURRENTLY) INDEX idx; REINDEX (CONCURRENTLY OFF) TABLE t'), ['PG002','PG008']);
});

test('a policy receives the exact normalized statement once, with no report leakage', () => {
  const calls = [];
  const first = 'ALTER TABLE "t"\n DROP COLUMN "old", ADD c varchar(100) NOT NULL;';
  const last = "DELETE FROM t RETURNING 'secret;value'";
  const sql = '-- header\r\n SELECT 1; /* outside */ ' + first.replace('\n', '\r\n') + '  ' + last + ' \r\n';
  const report = check(sql, 'postgres', false, statement => {
    calls.push(statement);
    return 'ref-' + calls.length;
  });
  assert.deepEqual(calls, [first, last]);
  assert.deepEqual(report.findings.map(f => f.anchor), ['ref-1', 'ref-1', 'ref-2']);
  assert.doesNotMatch(JSON.stringify(report), /secret|varchar|old/);
  assert.equal('anchor' in check(last, 'postgres').findings[0], false);
});

test('dialect comments, nested expressions and input limits fail predictably', () => {
  assert.deepEqual(rules('SELECT $été$ ; DROP TABLE t; $été$; UPDATE t SET k=1'), ['DML001']);
  assert.deepEqual(rules("SELECT 5--1; DROP TABLE t;", 'mysql'), ['DDL001']);
  assert.throws(() => rules('SELECT ' + '('.repeat(129) + '1' + ')'.repeat(129)), /128 levels/);
  assert.throws(() => rules('SELECT (' + 'x '.repeat(50000) + ')'), /50,000/);
});
