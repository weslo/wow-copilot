// The helper's own folder: settings, link state and the single-writer lock.
// It lives outside the plugin folder so it survives plugin updates, and outside the game
// folder so the helper writes nothing there except addon files.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

/** Settings: which game folder, how large the ring is, which workspaces are linked. */
export function loadConfig(home = homeDir()) {
  const config = readJson(path.join(home, 'config.json'), null);
  return config && typeof config === 'object' ? config : { v: 1, workspaces: {} };
}

export function saveConfig(config, home = homeDir()) {
  writeJson(path.join(home, 'config.json'), { v: 1, workspaces: {}, ...config });
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/**
 * Only one helper may write into the slot ring at a time. Returns a function that gives the
 * lock back. Throws when another helper that is still running holds it.
 */
export function acquireLock(home = homeDir()) {
  const file = path.join(home, 'lock.json');
  const held = readJson(file, null);
  if (held && held.pid !== process.pid && alive(held.pid)) {
    const error = new Error(`Another wow-copilot helper (process ${held.pid}) is already driving the game. `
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
