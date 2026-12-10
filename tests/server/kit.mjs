// Shared by the helper's test files: a fake game folder, and log lines as the bridge writes them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as addons from '../../plugins/wow-copilot/server/lib/addons.mjs';
import { adler32 } from '../../plugins/wow-copilot/server/lib/wire.mjs';

// No test may find, let alone write into, a real game on this computer: the helper looks
// only where a test tells it to. Child processes inherit this.
process.env.WOW_COPILOT_GAME_BASES = '';

export const ROOT = path.join(import.meta.dirname, '..', '..');
// What ships to a user is the plugin folder; the rest of the repository is the workshop.
export const PLUGIN = path.join(ROOT, 'plugins', 'wow-copilot');
export const BRIDGE_SOURCE = path.join(PLUGIN, 'addon', addons.BRIDGE);
export const TEMPLATE = path.join(PLUGIN, 'templates', 'workspace');
export const INSTALL = { ring: 50, interfaceVersion: 16001, installId: '0123abcd' };

export function temp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function fakeGame() {
  const base = temp('wcp-unit-');
  const game = path.join(base, 'World of Warcraft', '_forever_');
  fs.mkdirSync(path.join(game, 'Interface', 'AddOns'), { recursive: true });
  fs.mkdirSync(path.join(game, 'Logs'), { recursive: true });
  fs.mkdirSync(path.join(game, 'WTF', 'Account', 'TEST', 'SavedVariables'), { recursive: true });
  fs.writeFileSync(path.join(base, 'World of Warcraft', '.build.info'),
    'Branch!STRING:0|Active!DEC:1|Version!STRING:0|Product!STRING:0\nus|1|12.0.5.60000|wow\nus|1|1.60.1.71309|wowf\n');
  return game;
}

/** A log line as the bridge would write it. Anything in `body` replaces the usual fields. */
export function frame(session, seq, body) {
  const json = JSON.stringify({ v: 1, s: session, q: seq, ...body });
  const now = new Date();
  const stamp = `${now.getMonth() + 1}/${now.getDate()} ${now.toTimeString().slice(0, 8)}.${String(now.getMilliseconds()).padStart(3, '0')}`;
  return `${stamp}  [N][Lua] WCP2 ${session} ${seq} 1/1 ${Buffer.from(json).toString('hex')} ${adler32(Buffer.from(json))}\n`;
}

export const hello = (session, cursor = 0) => frame(session, 1, {
  t: 'hello', c: cursor, a: 0, d: { why: 'knock', ring: 50, schedule: [[10, 0.5], [90, 2], [600, 10]], dormant: 30, reserve: 5 },
});
