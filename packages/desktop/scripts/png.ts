import { crc32, deflateSync } from 'node:zlib';
import { iconRgba } from '../src/icon.ts';
import type { IconLook } from '../src/icon.ts';

/** Each row starts with its filter type, 0 for none. */
function rows(size: number, look: IconLook): Buffer {
  const rgba = iconRgba(size, look);
  const out = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(out, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return out;
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** The app icon as a PNG file. */
export function iconPng(size: number, look: IconLook): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  // 8 bits per channel, red green blue alpha.
  head.set([8, 6], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head), chunk('IDAT', deflateSync(rows(size, look), { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}
