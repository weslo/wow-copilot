// Everything the probe writes into the game's AddOns folder.
//
// Safety rule: this code creates, changes and deletes only folders that sit directly in
// AddOns, are named WowCopilotProbe or WowCopilotProbe_<something>, are real directories
// (never a link or junction) and carry the probe's marker in their TOC file.
import fs from 'node:fs';
import path from 'node:path';
import { adler32, luaString, toLua } from './lanes.mjs';
import { makeTga } from './image.mjs';

export const PROBE = 'WowCopilotProbe';
export const MARKER = '## X-WowCopilot-Probe: 1';
export const INTERFACE = 16001;
const OWNED_NAME = /^WowCopilotProbe(_[A-Za-z0-9]+){0,2}$/;

// Slot numbers; Probe.lua holds the same table.
export const SLOT = {
  handshake: [1, 23, 33], handshakeSize: 10, // first slot of each handshake attempt
  fresh: 11, untouched: 12, empty: 13, missing: 14, syntax: 15, runtime: 16,
  ticking: 17, big256k: 18, big2m: 19, module: 20, bomcrlf: 21,
  soakFirst: 43, soakLast: 52, combat: 53,
  late: 9001,
};
export const MIN_SLOTS = 60;

export function slotName(n) {
  return `${PROBE}_Slot_${String(n).padStart(4, '0')}`;
}

export function gamePaths(gameDir) {
  return {
    game: gameDir,
    addons: path.join(gameDir, 'Interface', 'AddOns'),
    generalLog: path.join(gameDir, 'Logs', 'General.log'),
    screenshots: path.join(gameDir, 'Screenshots'),
  };
}

export function assertGameDir(gameDir) {
  const { addons } = gamePaths(gameDir);
  let ok = false;
  try {
    ok = fs.statSync(addons).isDirectory();
  } catch {
    ok = false;
  }
  if (!ok) throw new Error(`Not a game folder (no Interface\\AddOns inside): ${gameDir}`);
}

/** Is `name` a folder in AddOns that this tool may write to or delete? */
export function ownership(addons, name) {
  if (!OWNED_NAME.test(name)) return { owned: false, reason: 'name is not a probe name' };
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
  if (!toc.split(/\r?\n/).includes(MARKER)) return { owned: false, reason: 'TOC lacks the probe marker' };
  return { owned: true };
}

export function listOwned(addons) {
  return fs.readdirSync(addons).filter((name) => OWNED_NAME.test(name) && ownership(addons, name).owned);
}

/** Names in AddOns that look like the probe's but are not provably its own. */
export function listForeign(addons) {
  return fs.readdirSync(addons).filter((name) => OWNED_NAME.test(name) && !ownership(addons, name).owned);
}

function probeFile(addons, folder, ...rest) {
  if (!OWNED_NAME.test(folder)) throw new Error(`Refusing to touch a folder that is not the probe's: ${folder}`);
  for (const part of rest) {
    if (part === '' || part.includes('..') || path.isAbsolute(part) || /[\\/:]/.test(part)) {
      throw new Error(`Refusing an unsafe file name: ${part}`);
    }
  }
  return path.join(addons, folder, ...rest);
}

