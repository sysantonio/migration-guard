import { statements } from './lexer.mjs';

const ddl = new Set(['ALTER', 'CREATE', 'DROP', 'TRUNCATE', 'RENAME']);
const review = new Set(['DO', 'CALL', 'PREPARE', 'EXECUTE', 'COPY', 'LOAD']);
const definition = /^(?:ADD|ALTER|DROP|RENAME|CHANGE|MODIFY|VALIDATE|ALGORITHM|LOCK|TRUNCATE)$/;

function inspectAlter(tokens, pg, issue) {
  // Skip optional IF EXISTS, ONLY, and one schema-qualified table name.
  const t = tokens.map(v => v.text);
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
  let algorithm;
  for (const clause of clauses) {
    if (!clause.length) throw Error('Empty ALTER TABLE clause on line ' + tokens[0].line);
    const a = clause.map(v => v.text);
    const [head, second] = a;
    const words = a.join(' ');
    const flag = (id, level, message) => issue(id, level, message, clause[0].line);
    if (!definition.test(head)) {
      flag('SQL001', 'warning', 'Unrecognized table alteration. Review its lock and data impact.');
    }
    if (head === 'TRUNCATE' && second === 'PARTITION') {
      flag('DDL001', 'error', 'Truncating a partition removes its data. Verify retention and recovery first.');
    }
    if (head === 'DROP') {
      if (/^(CONSTRAINT|INDEX|KEY|PRIMARY|FOREIGN|CHECK)$/.test(second)) {
        flag('DDL002', 'warning', 'Removing an index or constraint can change query plans or data integrity.');
      } else {
        flag('DDL001', 'error', 'Destructive table change. Retire readers and verify recovery before removing data.');
      }
    }
    if (head === 'RENAME' || head === 'CHANGE') {
      flag('DDL003', 'warning', 'Check old and new application versions can both use the changed name.');
    }
    if (head === 'ADD' && /\bNOT NULL\b/.test(words) && !a.includes('DEFAULT') &&
        !a.includes('GENERATED') && !a.includes('IDENTITY')) {
      flag('DDL004', 'warning', 'A required column has no default. Plan a backfill for existing rows.');
    }
    if (pg) {
      if (head === 'ADD' && /\b(?:UNIQUE|PRIMARY KEY)\b/.test(words) &&
          !/\b(?:UNIQUE|PRIMARY KEY) USING INDEX\b/.test(words)) {
        flag('PG006', 'warning', 'The constraint may build an index under a table lock. Check whether attaching a compatible existing index is possible.');
      }
      if (head === 'ALTER' && /^ALTER (?:COLUMN )?\S+ (?:SET DATA )?TYPE /.test(words)) {
        flag('PG003', 'warning', 'Type conversion may rewrite the table. Test the cast and lock duration on a copy.');
      }
      if (head === 'ALTER' && / SET NOT NULL$/.test(words)) {
        flag('PG004', 'warning', 'Check whether a validated constraint proves non-nullability before enforcing it.');
      }
      if (head === 'ADD' && /\b(?:FOREIGN KEY|CHECK|REFERENCES)\b/.test(words) && !/\bNOT VALID\b/.test(words)) {
        flag('PG005', 'warning', 'Check the cost of validating existing rows. Consider NOT VALID and a later VALIDATE CONSTRAINT where supported.');
      }
    } else {
      const option = second === '=' ? a[2] : second;
      if (head === 'ALGORITHM') {
        algorithm = option;
        if (option === 'COPY') flag('MY001', 'error', 'COPY rebuilds the table and blocks writes. Budget for a maintenance window.');
      }
      if (head === 'LOCK' && ['SHARED', 'EXCLUSIVE'].includes(option)) {
        flag('MY002', 'warning', 'The requested lock restricts concurrent writes. Verify the deployment window.');
      }
    }
  }
  if (!pg && !['INSTANT', 'INPLACE', 'COPY'].includes(algorithm)) {
    issue('MY003', 'warning', 'The server can choose a copying algorithm. Test an explicit supported algorithm for this engine and version.');
  }
}

export function check(sql, dialect, wrapped = false) {
  const pg = dialect === 'postgres';
  let transaction = false, count = 0;
  const findings = [];
  for (const tokens of statements(sql, dialect)) {
    count++;
    const words = tokens.map(t => t.text);
    const [head, second, third] = words;
    function issue(rule, level, message, line = tokens[0].line) {
      findings.push({ line, level, rule, message });
    }
    if (head === 'BEGIN' || (head === 'START' && second === 'TRANSACTION')) transaction = true;
    if (['COMMIT', 'END', 'ABORT', 'ROLLBACK'].includes(head) && !words.includes('TO')) {
      transaction = words.includes('CHAIN') && !words.includes('NO');
    }
    if (head === 'TRUNCATE' || (head === 'DROP' && ['TABLE','DATABASE','SCHEMA','TEMPORARY','MATERIALIZED'].includes(second))) {
      issue('DDL001', 'error', 'Destructive operation. Verify retention, dependent applications and recovery before deployment.');
    }
    if (head === 'DROP' && second === 'INDEX') {
      issue('DDL002', 'warning', 'Removing an index may change query plans. Compare representative plans before deploying.');
    }
    if (head === 'ALTER' && second === 'TABLE') inspectAlter(tokens, pg, issue);
    const statement = head === 'WITH' ? words.find(word => ['SELECT','UPDATE','DELETE','INSERT','MERGE'].includes(word)) : head;
    if ((statement === 'DELETE' || statement === 'UPDATE') && !words.includes('WHERE')) {
      issue('DML001', 'error', 'No outer WHERE clause. Verify the affected row set and plan bounded batches.');
    }
    const indexAt = second === 'UNIQUE' ? 2 : 1;
    if (pg && head === 'CREATE' && words[indexAt] === 'INDEX' && words[indexAt + 1] !== 'CONCURRENTLY') {
      issue('PG001', 'warning', 'Building an index can block writes. Consider a concurrent build outside a transaction for an existing table.');
    }
    if (pg && (transaction || wrapped) && (
      (head === 'CREATE' && words[indexAt] === 'INDEX' && words[indexAt + 1] === 'CONCURRENTLY') ||
      (head === 'DROP' && second === 'INDEX' && third === 'CONCURRENTLY') ||
      (head === 'REINDEX' && (words.includes('CONCURRENTLY') ||
        words.some(w => ['DATABASE','SYSTEM','SCHEMA'].includes(w))))
    )) issue('PG002', 'error', 'Run this index operation outside a transaction block.');
    if (!pg && ddl.has(head) && ['DATABASE','TABLE','INDEX','UNIQUE','VIEW','SCHEMA'].includes(second) && (transaction || wrapped)) {
      issue('MY004', 'error', 'This DDL can implicitly commit the current transaction. Separate schema and data steps.');
      transaction = false;
    }
    if (review.has(head) || head === 'WITH' ||
        ((head === 'CREATE' || head === 'ALTER') && words.some(x => ['FUNCTION','PROCEDURE','TRIGGER'].includes(x)))) {
      issue('SQL001', 'warning', 'Review this statement manually. Procedural, external or nested operations are outside the checker.');
    }
  }
  return { statements: count, findings };
}
