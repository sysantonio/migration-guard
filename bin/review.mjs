import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { scan } from '../src/scan.mjs';
import { uniqueKeys } from '../src/policy.mjs';

const MiB = 1024 * 1024;
const help = `node bin/review.mjs [--binary PATH] [--json] MANIFEST.json
Review PostgreSQL migrations and saved plan pairs. Paths start at the working directory.
Exit 0 within budget, 1 blocked, 2 incomplete. See docs/combined.md.`;

function requireThat(ok, message) {
  if (!ok) throw Error(message);
}

// Never echo manifest values, filesystem names, child output or SQL in errors.
function localFile(path, limit) {
  requireThat(typeof path === 'string' && path.length <= 1024 && !/[\\:\0]/.test(path) &&
    path.split('/').every(s => s && s !== '.' && s !== '..'), 'Use relative paths inside the working directory');
  let stat;
  try {
    let prefix = '.';
    for (const part of path.split('/')) {
      prefix += '/' + part;
      stat = lstatSync(prefix);
      if (stat.isSymbolicLink()) throw Error();
    }
  } catch { throw Error('Missing file or symlink in manifest or plan path'); }
  requireThat(stat.isFile() && stat.size > 0 && stat.size <= limit, 'Expected a nonempty regular file within size limits');
  return stat.size;
}

function shape(value, fields) {
  requireThat(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => fields.includes(k)), 'Unknown manifest field or invalid object');
}

function readManifest(path) {
  localFile(path, 64 * 1024);
  let input;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path));
    input = JSON.parse(text);
    uniqueKeys(text);
  } catch { throw Error('Invalid UTF-8 JSON manifest or duplicate keys'); }
  shape(input, ['version', 'migrations', 'failOn', 'wrapped', 'queries']);
  const { version, migrations, failOn = 'warning', wrapped = false, queries } = input;
  requireThat(version === 1 && typeof migrations === 'string' && ['warning', 'error'].includes(failOn) &&
    typeof wrapped === 'boolean', 'Expected v1 manifest, migrations path, valid failOn and boolean wrapped');
  localFile(migrations, 4 * MiB);
  requireThat(/\.sql$/i.test(migrations), 'Expected one .sql migration');
  requireThat(Array.isArray(queries) && queries.length && queries.length <= 16, 'Expected 1 to 16 queries');
  const names = new Set();
  let size = 0;
  for (const query of queries) {
    shape(query, ['name', 'before', 'after', 'maxPercent', 'minMs', 'minSamples', 'failOnScan',
      'maxReadBlocksIncrease', 'maxTempBlocksIncrease']);
    const { name, maxPercent = 20, minMs = 5, minSamples = 1, failOnScan = false } = query;
    requireThat(typeof name === 'string' && /^[a-z][a-z0-9_-]{0,47}$/.test(name) && !names.has(name),
      'Use unique short lowercase query labels');
    names.add(name);
    requireThat([maxPercent, minMs].every(n => Number.isFinite(n) && n >= 0) &&
      Number.isInteger(minSamples) && minSamples >= 1 && minSamples <= 8 &&
      typeof failOnScan === 'boolean', 'Invalid timing, sampling or scan budget');
    for (const limit of [query.maxReadBlocksIncrease, query.maxTempBlocksIncrease]) {
      requireThat(limit === undefined || (Number.isSafeInteger(limit) && limit >= 0), 'Invalid block budget');
    }
    const paths = new Set();
    for (const group of [query.before, query.after]) {
      requireThat(Array.isArray(group) && group.length && group.length <= 8, 'Expected 1 to 8 plans per side');
      for (const file of group) {
        size += localFile(file, 8 * MiB);
        requireThat(size <= 64 * MiB && !paths.has(file), 'Repeated plan path within a query or batch exceeds 64 MiB');
        paths.add(file);
      }
    }
  }
  return { migrations, failOn, wrapped, queries };
}

