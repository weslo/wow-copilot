// Knowing which files of the workspace addon the running game already has.
//
// The game loads every file once, when the interface loads. After that the helper can
// replace modules live, and it remembers what it sent. So a file is up to date in the game
// when it has not changed since the interface loaded, or when the helper sent this exact
// content during the current interface session.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './home.mjs';
import { tocCore } from './workspace.mjs';

const stateFile = (home) => path.join(home, 'applied.json');

export function hashFile(file) {
  return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');
}

/** Every file in the addon folder: { rel (with forward slashes), abs, mtimeMs }. Dot-files are skipped. */
export function listAddonFiles(addonDir) {
  const out = [];
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs, `${prefix}${entry.name}/`);
      else out.push({ rel: `${prefix}${entry.name}`, abs, mtimeMs: fs.statSync(abs).mtimeMs });
    }
  };
  walk(addonDir, '');
  return out;
}

export const isModuleFile = (rel) => /^modules\/.+\.lua$/i.test(rel);

function loadAll(home) {
  const all = readJson(stateFile(home), {});
  return all && typeof all === 'object' ? all : {};
}

function save(home, workspace, state) {
  const all = loadAll(home);
  all[workspace.root] = state;
  writeJson(stateFile(home), all);
}

/**
 * The record for the interface session the bridge is in now. `hello` is the bridge's last
 * hello: it says which session this is and how long ago the interface loaded. A new session
 * starts a new record, because a reload makes the game read every file again.
 */
export function ensureApplied(home, workspace, hello, scale = 1) {
  const existing = loadAll(home)[workspace.root];
  if (existing && existing.session === hello.session) return existing;
  const up = Number(hello.up ?? hello.boot?.seconds ?? 0);
  // One second early rather than late: a file changed in that second is sent again, which
  // is harmless, where the opposite would leave old code in the game unnoticed.
  // (`scale` is game seconds per real second; only the tests run the game fast.)
  const startedAt = hello.stamp - ((Math.ceil(up) + 1) * 1000) / scale;
  const state = { session: hello.session, startedAt, files: {} };
  try {
    // The TOC as the game read it, without its module list: that list may change without a reload.
    if (fs.statSync(workspace.toc).mtimeMs < startedAt) state.toc = tocCore(fs.readFileSync(workspace.toc, 'utf8'));
  } catch {
    // no TOC; reported elsewhere
  }
  save(home, workspace, state);
  return state;
}

export function saveApplied(home, workspace, state) {
  save(home, workspace, state);
}

/**
 * What differs between the workspace and the running game:
 *   changed   files whose content the game does not have
 *   removed   module files the game still has modules from, but which no longer exist
 */
export function pendingChanges(workspace, state) {
  const changed = [];
  const onDisk = new Set();
  for (const file of listAddonFiles(workspace.addonDir)) {
    onDisk.add(file.rel.toLowerCase());
    if (file.abs === workspace.toc) {
      if (state.toc === undefined || tocCore(fs.readFileSync(file.abs, 'utf8')) !== state.toc) changed.push(file.rel);
      continue;
    }
    const sent = state.files[file.rel];
    if (sent !== undefined ? sent !== hashFile(file.abs) : file.mtimeMs >= state.startedAt) changed.push(file.rel);
  }
  const removed = [];
  for (const module of state.modules || []) {
    const rel = String(module.file || '').replace(/\\/g, '/');
    if (isModuleFile(rel) && !onDisk.has(rel.toLowerCase()) && !removed.includes(rel)) removed.push(rel);
  }
  return { changed, removed };
}