/** Writes a file inside a probe folder; replaces it in one step where the system allows. */
export function writeProbeFile(addons, folder, parts, data) {
  const file = probeFile(addons, folder, ...parts);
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

export function removeProbeFile(addons, folder, parts) {
  fs.rmSync(probeFile(addons, folder, ...parts), { force: true });
}

/** Creates a probe folder with its TOC. A folder that exists must already be the probe's. */
function makeFolder(addons, name, tocLines) {
  const state = ownership(addons, name);
  if (!state.owned && !state.missing) throw new Error(`AddOns\\${name} exists and is not the probe's (${state.reason})`);
  fs.mkdirSync(path.join(addons, name), { recursive: true });
  writeProbeFile(addons, name, [`${name}.toc`], tocLines.join('\n') + '\n');
}

function toc(title, extra, files) {
  return [
    `## Interface: ${INTERFACE}`,
    `## Title: ${title}`,
    '## Notes: Temporary test addon of the wow-copilot capability probe. Safe to delete.',
    '## Category: wow-copilot probe',
    `## Group: ${PROBE}`,
    ...extra,
    MARKER,
    '',
    ...files,
  ];
}

export function slotLua(n, kind, data) {
  return `-- wow-copilot probe slot ${n}\nWowCopilotProbe_Slot(${n}, ${luaString(kind)}, ${toLua(data)})\n`;
}

function writeSlot(addons, n, kind, data) {
  writeProbeFile(addons, slotName(n), ['Slot.lua'], slotLua(n, kind, data));
}

function makeSlot(addons, n) {
  const name = slotName(n);
  makeFolder(addons, name, toc(`wow-copilot probe slot ${String(n).padStart(4, '0')}`,
    ['## LoadOnDemand: 1', `## Dependencies: ${PROBE}`], ['Slot.lua']));
  writeSlot(addons, n, 'initial', null);
}

/** Half a second of silence: MPEG-1 Layer III frames, 128 kbit/s, 44.1 kHz, mono, all zero. */
export function silentMp3(frames = 20) {
  const frame = Buffer.alloc(417);
  frame.set([0xff, 0xfb, 0x90, 0xc0]);
  return Buffer.concat(new Array(frames).fill(frame));
}

/** `count` bytes of numbered 64-byte rows, the same shape Probe.lua uses for its own payload. */
export function rowsText(count) {
  const fill = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRST';
  const rows = [];
  for (let i = 1; i <= count / 64; i++) rows.push(String(i).padStart(7, '0') + '|' + fill);
  return rows.join('');
}

/** Installs the probe before the game starts. Returns what was written. */
export function install(gameDir, sourceDir, { run, slots }) {
  assertGameDir(gameDir);
  if (!/^[0-9a-f]{8}$/.test(run)) throw new Error('run must be 8 hex digits');
  if (!Number.isInteger(slots) || slots < MIN_SLOTS || slots > 9000) throw new Error(`slots must be ${MIN_SLOTS}..9000`);
  const { addons } = gamePaths(gameDir);
  const foreign = listForeign(addons);
  if (foreign.length > 0) {
    throw new Error(`These AddOns folders use the probe's name but are not its own; nothing was written: ${foreign.join(', ')}`);
  }

  makeFolder(addons, PROBE, fs.readFileSync(path.join(sourceDir, `${PROBE}.toc`), 'utf8').trimEnd().split(/\r?\n/));
  for (const file of ['Json.lua', 'Probe.lua']) {
    writeProbeFile(addons, PROBE, [file], fs.readFileSync(path.join(sourceDir, file)));
  }
  writeProbeFile(addons, PROBE, ['Config.lua'],
    `-- Written by probe/harness/probe.mjs install.\nWowCopilotProbeConfig = { run = ${luaString(run)}, slots = ${slots} }\n`);

  // Files for the signal test (E3). The ones named here exist at login; setupStageA changes them.
  fs.mkdirSync(path.join(addons, PROBE, 'sig'), { recursive: true });
  for (const name of ['s1.mp3', 's2.mp3', 's4.mp3', 's5.mp3']) writeProbeFile(addons, PROBE, ['sig', name], silentMp3());
  for (const name of ['t1.tga', 't2.tga', 't4.tga', 't5.tga']) writeProbeFile(addons, PROBE, ['sig', name], makeTga(4, 4, [255, 255, 255, 255]));
  for (const name of ['k1.txt', 'k2.txt']) writeProbeFile(addons, PROBE, ['sig', name], 'wow-copilot probe\n');
  for (const name of ['s3.mp3', 't3.tga', 'k3.txt']) removeProbeFile(addons, PROBE, ['sig', name]);

  // Two small addons whose files and TOC are edited after login (E1).
  makeFolder(addons, `${PROBE}_Edit`, toc('wow-copilot probe: edited after login', ['## X-Probe-Rev: 1'], ['A.lua']));
  writeProbeFile(addons, `${PROBE}_Edit`, ['A.lua'], 'WowCopilotProbeEdit_A = "initial"\n');
  removeProbeFile(addons, `${PROBE}_Edit`, ['B.lua']);
  makeFolder(addons, `${PROBE}_EditLoD`, toc('wow-copilot probe: load on demand, edited after login',
    ['## LoadOnDemand: 1', '## X-Probe-Rev: 1'], ['A.lua']));
  writeProbeFile(addons, `${PROBE}_EditLoD`, ['A.lua'], 'WowCopilotProbeEditLoD_A = "initial"\n');
  removeProbeFile(addons, `${PROBE}_EditLoD`, ['B.lua']);

  // Folders that must not exist at login (E1): remove leftovers of an earlier run.
  for (const name of [`${PROBE}_LateA`, `${PROBE}_LateB`, slotName(SLOT.late)]) removeOwned(addons, name);

  for (let n = 1; n <= slots; n++) makeSlot(addons, n);
  // Slots past the ring size from an earlier, larger run would confuse the counts.
  for (const name of listOwned(addons)) {
    const m = /_Slot_(\d{4})$/.exec(name);
    if (m && Number(m[1]) > slots) removeOwned(addons, name);
  }
  return { folders: listOwned(addons).length, slots };
}

function removeOwned(addons, name) {
  if (!ownership(addons, name).owned) return false;
  fs.rmSync(path.join(addons, name), { recursive: true, force: true });
  return true;
}

/** Removes every probe folder from AddOns. Returns the names removed and the names left alone. */
export function uninstall(gameDir) {
  assertGameDir(gameDir);
  const { addons } = gamePaths(gameDir);
  const removed = [];
  for (const name of listOwned(addons)) {
    if (removeOwned(addons, name)) removed.push(name);
  }
  return { removed, leftAlone: listForeign(addons) };
}

const MODULE_CODE = [
  'local count = 0',
  'local function tick()',
  '  count = count + 1',
  '  local frame = nil',
  '  return frame.missing',
  'end',
  'return tick()',
  '',
].join('\n');

/** Runs each named action and records whether it worked, so one failure does not hide the rest. */
function attempt(log, name, fn) {
  try {
    fn();
    log[name] = 'ok';
  } catch (error) {
    log[name] = `failed: ${error.message}`;
  }
}

/** Everything that changes on disk after the first login. Called when the probe says hello in stage A. */
export function setupStageA(gameDir, run) {
  const { addons } = gamePaths(gameDir);
  const log = {};
  // E1: edit a loaded file, add a file through the TOC, change TOC metadata.
  for (const [name, lod] of [[`${PROBE}_Edit`, false], [`${PROBE}_EditLoD`, true]]) {
    const prefix = lod ? 'WowCopilotProbeEditLoD' : 'WowCopilotProbeEdit';
    attempt(log, `${name}: edit A.lua`, () => writeProbeFile(addons, name, ['A.lua'], `${prefix}_A = "edited"\n`));
    attempt(log, `${name}: add B.lua`, () => writeProbeFile(addons, name, ['B.lua'], `${prefix}_B = "new-file"\n`));
    attempt(log, `${name}: edit TOC`, () => writeProbeFile(addons, name, [`${name}.toc`],
      toc(`wow-copilot probe: ${lod ? 'load on demand, ' : ''}edited after login`,
        [...(lod ? ['## LoadOnDemand: 1'] : []), '## X-Probe-Rev: 2'], ['A.lua', 'B.lua']).join('\n') + '\n'));
  }
  // E1: addon folders that did not exist at login.
  attempt(log, 'create LateA', () => {
    makeFolder(addons, `${PROBE}_LateA`, toc('wow-copilot probe: folder added after login', [], ['Main.lua']));
    writeProbeFile(addons, `${PROBE}_LateA`, ['Main.lua'], 'WowCopilotProbeLateA = "loaded"\n');
  });
  attempt(log, 'create LateB', () => {
    makeFolder(addons, `${PROBE}_LateB`, toc('wow-copilot probe: load-on-demand folder added after login',
      ['## LoadOnDemand: 1'], ['Main.lua']));
    writeProbeFile(addons, `${PROBE}_LateB`, ['Main.lua'], 'WowCopilotProbeLateB = "loaded"\n');
  });
  attempt(log, 'create late slot', () => {
    makeSlot(addons, SLOT.late);
    writeSlot(addons, SLOT.late, 'fresh', { run, note: 'slot folder created after login' });
  });

  // E2: slot files changed after login.
  attempt(log, 'slot fresh', () => writeSlot(addons, SLOT.fresh, 'fresh', { run, stage: 'A' }));
  attempt(log, 'slot empty', () => writeProbeFile(addons, slotName(SLOT.empty), ['Slot.lua'], ''));
  attempt(log, 'slot missing', () => removeProbeFile(addons, slotName(SLOT.missing), ['Slot.lua']));
  attempt(log, 'slot syntax', () => writeProbeFile(addons, slotName(SLOT.syntax), ['Slot.lua'], 'this is not lua (\n'));
  attempt(log, 'slot runtime', () => writeProbeFile(addons, slotName(SLOT.runtime), ['Slot.lua'],
    `WowCopilotProbe_Slot(${SLOT.runtime}, "before-error", nil)\nerror("WCP intentional slot error (E2)")\n`));
  attempt(log, 'slot ticking', () => writeSlot(addons, SLOT.ticking, 'tick', { count: 0 }));
  for (const [slot, size] of [[SLOT.big256k, 256 * 1024], [SLOT.big2m, 2 * 1024 * 1024]]) {
    attempt(log, `slot big ${size}`, () => {
      const text = rowsText(size);
      writeSlot(addons, slot, 'big', { len: text.length, sum: adler32(Buffer.from(text)), text });
    });
  }
  attempt(log, 'slot module', () => writeSlot(addons, SLOT.module, 'module',
    { name: 'Interface/AddOns/MyAddon/modules/Clock.lua', code: MODULE_CODE }));
  attempt(log, 'slot bom+crlf', () => writeProbeFile(addons, slotName(SLOT.bomcrlf), ['Slot.lua'],
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(slotLua(SLOT.bomcrlf, 'bom-crlf', { run }).replace(/\n/g, '\r\n'))])));

  // E3: files created, removed and rewritten after login.
  attempt(log, 'sig delete s2', () => removeProbeFile(addons, PROBE, ['sig', 's2.mp3']));
  attempt(log, 'sig create s3', () => writeProbeFile(addons, PROBE, ['sig', 's3.mp3'], silentMp3()));
  attempt(log, 'sig garbage s4', () => writeProbeFile(addons, PROBE, ['sig', 's4.mp3'], 'this is not audio\n'));
  attempt(log, 'sig rewrite t2', () => writeProbeFile(addons, PROBE, ['sig', 't2.tga'], makeTga(8, 8, [255, 255, 255, 255])));
  attempt(log, 'sig create t3', () => writeProbeFile(addons, PROBE, ['sig', 't3.tga'], makeTga(16, 16, [255, 255, 255, 255])));
  attempt(log, 'sig delete t4', () => removeProbeFile(addons, PROBE, ['sig', 't4.tga']));
  attempt(log, 'sig delete k2', () => removeProbeFile(addons, PROBE, ['sig', 'k2.txt']));
  attempt(log, 'sig create k3', () => writeProbeFile(addons, PROBE, ['sig', 'k3.txt'], 'wow-copilot probe\n'));
  return log;
}

