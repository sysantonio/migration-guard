// Keep parenthesized groups as separate token lists so inner clauses cannot
// change the interpretation of outer statements.
// Quoted identifiers, literals and parenthesized expressions never become keywords.
export function* statements(sql, dialect) {
  if (!['postgres', 'mysql'].includes(dialect)) throw Error('Unknown dialect');
  const pg = dialect === 'postgres';
  const word = /[\p{L}\p{N}_$]+/uy;
  const dollar = /\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/uy;
  const whitespace = /\s+/uy;
  if (sql.includes('\0')) throw Error('NUL byte in migration');
  let i = 0, line = 1, start = 0, size = 0, tokens = [];
  const parents = [];
  const fail = message => { throw Error('Line ' + line + ': ' + message); };
  function skip(end) {
    for (; i < end; i++) if (sql[i] === '\n') line++;
  }
  function add(text, children) {
    if (size === 0) start = i;
    if (++size > 50000) fail('Statement exceeds 50,000 tokens');
    tokens.push({ text, line, children });
  }
  function complete(end) {
    const result = { tokens, start, end };
    tokens = [];
    size = 0;
    return result;
  }
  function quote(char, escapes, prefix = 0) {
    add(char === "'" ? '<value>' : '<name>');
    let j = i + 1 + prefix;
    for (; j < sql.length; j++) {
      if (escapes && sql[j] === '\\') j++;
      else if (sql[j] === char) {
        if (sql[j + 1] === char) j++;
        else {
          // Quoted names must never become SQL keywords. Preserve only the
          // exact special function marker used by the session-mode check.
          if (pg && char === '"' && sql.slice(i + 1, j) === 'set_config') {
            tokens.at(-1).sessionFunction = true;
          }
          return skip(j + 1);
        }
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
    // Unicode-escaped PostgreSQL identifiers can hide function/keyword spellings.
    // The lightweight lexer does not decode them: require grammar-based/manual review.
    if (pg && /^[uU]&["']/.test(sql.slice(i, i + 3))) fail('Unicode-escaped token requires manual review');
    if (pg && (ch === 'E' || ch === 'e') && sql[i + 1] === "'") {
      quote("'", true, 1); continue;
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
    if (ch === '(') {
      if (parents.length >= 128) fail('Parentheses nested beyond 128 levels');
      const children = [];
      add('()', children);
      parents.push(tokens);
      tokens = children;
      i++;
      continue;
    }
    if (ch === ')') {
      if (!parents.length) fail('Unexpected closing parenthesis');
      tokens = parents.pop(); i++; continue;
    }
    if (ch === ';') {
      if (parents.length) fail('Semicolon inside expression');
      if (tokens.length) yield complete(i + 1);
      i++; continue;
    }
    word.lastIndex = i;
    const match = word.exec(sql);
    if (match) {
      const upper = match[0].toUpperCase();
      if (!size && upper === 'DELIMITER') fail('DELIMITER is not supported');
      add(upper);
      i = word.lastIndex;
    } else {
      if (ch === '\\') fail('Client commands require manual review');
      add(ch);
      i++;
    }
  }
  if (parents.length) fail('Unclosed parentheses');
  if (tokens.length) yield complete(sql.trimEnd().length);
}
