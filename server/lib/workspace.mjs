// The user's workspace: a repository of their own that holds the addon they build.
// The helper creates it from templates/workspace, keeps the addon's module list in its TOC
// in step with the modules folder, and can run luacheck on it when luacheck is installed.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { checkAddonName } from './addons.mjs';

export const WORKSPACE_FILE = 'wow-copilot.json';
const BEGIN = '# wow-copilot:modules:begin';
const END = '# wow-copilot:modules:end';

/** Names derived from the addon's name, for the template. */
export function templateValues(addon, title, interfaceVersion, slash) {
  const identifier = addon.replace(/[^A-Za-z0-9_]/g, '_');
  const command = (slash || addon.replace(/[^A-Za-z0-9]/g, '')).replace(/^\//, '').toLowerCase();
  if (!/^[a-z][a-z0-9]{1,23}$/.test(command)) throw new Error('A slash command must be 2 to 24 letters or digits, starting with a letter.');
  return {
    ADDON: addon,
    TITLE: title || addon,
    INTERFACE: String(interfaceVersion),
    DB: `${identifier}DB`,
    SLASH: command,
    SLASHKEY: identifier.toUpperCase(),
  };
}

function fill(text, values) {
  return text.replace(/\{\{([A-Z]+)\}\}/g, (whole, key) => (key in values ? values[key] : whole));
}

function isEmptyDir(dir) {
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
  return { root, addon, addonDir: path.join(root, addon), files: written };
}

/** Starts a git repository in the workspace and makes the first commit, when git is there. */
export function gitInit(root) {
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
  if (fs.existsSync(path.join(root, '.git'))) return { git: 'already a repository' };
  const init = git('init', '-q');
  if (init.error || init.status !== 0) return { git: 'git is not available; the workspace is not a repository' };
  git('add', '-A');
  const commit = git('commit', '-q', '-m', 'Create the workspace with wow-copilot');
  return { git: commit.status === 0 ? 'repository created with a first commit' : 'repository created; the first commit is left to you' };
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
      return { root: dir, addon, addonDir, toc: path.join(addonDir, `${addon}.toc`) };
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

/** Runs luacheck on the addon when it is installed. Returns null when it is not. */
export function lint(workspace) {
  // On Windows luacheck is often a .bat file, which only a shell can start. The command line
  // is fixed text and runs inside the addon folder, so nothing from outside reaches the shell.
  const options = { cwd: workspace.addonDir, encoding: 'utf8', windowsHide: true, timeout: 30000 };
  const result = process.platform === 'win32'
    ? spawnSync('luacheck . --formatter plain --codes --no-color', { ...options, shell: true })
    : spawnSync('luacheck', ['.', '--formatter', 'plain', '--codes', '--no-color'], options);
  if (result.error || (result.status !== 0 && !result.stdout)) return null;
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
