# SQL Change Review / Migration Guard v0.5.0

Adds a local-first private dashboard, multiple project policies and persistent SQLite history. Register projects and import redacted reports by commit/run; require evidence and independently apply critical-query timing/sample/access-path budgets. An optional GitHub App integration collects the exact PR revisions from a trusted local checkout and publishes a revision-bound Check Run. The browser stays on loopback with an operator token and no telemetry; original SQL and plan trees are not persisted by the dashboard.

The engine adds structured investigation advice and observed p95, not generated fixes. SlotProof onboarding is tested in an ephemeral checkout of the real repository. No production service, remote multi-tenant access, user roles, GitLab connector or live GitHub App credentials are provided. No license change.
