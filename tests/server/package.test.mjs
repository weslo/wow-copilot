// The plugin as a package: the manifests, the hooks, the skills and the bridge's file list
// have to agree with each other and with the code, or an install from the marketplace breaks
// in ways no other test sees.
//   node --test "tests/server/*.test.mjs"
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { shippedBridgeVersion } from '../../plugins/wow-copilot/server/lib/addons.mjs';
import { HELPER_VERSION, TOOLS } from '../../plugins/wow-copilot/server/lib/tools.mjs';
import { BRIDGE_SOURCE, PLUGIN, ROOT } from './kit.mjs';

/** A file of the plugin, which is the folder an install copies. */
const read = (...parts) => fs.readFileSync(path.join(PLUGIN, ...parts), 'utf8');
const json = (...parts) => JSON.parse(read(...parts));
/** A file of the repository around it. */
const repo = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');
/** A path given as ${CLAUDE_PLUGIN_ROOT}/..., resolved in the plugin's folder. */
const inPlugin = (text) => path.join(PLUGIN, text.replace('${CLAUDE_PLUGIN_ROOT}/', ''));

/** Every file in the plugin's folder, as paths from that folder with forward slashes. */
function pluginFiles() {
  const out = [];
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(dir, entry.name), `${prefix}${entry.name}/`);
      else out.push(`${prefix}${entry.name}`);
    }
  };
  walk(PLUGIN, '');
  return out;
}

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

test('the marketplace file at the top of the repository offers the plugin in its own folder', () => {
  const plugin = json('.claude-plugin', 'plugin.json');
  const market = JSON.parse(repo('.claude-plugin', 'marketplace.json'));
  assert.ok(market.name && market.owner?.name && market.description);
  assert.deepEqual(market.plugins.map((entry) => [entry.name, entry.source]), [[plugin.name, './plugins/wow-copilot']]);
  assert.equal(path.resolve(ROOT, market.plugins[0].source), PLUGIN);
  assert.ok(!fs.existsSync(path.join(ROOT, '.claude-plugin', 'plugin.json')), 'the repository itself is not a plugin: an install would copy the tests and notes too');
  // Both READMEs give the install lines, with the plugin and the marketplace named as they are here.
  for (const text of [read('README.md'), repo('README.md')]) {
    assert.ok(text.includes(`claude plugin install ${plugin.name} --marketplace weslo/wow-copilot`));
    assert.ok(text.includes(`claude plugin install ${plugin.name}@${market.name}`));
  }
  // A server and hooks declared in plugin.json win over the marketplace entry; they belong there.
  assert.equal(market.plugins[0].mcpServers, undefined);
});

test('the plugin folder holds only what it should, says what it does, and starts nothing from outside itself', () => {
  // The plugin is delivered from GitHub, where nobody checks it but us. These rules are taken
  // from the checklist of Anthropic's plugin directory (as read on 2026-12-09), because they
  // are good ones whether or not the plugin is ever listed there.
  const plugin = json('.claude-plugin', 'plugin.json');
  assert.match(plugin.name, /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/);
  for (const key of ['description', 'version', 'license']) assert.ok(typeof plugin[key] === 'string' && plugin[key] !== '', key);
  assert.ok(plugin.author?.name);
  assert.equal(plugin.hooks, undefined, 'hooks/hooks.json is found by itself and is not named in the manifest');
  // What a listing shows.
  for (const key of ['homepage', 'documentationUrl', 'supportUrl', 'privacyPolicyUrl']) assert.match(plugin[key], /^https:\/\/github\.com\/weslo\/wow-copilot/, key);
  for (const key of ['documentationUrl', 'privacyPolicyUrl']) {
    const inRepo = plugin[key].replace('https://github.com/weslo/wow-copilot/blob/main/', '');
    assert.ok(fs.existsSync(path.join(ROOT, inRepo)), `${key} points at a file that exists: ${inRepo}`);
  }
  assert.equal(fs.readFileSync(inPlugin(plugin.icon.replace('./', '${CLAUDE_PLUGIN_ROOT}/'))).subarray(1, 4).toString(), 'PNG');

  // A README of its own, a license, and a plain list of everything the plugin does.
  const readme = read('README.md');
  const prose = readme.replace(/```[\s\S]*?```/g, '').split(/\s+/).filter(Boolean);
  assert.ok(prose.length >= 40, 'at least 40 words outside code blocks');
  assert.match(readme, /^## Everything the plugin runs, writes, reads and fetches$/m);
  for (const said of ['**It runs, on your computer:**', '**It writes:**', '**It reads:**', '**It fetches:**', '**It sends:** nothing']) assert.ok(readme.includes(said), said);
  assert.ok(fs.existsSync(path.join(PLUGIN, 'LICENSE')));
  assert.equal(read('LICENSE'), repo('LICENSE'), 'the same license as the repository\'s');
  assert.match(read('CHANGELOG.md'), new RegExp(`^## ${plugin.version.replace(/\./g, '\\.')}$`, 'm'), 'the changelog has an entry for this version');
  // Links out of the README go to files an installed copy has, or to full addresses.
  for (const [, target] of readme.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
    assert.ok(/^https:\/\//.test(target) || fs.existsSync(path.join(PLUGIN, target)), `README links to ${target}`);
  }

  // The files: few, small, readable, with names every system can hold.
  const files = pluginFiles();
  assert.ok(files.length > 40 && files.length <= 512);
  const seen = new Set();
  for (const file of files) {
    const size = fs.statSync(path.join(PLUGIN, file)).size;
    assert.ok(size < 256 * 1024, `${file} is ${size} bytes`);
    assert.match(file, /\.(md|json|mjs|lua|toc|png)$|(^|\/)(LICENSE|_gitignore|_gitattributes|_luacheckrc)$/, `${file}: text or a picture, nothing compiled or packed`);
    assert.ok(!/(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini|__MACOSX)(\/|$)/.test(file), file);
    assert.ok(!/[:<>|"?*]|[. ](\/|$)/.test(file), `${file}: a name Windows can hold`);
    for (const part of file.split('/').slice(0, -1)) assert.match(part, /^[A-Za-z0-9._-]+$/, `${file}: folder names are plain`);
    assert.ok(!seen.has(file.toLowerCase()), `${file} differs from another file only by capitals`);
    seen.add(file.toLowerCase());
    assert.ok(!fs.lstatSync(path.join(PLUGIN, file)).isSymbolicLink(), `${file} is a link`);
  }
  assert.ok(!/export-ignore|export-subst|filter=/.test(repo('.gitattributes')));

  // What it starts is a file of its own, named in full from the plugin's root, with plain arguments.
  const started = [...Object.values(plugin.mcpServers), ...Object.values(json('hooks', 'hooks.json').hooks).flat().flatMap((group) => group.hooks)];
  for (const entry of started) {
    assert.equal(entry.command, 'node');
    assert.equal(entry.args.length, 1);
    assert.match(entry.args[0], /^\$\{CLAUDE_PLUGIN_ROOT\}\/[A-Za-z0-9_./-]+\.mjs$/);
    assert.ok(!entry.args[0].includes('..'));
  }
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
  const dirs = fs.readdirSync(path.join(PLUGIN, 'skills'));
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
  for (const name of ['package.json', 'package-lock.json', 'node_modules']) {
    for (const dir of [ROOT, PLUGIN]) assert.ok(!fs.existsSync(path.join(dir, name)), name);
  }
  const imports = new Set();
  for (const dir of ['server', path.join('server', 'lib'), 'hooks']) {
    for (const file of fs.readdirSync(path.join(PLUGIN, dir)).filter((name) => name.endsWith('.mjs'))) {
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
