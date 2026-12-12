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
