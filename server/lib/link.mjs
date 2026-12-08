// The helper's side of the conversation with the bridge addon.
//
// In:  commands are written as Lua into slot addons that the bridge loads on a timer. The
//      helper cannot know exactly which slot the bridge loads next, so it writes the command
//      into every slot the bridge could reach, and the bridge runs each command id once.
// Out: the bridge answers through Logs\General.log, which this file follows.
//
// docs/PROTOCOL.md has the formats. Nothing here touches the game process.
import crypto from 'node:crypto';
import path from 'node:path';
import { BRIDGE, PROTOCOL, configuredRing, emptySlotLua, installedBridge, slotLua, writeSession, writeSlot } from './addons.mjs';
import { gamePaths } from './game.mjs';
import { acquireLock, gameKey, readJson, writeJson } from './home.mjs';
import { findSavedVariables } from './savedvars.mjs';
import { FrameAssembler, LogTail } from './wire.mjs';

export class LinkError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** The bridge's timing when its hello does not say: the same numbers as in Link.lua. */
export const DEFAULT_TIMING = { first: 1, growth: 1.3, caps: [[180, 5], [600, 10]], dormant: 30 };

/**
 * Walks through the bridge's slot loads after a message: the first comes `first` seconds
 * later, each gap is `growth` times the one before, up to a cap that depends on how long the
 * link has been quiet. Calls `visit(time, gap)` for each load; stops when it returns false.
 */
function walkLoads(timing, visit) {
  let time = 0;
  for (let n = 0; n < 100000; n++) {
    const cap = timing.caps.find(([until]) => time < until);
    const gap = cap ? Math.min(timing.first * timing.growth ** n, cap[1]) : timing.dormant;
    time += gap;
    if (visit(time, gap) === false) return;
  }
}

/** Version 0.1 of the bridge loaded slots at fixed rates: [[quiet for less than, every], ...]. */
function legacy(timing) {
  return Array.isArray(timing.schedule);
}

/** How many slots the bridge can have loaded in `seconds` since its last message, at most. */
export function estimatePolls(seconds, timing = DEFAULT_TIMING) {
  if (legacy(timing)) {
    let polls = 0;
    let from = 0;
    for (const [until, every] of timing.schedule) {
      if (seconds <= from) break;
      polls += (Math.min(seconds, until) - from) / every;
      from = until;
    }
    if (seconds > from) polls += (seconds - from) / timing.dormant;
    return Math.ceil(polls);
  }
  let polls = 0;
  walkLoads(timing, (time) => {
    if (time > seconds) return false;
    polls += 1;
    return true;
  });
  return polls;
}

/** The longest wait for the next slot load, once the bridge has been quiet for `seconds`. */
export function pollInterval(seconds, timing = DEFAULT_TIMING) {
  if (legacy(timing)) {
    for (const [until, every] of timing.schedule) if (seconds < until) return every;
    return timing.dormant;
  }
  let found = timing.dormant;
  walkLoads(timing, (time, gap) => {
    found = gap;
    return time <= seconds;
  });
  return found;
}

export class Link {
  /** `scale` is virtual seconds per real second; only the tests set it. */
  constructor({ gameDir, home, scale = 1 }) {
    this.gameDir = gameDir;
    this.home = home;
    this.scale = scale;
    this.paths = gamePaths(gameDir);
    // What the helper remembers and the lock it holds are per game folder: each has its own
    // slot ring. (Before version 0.5 there was one state.json and one lock.json for everything.)
    this.key = gameKey(gameDir);
    this.stateFile = path.join(home, `link-${this.key}.json`);
    this.tail = new LogTail(this.paths.generalLog);
    this.frames = new FrameAssembler();
    this.replies = new Map();
    this.notes = new Map();
    this.written = new Map();
    this.last = null;
    this.hello = null;
    this.busy = Promise.resolve();
    this.release = null;
  }

  /** Takes the single-writer lock and loads the state kept between runs. */
  open() {
    if (this.release) return;
    this.release = acquireLock(this.home, `lock-${this.key}.json`);
    const old = readJson(path.join(this.home, 'state.json'), null);
    const state = readJson(this.stateFile, null) ?? (old && typeof old === 'object' ? { serverId: old.serverId, nextId: old.nextId } : null);
    this.state = state && typeof state === 'object' ? state : {};
    if (!/^[0-9a-f]{8}$/.test(this.state.serverId || '')) this.state.serverId = crypto.randomBytes(4).toString('hex');
    if (!Number.isInteger(this.state.nextId) || this.state.nextId < 1) this.state.nextId = 1;
    this.saveState();
  }

  close() {
    if (this.release) this.release();
    this.release = null;
  }

  saveState() {
    writeJson(this.stateFile, this.state);
  }

