# Install SQL Change Review in a project

Requirements: Git, Node.js 22+ and a reviewed checkout of Migration Guard v0.4.0 outside the target repository. Use a reviewed full Action SHA for immutable pinning. From the root of your application repository:

```sh
node /path/to/migration-guard/project/init.mjs --dialect postgres --dry-run
node /path/to/migration-guard/project/init.mjs --dialect postgres
```

The installer detects conventional framework layouts. It never installs application dependencies, runs framework code, connects to a database or overwrites existing config/workflow files. Use `--adapter` and `--path` for ambiguous or custom layouts. Set the actual dialect explicitly; use `--wrapped` only if migrations run in an outer transaction. Warnings block by default (`--fail-on error` changes the policy). Optional `--action-ref FULL_SHA` pins the generated action.

Review and commit all three generated files to the trusted default branch before opening migration PRs: `.sql-change-review.json`, `.sql-change-policy.json`, and `.github/workflows/sql-change-review.yml`. Configure the check as required through your repository settings and protect these files through independent review. The workflow runs on pull_request with contents:read; it does not use pull_request_target, secrets, application startup or database credentials. GitHub's check annotations and job summary show the result, with a projected report artifact retained for 14 days.

| Adapter | Scope | Reviewed input |
| --- | --- | --- |
| sql | migrations or explicit path | All .sql files |
| prisma | prisma/migrations | migration.sql files |
| flyway | src/main/resources/db/migration | V...__...sql and R...__...sql |
| laravel | database/migrations | PHP migration + reviewed SQL sidecar |
| django | . or application path | migrations/*.py except __init__.py + reviewed SQL sidecar |

Prisma schema-only changes, Java migrations, Flyway undo scripts, dynamic SQL, application callbacks and nonstandard migration locations are outside these adapters. Protect the migration scope and ensure the deployment process uses the reviewed migration artifacts. The project checker is static, not the PostgreSQL context/rehearsal engine. It does not claim complete framework coverage.

## Laravel and Django

Generate the actual forward SQL only in a trusted, isolated copy of the application against its target dialect. Django's sqlmigrate can help; Laravel's pretend mode may execute arbitrary migration code and cannot represent every data migration. Review the real operation and dependencies manually. Do not invoke either on a fork PR or against production. Save the independently reviewed SQL in a regular local file, then run:

```sh
node /path/to/migration-guard/project/prepare.mjs --source database/migrations/2026_12_12_000000_add_column.php --sql rendered.sql --dialect postgres
```

The command creates `<source>.review.sql` and `<source>.review.json`, refusing to overwrite. Commit both alongside the source migration. The attestation verifies exact SHA-256 bytes of the source and rendered SQL, not semantic equivalence, provenance or independent approval. Regenerate and review both sidecars if the source changes. Missing, stale, deleted or nonregular artifacts fail incomplete. Never use a placeholder SELECT to attest an unsupported data migration. Require human review of sidecars; do not treat a passing result as evidence of faithful translation.

## Run locally

```sh
node /path/to/migration-guard/project/cli.mjs
node /path/to/migration-guard/project/cli.mjs --base FULL_TRUSTED_TARGET_SHA
```

Both modes read committed Git blobs only; uncommitted changes are not reviewed. Without base, all matching files are checked against committed HEAD config. For PRs, config and policy come from the exact trusted target SHA; the merge-base to committed HEAD diff selects changes. Removed source migrations fail incomplete. A clean unrelated diff yields SKIP; a missing config or missing base history is incomplete. Exit 0 PASS/SKIP, 1 BLOCK, 2 INCOMPLETE. The report contains commit IDs, file paths, line numbers, rule IDs and finding fingerprints (no SQL); paths and fingerprints can still be sensitive. Store privately. Preserve the exit code in CI; keep the trusted action pinned and require independent workflow/config review. The workflow does not post privileged PR comments or change deployment settings.
