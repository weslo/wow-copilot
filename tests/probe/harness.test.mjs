// Unit tests for the probe harness: node --test tests/probe/
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { decodePng, decodeTga, findMagentaBox, makeTga, predictBox } from '../../probe/harness/image.mjs';
import { FrameAssembler, LogTail, adler32, luaString, parseSavedVariables, parseStamp, toLua } from '../../probe/harness/lanes.mjs';
import * as layout from '../../probe/harness/layout.mjs';

const SOURCE = path.join(import.meta.dirname, '..', '..', 'probe', 'addon', layout.PROBE);

function fakeGame() {
  const game = fs.mkdtempSync(path.join(os.tmpdir(), 'wcp-test-'));
  fs.mkdirSync(path.join(game, 'Interface', 'AddOns'), { recursive: true });
  return game;
}

test('adler32 matches the known value for "Wikipedia"', () => {
  assert.equal(adler32(Buffer.from('Wikipedia')), '11e60398');
});

test('Lua literals keep every byte', () => {
  assert.equal(luaString('a"b\\c\nd'), '"a\\"b\\\\c\\nd"');
  assert.equal(luaString('é'), '"\\195\\169"');
  assert.equal(toLua({ a: [1, true, null], b: 'x' }), '{ ["a"] = { 1, true, nil }, ["b"] = "x" }');
});

test('log stamps are read as local time', () => {
  const stamp = parseStamp('12/6 12:34:56.789  [N][Connection] hello', new Date(2026, 11, 6, 15, 0, 0));
  assert.equal(stamp, new Date(2026, 11, 6, 12, 34, 56, 789).getTime());
});

test('frames are reassembled and checked', () => {
  const json = JSON.stringify({ t: 'report', d: { text: 'é'.repeat(900) } });
  const hex = Buffer.from(json).toString('hex');
  const sum = adler32(Buffer.from(json));
  const frames = new FrameAssembler('abcdef01');
  const total = Math.ceil(hex.length / 3000);
  let message = null;
  for (let i = 0; i < total; i++) {
    assert.equal(message, null);
    message = frames.push(`12/6 12:34:56.789  [N][AddOn] WCP1 abcdef01 2 7 ${i + 1}/${total} ${hex.slice(i * 3000, (i + 1) * 3000)} ${sum}`);
  }
  assert.equal(message.body.d.text.length, 900);
  assert.equal(message.session, 2);
  assert.equal(frames.push(`x WCP1 abcdef01 2 8 1/1 ${hex.slice(0, 20)} 00000000`), null);
  assert.equal(frames.bad, 1);
  assert.equal(frames.push(`x WCP1 99999999 2 9 1/1 ${hex} ${sum}`), null, 'another run is ignored');
});

test('the log tail starts over when the game empties the file', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wcp-test-')), 'General.log');
  fs.writeFileSync(file, 'old 1\nold 2\npart');
  const tail = new LogTail(file);
  assert.deepEqual(tail.poll().lines, ['old 1', 'old 2']);
  fs.appendFileSync(file, 'ial\n');
  assert.deepEqual(tail.poll().lines, ['partial']);
  fs.writeFileSync(file, 'new 1\n');
  const after = tail.poll();
  assert.equal(after.reset, true);
  assert.deepEqual(after.lines, ['new 1']);
});

test('SavedVariables text is parsed', () => {
  const text = '\nWowCopilotProbeDB = {\n\t["stage"] = "B",\n\t["list"] = {\n\t\t1, -- [1]\n\t\t"two", -- [2]\n\t\ttrue, -- [3]\n\t},\n'
    + '\t["mixed"] = {\n\t\t"first", -- [1]\n\t\t["n"] = 1,\n\t},\n\t["text"] = "a\\"b\\\\c\\nd",\n\t["num"] = -1.5e+15,\n\t[7] = false,\n}\nOther = nil\n';
  const parsed = parseSavedVariables(text);
  assert.deepEqual(parsed.WowCopilotProbeDB, { stage: 'B', list: [1, 'two', true], mixed: { 1: 'first', n: 1 },
    text: 'a"b\\c\nd', num: -1.5e15, 7: false });
  assert.equal(parsed.Other, null);
});

