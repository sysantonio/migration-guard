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
  const result = scan({
    path: env.INPUT_PATH, dialect: env.INPUT_DIALECT, base: env.INPUT_BASE,
    wrapped: wrapped === 'true', failOn: env['INPUT_FAIL-ON'] || 'error',
  });
  for (const f of result.findings.slice(0, 50)) {
    const meta = 'file=' + property(f.file) + ',line=' + f.line + ',title=' + f.rule;
    console.log('::' + f.level + ' ' + meta + '::' + escapeData(f.message));
  }
  const n = result.findings.length;
  const summary = [
    result.failed ? 'Blocked' : result.files ? 'Within policy' : 'No changed migrations',
    result.files + ' files', result.statements + ' statements', n + ' findings',
  ].join(' · ');
  console.log(summary);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, 'files=' + result.files + '\nfindings=' + n + '\n');
  if (env.GITHUB_STEP_SUMMARY) {
    const rows = result.findings.slice(0, 50).map(f => {
      const file = f.file.replace(/[^A-Za-z0-9._\/-]/g, '_');
      return '| ' + file + ' | ' + f.line + ' | ' + f.rule + ' | ' + f.level + ' | ' + f.message + ' |';
    });
    const table = rows.length ? ['| File | Line | Check | Level | Review |','|---|---:|---|---|---|', ...rows] : [];
    const note = n > 50 ? 'Showing the first 50 findings. Run the CLI for the complete list.' : '';
    appendFileSync(env.GITHUB_STEP_SUMMARY, ['## Migration Guard', summary, '', ...table, '', note, ''].join('\n'));
  }
  process.exitCode = result.failed ? 1 : 0;
} catch (error) {
  console.log('::error::' + escapeData(error.message));
  process.exitCode = 2;
}
