// Setting up on other people's computers: finding the game, several game folders and
// accounts, settings from earlier versions, and a setup that says what it will do first.
//   node --test "tests/server/*.test.mjs"
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as addons from '../../plugins/wow-copilot/server/lib/addons.mjs';
import * as game from '../../plugins/wow-copilot/server/lib/game.mjs';
import { acquireLock, gameKey, loadConfig, saveConfig } from '../../plugins/wow-copilot/server/lib/home.mjs';
import { Link } from '../../plugins/wow-copilot/server/lib/link.mjs';
import { findSavedVariables, savedVariablesByAccount } from '../../plugins/wow-copilot/server/lib/savedvars.mjs';
import { Context, callTool, notices } from '../../plugins/wow-copilot/server/lib/tools.mjs';
import * as workspace from '../../plugins/wow-copilot/server/lib/workspace.mjs';
import { PLUGIN, ROOT, fakeGame, temp } from './kit.mjs';

const addonsDir = (gameDir) => path.join(gameDir, 'Interface', 'AddOns');

/** Adds another client next to a fake Forever folder. */
function addFlavor(foreverDir, folder) {
  const dir = path.join(path.dirname(foreverDir), folder);
  fs.mkdirSync(addonsDir(dir), { recursive: true });
  return dir;
}

/** Runs `fn` with the helper told to look for games in these World of Warcraft folders only. */
async function lookingIn(bases, fn) {
  const before = process.env.WOW_COPILOT_GAME_BASES;
  process.env.WOW_COPILOT_GAME_BASES = bases.join(path.delimiter);
  try {
    return await fn();
  } finally {
    process.env.WOW_COPILOT_GAME_BASES = before;
  }
}

function context(home, projectDir, scale) {
  return new Context({ home, pluginRoot: PLUGIN, projectDir: projectDir || home, scale });
}

