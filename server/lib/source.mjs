// A local copy of Blizzard's interface source, for looking up how the game's own UI is built.
//
// The code is Blizzard's and is not part of wow-copilot: it is never shipped with the plugin
// or committed anywhere. Each user fetches their own copy from a public mirror, with git, into
// the helper's folder (or a folder they choose), and the helper only reads it.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** The public mirror, and the branch that follows each game flavour. */
export const MIRROR = { url: 'https://github.com/Gethe/wow-ui-source', branches: { forever: 'forever' } };

export function defaultSourceDir(home, flavor = 'forever') {
  return path.join(home, 'sources', `wow-ui-source-${flavor}`);
}

// git is told where to work with -C and is started from Node's own folder. Started inside the
// copy, Windows would look for "git" there first, and the copy is someone else's files.
const SAFE_CWD = path.dirname(process.execPath);

function git(cwd, ...args) {
  const done = spawnSync('git', ['-C', cwd, ...args], { cwd: SAFE_CWD, encoding: 'utf8', windowsHide: true, timeout: 15 * 60 * 1000 });
  if (done.error) throw new Error('git is needed to fetch the interface source, and it is not installed.');
  return { ok: done.status === 0, out: (done.stdout || '').trim(), err: (done.stderr || '').trim() };
}

/** An error whose detail is git's own words, which a caller passes on as outside text. */
function failure(message, result) {
  const error = new Error(message);
  error.detail = String(result.err || result.out || '').slice(0, 2000);
  return error;
}

/** What is in the folder: nothing, something else, or a copy of the mirror at some build. */
export function sourceStatus(dir) {
  if (!fs.existsSync(dir)) return { present: false };
  if (!fs.existsSync(path.join(dir, '.git'))) return { present: false, foreign: true };
  const log = git(dir, 'log', '-1', '--format=%h%n%cI%n%s');
  if (!log.ok) return { present: false, foreign: true };
  const [commit, date, subject] = log.out.split('\n');
  // The mirror's commit messages are the game version, such as "1.60.1 (71309)".
  const m = /(\d+\.\d+\.\d+)\s*\((\d+)\)/.exec(subject || '');
  return {
    present: true, commit, date, subject,
    version: m ? m[1] : null, build: m ? Number(m[2]) : null,
    origin: git(dir, 'remote', 'get-url', 'origin').out,
  };
}

/** Downloads the mirror, or brings an earlier download up to date. Only the newest state is kept. */
export function fetchSource(dir, { url = MIRROR.url, branch = MIRROR.branches.forever } = {}) {
  const before = sourceStatus(dir);
  if (before.foreign) throw new Error(`${dir} exists and is not a copy of the interface source. Choose another folder, or move it away.`);
  if (!before.present) {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    // No links: a file in someone else's repository must not be able to point outside the copy.
    const clone = git(path.dirname(dir), '-c', 'core.symlinks=false', 'clone', '--quiet', '--depth', '1', '--single-branch', '--branch', branch, url, dir);
    if (!clone.ok) throw failure('The download failed. git said:', clone);
    return { ...sourceStatus(dir), updated: true, first: true };
  }
  // Only ever update a folder that is a copy of this same mirror.
  if (before.origin !== url) throw new Error(`${dir} is a copy of ${before.origin}, not of ${url}. It was left alone.`);
  const fetched = git(dir, 'fetch', '--quiet', '--depth', '1', 'origin', branch);
  if (!fetched.ok) throw failure('The update failed. git said:', fetched);
  const reset = git(dir, '-c', 'core.symlinks=false', 'reset', '--quiet', '--hard', 'FETCH_HEAD');
  if (!reset.ok) throw failure('The update failed. git said:', reset);
  const after = sourceStatus(dir);
  return { ...after, updated: after.commit !== before.commit, first: false };
}

function* sourceFiles(dir, prefix = '') {
  for (const entry of fs.readdirSync(path.join(dir, prefix), { withFileTypes: true })) {
    if (entry.name === '.git') continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) yield* sourceFiles(dir, rel);
    else if (entry.isFile() && /\.(lua|xml|toc)$/i.test(entry.name)) yield rel;
  }
}

/**
 * Lines that match a regular expression, in Lua, XML and TOC files.
 * `within` narrows the search to paths that contain it, such as "Blizzard_Minimap".
 */
export function searchSource(dir, { pattern, within, limit = 40, ignoreCase = true }) {
  let regex;
  try {
    regex = new RegExp(pattern, ignoreCase ? 'i' : '');
  } catch (error) {
    throw new Error(`Not a valid regular expression: ${error.message}`);
  }
  const wanted = within ? String(within).toLowerCase().replace(/\\/g, '/') : null;
  const hits = [];
  let files = 0;
  let total = 0;
  for (const rel of sourceFiles(dir)) {
    if (wanted && !rel.toLowerCase().includes(wanted)) continue;
    files += 1;
    const text = fs.readFileSync(path.join(dir, rel), 'utf8');
    if (!regex.test(text)) continue;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (!regex.test(lines[i])) continue;
      total += 1;
      if (hits.length < limit) hits.push({ file: rel, line: i + 1, text: lines[i].trim().slice(0, 240) });
    }
  }
  return { hits, total, files };
}

/** Part of one file, with line numbers. `file` is a path inside the copy, as search returns it. */
export function readSource(dir, file, { line = 1, lines = 80 } = {}) {
  const rel = String(file).replace(/\\/g, '/');
  const abs = path.resolve(dir, rel);
  if (rel.includes('..') || !abs.startsWith(path.resolve(dir) + path.sep)) throw new Error('That path leaves the interface source folder.');
  if (!fs.existsSync(abs)) throw new Error(`There is no ${rel} in the interface source.`);
  if (!fs.realpathSync(abs).startsWith(fs.realpathSync(dir) + path.sep)) throw new Error('That path leaves the interface source folder.');
  const all = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
  const from = Math.max(1, Math.floor(line));
  const count = Math.min(Math.max(1, Math.floor(lines)), 400);
  return { file: rel, from, to: Math.min(all.length, from + count - 1), total: all.length, lines: all.slice(from - 1, from - 1 + count) };
}
