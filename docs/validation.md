# v0.5.1 validation (no deployment)

All benchmarks use generated data in disposable local directories and record hardware-dependent observations, not SLAs. The candidate is reviewed in a separate branch; main, public releases, GitHub Pages and pilot remotes must remain unchanged.

## Local commands

```sh
node dashboard/doctor.mjs
npm run validate:local
npm test
npm ci --prefix context --ignore-scripts
node --test context/checks.mjs
```

The dashboard needs Node 24+. The benchmark imports 2,000 reviews across 20 projects with eight query records each, reads two pages repeatedly, and then launches four independent Node processes that register the same project and import 400 distinct reviews plus one shared identity. Exactly three shared imports must be idempotent replays. The final count is 2,401 reviews and 19,208 query records. Restart/persistence, SQLite integrity_check and complete pagination are checked. Wall/CPU time and peak RSS are for the observed run, with RSS/CPU for the main process only. No raw customer data is involved.

Choose an owner-only database directory (0700) and file (0600) on POSIX. The tool creates new files privately rather than chmod-ing existing arbitrary files. Existing overly permissive files must be fixed by the operator.

The local preflight does not install dependencies, access databases or execute migrations. GitHub App and actual Codex/Claude clients still require independent local verification with authorized credentials/client setup. The static tokenizer is conservative and not a complete grammar. Unicode-escaped PostgreSQL tokens now require manual review; the context command remains supplemental. Trusted evidence can still be fabricated by a malicious collector: count consistency is not cryptographic provenance. Do not use the single-operator loopback dashboard as a multi-tenant web service.

## Remaining security gates

Review dependency advisories, independently audit the code and Docker trust model, test production-like workloads on a controlled copy, and verify a real App install and coding-agent client locally before broader adoption. No security certification or commercial demand claim follows from these tests.
