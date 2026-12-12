# Review policy and exceptions

Migration Guard reads a policy only when you pass `--policy FILE` or set the Action's `policy` input. The default gate blocks errors. Use `--fail-on warning` or `fail-on: warning` to block warnings too. SQL comments cannot waive findings.

## Adopt a team rule

Suppose the team deploys PostgreSQL changes on busy tables and requires an explicit review for a regular index build. Commit this policy as `review/postgres.json` in the trusted policy source.

```json
{
  "version": 1,
  "rules": { "PG001": "error" },
  "exceptions": []
}
```

```sh
node cli.mjs --dialect postgres --policy review/postgres.json --json db/migrations
```

Only `version` is required. A rule can be `error` or `warning`. Other rules retain their built-in levels. Duplicate keys, unknown fields, unknown rule IDs, disabling a rule, malformed dates and invalid paths all stop the review with exit code 2. Policies must be regular UTF-8 files inside the working directory, at most 1 MiB.

## Approve one finding for a limited time

1. Run the scan using the same working directory, path, dialect and transaction settings as CI. Locate the exact finding in the report.
2. Verify the migration, the release window and the recovery plan. Copy the full lowercase `fingerprint` from that finding.
3. Add an entry to `exceptions`. Replace both placeholders before use. A reviewer should confirm the owner, reason and deadline.
4. Rerun the check. The approved finding remains visible, with `blocking: false` and an `exception` object. Other findings still count.

```json
{
  "fingerprint": "<64 hexadecimal characters from the report>",
  "owner": "@database-team",
  "reason": "DB-42 approved an offline rebuild during the scheduled maintenance window.",
  "expires": "<YYYY-MM-DD>"
}
```

Expiry is **exclusive at 00:00 UTC** on the specified date, at most 90 days ahead. Owner and reason must be single-line, nonblank strings of up to 128 and 500 characters. They can appear in reports, so keep sensitive data out. Each fingerprint may appear only once.

The fingerprint binds the dialect, transaction wrapper, relative file path, rule, SHA-256 of the exact statement and occurrence number for duplicate findings. Line numbers and preceding comments are excluded. Line endings are normalized. Changing identifiers, values, expressions or whitespace inside a statement can invalidate its approval. A duplicate statement needs its own approval. A fingerprint identifies a finding and cannot prove who authorized it.

## Keep approval separate from the proposed change

A contributor who can change both the SQL and the policy in the same unchecked proposal could downgrade a rule or grant an exception. Keep the policy and required workflow under independent review. Pin the Action to a reviewed revision. In CI, provide a fresh policy file from a protected branch or separate trusted checkout inside the workspace, outside the migration directory. Do not let proposed code overwrite that checkout before the check.

Use a separate policy per complete scan scope. Run the same check on the full directory regularly, including after approved changes have been removed.

| Situation | Full review | Changed-only review |
| --- | --- | --- |
| Active exception matches | Waive just that finding | Waive just that finding |
| Expired exception | Block and report expiry | Block even if no SQL changed |
| Active exception unmatched | Block as stale | Count as unverified |

An unverified exception might apply to a file outside the diff. It grants no exemption to a different finding. A full scan of a single file is still a full review of that selected scope.

## Changed files and report formats

With `--base SHA`, Git must have both commits and their common ancestor. The checker compares the merge base with committed HEAD, reads the new blobs, and reviews whole changed files. A rename into scope is an addition. Deletions, uncommitted edits and untracked SQL are excluded. When both `--base SHA` and `--policy FILE` are set, the policy is read from the exact trusted target commit `SHA` (not the merge base, proposed commit or working tree). A new policy must first be committed in the trusted target. A missing, nonregular or oversized base policy fails incomplete. Without `--base`, the supplied working-tree policy is used. Omit `--base` to review local SQL before committing.

```sh
node cli.mjs --dialect postgres --policy review/postgres.json --sarif db/migrations > review.sarif
```

`--json` and `--sarif` are mutually exclusive. SARIF 2.1.0 includes locations, policy fingerprints, accepted external suppressions and blocking `POLICY001` results for stale or expired entries. Preserve the command's exit status when collecting reports. Exit 0 means within policy or a clean skip, 1 means blocked and 2 means incomplete or invalid.

JSON includes the tool `version`, original counts and findings, effective and default levels, `blocking`, `waived`, `policyIssues` and `unverified`. The Action exposes `files`, `findings`, `blocking`, `waived`, `policy-issues`, `unverified` and `failed`. Its first 50 annotations prioritize policy issues and blocking findings. All entries contribute to the gate.

The base-policy behavior is a defense-in-depth measure. It is not a substitute for branch protection, independently reviewed workflows or pinned actions. Never execute arbitrary PR code with privileged credentials.
