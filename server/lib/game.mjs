// Finding the game folder and reading what the installation says about itself.
// Files only: the helper never looks at or touches the running game process.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { SAFE_CWD } from './programs.mjs';

/**
 * Game flavours: one World of Warcraft folder holds a sub-folder for each client installed.
 * `product` is the client's name in the launcher's .build.info. wow-copilot is built and
 * measured on Forever only. The others are listed so that they are recognised and named,
 * never set up by mistake.
 */
export const FLAVORS = {
  forever: { folder: '_forever_', product: 'wowf', label: 'WoW: Forever', supported: true },
  retail: { folder: '_retail_', product: 'wow', label: 'Retail', supported: false },
  classic: { folder: '_classic_', product: 'wow_classic', label: 'Classic', supported: false },
  classic_era: { folder: '_classic_era_', product: 'wow_classic_era', label: 'Classic Era', supported: false },
};
export const DEFAULT_INTERFACE = 16001;

export function gamePaths(gameDir) {
  return {
    game: gameDir,
    addons: path.join(gameDir, 'Interface', 'AddOns'),
    logs: path.join(gameDir, 'Logs'),
    generalLog: path.join(gameDir, 'Logs', 'General.log'),
    screenshots: path.join(gameDir, 'Screenshots'),
    accounts: path.join(gameDir, 'WTF', 'Account'),
  };
}

function isDirectory(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/** A game folder is a flavour folder such as ...\World of Warcraft\_forever_ with Interface\AddOns in it. */
export function isGameDir(gameDir) {
  return typeof gameDir === 'string' && gameDir !== '' && isDirectory(gamePaths(gameDir).addons);
}

export function assertGameDir(gameDir) {
  if (!isGameDir(gameDir)) throw new Error(`Not a game folder (no Interface\\AddOns inside): ${gameDir}`);
}

/** Two spellings of one folder? Windows and macOS ignore case in file names. */
export function sameDir(a, b) {
  const norm = (dir) => path.resolve(String(dir)).replace(/[\\/]+$/, '');
  return process.platform === 'linux' ? norm(a) === norm(b) : norm(a).toLowerCase() === norm(b).toLowerCase();
}

/** Which flavour a game folder is, going by its name: a key of FLAVORS, or null. */
export function flavorOf(gameDir) {
  const name = path.basename(path.resolve(String(gameDir))).toLowerCase();
  for (const [key, flavor] of Object.entries(FLAVORS)) if (flavor.folder === name) return key;
  return null;
}

/** What to call a flavour folder in a sentence: "Retail", or the folder's own name. */
export function flavorLabel(gameDir) {
  const key = flavorOf(gameDir);
  return key ? FLAVORS[key].label : path.basename(path.resolve(String(gameDir)));
}

/** Can wow-copilot be set up in this game folder? Only a flavour it was built and measured on. */
export function isSupportedGame(gameDir) {
  const key = flavorOf(gameDir);
  return key !== null && FLAVORS[key].supported;
}

/** Accepts the flavour folder or the World of Warcraft folder above it. */
export function normalizeGameDir(dir) {
  const cleaned = path.resolve(String(dir).replace(/[\\/]+$/, ''));
  if (isGameDir(cleaned)) return cleaned;
  for (const flavor of Object.values(FLAVORS)) {
    const inner = path.join(cleaned, flavor.folder);
    if (flavor.supported && isGameDir(inner)) return inner;
  }
  return cleaned;
}

/** Every flavour folder in one World of Warcraft folder: [{ dir, folder, flavor, label, supported }]. */
export function flavorsIn(base) {
  let names = [];
  try {
    names = fs.readdirSync(base);
  } catch {
    return [];
  }
  const found = [];
  for (const name of names.sort()) {
    const dir = path.join(base, name);
    if (!/^_[a-z0-9_]+_$/i.test(name) || !isGameDir(dir)) continue;
    const flavor = flavorOf(dir);
    found.push({ dir, folder: name, flavor, label: flavorLabel(dir), supported: isSupportedGame(dir) });
  }
  return found;
}

function registryInstallPaths() {
  if (process.platform !== 'win32') return [];
  const found = [];
  const keys = [
    // Names one flavour folder: the others sit next to it.
    ['HKLM\\SOFTWARE\\WOW6432Node\\Blizzard Entertainment\\World of Warcraft', 'InstallPath', true],
    ['HKLM\\SOFTWARE\\Blizzard Entertainment\\World of Warcraft', 'InstallPath', true],
    // Names the World of Warcraft folder itself.
    ['HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\World of Warcraft', 'InstallLocation', false],
  ];
  // By its full path, and not from the project folder: see programs.mjs.
  const REG = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
  for (const [key, value, isFlavorFolder] of keys) {
    try {
      const out = execFileSync(REG, ['query', key, '/v', value], { cwd: SAFE_CWD, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, windowsHide: true });
      const m = new RegExp(`${value}\\s+REG_SZ\\s+(.+)`).exec(out);
      if (!m) continue;
      const dir = m[1].trim().replace(/[\\/]+$/, '');
      found.push(isFlavorFolder ? path.dirname(dir) : dir);
    } catch {
      // no such key
    }
  }
  return found;
}

/** Where the Battle.net launcher keeps its list of installed games. */
export function launcherDatabase() {
  if (process.env.WOW_COPILOT_PRODUCT_DB !== undefined) return process.env.WOW_COPILOT_PRODUCT_DB;
  if (process.platform === 'win32') return path.join(process.env.PROGRAMDATA || 'C:\\ProgramData', 'Battle.net', 'Agent', 'product.db');
  if (process.platform === 'darwin') return '/Users/Shared/Battle.net/Agent/product.db';
  return '';
}

/**
 * Folders named in the launcher's list of installed games. The file is a binary record in
 * which every piece of text is preceded by its length, so a folder is found by looking for
 * the start of a path and reading as many bytes as the length says. This is what finds a
 * game installed somewhere unusual. Nothing in the file is trusted beyond "try this folder".
 */
export function launcherInstallPaths(file = launcherDatabase()) {
  let data;
  try {
    if (!file || fs.statSync(file).size > 4 * 1024 * 1024) return [];
    data = fs.readFileSync(file);
  } catch {
    return [];
  }
  const found = [];
  const starts = process.platform === 'win32' ? /[A-Za-z]:[\\/]/g : /\/(?:Applications|Users|Volumes|home|mnt|opt)\//g;
  const text = data.toString('latin1');
  // A real list holds a handful of games. A file made to be slow is not read to the end.
  let looked = 0;
  for (let m = starts.exec(text); m && looked < 500; m = starts.exec(text)) {
    looked += 1;
    const at = m.index;
    // The length is one byte for text under 128 bytes, two for longer text.
    const lengths = [];
    if (at >= 1 && data[at - 1] < 0x80) lengths.push(data[at - 1]);
    if (at >= 2 && data[at - 1] < 0x80 && data[at - 2] >= 0x80) lengths.push((data[at - 2] & 0x7f) | (data[at - 1] << 7));
    for (const length of lengths) {
      if (length < 4 || length > 1024 || at + length > data.length) continue;
      const bytes = data.subarray(at, at + length);
      if (bytes.some((byte) => byte < 0x20)) continue;
      const dir = bytes.toString('utf8').replace(/[\\/]+$/, '');
      if (!found.includes(dir)) found.push(dir);
    }
  }
  return found;
}

/** World of Warcraft folders on this computer, most likely first. Each exists and holds a flavour folder. */
export function detectInstallations() {
  // WOW_COPILOT_GAME_BASES names the World of Warcraft folders to look in, instead of looking
  // around. The tests use it so that they can never find a real game.
  const told = process.env.WOW_COPILOT_GAME_BASES;
  const bases = told !== undefined ? told.split(path.delimiter).filter(Boolean) : [...launcherInstallPaths(), ...registryInstallPaths()];
  if (told !== undefined) {
    // nothing more to add
  } else if (process.platform === 'win32') {
    for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      const root = `${letter}:\\`;
      if (!fs.existsSync(root)) continue;
      for (const sub of ['Program Files (x86)', 'Program Files', '', 'Games', 'Blizzard']) {
        bases.push(path.join(root, sub, 'World of Warcraft'));
      }
    }
  } else if (process.platform === 'darwin') {
    bases.push('/Applications/World of Warcraft');
  }
  const seen = [];
  const found = [];
  for (const base of bases) {
    const dir = path.resolve(base);
    if (seen.some((other) => sameDir(other, dir))) continue;
    seen.push(dir);
    const flavors = flavorsIn(dir);
    if (flavors.length > 0) found.push({ base: dir, flavors });
  }
  return found;
}

