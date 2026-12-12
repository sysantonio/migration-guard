// Demonstrate a bounded, conflicting DDL lock against a real disposable database.
// Only fixed generated SQL is executed. No customer data or connection strings.
import assert from 'node:assert/strict';
import { check } from '../src/check.mjs';
import { runFixture } from './disposable-postgres.mjs';

const migration = "SET lock_timeout='250ms'; ALTER TABLE guard_lock ADD COLUMN note text;";
assert.deepEqual(check(migration,'postgres').findings, []);
const shell = `
  psql -Xq -v ON_ERROR_STOP=1 -c 'CREATE TABLE guard_lock (id int PRIMARY KEY); INSERT INTO guard_lock VALUES (1);'
  PGAPPNAME=guard-holder psql -Xq -v ON_ERROR_STOP=1 \\
    -c 'BEGIN; LOCK TABLE guard_lock IN ACCESS SHARE MODE; SELECT pg_sleep(30); ROLLBACK;' >/tmp/holder.log 2>&1 &
  holder=$!
  ready=0
  for i in $(seq 1 50); do
    if [ "$(psql -XAtq -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a USING(pid) WHERE a.application_name='guard-holder' AND l.relation='guard_lock'::regclass AND l.mode='AccessShareLock' AND l.granted")" = 1 ]; then
      ready=1
      break
    fi
    sleep 0.1
  done
  test "$ready" = 1
  # The static checker sees a simple ADD COLUMN. Live lock contention still matters.
  if psql -Xq -v ON_ERROR_STOP=1 -v VERBOSITY=verbose \\
      -c "SET statement_timeout='5s'; ${migration}" >/tmp/contender.log 2>&1; then
    echo 'Unexpectedly acquired conflicting lock' >&2
    exit 1
  fi
  grep -q '55P03' /tmp/contender.log
  test "$(psql -XAtq -c "SELECT count(*) FROM information_schema.columns WHERE table_name='guard_lock' AND column_name='note'")" = 0
  psql -XAtq -v ON_ERROR_STOP=1 -c "SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE application_name='guard-holder'" >/dev/null
  wait "$holder" || true
  psql -Xq -v ON_ERROR_STOP=1 -c "${migration}"
  test "$(psql -XAtq -c "SELECT count(*) FROM information_schema.columns WHERE table_name='guard_lock' AND column_name='note'")" = 1
  test "$(psql -XAtq -c 'SELECT count(*) FROM guard_lock')" = 1
  echo 'LOCK_TIMEOUT_55P03_CONFIRMED'
  echo 'NO_PARTIAL_DDL_CONFIRMED'
  echo 'RETRY_AFTER_RELEASE_CONFIRMED'
`;
const evidence = runFixture(shell);
for (const marker of ['LOCK_TIMEOUT_55P03_CONFIRMED','NO_PARTIAL_DDL_CONFIRMED','RETRY_AFTER_RELEASE_CONFIRMED']) {
  assert.ok(evidence.includes(marker), 'Missing fixture evidence');
}
console.log('## Lock contention rehearsal');
console.log('- The conflicting migration failed with SQLSTATE 55P03 under lock_timeout.');
console.log('- The failed attempt did not add the column or remove the generated row.');
console.log('- After releasing the other session, the same migration succeeded.');
console.log('- Static review alone cannot establish that a live database will be lock-free.');
