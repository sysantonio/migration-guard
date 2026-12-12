import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, ruleIds } from '../src/check.mjs';
import { evaluate, fingerprintFindings, identify, parsePolicy } from '../src/policy.mjs';

const today = '2030-01-01';
function findings(sql, file = 'db/001.sql', dialect = 'postgres', wrapped = false) {
  const report = check(sql, dialect, wrapped, identify);
  return fingerprintFindings(report.findings, file, dialect, wrapped);
}
const risk = findings('DROP TABLE "orders";')[0];
const approval = { fingerprint: risk.fingerprint, owner: '@db', reason: 'Approved retirement DB-42', expires: '2030-01-15' };
const policy = values => parsePolicy(JSON.stringify({ version: 1, ...values }), ruleIds, today);

test('one exception covers exactly one statement occurrence', () => {
  const list = findings('DROP TABLE "orders"; DROP TABLE "orders";');
  assert.notEqual(list[0].fingerprint, list[1].fingerprint);
  const report = evaluate(list, 'warning', policy({ exceptions: [approval] }), false);
  assert.equal(report.waived, 1);
  assert.equal(report.blocking, 1);
  assert.equal(report.failed, true);
  assert.equal(report.findings[0].blocking, false);
  assert.deepEqual(report.findings[0].exception, approval);
  assert.equal(report.findings[1].blocking, true);
  assert.ok(!JSON.stringify(report).includes('orders'));
});

test('fingerprints survive line moves but identify the actual SQL and scope', () => {
  const sql = 'DROP TABLE "orders";';
  const id = risk.fingerprint;
  assert.equal(findings('-- note\r\nSELECT 1;\r\n  ' + sql)[0].fingerprint, id);
  assert.notEqual(findings('DROP TABLE "customers";')[0].fingerprint, id);
  assert.notEqual(findings(sql, 'db/002.sql')[0].fingerprint, id);
  assert.notEqual(findings(sql, undefined, 'mysql')[0].fingerprint, id);
  assert.notEqual(findings(sql, undefined, 'postgres', true)[0].fingerprint, id);
  const create = expr => findings('CREATE INDEX idx ON orders (' + expr + ');')[0].fingerprint;
  assert.notEqual(create('customer'), create('total'));
  assert.notEqual(create("'a'"), create("'b'"));
  assert.equal(create('x,\r\ny'), create('x,\ny'));
});

test('severity and gate are independent, and comments never grant exceptions', () => {
  const list = findings('-- migration-guard: ignore DDL001\nDROP TABLE "orders";');
  assert.equal(evaluate(list, 'error', policy({}), false).failed, true);
  const settings = policy({ rules: { DDL001: 'warning' } });
  const report = evaluate(list, 'error', settings, false);
  assert.equal(report.failed, false);
  assert.equal(report.findings[0].defaultLevel, 'error');
  assert.equal(report.findings[0].level, 'warning');
  assert.equal(evaluate(list, 'warning', settings, false).failed, true);
});

test('expired approvals stop every review at midnight UTC', () => {
  for (const expires of ['2029-12-31', today]) {
    const settings = policy({ exceptions: [{ ...approval, expires }] });
    const report = evaluate([risk], 'error', settings, false);
    assert.equal(report.blocking, 1);
    assert.equal(report.waived, 0);
    assert.equal(report.policyIssues[0].type, 'expired');
    assert.equal(evaluate([], 'error', settings, true).failed, true);
  }
  const valid = policy({ exceptions: [{ ...approval, expires: '2030-04-01' }] });
  assert.equal(evaluate([risk], 'error', valid, false).failed, false);
});

test('unused approvals block full scans, while partial scans cannot infer staleness', () => {
  const settings = policy({ exceptions: [approval] });
  const full = evaluate([], 'error', settings, false);
  assert.equal(full.failed, true);
  assert.equal(full.policyIssues[0].type, 'stale');
  const partial = evaluate([], 'error', settings, true);
  assert.equal(partial.unverified, 1);
  assert.equal(partial.failed, false);
});

test('strict policy parser rejects ambiguous JSON, typos, malformed and unbounded waivers', () => {
  for (const text of ['{', '{}', 'null', '[]', '{"version":2}', '{"version":1,"version":1}',
    '{"version":1,"rules":{"PG001":"warning","PG\\u0030\\u00301":"error"}}']) {
    assert.throws(() => parsePolicy(text, ruleIds, today));
  }
  for (const values of [
    { rule: {} }, { rules: { X99: 'warning' } }, { rules: { DDL001: 'off' } },
    { rules: [] }, { exceptions: {} }, { exceptions: [approval, approval] },
  ]) assert.throws(() => policy(values));
  for (const change of [
    { fingerprint: '*' }, { owner: '' }, { reason: ' ' }, { reason: 'no\nlines' },
    { expires: '2030-02-30' }, { expires: '2030-04-02' }, { expires: undefined }, { file: '**' },
  ]) assert.throws(() => policy({ exceptions: [{ ...approval, ...change }] }));
});
