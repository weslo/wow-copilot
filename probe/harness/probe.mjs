#!/usr/bin/env node
// Phase 0 capability probe: the half that runs outside the game.
//
//   node probe/harness/probe.mjs install --game "<...>\_forever_" [--slots 1000]
//   node probe/harness/probe.mjs run [--max-minutes 180]
//   node probe/harness/probe.mjs status
//   node probe/harness/probe.mjs uninstall
//
// It reads and writes ordinary files only: addon files under Interface\AddOns, the game's
// Logs\General.log, its Screenshots folder and the probe's SavedVariables file. It never
// starts, inspects or sends input to the game.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { decodePng, decodeTga, findMagentaBox, jpegSize, predictBox } from './image.mjs';
import { FolderWatch, FrameAssembler, LogTail, findSavedVariables, parseSavedVariables, parseStamp } from './lanes.mjs';
import * as layout from './layout.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = path.join(here, '..', 'addon', layout.PROBE);

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    else args._.push(argv[i]);
  }
  return args;
}

function statePaths(args) {
  const dir = path.resolve(args.results || path.join(here, '..', 'results'));
  return { dir, state: path.join(dir, 'state.json') };
}

function readState(args) {
  const { state } = statePaths(args);
  try {
    return JSON.parse(fs.readFileSync(state, 'utf8'));
  } catch {
    throw new Error(`No probe is installed (missing ${state}). Run "install" first.`);
  }
}

/** The first lines of the game's log, timestamps and a little text: a launch timeline to compare runs (E10). */
function logHead(file) {
  try {
    return fs.readFileSync(file, 'latin1').split(/\r?\n/, 60).filter(Boolean).map((line) => line.slice(0, 110));
  } catch {
    return [];
  }
}

function commandInstall(args) {
  if (typeof args.game !== 'string') throw new Error('install needs --game <the game flavour folder, e.g. ...\\_forever_>');
  const gameDir = path.resolve(args.game);
  const slots = args.slots ? Number(args.slots) : 1000;
  const run = crypto.randomBytes(4).toString('hex');
  const { dir, state } = statePaths(args);
  fs.mkdirSync(dir, { recursive: true });
  const started = Date.now();
  const baseline = logHead(layout.gamePaths(gameDir).generalLog);
  const result = layout.install(gameDir, SOURCE, { run, slots });
  fs.writeFileSync(state, JSON.stringify({ run, slots, gameDir, installedAt: new Date().toISOString(), baselineLogHead: baseline }, null, 2));
  console.log(`Installed probe run ${run}: ${result.folders} folders in ${layout.gamePaths(gameDir).addons} (${Date.now() - started} ms).`);
  console.log('The game finds the new addon folders at the next login or /reload; it does not need a restart.');
}

function commandUninstall(args) {
  const state = readState(args);
  const result = layout.uninstall(state.gameDir);
  console.log(`Removed ${result.removed.length} probe folders from ${layout.gamePaths(state.gameDir).addons}.`);
  if (result.leftAlone.length > 0) console.log(`Left alone (not provably the probe's): ${result.leftAlone.join(', ')}`);
  if (args.purge) {
    const saved = findSavedVariables(state.gameDir, `${layout.PROBE}.lua`);
    if (saved) {
      fs.rmSync(saved.file, { force: true });
      fs.rmSync(`${saved.file}.bak`, { force: true });
      console.log('Removed the probe\'s SavedVariables file.');
    }
  }
}

function commandStatus(args) {
  const state = readState(args);
  const { addons } = layout.gamePaths(state.gameDir);
  const { dir } = statePaths(args);
  console.log(`run ${state.run}, ${layout.listOwned(addons).length} probe folders installed, results in ${dir}`);
  const file = path.join(dir, `run-${state.run}.json`);
  if (fs.existsSync(file)) {
    const results = JSON.parse(fs.readFileSync(file, 'utf8'));
    console.log(`phase: ${results.phase}; hellos: ${results.hellos.length}; reports: ${Object.entries(results.reports).map(([k, v]) => `${k}=${Object.keys(v).length}`).join(' ') || 'none'}`);
  } else console.log('no run output yet');
}

/**
 * Makes a parsed SavedVariables table look like the same data sent as JSON: strings as UTF-8,
 * and the probe's lists (tables with a count in `n`, which may have holes) as arrays.
 */
