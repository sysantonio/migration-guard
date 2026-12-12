# SQL Change Review / Migration Guard v0.4.0

A local-first adoption release: project setup, trusted pull request review, framework-specific migration paths, per-commit comparison history, read-only MCP tools and before/after plan trees. Existing static SQL and PostgreSQL rehearsal functionality remains.

Native SQL, Prisma and Flyway forward SQL are scanned directly; Laravel and Django require independently reviewed SQL sidecars with source/SQL hashes. This is not a general framework interpreter. GitHub Actions uses contents:read and reports annotations, summaries and bounded artifacts. History is local; no cloud account is required. MCP is local handshake-era stdio. Visual plans are representative structures, not matched node causation. See docs/onboarding.md and docs/history-mcp.md for limits and usage. No license change, Marketplace listing or security certification.
