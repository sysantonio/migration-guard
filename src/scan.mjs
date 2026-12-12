import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { check, ruleIds } from './check.mjs';
import { evaluate, fingerprintFindings, identify, parsePolicy } from './policy.mjs';

const MiB = 1024 * 1024;
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version;
const decode = bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
const isSQL = name => /\.sql$/i.test(name);

function localPath(input) {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0')) throw Error('Specify a valid path');
  const rel = relative(process.cwd(), resolve(input));
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw Error('Choose a path inside the working directory');
  }
  return rel.split(sep).join('/') || '.';
}

function inspect(name) {
  const stat = lstatSync(name);
  if (stat.isSymbolicLink()) throw Error('Symlink in path: ' + name);
  return stat;
}

function checkParents(path) {
  let current = '.';
  for (const part of path.split('/').slice(0, -1)) {
    current += '/' + part;
    if (!inspect(current).isDirectory()) throw Error('Not a directory: ' + current);
  }
}

function* workTree(path, nested = false) {
  if (!nested) checkParents(path);
  const stat = inspect(path);
  if (stat.isDirectory()) {
    for (const name of readdirSync(path, { encoding: 'buffer' }).map(decode).sort()) {
      if (name !== '.git') yield* workTree(path === '.' ? name : path + '/' + name, true);
    }
  } else if (isSQL(path)) {
    if (!stat.isFile()) throw Error('Expected a regular file: ' + path);
    if (stat.size > 4 * MiB) throw Error('File exceeds 4 MiB: ' + path);
    yield { file: path, data: readFileSync(path) };
  } else if (!nested) throw Error('Expected a .sql file or directory');
}

function git(...args) {
  try {
    return execFileSync('git', ['--literal-pathspecs', ...args], {
      stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * MiB,
    });
  } catch {
    throw Error('Cannot inspect Git history. Fetch both revisions and check the base SHA and size limits.');
  }
}

function* committed(path, base) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(base)) throw Error('Base must be a full commit SHA');
  if (decode(git('cat-file', '-t', base)).trim() !== 'commit') throw Error('Base must identify a commit');
  const head = decode(git('rev-parse', '--verify', 'HEAD')).trim();
  const ancestor = decode(git('merge-base', base, head)).trim();
  if (path !== '.') {
    const info = git('ls-tree', '-z', head, '--', path);
    const mode = decode(info.length ? info : git('ls-tree', '-z', ancestor, '--', path)).slice(0, 6);
    if (mode !== '040000' && !(mode.startsWith('100') && isSQL(path))) {
      throw Error('Expected a committed SQL file or directory: ' + path);
    }
  }

  // Read the exact HEAD blob IDs from the diff. A dirty checkout must not
  // replace a risky committed migration with an unrelated working-tree file.
  const entries = decode(git('diff', '--raw', '-z', '--no-abbrev', '--no-renames',
    '--no-ext-diff', '--no-textconv', '--diff-filter=AMT', '--relative',
    ancestor, head, '--', path)).split('\0');
  for (let i = 0; i < entries.length - 1; i += 2) {
    const [, mode, , oid] = entries[i].split(' ');
    const file = entries[i + 1];
    if (!file || !/^[0-9a-f]{40,64}$/.test(oid)) throw Error('Unexpected Git diff format');
    if (!mode.startsWith('100')) throw Error('Expected a regular file: ' + file);
    if (!isSQL(file)) continue;
    if (Number(decode(git('cat-file', '-s', oid))) > 4 * MiB) throw Error('File exceeds 4 MiB: ' + file);
    yield { file, data: git('cat-file', 'blob', oid) };
  }
}

function readPolicy(path, base) {
  if (path === undefined) return parsePolicy('{"version":1}', ruleIds);
  if (base !== undefined) {
    // The target commit, not the proposed tree or an editable checkout, is
    // authoritative for PR policy. Do not follow symlinks or submodules.
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(base) ||
      decode(git('cat-file', '-t', base)).trim() !== 'commit') throw Error('Base must identify a full commit SHA');
    const entry = decode(git('ls-tree', '-z', base, '--', path));
    const match = /^(100(?:644|755)) blob ([0-9a-f]{40}|[0-9a-f]{64})\t[^\0]+\0$/u.exec(entry);
    if (!match) throw Error('Expected a regular policy file committed in the trusted base');
    const oid = match[2];
    if (Number(decode(git('cat-file', '-s', oid))) > MiB) throw Error('Policy exceeds 1 MiB');
    return parsePolicy(decode(git('cat-file', 'blob', oid)), ruleIds);
  }
  checkParents(path);
  const stat = inspect(path);
  if (!stat.isFile() || stat.size > MiB) throw Error('Expected a regular policy file up to 1 MiB');
  return parsePolicy(decode(readFileSync(path)), ruleIds);
}