function fixStrings(value) {
  if (typeof value === 'string') return Buffer.from(value, 'latin1').toString('utf8');
  if (Array.isArray(value)) return value.map(fixStrings);
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    if (Number.isInteger(value.n) && value.n >= 0 && keys.every((k) => k === 'n' || (/^\d+$/.test(k) && Number(k) >= 1 && Number(k) <= value.n))) {
      return Array.from({ length: value.n }, (_, index) => fixStrings(value[String(index + 1)] ?? null));
    }
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fixStrings(v)]));
  }
  return value;
}

/** Reads the probe's saved table, without the large test payload. */
function readSaved(gameDir) {
  const found = findSavedVariables(gameDir, `${layout.PROBE}.lua`);
  if (!found) return null;
  const started = Date.now();
  const text = fs.readFileSync(found.file, 'latin1');
  const parsed = parseSavedVariables(text).WowCopilotProbeDB;
  const out = { mtimeMs: found.mtimeMs, size: found.size, parseMs: Date.now() - started, db: null, payload: null };
  if (parsed && typeof parsed === 'object') {
    const { payload, ...rest } = parsed;
    out.db = fixStrings(rest);
    if (payload && typeof payload === 'object') {
      out.payload = { bigLen: typeof payload.big === 'string' ? payload.big.length : null,
        listLen: Array.isArray(payload.list) ? payload.list.length : null };
    }
  }
  return out;
}

function inspectScreenshot(dir, shot) {
  const file = path.join(dir, shot.name);
  const info = { name: shot.name, seenAt: shot.seenAt, sizeWhenSeen: shot.sizeWhenSeen };
  try {
    const stat = fs.statSync(file);
    info.size = stat.size;
    info.mtimeMs = stat.mtimeMs;
    const ext = path.extname(shot.name).toLowerCase();
    const buffer = fs.readFileSync(file);
    let image = null;
    if (ext === '.tga') image = decodeTga(buffer);
    else if (ext === '.png') image = decodePng(buffer);
    else if (ext === '.jpg' || ext === '.jpeg') Object.assign(info, jpegSize(buffer) || {});
    if (image) {
      info.width = image.width;
      info.height = image.height;
      info.magenta = findMagentaBox(image);
    }
  } catch (error) {
    info.error = error.message;
  }
  return info;
}

