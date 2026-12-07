// Unit tests for the helper: node --test "tests/server/*.test.mjs"
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as addons from '../../server/lib/addons.mjs';
import { interfaceFromVersion, normalizeGameDir, readBuildInfo } from '../../server/lib/game.mjs';
import { acquireLock } from '../../server/lib/home.mjs';
import * as im from '../../server/lib/image.mjs';
import { Link, LinkError, estimatePolls, pollInterval } from '../../server/lib/link.mjs';
import { checkSideEffects } from '../../server/lib/sidefx.mjs';
import * as installed from '../../server/lib/installed.mjs';
import * as source from '../../server/lib/source.mjs';
import * as sync from '../../server/lib/sync.mjs';
import { TOOLS } from '../../server/lib/tools.mjs';
import { adler32 } from '../../server/lib/wire.mjs';
import * as workspace from '../../server/lib/workspace.mjs';

const ROOT = path.join(import.meta.dirname, '..', '..');
const BRIDGE_SOURCE = path.join(ROOT, 'addon', addons.BRIDGE);
const TEMPLATE = path.join(ROOT, 'templates', 'workspace');
const INSTALL = { ring: 50, interfaceVersion: 16001, installId: '0123abcd' };

function temp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function fakeGame() {
  const base = temp('wcp-unit-');
  const game = path.join(base, 'World of Warcraft', '_forever_');
  fs.mkdirSync(path.join(game, 'Interface', 'AddOns'), { recursive: true });
  fs.mkdirSync(path.join(game, 'Logs'), { recursive: true });
  fs.mkdirSync(path.join(game, 'WTF', 'Account', 'TEST', 'SavedVariables'), { recursive: true });
  fs.writeFileSync(path.join(base, 'World of Warcraft', '.build.info'),
    'Branch!STRING:0|Active!DEC:1|Version!STRING:0|Product!STRING:0\nus|1|12.0.5.60000|wow\nus|1|1.60.1.71309|wowf\n');
  return game;
}

/** A log line as the bridge would write it. */
function frame(session, seq, body) {
  const json = JSON.stringify({ v: 1, s: session, q: seq, ...body });
  const now = new Date();
  const stamp = `${now.getMonth() + 1}/${now.getDate()} ${now.toTimeString().slice(0, 8)}.${String(now.getMilliseconds()).padStart(3, '0')}`;
  return `${stamp}  [N][Lua] WCP2 ${session} ${seq} 1/1 ${Buffer.from(json).toString('hex')} ${adler32(Buffer.from(json))}\n`;
}

const hello = (session, cursor = 0) => frame(session, 1, {
  t: 'hello', c: cursor, a: 0, d: { why: 'knock', ring: 50, schedule: [[10, 0.5], [90, 2], [600, 10]], dormant: 30, reserve: 5 },
});

test('the game version gives the interface number', () => {
  assert.equal(interfaceFromVersion('1.60.1.71309'), 16001);
  assert.equal(interfaceFromVersion('12.0.5.60000'), 120005);
  assert.equal(interfaceFromVersion('nonsense'), null);
  const game = fakeGame();
  assert.deepEqual(readBuildInfo(game), { version: '1.60.1.71309', build: 71309, interface: 16001 });
  assert.equal(normalizeGameDir(path.dirname(game)), game, 'the folder above the flavour folder is accepted');
});

test('install writes only its own folders and uninstall removes only those', () => {
  const game = fakeGame();
  const dir = path.join(game, 'Interface', 'AddOns');
  fs.mkdirSync(path.join(dir, 'OtherAddon'));
  fs.writeFileSync(path.join(dir, 'OtherAddon', 'OtherAddon.toc'), '## Interface: 16001\n');
  const result = addons.installBridge(game, BRIDGE_SOURCE, INSTALL);
  assert.equal(result.folders, 51);
  assert.match(fs.readFileSync(path.join(dir, 'WowCopilot', 'Config.lua'), 'utf8'), /install = "0123abcd", ring = 50/);
  assert.equal(fs.readFileSync(path.join(dir, 'WowCopilot_Slot_0007', 'Slot.lua'), 'utf8'), addons.emptySlotLua(7));
  assert.deepEqual(addons.installedBridge(game), { installed: true, version: addons.shippedBridgeVersion(BRIDGE_SOURCE), interface: 16001, install: '0123abcd', ring: 50, slots: 50 });
  // A smaller ring removes the slots that are no longer part of it.
  assert.throws(() => addons.installBridge(game, BRIDGE_SOURCE, { ...INSTALL, ring: 10 }), /ring size must be/);
  const removed = addons.uninstallBridge(game);
  assert.equal(removed.removed.length, 51);
  assert.deepEqual(fs.readdirSync(dir), ['OtherAddon']);
});

