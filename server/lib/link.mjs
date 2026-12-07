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
import { BRIDGE, PROTOCOL, emptySlotLua, installedBridge, slotLua, writeSession, writeSlot } from './addons.mjs';
import { gamePaths } from './game.mjs';
import { acquireLock, readJson, writeJson } from './home.mjs';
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
const DEFAULT_SCHEDULE = [[10, 0.5], [90, 2], [600, 10]];
const DEFAULT_DORMANT = 30;

/** How many slots the bridge can have loaded in `seconds` since its last message, at most. */
export function estimatePolls(seconds, schedule = DEFAULT_SCHEDULE, dormant = DEFAULT_DORMANT) {
  let polls = 0;
  let from = 0;
  for (const [until, every] of schedule) {
    if (seconds <= from) break;
    polls += (Math.min(seconds, until) - from) / every;
    from = until;
  }
  if (seconds > from) polls += (seconds - from) / dormant;
  return Math.ceil(polls);
}

/** Seconds between slot loads once the bridge has been idle for `seconds`. */
export function pollInterval(seconds, schedule = DEFAULT_SCHEDULE, dormant = DEFAULT_DORMANT) {
  for (const [until, every] of schedule) if (seconds < until) return every;
  return dormant;
}

export class Link {
  /** `scale` is virtual seconds per real second; only the tests set it. */
  constructor({ gameDir, home, scale = 1 }) {
    this.gameDir = gameDir;
    this.home = home;
    this.scale = scale;
    this.paths = gamePaths(gameDir);
    this.stateFile = path.join(home, 'state.json');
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
    this.release = acquireLock(this.home);
    const state = readJson(this.stateFile, null);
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
      this.versionMismatch = body.v;
      return;
    }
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
      this.hello = { ...data, session: message.session, stamp: message.stamp };
    } else if (body.t === 'reply' && typeof data.id === 'number') {
      this.replies.set(data.id, { session: message.session, data, stamp: message.stamp });
    } else if (body.t === 'note' && typeof data.deferred === 'number') {
      this.notes.set(data.deferred, { ...data, stamp: message.stamp });
    }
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
    return {
      ...this.last,
      ring: Number(this.hello.ring) || 0,
      schedule: Array.isArray(this.hello.schedule) ? this.hello.schedule : DEFAULT_SCHEDULE,
      dormant: Number(this.hello.dormant) || DEFAULT_DORMANT,
      reserve: Number(this.hello.reserve) || 0,
    };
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
    const ttl = Math.ceil(timeoutMs / 1000) + 120;
    const entry = { id, exp: Math.floor(Date.now() / 1000) + ttl, ...command };
    const signature = (session) => `${session}:${id}`;
    let deadline = null;
    let lastWindow = null;
    for (;;) {
      this.catchUp();
      const reply = this.replies.get(id);
      if (reply) return reply.data;
      let known = this.known;
      if (!known) {
        // The session ended under us (the player reloaded). Find the new one and send again.
        known = await this.connect();
        deadline = null;
      }
      if (known.cursor >= known.ring) {
        throw new LinkError('exhausted', 'Every slot of this interface session is used. The player has to reload the interface '
          + '(wow_reload asks for that) before the game can be reached again.');
      }
      const idle = this.idleSeconds(known);
      if (known.ack < id) {
        const upTo = Math.min(known.ring, known.cursor + estimatePolls(idle, known.schedule, known.dormant) + 3);
        for (let n = known.cursor + 1; n <= upTo; n++) {
          if (this.written.get(n) === signature(known.session)) continue;
          writeSlot(this.paths.addons, n, slotLua(n, { s: known.session, cmds: [entry] }));
          this.written.set(n, signature(known.session));
        }
        lastWindow = { session: known.session, from: known.cursor + 1, to: upTo };
      }
      if (deadline === null) {
        const every = pollInterval(idle, known.schedule, known.dormant);
        deadline = Date.now() + timeoutMs + ((every * 1.5 + 2) * 1000) / this.scale;
      }
      if (Date.now() > deadline) {
        const note = this.notes.get(id);
        if (note) {
          throw new LinkError('deferred', `The player is in combat, so the bridge is holding command ${id} until the fight ends.`, { id });
        }
        // Take the command back out of the slots, so it cannot run long after we gave up.
        if (lastWindow && known.ack < id) {
          for (let n = lastWindow.from; n <= lastWindow.to; n++) {
            if (this.written.get(n) !== signature(lastWindow.session)) continue;
            writeSlot(this.paths.addons, n, emptySlotLua(n));
            this.written.delete(n);
          }
        }
        const parked = known.reserve > 0 && known.ring - known.cursor <= known.reserve + estimatePolls(idle, known.schedule, known.dormant);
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
