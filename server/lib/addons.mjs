// Everything the helper writes into the game's AddOns folder.
//
// Safety rule: this code creates, changes and deletes only folders that sit directly in
// AddOns, are named WowCopilot or WowCopilot_Slot_NNNN, are real directories (never a link or
// junction) and carry the wow-copilot marker in their TOC file. The one other thing it does
// there is create or remove a link to the user's own workspace addon, and it removes a link
// only when it points at that workspace.
import fs from 'node:fs';
import path from 'node:path';
import { assertGameDir, gamePaths } from './game.mjs';
import { luaString, toLua } from './wire.mjs';

export const BRIDGE = 'WowCopilot';
export const PROTOCOL = 1;
export const MARK = '## X-WowCopilot: ';
export const MIN_RING = 50;
export const MAX_RING = 5000;
export const DEFAULT_RING = 1000;
const OWNED_NAME = /^WowCopilot(_Slot_\d{4})?$/;
// Written by setup and by the helper, not copied from the plugin.
const GENERATED = new Set(['Config.lua', 'Session.lua']);

export function slotName(n) {
  return `${BRIDGE}_Slot_${String(n).padStart(4, '0')}`;
}

/** Is `name` a folder in AddOns that the helper may write to or delete? */
export function ownership(addons, name) {
  if (!OWNED_NAME.test(name)) return { owned: false, reason: 'name is not a wow-copilot name' };
  const dir = path.join(addons, name);
  let stat;
  try {
    stat = fs.lstatSync(dir);
  } catch {
    return { owned: false, missing: true, reason: 'does not exist' };
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return { owned: false, reason: 'is a link or not a directory' };
  let toc;
  try {
    toc = fs.readFileSync(path.join(dir, `${name}.toc`), 'utf8');
  } catch {
    return { owned: false, reason: 'has no TOC file' };
  }
  if (!toc.split(/\r?\n/).some((line) => line.startsWith(MARK))) return { owned: false, reason: 'TOC lacks the wow-copilot marker' };
  return { owned: true };
}

function names(addons) {
  try {
    return fs.readdirSync(addons);
  } catch {
    return [];
  }
}

export function listOwned(addons) {
  return names(addons).filter((name) => OWNED_NAME.test(name) && ownership(addons, name).owned);
}

/** Names in AddOns that look like wow-copilot's but are not provably its own. */
export function listForeign(addons) {
  return names(addons).filter((name) => OWNED_NAME.test(name) && !ownership(addons, name).owned);
}

function ownedFile(addons, folder, ...rest) {
  if (!OWNED_NAME.test(folder)) throw new Error(`Refusing to touch a folder that is not wow-copilot's: ${folder}`);
  for (const part of rest) {
    if (part === '' || part.includes('..') || path.isAbsolute(part) || /[\\/:]/.test(part)) {
      throw new Error(`Refusing an unsafe file name: ${part}`);
    }
  }
  return path.join(addons, folder, ...rest);
}

/** Writes a file inside one of the helper's folders; replaces it in one step where the system allows. */
export function writeOwnedFile(addons, folder, parts, data) {
  const file = ownedFile(addons, folder, ...parts);
  // The folder was the helper's when setup made it. If it has since become a link, writing
  // would land wherever the link points.
  const stat = fs.lstatSync(path.join(addons, folder), { throwIfNoEntry: false });
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Refusing to write into ${folder}: it is not a real folder.`);
  const temp = `${file}.wcptmp`;
  try {
    fs.writeFileSync(temp, data);
    fs.renameSync(temp, file);
  } catch {
    // The game may hold the old file open for a moment; write in place instead.
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // nothing to clean up
    }
    fs.writeFileSync(file, data);
  }
}

function sameContent(file, data) {
  try {
    return fs.readFileSync(file).equals(Buffer.from(data));
  } catch {
    return false;
  }
}

/** Creates one of the helper's folders with its TOC. A folder that exists must already be the helper's. */
function makeFolder(addons, name, tocText) {
  const state = ownership(addons, name);
  if (!state.owned && !state.missing) throw new Error(`AddOns\\${name} exists and is not wow-copilot's (${state.reason})`);
  fs.mkdirSync(path.join(addons, name), { recursive: true });
  if (!sameContent(path.join(addons, name, `${name}.toc`), tocText)) writeOwnedFile(addons, name, [`${name}.toc`], tocText);
}

function slotToc(n, interfaceVersion) {
  return [
    `## Interface: ${interfaceVersion}`,
    `## Title: wow-copilot slot ${String(n).padStart(4, '0')}`,
    '## Notes: Carries one message from Claude Code into the game. Part of the wow-copilot bridge.',
    '## Category: wow-copilot',
    `## Group: ${BRIDGE}`,
    '## LoadOnDemand: 1',
    `## Dependencies: ${BRIDGE}`,
    `${MARK}slot`,
    '',
    'Slot.lua',
    '',
  ].join('\n');
}

/** What an unused slot holds: proof that it loaded, and nothing else. */
export function emptySlotLua(n) {
  return `-- wow-copilot slot ${n}: nothing waiting\nWowCopilot_Receive(${n})\n`;
}

/** A slot that carries a payload (a knock, or a batch of commands) into the game. */
export function slotLua(n, payload) {
  return `-- wow-copilot slot ${n}\nWowCopilot_Receive(${n}, ${toLua({ v: PROTOCOL, ...payload })})\n`;
}

export function writeSlot(addons, n, lua) {
  writeOwnedFile(addons, slotName(n), ['Slot.lua'], lua);
}

/** Tells the bridge, at its next load, that a helper is in use and whether it waits for a reload. */
export function writeSession(addons, { server, wall, expectBoot }) {
  const fields = { v: PROTOCOL, server, wall };
  if (expectBoot !== undefined && expectBoot !== null) fields.expectBoot = expectBoot;
  writeOwnedFile(addons, BRIDGE, ['Session.lua'],
    `-- Written by the wow-copilot helper. Read by the bridge each time the interface loads.\nWowCopilotSession = ${toLua(fields)}\n`);
}

/** The installed bridge: { installed, version, interface, ring, install } read from its files. */
export function installedBridge(gameDir) {
  const { addons } = gamePaths(gameDir);
  if (!ownership(addons, BRIDGE).owned) return { installed: false, ring: 0 };
  const read = (name) => {
    try {
      return fs.readFileSync(path.join(addons, BRIDGE, name), 'utf8');
    } catch {
      return '';
    }
  };
  const toc = read(`${BRIDGE}.toc`);
  const config = read('Config.lua');
  const core = read('Core.lua');
  const ring = Number(/ring\s*=\s*(\d+)/.exec(config)?.[1] ?? 0);
  let slots = 0;
  for (const name of listOwned(addons)) if (name !== BRIDGE) slots += 1;
  return {
    installed: true,
    version: /B\.version\s*=\s*"([^"]+)"/.exec(core)?.[1] ?? null,
    interface: Number(/^## Interface:\s*(\d+)/m.exec(toc)?.[1] ?? 0) || null,
    install: /install\s*=\s*"([0-9a-f]{8})"/.exec(config)?.[1] ?? null,
    ring,
    slots,
  };
}

