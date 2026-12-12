import { parseStatements, rangeVar, stringNode } from './ast.mjs';
import { check } from '../src/check.mjs';
import { requireThat, shape } from './files.mjs';

const validName = s => typeof s === 'string' && s.length > 0 && s.length <= 63 &&
  Buffer.byteLength(s) <= 63 && !/[\p{Cc}\p{Cf}]/u.test(s);
const validCount = n => Number.isSafeInteger(n) && n >= 0;
const key = (schema, name) => JSON.stringify([schema, name]);

export function validateSnapshot(input) {
  shape(input, ['version','defaultSchema','tables'], 'Invalid schema snapshot');
  requireThat(input.version === 1 && validName(input.defaultSchema) &&
    Array.isArray(input.tables) && input.tables.length <= 4096, 'Invalid snapshot version, default schema or table count');
  const tables = new Map();
  for (const table of input.tables) {
    shape(table, ['schema','name','rows','columns','indexes'], 'Invalid table snapshot');
    requireThat(validName(table.schema) && validName(table.name) &&
      (table.rows === null || validCount(table.rows)) &&
      Array.isArray(table.columns) && table.columns.length <= 1600 &&
      Array.isArray(table.indexes) && table.indexes.length <= 256, 'Invalid table metadata');
    const id = key(table.schema, table.name);
    requireThat(!tables.has(id), 'Duplicate table');
    const columns = new Map();
    for (const column of table.columns) {
      shape(column, ['name','nullable','nulls'], 'Invalid column snapshot');
      requireThat(validName(column.name) && typeof column.nullable === 'boolean' &&
        (column.nulls === null || validCount(column.nulls)) &&
        (column.nulls === null || table.rows === null || column.nulls <= table.rows) &&
        (column.nullable || column.nulls === 0 || column.nulls === null) &&
        !columns.has(column.name), 'Invalid or duplicate column');
      columns.set(column.name, { ...column });
    }
    const indexes = new Map();
    for (const index of table.indexes) {
      shape(index, ['name','columns'], 'Invalid index snapshot');
      requireThat(validName(index.name) && Array.isArray(index.columns) && index.columns.length > 0 &&
        index.columns.length <= 32 && index.columns.every(c => columns.has(c)) &&
        !indexes.has(index.name), 'Invalid or duplicate index');
      indexes.set(index.name, [...index.columns]);
    }
    tables.set(id, { rows:table.rows, columns, indexes });
  }
  return { defaultSchema: input.defaultSchema, tables };
}

const supportedAlter = new Set([
  'AT_AddColumn','AT_SetNotNull','AT_DropNotNull','AT_DropColumn','AT_ColumnDefault',
  'AT_AddConstraint','AT_ValidateConstraint','AT_DropConstraint','AT_AlterColumnType',
]);

function resolveTable(state, raw) {
  const name = rangeVar(raw);
  if (!name?.relname || name.catalogname) throw Error('Unsupported relation name');
  const id = key(name.schemaname ?? state.defaultSchema, name.relname);
  return { id, table: state.tables.get(id) };
}

function newColumn(def) {
  requireThat(validName(def?.colname), 'Unsupported column definition');
  const defs = (def.constraints ?? []).map(c => c.Constraint).filter(Boolean);
  const constraints = defs.map(c => c.contype);
  const supplied = def.raw_default ?? defs.find(c => c.contype === 'CONSTR_DEFAULT')?.raw_expr;
  return {
    name: def.colname,
    nullable: !constraints.some(c => c === 'CONSTR_NOTNULL' || c === 'CONSTR_PRIMARY') && !def.is_not_null,
    hasValue: Boolean((supplied && !supplied.A_Const?.isnull) || def.identity || def.generated ||
      constraints.some(c => ['CONSTR_IDENTITY','CONSTR_GENERATED'].includes(c))),
  };
}

