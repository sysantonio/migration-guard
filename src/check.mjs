import { statements } from './lexer.mjs';

export const ruleIds = Object.freeze([
  'DDL001', 'DDL002', 'DDL003', 'DDL004', 'DML001',
  'PG001', 'PG002', 'PG003', 'PG004', 'PG005', 'PG006', 'PG007',
  'MY001', 'MY002', 'MY003', 'MY004', 'MY005', 'SQL001', 'SQL002', 'PG008',
]);

const opaque = new Set(['DO', 'CALL', 'PREPARE', 'EXECUTE', 'COPY', 'LOAD', 'MERGE', 'LOCK', 'REPLACE']);
const volatile = new Set([
  'NEXTVAL', 'GEN_RANDOM_UUID', 'UUID_GENERATE_V4', 'UUIDV4', 'UUIDV7',
  'RANDOM', 'CLOCK_TIMESTAMP', 'TIMEOFDAY', 'GEN_RANDOM_BYTES',
]);
const rename = 'Renaming can break active readers and requires a metadata lock. Coordinate both application versions and bound lock waits.';
const manual = 'Review this operation manually. Its execution, locking or data impact is outside the supported checks.';
const words = tokens => tokens.map(t => t.text);
const sessionSettings = new Set([
  'LOCK_TIMEOUT', 'STATEMENT_TIMEOUT', 'IDLE_IN_TRANSACTION_SESSION_TIMEOUT',
  'SEARCH_PATH', 'TIMEZONE', 'TIME', 'LOCK_WAIT_TIMEOUT', 'INNODB_LOCK_WAIT_TIMEOUT',
]);
const knownHeads = new Set([
  'BEGIN', 'START', 'COMMIT', 'END', 'ABORT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE',
  'CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'RENAME',
  'WITH', 'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'VALUES', 'TABLE',
  'REINDEX', 'VACUUM', 'ANALYZE', 'CLUSTER', 'REFRESH',
  'SET', 'RESET', ...opaque,
]);

// We do not emulate server/session lexer modes. Reject explicit switches before
// interpreting subsequent text, even when a policy would otherwise waive a rule.
function checkSession(tokens, pg) {
  function hasSetConfig(list) {
    return list.some((t, i) => ((t.text === 'SET_CONFIG' || t.sessionFunction) && list[i + 1]?.children) ||
      (t.children && hasSetConfig(t.children)));
  }
  const a = words(tokens);
  if (a[0] === 'SET' || a[0] === 'RESET') {
    const pos = ['LOCAL', 'SESSION'].includes(a[1]) ? 2 : 1;
    if ((!pg && a.includes(',')) || !sessionSettings.has(a[pos]) ||
      (a[pos] === 'TIME' && a[pos + 1] !== 'ZONE')) {
      throw Error('Line ' + tokens[0].line + ': unsupported session setting; review with the real dialect parser');
    }
  }
  if (hasSetConfig(tokens)) {
    throw Error('Line ' + tokens[0].line + ': dynamic session settings require manual review');
  }
}

// Recognize only trivial always-true predicates, not arbitrary SQL expressions.
function alwaysTrue(tokens) {
  while (tokens.length === 1 && tokens[0].children) tokens = tokens[0].children;
  const a = words(tokens);
  return a.length === 1 && a[0] === 'TRUE' ||
    a.length === 3 && a[0] === '1' && a[1] === '=' && a[2] === '1';
}


function hasVolatileCall(tokens) {
  return tokens.some(({ text, children }, i) =>
    (volatile.has(text) && tokens[i + 1]?.children) || (children && hasVolatileCall(children)));
}

function onlineOptions(tokens, issue) {
  let algorithm;
  for (let i = 0; i < tokens.length; i++) {
    const { text, line } = tokens[i];
    const value = tokens[i + (tokens[i + 1]?.text === '=' ? 2 : 1)]?.text;
    if (text === 'ALGORITHM') {
      algorithm = value;
      if (value === 'COPY') issue('MY001', 'error',
        'COPY rebuilds the table and blocks writes. Budget for a maintenance window.', line);
    }
    if (text === 'LOCK' && ['SHARED', 'EXCLUSIVE'].includes(value)) {
      issue('MY002', 'warning', 'The requested lock restricts concurrent writes. Verify the deployment window.', line);
    }
  }
  if (!['INSTANT', 'INPLACE', 'COPY'].includes(algorithm)) {
    issue('MY003', 'warning', 'The server can choose a copying algorithm. Test an explicit supported algorithm for this engine and version.');
  }
}

