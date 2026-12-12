# Private workspace (v0.5)

Requires Node.js 24+ and Git. Run from a reviewed Migration Guard checkout. The existing CLI, Action, browser and PostgreSQL rehearsal remain available; the private dashboard is a separate local process. It does not expose a public endpoint, execute SQL, run framework code or contact a production database.

## Register, import and open

```sh
node dashboard/cli.mjs register --config examples/dashboard/project.json
node dashboard/cli.mjs import --project demo --commit 1111111111111111111111111111111111111111 --run sample-1 --static-report examples/dashboard/static.json --performance-report examples/dashboard/performance.json
node dashboard/cli.mjs list --project demo
export SCR_ADMIN_TOKEN="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")"
node dashboard/cli.mjs serve
```

Open http://127.0.0.1:8754 and paste the token. On Windows set the environment variable in your terminal. Keep the token private; it is not included in URLs or local storage. The UI is read-only and listens only on IPv4 loopback; do not expose it directly to the Internet or proxy it publicly. Run imports from a trusted local account. There is no separate per-user or per-team authentication yet. Default SQLite path: ~/.sql-change-review/dashboard.sqlite. Use --db PATH for a dedicated private directory. Protect the whole directory (SQLite WAL and SHM files also contain evidence); stop the server before copying the database or use SQLite's supported backup tooling. No deletion/retention automation yet.

Project configuration includes an opaque id, display name, optional GitHub repository and numeric IDs, requireStatic, and up to 16 query policies. Critical labels require measurements; absent evidence yields INCOMPLETE. The dashboard independently checks minimum samples, both median slowdown allowances and observed scan changes. A previously blocked report remains blocked even if the configured budget is looser. Reported BLOCK or INCOMPLETE is never changed to PASS. Import accepts the v0.4+ project JSON report with matching head/base, a combined review or isolated rehearsal report, and redacted native SQL Time Machine JSON with --query LABEL. Only projected counts, known codes, numeric medians, opaque labels, commit IDs, verdicts and policy snapshots are stored. No SQL, raw plans, original filenames or table names. Opaque labels and measurements may still be sensitive.

Records are immutable per project/commit/run. Reimport of identical projected evidence is idempotent; different evidence with the same identity fails. Choose a new run label when recapturing. History is recorded-time ordered, not proof of Git ancestry or comparable workloads. Estimated extra seconds/day = positive median delta × user-supplied executions/day / 1000; not measured production CPU, cost or elapsed wall time. Report provenance and equivalent captures remain the trusted operator's responsibility.

## GitHub App check (optional)

Register a GitHub App in your own organization/account and install it only on approved pilot repositories. Permissions: Pull requests read and Checks write; metadata read is implicit. No webhook or public endpoint is required. Set SCR_GITHUB_APP_ID and SCR_GITHUB_PRIVATE_KEY (absolute private PEM path, mode 0600 on POSIX). Never commit or send these credentials to a fork PR workflow. Include repository, repositoryId and installationId in the project configuration. The App exchanges its JWT for a scoped installation token, verifies live PR repository/head/base, and creates or updates its own check run with fixed-format projected evidence. A stale revision is refused. No arbitrary PR code is executed.

A trusted local runner with Git history and an exact PR head checkout can use:

```sh
node dashboard/cli.mjs collect-pr --project YOUR_PROJECT --pr 12 --checkout /trusted/checkout --run review-1 --performance-report /private/combined.json --publish
```

Omit --performance-report for a static-only project; required missing performance labels remain incomplete. Omit --publish for local collection only. An existing imported report can be published with `github-publish --review NUMBER`. The app needs the real PR head, not GitHub's synthetic merge SHA. The generated v0.5 workflow therefore checks out the explicit head and keeps the trusted base SHA. Review configuration must already exist on the trusted target. Re-run after base/head changes. No remote polling daemon or live credentials are configured by the release; schedule this command on a trusted runner if needed. Do not mount the App key or use privileged secrets in unreviewed PR jobs. Check Runs are advisory unless you separately configure a required check in GitHub.

## Operational scope

No autonomous LLM calls, SQL execution from the dashboard, GitLab provider, multi-tenant SaaS, SSO or automatic billing. Optimization suggestions are deterministic codes that can be supplied to a coding agent for review. The SlotProof pilot uses an ephemeral checkout of the actual public repository, creates configuration, scans schema.sql, simulates a PR in that temporary checkout and imports its projected result. It never writes to the remote pilot repository.