  takeId() {
    // Never reuse an id the bridge has already seen in this session.
    const floor = Math.max(this.last ? this.last.ack + 1 : 1, ...[...this.replies.keys()].map((id) => id + 1), 1);
    if (this.state.nextId < floor) this.state.nextId = floor;
    const id = this.state.nextId;
    this.state.nextId += 1;
    this.saveState();
    return id;
  }

  /** Reads what the game has logged since the last call. */
  catchUp(now = Date.now()) {
    // One read takes at most 16 MiB, so a long log needs several.
    for (let round = 0; round < 256; round++) {
      const { lines, reset } = this.tail.poll(now);
      if (reset) {
        // The game was started again: everything known about the old session is gone.
        this.frames = new FrameAssembler();
        this.last = null;
        this.hello = null;
        this.written.clear();
        this.versionMismatch = undefined;
        this.budgetGone = null;
      }
      for (const line of lines) {
        if (!line.includes('WCP2 ')) continue;
        const message = this.frames.push(line, now);
        if (message) this.onMessage(message);
      }
      if (lines.length === 0 && !reset) break;
    }
  }

  onMessage(message) {
    const body = message.body;
    if (body.v !== PROTOCOL) {
      // A bridge of another version: the plugin was updated and the bridge was not, or the
      // other way round. Every version says hello in the same shape, so the helper can tell
      // which bridge is running and where its slot ring stands. Nothing else of it is read.
      this.versionMismatch = body.v;
      if (body.t !== 'hello') return;
    } else {
      this.versionMismatch = undefined;
    }
    // Positions and command numbers are whole and of ordinary size. A line that says otherwise
    // did not come from the bridge, and believing it would spoil the helper's own numbering.
    const count = (value) => Number.isSafeInteger(value) && value >= 0 && value < 2 ** 40;
    if (!count(body.c ?? 0) || !count(body.a ?? 0)) return;
    if (!this.last || this.last.session !== message.session) {
      this.written.clear();
      this.hello = null;
    }
    this.last = {
      session: message.session, cursor: Number(body.c) || 0, ack: Number(body.a) || 0,
      stamp: message.stamp, seenAt: message.seenAt, seq: message.seq,
    };
    const data = body.d && typeof body.d === 'object' ? body.d : {};
    if (body.t === 'hello') {
      this.hello = { ...data, session: message.session, stamp: message.stamp, protocol: body.v };
    } else if (body.t === 'reply' && count(data.id)) {
      this.replies.set(data.id, { session: message.session, data, stamp: message.stamp });
    } else if (body.t === 'note' && count(data.deferred)) {
      this.notes.set(data.deferred, { ...data, stamp: message.stamp });
    } else if (body.t === 'note' && data.budget) {
      this.budgetGone = message.session;
    }
    // Bound what is kept: the log holds a whole game session, and anything in the game can write to it.
    for (const map of [this.replies, this.notes]) {
      while (map.size > 500) map.delete(map.keys().next().value);
    }
  }

  /** How many slots setup created, read from the bridge's own file and remembered for a few seconds. */
  ringOnDisk() {
    if (!this.ringRead || Date.now() - this.ringRead.at > 5000) this.ringRead = { at: Date.now(), ring: configuredRing(this.gameDir) };
    return this.ringRead.ring;
  }

  /**
   * Says so when the only thing heard from the game speaks another version of the protocol.
   * Asked only once nothing usable has answered, so a stray line cannot stop a working link.
   */
  checkProtocol() {
    if (this.versionMismatch === undefined) return;
    throw this.protocolError(this.versionMismatch, null);
  }

  /** The error for a bridge of another protocol version. The tools add what to do about it. */
  protocolError(speaks, bridge) {
    const version = /^\d+(\.\d+){1,3}$/.test(String(bridge)) ? String(bridge) : null;
    return new LinkError('protocol', `The bridge ${version ? `running in the game is version ${version}, which` : 'in the game'} speaks version ${Number(speaks) || '?'} `
      + `of the protocol, and this helper speaks version ${PROTOCOL}. Until they match, the game runs nothing this helper sends.`, { running: version });
  }

  savedFile() {
    return findSavedVariables(this.gameDir, `${BRIDGE}.lua`);
  }