function inspectAdd(clause, pg, flag) {
  const a = words(clause);
  const sql = a.join(' ');
  let name = 1;
  if (a[name] === 'COLUMN') name++;
  if (a[name] === 'IF') name += 3;
  if (a[name] === '()' || a.includes('EXCLUDE')) {
    flag('SQL001', 'warning', manual);
    return;
  }
  const column = !['CONSTRAINT', 'UNIQUE', 'PRIMARY', 'FOREIGN', 'CHECK', 'INDEX', 'KEY', 'PARTITION'].includes(a[name]);
  const serial = pg && ['SERIAL', 'BIGSERIAL', 'SMALLSERIAL', 'SERIAL2', 'SERIAL4', 'SERIAL8'].includes(a[name + 1]);
  const generated = a.includes('GENERATED') || a.includes('IDENTITY') || a.includes('AUTO_INCREMENT');
  const at = a.indexOf('DEFAULT');
  let value = clause[at + 1];
  while (value?.children?.length === 1) value = value.children[0];
  if (column && /\b(?:NOT NULL|PRIMARY KEY)\b/.test(sql) && !generated && !serial &&
      (at < 0 || value?.text === 'NULL')) {
    flag('DDL004', 'warning', 'A required column lacks a usable default. Backfill existing rows before enforcing it.');
  }
  if (!pg) return;
  if (serial || a.includes('IDENTITY') || (at >= 0 && hasVolatileCall(clause.slice(at + 1)))) {
    flag('PG007', 'warning', 'A per-row default or identity can rewrite existing rows under a lock. Stage the column and backfill in batches.');
  }
  if (generated && a.includes('STORED')) flag('SQL001', 'warning', manual);
  if (/\b(?:UNIQUE|PRIMARY KEY)\b/.test(sql) && !/\b(?:UNIQUE|PRIMARY KEY) USING INDEX\b/.test(sql)) {
    flag('PG006', 'warning', 'The constraint may build an index under a table lock. Consider attaching a compatible existing index.');
  }
  if (/\b(?:FOREIGN KEY|CHECK|REFERENCES)\b/.test(sql) && !/\bNOT VALID\b/.test(sql)) {
    flag('PG005', 'warning', 'Check the cost of validating existing rows. Consider NOT VALID and later validation where supported.');
  }
}

function inspectAlter(tokens, pg, issue) {
  // Skip optional IF EXISTS, ONLY, and one schema-qualified table name.
  const t = words(tokens);
  let pos = 2;
  if (t[pos] === 'IF' && t[pos + 1] === 'EXISTS') pos += 2;
  if (t[pos] === 'ONLY') pos++;
  pos++;
  while (t[pos] === '.') pos += 2;
  if (t[pos] === '*') pos++;
  if (pos >= tokens.length) throw Error('Incomplete ALTER TABLE on line ' + tokens[0].line);

  const clauses = [[]];
  for (const token of tokens.slice(pos)) {
    if (token.text === ',') clauses.push([]);
    else clauses.at(-1).push(token);
  }
  let partitionList = false;
  for (const clause of clauses) {
    if (!clause.length) throw Error('Empty ALTER TABLE clause on line ' + tokens[0].line);
    const a = words(clause);
    const [head, second] = a;
    const sql = a.join(' ');
    const flag = (id, level, message) => issue(id, level, message, clause[0].line);
    // Partition names after a comma are not additional ALTER actions.
    if (partitionList && (a.length === 1 || second === 'INTO')) continue;
    partitionList = !pg && second === 'PARTITION';

    if (!pg && (partitionList || head === 'PARTITION' || second === 'PARTITIONING')) {
      if (head === 'TRUNCATE' || head === 'DROP') {
        flag('DDL001', 'error', 'Removing partition data is destructive. Verify retention and recovery first.');
      } else {
        flag('MY005', 'warning', 'Changing partitions can move rows, rebuild storage or swap data. Check pruning, placement and metadata locks.');
      }
    } else if (head === 'DROP') {
      if (/^(CONSTRAINT|INDEX|KEY|PRIMARY|FOREIGN|CHECK)$/.test(second)) {
        flag('DDL002', 'warning', 'Removing an index or constraint can change query plans or data integrity.');
      } else if (!pg || second === 'COLUMN' || a.length === 2 || second === 'IF' || ['CASCADE', 'RESTRICT'].includes(a[2])) {
        flag('DDL001', 'error', 'Destructive table change. Retire readers and verify recovery before removing data.');
      } else flag('SQL001', 'warning', manual);
    } else if (head === 'RENAME' || head === 'CHANGE') {
      flag('DDL003', 'warning', rename);
    } else if (head === 'ADD') {
      inspectAdd(clause, pg, flag);
    } else if (pg && /^ALTER (?:COLUMN )?\S+ (?:SET DATA )?TYPE /.test(sql)) {
      flag('PG003', 'warning', 'Type conversion may rewrite the table. Test the cast and lock duration on a copy.');
    } else if (pg && head === 'ALTER' && / SET NOT NULL$/.test(sql)) {
      flag('PG004', 'warning', 'Check whether a validated constraint proves non-nullability before enforcing it.');
    } else if (!pg && head === 'MODIFY') {
      if (sql.includes('NOT NULL') && !a.includes('DEFAULT') && !a.includes('AUTO_INCREMENT')) {
        flag('DDL004', 'warning', 'Verify existing values and backfill NULLs before requiring this column.');
      }
    } else if (!pg && head === 'DISCARD' && second === 'TABLESPACE') {
      flag('DDL001', 'error', 'Discarding a tablespace removes table data. Verify the recovery plan.');
    } else if (!(pg && head === 'VALIDATE' && second === 'CONSTRAINT') &&
               !(!pg && (head === 'LOCK' || head === 'ALGORITHM')) &&
               !(head === 'ALTER' && / (?:SET DEFAULT|DROP DEFAULT|DROP NOT NULL)\b/.test(sql))) {
      flag('SQL001', 'warning', manual);
    }
  }
  if (!pg && !clauses.every(c => c[0].text === 'RENAME')) onlineOptions(tokens.slice(pos), issue);
}

