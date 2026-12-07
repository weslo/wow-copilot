#!/usr/bin/env node
// Runs after Claude edits or writes a file. When the file is Lua inside a wow-copilot
// workspace and luacheck is installed, it checks that one file and tells Claude about errors
// straight away, before they reach the game.
//
// Claude Code passes the tool call as JSON on stdin. Exit code 2 shows stderr to Claude;
// exit code 0 says nothing. This hook never blocks an edit: the edit has already happened.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { findWorkspace } from '../server/lib/workspace.mjs';

function read() {
  return new Promise((resolve) => {
    let text = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { text += chunk; });
    process.stdin.on('end', () => resolve(text));
    process.stdin.on('error', () => resolve(text));
  });
}

async function main() {
  let input;
  try {
    input = JSON.parse(await read());
  } catch {
    return 0;
  }
  const file = input?.tool_input?.file_path;
  if (typeof file !== 'string' || !/\.lua$/i.test(file)) return 0;
  let workspace = null;
  try {
    workspace = findWorkspace(path.dirname(path.resolve(file)));
  } catch {
    return 0;
  }
  if (!workspace) return 0;
  const relative = path.relative(workspace.root, path.resolve(file)).replace(/\\/g, '/');
  // The path goes onto a command line on Windows, so only plain names are checked.
  if (relative.startsWith('..') || !/^[A-Za-z0-9_ .\-/]+$/.test(relative)) return 0;

  const options = { cwd: workspace.root, encoding: 'utf8', windowsHide: true, timeout: 20000 };
  const result = process.platform === 'win32'
    ? spawnSync(`luacheck "${relative}" --formatter plain --codes --no-color`, { ...options, shell: true })
    : spawnSync('luacheck', [relative, '--formatter', 'plain', '--codes', '--no-color'], options);
  if (result.error || !result.stdout) return 0; // luacheck is not installed, or said nothing

  const errors = result.stdout.split(/\r?\n/).filter((line) => /: \(E\d+\) /.test(line));
  if (errors.length === 0) return 0;
  process.stderr.write(`luacheck found ${errors.length} error(s) in the file you just edited. The game would fail on them too:\n${errors.join('\n')}\n`);
  return 2;
}

main().then((code) => process.exit(code), () => process.exit(0));