  /**
   * The interface session the bridge is in, as far as the helper can tell: its id, how many
   * slots it had loaded at its last message, and its timing. Null when there is no message
   * from a session that is still running.
   */
  get known() {
    if (!this.last || !this.hello || this.hello.session !== this.last.session) return null;
    // The saved file is written when a session ends. Newer than the last message means
    // that session is over (reload, logout or exit).
    const saved = this.savedFile();
    if (saved && saved.mtimeMs > this.last.stamp + 1500) return null;
    // The hello is text from the game's log, which any addon can write. Its numbers decide
    // which slot files get written, so they are held to what setup actually installed.
    const ring = Math.max(0, Math.min(Math.floor(Number(this.hello.ring) || 0), this.ringOnDisk()));
    return {
      ...this.last,
      protocol: this.hello.protocol ?? PROTOCOL,
      bridge: this.hello.bridge,
      cursor: Math.max(0, Math.min(Math.floor(this.last.cursor), ring)),
      ring,
      timing: this.timingOf(this.hello),
      reserve: Math.max(0, Math.min(Math.floor(Number(this.hello.reserve) || 0), ring)),
    };
  }

  /** How this bridge spaces its slot loads, from its hello. */
  timingOf(hello) {
    // Out-of-range numbers would make the helper write to the whole ring on every pass, or
    // wait for ever. Anything implausible falls back to the built-in timing.
    const within = (value, low, high) => typeof value === 'number' && value >= low && value <= high;
    const pairs = (list) => Array.isArray(list) && list.length >= 1 && list.length <= 8
      && list.every((pair) => Array.isArray(pair) && within(pair[0], 1, 86400) && within(pair[1], 0.2, 600));
    const t = hello.timing;
    if (t && typeof t === 'object' && within(t.first, 0.2, 60) && within(t.growth, 1, 4) && within(t.dormant, 1, 3600) && pairs(t.caps)) {
      return { first: t.first, growth: t.growth, caps: t.caps.map(([until, gap]) => [until, gap]), dormant: t.dormant };
    }
    const dormant = hello.dormant ?? 30;
    if (pairs(hello.schedule) && within(dormant, 1, 3600)) return { schedule: hello.schedule.map(([until, gap]) => [until, gap]), dormant };
    return DEFAULT_TIMING;
  }

  /** Virtual seconds since the bridge's last message. */
  idleSeconds(known, now = Date.now()) {
    return Math.max(0, (now - known.stamp) / 1000) * this.scale;
  }

  /** Tells the bridge, at its next load, that the helper is in use. */
  touchSession(expectBoot) {
    this.open();
    const bridge = installedBridge(this.gameDir);
    if (!bridge.installed) return false;
    writeSession(this.paths.addons, { server: this.state.serverId, wall: Math.floor(Date.now() / 1000), expectBoot });
    return true;
  }

  /**
   * Makes sure the helper knows the bridge's current session. If it does not, it knocks: it
   * writes "say hello" into every slot and waits for the bridge's next idle check.
   */
  async connect({ timeoutMs } = {}) {
    this.open();
    this.catchUp();
    if (this.known) return this.known;
    const bridge = installedBridge(this.gameDir);
    if (!bridge.installed || bridge.ring <= 0) {
      throw new LinkError('not-installed', 'The wow-copilot bridge addon is not installed in the game folder. Run the setup first.');
    }
    const wait = timeoutMs ?? 42000 / this.scale;
    const deadline = Date.now() + wait;

    // A reload that is just happening answers by itself if the helper was in use before it.
    const saved = this.savedFile();
    if (saved && Date.now() - saved.mtimeMs < 20000 / this.scale) {
      const grace = Math.min(deadline, Date.now() + 12000 / this.scale);
      while (Date.now() < grace) {
        await sleep(50);
        this.catchUp();
        if (this.known) return this.known;
      }
    }

    const now = Date.now();
    if (!this.state.knock || now - this.state.knock.at > 120000 / this.scale || this.state.knock.at > now) {
      const knock = { id: crypto.randomBytes(4).toString('hex'), at: now };
      for (let n = 1; n <= bridge.ring; n++) {
        writeSlot(this.paths.addons, n, slotLua(n, { knock: knock.id, wall: Math.floor(now / 1000) }));
      }
      this.written.clear();
      this.state.knock = knock;
      this.saveState();
    }
    while (Date.now() < deadline) {
      await sleep(50);
      this.catchUp();
      if (this.known) return this.known;
    }
    this.checkProtocol();
    throw new LinkError('no-answer', 'The game did not answer. Either it is not running with the wow-copilot bridge enabled, '
      + 'or the bridge has stopped its idle checks. The player can type /wcp in game to connect at once, or reload the interface.');
  }

  /** One request at a time: a second caller waits for the first. */
  request(command, options = {}) {
    const run = this.busy.then(() => this.requestNow(command, options));
    this.busy = run.catch(() => {});
    return run;
  }

