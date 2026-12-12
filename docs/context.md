# PostgreSQL context review

The optional Node checker uses the PostgreSQL 18 grammar in `libpg-query` to validate syntax and inspect AST nodes. The existing offline browser/Action checker remains lightweight and supports both PostgreSQL and MySQL. The context checker supports PostgreSQL only. Syntax acceptance does not establish compatibility with older server versions or semantic validity.

```sh
npm ci --prefix context --ignore-scripts
node context/cli.mjs --schema examples/postgres/snapshot.json examples/postgres/context-change.sql
```

The example intentionally blocks enforcing NOT NULL when the snapshot contains NULLs. Exit 0 = within policy, 1 = blocked, 2 = incomplete. Warnings block by default. Choose `--fail-on error` only after reviewing warnings. The contextual command is supplemental; it does not apply the separate CLI exception policy.

The snapshot is a trusted JSON export or manually prepared description, not verified live catalog evidence. Use the same single default schema, case-sensitive identifiers, exact counts from a controlled copy (or null for unknown), and known plain index column lists. No connection or SQL is executed by the context review. Keep snapshots private. Do not treat unknown or stale metadata as zero. The report omits identifiers and SQL. See the example snapshot for schema v1.

- CTX001: required column without a supplied value on a populated or unknown-size table.
- CTX002: observed or unknown NULL counts before enforcing NOT NULL.
- CTX003: known index dependency on a removed column.
- CTX004: same ordered columns on a known index (not proof of equivalence).
- CTX005: missing or conflicting target in supplied snapshot.

Supported transitions: simple CREATE TABLE, selected ALTER TABLE column/constraint actions, CREATE INDEX, DROP INDEX, non-cascading DROP TABLE. Unsupported transitions fail incomplete, rather than inventing catalog state. No model of partition inheritance, dynamic SQL, transaction rollback, multi-schema search paths, extension behavior, data updates, complete dependency graphs or expressions. Constraint/type changes invalidate uncertain metadata. Never use a passing result as the only deployment approval. Use disposable server tests against your actual target version.

## Capture a catalog snapshot

On an approved disposable PostgreSQL copy, use `psql -XAt -f context/snapshot.sql` and redirect the result to a private JSON file. The supplied query reads only catalog metadata for ordinary, non-inherited public tables and plain valid btree indexes. It does not scan customer rows or estimate exact row/null counts. Populate exact counts only when you can establish them from a controlled copy; otherwise leave nulls unknown. The rehearsal below automatically runs this query before applying the migration. `--wrapped` also models an outer transaction for the static/context check.

## Rehearse your own reviewed SQL (PostgreSQL 16)

```sh
node context/rehearse.mjs --binary /absolute/path/to/sql-time-machine examples/rehearsal/review.json
```

The manifest points to a baseline SQL file (schema plus generated or anonymized seed data), forward migration, and 1–4 read-only SELECT workload files. Supply 3–5 samples per workload. The runner parses each statement with the PostgreSQL 18 grammar and a restricted statement-kind allowlist, then starts a fresh local PostgreSQL 16 Docker container. It uses a non-superuser database role, no network/host bind mounts, no capabilities, no new privileges, bounded tmpfs, CPU/memory/PIDs, and statement, lock and outer process timeouts. SQL is delivered as data to fixed shell code and individual `psql -c` calls, never interpolated into the host command. The workload sessions additionally use read-only transaction defaults; no arbitrary connection string, external services, psql client commands or script extensions are supported. Each DDL/DML statement runs in its own session/autocommit, not a framework-wide transaction.

The result includes the contextual check of the captured schema and the combined review of repeated EXPLAIN plans. It blocks on either policy; an unsupported context transition is INCOMPLETE (exit 2), even if the rehearsal ran. Temporary plans are written with owner-only permissions and removed on normal/error exit; abrupt process termination may leave temporary files. Reports include opaque query labels and numeric metrics, which may still be sensitive. Use the same representative input distributions and target PostgreSQL version before relying on results. Timing from a shared runner is noisy. The example uses a high time allowance and blocks on the index-to-scan transition, not elapsed time.

Only execute SQL you have independently reviewed and data you are authorized to use. This is not a sandbox for hostile code, a public multi-tenant service, or a production database connection tool. Container image is PostgreSQL 16 major-tagged; organizations should pin a verified image digest and run on dedicated ephemeral hosts. Do not execute arbitrary proposed repository code on privileged/self-hosted CI. Workload SELECT functions can have side effects not evident from syntax; the read-only transaction is defense in depth, not a proof of safety.
