import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { check } from './check.mjs';

function changedFiles(base) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(base)) {
    throw Error('Base must be a full commit SHA');
  }
  try {
    const list = execFileSync('git', [
      'diff', '--no-ext-diff', '--no-textconv', '--diff-filter=ACMRT', '--name-only',
      '--relative', '-z', base, 'HEAD', '--',
    ], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 });
    return new Set(new TextDecoder('utf-8', { fatal: true }).decode(list).split('\0'));
  } catch {
    throw Error('Cannot compare commits. Check the base SHA and fetch both revisions.');
  }
}

function* files(path, nested = false) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) throw Error('Symlink in migration path: ' + path);
  if (stat.isDirectory()) {
    for (const name of readdirSync(path).sort()) {
      if (name !== '.git') yield* files(path + '/' + name, true);
    }
  } else if (/\.sql$/i.test(path)) {
    if (!stat.isFile()) throw Error('Expected a regular file: ' + path);
    yield { path, size: stat.size };
  } else if (!nested) throw Error('Expected a .sql file or directory');
}

function resolveInput(path) {
  if (!path) throw Error('Specify a migration path');
  const rel = relative(process.cwd(), resolve(path));
  if (rel === '..' || rel.startsWith('..' + sep) || resolve(rel) !== resolve(path)) {
    throw Error('Choose a path inside the working directory');
  }
  let current = '.';
  for (const part of rel.split(sep).slice(0, -1)) {
    current += '/' + part;
    if (lstatSync(current).isSymbolicLink()) throw Error('Symlink in migration path');
  }
  return rel.split(sep).join('/') || '.';
}

export function scan({ path, dialect, wrapped = false, failOn = 'error', base }) {
  if (!['postgres', 'mysql'].includes(dialect)) throw Error('Choose postgres or mysql');
  if (!['error', 'warning'].includes(failOn)) throw Error('Use error or warning for fail-on');
  const changed = base ? changedFiles(base) : null;
  const findings = [];
  let total = 0, statements = 0, bytes = 0;
  for (const file of files(resolveInput(path))) {
    const filename = file.path.replace(/^\.\//, '');
    if (changed && !changed.has(filename)) continue;
    if (file.size > 4 * 1024 * 1024) throw Error('File exceeds 4 MiB: ' + filename);
    if ((bytes += file.size) > 32 * 1024 * 1024) throw Error('Total SQL exceeds 32 MiB');
    try {
      const sql = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file.path));
      const report = check(sql, dialect, wrapped);
      statements += report.statements;
      total++;
      for (const f of report.findings) findings.push({ file: filename, ...f });
    } catch (e) {
      throw Error(filename + ': ' + e.message);
    }
  }
  if (!total && !changed) throw Error('No SQL files found. Verify the migration path.');
  const failed = findings.some(f => f.level === 'error' || failOn === 'warning');
  return { dialect, files: total, statements, failOn, failed, findings };
}

export function pretty(result) {
  const lines = result.findings.map(f =>
    JSON.stringify(f.file) + ':' + f.line + ' ' + f.level + ' ' + f.rule + '  ' + f.message
  );
  const state = result.failed ? 'FAIL' : result.files ? 'PASS' : 'SKIP';
  lines.push(state + ' | files ' + result.files + ' | statements ' + result.statements +
    ' | findings ' + result.findings.length);
  return lines.join('\n');
}
