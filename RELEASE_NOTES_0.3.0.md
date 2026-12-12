# Migration Guard v0.3.0

A robustness release for local and CI SQL change review, with an optional PostgreSQL context checker and isolated rehearsal.

- 20 core rules, trusted-base policy, additional lock and write checks, bounded parsing and fail-incomplete handling.
- PostgreSQL 18 native grammar via pinned WebAssembly parser; supported AST transitions are checked against explicit schema snapshots (CTX001–CTX005).
- Read-only catalog snapshot export; unknown row counts remain unknown rather than being inferred from estimates.
- Configurable, reviewed SQL rehearsal in disposable PostgreSQL 16: baseline and seed, migration, repeated EXPLAIN plans, automatic catalog capture and combined SQL Time Machine verdict.
- Container resource limits, non-superuser database role, no network/host bind mounts, bounded timeouts and cleanup. Real lock-contention and retry regression fixture.
- Existing PostgreSQL and MySQL static CLI, GitHub Action, JSON/SARIF, and browser edition remain available; the contextual extension is PostgreSQL-only.

The grammar recognizes PostgreSQL 18 syntax; contextual coverage is intentionally narrower than the grammar, and the rehearsal server is PostgreSQL 16. MySQL remains a static tokenizer and real-server example check, not a native-AST context engine. Read the context guide for supported transitions, autocommit semantics and input limits. Do not execute untrusted SQL, production data or unreviewed PR code on privileged/self-hosted runners.

The code's license remains unchanged. This release has automated checks, not independent security certification or general-availability enterprise guarantees.
