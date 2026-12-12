# Migration Guard

Review PostgreSQL and MySQL migrations before deployment. Flag destructive changes, writes without a filter and operations that conflict with the migration runner's transaction settings. Each finding includes a line number, a rule ID and a suggested next step.

**[Try the browser demo](https://sysantonio.github.io/migration-guard/)** · [20 SQL rules](docs/rules.md) · [Policy and exceptions](docs/policy.md) · [Query performance checks](docs/combined.md) · [Changelog](CHANGELOG.md)

## See why a change gets blocked

Open the demo in English or Spanish and choose **Index removed**. In the synthetic example, a lookup jumps from **4 ms to 85.5 ms** and switches to a sequential scan. Compare it with **Index retained**, or try **MySQL copy** to see why a schema change can interrupt writes.

The browser checks SQL locally and uses WebAssembly to compare saved PostgreSQL plans. You can check SQL alone for either dialect. Print the report or export redacted JSON. Measurements can still be sensitive. The browser uses built-in rules. Use the CLI or GitHub Action to enforce a repository policy.

## Run locally

The standalone SQL checker needs **Node.js 22+** and has no runtime package dependencies. It reads files without connecting to a database or executing the SQL.

```sh
git clone https://github.com/sysantonio/migration-guard.git
cd migration-guard
node cli.mjs --dialect postgres examples/postgres/unsafe.sql
```

The [example](examples/postgres/unsafe.sql) deliberately exits **1** with two findings.

| Line | Rule | What to change |
| ---: | --- | --- |
| 2 | DDL001 | Retire readers of the old column and verify recovery before dropping it. |
| 3 | PG002 | Move the concurrent index build outside the transaction and check whether the runner adds its own wrapper. |

Try a staged rollout that keeps the old column available. Both checks below should exit **0**.

```sh
node cli.mjs --dialect postgres --fail-on warning examples/postgres/staged.sql
node cli.mjs --dialect mysql --json examples/mysql/staged.sql
```

## Review migrations in a pull request

Save this workflow as `.github/workflows/migrations.yml` in the repository that owns the SQL. Adjust the path, dialect and transaction wrapper. For production, pin both actions to full reviewed commit SHAs.

```yaml
name: Review migrations
on: pull_request
permissions:
  contents: read
jobs:
  guard:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: sysantonio/migration-guard@v0.5.0
        with:
          path: db/migrations
          dialect: postgres
          base: ${{ github.event.pull_request.base.sha }}
          fail-on: warning
          wrapped: 'false'
```

With `base`, the checker reads whole changed files from committed HEAD relative to the merge base. Uncommitted edits and deletions are excluded. Omit `base` for a full working-tree review. The [Action](action.yml) shows up to 50 annotations, prioritizing policy issues and blocking findings. Every result contributes to the decision.

| Action input | CLI equivalent | Effect |
| --- | --- | --- |
| `path` | Positional path | Scan one UTF-8 SQL file or a directory recursively. |
| `dialect` | `--dialect` | Select `postgres` or `mysql`. |
| `base` | `--base SHA` | Review committed changes. Requires Git history. |
| `wrapped` | `--wrapped` | Model a transaction around each file. |
| `fail-on` | `--fail-on` | Block errors by default. Use `warning` to include warnings. |
| `policy` | `--policy FILE` | Apply reviewed severity overrides and time-limited exceptions. |

Keep policy approvals independent of the proposed SQL. Each exception targets a finding fingerprint and records an owner, reason and expiry. A full review catches stale approvals. See the [policy guide](docs/policy.md) for examples and Action outputs.

### Collect reports

```sh
node cli.mjs --dialect postgres --json examples/postgres/staged.sql
node cli.mjs --dialect postgres --sarif examples/postgres/staged.sql > review.sarif
```

Choose JSON or SARIF 2.1.0 and preserve the process exit status. **0** means within policy or a clean changed-only skip. **1** means blocked. **2** means incomplete, for example because a file is unreadable or Git history is missing.

## Check query performance too

For PostgreSQL, install a compatible [SQL Time Machine release](https://github.com/sysantonio/sql-time-machine/releases) on PATH. Run the [combined check](docs/combined.md) to evaluate the migration and previously captured plans in one CI step.

```sh
node bin/review.mjs --json examples/combined/review.json
```

This example deliberately exits **1**. The migration removes an index, and the saved plans exceed timing and read budgets independently. A plan comparison alone cannot prove causation.

**[Run the PostgreSQL rehearsal](docs/combined.md#measure-an-isolated-database-change)** with Docker to generate 100,000 orders and capture 27 real plans across three queries. Compare the unchanged baseline with a second run, then measure the effect of dropping a customer index. The [CI run summaries](https://github.com/sysantonio/migration-guard/actions/workflows/test.yml) include the results.

## Scope and verification

Review plain forward SQL with the default dialect quoting rules. Files must be inside the working directory, up to 4 MiB each and 32 MiB per scan. Render templates first and separate rollback scripts. The [rule catalog](docs/rules.md) covers supported statements and limits, including writable CTEs, volatile defaults and MySQL partition changes.

A pass cannot establish SQL validity, lock duration or application compatibility. A `WHERE` clause can still match every row. Rehearse important changes with representative data.

Run `node --test` for the local suite. The [integration workflow](.github/workflows/test.yml) exercises the Action and applies the staged examples to disposable PostgreSQL 16 and MySQL 8.4 databases.

Engine references include PostgreSQL [index operations](https://www.postgresql.org/docs/current/sql-createindex.html) and [constraints](https://www.postgresql.org/docs/current/sql-altertable.html), plus MySQL [DDL algorithms](https://dev.mysql.com/doc/refman/8.4/en/alter-table.html) and [implicit commits](https://dev.mysql.com/doc/refman/8.4/en/implicit-commit.html).

## v0.3: stronger review boundaries

With `--base` and `--policy`, rules and waivers come from the trusted target commit instead of proposed files. Unknown statement kinds block by default; unsupported session settings and explicit `set_config` calls stop the scan as incomplete. Trivial unbounded filters (`WHERE TRUE`, `WHERE 1=1`) and additional PostgreSQL maintenance locks are checked. The lightweight SQL tokenizer is not a complete grammar or schema-aware parser; a passing report is not a proof of safety. See the [rule catalog](docs/rules.md) and [policy guide](docs/policy.md).

The v0.3 adds a real two-session [lock contention rehearsal](docs/combined.md#verify-locking-and-retry-behavior-v03) and a resource-bounded disposable PostgreSQL fixture runner. It proves timeout, no partial DDL, and a successful retry on generated data, not production lock freedom.

### PostgreSQL grammar and schema context (v0.3)

Install the optional contextual checker in `context/` and run `node context/cli.mjs --schema examples/postgres/snapshot.json examples/postgres/context-change.sql`. It validates each statement using the PostgreSQL 18 native grammar compiled to WebAssembly, then checks a caller-supplied snapshot for known row/NULL counts and index dependencies. Unknown schema transitions fail incomplete. See `docs/context.md` for limits.

**[Rehearse your reviewed PostgreSQL migration](docs/context.md#rehearse-your-own-reviewed-sql-postgresql-16)** using a local baseline, generated seed data and read-only workload files. The runner collects schema metadata and multiple real before/after plans in a fresh constrained Docker container; it never connects to a supplied database URL. Unsupported context is reported incomplete.

Read the [release notes](RELEASE_NOTES_0.3.0.md) and [security boundaries](SECURITY.md) before adopting the v0.3 checks as a release gate. PostgreSQL context and rehearsal are optional local tools; MySQL retains its static checker and integration examples.

## v0.4 project onboarding

Start with [the setup guide](docs/onboarding.md) to generate a project config, policy and GitHub workflow without running application code. SQL, Prisma and Flyway SQL migrations are reviewed directly. Laravel and Django require reviewed rendered SQL bound to the committed migration bytes. Use [local history and MCP](docs/history-mcp.md) to inspect regressions per commit and give local coding agents the same read-only checks. The browser now shows representative before/after plan trees.

## v0.5 private workspace

Use [the dashboard guide](docs/dashboard.md) to register projects and import committed migration and query-performance evidence into a private SQLite database. Node.js 24+; loopback-only browser with operator token; no external service. Critical workloads can require independent sample counts, median thresholds and access-path gates. Optional GitHub App publication uses an explicitly bound repository/installation and checks exact PR head/base before publishing. See the guide for the trusted collector and limitations. The recommendations are measured-evidence guidance, not automatically generated or applied SQL.

## Validation candidate v0.5.1

See [local validation](docs/validation.md) for offline preflight, concurrent SQLite imports, stress benchmarks and explicit remaining security gates. The candidate is not a deployment or public release.
