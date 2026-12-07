// What travels between the game and the helper, and how the helper reads the game's log.
// docs/PROTOCOL.md describes the formats. Nothing here touches the game process.
import fs from 'node:fs';

/** Adler-32 as 8 hex digits; the bridge computes the same value in the game. */
export function adler32(bytes) {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return b.toString(16).padStart(4, '0') + a.toString(16).padStart(4, '0');
}

/** A Lua string literal holding exactly the UTF-8 bytes of `text`. */
export function luaString(text) {
  const bytes = Buffer.from(String(text), 'utf8');
  const out = ['"'];
  let run = 0;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    const plain = byte >= 0x20 && byte < 0x7f && byte !== 0x22 && byte !== 0x5c;
    if (plain) continue;
    if (i > run) out.push(bytes.toString('latin1', run, i));
    run = i + 1;
    if (byte === 0x22) out.push('\\"');
    else if (byte === 0x5c) out.push('\\\\');
    else if (byte === 0x0a) out.push('\\n');
    else if (byte === 0x0d) out.push('\\r');
    else out.push('\\' + String(byte).padStart(3, '0'));
  }
  if (bytes.length > run) out.push(bytes.toString('latin1', run));
  out.push('"');
  return out.join('');
}

/** A Lua expression for a JSON-like value. */
export function toLua(value) {
  if (value === null || value === undefined) return 'nil';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Cannot write a non-finite number to Lua');
    return String(value);
  }
  if (typeof value === 'string') return luaString(value);
  if (Array.isArray(value)) return '{ ' + value.map(toLua).join(', ') + ' }';
  if (typeof value === 'object') {
    return '{ ' + Object.entries(value).map(([k, v]) => `[${luaString(k)}] = ${toLua(v)}`).join(', ') + ' }';
  }
  throw new Error(`Cannot write a ${typeof value} to Lua`);
}

/**
 * Follows a log file that another program appends to. poll() returns the complete
 * lines added since the last call. The game empties the file at launch; that shows
 * up as a smaller size or a changed first line, and reading starts over.
 */
export class LogTail {
  constructor(file) {
    this.file = file;
    this.offset = 0;
    this.partial = '';
    this.head = null;
    this.resets = 0;
    this.growth = [];
  }

  /** Skip what is in the file now. */
  seekToEnd() {
    try {
      const fd = fs.openSync(this.file, 'r');
      try {
        this.offset = fs.fstatSync(fd).size;
        this.head = readHead(fd);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      this.offset = 0;
      this.head = null;
    }
  }

  poll(now = Date.now()) {
    let fd;
    try {
      fd = fs.openSync(this.file, 'r');
    } catch {
      return { lines: [], reset: false };
    }
    try {
      const size = fs.fstatSync(fd).size;
      const head = readHead(fd);
      let reset = false;
      if (size < this.offset || (this.head !== null && this.head.length > 0 && !head.startsWith(this.head) && !this.head.startsWith(head))) {
        this.offset = 0;
        this.partial = '';
        this.resets += 1;
        reset = true;
      }
      if (head.length >= (this.head ? this.head.length : 0) || reset) this.head = head;
      if (size <= this.offset) return { lines: [], reset };
      const want = Math.min(size - this.offset, 16 * 1024 * 1024);
      const buffer = Buffer.allocUnsafe(want);
      const got = fs.readSync(fd, buffer, 0, want, this.offset);
      this.offset += got;
      this.growth.push({ t: now, size: this.offset, bytes: got });
      // latin1 keeps every byte as one character, so a line split never corrupts anything.
      const text = this.partial + buffer.toString('latin1', 0, got);
      const pieces = text.split('\n');
      this.partial = pieces.pop();
      return { lines: pieces.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line)), reset };
    } finally {
      fs.closeSync(fd);
    }
  }
}

function readHead(fd) {
  const buffer = Buffer.alloc(64);
  const got = fs.readSync(fd, buffer, 0, 64, 0);
  return buffer.toString('latin1', 0, got);
}

const STAMP = /^(\d{1,2})\/(\d{1,2}) (\d{2}):(\d{2}):(\d{2})\.(\d{3})/;

/** The local time a log line was written, from its "12/6 12:34:56.789" prefix, as epoch ms. */
export function parseStamp(line, reference = new Date()) {
  const m = STAMP.exec(line);
  if (!m) return null;
  const [month, day, hour, minute, second, ms] = m.slice(1).map(Number);
  let stamp = new Date(reference.getFullYear(), month - 1, day, hour, minute, second, ms);
  // A line from late December read in early January belongs to the year before.
  if (stamp.getTime() - reference.getTime() > 180 * 86400000) {
    stamp = new Date(reference.getFullYear() - 1, month - 1, day, hour, minute, second, ms);
  }
  return stamp.getTime();
}

const FRAME = /WCP2 ([0-9a-f]{8}) (\d+) (\d+)\/(\d+) ([0-9a-f]*) ([0-9a-f]{8})$/;

/** Puts the bridge's log lines back together into messages. */
export class FrameAssembler {
  constructor() {
    this.pending = new Map();
    this.done = new Set();
    this.bad = 0;
  }

  /** Returns a message once its last part has arrived, otherwise null. */
  push(line, seenAt = Date.now()) {
    const m = FRAME.exec(line);
    if (!m) return null;
    const session = m[1];
    const [seq, part, total] = [m[2], m[3], m[4]].map(Number);
    const key = `${session}:${seq}`;
    if (this.done.has(key) || part < 1 || part > total || total > 4096) return null;
    let entry = this.pending.get(key);
    if (!entry) {
      entry = { parts: new Array(total).fill(null), have: 0, sum: m[6], stamp: parseStamp(line) };
      this.pending.set(key, entry);
      // Half-finished messages are dropped oldest first: anything in the game can start one.
      if (this.pending.size > 256) this.pending.delete(this.pending.keys().next().value);
    }
    if (entry.parts.length !== total || entry.parts[part - 1] !== null) return null;
    entry.parts[part - 1] = m[5];
    entry.have += 1;
    if (entry.have < total) return null;
    this.pending.delete(key);
    const bytes = Buffer.from(entry.parts.join(''), 'hex');
    if (adler32(bytes) !== entry.sum) {
      this.bad += 1;
      return null;
    }
    let body;
    try {
      body = JSON.parse(bytes.toString('utf8'));
    } catch {
      this.bad += 1;
      return null;
    }
    if (!body || typeof body !== 'object' || body.s !== session) {
      this.bad += 1;
      return null;
    }
    this.done.add(key);
    if (this.done.size > 20000) {
      for (const old of this.done) {
        this.done.delete(old);
        if (this.done.size <= 10000) break;
      }
    }
    return { session, seq, body, bytes: bytes.length, stamp: entry.stamp ?? seenAt, seenAt };
  }
}
