// Getting a workspace addon ready to publish: the checks, what "prepare" writes, and what a
// built release holds. That the built zip loads in a game without the bridge is in
// tests/e2e/sim.py.
//   node --test "tests/server/*.test.mjs"
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as release from '../../plugins/wow-copilot/server/lib/release.mjs';
import { Context, callTool } from '../../plugins/wow-copilot/server/lib/tools.mjs';
import * as workspaces from '../../plugins/wow-copilot/server/lib/workspace.mjs';
import { PLUGIN, ROOT, TEMPLATE, temp } from './kit.mjs';

const hasGit = spawnSync('git', ['--version']).status === 0;
const HISTORY = path.join(PLUGIN, 'templates', 'runtime-history');

// The same on every computer: git as it comes from its installer, with no name and no email
// set, so that what these tests see in a history does not depend on whose computer runs them.
const gitSettings = path.join(temp('wcp-git-'), 'gitconfig');
fs.writeFileSync(gitSettings, '');
process.env.GIT_CONFIG_GLOBAL = gitSettings;
process.env.GIT_CONFIG_NOSYSTEM = '1';

/** A fresh workspace with one module, saved in a repository of its own. Never lints: luacheck may or may not be installed. */
function workspaceWith(addon = 'MyUI') {
  process.env.WOW_COPILOT_NO_LUACHECK = '1';
  const root = path.join(temp('wcp-rel-'), 'ui');
  workspaces.scaffold(TEMPLATE, root, { addon, interfaceVersion: 16001 });
  const clock = path.join(root, addon, 'modules', 'Clock.lua');
  fs.writeFileSync(clock, 'local ADDON, ns = ...\nlocal M = ns.NewModule("Clock")\nfunction M:OnEnable() end\n');
  const ws = workspaces.findWorkspace(root);
  workspaces.syncToc(ws);
  assert.equal(workspaces.gitInit(root, { name: addon, fresh: true }).ok, true);
  return { root, ws, clock, addon, git: (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' }).stdout.trim() };
}
const save = (w, message = 'A change') => {
  w.git('add', '-A');
  spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', message], { cwd: w.root });
};
const check = (w, options) => release.checkRelease(w.ws, { templateDir: TEMPLATE, historyDir: HISTORY, ...options });

/** What instawow's GitHub resolver does with a release, as read from its source: the asset it would install, or null. */
function instawowWouldInstall(assetNames, manifest) {
  if (!assetNames.includes('release.json')) return null;
  const match = manifest.releases.find((entry) => !entry.nolib
    && entry.metadata.some((meta) => meta.flavor === 'forever' && meta.interface >= 16000 && meta.interface < 20000));
  return match && assetNames.includes(match.filename) ? match.filename : null;
}

test('a TOC is read into its fields and its files, and a zip into its names', () => {
  const toc = release.readToc('## Interface: 16001, 16002\r\n##Title : My UI\n## Version: 1.2.3\n# a comment\n\nRuntime.lua\nmodules\\Clock.lua\n');
  assert.deepEqual(toc.fields, { interface: '16001, 16002', title: 'My UI', version: '1.2.3' });
  assert.deepEqual(toc.files, ['Runtime.lua', 'modules/Clock.lua']);
  assert.throws(() => release.zipEntries(Buffer.from('this is not a zip file at all, only text')), /not a zip file/);
});

test('release.json says what an addon manager looks for: a zip for the Forever client', () => {
  const manifest = release.releaseJson('MyUI', '1.2.3', [11508, 16001, 16002, 120005]);
  assert.deepEqual(manifest, {
    releases: [{ name: 'MyUI', version: 'v1.2.3', filename: 'MyUI-v1.2.3.zip', nolib: false, metadata: [{ flavor: 'forever', interface: 16001 }, { flavor: 'forever', interface: 16002 }] }],
  });
  assert.equal(instawowWouldInstall(['MyUI-v1.2.3.zip', 'release.json'], manifest), 'MyUI-v1.2.3.zip');
  assert.equal(instawowWouldInstall(['MyUI-v1.2.3.zip'], manifest), null);
  // The workflow that runs on GitHub writes the same thing, with nothing but git and GitHub's own tools.
  const workflow = release.releaseWorkflow('MyUI');
  assert.match(workflow, /^ {2}ADDON: MyUI$/m);
  assert.match(workflow, /tags: \['v\*'\]/);
  assert.match(workflow, /git archive --format=zip --prefix="\$ADDON\/" -o "\$ADDON-\$TAG\.zip" "HEAD:\$ADDON"/);
  assert.match(workflow, /\{\\"flavor\\":\\"forever\\",\\"interface\\":\$N\}/);
  assert.match(workflow, /"nolib":false/);
  assert.match(workflow, /gh release create "\$GITHUB_REF_NAME" "\$ADDON-\$GITHUB_REF_NAME\.zip" release\.json/);
  assert.deepEqual([...workflow.matchAll(/uses: (\S+)/g)].map((use) => use[1]), ['actions/checkout@v4'], 'no action from anyone but GitHub');
  assert.ok(!/secrets\./.test(workflow), 'and no secret but the token every workflow has');
});

test('an addon is ready for a release only when it is saved, made for the client and free of the bridge', { skip: !hasGit }, () => {
  const w = workspaceWith();
  const ready = check(w, { clientInterface: 16001 });
  assert.deepEqual(ready.problems, []);
  assert.deepEqual([ready.facts.version, ready.facts.interfaces, ready.facts.tagged, ready.facts.workflow], ['0.1.0', [16001], false, 'missing']);
  assert.ok(ready.facts.files === 3 && ready.facts.bytes > 5000, 'the TOC, the runtime and the module');
  assert.ok(ready.notes.some((note) => /There is no LICENSE file/.test(note)));
  assert.ok(ready.notes.some((note) => /history carries one author name and email address\. They become public/.test(note)));
  assert.deepEqual(ready.listed, ['Authors in the history:', 'MyUI <player@wow-copilot.invalid>'], 'what git says is kept apart from the helper\'s sentences');
  assert.ok(!ready.notes.join(' ').includes('player@'), 'and is not repeated in them');

  // Not saved.
  fs.appendFileSync(w.clock, '-- a note\n');
  assert.match(check(w).problems.join('\n'), /There are changes that are not saved in a checkpoint/);
  save(w);

  // A module that uses the bridge. A mention in a comment or inside a longer name is not a use.
  fs.writeFileSync(w.clock, [
    'local ADDON, ns = ...', '-- WowCopilot is not used here', '--[[ nor here:', 'WowCopilot.RegisterWorkspace()', ']]',
    'local M = ns.NewModule("Clock")', 'local WowCopilotUI_Frame, note = nil, "see -- WowCopilot"', 'function M:OnEnable()', '    if WowCopilot then WowCopilot.RegisterWorkspace("x", {}) end',
    '    local db = WowCopilotDB', 'end', '',
  ].join('\n'));
  save(w);
  const uses = check(w);
  assert.match(uses.problems.join('\n'), /^3 line\(s\) in the addon's Lua use the bridge \(WowCopilot\)/m);
  assert.deepEqual(uses.listed.slice(uses.listed.indexOf('Lines that use the bridge:') + 1, uses.listed.indexOf('Lines that use the bridge:') + 4),
    ['modules/Clock.lua:7', 'modules/Clock.lua:9', 'modules/Clock.lua:10']);
  fs.writeFileSync(w.clock, 'local ADDON, ns = ...\nlocal M = ns.NewModule("Clock")\nfunction M:OnEnable() end\n');
  save(w);
  assert.deepEqual(check(w).problems, []);

  // A Lua file beside the modules, named in the TOC, is looked at as well. A file whose name has letters beyond ASCII is found.
  const tocBefore = fs.readFileSync(w.ws.toc, 'utf8');
  fs.writeFileSync(path.join(w.ws.addonDir, 'Größe.lua'), 'local size = 1\n');
  fs.writeFileSync(path.join(w.ws.addonDir, 'Extra.lua'), 'WowCopilot_Receive(1, {})\n');
  fs.writeFileSync(w.ws.toc, tocBefore.replace('Runtime.lua', 'Runtime.lua\nGröße.lua\nExtra.lua'));
  save(w);
  const beside = check(w);
  assert.equal(beside.problems.length, 1, beside.problems.join('\n'));
  assert.match(beside.problems[0], /^1 line\(s\) in the addon's Lua use the bridge/);
  assert.ok(beside.listed.includes('Extra.lua:1'));
  fs.rmSync(path.join(w.ws.addonDir, 'Größe.lua'));
  fs.rmSync(path.join(w.ws.addonDir, 'Extra.lua'));
  fs.writeFileSync(w.ws.toc, tocBefore);
  save(w);
  assert.deepEqual(check(w).problems, []);

  // The TOC: a required dependency on the bridge, the wrong client, a patched client, a file that is not there, a module not listed.
  const toc = fs.readFileSync(w.ws.toc, 'utf8');
  const withToc = (text) => {
    fs.writeFileSync(w.ws.toc, text);
    save(w);
    return check(w, { clientInterface: 16001 }).problems.join('\n');
  };
  assert.match(withToc(toc.replace('## OptionalDeps: WowCopilot', '## Dependencies: Ace3, WowCopilot')), /names WowCopilot as a required dependency/);
  assert.match(withToc(toc.replace('## Interface: 16001', '## Interface: 120005')), /names no number of the Forever client/);
  assert.match(withToc(toc.replace('## Interface: 16001', '## Interface: 16000')), /made for interface 16000 and the client is 16001: the game would list the addon as out of date/);
  assert.match(withToc(toc.replace('## Version: 0.1.0', '## Version: next')), /no usable "## Version:" line/);
  assert.match(withToc(toc.replace('Runtime.lua', 'runtime.lua')), /lists runtime\.lua, which (does not exist|git does not hold under exactly that name)/);
  assert.match(withToc(toc.replace('modules\\Clock.lua\n', '')), /module list is out of step with the modules folder\. wow_apply puts it right/);
  assert.equal(withToc(toc), '');

  // Not a repository of its own.
  const loose = path.join(temp('wcp-rel-'), 'ui');
  workspaces.scaffold(TEMPLATE, loose, { addon: 'LooseUI', interfaceVersion: 16001 });
  assert.match(release.checkRelease(workspaces.findWorkspace(loose)).problems.join('\n'), /has no checkpoint yet/);
});

test('"prepare" writes the version, the workflow and a tag, and "build" makes what the workflow will', { skip: !hasGit }, () => {
  const w = workspaceWith();
  assert.throws(() => release.prepareRelease(w.ws, 'one'), /version must look like 1\.0\.0/);
  // A preview built before anything is prepared does not make the workspace look changed.
  assert.deepEqual([release.buildRelease(w.ws).tagged, w.git('status', '--porcelain')], [false, '']);
  const done = release.prepareRelease(w.ws, '1.2.3');
  assert.equal(done.tag, 'v1.2.3');
  assert.match(done.did.join('; '), /MyUI\.toc now says version 1\.2\.3; \.github\/workflows\/release\.yml written.*; saved as checkpoint [0-9a-f]{7,}; tagged v1\.2\.3/);
  assert.match(fs.readFileSync(w.ws.toc, 'utf8'), /^## Version: 1\.2\.3$/m);
  assert.equal(fs.readFileSync(path.join(w.root, release.WORKFLOW_PATH), 'utf8'), release.releaseWorkflow('MyUI'));
  assert.match(fs.readFileSync(path.join(w.root, '.gitignore'), 'utf8'), /^dist\/$/m);
  assert.equal(w.git('status', '--porcelain'), '', 'everything it wrote is saved');
  assert.equal(w.git('log', '-1', '--format=%s'), 'Release 1.2.3');
  assert.equal(w.git('rev-parse', 'v1.2.3'), w.git('rev-parse', 'HEAD'));
  const after = check(w, { clientInterface: 16001 });
  assert.deepEqual([after.problems, after.facts.tagged, after.facts.workflow], [[], true, 'current']);
  assert.throws(() => release.prepareRelease(w.ws, '1.2.3'), /The tag v1\.2\.3 exists already\. A release is not made twice/);

  // Work goes on after the tag. The release is still built from the tag.
  fs.appendFileSync(w.clock, 'WorkAfterTheRelease = true\n');
  save(w, 'More work');
  const built = release.buildRelease(w.ws);
  assert.deepEqual([built.tag, built.tagged, path.basename(built.zip)], ['v1.2.3', true, 'MyUI-v1.2.3.zip']);
  const names = release.zipEntries(fs.readFileSync(built.zip)).filter((name) => !name.endsWith('/')).sort();
  assert.deepEqual(names, ['MyUI/MyUI.toc', 'MyUI/Runtime.lua', 'MyUI/modules/Clock.lua'], 'the addon folder at the top, and nothing else of the workspace');
  const manifest = JSON.parse(fs.readFileSync(built.json, 'utf8'));
  assert.deepEqual(manifest, release.releaseJson('MyUI', '1.2.3', [16001]));
  assert.equal(instawowWouldInstall([path.basename(built.zip), 'release.json'], manifest), 'MyUI-v1.2.3.zip');
  // (instawow's other route, for a release without release.json: the folder's name is part of the zip's name.)
  assert.ok(path.basename(built.zip).includes(names[0].split('/')[0]));
  assert.ok(built.bytes < 20000 && !fs.readFileSync(built.zip).includes('WorkAfterTheRelease'), 'what came after the tag is not in it');
  assert.equal(w.git('status', '--porcelain'), '', 'the built files are not part of the repository');

  // The next version, before it is tagged, can be built as a preview from the last checkpoint.
  const toc = fs.readFileSync(w.ws.toc, 'utf8');
  fs.writeFileSync(w.ws.toc, toc.replace('## Version: 1.2.3', '## Version: 1.3.0'));
  save(w, 'Towards 1.3.0');
  const preview = release.buildRelease(w.ws);
  assert.deepEqual([preview.tag, preview.tagged, preview.from], ['v1.3.0', false, 'HEAD']);
});

// The workflow's build step is a shell script that runs on GitHub. Run here, on the same
// repository and tag, it has to produce what the helper's own build produces.
const hasBash = spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' }).stdout?.trim() === 'ok';

test('the script the workflow runs on GitHub builds the same release as the helper does here', { skip: !hasGit || !hasBash }, () => {
  const w = workspaceWith();
  // Two interface numbers, and Windows line ends in the TOC, as a workspace on Windows may have.
  fs.writeFileSync(w.ws.toc, fs.readFileSync(w.ws.toc, 'utf8').replace('## Interface: 16001', '## Interface: 16001, 16002').replace(/\n/g, '\r\n'));
  save(w, 'Two interface numbers');
  release.prepareRelease(w.ws, '2.0.0');
  const local = release.buildRelease(w.ws);

  const workflow = release.releaseWorkflow('MyUI');
  const block = /- name: Build the zip and release\.json\n {8}run: \|\n((?: {10}.*\n| *\n)+)/.exec(workflow);
  assert.ok(block, 'the build step is where it is expected');
  const script = block[1].split('\n').map((line) => line.replace(/^ {10}/, '')).join('\n');
  const there = temp('wcp-ci-');
  assert.equal(spawnSync('git', ['clone', '-q', w.root, there]).status, 0);
  const run = (tag) => spawnSync('bash', ['-c', script], { cwd: there, encoding: 'utf8', env: { ...process.env, ADDON: 'MyUI', GITHUB_REF_NAME: tag } });
  const done = run('v2.0.0');
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(there, 'release.json'), 'utf8')), JSON.parse(fs.readFileSync(local.json, 'utf8')));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(there, 'release.json'), 'utf8')).releases[0].metadata,
    [{ flavor: 'forever', interface: 16001 }, { flavor: 'forever', interface: 16002 }]);
  const names = (file) => release.zipEntries(fs.readFileSync(file)).filter((name) => !name.endsWith('/')).sort();
  assert.deepEqual(names(path.join(there, 'MyUI-v2.0.0.zip')), names(local.zip));
  // A version that is more than a version number builds nothing: it would end up inside release.json.
  const tocPath = path.join(there, 'MyUI', 'MyUI.toc');
  const good = fs.readFileSync(tocPath, 'utf8');
  fs.writeFileSync(tocPath, good.replace('## Version: 2.0.0', '## Version: 2.0.0","x":"'));
  const odd = run('v2.0.0');
  assert.equal(odd.status, 1);
  assert.match(odd.stdout, /is not a plain version number/);
  fs.writeFileSync(tocPath, good);
  // A tag that does not match the TOC's version builds nothing: the release would lie about what it is.
  fs.rmSync(path.join(there, 'release.json'));
  const wrong = run('v2.0.1');
  assert.equal(wrong.status, 1);
  assert.match(wrong.stdout, /The tag v2\.0\.1 does not match '## Version: 2\.0\.0'/);
  assert.ok(!fs.existsSync(path.join(there, 'release.json')) && !fs.existsSync(path.join(there, 'MyUI-v2.0.1.zip')));
});