// A snapshot is evidence supplied by the caller, not an actual catalog read.
// Only supported transitions are modelled; uncertainty blocks completeness.
export async function contextualReview(sql, snapshot, wrapped = false) {
  const state = validateSnapshot(snapshot);
  const items = await parseStatements(sql);
  const lexical = check(sql, 'postgres', wrapped);
  const context = [];
  const covered = new Set();
  for (const item of items) {
    const { kind, node, line } = item;
    const issue = (rule, level, message) => context.push({ rule, level, line, message });
    const unsupported = () => { throw Error('Line ' + line + ': context cannot model this schema transition'); };
    if (kind === 'CreateStmt') {
      if (node.inhRelations?.length || node.partbound || node.partspec || node.ofTypename) unsupported();
      const { id, table } = resolveTable(state, node.relation);
      if (table) {
        if (!node.if_not_exists) issue('CTX005','error','Table already exists in the supplied snapshot.');
      } else {
        const columns = new Map();
        for (const entry of node.tableElts ?? []) {
          if (entry.Constraint) continue;
          if (!entry.ColumnDef) unsupported();
          const c = newColumn(entry.ColumnDef);
          columns.set(c.name, { name:c.name, nullable:c.nullable, nulls:0 });
        }
        state.tables.set(id,{rows:0,columns,indexes:new Map()});
      }
      covered.add(kind);
    } else if (kind === 'AlterTableStmt') {
      if (node.objtype !== 'OBJECT_TABLE') unsupported();
      const { table } = resolveTable(state,node.relation);
      if (!table) { issue('CTX005','error','Alter target is absent from the supplied snapshot.'); continue; }
      for (const raw of node.cmds ?? []) {
        const cmd = raw.AlterTableCmd;
        if (!cmd || !supportedAlter.has(cmd.subtype)) unsupported();
        if (cmd.subtype === 'AT_AddColumn') {
          const c = newColumn(cmd.def?.ColumnDef);
          if (table.columns.has(c.name)) {
            if (!cmd.missing_ok) issue('CTX005','error','Column already exists in the supplied snapshot.');
            continue;
          }
          if (!c.nullable && !c.hasValue && table.rows !== 0) {
            issue('CTX001', table.rows === null ? 'warning' : 'error',
              'Required column has no supplied default; existing rows may reject the migration.');
          }
          const nulls = table.rows === 0 ? 0 : c.hasValue ? null : table.rows;
          table.columns.set(c.name,{name:c.name,nullable:c.nullable,nulls});
          continue;
        }
        if (['AT_AddConstraint','AT_DropConstraint','AT_ValidateConstraint'].includes(cmd.subtype)) {
          // Constraint expressions and their dependent indexes are not simulated.
          for (const col of table.columns.values()) col.nulls = null;
          table.indexes.clear();
          continue;
        }
        const col = table.columns.get(cmd.name);
        if (!col) {
          if (!cmd.missing_ok) issue('CTX005','error','Alter column target is absent from the supplied snapshot.');
          continue;
        }
        if (cmd.subtype === 'AT_SetNotNull') {
          if (col.nulls === null || col.nulls > 0) {
            issue('CTX002',col.nulls === null ? 'warning' : 'error',
              'Snapshot does not establish zero NULL values before enforcing NOT NULL.');
          }
          col.nullable = false;
        } else if (cmd.subtype === 'AT_DropNotNull') col.nullable = true;
        else if (cmd.subtype === 'AT_DropColumn') {
          for (const [name, columns] of table.indexes) {
            if (columns.includes(cmd.name)) {
              issue('CTX003','warning','A known index depends on the removed column; review affected workloads.');
              table.indexes.delete(name);
            }
          }
          table.columns.delete(cmd.name);
        } else if (cmd.subtype === 'AT_AlterColumnType') {
          col.nulls = null;
          table.indexes.clear();
        }
      }
      covered.add(kind);
    } else if (kind === 'IndexStmt') {
      const { table } = resolveTable(state,node.relation);
      if (!table) { issue('CTX005','error','Index target is absent from the supplied snapshot.'); continue; }
      const cols = (node.indexParams ?? []).map(p => p.IndexElem?.name);
      if (cols.some(c => c && !table.columns.has(c))) {
        issue('CTX005','error','Index references a column absent from the supplied snapshot.');
      }
      if (cols.length && cols.every(Boolean) && !node.whereClause && !node.unique &&
          !node.indexIncludingParams?.length) {
        if ([...table.indexes.values()].some(existing => JSON.stringify(existing) === JSON.stringify(cols))) {
          issue('CTX004','warning','A known index has the same ordered columns; compare definitions before adding another.');
        }
        if (node.idxname) table.indexes.set(node.idxname,cols);
      }
      covered.add(kind);
    } else if (kind === 'DropStmt' && node.removeType === 'OBJECT_INDEX') {
      for (const object of node.objects ?? []) {
        const names = object.List?.items?.map(stringNode);
        if (!names || names.length < 1 || names.length > 2 || names.some(n => !validName(n))) unsupported();
        const schema = names.length === 2 ? names[0] : state.defaultSchema;
        const name = names.at(-1);
        for (const [id, table] of state.tables) if (JSON.parse(id)[0] === schema) table.indexes.delete(name);
      }
      covered.add(kind);
    } else if (kind === 'DropStmt' && node.removeType === 'OBJECT_TABLE' &&
        node.behavior !== 'DROP_CASCADE') {
      for (const object of node.objects ?? []) {
        const names = object.List?.items?.map(stringNode);
        if (!names || names.length < 1 || names.length > 2 || names.some(n => !validName(n))) unsupported();
        state.tables.delete(key(names.length === 2 ? names[0] : state.defaultSchema,names.at(-1)));
      }
      covered.add(kind);
    } else {
      unsupported();
    }
  }
  return { schemaVersion:1, toolVersion:'0.3.0', parserMajor:18,
    statements:items.length, coveredKinds:[...covered].sort(),
    findings:[...lexical.findings,...context], contextFindings:context.length };
}