/** Game folders wow-copilot can be set up in, most likely first. */
export function detectGames() {
  const games = [];
  for (const installation of detectInstallations()) {
    for (const flavor of installation.flavors) {
      if (flavor.supported) games.push({ dir: flavor.dir, flavor: flavor.flavor, ...readBuildInfo(flavor.dir) });
    }
  }
  return games;
}

/** 1.60.1 -> 16001: the number addons put on their "## Interface:" line. */
export function interfaceFromVersion(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version || ''));
  if (!m) return null;
  return Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]);
}

/** What the launcher recorded for this game folder: { version, build, interface }, each null when unknown. */
export function readBuildInfo(gameDir) {
  const none = { version: null, build: null, interface: null };
  const flavor = FLAVORS[flavorOf(gameDir)];
  if (!flavor) return none;
  let text;
  try {
    text = fs.readFileSync(path.join(path.dirname(gameDir), '.build.info'), 'utf8');
  } catch {
    return none;
  }
  const lines = text.split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return none;
  const columns = lines[0].split('|').map((name) => name.split('!')[0]);
  const versionAt = columns.indexOf('Version');
  const productAt = columns.indexOf('Product');
  if (versionAt === -1 || productAt === -1) return none;
  for (const line of lines.slice(1)) {
    const cells = line.split('|');
    if (cells[productAt] !== flavor.product) continue;
    const version = cells[versionAt];
    const build = /\.(\d+)$/.exec(version || '');
    return { version, build: build ? Number(build[1]) : null, interface: interfaceFromVersion(version) };
  }
  return none;
}

/**
 * The accounts that have played from this game folder: the folders in WTF\Account. The game
 * keeps an addon's saved data per account, so the bridge's switch (/wcp off) and its record
 * of errors are per account too.
 */
export function listAccounts(gameDir) {
  try {
    return fs.readdirSync(gamePaths(gameDir).accounts, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== 'SavedVariables')
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}
