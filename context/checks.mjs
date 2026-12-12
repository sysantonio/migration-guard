import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseStatements, readOnly } from './ast.mjs';
import { contextualReview, validateSnapshot } from './review.mjs';

const snapshot = () => ({version:1,defaultSchema:'public',tables:[{
  schema:'public',name:'Orders',rows:10,
  columns:[{name:'id',nullable:false,nulls:0},{name:'note',nullable:true,nulls:2}],
  indexes:[{name:'by_id',columns:['id']},{name:'by_note',columns:['note']}],
}]});
const check = sql => contextualReview(sql,snapshot());
const contextRules = result => result.findings.filter(f => f.rule.startsWith('CTX')).map(f => f.rule);
test('grammar rejects invalid SQL and handles quoted identifiers with real AST', async () => {
  await assert.rejects(parseStatements('ALTER TABLE x ADD COLUMN;'),/grammar rejected/);
  const [item] = await parseStatements('ALTER TABLE "Orders" ADD COLUMN z int');
  assert.equal(item.kind,'AlterTableStmt');
  assert.equal(item.node.relation.relname,'Orders');
  assert.equal(item.node.cmds[0].AlterTableCmd.subtype,'AT_AddColumn');
});
test('context detects populated tables, NULLs and known dependencies without leaking identifiers', async () => {
  for (const [sql,rule] of [
    ['ALTER TABLE "Orders" ADD COLUMN required text NOT NULL','CTX001'],
    ['ALTER TABLE "Orders" ALTER COLUMN note SET NOT NULL','CTX002'],
    ['ALTER TABLE "Orders" DROP COLUMN note','CTX003'],
    ['CREATE INDEX ix ON "Orders"(id)','CTX004'],
    ['ALTER TABLE orders ADD COLUMN a int','CTX005'],
  ]) {
    const result = await check(sql);
    assert.ok(contextRules(result).includes(rule), JSON.stringify(result));
    assert.ok(!JSON.stringify(result).includes('Orders'));
  }
});
test('new empty tables, staged changes and snapshot validation', async () => {
  const result = await check('CREATE TABLE fresh(id int); ALTER TABLE fresh ADD COLUMN a text NOT NULL; CREATE INDEX i ON fresh(a)');
  assert.deepEqual(contextRules(result),[]);
  assert.deepEqual(contextRules(await check('ALTER TABLE "Orders" ADD COLUMN a text DEFAULT \'x\' NOT NULL')),[]);
  await assert.rejects(check('ALTER TABLE "Orders" RENAME TO new_orders'),/cannot model/);
  await assert.rejects(check('SET search_path=private; ALTER TABLE "Orders" ADD a int'),/cannot model/);
  const invalid = snapshot(); invalid.tables[0].columns[0].nulls = 12;
  assert.throws(() => validateSnapshot(invalid),/Invalid/);
});
test('rehearsal workloads exclude writes, writable CTE and select into/locks', async () => {
  for (const sql of ['SELECT 1','SELECT * FROM "Orders"']) assert.ok(readOnly((await parseStatements(sql))[0]));
  for (const sql of ['DELETE FROM "Orders"','WITH d AS (DELETE FROM "Orders" RETURNING id) SELECT * FROM d',
    'SELECT * INTO temp_copy FROM "Orders"','SELECT * FROM "Orders" FOR UPDATE']) {
    assert.equal(readOnly((await parseStatements(sql))[0]),false,sql);
  }
});

test('explicit NULL default, removed index and wrapped concurrent index have accurate evidence', async () => {
  const unsafe = await check('ALTER TABLE "Orders" ADD COLUMN required text DEFAULT NULL NOT NULL');
  assert.ok(contextRules(unsafe).includes('CTX001'));
  const replaced = await check('DROP INDEX by_id; CREATE INDEX new_id ON "Orders"(id)');
  assert.ok(!contextRules(replaced).includes('CTX004'));
  const wrapped = await contextualReview('CREATE INDEX CONCURRENTLY ix ON "Orders"(id)',snapshot(),true);
  assert.ok(wrapped.findings.some(f => f.rule === 'PG002'));
  await assert.rejects(check('CREATE TABLE other (LIKE "Orders" INCLUDING ALL)'),/cannot model/);
});
