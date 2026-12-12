# Security and trust boundaries

The core static checker and browser edition do not execute SQL. The optional context checker parses SQL against a pinned PostgreSQL grammar and supplied schema metadata. A passing result is not proof of safe execution.

The rehearsal command **executes reviewed SQL** in a disposable local PostgreSQL container. Only run it on a trusted host with independently reviewed statements and authorized generated/anonymized data. Docker is not a security boundary for hostile tenants. Use a dedicated ephemeral runner, verified image digest and pinned tool revision; do not run untrusted PR code on a privileged self-hosted runner. No production connection string is supported. See [context/rehearsal scope](docs/context.md).

Policy is read from the exact trusted target commit in changed-only mode. Protect policy and required workflows with independent review. Pin the Action to a reviewed commit SHA. Do not expose private plans, SQL, schema snapshots, customer data or credentials in logs or issues.

If reporting a suspected vulnerability, use GitHub's private vulnerability reporting facility if available; otherwise request a private reporting channel without posting exploit material or customer data publicly. Automated CI is not an independent security audit.