/**
 * The installed bridge's version and interface number, from two small files. Unlike
 * installedBridge it does not count the slots, so it is cheap enough to ask at every start.
 */
export function bridgeAtAGlance(gameDir) {
  const dir = path.join(gamePaths(gameDir).addons, BRIDGE);
  try {
    if (fs.lstatSync(dir).isSymbolicLink()) return { installed: false };
    const toc = fs.readFileSync(path.join(dir, `${BRIDGE}.toc`), 'utf8');
    if (!toc.split(/\r?\n/).some((line) => line.startsWith(MARK))) return { installed: false };
    const core = fs.readFileSync(path.join(dir, 'Core.lua'), 'utf8');
    return {
      installed: true,
      version: /B\.version\s*=\s*"([^"]+)"/.exec(core)?.[1] ?? null,
      interface: Number(/^## Interface:\s*(\d+)/m.exec(toc)?.[1] ?? 0) || null,
    };
  } catch {
    return { installed: false };
  }
}

/** The ring size setup wrote into the bridge's Config.lua, or 0. One small file, so it is cheap to ask often. */
export function configuredRing(gameDir) {
  try {
    const config = fs.readFileSync(path.join(gamePaths(gameDir).addons, BRIDGE, 'Config.lua'), 'utf8');
    return Math.min(MAX_RING, Number(/ring\s*=\s*(\d+)/.exec(config)?.[1] ?? 0));
  } catch {
    return 0;
  }
}

