// The plugin as a package: the manifests, the hooks, the skills and the bridge's file list
// have to agree with each other and with the code, or an install from the marketplace breaks
// in ways no other test sees.
//   node --test "tests/server/*.test.mjs"
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { shippedBridgeVersion } from '../../server/lib/addons.mjs';
import { HELPER_VERSION, TOOLS } from '../../server/lib/tools.mjs';
import { BRIDGE_SOURCE, ROOT } from './kit.mjs';

const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');
const json = (...parts) => JSON.parse(read(...parts));
/** A path given as ${CLAUDE_PLUGIN_ROOT}/..., resolved in this repository. */
const inPlugin = (text) => path.join(ROOT, text.replace('${CLAUDE_PLUGIN_ROOT}/', ''));

test('the plugin and the helper share a version; the bridge has its own', () => {
  const plugin = json('.claude-plugin', 'plugin.json');
  assert.match(plugin.version, /^\d+\.\d+\.\d+$/);
  // Claude Code offers an update only when this number changes, so it is bumped on purpose.
  assert.equal(HELPER_VERSION, plugin.version, 'server/lib/tools.mjs');
  // The bridge's number changes only when the bridge does: a release that touches the helper
  // alone must not send every player through setup and a reload for nothing.
  const bridge = shippedBridgeVersion(BRIDGE_SOURCE);
  assert.match(bridge, /^\d+\.\d+\.\d+$/);
  assert.equal(/^## Version: (.+)$/m.exec(read('addon', 'WowCopilot', 'WowCopilot.toc'))[1], bridge, 'the bridge TOC and Core.lua agree');
  const number = (version) => version.split('.').reduce((sum, part) => sum * 1000 + Number(part), 0);
  assert.ok(number(bridge) <= number(plugin.version), 'and it is never ahead of the plugin that ships it');
});

test('the marketplace file offers the plugin at the root of this repository', () => {
  const plugin = json('.claude-plugin', 'plugin.json');
  const market = json('.claude-plugin', 'marketplace.json');
  assert.ok(market.name && market.owner?.name && market.description);
  assert.deepEqual(market.plugins.map((entry) => [entry.name, entry.source]), [[plugin.name, './']]);
  // The README's install lines name the plugin and the marketplace as they are called here.
  assert.ok(read('README.md').includes(`claude plugin install ${plugin.name}@${market.name}`));
  // A server and hooks declared in plugin.json win over the marketplace entry; they belong there.
  assert.equal(market.plugins[0].mcpServers, undefined);
});

test('what the manifests start exists, and is started without a shell', () => {
  const plugin = json('.claude-plugin', 'plugin.json');
  for (const [name, server] of Object.entries(plugin.mcpServers)) {
    assert.equal(server.command, 'node', name);
    assert.ok(fs.existsSync(inPlugin(server.args[0])), `${name}: ${server.args[0]}`);
  }
  const hooks = json('hooks', 'hooks.json');
  assert.deepEqual(Object.keys(hooks), ['hooks'], 'the event map sits under one "hooks" key');
  let count = 0;
  for (const [event, groups] of Object.entries(hooks.hooks)) {
    for (const group of groups) {
      for (const hook of group.hooks) {
        count += 1;
        assert.deepEqual([hook.type, hook.command], ['command', 'node'], event);
        // With "args" the command is run directly, so no file name can reach a shell.
        assert.ok(Array.isArray(hook.args) && fs.existsSync(inPlugin(hook.args[0])), `${event}: ${hook.args?.[0]}`);
        assert.ok(hook.timeout > 0 && hook.timeout <= 60, `${event}: a hook may not hold up a session`);
      }
    }
  }
  assert.equal(count, 2);
});

test('every skill has a name and a description, and names only tools that exist', () => {
  const tools = new Set(TOOLS.map((tool) => tool.name));
  const dirs = fs.readdirSync(path.join(ROOT, 'skills'));
  assert.deepEqual(dirs.sort(), ['build', 'doctor', 'knowledge', 'link', 'publish', 'setup', 'uninstall', 'update']);
  const mentioned = new Set();
  for (const dir of dirs) {
    const text = read('skills', dir, 'SKILL.md');
    const front = /^---\n([\s\S]*?)\n---\n/.exec(text.replace(/\r\n/g, '\n'));
    assert.ok(front, `${dir}: front matter`);
    assert.equal(/^name: (.+)$/m.exec(front[1])?.[1], dir, `${dir}: the name is the folder's`);
    const description = /^description: (.+)$/m.exec(front[1])?.[1] ?? '';
    assert.ok(description.length >= 40 && description.length <= 1024, `${dir}: description of ${description.length} characters`);
    for (const [, tool] of text.matchAll(/\b(wow_[a-z]+)\b/g)) {
      assert.ok(tools.has(tool), `${dir} names ${tool}, which is not a tool`);
      mentioned.add(tool);
    }
  }
  assert.deepEqual([...tools].filter((tool) => !mentioned.has(tool)), [], 'every tool is explained by some skill');
  const readme = read('README.md');
  assert.deepEqual([...tools].filter((tool) => !readme.includes(`\`${tool}\``)), [], 'and listed in the README');
});

test('the bridge TOC lists every file of the bridge: what it does not list is not installed', () => {
  const listed = read('addon', 'WowCopilot', 'WowCopilot.toc').split(/\r?\n/).filter((line) => /^[A-Za-z0-9_]+\.lua$/.test(line.trim())).map((line) => line.trim());
  const onDisk = fs.readdirSync(BRIDGE_SOURCE).filter((name) => name.endsWith('.lua'));
  assert.deepEqual([...listed].sort(), onDisk.sort());
  assert.equal(new Set(listed).size, listed.length);
  // Files that use another are listed after it.
  const at = (name) => listed.indexOf(name);
  for (const [first, then] of [['Json.lua', 'Core.lua'], ['Core.lua', 'Link.lua'], ['Link.lua', 'Commands.lua'], ['Commands.lua', 'Selftest.lua'], ['UI.lua', 'Boot.lua']]) {
    assert.ok(at(first) !== -1 && at(first) < at(then), `${first} before ${then}`);
  }
});

test('the plugin needs nothing installed: no package file, no dependency', () => {
  for (const name of ['package.json', 'package-lock.json', 'node_modules']) assert.ok(!fs.existsSync(path.join(ROOT, name)), name);
  const imports = new Set();
  for (const dir of ['server', path.join('server', 'lib'), 'hooks']) {
    for (const file of fs.readdirSync(path.join(ROOT, dir)).filter((name) => name.endsWith('.mjs'))) {
      // Every form an import takes: on one line or several, a bare one, and one made at run time.
      const text = read(dir, file);
      for (const [, from] of text.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) imports.add(from);
      for (const [, from] of text.matchAll(/\bimport\s+['"]([^'"]+)['"]/g)) imports.add(from);
      for (const [, from] of text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) imports.add(from);
      assert.ok(!/\brequire\s*\(/.test(text), `${dir}/${file} uses require`);
    }
  }
  assert.ok(imports.size > 10);
  assert.deepEqual([...imports].filter((from) => !from.startsWith('node:') && !from.startsWith('.')), [], 'only Node\'s own modules and this plugin\'s files');
});
