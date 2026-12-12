# Migration review rules

Each finding describes a pattern worth investigating in a deployment plan. The checker has no catalog, row counts, server version or knowledge of application rollout order. Levels below are the defaults.

## Shared checks

| ID | Level | What to review |
| --- | --- | --- |
| DDL001 | Error | Table and column removal, schema or database drops, truncation and selected destructive storage operations. Confirm the last reader has been retired and test recovery. |
| DDL002 | Warning | Dropping an index, key or constraint. Compare query plans and check which integrity guarantee disappears. |
| DDL003 | Warning | Renaming or changing an object. Check old application versions and the time spent waiting for a metadata lock. A MySQL `CHANGE` can keep the original name. |
| DDL004 | Warning | Adding a required column without a usable default, including a simple `DEFAULT NULL`. Also checks selected MySQL `MODIFY ... NOT NULL` forms. Plan the backfill and check for nulls before enforcing the constraint. |
| DML001 | Error | An `UPDATE` or `DELETE` has no `WHERE` in its own query block. Confirm the expected row count and batch boundaries. |
| SQL002 | Error | Unclassified statement kind. Classify and review before deployment. |
| PG008 | Warning | Nonconcurrent REINDEX, VACUUM FULL, CLUSTER or nonconcurrent materialized view refresh can block access. Rehearse lock duration. |
| SQL001 | Warning | Opaque commands, unfamiliar DDL or unsupported query shapes. Read the statement and any called routine before deciding on the change. |

### Why separate query blocks matter

```sql
WITH moved AS (
  DELETE FROM events RETURNING *
)
INSERT INTO archive SELECT * FROM moved WHERE created_at < DATE '2020-01-01';
```

The filter limits inserts into the archive. The delete still touches every row. DML001 points to line 2. The checker handles ordinary CTE bodies, optional column lists and materialization hints separately. A subquery's filter does not count toward the enclosing write.

The check only looks for the presence of a clause. A predicate such as `WHERE TRUE` can pass. MySQL writes with only `LIMIT` or a join condition still warrant review. SQL embedded in stored routines, dynamic queries or client scripts is outside this analysis.

## PostgreSQL

| ID | Level | What to review |
| --- | --- | --- |
| PG001 | Warning | Creating an index without `CONCURRENTLY` may block writers. Check whether the target already serves traffic. |
| PG002 | Error | A concurrent index operation or selected database, system or schema reindex runs inside a tracked transaction. Check the migration runner's wrapper too. |
| PG003 | Warning | A type conversion may rewrite data. Rehearse the cast on representative rows and measure lock time. |
| PG004 | Warning | `SET NOT NULL` may scan existing rows. Check if a validated constraint already proves the condition. |
| PG005 | Warning | Adding checks or foreign keys may validate existing data immediately. Consider staged validation where supported. |
| PG006 | Warning | A primary key or unique constraint can build an index under a lock. Review whether an existing index can be attached. |
| PG007 | Warning | An added serial or identity column or selected volatile defaults may require per-row work. Consider adding a nullable column, setting the default for new writes and backfilling separately. |

PG007 recognizes common calls such as `nextval()`, `gen_random_uuid()`, `random()` and `clock_timestamp()`, even inside grouped expressions. It treats `now()` differently from `clock_timestamp()`. Changing only the default for future writes does not trigger PG007. The name list in [check.mjs](../src/check.mjs) cannot establish volatility for user functions or resolve overloaded or quoted names.

## MySQL

| ID | Level | What to review |
| --- | --- | --- |
| MY001 | Error | Explicit `ALGORITHM=COPY`. Budget for rebuilding storage and blocking writes. |
| MY002 | Warning | `LOCK=SHARED` or `LOCK=EXCLUSIVE`. Check which concurrent operations must wait. |
| MY003 | Warning | No recognized algorithm for a table alteration or standalone index operation. Confirm engine support and measure the actual plan. Rename-only table changes have their own advisory. |
| MY004 | Error | DDL within a tracked transaction can commit earlier work. Temporary table creation and removal are exempt from this particular check. |
| MY005 | Warning | Partition changes such as exchange, reorganization or removal of partitioning can change placement and availability. Destructive partition drops and truncations trigger DDL001 instead. |

An explicit algorithm is a deployment choice. The server may reject it. Even an online operation can wait for metadata locks. The checker does not simulate engine capabilities, session settings or implicit commits outside the recognized DDL families.

## Input and identity boundaries

- Scan one forward SQL file at a time. Transaction tracking starts fresh per file. A configured outer wrapper applies to the entire file.
- Use default dialect quoting. The lexer recognizes PostgreSQL dollar quotes, escape strings and nested block comments, plus MySQL backticks and hash comments. Client commands, executable MySQL comments, unmatched delimiters and NUL bytes stop review.
- A statement is limited to 50,000 tokens including grouped expressions and 128 levels of parentheses. These limits protect the analyzer. Passing the lexer does not prove valid SQL.
- The optional statement identifier receives the exact text from the first token through the semicolon, with line endings normalized to LF. Without a final semicolon, trailing whitespace is trimmed. Leading whitespace and comments are excluded. Internal comments, quoted names, literals and spacing can change the identity. Multiple findings from one statement share that statement's anchor.

### v0.3 candidate limits

The tokenizer preserves nested expressions, but this is not a full AST or server parser. Trivial `WHERE TRUE` and `WHERE 1=1` predicates are blocked; other tautologies, arbitrary expressions, function side effects and runtime-generated SQL are not proven safe. Unsupported session settings and explicit `set_config` calls are rejected as incomplete, rather than assuming lexer modes. Use the supported default SQL modes; settings applied outside the input cannot be inferred. No database is connected to by the checker.

MySQL multi-assignment `SET` commands are also rejected; a supported first setting must not conceal a later parser-mode change. Quoted direct PostgreSQL `"set_config"` calls require manual review, as do unquoted calls. These checks are deliberately conservative and cannot prove that a called routine leaves session settings unchanged.