// Each CTE body and its outer operation have separate WHERE scopes.
function inspectWrite(tokens, issue) {
  let pos = 0;
  if (tokens[0]?.text === 'WITH') {
    pos = tokens[1]?.text === 'RECURSIVE' ? 2 : 1;
    while (pos < tokens.length) {
      pos++; // CTE name
      if (tokens[pos]?.children) pos++; // Optional column names
      if (tokens[pos++]?.text !== 'AS') return issue('SQL001', 'warning', manual);
      if (tokens[pos]?.text === 'NOT') pos++;
      if (tokens[pos]?.text === 'MATERIALIZED') pos++;
      const body = tokens[pos++]?.children;
      if (!body?.length) return issue('SQL001', 'warning', manual);
      inspectWrite(body, issue);
      if (tokens[pos]?.text !== ',') break;
      pos++;
    }
  }
  const op = tokens[pos];
  if (op?.text === 'UPDATE' || op?.text === 'DELETE') {
    const tail = tokens.slice(pos);
    const where = tail.findIndex(t => t.text === 'WHERE');
    if (where < 0) {
      issue('DML001', 'error', 'No outer WHERE clause. Verify the affected row set and plan bounded batches.', op.line);
    } else {
      const predicate = tail.slice(where + 1);
      const stop = predicate.findIndex(t => ['RETURNING', 'ORDER', 'LIMIT'].includes(t.text));
      if (alwaysTrue(stop < 0 ? predicate : predicate.slice(0, stop))) {
        issue('DML001', 'error', 'The outer WHERE is always true. Verify the affected row set and plan bounded batches.', op.line);
      }
    }
  } else if (!['SELECT', 'INSERT', 'VALUES', 'TABLE'].includes(op?.text)) {
    issue('SQL001', 'warning', manual, op?.line);
  }
}