test('a folder with a wow-copilot name but without its marker is never touched', () => {
  const game = fakeGame();
  const dir = path.join(game, 'Interface', 'AddOns');
  const foreign = path.join(dir, 'WowCopilot_Slot_0003');
  fs.mkdirSync(foreign);
  fs.writeFileSync(path.join(foreign, 'keep.txt'), 'mine');
  assert.throws(() => addons.installBridge(game, BRIDGE_SOURCE, INSTALL), /not its own; nothing was written/);
  assert.deepEqual(fs.readdirSync(dir), ['WowCopilot_Slot_0003']);
  assert.deepEqual(addons.uninstallBridge(game), { removed: [], leftAlone: ['WowCopilot_Slot_0003'] });
  assert.equal(fs.readFileSync(path.join(foreign, 'keep.txt'), 'utf8'), 'mine');
  assert.throws(() => addons.writeOwnedFile(dir, 'OtherAddon', ['x.lua'], ''), /not wow-copilot's/);
  assert.throws(() => addons.writeOwnedFile(dir, 'WowCopilot', ['..', 'x.lua'], ''), /unsafe file name/);
});

test('a link named like the bridge is never followed', () => {
  const game = fakeGame();
  const dir = path.join(game, 'Interface', 'AddOns');
  const target = temp('wcp-target-');
  fs.writeFileSync(path.join(target, 'WowCopilot.toc'), `## Interface: 16001\n${addons.MARK}bridge\n`);
  fs.writeFileSync(path.join(target, 'keep.txt'), 'mine');
  fs.symlinkSync(target, path.join(dir, 'WowCopilot'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(addons.ownership(dir, 'WowCopilot').owned, false);
  assert.throws(() => addons.installBridge(game, BRIDGE_SOURCE, INSTALL), /not its own/);
  assert.deepEqual(addons.uninstallBridge(game).removed, []);
  assert.equal(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'mine');
});

test('a workspace is created, linked and unlinked without touching anything else', () => {
  const game = fakeGame();
  const dir = path.join(game, 'Interface', 'AddOns');
  const root = path.join(temp('wcp-ws-'), 'my-ui');
  const made = workspace.scaffold(TEMPLATE, root, { addon: 'My-UI', title: 'My UI', interfaceVersion: 16001 });
  assert.ok(made.files.includes('.gitignore') && made.files.includes(path.join('My-UI', 'My-UI.toc')));
  const toc = fs.readFileSync(path.join(root, 'My-UI', 'My-UI.toc'), 'utf8');
  assert.match(toc, /## Interface: 16001\n## Title: My UI\n/);
  assert.match(toc, /## SavedVariables: My_UIDB\n/);
  const runtime = fs.readFileSync(path.join(root, 'My-UI', 'Runtime.lua'), 'utf8');
  assert.ok(!runtime.includes('{{'), 'every placeholder is filled in');
  assert.match(runtime, /SLASH_MY_UI1 = "\/myui"/);
  assert.throws(() => workspace.scaffold(TEMPLATE, root, { addon: 'Other', interfaceVersion: 16001 }), /already a wow-copilot workspace/);
  assert.throws(() => workspace.scaffold(TEMPLATE, game, { addon: 'Other', interfaceVersion: 16001 }), /not empty/);
  for (const reserved of ['WowCopilot', 'wowcopilot', 'WowCopilot_Slot_0001', 'WOWCOPILOT_Mine', 'Blizzard_UI']) {
    assert.throws(() => workspace.scaffold(TEMPLATE, path.join(root, 'x'), { addon: reserved, interfaceVersion: 16001 }), /reserved/);
  }
  const values = workspace.templateValues('WoWCopilotUI', null, 16001, '/Copilot');
  assert.deepEqual([values.SLASH, values.SLASHKEY, values.DB], ['copilot', 'WOWCOPILOTUI', 'WoWCopilotUIDB']);
  assert.throws(() => workspace.templateValues('UI', null, 16001, 'has space'), /slash command/);

  const found = workspace.findWorkspace(path.join(root, 'My-UI', 'modules'));
  assert.equal(found.root, root);
  assert.deepEqual(addons.linkWorkspace(game, 'My-UI', found.addonDir), { linked: true, already: false });
  assert.deepEqual(addons.linkWorkspace(game, 'My-UI', found.addonDir), { linked: true, already: true });
  assert.ok(fs.existsSync(path.join(dir, 'My-UI', 'Runtime.lua')), 'the game sees the workspace files through the link');

  // Something real with the same name is never replaced, and never removed.
  fs.mkdirSync(path.join(dir, 'Real'));
  fs.writeFileSync(path.join(dir, 'Real', 'Real.toc'), '');
  const other = path.join(temp('wcp-ws-'), 'Real');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'Real.toc'), '');
  assert.throws(() => addons.linkWorkspace(game, 'Real', other), /already exists and is not a link/);
  assert.equal(addons.unlinkWorkspace(game, 'Real', other).unlinked, false);
  assert.ok(fs.existsSync(path.join(dir, 'Real', 'Real.toc')));

  assert.deepEqual(addons.unlinkWorkspace(game, 'My-UI', found.addonDir), { unlinked: true });
  assert.ok(!fs.existsSync(path.join(dir, 'My-UI')));
  assert.ok(fs.existsSync(path.join(root, 'My-UI', 'Runtime.lua')), 'removing the link leaves the workspace alone');
});

test('the TOC follows the modules folder', () => {
  const root = path.join(temp('wcp-ws-'), 'ui');
  workspace.scaffold(TEMPLATE, root, { addon: 'UI', interfaceVersion: 16001 });
  const found = workspace.findWorkspace(root);
  assert.deepEqual(workspace.syncToc(found), { changed: false, modules: [], added: [], removed: [] });
  fs.writeFileSync(path.join(found.addonDir, 'modules', 'Clock.lua'), '');
  fs.mkdirSync(path.join(found.addonDir, 'modules', 'bags'));
  fs.writeFileSync(path.join(found.addonDir, 'modules', 'bags', 'Sort.lua'), '');
  fs.writeFileSync(path.join(found.addonDir, 'modules', 'notes.txt'), '');
  const first = workspace.syncToc(found);
  assert.deepEqual(first.added, ['modules\\bags\\Sort.lua', 'modules\\Clock.lua']);
  assert.match(fs.readFileSync(found.toc, 'utf8'), /modules:begin\nmodules\\bags\\Sort\.lua\nmodules\\Clock\.lua\n# wow-copilot:modules:end/);
  fs.rmSync(path.join(found.addonDir, 'modules', 'Clock.lua'));
  const second = workspace.syncToc(found);
  assert.deepEqual([second.changed, second.removed], [true, ['modules\\Clock.lua']]);
  assert.equal(workspace.syncToc(found).changed, false);
});

test('side effects are recognised by name', () => {
  const categories = (code) => checkSideEffects(code).map((f) => f.category);
  assert.deepEqual(categories('return Minimap:GetHeight(), C_CurrencyInfo.GetCurrencyInfo(1)'), []);
  assert.deepEqual(categories('SendChatMessage("hi")'), ['chat']);
  assert.deepEqual(categories('local f = _G["SendMail"]'), ['mail']);
  assert.deepEqual(categories('C_CVar.SetCVar("x", 1)'), ['settings']);
  assert.deepEqual(categories('frame:SetBinding("x")'), [], 'a method of something else is not the global');
  assert.deepEqual(categories('CastSpellByName("x"); C_UI.Reload()'), ['gameplay', 'session']);
});

test('the slot loads are estimated from above', () => {
  // After a message: 1 s, then gaps growing by 1.3, capped at 5 s, then 10 s, then 30 s.
  assert.deepEqual([0, 0.9, 1, 2.3, 10, 90, 600, 660].map((s) => estimatePolls(s)), [0, 0, 1, 2, 5, 21, 81, 83]);
  assert.deepEqual([0, 1.5, 100, 300, 1000].map((s) => Math.round(pollInterval(s) * 10) / 10), [1, 1.3, 5, 10, 30]);
  // Version 0.1 of the bridge announced fixed rates instead.
  const old = { schedule: [[10, 0.5], [90, 2], [600, 10]], dormant: 30 };
  assert.deepEqual([10, 90, 600, 660].map((s) => estimatePolls(s, old)), [20, 60, 111, 113]);
  assert.deepEqual([5, 50, 300, 1000].map((s) => pollInterval(s, old)), [0.5, 2, 10, 30]);
});

test('pictures are cut out, shrunk and written as PNG', () => {
  // 64 x 48, grey, with a red block at columns 20..39, rows 10..29.
  const image = { width: 64, height: 48, data: Buffer.alloc(64 * 48 * 4, 60) };
  for (let y = 10; y < 30; y++) for (let x = 20; x < 40; x++) image.data.set([255, 0, 0, 255], (y * 64 + x) * 4);
  const cut = im.crop(image, { left: 20, top: 10, width: 20, height: 20 });
  assert.deepEqual([cut.width, cut.height, ...cut.data.subarray(0, 3), ...cut.data.subarray(-4, -1)], [20, 20, 255, 0, 0, 255, 0, 0]);
  const small = im.shrink(image, 2);
  assert.deepEqual([small.width, small.height, ...small.data.subarray((5 * 32 + 10) * 4, (5 * 32 + 10) * 4 + 3)], [32, 24, 255, 0, 0]);
  const back = im.decodePng(im.encodePng(image));
  assert.deepEqual([back.width, back.height], [64, 48]);
  assert.ok(back.data.equals(Buffer.from(image.data).fill(255, 0, 0)) || [...back.data].every((v, i) => (i % 4 === 3 ? v === 255 : v === image.data[i])));
  // A frame at left 100, bottom 200, 256 x 128 on the 768-high scaled screen, in a 1080-high picture.
  assert.deepEqual(im.frameBox([100, 200, 256, 128], 1920, 1080), { left: 140, top: 618, width: 361, height: 181 });
  assert.deepEqual(im.frameBox([100, 200, 256, 128], 1920, 1080, 2000), { left: 0, top: 0, width: 1920, height: 1080 }, 'padding stops at the edge');
  assert.equal(im.frameBox([5000, 200, 10, 10], 1920, 1080), null, 'a frame off the screen has no box');
});

test('the helper knows which files the game already has', () => {
  const root = path.join(temp('wcp-ws-'), 'ui');
  workspace.scaffold(TEMPLATE, root, { addon: 'UI', interfaceVersion: 16001 });
  const found = workspace.findWorkspace(root);
  const home = temp('wcp-home-');
  const write = (rel, text) => fs.writeFileSync(path.join(found.addonDir, rel), text);
  write('modules/Clock.lua', '-- one\n');
  // The interface loaded a moment from now: everything on disk is older, so the game has it.
  const hello = { session: 'aaaa1111', stamp: Date.now() + 5000, up: 2 };
  let state = sync.ensureApplied(home, found, hello);
  assert.deepEqual(sync.pendingChanges(found, state), { changed: [], removed: [] });

  // Files written after the load are not in the game.
  const later = new Date(Date.now() + 60000);
  write('modules/Clock.lua', '-- two\n');
  write('modules/New.lua', '-- new\n');
  write('Runtime.lua', '-- changed\n');
  for (const rel of ['modules/Clock.lua', 'modules/New.lua', 'Runtime.lua']) fs.utimesSync(path.join(found.addonDir, rel), later, later);
  assert.deepEqual(sync.pendingChanges(found, state).changed.sort(), ['Runtime.lua', 'modules/Clock.lua', 'modules/New.lua']);
  assert.deepEqual(sync.pendingChanges(found, state).changed.filter(sync.isModuleFile).sort(), ['modules/Clock.lua', 'modules/New.lua']);

  // What the helper sent is in the game until the file changes again.
  state.files['modules/Clock.lua'] = sync.hashFile(path.join(found.addonDir, 'modules/Clock.lua'));
  sync.saveApplied(home, found, state);
  state = sync.ensureApplied(home, found, hello);
  assert.ok(!sync.pendingChanges(found, state).changed.includes('modules/Clock.lua'));
  write('modules/Clock.lua', '-- three\n');
  assert.ok(sync.pendingChanges(found, state).changed.includes('modules/Clock.lua'));

  // The TOC's module list may change without a reload; anything else in it may not.
  workspace.syncToc(found);
  assert.ok(!sync.pendingChanges(found, state).changed.includes('UI.toc'));
  fs.appendFileSync(found.toc, '## X-Extra: 1\n');
  assert.ok(sync.pendingChanges(found, state).changed.includes('UI.toc'));

  // A module the game still runs, whose file is gone.
  state.modules = [{ name: 'Old', file: 'modules/Old.lua' }, { name: 'Clock', file: 'modules/Clock.lua' }];
  assert.deepEqual(sync.pendingChanges(found, state).removed, ['modules/Old.lua']);

  // A reload starts over.
  assert.deepEqual(sync.ensureApplied(home, found, { session: 'bbbb2222', stamp: Date.now(), up: 1 }).files, {});
});

test('an untouched runtime is brought up to date and a changed one is left alone', () => {
  const root = path.join(temp('wcp-ws-'), 'ui');
  workspace.scaffold(TEMPLATE, root, { addon: 'My-UI', title: 'My UI', interfaceVersion: 16001, slash: 'mine' });
  let found = workspace.findWorkspace(root);
  const history = path.join(ROOT, 'templates', 'runtime-history');
  assert.equal(workspace.upgradeRuntime(TEMPLATE, history, found, 16001).status, 'current');

  // A workspace made by version 1: the old runtime, and no notes about it in wow-copilot.json.
  const values = workspace.templateValues('My-UI', 'My UI', 16001, 'mine');
  const old = fs.readFileSync(path.join(history, '1.lua'), 'utf8').replace(/\{\{([A-Z]+)\}\}/g, (whole, key) => values[key] ?? whole);
  const runtime = path.join(found.addonDir, 'Runtime.lua');
  fs.writeFileSync(runtime, old.replace(/\n/g, '\r\n'));
  fs.writeFileSync(path.join(root, 'wow-copilot.json'), JSON.stringify({ v: 1, addon: 'My-UI' }));
  found = workspace.findWorkspace(root);
  assert.deepEqual(workspace.upgradeRuntime(TEMPLATE, history, found, 16001), { status: 'updated', from: '1', version: '4' });
  assert.match(fs.readFileSync(runtime, 'utf8'), /SLASH_MY_UI1 = "\/mine"/, 'the slash command survives');
  found = workspace.findWorkspace(root);
  assert.equal(workspace.upgradeRuntime(TEMPLATE, history, found, 16001).status, 'current');

  fs.appendFileSync(runtime, '-- my own change\n');
  fs.writeFileSync(path.join(root, 'wow-copilot.json'), JSON.stringify({ v: 1, addon: 'My-UI', runtime: { sha256: 'something else' } }));
  found = workspace.findWorkspace(root);
  assert.equal(workspace.upgradeRuntime(TEMPLATE, history, found, 16001).status, 'modified');
  assert.match(fs.readFileSync(runtime, 'utf8'), /my own change/);
});

const hasLuacheck = spawnSync('luacheck --version', { shell: true }).status === 0;

test('the lint hook speaks up only about Lua errors in a workspace', { skip: !hasLuacheck }, () => {
  const root = path.join(temp('wcp-ws-'), 'ui');
  workspace.scaffold(TEMPLATE, root, { addon: 'UI', interfaceVersion: 16001 });
  const hook = (file) => spawnSync(process.execPath, [path.join(ROOT, 'hooks', 'lint.mjs')], {
    input: JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: file } }), encoding: 'utf8',
  });
  const good = path.join(root, 'UI', 'modules', 'Good.lua');
  fs.writeFileSync(good, 'local ADDON, ns = ...\nlocal M = ns.NewModule("Good")\nfunction M:OnEnable() end\n');
  assert.equal(hook(good).status, 0);
  const bad = path.join(root, 'UI', 'modules', 'Bad.lua');
  fs.writeFileSync(bad, 'local ADDON, ns = ...\nfunction (\n');
  const result = hook(bad);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /luacheck found 1 error.*Bad\.lua:2/s);
  const elsewhere = path.join(temp('wcp-other-'), 'x.lua');
  fs.writeFileSync(elsewhere, 'function (\n');
  assert.equal(hook(elsewhere).status, 0, 'a file outside any workspace is none of its business');
  assert.equal(hook(path.join(root, 'README.md')).status, 0);
});

