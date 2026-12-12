import { parse } from 'libpg-query';
import { statements } from '../src/lexer.mjs';

export const MAX_SQL_BYTES = 256 * 1024;

// Parse each lexer-delimited statement separately, then require exactly one
// native AST statement. Disagreement is incomplete, not permission to execute.
export async function parseStatements(sql) {
  if (typeof sql !== 'string' || Buffer.byteLength(sql) > MAX_SQL_BYTES) {
    throw Error('SQL exceeds 256 KiB');
  }
  sql = sql.replace(/\r\n?/g, '\n');
  const result = [];
  for (const piece of statements(sql, 'postgres')) {
    if (result.length >= 128) throw Error('SQL exceeds 128 statements');
    const line = piece.tokens[0].line;
    const source = sql.slice(piece.start, piece.end);
    let parsed;
    try {
      parsed = await parse(source);
    } catch {
      throw Error('Line ' + line + ': PostgreSQL grammar rejected statement');
    }
    const entries = Object.entries(parsed?.stmts?.[0]?.stmt ?? {});
    if (parsed.stmts?.length !== 1 || entries.length !== 1 ||
        Math.floor(parsed.version / 10000) !== 18) {
      throw Error('Line ' + line + ': parser/version or statement boundary disagreement');
    }
    const [[kind, node]] = entries;
    result.push({ kind, node, source, line });
  }
  if (!result.length) throw Error('No SQL statements');
  return result;
}

export function stringNode(node) {
  return node?.String?.sval;
}

export function rangeVar(raw) {
  return raw?.RangeVar ?? raw;
}

export function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
  } else {
    for (const [key, value] of Object.entries(node)) {
      visit(key, value);
      walk(value, visit);
    }
  }
}

export function readOnly(item) {
  if (item.kind !== 'SelectStmt') return false;
  let allowed = !item.node.intoClause && !item.node.lockingClause?.length;
  walk(item.node, (key, value) => {
    if (['InsertStmt','UpdateStmt','DeleteStmt','MergeStmt','IntoClause'].includes(key) ||
        key === 'intoClause' || (key === 'lockingClause' && value?.length)) allowed = false;
  });
  return allowed;
}
