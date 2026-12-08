#!/usr/bin/env node
// SessionStart hook. When Claude Code starts in a wow-copilot workspace and something there
// is out of step (the plugin was updated, the game was patched, the addon is not linked),
// it says so in a sentence or two, which Claude Code hands to Claude as context.
//
// It says nothing when all is well and nothing outside a workspace, reads a few small files,
// never talks to the game, and never fails a session: any error ends it quietly.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

async function main() {
  let input = '';
  if (!process.stdin.isTTY) {
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) {
      input += chunk;
      if (input.length > 1e6) break;
    }
  }
  let event = {};
  try {
    event = JSON.parse(input || '{}');
  } catch {
    // no event: fall back on the environment
  }
  const cwd = (typeof event.cwd === 'string' && event.cwd) || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const { findWorkspace } = await import('../server/lib/workspace.mjs');
  const workspace = findWorkspace(cwd);
  if (!workspace) return;
  const { Context, notices } = await import('../server/lib/tools.mjs');
  const pluginRoot = process.env.CLAUDE_PLUGIN_ROOT || path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const lines = notices(new Context({ pluginRoot, projectDir: cwd }), workspace);
  if (lines.length) process.stdout.write(`${lines.join('\n')}\n`);
}

main().catch(() => {}).finally(() => process.exit(0));
