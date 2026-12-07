// Just enough image code to write the tiny textures of the signal test and to check
// the game's own TGA and PNG screenshots. No dependencies.
import zlib from 'node:zlib';

/** An uncompressed 32-bit TGA of one solid colour. */
export function makeTga(width, height, [r, g, b, a] = [255, 255, 255, 255]) {
  const header = Buffer.alloc(18);
  header[2] = 2; // uncompressed true colour
  header.writeUInt16LE(width, 12);
  header.writeUInt16LE(height, 14);
  header[16] = 32;
  header[17] = 0x28; // top-left origin, 8 alpha bits
  const pixels = Buffer.alloc(width * height * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = b;
    pixels[i + 1] = g;
    pixels[i + 2] = r;
    pixels[i + 3] = a;
  }
  return Buffer.concat([header, pixels]);
}

/** Decodes a true-colour TGA (raw or run-length encoded) to { width, height, data: RGBA rows from the top }. */
export function decodeTga(buffer) {
  const idLength = buffer[0];
  const type = buffer[2];
  const width = buffer.readUInt16LE(12);
  const height = buffer.readUInt16LE(14);
  const bpp = buffer[16];
  const topDown = (buffer[17] & 0x20) !== 0;
  if (buffer[1] !== 0 || (type !== 2 && type !== 10) || (bpp !== 24 && bpp !== 32)) {
    throw new Error(`Unsupported TGA (type ${type}, ${bpp} bits)`);
  }
  const step = bpp / 8;
  const data = Buffer.alloc(width * height * 4);
  let at = 18 + idLength;
  let pixel = 0;
  const put = (offset) => {
    const row = Math.floor(pixel / width);
    const y = topDown ? row : height - 1 - row;
    const out = (y * width + (pixel % width)) * 4;
    data[out] = buffer[offset + 2];
    data[out + 1] = buffer[offset + 1];
    data[out + 2] = buffer[offset];
    data[out + 3] = step === 4 ? buffer[offset + 3] : 255;
    pixel++;
  };
  const total = width * height;
  if (type === 2) {
    if (buffer.length < at + total * step) throw new Error('TGA is shorter than its header says');
    for (; pixel < total; at += step) put(at);
  } else {
    while (pixel < total) {
      if (at >= buffer.length) throw new Error('TGA run data ends early');
      const packet = buffer[at++];
      const count = (packet & 0x7f) + 1;
      if (packet & 0x80) {
        for (let i = 0; i < count && pixel < total; i++) put(at);
        at += step;
      } else {
        for (let i = 0; i < count && pixel < total; i++, at += step) put(at);
      }
    }
  }
  return { width, height, data };
}

/** Decodes an 8-bit RGB or RGBA PNG without interlacing. */
export function decodePng(buffer) {
  const signature = '89504e470d0a1a0a';
  if (buffer.toString('hex', 0, 8) !== signature) throw new Error('Not a PNG');
  let at = 8;
  let header = null;
  const chunks = [];
  while (at + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(at);
    const type = buffer.toString('latin1', at + 4, at + 8);
    const body = buffer.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], colour: body[9], interlace: body[12] };
    } else if (type === 'IDAT') chunks.push(body);
    else if (type === 'IEND') break;
    at += 12 + length;
  }
  if (!header) throw new Error('PNG has no header');
  if (header.depth !== 8 || (header.colour !== 2 && header.colour !== 6) || header.interlace !== 0) {
    throw new Error(`Unsupported PNG (depth ${header.depth}, colour type ${header.colour}, interlace ${header.interlace})`);
  }
  const { width, height } = header;
  const bpp = header.colour === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(chunks));
  const stride = width * bpp;
  const data = Buffer.alloc(width * height * 4);
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? line[x - bpp] : 0;
      const up = previous[x];
      const upLeft = x >= bpp ? previous[x - bpp] : 0;
      let add = 0;
      if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        add = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      } else if (filter !== 0) throw new Error(`Unknown PNG filter ${filter}`);
      line[x] = (line[x] + add) & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const out = (y * width + x) * 4;
      data[out] = line[x * bpp];
      data[out + 1] = line[x * bpp + 1];
      data[out + 2] = line[x * bpp + 2];
      data[out + 3] = bpp === 4 ? line[x * bpp + 3] : 255;
    }
    previous = line;
  }
  return { width, height, data };
}

/** Width and height of a JPEG, from its frame header. */
export function jpegSize(buffer) {
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  let at = 2;
  while (at + 9 < buffer.length) {
    if (buffer[at] !== 0xff) return null;
    const marker = buffer[at + 1];
    const length = buffer.readUInt16BE(at + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buffer.readUInt16BE(at + 5), width: buffer.readUInt16BE(at + 7) };
    }
    at += 2 + length;
  }
  return null;
}

/**
 * The box that holds the magenta test rectangle: rows and columns in which at least
 * half as many pixels match as in the fullest row or column.
 */
export function findMagentaBox(image) {
  const { width, height, data } = image;
  const rows = new Uint32Array(height);
  const columns = new Uint32Array(width);
  let count = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      if (data[at] > 200 && data[at + 1] < 70 && data[at + 2] > 200) {
        rows[y]++;
        columns[x]++;
        count++;
      }
    }
  }
  if (count === 0) return null;
  const span = (counts) => {
    const most = Math.max(...counts);
    let first = -1;
    let last = -1;
    for (let i = 0; i < counts.length; i++) {
      if (counts[i] * 2 >= most) {
        if (first === -1) first = i;
        last = i;
      }
    }
    return [first, last];
  };
  const [top, bottom] = span(rows);
  const [left, right] = span(columns);
  return { left, top, width: right - left + 1, height: bottom - top + 1, pixels: count };
}

/**
 * Where a frame should be in a screenshot, from what the game reported about it:
 * rect = left, bottom, width, height in the frame's own units; scale = its effective scale;
 * screenHeight = the screen's height in units at scale 1, which is always 768 (not
 * GetScreenHeight(), which is 768 divided by the UI scale). Screen units run from the bottom,
 * pixels from the top.
 */
export function predictBox({ rect, scale, screenHeight }, imageHeight) {
  const k = (scale * imageHeight) / screenHeight;
  const [left, bottom, width, height] = rect;
  return {
    left: Math.round(left * k),
    top: Math.round(imageHeight - (bottom + height) * k),
    width: Math.round(width * k),
    height: Math.round(height * k),
  };
}
