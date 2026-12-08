// The user's workspace: a repository of their own that holds the addon they build.
// The helper creates it from templates/workspace, keeps the addon's module list in its TOC
// in step with the modules folder, and can run luacheck on it when luacheck is installed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { checkAddonName } from './addons.mjs';
import { git, hasGit, luacheck } from './programs.mjs';

export const WORKSPACE_FILE = 'wow-copilot.json';
const BEGIN = '# wow-copilot:modules:begin';
const END = '# wow-copilot:modules:end';

/** The title goes into Lua strings and a TOC line, so it may not be able to end either. */
function checkTitle(title) {
  if (typeof title !== 'string' || !/^[^"\\|\u0000-\u001f]{1,60}$/.test(title)) {
    throw new Error('An addon title may be up to 60 characters, without quotes, backslashes, "|" or line breaks.');
  }
  return title;
}

/** Names derived from the addon's name, for the template. */
export function templateValues(addon, title, interfaceVersion, slash) {
  const identifier = addon.replace(/[^A-Za-z0-9_]/g, '_');
  const command = (slash || addon.replace(/[^A-Za-z0-9]/g, '')).replace(/^\//, '').toLowerCase();
  if (!/^[a-z][a-z0-9]{1,23}$/.test(command)) throw new Error('A slash command must be 2 to 24 letters or digits, starting with a letter.');
  return {
    ADDON: addon,
    TITLE: checkTitle(title || addon),
    INTERFACE: String(interfaceVersion),
    DB: `${identifier}DB`,
    SLASH: command,
    SLASHKEY: identifier.toUpperCase(),
  };
}

function fill(text, values) {
  return text.replace(/\{\{([A-Z]+)\}\}/g, (whole, key) => (key in values ? values[key] : whole));
}

const unix = (text) => text.replace(/\r\n/g, '\n');
const sha256 = (text) => crypto.createHash('sha256').update(unix(text)).digest('hex');

/** Nothing in it (a .git folder aside), or not there at all. */
export function isEmptyDir(dir) {
  try {
    return fs.readdirSync(dir).filter((name) => name !== '.git').length === 0;
  } catch {
    return true;
  }
}

/**
 * Creates a workspace at `root` from the template. Refuses a folder that already has
 * anything in it, so it can never overwrite work.
 */
export function scaffold(templateDir, root, { addon, title, interfaceVersion, slash }) {
  checkAddonName(addon);
  if (fs.existsSync(path.join(root, WORKSPACE_FILE))) throw new Error(`${root} is already a wow-copilot workspace.`);
  if (!isEmptyDir(root)) throw new Error(`${root} is not empty. Choose a new or empty folder for the workspace.`);
  const values = templateValues(addon, title, interfaceVersion, slash);
  const written = [];
  const copy = (from, to) => {
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      let name = entry.name.replace(/__ADDON__/g, addon);
      if (name === '_gitignore') name = '.gitignore';
      if (name === '_luacheckrc') name = '.luacheckrc';
      if (name === '_gitattributes') name = '.gitattributes';
      const source = path.join(from, entry.name);
      const target = path.join(to, name);
      if (entry.isDirectory()) {
        fs.mkdirSync(target, { recursive: true });
        copy(source, target);
      } else {
        fs.writeFileSync(target, fill(fs.readFileSync(source, 'utf8'), values));
        written.push(path.relative(root, target));
      }
    }
  };
  fs.mkdirSync(root, { recursive: true });
  copy(templateDir, root);
  fs.mkdirSync(path.join(root, addon, 'modules'), { recursive: true });
  // Remembered for later: what to fill into a newer Runtime.lua, and whether the one written
  // now is still untouched when that time comes.
  const runtime = fs.readFileSync(path.join(root, addon, 'Runtime.lua'), 'utf8');
  fs.writeFileSync(path.join(root, WORKSPACE_FILE), JSON.stringify({
    v: 1, addon, title: values.TITLE, slash: values.SLASH, runtime: { sha256: sha256(runtime) },
  }, null, 2) + '\n');
  return { root, addon, addonDir: path.join(root, addon), files: written };
}

/**
 * Where the workspace stands with git: { git (installed), repo (it has a repository of its
 * own), commits, outer }. `outer` is the top of another repository that the folder is part
 * of: a workspace that someone keeps inside their own repository, without ignoring it there.
 */
export function repoState(root) {
  const none = { git: false, repo: false, commits: 0, outer: null };
  if (!hasGit()) return none;
  // A folder that is not there yet (a workspace about to be made) has no repository.
  if (!fs.existsSync(root)) return { ...none, git: true };
  if (fs.existsSync(path.join(root, '.git'))) {
    const count = git(root, 'rev-list', '--count', 'HEAD');
    return { git: true, repo: true, commits: count.ok ? Number(count.out) || 0 : 0, outer: null };
  }
  const top = git(root, 'rev-parse', '--show-toplevel');
  const ignored = top.ok && top.out !== '' && git(root, 'check-ignore', '-q', '.').ok;
  return { ...none, git: true, outer: top.ok && top.out !== '' && !ignored ? path.resolve(top.out) : null };
}

/**
 * git refuses to commit until it knows a name and an email address. Someone who installed
 * git only because this tool recommends it has set neither, and would be left without undo.
 * So a commit the helper makes carries a placeholder while the computer has none. It is
 * passed to that one command and written nowhere: once the player sets a name and an email
 * of their own, the next commit uses them. Returns the extra arguments, empty when none are needed.
 */
export function identityArgs(root, name) {
  const has = (key) => git(root, 'config', key).out !== '';
  const args = [];
  if (!has('user.name')) args.push('-c', `user.name=${name}`);
  if (!has('user.email')) args.push('-c', 'user.email=player@wow-copilot.invalid');
  return args;
}

/**
 * Makes the workspace a git repository with a first commit, when git is there. Also finishes
 * the job for a workspace that was created before git was installed, or whose first commit
 * failed. A folder that is part of the player's own repository is left to that repository,
 * unless it is a workspace that is only now being created (`fresh`).
 * Returns { ok, git (what happened, for a sentence), placeholder, outer, detail (git's own words) }.
 */
export function gitInit(root, { name = 'wow-copilot', message = 'Create the workspace with wow-copilot', fresh = false } = {}) {
  const state = repoState(root);
  if (!state.git) return { ok: false, git: 'git is not installed, so the workspace is not a repository and there is no undo yet' };
  if (state.repo && state.commits > 0) return { ok: true, git: 'already a repository' };
  if (state.outer && !fresh) {
    return { ok: false, outer: state.outer, git: `it is part of your own git repository at ${state.outer}, which is left to you, so no checkpoints are made here` };
  }
  if (!state.repo && !git(root, 'init', '-q').ok) return { ok: false, git: 'git could not create a repository there' };
  const identity = identityArgs(root, name);
  git(root, 'add', '-A');
  const commit = git(root, ...identity, 'commit', '-q', '-m', message);
  const result = { placeholder: identity.length > 0, outer: state.outer };
  if (!commit.ok) return { ...result, ok: false, detail: (commit.err || commit.out).slice(0, 1500), git: 'a repository was created, but git refused the first commit' };
  return { ...result, ok: true, git: state.repo ? 'its first commit was made' : 'repository created with a first commit' };
}

/** Are these files of the workspace as git last saved them? False when it has no repository of its own. */
export function unchangedInGit(root, files) {
  const state = repoState(root);
  if (!state.repo || state.commits === 0) return false;
  const status = git(root, 'status', '--porcelain', '--', ...files);
  return status.ok && status.out === '';
}

/** Commits these files and nothing else. Returns the short id of the commit, or null. */
export function commitFiles(root, files, message, name) {
  git(root, 'add', '--', ...files);
  if (!git(root, ...identityArgs(root, name), 'commit', '-q', '-m', message, '--', ...files).ok) return null;
  return git(root, 'log', '-1', '--format=%h').out || null;
}

/** Finds the workspace that contains `start` (a folder with wow-copilot.json), or null. */
export function findWorkspace(start) {
  if (!start) return null;
  let dir = path.resolve(start);
  for (;;) {
    const file = path.join(dir, WORKSPACE_FILE);
    if (fs.existsSync(file)) {
      let config;
      try {
        config = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (error) {
        throw new Error(`${file} is not valid JSON: ${error.message}`);
      }
      const addon = config.addon;
      checkAddonName(addon);
      const addonDir = path.join(dir, addon);
      return { root: dir, addon, addonDir, toc: path.join(addonDir, `${addon}.toc`), config, configFile: file };
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** The Lua files in modules/, as TOC lines, in a stable order. */
export function listModules(workspace) {
  const dir = path.join(workspace.addonDir, 'modules');
  const found = [];
  const walk = (at, prefix) => {
    let entries = [];
    try {
      entries = fs.readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const entry of entries) {
      if (entry.isDirectory()) walk(path.join(at, entry.name), `${prefix}${entry.name}\\`);
      else if (/\.lua$/i.test(entry.name)) found.push(`${prefix}${entry.name}`);
    }
  };
  walk(dir, 'modules\\');
  return found;
}

/**
 * Makes the TOC list exactly the module files that exist. The game only loads files its
 * TOC names, so a new module that is not listed would silently not load.
 */
export function syncToc(workspace) {
  const original = fs.readFileSync(workspace.toc, 'utf8');
  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  const lines = original.split(/\r?\n/);
  const modules = listModules(workspace);
  let begin = lines.indexOf(BEGIN);
  let end = lines.indexOf(END);
  if (begin === -1 || end === -1 || end < begin) {
    // An addon that lost its markers: add them at the end, once.
    while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    lines.push('', BEGIN, END, '');
    begin = lines.indexOf(BEGIN);
    end = lines.indexOf(END);
  }
  const before = lines.slice(begin + 1, end);
  lines.splice(begin + 1, end - begin - 1, ...modules);
  const text = lines.join(newline);
  const changed = text !== original;
  if (changed) fs.writeFileSync(workspace.toc, text);
  return {
    changed,
    modules,
    added: modules.filter((m) => !before.includes(m)),
    removed: before.filter((m) => m !== '' && !modules.includes(m)),
  };
}

/** Whether the TOC already lists exactly the module files that exist. Changes nothing. */
export function tocIsCurrent(workspace) {
  const lines = fs.readFileSync(workspace.toc, 'utf8').split(/\r?\n/);
  const begin = lines.indexOf(BEGIN);
  const end = lines.indexOf(END);
  if (begin === -1 || end < begin) return false;
  const listed = lines.slice(begin + 1, end);
  const modules = listModules(workspace);
  return listed.length === modules.length && listed.every((line, i) => line === modules[i]);
}

/** The interface numbers a TOC says the addon is made for: "## Interface: 16001, 16002". */
export function tocInterfaces(text) {
  const line = /^## Interface:(.*)$/m.exec(text);
  return line ? line[1].split(',').map((part) => Number(part.trim())).filter((n) => Number.isInteger(n) && n > 0) : [];
}

/**
 * Makes the addon's TOC name the client's interface number. After a game patch the game
 * lists an addon with the old number as out of date and, unless the player has ticked "Load
 * out of date AddOns", does not load it. A TOC that names several clients keeps the others.
 */
export function syncInterface(workspace, interfaceVersion, { dryRun = false } = {}) {
  let original;
  try {
    original = fs.readFileSync(workspace.toc, 'utf8');
  } catch {
    return { changed: false, missing: true };
  }
  const before = tocInterfaces(original);
  if (before.includes(interfaceVersion)) return { changed: false, before };
  const numbers = before.length > 1 ? [...before, interfaceVersion].join(', ') : String(interfaceVersion);
  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  const text = /^## Interface:.*$/m.test(original)
    ? original.replace(/^## Interface:.*$/m, `## Interface: ${numbers}`)
    : `## Interface: ${numbers}${newline}${original}`;
  if (!dryRun) fs.writeFileSync(workspace.toc, text);
  return { changed: true, before, now: tocInterfaces(text) };
}

/** A TOC without its module list: what has to stay the same for a change to load without a reload. */
export function tocCore(text) {
  const lines = text.split(/\r?\n/);
  const begin = lines.indexOf(BEGIN);
  const end = lines.indexOf(END);
  if (begin !== -1 && end > begin) lines.splice(begin + 1, end - begin - 1);
  return lines.join('\n').trimEnd();
}

/**
 * Brings the workspace's Runtime.lua up to the version this plugin ships, but only when the
 * file is still exactly what an earlier version wrote. A runtime the user has changed is
 * theirs and is left alone.
 */
export function upgradeRuntime(templateDir, historyDir, workspace, interfaceVersion, { dryRun = false } = {}) {
  const file = path.join(workspace.addonDir, 'Runtime.lua');
  let current;
  try {
    current = unix(fs.readFileSync(file, 'utf8'));
  } catch {
    return { status: 'missing' };
  }
  const toc = fs.existsSync(workspace.toc) ? fs.readFileSync(workspace.toc, 'utf8') : '';
  const title = workspace.config.title || /^## Title:\s*(.+)$/m.exec(toc)?.[1]?.trim() || workspace.addon;
  const slash = workspace.config.slash || /^SLASH_[A-Z0-9_]+1 = "\/([a-z0-9]+)"/m.exec(current)?.[1];
  const values = templateValues(workspace.addon, title, interfaceVersion, slash);
  const version = (text) => /version = "(\d+)"/.exec(text)?.[1] ?? '?';
  const latest = fill(unix(fs.readFileSync(path.join(templateDir, '__ADDON__', 'Runtime.lua'), 'utf8')), values);
  if (current === latest) return { status: 'current', version: version(latest) };
  let pristine = workspace.config.runtime?.sha256 === sha256(current);
  if (!pristine) {
    for (const name of fs.existsSync(historyDir) ? fs.readdirSync(historyDir) : []) {
      if (fill(unix(fs.readFileSync(path.join(historyDir, name), 'utf8')), values) === current) pristine = true;
    }
  }
  if (!pristine) return { status: 'modified', version: version(current), latest: version(latest) };
  if (dryRun) return { status: 'updated', from: version(current), version: version(latest) };
  fs.writeFileSync(file, latest);
  const config = { ...workspace.config, title: values.TITLE, slash: values.SLASH, runtime: { sha256: sha256(latest) } };
  fs.writeFileSync(workspace.configFile, JSON.stringify(config, null, 2) + '\n');
  return { status: 'updated', from: version(current), version: version(latest) };
}

/** Runs luacheck on the addon when it is installed. Returns null when it is not. */
export function lint(workspace) {
  // Run inside the addon folder, where luacheck finds the workspace's .luacheckrc.
  const result = luacheck(['.', '--formatter', 'plain', '--codes', '--no-color'], workspace.addonDir);
  if (!result || (result.status !== 0 && !result.stdout)) return null;
  const errors = [];
  const warnings = [];
  for (const line of result.stdout.split(/\r?\n/)) {
    const m = /^(.+?):(\d+):(\d+): \(([EW])(\d+)\) (.*)$/.exec(line);
    if (!m) continue;
    const item = { file: m[1].replace(/\\/g, '/'), line: Number(m[2]), code: m[4] + m[5], text: m[6] };
    (m[4] === 'E' ? errors : warnings).push(item);
  }
  return { errors, warnings };
}