const hasGit = spawnSync('git', ['--version']).status === 0;
const gitIn = (root, ...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' }).stdout.trim();

/** Runs `fn` with some environment variables set, and puts the old values back. */
async function withEnv(values, fn) {
  const before = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('a game installed somewhere unusual is found through the launcher\'s own list', { skip: process.platform !== 'win32' }, () => {
  const short = path.dirname(fakeGame());
  // A folder name long enough that its length takes two bytes in the launcher's file.
  const long = path.join(temp('wcp-long-'), 'x'.repeat(140), 'World of Warcraft');
  fs.mkdirSync(addonsDir(path.join(long, '_forever_')), { recursive: true });
  const text = (value) => {
    const bytes = Buffer.from(value.replace(/\\/g, '/'), 'utf8');
    const length = bytes.length < 128 ? [bytes.length] : [(bytes.length & 0x7f) | 0x80, bytes.length >> 7];
    return Buffer.concat([Buffer.from([0x0a, ...length]), bytes]);
  };
  const db = path.join(temp('wcp-db-'), 'product.db');
  fs.writeFileSync(db, Buffer.concat([
    Buffer.from([0x0a, 0x04, 0x77, 0x6f, 0x77, 0x66]), text(short), Buffer.from([0x12, 0x02, 0x65, 0x6e]),
    text(long), text('C:/No Such Folder/World of Warcraft'), Buffer.from('Z:/cut short'),
  ]));
  const found = game.launcherInstallPaths(db);
  assert.ok(found.some((dir) => game.sameDir(dir, short)), 'a path whose length fits in one byte');
  assert.ok(found.some((dir) => game.sameDir(dir, long)), 'a path whose length takes two bytes');
  assert.ok(!found.some((dir) => dir.includes('cut short')), 'text that is not a whole entry is not taken for a path');
  assert.deepEqual(game.launcherInstallPaths(path.join(temp('wcp-db-'), 'missing.db')), []);
});

test('only a Forever folder is set up; other clients are named and left alone', async () => {
  const forever = fakeGame();
  const base = path.dirname(forever);
  const retail = addFlavor(forever, '_retail_');
  addFlavor(forever, '_classic_era_');
  fs.mkdirSync(path.join(base, 'Data'));

  assert.deepEqual(game.flavorsIn(base).map((flavor) => [flavor.folder, flavor.label, flavor.supported]),
    [['_classic_era_', 'Classic Era', false], ['_forever_', 'WoW: Forever', true], ['_retail_', 'Retail', false]]);
  assert.equal(game.normalizeGameDir(base), forever, 'the World of Warcraft folder stands for its Forever client');
  assert.equal(game.isSupportedGame(retail), false);
  assert.deepEqual(game.readBuildInfo(retail), { version: '12.0.5.60000', build: 60000, interface: 120005 });

  const home = temp('wcp-home-');
  const ctx = context(home);
  const refused = await callTool(ctx, 'wow_setup', { game_dir: retail });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /is the Retail client\. wow-copilot works with WoW: Forever only for now\. Forever is in .*_forever_\. Nothing was written\./);
  assert.deepEqual(fs.readdirSync(addonsDir(retail)), [], 'nothing was written into the Retail folder');
  assert.ok(!fs.existsSync(path.join(home, 'config.json')));

  await lookingIn([base], async () => {
    const plan = await callTool(ctx, 'wow_setup', { plan: true });
    assert.match(plan.text, /Game folder: .*_forever_ \(client 1\.60\.1\.71309\), found automatically\./);
    assert.match(plan.text, /Other clients in the same World of Warcraft folder: Classic Era, Retail\. They are not touched\./);
  });

  // A computer with the game, but not this client of it.
  const onlyRetail = path.join(temp('wcp-only-'), 'World of Warcraft');
  fs.mkdirSync(addonsDir(path.join(onlyRetail, '_retail_')), { recursive: true });
  await lookingIn([onlyRetail], async () => {
    const none = await callTool(context(temp('wcp-home-')), 'wow_setup', { plan: true });
    assert.equal(none.isError, true);
    assert.match(none.text, /but only as Retail\. wow-copilot works with WoW: Forever only for now\./);
    const doctor = await callTool(context(temp('wcp-home-')), 'wow_doctor', {});
    assert.match(doctor.text, /FAIL {2}Game folder: not set up, and no WoW: Forever found in the usual places \(found only Retail/);
  });

  // Two Forever installations: the helper does not pick one by itself.
  const second = fakeGame();
  await lookingIn([base, path.dirname(second)], async () => {
    const both = await callTool(context(temp('wcp-home-')), 'wow_setup', { plan: true });
    assert.equal(both.isError, true);
    assert.match(both.text, /More than one WoW: Forever installation was found\. Pass game_dir as one of:/);
  });
});

test('setup says what it would do, and a setup that cannot finish does not start', async () => {
  const forever = fakeGame();
  const home = temp('wcp-home-');
  const ctx = context(home);
  const root = path.join(temp('wcp-ws-'), 'my-ui');

  const plan = await callTool(ctx, 'wow_setup', { plan: true, game_dir: forever, workspace_dir: root, addon_name: 'MyUI', ring_size: 50 });
  assert.equal(plan.isError, false);
  assert.match(plan.text, /^This is what setup would do\. Nothing has been written\./);
  assert.match(plan.text, /Bridge addon: version \d+\.\d+\.\d+ would be installed: AddOns\\WowCopilot and 50 small folders named WowCopilot_Slot_0001 to _0050\./);
  assert.match(plan.text, /Workspace: would be created at .*my-ui, with the addon "MyUI"/);
  assert.match(plan.text, /Link: AddOns\\MyUI would point to .*my-ui.MyUI\./);
  assert.match(plan.text, /Settings: the helper keeps a few small files of its own in .*wcp-home-/);
  assert.match(plan.text, /On this computer: Node\.js [\d.]+; git is (not )?installed/);
  assert.match(plan.text, /Nothing stands in the way\./);
  assert.deepEqual(fs.readdirSync(addonsDir(forever)), [], 'a plan writes nothing into the game folder');
  assert.ok(!fs.existsSync(root), 'nor a workspace');
  assert.ok(!fs.existsSync(path.join(home, 'config.json')), 'nor settings');

  // Three things in the way: a folder with something in it, a name that is taken, a bad ring.
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'notes.txt'), 'mine');
  fs.mkdirSync(path.join(addonsDir(forever), 'MyUI'));
  fs.writeFileSync(path.join(addonsDir(forever), 'MyUI', 'MyUI.toc'), '## Interface: 16001\n');
  const args = { game_dir: forever, workspace_dir: root, addon_name: 'MyUI', ring_size: 7 };
  const blocked = await callTool(ctx, 'wow_setup', { ...args, plan: true });
  assert.match(blocked.text, /^Setup cannot run as asked\. Nothing has been written\. In the way:\n {2}- /, 'what is in the way comes first');
  assert.match(blocked.text, /Workspace: would, once that is sorted out, be created at /);
  assert.ok(!blocked.text.includes('Nothing stands in the way'));
  assert.match(blocked.text, /ring_size must be a whole number from 50 to 5000\./);
  assert.match(blocked.text, /my-ui is not empty\. Choose a new or empty folder/);
  assert.match(blocked.text, /AddOns\\MyUI already exists and is not a link to this workspace\. Choose another addon name/);
  const failed = await callTool(ctx, 'wow_setup', args);
  assert.equal(failed.isError, true);
  assert.match(failed.text, /^Nothing was written, because setup could not finish:/);
  assert.deepEqual(fs.readdirSync(addonsDir(forever)), ['MyUI'], 'the bridge was not installed either');
  assert.deepEqual(fs.readdirSync(root), ['notes.txt']);

  // A workspace inside the game folder, or inside the plugin, is refused.
  const inside = await callTool(ctx, 'wow_setup', { plan: true, game_dir: forever, workspace_dir: path.join(path.dirname(forever), 'ui'), addon_name: 'Other' });
  assert.match(inside.text, /The workspace cannot be inside the game folder/);
  const inPlugin = await callTool(ctx, 'wow_setup', { plan: true, game_dir: forever, workspace_dir: path.join(PLUGIN, 'no-such-folder'), addon_name: 'Other' });
  assert.match(inPlugin.text, /The workspace cannot be inside the plugin folder/);

  // With the way clear it runs, and the next plan says there is little left to do.
  const good = path.join(temp('wcp-ws-'), 'ui');
  const done = await callTool(ctx, 'wow_setup', { game_dir: forever, workspace_dir: good, addon_name: 'GoodUI', ring_size: 50 });
  assert.equal(done.isError, false, done.text);
  assert.match(done.text, /Bridge addon: installed as AddOns\\WowCopilot/);
  const again = await callTool(ctx, 'wow_setup', { plan: true, workspace_dir: good });
  assert.match(again.text, /Game folder: .*, set up before\./);
  assert.match(again.text, /Bridge addon: version \S+ is installed already and nothing in it needs changing; its files and the 50 slots would be checked and repaired\./);
  assert.match(again.text, /exists, with the addon "GoodUI"\. Nothing in it needs changing\./);
  // A first install cannot show a button, so the reload is typed; an update can.
  assert.match(done.text, /Next: .*The bridge is not loaded yet, so it cannot show a button: if the game is running, ask the player to type \/reload once/);
  assert.match((await callTool(ctx, 'wow_setup', { workspace_dir: good })).text, /Next: the game reads the new files at its next reload\. Call wow_reload: the player gets a "Reload now" button\./);
  assert.match(again.text, /Link: AddOns\\GoodUI already points to /);

  // Settings that were lost: the bridge that is installed keeps its ring size and its id.
  const id = addons.installedBridge(forever).install;
  const fresh = context(temp('wcp-home-'));
  const adopted = await callTool(fresh, 'wow_setup', { game_dir: forever });
  assert.equal(adopted.isError, false, adopted.text);
  assert.deepEqual([addons.installedBridge(forever).ring, addons.installedBridge(forever).install], [50, id]);
});

test('settings written before version 0.5 are carried over', () => {
  const forever = fakeGame();
  const home = temp('wcp-home-');
  const root = path.join(home, 'ws');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    v: 1, gameDir: forever, ring: 300, logBudgetMB: 150, installId: 'feedc0de', interface: 16001,
    workspaces: { [root]: { addon: 'MyUI' } }, sourceDir: 'D:/mirror',
  }));
  const config = loadConfig(home);
  assert.deepEqual(config, {
    v: 2, game: forever, sourceDir: 'D:/mirror',
    games: { [forever]: { ring: 300, logBudgetMB: 150, installId: 'feedc0de', interface: 16001 } },
    workspaces: { [root]: { addon: 'MyUI', game: forever } },
  });
  assert.equal(context(home).gameDir(), forever);
  saveConfig(config, home);
  assert.deepEqual(loadConfig(home), config, 'saved in the new layout, it reads back the same');
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).gameDir, undefined);

  // Nothing set up yet, and a file from a version that is newer than this one.
  assert.deepEqual(loadConfig(temp('wcp-home-')), { v: 2, games: {}, game: null, workspaces: {} });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ v: 3, games: {} }));
  assert.throws(() => loadConfig(home), /written by a newer version of the plugin/);
});

