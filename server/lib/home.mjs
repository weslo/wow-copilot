// The helper's own folder: settings, link state and the single-writer lock.
// It lives outside the plugin folder so it survives plugin updates, and outside the game
// folder so the helper writes nothing there except addon files.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CONFIG_VERSION = 2;

export function homeDir() {
  if (process.env.WOW_COPILOT_HOME) return process.env.WOW_COPILOT_HOME;
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'wow-copilot');
  }
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'wow-copilot');
  return path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'wow-copilot');
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/** Replaces the file in one step, so a crash never leaves half a file. */
export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(temp, file);
}

const plain = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

/**
 * Brings settings written by an earlier version up to the current layout.
 * Version 1 knew one game folder. Version 2 keeps settings per game folder, says which one
 * was set up last, and records which game folder each workspace is linked into.
 */
export function upgradeConfig(raw) {
  const config = plain(raw);
  if (Number(config.v) > CONFIG_VERSION) {
    throw new Error(`The wow-copilot settings were written by a newer version of the plugin (layout ${config.v}; this one reads up to ${CONFIG_VERSION}). Update the plugin.`);
  }
  // A file edited by hand may carry the number as text.
  if (Number(config.v) === CONFIG_VERSION) {
    config.v = CONFIG_VERSION;
    return { ...config, games: plain(config.games), workspaces: plain(config.workspaces), game: typeof config.game === 'string' ? config.game : null };
  }
  const { gameDir, ring, logBudgetMB, installId, interface: interfaceVersion, workspaces, v: _v, ...rest } = config;
  const next = { ...rest, v: CONFIG_VERSION, games: {}, game: null, workspaces: {} };
  if (typeof gameDir === 'string' && gameDir !== '') {
    const settings = { ring, logBudgetMB, installId, interface: interfaceVersion };
    for (const key of Object.keys(settings)) if (settings[key] === undefined) delete settings[key];
    next.games[gameDir] = settings;
    next.game = gameDir;
  }
  for (const [root, info] of Object.entries(plain(workspaces))) next.workspaces[root] = { ...plain(info), game: plain(info).game || next.game };
  return next;
}

/** Settings: the game folders that are set up, and which workspaces are linked into which. */
export function loadConfig(home = homeDir()) {
  return upgradeConfig(readJson(path.join(home, 'config.json'), null));
}

export function saveConfig(config, home = homeDir()) {
  writeJson(path.join(home, 'config.json'), upgradeConfig(config));
}

/** A short name for one game folder, for the files the helper keeps about it. */
export function gameKey(gameDir) {
  const dir = path.resolve(String(gameDir)).replace(/[\\/]+$/, '');
  return crypto.createHash('sha1').update(process.platform === 'linux' ? dir : dir.toLowerCase()).digest('hex').slice(0, 12);
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** The process that holds a lock file and is still running, if it is not this one; else null. */
export function lockHolder(home, name) {
  const held = readJson(path.join(home, name), null);
  return held && Number.isInteger(held.pid) && held.pid !== process.pid && alive(held.pid) ? held.pid : null;
}

/**
 * Only one helper may write into a game folder's slot ring at a time. Returns a function
 * that gives the lock back. Throws when another helper that is still running holds it.
 * `name` is the lock for one game folder. Helpers before version 0.5 shared one lock for
 * everything, so that one is honoured too.
 */
export function acquireLock(home = homeDir(), name = 'lock.json') {
  const file = path.join(home, name);
  const pid = lockHolder(home, name) ?? lockHolder(home, 'lock.json');
  if (pid !== null) {
    const error = new Error(`Another wow-copilot helper (process ${pid}) is already driving the game. `
      + 'Close the other Claude Code session that uses wow-copilot, or wait for it to finish.');
    error.code = 'locked';
    throw error;
  }
  writeJson(file, { pid: process.pid, at: Date.now() });
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const now = readJson(file, null);
    if (now && now.pid === process.pid) fs.rmSync(file, { force: true });
  };
}
