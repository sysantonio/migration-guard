# Changelog

## 0.5.1 (validation candidate)

- Reject incomplete coverage and contradictory dashboard evidence.
- Serialize project registration and enforce private database paths.
- Reject missing trusted migration scopes and Unicode-escaped tokens in the lightweight parser.
- Add local preflight and reproducible validation workloads.

## 0.5.0

- Private multi-project SQLite workspace with durable, immutable commit/run evidence and browser dashboard.
- Critical query budgets and missing-evidence gate; estimated impact uses an explicitly configured daily execution count.
- GitHub App collector/publisher for exact PR head/base on a trusted local checkout.
- Evidence-based engine recommendations and native/combined report ingestion without raw SQL or plans.
- Real SlotProof onboarding pilot in an ephemeral CI checkout.

## 0.4.0

- Generate project configuration, policy and read-only pull request workflow with one setup command.
- Native SQL, Prisma and Flyway adapters; reviewed SQL sidecars for Laravel and Django, bound to source and SQL bytes.
- Review exact committed changes using trusted target configuration; preserve report artifacts and fail incomplete when evidence is missing.
- Record redacted query comparisons per commit in local history.
- Local stdio MCP tools for SQL review and optional native plan comparison.
- Visualize representative plan trees in the local browser.

## 0.3.0

- Bind changed-only policies to the trusted target commit.
- Block unclassified statement kinds; fail incomplete on unsupported session settings.
- Check trivial always-true write predicates and PostgreSQL maintenance locks.
- Add optional PostgreSQL native grammar and schema-snapshot contextual checks (pinned npm lockfile).
- Rehearse reviewed baseline/migration/workload manifests in disposable PostgreSQL 16 with a non-superuser role and read-only measurement sessions.
- Limit scan file count and add deterministic lexical regression tests.
- Harden generated PostgreSQL rehearsals with resource limits and a two-session lock timeout/retry fixture.
- Integrate the v0.3 SQL Time Machine release code by exact commit SHA.

## 0.2.0

### Review SQL and query impact together

- Try the [English and Spanish browser demo](https://sysantonio.github.io/migration-guard/). Check SQL locally, compare saved PostgreSQL plans with WebAssembly, print the results or export redacted JSON.
- Run [combined CI checks](docs/combined.md) with SQL Time Machine. A release must satisfy the SQL checks and each named query's measurement budget. Incomplete comparisons exit 2.

### Set a team policy

- Apply [severity overrides and expiring exceptions](docs/policy.md) with `--policy` or the Action's `policy` input. Fingerprints distinguish repeated findings and survive line shifts.
- Export SARIF 2.1.0 with `--sarif`. JSON and Action outputs distinguish blocking findings, waived findings and policy issues.

### Review behavior to check when upgrading

- The [18 SQL rules](docs/rules.md) include PG007 for selected per-row defaults and MY005 for partition changes. DML001 checks ordinary writable CTEs separately from the outer statement. Standalone MySQL index operations receive algorithm and lock checks.
- `--base` reads committed HEAD blobs relative to the merge base. Fetch the necessary history in CI. Omit `--base` to scan local edits.
- Expired exceptions block both review modes. Unmatched active exceptions block full scans and are reported as unverified in changed-only scans. Schedule a full scan for each policy scope.
