// Image handling for screenshots, with no dependencies: read the game's TGA files, cut a
// frame out of them, shrink them, and write PNG for Claude to look at.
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

/**
 * Where a frame is in a screenshot. `rect` is the frame's GetScaledRect(): left, bottom,
 * width and height on a screen that is 768 units high, measured from the bottom left.
 * Returns a box in pixels from the top left, grown by `pad` and kept inside the image.
 * (Measured in Phase 0: pixel = scaled unit x image height / 768.)
 */
export function frameBox(rect, imageWidth, imageHeight, pad = 0) {
  const k = imageHeight / 768;
  const [left, bottom, width, height] = rect;
  const x0 = Math.max(0, Math.floor(left * k) - pad);
  const y0 = Math.max(0, Math.floor(imageHeight - (bottom + height) * k) - pad);
  const x1 = Math.min(imageWidth, Math.ceil((left + width) * k) + pad);
  const y1 = Math.min(imageHeight, Math.ceil(imageHeight - bottom * k) + pad);
  if (x1 <= x0 || y1 <= y0) return null;
  return { left: x0, top: y0, width: x1 - x0, height: y1 - y0 };
}

/** The part of an image inside `box`. */
export function crop(image, box) {
  const data = Buffer.alloc(box.width * box.height * 4);
  for (let y = 0; y < box.height; y++) {
    const from = ((box.top + y) * image.width + box.left) * 4;
    image.data.copy(data, y * box.width * 4, from, from + box.width * 4);
  }
  return { width: box.width, height: box.height, data };
}

/** Shrinks an image by a whole factor, averaging each block of pixels. */
export function shrink(image, factor) {
  if (factor <= 1) return image;
  const width = Math.floor(image.width / factor);
  const height = Math.floor(image.height / factor);
  const data = Buffer.alloc(width * height * 4);
  const area = factor * factor;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let dy = 0; dy < factor; dy++) {
        let at = ((y * factor + dy) * image.width + x * factor) * 4;
        for (let dx = 0; dx < factor; dx++, at += 4) {
          r += image.data[at];
          g += image.data[at + 1];
          b += image.data[at + 2];
        }
      }
      const out = (y * width + x) * 4;
      data[out] = Math.round(r / area);
      data[out + 1] = Math.round(g / area);
      data[out + 2] = Math.round(b / area);
      data[out + 3] = 255;
    }
  }
  return { width, height, data };
}

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Writes an image as an 8-bit RGB PNG. Each row uses the "up" filter, which suits interface art. */
export function encodePng(image) {
  const { width, height, data } = image;
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    raw[row] = y === 0 ? 0 : 2;
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) {
        const above = y === 0 ? 0 : data[at - width * 4 + c];
        raw[row + 1 + x * 3 + c] = (data[at + c] - above) & 0xff;
      }
    }
  }
  const chunk = (type, body) => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length, 0);
    out.write(type, 4, 'latin1');
    body.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}
