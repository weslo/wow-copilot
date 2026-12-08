// Reading SavedVariables files: the Lua the game writes at logout and reload.
import fs from 'node:fs';
import path from 'node:path';

/**
 * Parses the Lua the game writes into a SavedVariables file:
 * top-level `Name = value` assignments with tables, strings, numbers, booleans and nil.
 * A table whose keys are exactly 1..n becomes an array; any other table becomes an object.
 */
export function parseSavedVariables(text) {
  let i = 0;
  const fail = (what) => {
    throw new Error(`SavedVariables: ${what} at offset ${i}`);
  };
  const skip = () => {
    for (;;) {
      while (i < text.length && /\s/.test(text[i])) i++;
      if (text.startsWith('--', i)) {
        const end = text.indexOf('\n', i);
        i = end === -1 ? text.length : end + 1;
      } else return;
    }
  };
  const parseString = () => {
    const quote = text[i++];
    const out = [];
    let start = i;
    while (i < text.length && text[i] !== quote) {
      if (text[i] === '\\') {
        out.push(text.slice(start, i));
        const next = text[i + 1];
        const simple = { n: '\n', r: '\r', t: '\t', a: '\x07', b: '\b', f: '\f', v: '\v', '\\': '\\', '"': '"', "'": "'", '\n': '\n' };
        if (next in simple) {
          out.push(simple[next]);
          i += 2;
        } else if (/\d/.test(next)) {
          const digits = /^\d{1,3}/.exec(text.slice(i + 1, i + 4))[0];
          out.push(String.fromCharCode(Number(digits)));
          i += 1 + digits.length;
        } else fail('unknown escape');
        start = i;
      } else i++;
    }
    if (i >= text.length) fail('unterminated string');
    out.push(text.slice(start, i));
    i++;
    return out.join('');
  };
  const parseValue = () => {
    skip();
    const c = text[i];
    if (c === '{') return parseTable();
    if (c === '"' || c === "'") return parseString();
    const word = /^(true|false|nil|-?inf|-?nan|-?(?:0x[0-9a-fA-F]+|\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?))/.exec(text.slice(i, i + 64));
    if (!word) fail('unexpected value');
    i += word[0].length;
    if (word[0] === 'true') return true;
    if (word[0] === 'false') return false;
    if (word[0] === 'nil') return null;
    if (word[0].endsWith('inf')) return word[0].startsWith('-') ? -Infinity : Infinity;
    if (word[0].endsWith('nan')) return NaN;
    return Number(word[0]);
  };
  const parseTable = () => {
    i++; // {
    const entries = [];
    let position = 0;
    for (;;) {
      skip();
      if (text[i] === '}') {
        i++;
        break;
      }
      let key;
      if (text[i] === '[') {
        i++;
        key = parseValue();
        skip();
        if (text[i] !== ']') fail('expected ]');
        i++;
        skip();
        if (text[i] !== '=') fail('expected =');
        i++;
      } else {
        const name = /^[A-Za-z_][A-Za-z0-9_]*(?=\s*=[^=])/.exec(text.slice(i, i + 256));
        if (name) {
          key = name[0];
          i += name[0].length;
          skip();
          i++; // =
        } else key = ++position;
      }
      entries.push([key, parseValue()]);
      skip();
      if (text[i] === ',' || text[i] === ';') i++;
    }
    const isArray = entries.length > 0 && entries.every(([key], index) => key === index + 1);
    if (isArray) return entries.map(([, value]) => value);
    const out = {};
    for (const [key, value] of entries) out[String(key)] = value;
    return out;
  };

  const result = {};
  for (;;) {
    skip();
    if (i >= text.length) break;
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i, i + 256));
    if (!name) fail('expected a variable name');
    i += name[0].length;
    skip();
    if (text[i] !== '=') fail('expected =');
    i++;
    result[name[0]] = parseValue();
  }
  return result;
}

/**
 * Every `<game>\WTF\Account\<account>\SavedVariables\<file>`, newest first. The game keeps one
 * such file per account, and writes it when that account logs out or reloads.
 */
export function savedVariablesByAccount(gameDir, fileName) {
  const accounts = path.join(gameDir, 'WTF', 'Account');
  let names = [];
  try {
    names = fs.readdirSync(accounts);
  } catch {
    return [];
  }
  const found = [];
  for (const account of names) {
    const file = path.join(accounts, account, 'SavedVariables', fileName);
    try {
      const stat = fs.statSync(file);
      found.push({ account, file, mtimeMs: stat.mtimeMs, size: stat.size });
    } catch {
      // no file for this account
    }
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** The newest of those files, whichever account wrote it, or null. */
export function findSavedVariables(gameDir, fileName) {
  return savedVariablesByAccount(gameDir, fileName)[0] ?? null;
}