async function commandRun(args) {
  const state = readState(args);
  const { run, gameDir } = state;
  const paths = layout.gamePaths(gameDir);
  const { dir } = statePaths(args);
  const scale = args['time-scale'] ? Number(args['time-scale']) : 1; // tests run the clock faster
  const maxMs = (args['max-minutes'] ? Number(args['max-minutes']) : 180) * 60000;
  const outFile = path.join(dir, `run-${run}.json`);
  const logFile = path.join(dir, `run-${run}.log`);
  const say = (text) => {
    const line = `${new Date().toISOString()} ${text}`;
    console.log(line);
    fs.appendFileSync(logFile, line + '\n');
  };

  const results = {
    run, startedAt: new Date().toISOString(), phase: 'waiting for the game', slots: state.slots,
    hellos: [], acks: [], messages: [], reports: {}, markers: {}, bufferLines: [], longLines: [],
    setup: {}, screenshots: [], saved: null, sampleLines: [], logResets: 0, baselineLogHead: state.baselineLogHead,
  };
  // The log is read from its start: if the game is already running, hellos the probe logged
  // before this program started are in there. Lines of other runs carry another run id.
  const tail = new LogTail(paths.generalLog);
  let backlog = true; // true while the lines being handled were written before this program looked
  let backlogHello = null;
  const frames = new FrameAssembler(run);
  const shots = new FolderWatch(paths.screenshots);
  let ackId = 0;
  let framesSeen = 0;
  let toggling = null; // { count, until }
  let lastFallbackAt = 0;
  let savedMtime = findSavedVariables(gameDir, `${layout.PROBE}.lua`)?.mtimeMs ?? 0;
  let savedTries = 0;
  let savedGaveUp = 0;
  let finished = false;
  let finishAt = null;
  const startedAt = Date.now();

  const save = () => {
    results.growth = summarizeGrowth(tail.growth);
    results.logResets = tail.resets;
    results.badFrames = frames.bad;
    fs.writeFileSync(outFile, JSON.stringify(results, null, 2));
  };

  const answerHello = (stage, via, probeLastAck, extra) => {
    ackId = Math.max(ackId, Number(probeLastAck) || 0) + 1;
    if (stage === 'A') {
      results.setup.A = layout.setupStageA(gameDir, run);
      toggling = { count: 0, until: Date.now() + 240000 / scale };
    } else if (stage === 'B') {
      toggling = null;
      results.setup.B = layout.setupStageB(gameDir, run);
    }
    const ack = { run, id: ackId, via, stage, wall: Date.now(), ...extra };
    layout.writeAck(gameDir, ack);
    results.acks.push(ack);
    results.phase = `stage ${stage}`;
    say(`hello (stage ${stage}, via ${via}) answered with ack ${ackId}`);
  };

  const onMessage = (message) => {
    framesSeen += 1;
    const { body } = message;
    const meta = { seq: message.seq, session: message.session, seenAt: message.seenAt, stamp: message.stamp,
      lagMs: message.stamp && !backlog ? message.seenAt - message.stamp : null, bytes: message.bytes, parts: message.parts,
      ...(backlog ? { backlog: true } : {}) };
    results.messages.push({ type: body.t, ...meta });
    if (body.t === 'hello0') {
      results.hellos.push({ kind: 'unpadded', ...meta, data: body.d });
    } else if (body.t === 'hello') {
      const early = results.hellos.find((h) => h.kind === 'unpadded' && h.session === message.session);
      results.hellos.push({ kind: 'padded', ...meta, data: body.d });
      if (backlog) {
        // Only the newest hello of the backlog is answered, once the backlog has been read.
        backlogHello = body.d;
      } else {
        // Whether a lone line reaches the disk can only be judged for a hello seen as it happened.
        const sawUnpadded = early && !early.backlog ? message.seenAt - early.seenAt > 1000 : false;
        answerHello(body.d?.stage, 'log', body.d?.lastAckId, { sawUnpadded });
      }
    } else if (body.t === 'acked') {
      if (backlog) backlogHello = null; // that hello was answered by an earlier run of this program
      else layout.resetHandshake(gameDir);
    } else if (body.t === 'report') {
      const { stage, name, data } = body.d || {};
      results.reports[stage] = results.reports[stage] || {};
      results.reports[stage][name] = { ...meta, data };
      say(`report ${stage}/${name} (${message.bytes} bytes, ${meta.lagMs} ms after it was logged)`);
    } else if (body.t === 'soak') {
      results.soak = results.soak || [];
      results.soak.push({ ...meta, data: body.d });
    } else if (body.t === 'done') {
      results.done = { ...meta, data: body.d };
      say('the probe says it is done');
      finishAt = Date.now() + 1500 / scale;
    }
  };

  const onLine = (line, seenAt) => {
    if (!line.includes('WCP')) return;
    const stamp = parseStamp(line);
    if (results.sampleLines.length < 3 && line.includes(run) && line.length < 400) results.sampleLines.push(line);
    let m = /WCPT ([0-9a-f]{8}) (\d+) (\S+) (\d+)(.*)$/.exec(line);
    if (m && m[1] === run) {
      results.markers[`${m[2]}:${m[3]}`] = { seenAt, stamp, lagMs: stamp && !backlog ? seenAt - stamp : null,
        rest: Buffer.from(m[5], 'latin1').toString('utf8').slice(0, 200) };
      return;
    }
    m = /WCPB ([0-9a-f]{8}) (\d+) (\d{4}) (b*)/.exec(line);
    if (m && m[1] === run) {
      if (!backlog) results.bufferLines.push({ index: Number(m[3]), seenAt, stamp, lineBytes: line.length });
      return;
    }
    m = /WCPL ([0-9a-f]{8}) (\d+) (\d{6}) B(L*)(E?)/.exec(line);
    if (m && m[1] === run) {
      results.longLines.push({ asked: Number(m[3]), got: m[0].length, intact: m[5] === 'E', seenAt, stamp });
      return;
    }
    const message = frames.push(line, seenAt);
    if (message) onMessage(message);
  };

  say(`run ${run}: watching ${paths.generalLog}`);
  save();
  let lastSave = Date.now();
  let lastSlow = 0;
  let lastToggle = 0;

  while (!finished) {
    const now = Date.now();
    const { lines, reset } = tail.poll(now);
    if (reset) {
      say('the game log started over (the game was launched)');
      results.launchSeenAt = now;
    }
    for (const line of lines) onLine(line, now);
    if (backlog) {
      backlog = false;
      if (backlogHello) answerHello(backlogHello.stage, 'log', backlogHello.lastAckId, { sawUnpadded: null, late: true });
    }

    if (toggling && now - lastToggle >= 300 / scale) {
      lastToggle = now;
      toggling.count += 1;
      layout.toggleStageA(gameDir, toggling.count);
      if (now > toggling.until) toggling = null;
    }

    if (now - lastSlow >= 250 / scale) {
      lastSlow = now;
      for (const shot of shots.poll(now)) {
        results.screenshots.push(shot);
        say(`new screenshot ${shot.name}`);
        // With no log message ever seen, a screenshot is the probe's other way to say hello.
        if (framesSeen === 0 && now - lastFallbackAt > 20000 / scale) {
          lastFallbackAt = now;
          const stage = results.saved?.db?.stage === 'B' ? 'B' : 'A';
          answerHello(stage, 'screenshot', results.saved?.db?.lastAckId, {});
        }
      }
      const found = findSavedVariables(gameDir, `${layout.PROBE}.lua`);
      if (found && found.mtimeMs !== savedMtime && savedTries < 40) {
        try {
          // The game may still be writing the file; a failed read is tried again on the next pass.
          const saved = readSaved(gameDir);
          savedMtime = found.mtimeMs;
          savedTries = 0;
          if (saved?.db?.run === run) {
            results.saved = saved;
            results.savedWrites = (results.savedWrites || []).concat({ at: now, size: saved.size, stage: saved.db.stage });
            say(`SavedVariables written (stage ${saved.db.stage}, ${saved.size} bytes)`);
            // Without a working log lane the saved file is the only way to learn that the probe finished.
            if (framesSeen === 0 && (saved.db.stage === 'C' || saved.db.stage === 'done')) finishAt = now + 1500 / scale;
          }
        } catch (error) {
          savedTries += 1;
          if (savedTries === 40) say(`could not read SavedVariables: ${error.message}`);
        }
      } else if (found && found.mtimeMs !== savedMtime && found.mtimeMs !== savedGaveUp) {
        // Gave up on that version of the file; a newer write gets a fresh set of tries.
        savedGaveUp = found.mtimeMs;
        savedTries = 0;
        savedMtime = found.mtimeMs;
      }
    }

    if (finishAt && now >= finishAt) finished = true;
    if (now - startedAt > maxMs) {
      say('giving up: time limit reached');
      results.timedOut = true;
      finished = true;
    }
    if (now - lastSave > 5000) {
      lastSave = now;
      save();
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }

  results.phase = results.timedOut ? 'timed out' : 'finished';
  results.finishedAt = new Date().toISOString();
  results.screenshots = results.screenshots.map((shot) => inspectScreenshot(paths.screenshots, shot));
  results.newLogHead = logHead(paths.generalLog).filter((line) => !line.includes('WCP'));
  try {
    results.saved = readSaved(gameDir) ?? results.saved;
  } catch (error) {
    results.savedError = error.message;
  }
  results.analysis = analyse(results);
  save();
  say(`results written to ${outFile}`);
  console.log(JSON.stringify(results.analysis, null, 2));
}

/** How the log file grew: each read, and the largest and most common step. */
function summarizeGrowth(growth) {
  const steps = growth.map((g) => g.bytes);
  const counts = new Map();
  for (const step of steps) {
    const rounded = Math.round(step / 1024);
    counts.set(rounded, (counts.get(rounded) || 0) + 1);
  }
  const common = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([kib, n]) => ({ kib, n }));
  return { reads: steps.length, totalBytes: steps.reduce((a, b) => a + b, 0), largestStep: Math.max(0, ...steps),
    commonStepsKiB: common, last: growth.slice(-400) };
}