test('a command is written ahead of the bridge and its reply is read from the log', async () => {
  const game = fakeGame();
  const home = temp('wcp-home-');
  const log = path.join(game, 'Logs', 'General.log');
  addons.installBridge(game, BRIDGE_SOURCE, INSTALL);
  fs.writeFileSync(log, '12/6 12:34:56.789  [N][Connection] Client connection initialized\n' + hello('aaaa1111', 4));
  const link = new Link({ gameDir: game, home });
  try {
    const known = await link.connect({ timeoutMs: 500 });
    assert.deepEqual([known.session, known.cursor, known.ring], ['aaaa1111', 4, 50]);

    // The bridge answers a moment later.
    setTimeout(() => fs.appendFileSync(log, frame('aaaa1111', 2, { t: 'reply', c: 6, a: 1, d: { id: 1, kind: 'ping', ok: true, pong: true } })), 300);
    const reply = await link.request({ kind: 'ping' }, { timeoutMs: 3000 });
    assert.equal(reply.pong, true);
    const slot = (n) => fs.readFileSync(path.join(game, 'Interface', 'AddOns', addons.slotName(n), 'Slot.lua'), 'utf8');
    assert.equal(slot(4), addons.emptySlotLua(4), 'a slot the bridge has already loaded is left alone');
    assert.match(slot(5), /WowCopilot_Receive\(5, \{ \["v"\] = 1, \["s"\] = "aaaa1111", \["cmds"\] = \{ \{ \["id"\] = 1, \["exp"\] = \d+, \["kind"\] = "ping" \} \} \}\)/);
    assert.match(slot(8), /\["id"\] = 1/, 'the slots after the next one hold the command too');

    // No answer: the command is taken back out, so it cannot run later.
    await assert.rejects(link.request({ kind: 'eval', code: 'x = 1' }, { timeoutMs: 300 }), (error) => error instanceof LinkError && error.code === 'timeout');
    assert.equal(slot(7), addons.emptySlotLua(7));
    assert.ok(!slot(8).includes('x = 1'));

    // A saved file newer than the last message means that session is over.
    fs.writeFileSync(path.join(game, 'WTF', 'Account', 'TEST', 'SavedVariables', 'WowCopilot.lua'), 'WowCopilotDB = {}\n');
    fs.utimesSync(path.join(game, 'WTF', 'Account', 'TEST', 'SavedVariables', 'WowCopilot.lua'), new Date(Date.now() + 5000), new Date(Date.now() + 5000));
    assert.equal(link.known, null);
  } finally {
    link.close();
  }
});