test('two game folders are kept apart, and a workspace stays with the one it is linked into', async () => {
  const first = fakeGame();
  const second = fakeGame();
  const home = temp('wcp-home-');
  const one = path.join(temp('wcp-ws-'), 'one');
  const two = path.join(temp('wcp-ws-'), 'two');
  const setup = (gameDir, root, addon) => callTool(context(home), 'wow_setup', { game_dir: gameDir, workspace_dir: root, addon_name: addon, ring_size: 50 });
  assert.equal((await setup(first, one, 'OneUI')).isError, false);
  assert.equal((await setup(second, two, 'TwoUI')).isError, false);

  const config = loadConfig(home);
  assert.deepEqual(Object.keys(config.games), [first, second]);
  assert.equal(config.game, second, 'the one set up last is used when nothing says otherwise');
  assert.notEqual(config.games[first].installId, config.games[second].installId);
  assert.equal(context(home, one).gameDir(), first);
  assert.equal(context(home, two).gameDir(), second);
  assert.equal(context(home, home).gameDir(), second);

  const status = await callTool(context(home, one), 'wow_status', { wait_seconds: 0 });
  assert.match(status.text, new RegExp(`Game folder: ${first.replace(/[\\.()]/g, '\\$&')}`));
  assert.match(status.text, /Also set up: .*A workspace uses the game folder it is linked into\./);
  // A tool that is told which workspace to use goes to that workspace's game, wherever it was started.
  const doctor = await callTool(context(home, two), 'wow_doctor', { workspace_dir: one });
  assert.match(doctor.text, new RegExp(`ok {4}Game folder: ${first.replace(/[\\.()]/g, '\\$&')}`));
  assert.match(doctor.text, /ok {4}Workspace link: AddOns\\OneUI points to /);

  // Each game folder has its own slot ring, so its own lock and its own record of the link.
  const a = new Link({ gameDir: first, home });
  const b = new Link({ gameDir: second, home });
  try {
    a.open();
    b.open();
    assert.ok(fs.existsSync(path.join(home, `lock-${gameKey(first)}.json`)));
    assert.ok(fs.existsSync(path.join(home, `link-${gameKey(second)}.json`)));
    assert.notEqual(gameKey(first), gameKey(second));
    assert.equal(gameKey(first), gameKey(first + path.sep), 'the same folder, spelled another way');
  } finally {
    a.close();
    b.close();
  }
  // A helper from before version 0.5 holds one lock for everything, and is not walked over.
  fs.writeFileSync(path.join(home, 'lock.json'), JSON.stringify({ pid: process.ppid, at: Date.now() }));
  assert.throws(() => acquireLock(home, `lock-${gameKey(first)}.json`), /already driving the game/);
  fs.rmSync(path.join(home, 'lock.json'));

  // Linking into a game folder that was never set up is refused; moving to one that was is not.
  const third = fakeGame();
  const no = await callTool(context(home, one), 'wow_link', { game_dir: third });
  assert.match(no.text, /wow-copilot is not set up in .*Run wow_setup with that game_dir first\./);
  const moved = await callTool(context(home, one), 'wow_link', { game_dir: second });
  assert.equal(moved.isError, false, moved.text);
  assert.equal(loadConfig(home).workspaces[one].game, second);
  assert.ok(fs.lstatSync(path.join(addonsDir(second), 'OneUI')).isSymbolicLink());
});