function measure(query, binary) {
  const { name, before, after, maxPercent = 20, minMs = 5, minSamples = 1, failOnScan = false,
    maxReadBlocksIncrease, maxTempBlocksIncrease } = query;
  const args = ['--redact', '--json', '--max-percent', String(maxPercent),
    '--min-ms', String(minMs), '--min-samples', String(minSamples)];
  if (failOnScan) args.push('--fail-on-scan');
  if (maxReadBlocksIncrease !== undefined) args.push('--max-read-blocks-increase', String(maxReadBlocksIncrease));
  if (maxTempBlocksIncrease !== undefined) args.push('--max-temp-blocks-increase', String(maxTempBlocksIncrease));
  for (const file of before) args.push('--before', resolve(file));
  for (const file of after) args.push('--after', resolve(file));

  const child = spawnSync(binary, args, {
    shell: false, timeout: 10000, maxBuffer: 2 * MiB, stdio: ['ignore', 'pipe', 'pipe'],
  });
  requireThat(!child.error && [0, 1].includes(child.status),
    name + ': comparison incomplete. Check sql-time-machine, plan inputs, limits and timeout.');
  let r;
  try { r = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(child.stdout)); }
  catch { throw Error(name + ': invalid comparison JSON'); }
  const valid = ok => requireThat(ok, name + ': incomplete or inconsistent SQL Time Machine report');
  valid(r?.schema_version === 1 && r.redacted === true && Array.isArray(r.reasons) &&
    Array.isArray(r.scan_changes) && r.before?.samples === before.length && r.after?.samples === after.length);
  valid(r.budget?.max_percent === maxPercent && r.budget.min_ms === minMs &&
    r.budget.min_samples === minSamples && r.budget.fail_on_scan === failOnScan &&
    r.budget.max_read_blocks_increase === (maxReadBlocksIncrease ?? null) &&
    r.budget.max_temp_blocks_increase === (maxTempBlocksIncrease ?? null));
  const beforeMs = r.before.median_ms;
  const afterMs = r.after.median_ms;
  valid([beforeMs, afterMs].every(n => Number.isFinite(n) && n >= 0));
  const reasons = [];
  if (Math.min(before.length, after.length) < minSamples) reasons.push('insufficient_samples');
  const slow = afterMs > beforeMs + Math.max(minMs, beforeMs * (maxPercent / 100));
  if (slow) reasons.push('timing');
  for (const [key, delta, limit] of [
    ['shared_read', r.delta_read_blocks, maxReadBlocksIncrease],
    ['temp_written', r.delta_temp_blocks, maxTempBlocksIncrease],
  ]) {
    valid(delta === null || Number.isFinite(delta));
    if (limit !== undefined && delta === null) reasons.push(key + '_missing');
    else if (limit !== undefined && delta > limit) reasons.push(key + '_increase');
  }
  if (failOnScan && r.scan_changes.length) reasons.push('scan_change');
  const failed = reasons.length > 0;
  valid(r.timing_failed === slow && r.failed === failed && Boolean(child.status) === failed &&
    reasons.length === r.reasons.length && reasons.every(reason => r.reasons.includes(reason)));
  return { name, verdict: failed ? 'BLOCK' : 'PASS', beforeMs, afterMs,
    beforeSamples: before.length, afterSamples: after.length, scanChanges: r.scan_changes.length,
    deltaReadBlocks: r.delta_read_blocks, deltaTempBlocks: r.delta_temp_blocks, reasons,
    recommendations: Array.isArray(r.recommendations) ? r.recommendations.map(x => x.code).filter(x =>
      ['repeat_capture','review_access_path','investigate_latency','capture_buffers','review_io','review_temp_io','review_estimates','review_tail'].includes(x)) : [] };
}

function review(input, binary) {
  let sql;
  try {
    sql = scan({ path: input.migrations, dialect: 'postgres', wrapped: input.wrapped, failOn: input.failOn });
  } catch { throw Error('SQL review incomplete. Check the migration locally with cli.mjs.'); }
  requireThat(sql.statements > 0, 'Migration contains no statements');
  const migrations = { verdict: sql.failed ? 'BLOCK' : 'PASS', statements: sql.statements,
    findings: sql.findings.map(({ rule, line, level }) => ({ rule, line, level })) };
  const queries = input.queries.map(query => measure(query, binary));
  const failed = sql.failed || queries.some(q => q.verdict === 'BLOCK');
  return { schemaVersion: 1, verdict: failed ? 'BLOCK' : 'PASS', failed, migrations, queries };
}

function format(report) {
  const { migrations: m, queries } = report;
  const rules = m.findings.slice(0, 10).map(f => f.rule + '@' + f.line).join(' ');
  return [
    report.verdict + ' | PostgreSQL release review',
    `${m.verdict} | migration | ${m.findings.length} findings ${rules}`.trim(),
    ...queries.map(q => `${q.verdict} | ${q.name} | ${q.beforeMs} -> ${q.afterMs} ms | ${q.reasons.join(', ') || 'within budget'}`),
  ].join('\n');
}

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    binary: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) console.log(help);
  else {
    requireThat(positionals.length === 1 && values.binary !== '', 'Choose one manifest. See --help.');
    const result = review(readManifest(positionals[0]), values.binary ? resolve(values.binary) : 'sql-time-machine');
    console.log(values.json ? JSON.stringify(result) : format(result));
    process.exitCode = Number(result.failed);
  }
} catch (error) {
  console.error('Combined review incomplete: ' + (error.code ? 'Check arguments and local files. See --help.' : error.message));
  process.exitCode = 2;
}
