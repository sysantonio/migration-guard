// Exercise the same workflow as a release review on isolated generated data.
// No connection string, host mounts or user-supplied SQL.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const migration = 'DROP INDEX orders_customer_lookup;';
const workloads = {
  'latest-order': 'SELECT id FROM orders WHERE customer_id=42 ORDER BY id DESC LIMIT 5',
  'order-total': 'SELECT sum(amount) FROM orders WHERE customer_id=42',
  'by-id': 'SELECT amount FROM orders WHERE id=4020',
};
const stages = ['original', 'repeat', 'candidate'];
const setup = [
  'CREATE TABLE orders(id integer PRIMARY KEY, customer_id integer, amount integer, note text);',
  "INSERT INTO orders SELECT n, n%5000, n%100, repeat('x',60) FROM generate_series(1,100000) n;",
  'CREATE INDEX orders_customer_lookup ON orders(customer_id,id DESC);',
  'ANALYZE orders;',
  'SET max_parallel_workers_per_gather = 0;',
  'SET jit = off;',
];

const inputs = {};
for (const stage of stages) {
  if (stage === 'candidate') setup.push(migration);
  for (const [name, query] of Object.entries(workloads)) {
    for (let i = 1; i <= 3; i++) {
      const filename = stage + '-' + name + '-' + i + '.json';
      inputs[filename] = { name, stage };
      setup.push('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + query + ';', '\\echo END_PLAN');
    }
  }
}

// Run PostgreSQL as its own user on a container-local Unix socket only.
const bootstrap = `
  d=$(mktemp -d)
  initdb --no-locale -D "$d/db" > /dev/null
  pg_ctl -D "$d/db" -l "$d/log" -o "-k $d -c listen_addresses=''" -w start > /dev/null
  psql -h "$d" -XAtq -v ON_ERROR_STOP=1 postgres
`;
const output = execFileSync('docker', [
  'run','--rm','--network','none','-i','--user','postgres','--entrypoint','bash',
  'postgres:16','-eu','-c',bootstrap,
], {input:setup.join('\n')+'\n', encoding:'utf8', timeout:180000});
const captures = output.split('END_PLAN').map(s => s.trim()).filter(Boolean);
const files = Object.keys(inputs);
assert.equal(captures.length, 27);
const dir = mkdtempSync(join(tmpdir(),'sql-rehearsal-'));
console.log('Rehearsal files:',dir);
const save = (name, data) => writeFileSync(join(dir, name), data, { flag:'wx',mode:0o600 });
for (const [i,text] of captures.entries()) {
  assert.ok(JSON.parse(text)[0].Plan);
  save(files[i], text + '\n');
}
save('change.sql',migration+'\n');
save('baseline.sql','SELECT 1;\n');
const report = ['## PostgreSQL 16 rehearsal', '',
  '100,000 generated rows · 27 captured plans · median execution time in ms', '',
  '| Phase | Query | Before | After | Scan changes | Outcome |',
  '| --- | --- | ---: | ---: | ---: | --- |'];
for (const phase of stages.slice(1)) {
  const reference = phase === 'repeat';
  const manifest = {
    version:1, migrations:reference ? 'baseline.sql' : 'change.sql', failOn:'error',
    queries:Object.keys(workloads).map(name => {
      const group = stage => files.filter(file => inputs[file].name === name && inputs[file].stage === stage);
      return { name, before:group('original'), after:group(phase), minSamples:3,
        minMs:5, maxPercent:20, failOnScan:true };
    }),
  };
  save(phase+'.json', JSON.stringify(manifest, null, 2)+'\n');
  const cli = fileURLToPath(new URL('../bin/review.mjs', import.meta.url));
  const args = [cli,'--json'];
  if (process.env.STM_BINARY) args.push('--binary',resolve(process.env.STM_BINARY));
  const result = spawnSync(process.execPath, [...args,phase+'.json'], {cwd:dir,encoding:'utf8',timeout:40000});
  if (![0,1].includes(result.status)) throw Error(result.stderr || 'Could not complete review');
  const review = JSON.parse(result.stdout);
  save(phase+'-report.json',result.stdout);
  assert.equal(review.migrations.verdict,'PASS');
  if (!reference) {
    assert.equal(result.status,1);
    assert.ok(review.migrations.findings.some(f => f.rule === 'DDL002'));
    assert.ok(review.queries.find(q => q.name === 'order-total').reasons.includes('scan_change'));
  }
  for (const q of review.queries) {
    assert.equal(q.beforeSamples,3);
    assert.equal(q.afterSamples,3);
    if (reference || q.name === 'by-id') assert.equal(q.scanChanges,0);
    report.push('| '+[phase,q.name,q.beforeMs,q.afterMs,q.scanChanges,q.reasons.join(', ') || q.verdict].join(' | ')+' |');
  }
}
report.push('', 'Timing depends on the runner. The assertions check access paths and sample counts.');
const markdown = report.join('\n')+'\n';
save('summary.md',markdown);
console.log(markdown);