test('with no word from the game the helper knocks on every slot, then gives up', async () => {
  const game = fakeGame();
  const home = temp('wcp-home-');
  addons.installBridge(game, BRIDGE_SOURCE, INSTALL);
  const link = new Link({ gameDir: game, home });
  try {
    await assert.rejects(link.connect({ timeoutMs: 200 }), (error) => error instanceof LinkError && error.code === 'no-answer');
    for (const n of [1, 25, 50]) {
      assert.match(fs.readFileSync(path.join(game, 'Interface', 'AddOns', addons.slotName(n), 'Slot.lua'), 'utf8'), /\["knock"\] = "[0-9a-f]{8}", \["wall"\] = \d+/);
    }
  } finally {
    link.close();
  }
  // The lock: a helper that is still running keeps others out; one that is gone does not.
  const lock = path.join(home, 'lock.json');
  assert.ok(!fs.existsSync(lock), 'closing the link gives the lock back');
  fs.writeFileSync(lock, JSON.stringify({ pid: process.ppid, at: Date.now() }));
  assert.throws(() => acquireLock(home), /already driving the game/);
  fs.writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 12345, at: Date.now() }));
  acquireLock(home)();
  assert.ok(!fs.existsSync(lock));
});

test('the MCP server answers the handshake and runs a tool', async () => {
  const home = temp('wcp-home-');
  const server = spawn(process.execPath, [path.join(ROOT, 'server', 'mcp.mjs')], {
    env: { ...process.env, WOW_COPILOT_HOME: home, CLAUDE_PROJECT_DIR: home }, stdio: ['pipe', 'pipe', 'inherit'],
  });
  const replies = new Map();
  let buffered = '';
  server.stdout.on('data', (chunk) => {
    buffered += chunk;
    for (;;) {
      const end = buffered.indexOf('\n');
      if (end === -1) break;
      const message = JSON.parse(buffered.slice(0, end));
      buffered = buffered.slice(end + 1);
      replies.get(message.id)?.(message);
    }
  });
  const call = (id, method, params) => new Promise((resolve) => {
    replies.set(id, resolve);
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  try {
    const init = await call(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    assert.equal(init.result.protocolVersion, '2025-03-26');
    assert.equal(init.result.serverInfo.name, 'wow-copilot');
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const tools = await call(2, 'tools/list');
    const names = tools.result.tools.map((t) => t.name);
    assert.deepEqual(names, TOOLS.map((t) => t.name), 'the server offers every tool the helper defines');
    for (const expected of ['wow_status', 'wow_apply', 'wow_inspect', 'wow_screenshot', 'wow_errors', 'wow_eval', 'wow_source', 'wow_addons', 'wow_savedvars']) {
      assert.ok(names.includes(expected), expected);
    }
    for (const name of names) assert.match(name, /^wow_[a-z]+$/);
    for (const tool of tools.result.tools) assert.equal(tool.inputSchema.type, 'object');
    const status = await call(3, 'tools/call', { name: 'wow_status', arguments: {} });
    assert.match(status.result.content[0].text, /not set up/);
    const blocked = await call(4, 'tools/call', { name: 'wow_eval', arguments: { code: 'x = 1' } });
    assert.equal(blocked.result.isError, true, 'a tool that needs the game says so when nothing is set up');
    const unknown = await call(5, 'no/such/method');
    assert.equal(unknown.error.code, -32601);
  } finally {
    server.stdin.end();
  }
});

const hasGit = spawnSync('git', ['--version']).status === 0;

test('the interface source is fetched, updated, searched and read', { skip: !hasGit }, () => {
  // A stand-in for the public mirror: a local repository with a "forever" branch.
  const remote = temp('wcp-mirror-');
  const run = (...args) => {
    const done = spawnSync('git', args, { cwd: remote, encoding: 'utf8' });
    assert.equal(done.status, 0, done.stderr);
  };
  const minimap = path.join(remote, 'Interface', 'AddOns', 'Blizzard_Minimap');
  run('init', '-q', '-b', 'forever');
  run('config', 'user.email', 'test@example.invalid');
  run('config', 'user.name', 'Test');
  fs.mkdirSync(minimap, { recursive: true });
  fs.writeFileSync(path.join(minimap, 'Minimap.lua'), ['function Minimap_OnLoad(self)', '  self:RegisterEvent("PLAYER_ENTERING_WORLD")', 'end', ''].join('\n'));
  fs.writeFileSync(path.join(minimap, 'Minimap.xml'), '<Ui><Frame name="MinimapCluster"/></Ui>');
  fs.writeFileSync(path.join(minimap, 'art.blp'), 'not text: MinimapCluster');
  run('add', '-A');
  run('commit', '-q', '-m', '1.60.1 (71309)');

  const dir = path.join(temp('wcp-home-'), 'sources', 'copy');
  assert.deepEqual(source.sourceStatus(dir), { present: false });
  const first = source.fetchSource(dir, { url: remote, branch: 'forever' });
  assert.deepEqual([first.first, first.version, first.build], [true, '1.60.1', 71309]);

  const found = source.searchSource(dir, { pattern: 'minimap_onload|MinimapCluster' });
  assert.deepEqual(found.hits.map((hit) => `${hit.file}:${hit.line}`),
    ['Interface/AddOns/Blizzard_Minimap/Minimap.lua:1', 'Interface/AddOns/Blizzard_Minimap/Minimap.xml:1']);
  assert.equal(found.files, 2, 'only Lua, XML and TOC files are searched');
  assert.equal(source.searchSource(dir, { pattern: 'Minimap', within: '.xml' }).total, 1);
  assert.throws(() => source.searchSource(dir, { pattern: '(' }), /regular expression/);
  const part = source.readSource(dir, 'Interface/AddOns/Blizzard_Minimap/Minimap.lua', { line: 2, lines: 1 });
  assert.deepEqual([part.from, part.to, part.total, part.lines], [2, 2, 4, ['  self:RegisterEvent("PLAYER_ENTERING_WORLD")']]);
  assert.throws(() => source.readSource(dir, '../outside.lua'), /leaves the interface source/);

  // The game is patched, and the mirror follows.
  fs.appendFileSync(path.join(minimap, 'Minimap.lua'), '-- patched');
  run('commit', '-q', '-am', '1.60.2 (71400)');
  const second = source.fetchSource(dir, { url: remote, branch: 'forever' });
  assert.deepEqual([second.first, second.updated, second.build], [false, true, 71400]);
  assert.equal(source.fetchSource(dir, { url: remote, branch: 'forever' }).updated, false);

  // A folder that is something else is never touched.
  const other = temp('wcp-other-');
  fs.writeFileSync(path.join(other, 'mine.txt'), 'mine');
  assert.throws(() => source.fetchSource(other, { url: remote, branch: 'forever' }), /not a copy of the interface source/);
  assert.throws(() => source.fetchSource(dir, { url: `${remote}-elsewhere`, branch: 'forever' }), /was left alone/);
  assert.equal(fs.readFileSync(path.join(other, 'mine.txt'), 'utf8'), 'mine');
});

test('installed addons and their saved data are read from disk', () => {
  const game = fakeGame();
  const dir = path.join(game, 'Interface', 'AddOns');
  // An addon with a Forever manifest next to a stub for other clients, as some addons ship them.
  fs.mkdirSync(path.join(dir, 'Quests'));
  fs.writeFileSync(path.join(dir, 'Quests', 'Quests.toc'), ['## Interface: 00000', '## Title: Quests|cFFFF0000 not supported|r', ''].join('\n'));
  fs.writeFileSync(path.join(dir, 'Quests', 'Quests_Forever.toc'), ['## Interface: 16001', '## Title: |cffe6b85cQuest|rs', '## Notes: Shows quests.',
    '## Version: 1.2', '## SavedVariables: QuestsDB, QuestsLog', '## SavedVariablesPerCharacter: QuestsCharDB', '## OptionalDeps: Maps, Other', '',
    '# a comment', 'Libs/Lib.lua', 'Core.lua', ''].join('\n'));
  addons.installBridge(game, BRIDGE_SOURCE, INSTALL);

  const all = installed.listAddons(game);
  assert.deepEqual(all.map((a) => a.name), ['Quests', 'WowCopilot'], 'the slots are not addons to anyone else');
  const quests = all[0];
  assert.deepEqual([quests.toc, quests.title, quests.version, quests.interface], ['Quests_Forever.toc', 'Quests', '1.2', '16001']);
  assert.deepEqual([quests.saved, quests.savedPerCharacter, quests.optional, quests.files],
    [['QuestsDB', 'QuestsLog'], ['QuestsCharDB'], ['Maps', 'Other'], ['Libs/Lib.lua', 'Core.lua']]);
  assert.equal(installed.describeAddon(game, 'Nothing'), null);
  assert.equal(installed.plain('|cffe6b85cBig|rMap'), 'BigMap');

  const account = path.join(game, 'WTF', 'Account', 'TEST');
  fs.writeFileSync(path.join(account, 'SavedVariables', 'Quests.lua'), ['QuestsDB = {', '\t["characters"] = {', '\t\t["Ann"] = {',
    '\t\t\t["skills"] = {', '\t\t\t\t"Mining", -- [1]', '\t\t\t\t"Cooking", -- [2]', '\t\t\t},', '\t\t\t["level"] = 12,', '\t\t},', '\t},',
    `\t["note"] = "caf${String.fromCharCode(92)}195${String.fromCharCode(92)}169",`, '}', 'QuestsLog = nil', ''].join('\n'));
  fs.mkdirSync(path.join(account, 'Realm', 'Ann', 'SavedVariables'), { recursive: true });
  fs.writeFileSync(path.join(account, 'Realm', 'Ann', 'SavedVariables', 'Quests.lua'), ['QuestsCharDB = {', '\t["done"] = true,', '}', ''].join('\n'));

  const files = installed.savedFiles(game, 'Quests');
  assert.deepEqual(files.map((f) => f.scope).sort(), ['Ann on Realm', 'account']);
  const data = installed.readSaved(files.find((f) => f.scope === 'account').file);
  assert.equal(installed.follow(data.QuestsDB, 'characters.Ann.skills.2'), 'Cooking', 'list positions count from 1, as in Lua');
  assert.equal(installed.follow(data.QuestsDB, 'characters.Bob'), undefined);
  assert.equal(installed.summarize(data.QuestsDB.note), JSON.stringify('caf' + String.fromCharCode(233)));
  assert.match(installed.summarize(data.QuestsDB, { depth: 2 }), /characters = \{ -- table with 1 keys\n {4}Ann = <table with 2 keys>,/);
});
