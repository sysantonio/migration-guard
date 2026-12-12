import { parseArgs } from 'node:util';
import { scan, pretty, sarif } from './src/scan.mjs';

const help = `node cli.mjs --dialect postgres|mysql [options] PATH

  PATH                     .sql file or directory under the current directory
  --fail-on error|warning  Block on errors only (default) or on all findings
  --wrapped                Assume the runner wraps each file in a transaction
  --base SHA               Check committed SQL changed since the merge base with SHA
  --policy FILE            Apply v1 policy (read from trusted target when --base is used)
  --sarif                  Emit SARIF 2.1.0 to stdout
  --json                   Emit the complete report as JSON
  --help                   Print help

Exit 0 within policy, 1 blocked, 2 incomplete review or usage error.`;

try {
  const { values: opts, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dialect: { type: 'string' }, 'fail-on': { type: 'string' }, base: { type: 'string' },
      policy: { type: 'string' }, sarif: { type: 'boolean' },
      wrapped: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean' },
    },
  });
  if (opts.help) console.log(help);
  else {
    if (positionals.length !== 1) throw Error('Choose one file or directory. See --help.');
    if (opts.json && opts.sarif) throw Error('Choose either --json or --sarif');
    const report = scan({
      path: positionals[0], dialect: opts.dialect, failOn: opts['fail-on'],
      base: opts.base, policy: opts.policy, wrapped: opts.wrapped,
    });
    const output = opts.sarif ? JSON.stringify(sarif(report)) : opts.json ? JSON.stringify(report) : pretty(report);
    console.log(output);
    process.exitCode = report.failed ? 1 : 0;
  }
} catch (error) {
  console.error('migration-guard: ' + JSON.stringify(error.message));
  process.exitCode = 2;
}
