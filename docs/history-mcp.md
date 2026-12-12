# Local history and coding agents

## Query history

Use a private directory outside the repository or explicitly ignore it in Git. Capture the same workloads on comparable datasets for meaningful time comparisons. The combined checker and isolated rehearsal emit redacted metrics; SQL Time Machine native output must use --redact --json. Preserve the original gate status separately.

```sh
node /path/to/migration-guard/project/history.mjs record --dir .private-history --commit FULL_COMMIT_SHA --report comparison.json --query customer-total
node /path/to/migration-guard/project/history.mjs list --dir .private-history --query customer-total --json
```

Combined reports record all query labels if --query is omitted. Each immutable commit/label file stores only numeric before/after medians, sample counts, known reason codes, verdict, and recording timestamp. Existing records are never overwritten. Ordering is recording time, not Git ancestry. Labels and numeric evidence may still be sensitive. The tool does not verify provenance, push data to a service, or provide a centralized dashboard.

## MCP stdio

Register a local command in your coding agent, pointing to your reviewed checkout. Only supplied SQL text is analyzed; no filesystem paths or arbitrary commands are accepted as tool inputs. Optional --binary is a trusted executable configured by the operator at startup (not a tool argument). Download the corresponding SQL Time Machine archive and verify SHA-256 before use. Example Claude Code style configuration:

```json
{"mcpServers":{"sql-change-review":{"command":"node","args":["/absolute/path/to/migration-guard/mcp/server.mjs","--binary","/absolute/path/to/sql-time-machine"]}}}
```

Example Codex TOML configuration:

```toml
[mcp_servers.sql-change-review]
command = "node"
args = ["/absolute/path/to/migration-guard/mcp/server.mjs", "--binary", "/absolute/path/to/sql-time-machine"]
```

Without --binary, only check_sql is advertised. The second tool compare_plans accepts arrays of raw saved EXPLAIN JSON strings, never executes SQL and uses temporary owner-only files with cleanup. It refuses exact duplicate strings, which does not establish independent captures. Input is bounded at 4 MiB per newline-delimited message, SQL at 256 KiB and 8 samples per side. The local server supports handshake-era MCP revisions 2024-11-05 through 2025-11-25, not the modern stateless lifecycle. Transport is stdio only. CI exercises initialization, discovery, tool calls and the actual native engine; individual agent clients have not been independently certified. Do not send sensitive SQL or plan text to an agent/provider unless authorized.