export function scan({ path, dialect, wrapped = false, failOn = 'error', base, policy }) {
  if (!['postgres', 'mysql'].includes(dialect)) throw Error('Choose postgres or mysql');
  if (!['error', 'warning'].includes(failOn)) throw Error('Use error or warning for fail-on');
  if (typeof wrapped !== 'boolean') throw Error('wrapped must be true or false');
  const input = localPath(path);
  const policyFile = policy === undefined ? undefined : localPath(policy);
  const settings = readPolicy(policyFile, base);
  const changedOnly = base !== undefined;
  const sources = changedOnly ? committed(input, base) : workTree(input);
  const findings = [];
  let files = 0, statements = 0, bytes = 0;
  for (const { file, data } of sources) {
    if (data.length > 4 * MiB) throw Error('File exceeds 4 MiB: ' + file);
    if ((bytes += data.length) > 32 * MiB) throw Error('Total SQL exceeds 32 MiB');
    if (files >= 4096) throw Error('Scan exceeds 4,096 SQL files');
    try {
      const report = check(decode(data), dialect, wrapped, identify);
      statements += report.statements;
      files++;
      for (const f of fingerprintFindings(report.findings, file, dialect, wrapped)) findings.push(f);
    } catch (e) {
      throw Error(file + ': ' + e.message);
    }
  }
  if (!files && !changedOnly) throw Error('No SQL files found. Verify the migration path.');
  return {
    version, dialect, files, statements, failOn, changedOnly, policyFile,
    ...evaluate(findings, failOn, settings, changedOnly),
  };
}

export function pretty(result) {
  const lines = result.findings.map(f =>
    JSON.stringify(f.file) + ':' + f.line + ' ' + f.level + ' ' + f.rule + '  ' + f.message +
    '\n  ' + f.fingerprint + (f.exception ? ' waived by ' + JSON.stringify(f.exception.owner) +
      ' until ' + f.exception.expires : '')
  );
  for (const issue of result.policyIssues) lines.push(issue.type + ' exception ' + issue.fingerprint);
  if (result.unverified) lines.push('Exceptions outside this review: ' + result.unverified + '. Run a full scan.');
  const state = result.failed ? 'FAIL' : result.files ? 'PASS' : 'SKIP';
  lines.push(state + ' | files ' + result.files + ' | statements ' + result.statements +
    ' | findings ' + result.findings.length + ' | waived ' + result.waived +
    ' | policy issues ' + result.policyIssues.length);
  return lines.join('\n');
}

export function sarif(result) {
  const location = (file, line) => [{
    physicalLocation: { artifactLocation: { uri: file.split('/').map(encodeURIComponent).join('/') },
      region: { startLine: line } },
  }];
  const results = result.findings.map(f => ({
    ruleId: f.rule, level: f.level, message: { text: f.message },
    locations: location(f.file, f.line),
    partialFingerprints: { 'migrationGuard/v1': f.fingerprint },
    properties: { blocking: f.blocking },
    ...(f.exception ? { suppressions: [{ kind: 'external', status: 'accepted',
      justification: f.exception.owner + ' until ' + f.exception.expires + ': ' + f.exception.reason }] } : {}),
  }));
  for (const issue of result.policyIssues) {
    results.push({ ruleId: 'POLICY001', level: 'error', locations: location(result.policyFile, 1),
      message: { text: issue.type + ' exception ' + issue.fingerprint } });
  }
  const rules = [...new Set(results.map(x => x.ruleId))].map(id => ({ id }));
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json', version: '2.1.0',
    runs: [{ tool: { driver: { name: 'Migration Guard', version: result.version, rules } }, results,
      properties: { failed: result.failed, unverified: result.unverified } }],
  };
}