test('after a game patch the interface numbers are brought up to date, and a new session is told what is out of step', async () => {
  const forever = fakeGame();
  const home = temp('wcp-home-');
  const root = path.join(temp('wcp-ws-'), 'ui');
  const ctx = context(home, root);
  assert.equal((await callTool(ctx, 'wow_setup', { game_dir: forever, workspace_dir: root, addon_name: 'MyUI', ring_size: 50 })).isError, false);
  const ws = workspace.findWorkspace(root);
  const toc = (name) => fs.readFileSync(path.join(addonsDir(forever), name, `${name}.toc`), 'utf8');
  const hook = (cwd, homeDir = home) => spawnSync(process.execPath, [path.join(PLUGIN, 'hooks', 'notice.mjs')], {
    input: JSON.stringify({ hook_event_name: 'SessionStart', cwd }), encoding: 'utf8', env: { ...process.env, WOW_COPILOT_HOME: homeDir, CLAUDE_PLUGIN_ROOT: PLUGIN },
  });
  assert.deepEqual(notices(ctx, ws), [], 'nothing to say when all is in step');
  assert.deepEqual([hook(root).stdout, hook(root).status], ['', 0]);

  // The game is patched: 1.60.1 becomes 1.60.2, and with it the interface number.
  const info = path.join(path.dirname(forever), '.build.info');
  fs.writeFileSync(info, fs.readFileSync(info, 'utf8').replace('1.60.1.71309', '1.60.2.72000'));
  const [note] = notices(ctx, ws);
  assert.match(note, /^wow-copilot needs an update here: the game was patched to 1\.60\.2\.72000 and the bridge is still marked for interface 16001, so the game lists it as out of date and may not load it; MyUI\.toc is made for interface 16001 and the client is 16002\./);
  assert.match(note, /call wow_setup with plan: true .* and call wow_reload so the game loads the result\.$/);
  assert.equal(hook(root).stdout.trim(), note, 'the session-start hook says the same');
  assert.equal(hook(home).stdout, '', 'and says nothing outside a workspace');
  const before = await callTool(ctx, 'wow_doctor', {});
  assert.match(before.text, /FAIL {2}Interface number: bridge says 16001, the client is 16002/);
  assert.match(before.text, /FAIL {2}Addon interface number: MyUI\.toc says 16001, the client is 16002/);

  // The plan says what would change, in numbers, so the player can be told before it does.
  const plan = await callTool(ctx, 'wow_setup', { plan: true, workspace_dir: root });
  assert.match(plan.text, /The game was patched to 1\.60\.2\.72000: the bridge and its slots would be marked for interface 16002 instead of 16001/);
  assert.match(plan.text, /In it: MyUI\.toc would be marked for interface 16002 instead of 16001\. Nothing else in it is touched\./);
  assert.match(toc('MyUI'), /^## Interface: 16001$/m, 'and the plan changed nothing');
  const done = await callTool(ctx, 'wow_setup', { workspace_dir: root });
  assert.match(done.text, /They are now marked for interface 16002 \(they said 16001\)/);
  assert.match(done.text, /MyUI\.toc: now made for interface 16002 \(it said 16001\), so the game does not list the addon as out of date\./);
  if (hasGit) {
    // What setup changed in the workspace is a checkpoint of its own: nothing is left lying about.
    assert.match(done.text, /Saved as checkpoint [0-9a-f]{7,}, so the next checkpoint and undo start from there\./);
    assert.equal(gitIn(root, 'status', '--porcelain'), '');
    assert.match(gitIn(root, 'log', '-1', '--format=%s'), /^Update for wow-copilot \d+\.\d+\.\d+: interface 16002$/);
  }
  for (const name of ['WowCopilot', 'WowCopilot_Slot_0001', 'WowCopilot_Slot_0050', 'MyUI']) assert.match(toc(name), /^## Interface: 16002$/m, name);
  assert.deepEqual(notices(ctx, ws), []);
  assert.match((await callTool(ctx, 'wow_doctor', {})).text, /Everything checks out\./);

  // A TOC that names several clients keeps the others; one without the line gets it.
  fs.writeFileSync(ws.toc, toc('MyUI').replace('## Interface: 16002', '## Interface: 11508, 16001'));
  assert.deepEqual(workspace.syncInterface(ws, 16002).now, [11508, 16001, 16002]);
  assert.equal(workspace.syncInterface(ws, 16002).changed, false);
  fs.writeFileSync(ws.toc, toc('MyUI').replace(/^## Interface:.*\n/m, ''));
  assert.deepEqual(workspace.syncInterface(ws, 16002).now, [16002]);

  // The other things a new session should hear about.
  const core = path.join(addonsDir(forever), 'WowCopilot', 'Core.lua');
  fs.writeFileSync(core, fs.readFileSync(core, 'utf8').replace(/B\.version = "[^"]+"/, 'B.version = "0.1.0"'));
  const runtime = path.join(ws.addonDir, 'Runtime.lua');
  fs.writeFileSync(runtime, fs.readFileSync(runtime, 'utf8').replace(/version = "\d+"/, 'version = "1"'));
  assert.match(notices(ctx, ws)[0], /the bridge in the game folder is version 0\.1\.0 and this plugin ships \d+\.\d+\.\d+; the addon's Runtime\.lua is version 1 and this plugin ships \d+\./);
  assert.equal((await callTool(ctx, 'wow_link', { unlink: true })).isError, false);
  assert.match(notices(ctx, ws).at(-1), /^The addon MyUI is not linked into the game, so the game does not load it: wow_link\.$/);
  // The workspace was cloned onto a computer where nothing is set up.
  assert.match(hook(root, temp('wcp-home-')).stdout, /^This folder is a wow-copilot workspace, but wow-copilot is not set up on this computer\./);
  // A broken workspace file ends the hook quietly; it never fails a session.
  fs.writeFileSync(path.join(root, 'wow-copilot.json'), '{ not json');
  assert.deepEqual([hook(root).stdout, hook(root).status], ['', 0]);
});

test('an uninstall says what it will remove, removes only that, and leaves the player\'s work alone', async () => {
  const forever = fakeGame();
  const home = temp('wcp-home-');
  const root = path.join(temp('wcp-ws-'), 'ui');
  const dir = addonsDir(forever);
  const ctx = context(home, root);
  const setup = () => callTool(ctx, 'wow_setup', { game_dir: forever, workspace_dir: root, addon_name: 'MyUI', ring_size: 50 });
  assert.equal((await setup()).isError, false);
  fs.mkdirSync(path.join(dir, 'OtherAddon'));
  fs.writeFileSync(path.join(dir, 'OtherAddon', 'OtherAddon.toc'), '## Interface: 16001\n');
  fs.writeFileSync(path.join(root, 'MyUI', 'modules', 'Clock.lua'), '-- mine\n');
  const saved = path.join(forever, 'WTF', 'Account', 'TEST', 'SavedVariables', 'WowCopilot.lua');
  fs.writeFileSync(saved, 'WowCopilotDB = { enabled = false }\n');
  const names = () => fs.readdirSync(dir).filter((name) => !/^WowCopilot_Slot_/.test(name)).sort();
  assert.deepEqual(names(), ['MyUI', 'OtherAddon', 'WowCopilot']);

  // Asked without confirm, it only describes. From a terminal too.
  const plan = await callTool(ctx, 'wow_uninstall', {});
  assert.match(plan.text, /^This is what an uninstall would remove\. Nothing has been removed yet\./);
  assert.match(plan.text, /51 folder\(s\), the bridge addon WowCopilot and its slots\./);
  assert.match(plan.text, /Kept: the link AddOns\\MyUI to the workspace .*The addon works without wow-copilot/);
  assert.match(plan.text, /Not removed, because the helper never changes the game's WTF folder: 1 file\(s\) named WowCopilot\.lua/);
  assert.match(plan.text, /Call wow_uninstall again with confirm: true to do it\./);
  const cli = spawnSync(process.execPath, [path.join(PLUGIN, 'server', 'cli.mjs'), 'uninstall'], { cwd: root, encoding: 'utf8', env: { ...process.env, WOW_COPILOT_HOME: home } });
  assert.match(cli.stdout, /Nothing has been removed yet\./);
  assert.equal(fs.readdirSync(dir).length, 53);

  // Another helper is using the game right now: not under its feet.
  const lock = path.join(home, `lock-${gameKey(forever)}.json`);
  fs.writeFileSync(lock, JSON.stringify({ pid: process.ppid, at: Date.now() }));
  const busy = await callTool(ctx, 'wow_uninstall', { confirm: true });
  assert.match(busy.text, /^Nothing was removed:\n {2}- Another wow-copilot helper .* is driving this game right now\./);
  assert.equal(fs.readdirSync(dir).length, 53);
  fs.rmSync(lock);

  // The plain uninstall: the bridge goes, the player's addon stays linked and loading.
  const done = await callTool(ctx, 'wow_uninstall', { confirm: true });
  assert.equal(done.isError, false, done.text);
  assert.match(done.text, /^Removed:/);
  assert.match(done.text, /51 folder\(s\), the bridge addon and its slots\./);
  assert.match(done.text, /claude plugin uninstall wow-copilot@wow-copilot/);
  assert.deepEqual(names(), ['MyUI', 'OtherAddon']);
  assert.ok(fs.lstatSync(path.join(dir, 'MyUI')).isSymbolicLink());
  assert.equal(fs.readFileSync(saved, 'utf8'), 'WowCopilotDB = { enabled = false }\n', 'the game\'s saved file is not touched');
  assert.deepEqual(loadConfig(home).games, {});
  assert.match((await callTool(ctx, 'wow_status', { wait_seconds: 0 })).text, /Game folder: not set up\. Run wow_setup\./);
  assert.match((await callTool(ctx, 'wow_uninstall', {})).text, /wow-copilot is not set up in any game folder\./);

  // Set up again, then everything: the link and the helper's own folder as well.
  assert.equal((await setup()).isError, false);
  // The helper's folder, with things in it that are not the helper's: someone may have
  // pointed WOW_COPILOT_HOME at a folder they use for something else.
  fs.mkdirSync(path.join(home, 'shots'));
  fs.writeFileSync(path.join(home, 'shots', 'shot-20261208-101500.png'), 'x');
  fs.mkdirSync(path.join(home, 'sources', 'wow-ui-source-forever', '.git'), { recursive: true });
  fs.writeFileSync(path.join(home, 'sources', 'wow-ui-source-forever', 'Blizzard.lua'), '-- fetched');
  fs.mkdirSync(path.join(home, 'sources', 'my-own-project'));
  fs.writeFileSync(path.join(home, 'sources', 'my-own-project', 'main.c'), 'int main;');
  fs.writeFileSync(path.join(home, 'my-notes.txt'), 'not the helper\'s');
  const config = loadConfig(home);
  config.sourceDir = path.join(temp('wcp-src-'), 'mirror');
  saveConfig(config, home);
  const all = await callTool(ctx, 'wow_uninstall', { confirm: true, unlink: true, forget: true });
  assert.equal(all.isError, false, all.text);
  assert.match(all.text, /The link AddOns\\MyUI\. The workspace .* is untouched\./);
  assert.match(all.text, /Not removed: the copy of the interface source in .*mirror, a folder the player chose\./);
  assert.deepEqual(names(), ['OtherAddon']);
  assert.equal(fs.readFileSync(path.join(root, 'MyUI', 'modules', 'Clock.lua'), 'utf8'), '-- mine\n', 'the workspace is as it was');
  assert.deepEqual(fs.readdirSync(home).sort(), ['my-notes.txt', 'sources'], 'only the helper\'s own files left its folder');
  assert.deepEqual(fs.readdirSync(path.join(home, 'sources')), ['my-own-project'], 'a folder the helper did not fetch is not its to delete');
  assert.equal(fs.readFileSync(path.join(home, 'sources', 'my-own-project', 'main.c'), 'utf8'), 'int main;');
});

test('undo works for someone who has only just installed git, and for a workspace made before git was there', { skip: !hasGit }, async () => {
  const forever = fakeGame();
  const home = temp('wcp-home-');
  const ctx = context(home);
  const hint = /git has no name and email set on this computer, so this checkpoint carries a placeholder author\./;

  // git straight from its installer: no name, no email. A commit would be refused.
  const settings = path.join(temp('wcp-git-'), 'gitconfig');
  fs.writeFileSync(settings, '');
  await withEnv({ GIT_CONFIG_GLOBAL: settings, GIT_CONFIG_NOSYSTEM: '1' }, async () => {
    const root = path.join(temp('wcp-ws-'), 'fresh');
    const plan = await callTool(ctx, 'wow_setup', { plan: true, game_dir: forever, workspace_dir: root, addon_name: 'FreshUI', ring_size: 50 });
    assert.match(plan.text, /with the addon "FreshUI" and a git repository with a first commit\./, 'a folder that is not there yet does not make git look missing');
    const made = await callTool(ctx, 'wow_setup', { game_dir: forever, workspace_dir: root, addon_name: 'FreshUI', ring_size: 50 });
    assert.match(made.text, /Workspace: created at .* \(repository created with a first commit\)\./);
    assert.match(made.text, hint);
    assert.equal(gitIn(root, 'log', '-1', '--format=%an <%ae>'), 'FreshUI <player@wow-copilot.invalid>');
    assert.equal(gitIn(root, 'config', '--local', 'user.name'), '', 'the placeholder is written nowhere');
    const clock = path.join(root, 'FreshUI', 'modules', 'Clock.lua');
    fs.writeFileSync(clock, '-- a clock\n');
    const saved = await callTool(context(home, root), 'wow_checkpoint', { message: 'Add a clock' });
    assert.match(saved.text, /^Saved checkpoint [0-9a-f]{7,}: Add a clock\n/);
    assert.match(saved.text, hint);
    assert.match((await callTool(context(home, root), 'wow_doctor', {})).text, /ok {4}Checkpoints: 2 saved in the workspace's git repository/);
    // The player sets a name of their own, as the hint says. The next checkpoint carries it.
    fs.writeFileSync(settings, '[user]\n\tname = A Player\n\temail = player@example.invalid\n');
    fs.writeFileSync(clock, '-- a better clock\n');
    const later = await callTool(context(home, root), 'wow_checkpoint', { message: 'Improve the clock' });
    assert.match(later.text, /^Saved checkpoint [0-9a-f]{7,}: Improve the clock$/);
    assert.equal(gitIn(root, 'log', '-1', '--format=%an <%ae>'), 'A Player <player@example.invalid>');
    fs.writeFileSync(settings, '');

    // A repository that never got its first commit, as an earlier version left it.
    const bare = path.join(temp('wcp-ws-'), 'bare');
    workspace.scaffold(path.join(PLUGIN, 'templates', 'workspace'), bare, { addon: 'BareUI', interfaceVersion: 16001 });
    spawnSync('git', ['init', '-q'], { cwd: bare });
    assert.match((await callTool(context(home, bare), 'wow_doctor', {})).text, /FAIL {2}Checkpoints: the workspace is a git repository without a first commit/);
    assert.match((await callTool(context(home, bare), 'wow_undo', {})).text, /^Nothing to undo: no checkpoint has been saved in this workspace yet\./);
    // When git refuses that commit, its own words are passed on, as outside text.
    fs.writeFileSync(settings, '[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = wcp-no-such-gpg\n');
    const refused = await callTool(context(home, bare), 'wow_checkpoint', { message: 'Start' });
    assert.equal(refused.isError, true);
    assert.match(refused.text, /^The checkpoint could not be saved: a repository was created, but git refused the first commit\.\n\n<game-data id="[0-9a-f]{12}">/);
    assert.match(refused.text, /wcp-no-such-gpg|gpg/);
    fs.writeFileSync(settings, '');
    const first = await callTool(context(home, bare), 'wow_checkpoint', { message: 'Start' });
    assert.match(first.text, /^Saved checkpoint [0-9a-f]{7,}: Start\nIt is the first one: the workspace is a git repository from here on\.\n/);
    assert.match(first.text, hint);
  });

  // No git at all: the workspace is made, and everyone is told what that costs.
  const root = path.join(temp('wcp-ws-'), 'later');
  await withEnv({ WOW_COPILOT_NO_GIT: '1' }, async () => {
    const plan = await callTool(ctx, 'wow_setup', { plan: true, game_dir: forever, workspace_dir: root, addon_name: 'LaterUI', ring_size: 50 });
    assert.match(plan.text, /git is not installed, so it would not be a repository, and wow_checkpoint and wow_undo would not work until it is\./);
    assert.match(plan.text, /On this computer: .*git is not installed \(recommended: without it there are no checkpoints and no undo\)/);
    const made = await callTool(ctx, 'wow_setup', { game_dir: forever, workspace_dir: root, addon_name: 'LaterUI', ring_size: 50 });
    assert.match(made.text, /\(git is not installed, so the workspace is not a repository and there is no undo yet\)/);
    assert.ok(!fs.existsSync(path.join(root, '.git')));
    for (const tool of ['wow_checkpoint', 'wow_undo']) {
      const refused = await callTool(context(home, root), tool, { message: 'x' });
      assert.match(refused.text, /^git is not installed, so there are no checkpoints and no undo\./, tool);
    }
    assert.match((await callTool(context(home, root), 'wow_doctor', {})).text, /ok {4}Checkpoints: git is not installed, so wow_checkpoint and wow_undo do not work/);
  });
  // git arrives later. The doctor says what is missing, and setup or the first checkpoint puts it right.
  assert.match((await callTool(context(home, root), 'wow_doctor', {})).text, /FAIL {2}Checkpoints: the workspace is not a git repository, so there is no undo\n {6}Fix: Run wow_setup with this workspace_dir, or save a first wow_checkpoint/);
  const plan = await callTool(ctx, 'wow_setup', { plan: true, workspace_dir: root });
  assert.match(plan.text, /In it: the folder would become a git repository with a first commit, so that checkpoints and undo work\./);
  const again = await callTool(ctx, 'wow_setup', { workspace_dir: root });
  assert.match(again.text, /Checkpoints: repository created with a first commit\./);
  assert.equal(gitIn(root, 'rev-list', '--count', 'HEAD'), '1');
  assert.equal(gitIn(root, 'status', '--porcelain'), '');

  // Setup does not sweep a change of the player's into a commit they did not ask for.
  const info = path.join(path.dirname(forever), '.build.info');
  fs.writeFileSync(info, fs.readFileSync(info, 'utf8').replace('1.60.1.71309', '1.60.2.72000'));
  const tocFile = path.join(root, 'LaterUI', 'LaterUI.toc');
  fs.writeFileSync(tocFile, fs.readFileSync(tocFile, 'utf8').replace('## Title:', '## Notes: mine\n## Title:'));
  const mixed = await callTool(ctx, 'wow_setup', { workspace_dir: root });
  assert.match(mixed.text, /These files held changes that were not saved yet, so the update is not a checkpoint of its own/);
  assert.equal(gitIn(root, 'rev-list', '--count', 'HEAD'), '1');
  assert.match(fs.readFileSync(tocFile, 'utf8'), /## Interface: 16002\n[\s\S]*## Notes: mine/);

  // When the launcher's record of the client cannot be read, no number is changed on a guess.
  fs.rmSync(info);
  const blind = await callTool(ctx, 'wow_setup', { workspace_dir: root });
  assert.equal(blind.isError, false, blind.text);
  assert.ok(!/now made for interface|now marked for interface/.test(blind.text), blind.text);
  assert.match(fs.readFileSync(tocFile, 'utf8'), /^## Interface: 16002$/m);
  assert.equal(addons.installedBridge(forever).interface, 16002, 'the bridge keeps the number it had');
});

test('a workspace inside the player\'s own repository is left to that repository', { skip: !hasGit }, async () => {
  const forever = fakeGame();
  const home = temp('wcp-home-');
  const mine = temp('wcp-mine-');
  const commit = (...args) => spawnSync('git', ['-c', 'user.name=Me', '-c', 'user.email=me@example.invalid', ...args], { cwd: mine, encoding: 'utf8' });
  commit('init', '-q');
  fs.writeFileSync(path.join(mine, 'README.md'), 'my project\n');
  // A workspace that is part of that repository, tracked there like any other folder.
  const tracked = path.join(mine, 'ui');
  workspace.scaffold(path.join(PLUGIN, 'templates', 'workspace'), tracked, { addon: 'InsideUI', interfaceVersion: 16001 });
  commit('add', '-A');
  commit('commit', '-q', '-m', 'My project, with its interface');
  const ctx = context(home, tracked);
  const plan = await callTool(ctx, 'wow_setup', { plan: true, game_dir: forever, workspace_dir: tracked, ring_size: 50 });
  assert.match(plan.text, /it is part of your own git repository at .*, so no checkpoints would be made here/);
  const made = await callTool(ctx, 'wow_setup', { game_dir: forever, workspace_dir: tracked, ring_size: 50 });
  assert.match(made.text, /Checkpoints: it is part of your own git repository at .*, which is left to you, so no checkpoints are made here\./);
  assert.ok(!fs.existsSync(path.join(tracked, '.git')), 'no repository is planted inside theirs');
  fs.writeFileSync(path.join(tracked, 'InsideUI', 'modules', 'Clock.lua'), '-- a clock\n');
  for (const tool of ['wow_checkpoint', 'wow_undo']) {
    const refused = await callTool(ctx, tool, { message: 'Add a clock' });
    assert.equal(refused.isError, true, tool);
    assert.match(refused.text, /^This workspace is part of your own git repository at .*wow-copilot leaves that repository to you/, tool);
  }
  assert.equal(gitIn(mine, 'rev-list', '--count', 'HEAD'), '1', 'and nothing was committed to it');
  assert.match((await callTool(ctx, 'wow_doctor', {})).text, /ok {4}Checkpoints: the workspace is part of your own git repository at .*wow_checkpoint and wow_undo are off here/);

  // A folder that their repository ignores is not part of it: there the workspace keeps its own.
  fs.writeFileSync(path.join(mine, '.gitignore'), '/ignored/\n');
  const ignored = path.join(mine, 'ignored');
  const own = await callTool(context(home), 'wow_setup', { game_dir: forever, workspace_dir: ignored, addon_name: 'OwnUI', ring_size: 50 });
  assert.match(own.text, /Workspace: created at .* \(repository created with a first commit\)\./);
  assert.ok(!/lies inside another git repository/.test(own.text));
  // A new workspace in a folder they do not ignore still gets its own, and they are told to keep the two apart.
  const loose = await callTool(context(home), 'wow_setup', { game_dir: forever, workspace_dir: path.join(mine, 'loose'), addon_name: 'LooseUI', ring_size: 50 });
  assert.match(loose.text, /The folder lies inside another git repository \(.*\)\. The workspace is a repository of its own: add the folder to that one's \.gitignore/);
  assert.equal(gitIn(mine, 'rev-list', '--count', 'HEAD'), '1');

  // A workspace that lost its TOC: setup says so before it writes anything, anywhere.
  const fresh = fakeGame();
  fs.rmSync(path.join(ignored, 'OwnUI', 'OwnUI.toc'));
  const broken = await callTool(context(temp('wcp-home-')), 'wow_setup', { plan: true, game_dir: fresh, workspace_dir: ignored, ring_size: 50 });
  assert.match(broken.text, /^Setup cannot run as asked\. Nothing has been written\. In the way:\n {2}- The workspace has no OwnUI\\OwnUI\.toc/);
  const stopped = await callTool(context(temp('wcp-home-')), 'wow_setup', { game_dir: fresh, workspace_dir: ignored, ring_size: 50 });
  assert.equal(stopped.isError, true);
  assert.deepEqual(fs.readdirSync(addonsDir(fresh)), [], 'the bridge was not installed first');
});

test('a bridge that has never been loaded gets a first-time hint, not advice that cannot work yet', async () => {
  const forever = fakeGame();
  const home = temp('wcp-home-');
  const fast = () => context(home, home, 200); // waiting for the game goes two hundred times faster
  assert.equal((await callTool(fast(), 'wow_setup', { game_dir: forever, ring_size: 50 })).isError, false);
  const hint = /The bridge has not been through a reload or logout in this game yet, so it may never have been loaded: \/wcp only exists once it is\. If the game is running, type \/reload once/;
  const doctor = await callTool(fast(), 'wow_doctor', { ping: true });
  assert.match(doctor.text, /FAIL {2}Game answers: The game did not answer\./);
  assert.match(doctor.text, new RegExp(`Fix: ${hint.source}`));
  assert.match((await callTool(fast(), 'wow_status', {})).text, hint);
  // Once the bridge has left a saved file, it has run, and the usual advice applies.
  fs.writeFileSync(path.join(forever, 'WTF', 'Account', 'TEST', 'SavedVariables', 'WowCopilot.lua'), 'WowCopilotDB = {}\n');
  const later = await callTool(fast(), 'wow_doctor', { ping: true });
  assert.match(later.text, /Fix: Start the game with the bridge enabled, or type \/wcp in game\./);
  assert.ok(!hint.test((await callTool(fast(), 'wow_status', {})).text));
  // Nothing set up and nothing kept: an uninstall has nothing to offer.
  assert.match((await callTool(context(path.join(temp('wcp-home-'), 'gone')), 'wow_uninstall', {})).text,
    /^Nothing of wow-copilot was found in a game folder, and the helper has no folder of its own\./);
});

test('an uninstall for one game folder leaves another one whole, and finds a bridge whose settings are gone', async () => {
  const first = fakeGame();
  const second = fakeGame();
  const home = temp('wcp-home-');
  const ctx = context(home);
  for (const dir of [first, second]) assert.equal((await callTool(ctx, 'wow_setup', { game_dir: dir, ring_size: 50 })).isError, false);
  const count = (dir) => fs.readdirSync(addonsDir(dir)).length;

  // Forgetting is for the whole computer. It waits while another game folder has a bridge.
  const plan = await callTool(ctx, 'wow_uninstall', { game_dir: first, forget: true });
  assert.match(plan.text, /^An uninstall cannot run as asked\. Nothing has been removed\. In the way:\n {2}- forget would delete the settings for .* as well, where the bridge is still installed\. Uninstall there first/);
  const refused = await callTool(ctx, 'wow_uninstall', { game_dir: first, forget: true, confirm: true });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /^Nothing was removed:\n {2}- forget would delete the settings for /);
  assert.deepEqual([count(first), count(second), Object.keys(loadConfig(home).games).length], [51, 51, 2]);

  // Without it, one game folder goes and the other keeps its bridge, its settings and its lock.
  const lock = path.join(home, `lock-${gameKey(second)}.json`);
  fs.writeFileSync(lock, JSON.stringify({ pid: process.ppid, at: Date.now() }));
  const one = await callTool(ctx, 'wow_uninstall', { game_dir: first, confirm: true });
  assert.equal(one.isError, false, one.text);
  assert.match(one.text, /Kept: the helper's own folder .* It is still needed for /);
  assert.deepEqual([count(first), count(second)], [0, 51]);
  assert.deepEqual(Object.keys(loadConfig(home).games), [second]);
  assert.ok(fs.existsSync(lock), 'the other helper\'s lock is not touched');
  // Nor is forgetting done under another running helper, whichever folder it drives.
  const busy = await callTool(ctx, 'wow_uninstall', { game_dir: second, forget: true, confirm: true });
  assert.match(busy.text, /Another wow-copilot helper \(process \d+\) is driving this game right now/);
  assert.equal(count(second), 51);
  fs.rmSync(lock);

  // The helper's folder was deleted by hand while the bridge is still in the game folder.
  // The helper has no settings to go by, so it looks, and does not say that nothing is left.
  const lost = context(path.join(temp('wcp-home-'), 'deleted'));
  await lookingIn([path.dirname(second)], async () => {
    const found = await callTool(lost, 'wow_uninstall', {});
    assert.match(found.text, /The helper's settings are gone, but its bridge was found in .*_forever_\./);
    assert.match(found.text, /51 folder\(s\), the bridge addon WowCopilot and its slots\./);
    assert.equal((await callTool(lost, 'wow_uninstall', { confirm: true })).isError, false);
    assert.equal(count(second), 0);
    assert.match((await callTool(lost, 'wow_uninstall', {})).text, /^Nothing of wow-copilot was found in a game folder/);
  });

  // A file named like the helper's settings that is something else: the folder is not taken for the helper's.
  const shared = temp('wcp-shared-');
  fs.writeFileSync(path.join(shared, 'config.json'), JSON.stringify({ name: 'another program', theme: 'dark' }));
  fs.writeFileSync(path.join(shared, 'state.json'), '{}');
  const other = await callTool(context(shared), 'wow_uninstall', { forget: true, confirm: true });
  assert.match(other.text, /config\.json is not the helper's settings file, so that folder is not taken for the helper's own and nothing in it is deleted/);
  assert.deepEqual(fs.readdirSync(shared).sort(), ['config.json', 'state.json']);
});

test('settings keep working when a workspace or a game folder has moved', async () => {
  const forever = fakeGame();
  const home = temp('wcp-home-');
  const parent = temp('wcp-ws-');
  const old = path.join(parent, 'old-place');
  const moved = path.join(parent, 'new-place');
  assert.equal((await callTool(context(home), 'wow_setup', { game_dir: forever, workspace_dir: old, addon_name: 'MyUI', ring_size: 50 })).isError, false);

  // The workspace folder is moved. Its link now points at nothing; the player links again from the new place.
  fs.renameSync(old, moved);
  const dangling = await callTool(context(home, moved), 'wow_uninstall', { unlink: true });
  assert.match(dangling.text, /Left alone: AddOns\\MyUI is a link, but the folder it pointed to is gone\./);
  // (A junction on Windows is removed like a folder; a link elsewhere like a file.)
  if (process.platform === 'win32') fs.rmdirSync(path.join(addonsDir(forever), 'MyUI'));
  else fs.unlinkSync(path.join(addonsDir(forever), 'MyUI'));
  assert.equal((await callTool(context(home, moved), 'wow_link', {})).isError, false);
  assert.equal(Object.keys(loadConfig(home).workspaces).length, 2, 'the settings now name both places');
  // An uninstall goes through all the same: the link is listed once, and the entry for the old place is dropped.
  const plan = await callTool(context(home, moved), 'wow_uninstall', { unlink: true });
  assert.equal(plan.text.split('The link AddOns\\MyUI').length - 1, 1, plan.text);
  const done = await callTool(context(home, moved), 'wow_uninstall', { unlink: true, confirm: true });
  assert.equal(done.isError, false, done.text);
  assert.match(done.text, /The link AddOns\\MyUI\. The workspace .*new-place is untouched\./);
  assert.deepEqual(fs.readdirSync(addonsDir(forever)), []);
  assert.deepEqual([loadConfig(home).games, loadConfig(home).workspaces], [{}, {}]);
  assert.ok(fs.existsSync(path.join(moved, 'MyUI', 'MyUI.toc')));

  // The game is moved to another drive. The tools say what to do, and setup at the new place puts it right.
  const before = fakeGame();
  const root = path.join(temp('wcp-ws-'), 'ui');
  assert.equal((await callTool(context(home), 'wow_setup', { game_dir: before, workspace_dir: root, addon_name: 'TwoUI', ring_size: 50 })).isError, false);
  const after = path.join(temp('wcp-moved-'), 'World of Warcraft', '_forever_');
  fs.mkdirSync(path.dirname(path.dirname(after)), { recursive: true });
  fs.renameSync(path.dirname(before), path.dirname(after));
  const stuck = await callTool(context(home, root), 'wow_apply', {});
  assert.match(stuck.text, /The recorded game folder no longer exists: .*If the game moved, run wow_setup with the new game_dir and this workspace_dir/);
  const again = await callTool(context(home, root), 'wow_setup', { game_dir: after, workspace_dir: root });
  assert.equal(again.isError, false, again.text);
  assert.match(again.text, /Forgotten: the game folder .*, which no longer exists\./);
  assert.deepEqual(Object.keys(loadConfig(home).games), [after]);
  assert.equal(context(home, root).gameDir(), after, 'the workspace goes with the game that is there');

  // A game folder that was removed altogether is taken out of the settings by an uninstall, with or without its name.
  const third = fakeGame();
  assert.equal((await callTool(context(home), 'wow_setup', { game_dir: third, ring_size: 50 })).isError, false);
  fs.rmSync(path.dirname(third), { recursive: true, force: true });
  assert.equal(context(home, root).gameDir(), after, 'a folder that is gone is passed over while another is there');
  const gone = await callTool(context(home), 'wow_uninstall', { game_dir: third });
  assert.match(gone.text, /The game folder .* no longer exists, so there is nothing to remove from it\. It would be taken out of the settings\./);
  assert.equal((await callTool(context(home), 'wow_uninstall', { game_dir: third, confirm: true })).isError, false);
  assert.deepEqual(Object.keys(loadConfig(home).games), [after]);

  // The same workspace folder, spelled another way, is the same workspace.
  const second = fakeGame();
  assert.equal((await callTool(context(home), 'wow_setup', { game_dir: second, ring_size: 50 })).isError, false);
  assert.equal(loadConfig(home).game, second);
  if (process.platform !== 'linux') {
    const odd = root.toUpperCase() === root ? root.toLowerCase() : root.toUpperCase();
    assert.equal(context(home, odd).gameDir(), after, 'not the game folder that was set up last');
    assert.equal((await callTool(context(home, odd), 'wow_link', {})).isError, false);
    assert.equal(Object.keys(loadConfig(home).workspaces).length, 1, 'and it is not recorded twice');
  }
  assert.equal(context(home, root + path.sep).gameDir(), after);

  // Settings from before 0.5 that name another client's folder: nothing is driven there.
  const retail = addFlavor(fakeGame(), '_retail_');
  const legacy = temp('wcp-home-');
  fs.writeFileSync(path.join(legacy, 'config.json'), JSON.stringify({ v: 1, gameDir: retail, ring: 50 }));
  const refused = await callTool(context(legacy), 'wow_eval', { code: 'return 1' });
  assert.match(refused.text, /is the Retail client\. wow-copilot works with WoW: Forever only for now\..*wow_uninstall with that game_dir takes the bridge out again\./);
  assert.match((await callTool(context(legacy), 'wow_setup', {})).text, /is the Retail client\..*Nothing was written\./);
  // A layout number written as text is still the current layout.
  fs.writeFileSync(path.join(legacy, 'config.json'), JSON.stringify({ v: '2', games: { [forever]: { ring: 50 } }, game: forever, workspaces: {} }));
  assert.deepEqual(Object.keys(loadConfig(legacy).games), [forever]);
});

test('with several accounts the newest saved file counts, and the doctor says how many there are', async () => {
  const forever = fakeGame();
  const home = temp('wcp-home-');
  assert.deepEqual(game.listAccounts(forever), ['TEST']);
  const saved = (account) => path.join(forever, 'WTF', 'Account', account, 'SavedVariables', 'WowCopilot.lua');
  fs.mkdirSync(path.dirname(saved('SECOND')), { recursive: true });
  fs.writeFileSync(saved('TEST'), 'WowCopilotDB = {}\n');
  fs.writeFileSync(saved('SECOND'), 'WowCopilotDB = {}\n');
  fs.utimesSync(saved('TEST'), new Date(Date.now() - 60000), new Date(Date.now() - 60000));
  assert.deepEqual(savedVariablesByAccount(forever, 'WowCopilot.lua').map((file) => file.account), ['SECOND', 'TEST']);
  assert.equal(findSavedVariables(forever, 'WowCopilot.lua').file, saved('SECOND'));
  assert.deepEqual(savedVariablesByAccount(forever, 'Nothing.lua'), []);

  const setup = await callTool(context(home), 'wow_setup', { game_dir: forever, ring_size: 50 });
  assert.match(setup.text, /Accounts: 2 accounts play from this folder\. The bridge loads for each of them, and \/wcp off in game switches it off for the account that types it\./);
  const doctor = await callTool(context(home), 'wow_doctor', {});
  assert.match(doctor.text, /ok {4}Accounts: 2 play from this folder; the bridge has run for 2 of them\. \/wcp off in game applies to the account that types it/);
});