  async requestNow(command, { timeoutMs = 20000 } = {}) {
    await this.connect();
    const id = this.takeId();
    // No answer to this command can be in the log yet. One that is there is left over from
    // another helper's numbering, or was put there by something else, and must not be taken.
    this.replies.delete(id);
    this.notes.delete(id);
    const ttl = Math.ceil(timeoutMs / 1000) + 120;
    const entry = { id, exp: Math.floor(Date.now() / 1000) + ttl, ...command };
    const signature = (session) => `${session}:${id}`;
    let deadline = null;
    let lastWindow = null;
    // A new session (the player reloaded) restarts the wait. This is the end of all waiting,
    // however many times that happens: a reload and a fresh start fit in it once, with room.
    const giveUpAt = Date.now() + 2 * timeoutMs + 60000 / this.scale;
    for (;;) {
      this.catchUp();
      const reply = this.replies.get(id);
      if (reply) {
        this.lastReplyAt = Date.now();
        return reply.data;
      }
      let known = this.known;
      if (!known) {
        // The session ended under us (the player reloaded). Find the new one and send again.
        known = await this.connect();
        deadline = null;
      }
      if (known.protocol !== PROTOCOL) {
        // The one thing every version does for any other: show its reload button, so that a
        // bridge that was updated on disk can be loaded with a click. It sends no answer back.
        if (command.kind !== 'reload' || known.cursor >= known.ring) throw this.protocolError(known.protocol, known.bridge);
        const upTo = Math.min(known.ring, known.cursor + estimatePolls(this.idleSeconds(known), known.timing) + 3);
        const reason = typeof command.reason === 'string' ? command.reason.slice(0, 160) : undefined;
        for (let n = known.cursor + 1; n <= upTo; n++) {
          writeSlot(this.paths.addons, n, slotLua(n, { s: known.session, reload: { id, reason } }));
          this.written.set(n, signature(known.session));
        }
        return { id, kind: 'reload', ok: true, shown: null, otherProtocol: known.protocol };
      }
      if (this.budgetGone === known.session) {
        throw new LinkError('budget', 'The bridge has written as much to the game log as it allows itself in one interface session, and has gone quiet. '
          + 'It has told the player so in chat. Ask them to type /reload: a reload starts a new session with a fresh allowance.');
      }
      if (known.cursor >= known.ring) {
        throw new LinkError('exhausted', 'Every slot of this interface session is used. The player has to reload the interface '
          + '(wow_reload asks for that) before the game can be reached again.');
      }
      const idle = this.idleSeconds(known);
      if (known.ack < id) {
        const upTo = Math.min(known.ring, known.cursor + estimatePolls(idle, known.timing) + 3);
        for (let n = known.cursor + 1; n <= upTo; n++) {
          if (this.written.get(n) === signature(known.session)) continue;
          writeSlot(this.paths.addons, n, slotLua(n, { s: known.session, cmds: [entry] }));
          this.written.set(n, signature(known.session));
        }
        lastWindow = { session: known.session, from: known.cursor + 1, to: upTo };
      }
      if (deadline === null) {
        const every = pollInterval(idle, known.timing);
        deadline = Date.now() + timeoutMs + ((every * 1.5 + 2) * 1000) / this.scale;
      }
      if (Date.now() > deadline || Date.now() > giveUpAt) {
        const note = this.notes.get(id);
        if (note) {
          throw new LinkError('deferred', note.dropped
            ? `The player is in combat, and the bridge did not keep command ${id}. Send it again after the fight.`
            : `The player is in combat, so the bridge is holding command ${id} until the fight ends.`, { id, dropped: Boolean(note.dropped) });
        }
        // Take the command back out of the slots, so it cannot run long after we gave up.
        if (lastWindow && known.ack < id) {
          for (let n = lastWindow.from; n <= lastWindow.to; n++) {
            if (this.written.get(n) !== signature(lastWindow.session)) continue;
            writeSlot(this.paths.addons, n, emptySlotLua(n));
            this.written.delete(n);
          }
        }
        const parked = known.reserve > 0 && known.ring - known.cursor <= known.reserve + estimatePolls(idle, known.timing);
        throw new LinkError('timeout', `The game did not answer command ${id} in time.`
          + (parked ? ' The bridge may have stopped its idle checks to save slots; the player can type /wcp in game, or reload.' : ''), { id });
      }
      await sleep(40);
    }
  }

  /** Waits for the boot report of a reload this helper asked for. Returns the hello, or null. */
  async waitForBoot(requestId, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let touched = Date.now();
    for (;;) {
      this.catchUp();
      const hello = this.hello;
      if (hello && hello.why === 'boot' && hello.boot && hello.boot.request === requestId) return hello;
      if (Date.now() > deadline) return null;
      // The bridge only reports a load when the helper was in use in the last 15 minutes.
      // While we wait, keep saying that it is.
      if (Date.now() - touched > 300000 / this.scale) {
        touched = Date.now();
        this.touchSession(requestId);
      }
      await sleep(100);
    }
  }
}
