// Retain only unquoted keywords, punctuation and line numbers at statement level.
// Quoted identifiers, literals and parenthesized expressions never become keywords.
export function* statements(sql, dialect) {
  if (!['postgres', 'mysql'].includes(dialect)) throw Error('Unknown dialect');
  const pg = dialect === 'postgres';
  const word = /[\p{L}\p{N}_$]+/uy;
  const dollar = /\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/y;
  const whitespace = /\s+/uy;
  sql = sql.replace(/\r\n?/g, '\n');
  if (sql.includes('\0')) throw Error('NUL byte in migration');
  let i = 0, line = 1, depth = 0, tokens = [];
  const fail = message => { throw Error('Line ' + line + ': ' + message); };
  function skip(end) {
    for (; i < end; i++) if (sql[i] === '\n') line++;
  }
  function add(text) {
    if (depth) return;
    if (tokens.length >= 50000) fail('Statement exceeds 50,000 top-level tokens');
    tokens.push({ text, line });
  }
  function quote(char, escapes) {
    add(char === "'" ? '<value>' : '<name>');
    let j = i + 1;
    for (; j < sql.length; j++) {
      if (escapes && sql[j] === '\\') j++;
      else if (sql[j] === char) {
        if (sql[j + 1] === char) j++;
        else return skip(j + 1);
      }
    }
    fail('Unclosed quoted token');
  }
  while (i < sql.length) {
    const ch = sql[i], pair = sql.slice(i, i + 2);
    whitespace.lastIndex = i;
    if (whitespace.test(sql)) { skip(whitespace.lastIndex); continue; }
    if ((pair === '--' && (pg || /\s/.test(sql[i + 2] ?? ' '))) || (!pg && ch === '#')) {
      const eol = sql.indexOf('\n', i);
      skip(eol < 0 ? sql.length : eol);
      continue;
    }
    if (pair === '/*') {
      if (!pg && sql[i + 2] === '!') fail('MySQL executable comment requires manual review');
      let nesting = 1, j = i + 2;
      while (j < sql.length && nesting) {
        if (sql.startsWith('*/', j)) { nesting--; j += 2; }
        else if (pg && sql.startsWith('/*', j)) { nesting++; j += 2; }
        else j++;
      }
      if (nesting) fail('Unclosed block comment');
      skip(j);
      continue;
    }
    if (pg && (ch === 'E' || ch === 'e') && sql[i + 1] === "'") {
      i++; quote("'", true); continue;
    }
    if (ch === "'" || ch === '"' || (!pg && ch === '`')) {
      quote(ch, !pg && ch !== '`'); continue;
    }
    if (pg && ch === '$') {
      dollar.lastIndex = i;
      const tag = dollar.exec(sql)?.[0];
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        if (end < 0) fail('Unclosed dollar quote');
        add('<value>');
        skip(end + tag.length);
        continue;
      }
    }
    if (ch === '(') { add('()'); depth++; i++; continue; }
    if (ch === ')') {
      if (!depth) fail('Unexpected closing parenthesis');
      depth--; i++; continue;
    }
    if (ch === ';') {
      if (depth) fail('Semicolon inside expression');
      if (tokens.length) yield tokens;
      tokens = []; i++; continue;
    }
    word.lastIndex = i;
    const match = word.exec(sql);
    if (match) {
      const upper = match[0].toUpperCase();
      if (!tokens.length && upper === 'DELIMITER') fail('DELIMITER is not supported');
      add(upper);
      i = word.lastIndex;
    } else {
      if (ch === '\\') fail('Client commands require manual review');
      add(ch);
      i++;
    }
  }
  if (depth) fail('Unclosed parentheses');
  if (tokens.length) yield tokens;
}