export function check(sql, dialect, wrapped = false, identify) {
  const pg = dialect === 'postgres';
  let transaction = false, count = 0;
  const findings = [];
  sql = sql.replace(/\r\n?/g, '\n');
  for (const { tokens, start, end } of statements(sql, dialect)) {
    count++;
    checkSession(tokens, pg);
    const a = words(tokens);
    const [head, second, third] = a;
    const before = findings.length;
    let anchor;
    function issue(rule, level, message, line = tokens[0].line) {
      const finding = { line, level, rule, message };
      if (identify) {
        if (findings.length === before) anchor = identify(sql.slice(start, end));
        finding.anchor = anchor;
      }
      findings.push(finding);
    }

    if (head === 'BEGIN' || (head === 'START' && second === 'TRANSACTION')) transaction = true;
    if (['COMMIT', 'END', 'ABORT', 'ROLLBACK'].includes(head) && !a.includes('TO')) {
      transaction = a.includes('CHAIN') && !a.includes('NO');
    }
    const indexAt = ['UNIQUE', 'SPATIAL', 'FULLTEXT'].includes(second) ? 2 : 1;
    const createIndex = head === 'CREATE' && a[indexAt] === 'INDEX';
    const dropIndex = head === 'DROP' && second === 'INDEX';
    const destructive = head === 'TRUNCATE' || (head === 'DROP' &&
      ['TABLE','DATABASE','SCHEMA','TEMPORARY','MATERIALIZED','OWNED','TABLESPACE'].includes(second));
    const alterTable = head === 'ALTER' && second === 'TABLE';
    const renaming = head === 'RENAME' || (head === 'ALTER' && !alterTable && a.includes('RENAME'));

    if (destructive) {
      issue('DDL001', 'error', 'Destructive operation. Verify retention, dependent applications and recovery before deployment.');
    }
    if (dropIndex) issue('DDL002', 'warning', 'Removing an index may change query plans. Compare representative plans before deploying.');
    if (renaming) issue('DDL003', 'warning', rename);
    if (alterTable) inspectAlter(tokens, pg, issue);
    if (['WITH', 'DELETE', 'UPDATE'].includes(head)) inspectWrite(tokens, issue);

    if (pg && createIndex && a[indexAt + 1] !== 'CONCURRENTLY') {
      issue('PG001', 'warning', 'Building an index can block writes. Consider a concurrent build outside a transaction for an existing table.');
    }
    const reindexOptions = tokens[1]?.children ?? [];
    const concurrent = reindexOptions.some((token, i) => token.text === 'CONCURRENTLY' &&
      !['FALSE', 'OFF', '0'].includes(reindexOptions[i + 1]?.text));
    if (pg && (transaction || wrapped) && (
      (createIndex && a[indexAt + 1] === 'CONCURRENTLY') ||
      (dropIndex && third === 'CONCURRENTLY') ||
      (head === 'REINDEX' && (concurrent || a.includes('CONCURRENTLY') ||
        ['DATABASE', 'SYSTEM', 'SCHEMA'].includes(tokens[1]?.children ? third : second)))
    )) issue('PG002', 'error', 'Run this index operation outside a transaction block.');

    if (pg && head === 'REINDEX' && !concurrent && !a.includes('CONCURRENTLY')) {
      issue('PG008', 'warning', 'Nonconcurrent reindexing may block writes and index readers. Rehearse the lock window.');
    }
    const fullVacuum = head === 'VACUUM' && (a.includes('FULL') ||
      reindexOptions.some((t, i) => t.text === 'FULL' && !['FALSE', 'OFF', '0'].includes(reindexOptions[i + 1]?.text)));
    if (pg && (fullVacuum || head === 'CLUSTER' ||
      (head === 'REFRESH' && second === 'MATERIALIZED' && !a.includes('CONCURRENTLY')))) {
      issue('PG008', 'warning', 'This maintenance operation can take an exclusive lock or rewrite data. Rehearse on a copy.');
    }
    if (pg && head === 'SELECT' && a.includes('INTO')) issue('SQL001', 'warning', manual);
    if (!knownHeads.has(head)) {
      issue('SQL002', 'error', 'Unsupported statement kind. A passing result requires manual classification and review.');
    }

    if (!pg && (createIndex || dropIndex)) onlineOptions(tokens, issue);
    const temporary = ['CREATE', 'DROP'].includes(head) && second === 'TEMPORARY' && third === 'TABLE';
    const ddl = ['ALTER', 'CREATE', 'DROP', 'TRUNCATE', 'RENAME'].includes(head);
    if (!pg && ddl && !temporary && (transaction || wrapped)) {
      issue('MY004', 'error', 'This DDL can implicitly commit the current transaction. Separate schema and data steps.');
      transaction = false;
    }
    const createTable = head === 'CREATE' && (second === 'TABLE' ||
      (['TEMP', 'TEMPORARY', 'UNLOGGED'].includes(second) && third === 'TABLE'));
    if (opaque.has(head) || (ddl && !destructive && !renaming && !alterTable &&
        !createTable && !createIndex && !dropIndex)) {
      issue('SQL001', 'warning', manual);
    }
  }
  return { statements: count, findings };
}
