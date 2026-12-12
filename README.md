# Migration Guard

**Review SQL migrations in a pull request before they reach a database.** Catch dropped columns, changes that can block writers and index operations that conflict with transaction wrappers. Each finding points to a file and line, with a suggested next step.

Runs as a GitHub Action or a local Node.js CLI. No package installation, database credentials or SQL execution.

## Try it locally

Use Node.js 22+ from the root of the repository containing your SQL. The migration path must be inside the working directory.

```sh
git clone https://github.com/sysantonio/migration-guard.git
cd migration-guard
node cli.mjs --dialect postgres examples/postgres/unsafe.sql
```

The example returns **1** and flags two independent problems.

| Line | Rule | Review |
| ---: | --- | --- |
| 2 | DDL001 | The old application may still read the column that is being dropped. |
| 3 | PG002 | The concurrent index build is inside a transaction. |

Try the [staged PostgreSQL migration](examples/postgres/staged.sql) and [MySQL example](examples/mysql/staged.sql). These illustrate a first rollout that keeps existing data. The obsolete column would need a separate retirement plan.

```sh
node cli.mjs --dialect postgres --fail-on warning examples/postgres/staged.sql
node cli.mjs --dialect mysql --json examples/mysql/staged.sql
node --test
```

## Check only changed migrations

Place this workflow in the repository that owns your migrations. Adjust the dialect and path. Use a reviewed commit SHA in place of `main` for a fixed version.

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
      - uses: sysantonio/migration-guard@main
        with:
          path: db/migrations
          dialect: postgres
          base: ${{ github.event.pull_request.base.sha }}
          fail-on: warning
          wrapped: 'false'
```

The action annotates files, adds a job summary and exposes `files` and `findings` counts. The display is limited to 50 findings. The exit code considers all findings. Make the job a required check if merges should depend on it.

| Action input | CLI equivalent | Behavior |
| --- | --- | --- |
| `path` | Positional argument | One UTF-8 SQL file or a recursive directory |
| `dialect` | `--dialect` | `postgres` or `mysql` |
| `base` | `--base SHA` | Compare that commit with HEAD. Scan entire files added, copied, modified or renamed. |
| `wrapped` | `--wrapped` | Model a runner that wraps each file in a transaction |
| `fail-on` | `--fail-on` | `error` by default. Use `warning` to block on every finding. |

Without a base, all matching files are scanned and an empty selection is an error. With a base, an empty change set is a successful skip. Run on a clean checkout. The diff selects tracked file names and the analyzer reads their working tree contents. Deletions and uncommitted additions are outside this mode.

The CLI also supports `--json`. Exit **0** means within policy, **1** means blocked and **2** means the review was incomplete. Missing history, symlinks, invalid UTF-8 or unsupported lexical input stop the run. Files are limited to 4 MiB each and 32 MiB in total.

## Checks

| Rule | Level | Signal |
| --- | --- | --- |
| DDL001 | Error | Drops of data-bearing objects and truncations, including MySQL partitions |
| DDL002–004 | Warning | Removing indexes or constraints, renames, required columns without defaults |
| DML001 | Error | UPDATE or DELETE without an outer WHERE |
| PG001 | Warning | Regular index build |
| PG002 | Error | Transaction-incompatible concurrent index operations and selected REINDEX forms |
| PG003–006 | Warning | Type changes, SET NOT NULL, immediate validation of checks or foreign keys, new unique or primary key indexes |
| MY001 | Error | Explicit table copy |
| MY002–003 | Warning | Restrictive locks or no explicit online algorithm |
| MY004 | Error | Common implicitly committing DDL in a transaction |
| SQL001 | Warning | Manual review of procedural SQL, CTEs and unfamiliar ALTER clauses |

## Boundaries

The [lexer](src/lexer.mjs) tracks comments, quotes, top-level clauses and line numbers. The [rules](src/check.mjs) analyze each file independently. This is a focused policy checker. A pass cannot establish SQL validity, runtime, table size, online DDL support or compatibility with an application.

- Use plain forward migrations with the default dialect quoting rules. Separate framework up/down sections before scanning. SQL embedded in PHP or templates needs to be rendered first.
- Nested operations, stored procedures, dynamic SQL and transaction boundaries outside the file need human review. A WHERE condition can still match every row. A CTE containing a destructive write can yield only a manual review warning. Use strict mode on unfamiliar files.
- A PostgreSQL transactional runner needs `wrapped` enabled. For MySQL, verify engine, version and DDL support before specifying an algorithm. A supported algorithm can still take metadata locks.
- The [integration job](.github/workflows/test.yml) runs the action itself and applies only the staged examples to disposable PostgreSQL 16 and MySQL 8.4 containers.

Engine references include PostgreSQL [index operations](https://www.postgresql.org/docs/current/sql-createindex.html) and [constraints](https://www.postgresql.org/docs/current/sql-altertable.html), plus MySQL [DDL algorithms](https://dev.mysql.com/doc/refman/8.4/en/alter-table.html) and [implicit commits](https://dev.mysql.com/doc/refman/8.4/en/implicit-commit.html).
