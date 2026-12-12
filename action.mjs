import { appendFileSync } from 'node:fs';
import { scan } from './src/scan.mjs';

const env = process.env;
function escapeData(s) {
  return s.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
}
function property(s) {
  return escapeData(s).replaceAll(':', '%3A').replaceAll(',', '%2C');
}

try {
  const wrapped = env.INPUT_WRAPPED ?? 'false';
  if (!['true', 'false'].includes(wrapped)) throw Error('wrapped must be true or false');
  const report = scan({
    path: env.INPUT_PATH, dialect: env.INPUT_DIALECT, base: env.INPUT_BASE || undefined,
    policy: env.INPUT_POLICY || undefined, wrapped: wrapped === 'true',
    failOn: env['INPUT_FAIL-ON'] ?? 'error',
  });

  const { findings, files, statements, failed, blocking, waived, policyIssues, unverified } = report;
  const summary = [
    failed ? 'Blocked' : files ? 'Within policy' : 'No changed migrations',
    files + ' files', statements + ' statements', findings.length + ' findings',
    blocking + ' blocking', waived + ' waived', policyIssues.length + ' policy issues',
  ].join(' · ');
  console.log(summary);

  // The display cap never changes the gate. Show policy problems and blockers first.
  const rows = [];
  for (const issue of policyIssues.slice(0, 50)) {
    const message = issue.type + ' exception ' + issue.fingerprint;
    console.log('::error file=' + property(report.policyFile) + ',line=1,title=POLICY001::' + message);
    rows.push('| Policy | 1 | POLICY001 | error | ' + message + ' |');
  }
  const ordered = [...findings].sort((a, b) => Number(b.blocking) - Number(a.blocking));
  for (const f of ordered.slice(0, 50 - rows.length)) {
    const meta = 'file=' + property(f.file) + ',line=' + f.line + ',title=' + f.rule;
    const message = f.message + ' [' + f.fingerprint + ']';
    const note = f.exception ? ' Waived until ' + f.exception.expires + '.' : '';
    console.log('::' + (f.exception ? 'notice' : f.level) + ' ' + meta + '::' + escapeData(message + note));
    const file = f.file.replace(/[^A-Za-z0-9._\/-]/g, '_');
    rows.push('| ' + file + ' | ' + f.line + ' | ' + f.rule + ' | ' + (f.exception ? 'waived' : f.level) +
      ' | ' + f.message + note + ' |');
  }
  const caveat = unverified ? unverified + ' exceptions unverified. Run a full scan to find stale entries.' : '';
  if (caveat) console.log('::notice::' + caveat);

  if (env.GITHUB_OUTPUT) {
    const values = { files, findings: findings.length, blocking, waived, 'policy-issues': policyIssues.length,
      unverified, failed };
    appendFileSync(env.GITHUB_OUTPUT, Object.entries(values).map(([key, v]) => key + '=' + v + '\n').join(''));
  }
  if (env.GITHUB_STEP_SUMMARY) {
    const table = rows.length ? ['| File | Line | Check | Level | Review |', '|---|---:|---|---|---|', ...rows] : [];
    const note = findings.length + policyIssues.length > 50 ? 'Showing 50 entries. Run the CLI for the complete list.' : '';
    appendFileSync(env.GITHUB_STEP_SUMMARY, ['## Migration Guard', summary, '', ...table, '', caveat, note, ''].join('\n'));
  }
  process.exitCode = failed ? 1 : 0;
} catch (error) {
  console.log('::error::' + escapeData(error.message));
  process.exitCode = 2;
}
