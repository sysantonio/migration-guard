import { parseArgs } from 'node:util';
import { scan, pretty } from './src/scan.mjs';

const help = `node cli.mjs --dialect postgres|mysql [options] PATH

  PATH                     .sql file or directory under the current directory
  --fail-on error|warning  Block on errors only (default) or on all findings
  --wrapped                Assume the runner wraps each file in a transaction
  --base SHA               Select changed SQL files between this commit and HEAD
  --json                   Emit the complete report as JSON
  --help                   Print help

Exit 0 within policy, 1 blocked, 2 incomplete review or usage error.`;

try {
  const { values: opts, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dialect: { type: 'string' }, 'fail-on': { type: 'string' }, base: { type: 'string' },
      wrapped: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean' },
    },
  });
  if (opts.help) console.log(help);
  else {
    if (positionals.length !== 1) throw Error('Choose one file or directory. See --help.');
    const report = scan({
      path: positionals[0], dialect: opts.dialect, failOn: opts['fail-on'],
      base: opts.base, wrapped: opts.wrapped,
    });
    console.log(opts.json ? JSON.stringify(report) : pretty(report));
    process.exitCode = report.failed ? 1 : 0;
  }
} catch (error) {
  console.error('migration-guard: ' + JSON.stringify(error.message));
  process.exitCode = 2;
}