test('TGA and PNG round trip and the magenta box is found', () => {
  const tga = decodeTga(makeTga(8, 4, [255, 0, 255, 255]));
  assert.deepEqual([tga.width, tga.height], [8, 4]);
  assert.deepEqual(findMagentaBox(tga), { left: 0, top: 0, width: 8, height: 4, pixels: 32 });

  const width = 6;
  const height = 5;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let x = 2; x < 5; x++) raw.set([255, 0, 255], (width * 3 + 1) * 3 + 1 + x * 3); // row 3, columns 2..4
  const chunk = (type, body) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, body, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  assert.deepEqual(findMagentaBox(decodePng(png)), { left: 2, top: 3, width: 3, height: 1, pixels: 3 });
  assert.deepEqual(predictBox({ rect: [100, 200, 256, 128], scale: 1, screenHeight: 768 }, 1080), { left: 141, top: 619, width: 360, height: 180 });
});

test('install writes only its own folders and uninstall removes only those', () => {
  const game = fakeGame();
  const addons = path.join(game, 'Interface', 'AddOns');
  fs.mkdirSync(path.join(addons, 'OtherAddon'));
  fs.writeFileSync(path.join(addons, 'OtherAddon', 'OtherAddon.toc'), '## Interface: 16001\n');
  const result = layout.install(game, SOURCE, { run: '0123abcd', slots: 60 });
  assert.equal(result.folders, 63); // probe, Edit, EditLoD, 60 slots
  assert.match(fs.readFileSync(path.join(addons, layout.PROBE, 'Config.lua'), 'utf8'), /run = "0123abcd", slots = 60/);
  layout.setupStageA(game, '0123abcd');
  assert.equal(layout.listOwned(addons).length, 66); // plus LateA, LateB, the late slot
  const removed = layout.uninstall(game);
  assert.equal(removed.removed.length, 66);
  assert.deepEqual(fs.readdirSync(addons), ['OtherAddon']);
});

test('a folder with the probe\'s name but without its marker is never touched', () => {
  const game = fakeGame();
  const addons = path.join(game, 'Interface', 'AddOns');
  const foreign = path.join(addons, 'WowCopilotProbe_Edit');
  fs.mkdirSync(foreign);
  fs.writeFileSync(path.join(foreign, 'keep.txt'), 'mine');
  assert.throws(() => layout.install(game, SOURCE, { run: '0123abcd', slots: 60 }), /not its own; nothing was written/);
  assert.deepEqual(fs.readdirSync(addons), ['WowCopilotProbe_Edit']);
  assert.deepEqual(layout.uninstall(game), { removed: [], leftAlone: ['WowCopilotProbe_Edit'] });
  assert.equal(fs.readFileSync(path.join(foreign, 'keep.txt'), 'utf8'), 'mine');
});

test('a junction with the probe\'s name is never followed', { skip: process.platform !== 'win32' }, () => {
  const game = fakeGame();
  const addons = path.join(game, 'Interface', 'AddOns');
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'wcp-target-'));
  fs.writeFileSync(path.join(target, 'WowCopilotProbe.toc'), `## Interface: 16001\n${layout.MARKER}\n`);
  fs.writeFileSync(path.join(target, 'keep.txt'), 'mine');
  fs.symlinkSync(target, path.join(addons, 'WowCopilotProbe'), 'junction');
  assert.equal(layout.ownership(addons, 'WowCopilotProbe').owned, false);
  assert.throws(() => layout.install(game, SOURCE, { run: '0123abcd', slots: 60 }), /not its own/);
  assert.deepEqual(layout.uninstall(game).removed, []);
  assert.equal(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'mine');
});

test('file names that leave the probe folders are refused', () => {
  const game = fakeGame();
  const addons = path.join(game, 'Interface', 'AddOns');
  assert.throws(() => layout.writeProbeFile(addons, 'OtherAddon', ['x.lua'], ''), /not the probe's/);
  assert.throws(() => layout.writeProbeFile(addons, 'WowCopilotProbe', ['..', 'x.lua'], ''), /unsafe file name/);
  assert.throws(() => layout.writeProbeFile(addons, 'WowCopilotProbe', ['a\\b.lua'], ''), /unsafe file name/);
});
