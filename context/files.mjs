import { lstatSync, openSync, closeSync, readSync } from 'node:fs';
import { resolve, relative, sep, isAbsolute } from 'node:path';
import { uniqueKeys } from '../src/policy.mjs';

export function readLocal(path, limit) {
  if (typeof path !== 'string' || !path || path.length > 1024 ||
      /[\\:\0]/.test(path) || path.split('/').some(s => !s || s === '.' || s === '..')) {
    throw Error('Use a relative regular file inside the working directory');
  }
  const rel = relative(process.cwd(), resolve(path));
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) throw Error('Invalid local path');
  let prefix = '.';
  for (const part of path.split('/')) {
    prefix += '/' + part;
    if (lstatSync(prefix).isSymbolicLink()) throw Error('Symlinks are not supported');
  }
  if (!lstatSync(path).isFile()) throw Error('Expected regular input file');
  const fd = openSync(path, 'r');
  try {
    const bytes = Buffer.alloc(limit + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!n) break;
      offset += n;
    }
    if (offset > limit) throw Error('Input exceeds size limit');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset));
  } finally { closeSync(fd); }
}

export function readJson(path, limit) {
  try {
    const text = readLocal(path, limit);
    const value = JSON.parse(text);
    uniqueKeys(text);
    return value;
  } catch { throw Error('Invalid local UTF-8 JSON input, size or duplicate keys'); }
}

export function requireThat(condition, message) {
  if (!condition) throw Error(message);
}

export function shape(value, keys, message) {
  requireThat(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key)), message);
}
