// Finding the game folder and reading what the installation says about itself.
// Files only: the helper never looks at or touches the running game process.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Game flavours this version knows. `product` is the name in the launcher's .build.info. */
export const FLAVORS = {
  forever: { folder: '_forever_', product: 'wowf', label: 'WoW: Forever' },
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

/** Accepts the flavour folder or the folder above it. */
export function normalizeGameDir(dir, flavor = 'forever') {
  const cleaned = path.resolve(String(dir).replace(/[\\/]+$/, ''));
  if (isGameDir(cleaned)) return cleaned;
  const inner = path.join(cleaned, FLAVORS[flavor].folder);
  if (isGameDir(inner)) return inner;
  return cleaned;
}

function registryInstallPaths() {
  if (process.platform !== 'win32') return [];
  const found = [];
  for (const key of ['HKLM\\SOFTWARE\\WOW6432Node\\Blizzard Entertainment\\World of Warcraft',
    'HKLM\\SOFTWARE\\Blizzard Entertainment\\World of Warcraft']) {
    try {
      const out = execFileSync('reg', ['query', key, '/v', 'InstallPath'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
      const m = /InstallPath\s+REG_SZ\s+(.+)/.exec(out);
      if (m) found.push(m[1].trim());
    } catch {
      // no such key
    }
  }
  return found;
}

/** Game folders found on this computer, most likely first. */
export function detectGames(flavor = 'forever') {
  const folder = FLAVORS[flavor].folder;
  const bases = [];
  for (const installPath of registryInstallPaths()) {
    // The registry names one flavour folder; the others sit next to it.
    bases.push(path.dirname(installPath.replace(/[\\/]+$/, '')));
  }
  if (process.platform === 'win32') {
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
  const seen = new Set();
  const games = [];
  for (const base of bases) {
    const dir = path.join(base, folder);
    const key = dir.toLowerCase();
    if (seen.has(key) || !isGameDir(dir)) continue;
    seen.add(key);
    games.push({ dir, flavor, ...readBuildInfo(dir, flavor) });
  }
  return games;
}

/** 1.60.1 -> 16001: the number addons put on their "## Interface:" line. */
export function interfaceFromVersion(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version || ''));
  if (!m) return null;
  return Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]);
}

/** What the launcher recorded for this flavour: { version, build, interface }, each null when unknown. */
export function readBuildInfo(gameDir, flavor = 'forever') {
  const none = { version: null, build: null, interface: null };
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
    if (cells[productAt] !== FLAVORS[flavor].product) continue;
    const version = cells[versionAt];
    const build = /\.(\d+)$/.exec(version || '');
    return { version, build: build ? Number(build[1]) : null, interface: interfaceFromVersion(version) };
  }
  return none;
}