/** The version of the bridge that ships with this copy of the helper. */
export function shippedBridgeVersion(sourceDir) {
  try {
    return /B\.version\s*=\s*"([^"]+)"/.exec(fs.readFileSync(path.join(sourceDir, 'Core.lua'), 'utf8'))?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * Installs or updates the bridge addon and its slot ring. Safe to run again: it keeps the
 * installation id, rewrites what changed, and resets every slot to "nothing waiting".
 */
export function installBridge(gameDir, sourceDir, { ring = DEFAULT_RING, interfaceVersion, installId, budgetMB = 200 }) {
  if (typeof budgetMB !== 'number' || !(budgetMB >= 0.1 && budgetMB <= 100000)) throw new Error('The log budget must be 0.1 to 100000 megabytes');
  assertGameDir(gameDir);
  if (!Number.isInteger(ring) || ring < MIN_RING || ring > MAX_RING) throw new Error(`The ring size must be ${MIN_RING} to ${MAX_RING}`);
  if (!/^[0-9a-f]{8}$/.test(installId)) throw new Error('installId must be 8 hex digits');
  if (!Number.isInteger(interfaceVersion)) throw new Error('interfaceVersion must be a whole number');
  const { addons } = gamePaths(gameDir);
  const foreign = listForeign(addons);
  if (foreign.length > 0) {
    throw new Error(`These AddOns folders use wow-copilot's names but are not its own; nothing was written: ${foreign.join(', ')}`);
  }

  const toc = fs.readFileSync(path.join(sourceDir, `${BRIDGE}.toc`), 'utf8')
    .replace(/\r\n/g, '\n').replace(/^## Interface:.*$/m, `## Interface: ${interfaceVersion}`);
  if (!toc.split('\n').some((line) => line.startsWith(MARK))) throw new Error('The bridge TOC in the plugin lacks its marker line');
  makeFolder(addons, BRIDGE, toc);
  // The TOC is the list of what the bridge consists of.
  const files = toc.split('\n').map((line) => line.trim()).filter((line) => /^[A-Za-z0-9_]+\.lua$/.test(line) && !GENERATED.has(line));
  for (const file of files) {
    const data = fs.readFileSync(path.join(sourceDir, file));
    if (!sameContent(path.join(addons, BRIDGE, file), data)) writeOwnedFile(addons, BRIDGE, [file], data);
  }
  writeOwnedFile(addons, BRIDGE, ['Config.lua'],
    `-- Written by the wow-copilot setup.\nWowCopilotConfig = { v = ${PROTOCOL}, install = ${luaString(installId)}, ring = ${ring}, budgetMB = ${budgetMB} }\n`);
  if (!fs.existsSync(path.join(addons, BRIDGE, 'Session.lua'))) writeSession(addons, { server: '', wall: 0 });

  for (let n = 1; n <= ring; n++) {
    makeFolder(addons, slotName(n), slotToc(n, interfaceVersion));
    writeSlot(addons, n, emptySlotLua(n));
  }
  // Slots past the ring size, left by an earlier and larger ring, would never be used.
  let removed = 0;
  for (const name of listOwned(addons)) {
    const m = /_Slot_(\d{4})$/.exec(name);
    if (m && Number(m[1]) > ring && removeOwned(addons, name)) removed += 1;
  }
  return { folders: listOwned(addons).length, ring, removed };
}

function removeOwned(addons, name) {
  if (!ownership(addons, name).owned) return false;
  fs.rmSync(path.join(addons, name), { recursive: true, force: true });
  return true;
}

/** Removes the bridge and its slots from AddOns. Returns the names removed and the names left alone. */
export function uninstallBridge(gameDir) {
  assertGameDir(gameDir);
  const { addons } = gamePaths(gameDir);
  const removed = [];
  for (const name of listOwned(addons)) {
    if (removeOwned(addons, name)) removed.push(name);
  }
  return { removed, leftAlone: listForeign(addons) };
}

// ---------------------------------------------------------------------------
// The link from AddOns to the user's own addon, which lives in their workspace.

/** Addon folder names the helper will link: plain letters, digits, _ and -, and none of the reserved ones. */
export function checkAddonName(name) {
  if (typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{1,39}$/.test(name)) {
    throw new Error('An addon name must be 2 to 40 letters, digits, "_" or "-", starting with a letter.');
  }
  // The helper's own folders are WowCopilot and WowCopilot_<something>. File names on Windows
  // ignore case, so the check does too. A name such as WowCopilotUI is free.
  if (/^WowCopilot(_|$)/i.test(name) || /^Blizzard_/i.test(name)) throw new Error(`The addon name "${name}" is reserved.`);
}

function samePath(a, b) {
  const norm = (p) => path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

/** What sits at AddOns\<name>: nothing, a link (and where it goes), or something real. */
export function linkState(addons, name) {
  const at = path.join(addons, name);
  let stat;
  try {
    stat = fs.lstatSync(at);
  } catch {
    return { exists: false };
  }
  if (!stat.isSymbolicLink()) return { exists: true, link: false };
  let target = null;
  try {
    target = fs.realpathSync(at);
  } catch {
    // a link whose target is gone
  }
  return { exists: true, link: true, target };
}

/** Links AddOns\<name> to the addon folder in the workspace. Never replaces anything. */
export function linkWorkspace(gameDir, name, addonDir) {
  assertGameDir(gameDir);
  checkAddonName(name);
  if (!fs.existsSync(path.join(addonDir, `${name}.toc`))) throw new Error(`No ${name}.toc in ${addonDir}`);
  const { addons } = gamePaths(gameDir);
  const state = linkState(addons, name);
  const real = fs.realpathSync(addonDir);
  if (state.exists) {
    if (state.link && state.target && samePath(state.target, real)) return { linked: true, already: true };
    throw new Error(`AddOns\\${name} already exists and is not a link to ${addonDir}. Nothing was changed.`);
  }
  fs.symlinkSync(real, path.join(addons, name), process.platform === 'win32' ? 'junction' : 'dir');
  return { linked: true, already: false };
}

/** Removes the link, and only the link: the workspace is not touched. */
export function unlinkWorkspace(gameDir, name, addonDir) {
  assertGameDir(gameDir);
  checkAddonName(name);
  const { addons } = gamePaths(gameDir);
  const state = linkState(addons, name);
  if (!state.exists) return { unlinked: false, reason: 'there is no such entry in AddOns' };
  if (!state.link) return { unlinked: false, reason: 'the entry in AddOns is a real folder, not a link' };
  let real = null;
  try {
    real = fs.realpathSync(addonDir);
  } catch {
    // The workspace folder is gone. Then a link whose own target is gone may be its
    // leftover, but one that points somewhere is not this workspace's.
  }
  if (state.target && (real === null || !samePath(state.target, real))) {
    return { unlinked: false, reason: `the link points somewhere else: ${state.target}` };
  }
  // rmdir removes a junction or a directory link without following it; it cannot remove a
  // real folder that has anything in it.
  if (process.platform === 'win32') fs.rmdirSync(path.join(addons, name));
  else fs.unlinkSync(path.join(addons, name));
  return { unlinked: true };
}