/** First-pass verdicts computed from the raw results. The written report is made by reading the full file. */
function analyse(results) {
  const out = {};
  const hello = results.acks[0];
  out.helloVia = hello ? hello.via : 'none';
  out.unpaddedLineReachesDiskAlone = hello ? hello.sawUnpadded ?? null : null;
  const lags = results.messages.map((m) => m.lagMs).filter((v) => typeof v === 'number').sort((a, b) => a - b);
  if (lags.length > 0) {
    out.logLagMs = { n: lags.length, min: lags[0], median: lags[Math.floor(lags.length / 2)], max: lags[lags.length - 1] };
  }
  // Buffer size: bytes of numbered lines that arrived together.
  const batches = [];
  for (const line of results.bufferLines) {
    const last = batches[batches.length - 1];
    if (last && last.seenAt === line.seenAt) {
      last.lines += 1;
      last.bytes += line.lineBytes + 2;
    } else batches.push({ seenAt: line.seenAt, lines: 1, bytes: line.lineBytes + 2 });
  }
  out.bufferBatches = batches.map((b) => ({ lines: b.lines, bytes: b.bytes }));
  out.longLines = results.longLines.map(({ asked, got, intact }) => ({ asked, got, intact }));
  out.markers = Object.fromEntries(Object.entries(results.markers).map(([k, v]) => [k, v.lagMs]));
  out.reports = Object.fromEntries(Object.entries(results.reports).map(([stage, reports]) => [stage, Object.keys(reports)]));
  out.savedStage = results.saved?.db?.stage ?? null;
  out.screenshots = results.screenshots.map((s) => ({ name: s.name, size: s.size, width: s.width, height: s.height, magenta: s.magenta, error: s.error }));

  // E5: does the test rectangle sit where the game said the frame is?
  const reportShots = results.reports.A?.screenshots?.data?.shots ?? results.saved?.db?.reports?.A?.screenshots?.shots;
  if (Array.isArray(reportShots)) {
    out.swatch = [];
    for (const shot of reportShots) {
      const geometry = shot?.swatch;
      if (!geometry?.rect?.ok) continue;
      const rect = geometry.rect.v;
      const scale = geometry.scale?.v?.[0];
      // 768, not GetScreenHeight(): the first real run showed that GetScreenHeight() is already
      // divided by the UI scale (1200 at scale 0.64), so using it with the scale counts it twice.
      const screenHeight = 768;
      // The file of this shot: right format, written closest to the moment the probe noted.
      const ext = { jpeg: '.jpg', tga: '.tga', png: '.png' }[shot.format];
      const image = results.screenshots
        .filter((s) => s.magenta && path.extname(s.name).toLowerCase() === ext && Math.abs((s.mtimeMs ?? 0) / 1000 - shot.epoch) < 5)
        .sort((a, b) => Math.abs(a.mtimeMs / 1000 - shot.epoch) - Math.abs(b.mtimeMs / 1000 - shot.epoch))[0];
      if (!image) {
        out.swatch.push({ label: shot.label, found: false });
        continue;
      }
      out.swatch.push({ label: shot.label, file: image.name, found: image.magenta,
        predicted: predictBox({ rect, scale, screenHeight }, image.height) });
    }
  }

  // E9: can this side read what the game encoded?
  const encoding = results.reports.A?.encoding?.data;
  if (encoding && !encoding.missing) {
    out.encoding = {};
    try {
      out.encoding.json = JSON.parse(encoding.json.v[0]).name === 'wow-copilot';
    } catch (error) {
      out.encoding.json = `failed: ${error.message}`;
    }
    const packed = encoding.deflate?.b64?.v?.[0];
    if (typeof packed === 'string') {
      const bytes = Buffer.from(packed, 'base64');
      for (const [name, fn] of [['raw deflate', zlib.inflateRawSync], ['zlib', zlib.inflateSync], ['gzip', zlib.gunzipSync]]) {
        try {
          if (fn(bytes).length === encoding.deflate.sourceLen) out.encoding.deflateFormat = name;
        } catch {
          // not this container
        }
      }
    }
  }
  return out;
}

const commands = { install: commandInstall, uninstall: commandUninstall, status: commandStatus, run: commandRun };
const args = parseArgs(process.argv.slice(2));
const command = commands[args._[0]];
if (!command) {
  console.error('usage: probe.mjs install --game <folder> [--slots N] | run [--max-minutes N] | status | uninstall [--purge]');
  process.exit(2);
}
try {
  await command(args);
} catch (error) {
  console.error(`error: ${error.message}`);
  process.exit(1);
}