test('the release tool says what it found and did, keeps file names and git\'s words apart, and never claims to publish', { skip: !hasGit }, async () => {
  const w = workspaceWith('WowCopilotUI'); // a name the check for bridge names must not trip over
  const ctx = new Context({ home: temp('wcp-home-'), pluginRoot: PLUGIN, projectDir: w.root });
  const first = await callTool(ctx, 'wow_release', {});
  assert.match(first.text, /^"WowCopilotUI" is ready for a release\.\n\nVersion in the TOC: 0\.1\.0\. Interface: 16001\. The addon folder holds 3 file\(s\)/);
  assert.match(first.text, /Release workflow \(\.github\/workflows\/release\.yml\): not written yet; "prepare" writes it\./);
  assert.match(first.text, /Nothing here goes online\. Publishing is the player's own step/);
  const [own, outside] = first.text.split('<game-data');
  assert.ok(!own.includes('player@wow-copilot.invalid') && outside.includes('WowCopilotUI <player@wow-copilot.invalid>'), 'an author\'s name and address are not among the helper\'s own words');

  fs.appendFileSync(w.clock, '-- unsaved\n');
  const blocked = await callTool(ctx, 'wow_release', { action: 'prepare', version: '1.0.0' });
  assert.equal(blocked.isError, true);
  assert.match(blocked.text, /^Nothing was changed, because the addon is not ready for a release:\n {2}- There are changes that are not saved/);
  assert.equal(w.git('tag'), '');
  save(w);
  assert.match((await callTool(ctx, 'wow_release', { action: 'prepare' })).text, /^version is needed to prepare a release/);
  const prepared = await callTool(ctx, 'wow_release', { action: 'prepare', version: 'v1.0.0' });
  assert.equal(prepared.isError, false, prepared.text);
  assert.match(prepared.text, /^Release 1\.0\.0 of "WowCopilotUI" is prepared:\n {2}- WowCopilotUI\.toc now says version 1\.0\.0/);
  assert.match(prepared.text, /Nothing has been pushed\./);
  assert.match(prepared.text, /The release appears on GitHub once the tag v1\.0\.0 is pushed there/);
  assert.match((await callTool(ctx, 'wow_release', {})).text, /Version in the TOC: 1\.0\.0, tagged v1\.0\.0\..*\n.*in place\./);
  const built = await callTool(ctx, 'wow_release', { action: 'build' });
  assert.match(built.text, /^Built from the tag v1\.0\.0:\n {2}- .*WowCopilotUI-v1\.0\.0\.zip \(3 file\(s\), \d+ KB\)\n {2}- .*release\.json/);
  assert.match(built.text.split('<game-data')[1], /In the zip:\nWowCopilotUI\/Runtime\.lua\nWowCopilotUI\/WowCopilotUI\.toc\nWowCopilotUI\/modules\/Clock\.lua\n/);
  assert.match((await callTool(ctx, 'wow_release', { action: 'upload' })).text, /action must be "check", "prepare" or "build"/);
});
