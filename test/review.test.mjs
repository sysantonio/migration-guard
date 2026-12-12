import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const cli = join(root, 'bin/review.mjs');
const real = process.env.STM_BINARY;
const query = { name: 'case-01', before: ['before.json'], after: ['after.json'] };
const sample = { version: 1, migrations: 'up.sql', queries: [query] };
const run = (cwd, binary, file = 'review.json') => spawnSync(process.execPath,
  [cli, '--json', '--binary', binary, file], { cwd, encoding: 'utf8' });

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'combined-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name, value) => writeFileSync(join(dir, name),
    typeof value === 'string' ? value : JSON.stringify(value));
  write('up.sql', "SELECT 'private-sql';");
  write('before.json', {});
  write('after.json', {});
  write('review.json', sample);
  return { dir, write };
}

test('invalid manifest cannot control the executable or escape the workspace', t => {
  const { dir, write } = workspace(t);
  for (const input of [
    { ...sample, binary: './untrusted' }, { ...sample, queries: [] },
    { ...sample, queries: [query, query] }, { ...sample, version: 0 },
    { ...sample, queries: [{ ...query, before: ['../outside.json'] }] },
    { ...sample, queries: [{ ...query, maxPercent: 'high' }] },
    '{"version":1,"version":1,"migrations":"up.sql","queries":[]}',
  ]) {
    write('review.json', input);
    const result = run(dir, 'missing');
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /comparison incomplete|private-sql|untrusted/);
  }
});

test('missing tool and empty migration are incomplete, never successful skips', t => {
  const { dir, write } = workspace(t);
  const missing = run(dir, 'missing');
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /comparison incomplete/);
  write('up.sql', '-- placeholder');
  assert.match(run(dir, 'missing').stderr, /no statements/);
});

// This executable is a protocol double. The integration case below uses Rust.
test('aggregates both checks and discards partial, contradictory or unredacted output',
  { skip: process.platform === 'win32' }, t => {
    const { dir, write } = workspace(t);
    const binary = join(dir, 'protocol-double');
    const report = {
      schema_version: 1, redacted: true, failed: false, timing_failed: false, reasons: [],
      before: { samples: 1, median_ms: 4 }, after: { samples: 1, median_ms: 5 },
      scan_changes: [], delta_read_blocks: 0, delta_temp_blocks: null, extra: 'private-relation',
      budget: { max_percent: 20, min_ms: 5, min_samples: 1, fail_on_scan: false,
        max_read_blocks_increase: null, max_temp_blocks_increase: null },
    };
    function protocol(data, code = 0) {
      writeFileSync(binary, `#!${process.execPath}
        if (!process.argv.includes('--json') || !process.argv.includes('--redact')) process.exit(2);
        console.error('private-stderr');
        console.log(JSON.stringify(${JSON.stringify(data)}));
        process.exitCode = ${code};`, { mode: 0o700 });
      const result = run(dir, binary);
      assert.doesNotMatch(result.stdout + result.stderr, /private-|up.sql|before.json/);
      return result;
    }
    write('review.json', { ...sample, queries: [query, { ...query, name: 'case-02' }] });
    const clean = protocol(report);
    assert.equal(clean.status, 0, clean.stderr);
    assert.equal(JSON.parse(clean.stdout).queries.length, 2);
    write('up.sql', 'DROP TABLE private_table');
    const blocked = protocol(report);
    assert.equal(blocked.status, 1);
    assert.equal(JSON.parse(blocked.stdout).migrations.findings[0].rule, 'DDL001');
    for (const partial of [{}, { ...report, redacted: false }, { ...report, before: {} },
      { ...report, reasons: ['timing'] }, { ...report, failed: true }]) {
      const invalid = protocol(partial);
      assert.equal(invalid.status, 2);
      assert.equal(invalid.stdout, '');
    }
    assert.equal(protocol(report, 1).status, 2);
  });

test('real SQL Time Machine reports the synthetic regression', { skip: !real }, () => {
  const result = run(root, resolve(real), 'examples/combined/review.json');
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.verdict, 'BLOCK');
  assert.equal(report.migrations.verdict, 'BLOCK');
  assert.deepEqual(report.queries[0].reasons, ['timing', 'shared_read_increase', 'scan_change']);
  assert.equal(report.queries[0].deltaReadBlocks, 4387);
  assert.doesNotMatch(result.stdout + result.stderr, /orders|customer_id|\.sql|\.json/);
});