/** Called over and over during stage A: files that keep changing while the probe samples them. */
export function toggleStageA(gameDir, count) {
  const { addons } = gamePaths(gameDir);
  const log = {};
  attempt(log, 'tick slot', () => writeSlot(addons, SLOT.ticking, 'tick', { count }));
  if (count % 5 === 0) {
    const phase = Math.floor(count / 5) % 2;
    attempt(log, 's5', () => (phase ? removeProbeFile(addons, PROBE, ['sig', 's5.mp3'])
      : writeProbeFile(addons, PROBE, ['sig', 's5.mp3'], silentMp3())));
    attempt(log, 't5', () => writeProbeFile(addons, PROBE, ['sig', 't5.tga'],
      makeTga(phase ? 8 : 4, phase ? 8 : 4, [255, 255, 255, 255])));
  }
  return log;
}

/** Slot files for the second UI session. Called when the probe says hello in stage B. */
export function setupStageB(gameDir, run) {
  const { addons } = gamePaths(gameDir);
  const log = {};
  attempt(log, 'slot fresh again', () => writeSlot(addons, SLOT.fresh, 'fresh', { run, stage: 'B' }));
  for (let n = SLOT.soakFirst; n <= SLOT.soakLast; n++) {
    attempt(log, `soak slot ${n}`, () => writeSlot(addons, n, 'soak', { id: n - SLOT.soakFirst + 1, wall: Date.now() }));
  }
  attempt(log, 'combat slot', () => writeSlot(addons, SLOT.combat, 'combat', { run }));
  return log;
}

function handshakeSlots() {
  return SLOT.handshake.flatMap((first) => Array.from({ length: SLOT.handshakeSize }, (_, i) => first + i));
}

/** Answers a hello: every handshake slot gets the same acknowledgement. */
export function writeAck(gameDir, ack) {
  const { addons } = gamePaths(gameDir);
  for (const n of handshakeSlots()) writeSlot(addons, n, 'ack', ack);
}

export function resetHandshake(gameDir) {
  const { addons } = gamePaths(gameDir);
  for (const n of handshakeSlots()) writeSlot(addons, n, 'initial', null);
}
