// What is installed next to the player's own addon, read from disk: the other addons (their
// TOC files say what they are and what they save) and the data they saved at the last logout
// or reload. Read-only. The game does not have to be running.
import fs from 'node:fs';
import path from 'node:path';
import { gamePaths } from './game.mjs';
import { parseSavedVariables } from './savedvars.mjs';

const MAX_SAVED_BYTES = 48 * 1024 * 1024;

/** "|cffe6b85cBig|rMap" -> "BigMap": interface colour codes are for the game, not for reading. */
export function plain(text) {
  return String(text ?? '').replace(/\|c[0-9a-fA-F]{8}/g, '').replace(/\|r/g, '').replace(/\|T[^|]*\|t/g, '').trim();
}

/**
 * An addon folder name as a tool's caller gave it. It becomes part of a path, so it must be
 * one plain name and cannot steer out of the folder it is looked up in.
 */
export function checkFolderName(name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9!_][A-Za-z0-9 !_.+'()&-]{0,63}$/.test(name) || name.includes('..')) {
    throw new Error(`${JSON.stringify(String(name).slice(0, 40))} is not an addon folder name.`);
  }
  return name;
}

/** The TOC the Forever client loads for an addon folder: its own flavour's file first. */
function pickToc(dir, name) {
  let files;
  try {
    files = fs.readdirSync(dir).filter((file) => /\.toc$/i.test(file));
  } catch {
    return null;
  }
  const lower = name.toLowerCase();
  const order = [`${lower}_forever.toc`, `${lower}-forever.toc`, `${lower}_camelot.toc`, `${lower}-camelot.toc`, `${lower}.toc`];
  for (const wanted of order) {
    const found = files.find((file) => file.toLowerCase() === wanted);
    if (found) return found;
  }
  return null;
}

function parseToc(text) {
  const meta = {};
  const files = [];
  // Someone else wrote this file. It is split by hand: a pattern with optional spaces on both
  // sides of the colon takes minutes on a long line of spaces.
  for (const raw of text.slice(0, 512 * 1024).split(/\r?\n/)) {
    const line = raw.slice(0, 2000).trim();
    if (line.startsWith('##')) {
      const colon = line.indexOf(':');
      const key = colon === -1 ? '' : line.slice(2, colon).trim().toLowerCase();
      if (key !== '') meta[key] = line.slice(colon + 1).trim();
    } else if (line !== '' && !line.startsWith('#') && files.length < 2000) files.push(line.replace(/\\/g, '/'));
  }
  return { meta, files };
}

const names = (value) => String(value || '').split(',').map((s) => s.trim()).filter(Boolean);

/** One addon folder, from its TOC. Null when the folder has no TOC the client would load. */
export function describeAddon(gameDir, name) {
  const dir = path.join(gamePaths(gameDir).addons, name);
  const tocName = pickToc(dir, name);
  if (!tocName) return null;
  let text;
  try {
    text = fs.readFileSync(path.join(dir, tocName), 'utf8');
  } catch {
    return null; // a folder named like a manifest, or a file that cannot be read
  }
  const { meta, files } = parseToc(text);
  let link = false;
  try {
    link = fs.lstatSync(dir).isSymbolicLink();
  } catch {
    // gone in the meantime
  }
  return {
    name, dir, toc: tocName, link,
    title: plain(meta.title) || name,
    notes: plain(meta.notes),
    version: plain(meta.version),
    interface: meta.interface || '',
    loadOnDemand: meta.loadondemand === '1',
    dependencies: [...names(meta.dependencies), ...names(meta.requireddeps), ...names(meta.dependency)],
    optional: names(meta.optionaldeps),
    saved: names(meta.savedvariables),
    savedPerCharacter: names(meta.savedvariablespercharacter),
    files,
  };
}

/** Every addon in AddOns except wow-copilot's own slots. */
export function listAddons(gameDir) {
  const { addons } = gamePaths(gameDir);
  const out = [];
  for (const name of fs.readdirSync(addons).sort((a, b) => a.localeCompare(b, 'en'))) {
    if (/^WowCopilot_Slot_\d{4}$/.test(name)) continue;
    const addon = describeAddon(gameDir, name);
    if (addon) out.push(addon);
  }
  return out;
}

/**
 * The files in which the game saved an addon's data: one per account, and one per character
 * when the addon keeps character data. Newest first.
 */
export function savedFiles(gameDir, addon) {
  const { accounts } = gamePaths(gameDir);
  const found = [];
  const add = (file, scope) => {
    try {
      const stat = fs.statSync(file);
      found.push({ file, scope, size: stat.size, mtimeMs: stat.mtimeMs });
    } catch {
      // no such file
    }
  };
  const dirs = (dir) => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      return [];
    }
  };
  for (const account of dirs(accounts)) {
    add(path.join(accounts, account, 'SavedVariables', `${addon}.lua`), 'account');
    for (const realm of dirs(path.join(accounts, account))) {
      if (realm === 'SavedVariables') continue;
      for (const character of dirs(path.join(accounts, account, realm))) {
        add(path.join(accounts, account, realm, character, 'SavedVariables', `${addon}.lua`), `${character} on ${realm}`);
      }
    }
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** Parses one saved file. Strings keep their bytes; `utf8` turns one into readable text. */
export function readSaved(file) {
  const size = fs.statSync(file).size;
  if (size > MAX_SAVED_BYTES) throw new Error(`${path.basename(file)} is ${Math.round(size / 1048576)} MB, more than this tool reads at once.`);
  return parseSavedVariables(fs.readFileSync(file, 'latin1'));
}

export const utf8 = (text) => Buffer.from(String(text), 'latin1').toString('utf8');

/** Follows "characters.Name.professions.1" into a parsed value. Returns undefined when a step is missing. */
export function follow(value, dotted) {
  let at = value;
  for (const key of String(dotted || '').split('.').filter((k) => k !== '')) {
    if (at === null || typeof at !== 'object') return undefined;
    if (Array.isArray(at)) at = /^\d+$/.test(key) ? at[Number(key) - 1] : undefined; // Lua counts from 1
    else at = Object.prototype.hasOwnProperty.call(at, key) ? at[key] : undefined;
    if (at === undefined) return undefined;
  }
  return at;
}

/** A readable, bounded picture of saved data: values where they are small, shapes where they are large. */
export function summarize(value, { depth = 3, keys = 30, text = 200 } = {}, level = 0) {
  const pad = '  '.repeat(level);
  if (value === null || value === undefined) return 'nil';
  if (typeof value === 'string') {
    const shown = utf8(value);
    return JSON.stringify(shown.length > text ? `${shown.slice(0, text)}...` : shown) + (shown.length > text ? ` (${shown.length} characters)` : '');
  }
  if (typeof value !== 'object') return String(value);
  const entries = Array.isArray(value) ? value.map((item, i) => [String(i + 1), item]) : Object.entries(value);
  if (entries.length === 0) return '{}';
  const kind = Array.isArray(value) ? `list of ${entries.length}` : `table with ${entries.length} keys`;
  if (level >= depth) return `<${kind}>`;
  const lines = [`{ -- ${kind}`];
  for (const [key, item] of entries.slice(0, keys)) {
    lines.push(`${pad}  ${Array.isArray(value) ? `[${key}]` : utf8(key)} = ${summarize(item, { depth, keys, text }, level + 1)},`);
  }
  if (entries.length > keys) lines.push(`${pad}  ... ${entries.length - keys} more`);
  lines.push(`${pad}}`);
  return lines.join('\n');
}
