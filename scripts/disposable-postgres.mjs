// Trusted local fixtures only. Callers must supply a constant shell script;
// validated SQL is passed as stdin data, never interpolated into shell source.
// Docker is not a security boundary for hostile tenants.
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';

export function runFixture(script, input = '', { redactErrors = false } = {}) {
  const name = 'sql-change-review-' + randomUUID();
  const bootstrap = `
    d=$(mktemp -d)
    export PGHOST="$d" PGUSER=postgres PGDATABASE=postgres
    initdb --no-locale -D "$d/db" > /dev/null
    pg_ctl -D "$d/db" -l "$d/log" -o "-k $d -c listen_addresses='' -c max_connections=12 -c shared_buffers=32MB" -w start > /dev/null
    ${script}
  `;
  try {
    const child = spawnSync('docker', [
      'run', '--rm', '--name', name, '--network', 'none', '--read-only',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--memory', '768m', '--cpus', '2', '--pids-limit', '128',
      '--tmpfs', '/tmp:rw,nosuid,nodev,size=256m,mode=1777',
      '--tmpfs', '/var/lib/postgresql/data:rw,nosuid,nodev,size=32m,mode=1777',
      '--tmpfs', '/var/run/postgresql:rw,nosuid,nodev,size=16m,mode=1777',
      '-i', '--user', 'postgres', '--entrypoint', 'bash',
      'postgres:16', '-eu', '-o', 'pipefail', '-c', bootstrap,
    ], { input, encoding: 'utf8', timeout: 180000, maxBuffer: 16 * 1024 * 1024 });
    if (child.error || child.status !== 0) {
      // Fixtures are generated and contain no customer data. Preserve bounded
      // diagnostics for CI, not for untrusted or customer-supplied payloads.
      throw Error(redactErrors ? 'Disposable PostgreSQL rehearsal failed (SQL error, timeout or resource limit)' :
        'Disposable PostgreSQL fixture failed: ' +
        (child.error?.message || child.stderr?.slice(-2000) || 'nonzero exit'));
    }
    return child.stdout;
  } finally {
    // A client timeout can leave a running container even with --rm.
    spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore', timeout: 15000 });
  }
}
