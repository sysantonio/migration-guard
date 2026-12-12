# Check a migration and its measured query impact

An index removal can pass a schema review and still slow a critical lookup. Run Migration Guard against one PostgreSQL migration and [SQL Time Machine](https://github.com/sysantonio/sql-time-machine) against saved plan pairs. Both checks must pass. The gate runs offline and never submits SQL to a database.

## Reproduce the example

Use Node.js 22+ and a trusted SQL Time Machine CLI supporting schema version 1, redacted reports and block budgets. From the Migration Guard checkout, put the binary on PATH or supply its location explicitly.

```sh
node bin/review.mjs examples/combined/review.json
node bin/review.mjs --binary /opt/tools/sql-time-machine --json examples/combined/review.json
```

The [synthetic change](../examples/combined/change.sql) proposes dropping an index. The [manifest](../examples/combined/review.json) blocks on warnings, so DDL002 blocks deployment. The before and after plans also fail independently. Median execution time rises from 4 to 85.5 ms, shared reads increase by 4,387 blocks and the representative scan switches from indexed to sequential. The expected exit is **1**. The sample illustrates the gate with one measurement per side. It cannot prove that the migration caused the change.

## Measure an isolated database change

Run `node scripts/rehearse.mjs` from this repository with Docker, Node.js 22+ and SQL Time Machine on PATH. Set `STM_BINARY` to select a trusted executable by path. The first run may pull the PostgreSQL 16 image.

The script starts PostgreSQL in a disposable container without a network or host mounts. It inserts 100,000 generated orders and captures three runs each of a recent-orders lookup, a customer total and a primary-key lookup. It repeats the measurements before making any change, then drops the customer index in the container and measures again. You get 27 actual plans for three queries. The primary-key lookup is a control.

The migration warning is deliberately advisory here. The gate must block the candidate on the access path for the customer total, even when the machine is fast enough to stay within the timing budget. The rehearsal exits **0** if these assertions hold. Timing alone is too variable for a portable integration test.

The command prints a new temporary directory holding the SQL, measurements, two manifests, JSON reports and `summary.md`. Inspect the two reference runs for noise. From that directory, rerun the review CLI with `repeat.json` or `candidate.json` to try different budgets. Delete the generated directory when finished. Docker removes the container on exit. CI runs this rehearsal and publishes the measurements in its job summary.

## Configure a release

Start all paths at the current working directory. Only relative, forward-slash paths to regular files are accepted. Omit leading `./`. The manifest is UTF-8 JSON, at most 64 KiB, without unknown or duplicate keys.

```json
{
  "version": 1,
  "migrations": "db/change.sql",
  "wrapped": true,
  "failOn": "warning",
  "queries": [
    {
      "name": "lookup-01",
      "before": ["plans/base-1.json", "plans/base-2.json"],
      "after": ["plans/head-1.json", "plans/head-2.json"],
      "minSamples": 2,
      "maxPercent": 20,
      "minMs": 5,
      "maxReadBlocksIncrease": 100,
      "maxTempBlocksIncrease": 0,
      "failOnScan": true
    }
  ]
}
```

- Supply one nonempty SQL migration up to 4 MiB. `wrapped` defaults to false. `failOn` defaults to `warning` in this combined gate. Choose `error` to allow schema warnings. This command runs a full scan with the default rules.
- Supply 1–16 queries. Use a unique opaque label beginning with a lowercase letter and containing up to 48 lowercase letters, digits, hyphens or underscores. **Labels appear in the output.** Keep database names and customer details out of them.
- For each query, capture the same read-only workload on a controlled dataset before and after the change. Save each PostgreSQL `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` result separately. ANALYZE executes the statement during capture. Keep raw plans private. The gate cannot establish equivalent inputs or verify capture provenance.
- Include 1–8 distinct files per side and avoid reusing a path within a query. Limits are 8 MiB per plan and 64 MiB across the batch. `minSamples` defaults to 1. Insufficient samples block release.
- Timing fails above both the relative and absolute allowances, which default to 20% and 5 ms. Each optional block limit applies independently to the difference in medians and requires complete counter observations. `failOnScan` defaults to false. Set it to true to block a detected indexed-to-sequential transition.

## Use in CI

Pin both tools to reviewed revisions and protect the manifest and captures from unreviewed replacement. Select the executable in trusted workflow configuration. The manifest cannot supply executable names, arbitrary flags or commands. Each comparison uses fixed arguments, a ten-second timeout and a 2 MiB output limit.

| Exit | Result | CI handling |
| --- | --- | --- |
| 0 | PASS | Migration and all queries meet policy. |
| 1 | BLOCK | Inspect migration rule IDs and query reasons in the complete report. |
| 2 | Incomplete | Fix missing tools, incompatible reports or invalid inputs. No partial report is emitted. |

Machine-readable output includes `schemaVersion`, `verdict`, `failed`, `migrations` and `queries`. Only rule locations, query labels, numeric evidence and fixed policy reasons are retained. The command requests `--redact --json` and discards child diagnostics. Investigate incomplete measurements locally with the individual CLIs.

Run the integration test against the actual binary in CI.

```sh
STM_BINARY=/opt/tools/sql-time-machine node --test test/review.test.mjs
```

Without `STM_BINARY`, the suite skips the Rust smoke test. A local protocol double exercises successful, blocked and inconsistent reports on POSIX.

## Verify locking and retry behavior (v0.3 candidate)

Run `node scripts/lock-rehearsal.mjs` with Docker. The fixed fixture starts two sessions in a fresh PostgreSQL 16 container. One holds an access-share lock; the other tries a migration with a 250 ms lock timeout. The test requires SQLSTATE 55P03, verifies the column was not added and retries successfully after releasing the holder. It does not assert a precise elapsed time. The shared runner has no network or host bind mounts, a read-only root filesystem, bounded tmpfs, CPU/memory/PID limits, no added privileges and explicit cleanup after errors. Docker access is privileged: run only on a trusted host with the fixed repository fixtures. The helper is not a sandbox for hostile SQL, does not accept an external connection string and must not be used to execute untrusted PR code on privileged self-hosted runners.
