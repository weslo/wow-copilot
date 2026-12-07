#!/usr/bin/env node
// The same tools as the MCP server, from a terminal. For development and for checking an
// installation by hand.
//
//   node server/cli.mjs <tool> [name=value ...]     for example: wow_status wait_seconds=5
//   node server/cli.mjs <tool> --json '{"code":"return 1 + 1"}'
//   node server/cli.mjs uninstall                   removes the bridge and its slots from AddOns
//   node server/cli.mjs list
//
// "wow_" may be left off the tool name. Values that read as JSON (numbers, true, false) are
// taken as such; everything else is text.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { uninstallBridge } from './lib/addons.mjs';
import { Context, TOOLS, callTool } from './lib/tools.mjs';

const pluginRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const [command, ...rest] = process.argv.slice(2);

function parseArgs(words) {
  const jsonAt = words.indexOf('--json');
  if (jsonAt !== -1) return JSON.parse(words[jsonAt + 1]);
  const args = {};
  for (const word of words) {
    const eq = word.indexOf('=');
    if (eq === -1) throw new Error(`Expected name=value, got: ${word}`);
    const raw = word.slice(eq + 1);
    let value = raw;
    if (/^(true|false|-?\d+(\.\d+)?)$/.test(raw)) value = JSON.parse(raw);
    args[word.slice(0, eq)] = value;
  }
  return args;
}

async function main() {
  if (!command || command === 'help' || command === 'list') {
    console.log('Tools:');
    for (const tool of TOOLS) console.log(`  ${tool.name}  ${Object.keys(tool.inputSchema.properties || {}).join(', ')}`);
    console.log('  uninstall');
    return 0;
  }
  const context = new Context({ pluginRoot, projectDir: process.cwd() });
  try {
    if (command === 'uninstall') {
      const result = uninstallBridge(context.gameDir());
      console.log(`Removed ${result.removed.length} wow-copilot folders from AddOns.`
        + (result.leftAlone.length ? ` Left alone (not provably wow-copilot's): ${result.leftAlone.join(', ')}` : ''));
      return 0;
    }
    const name = command.startsWith('wow_') ? command : `wow_${command}`;
    const result = await callTool(context, name, parseArgs(rest));
    console.log(result.text);
    for (const image of result.images) console.log(`[picture attached: ${image.mimeType}, ${Math.round(image.data.length * 0.75)} bytes]`);
    return result.isError ? 1 : 0;
  } finally {
    context.close();
  }
}

main().then((code) => process.exit(code), (error) => {
  console.error(`error: ${error.message}`);
  process.exit(2);
});
