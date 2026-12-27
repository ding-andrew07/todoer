/**
 * The app icon: a wax seal with a tick, on a red tile. Drawn here once, on a 32 x 32 grid, for the desktop app
 * (which needs no image files) and for packages/app/scripts/icons.ts (which writes the web app's files).
 */
type Color = readonly [red: number, green: number, blue: number];
type Point = readonly [x: number, y: number];

const TILE_TOP: Color = [0xf5, 0x52, 0x4a];
const TILE_BOTTOM: Color = [0xdc, 0x2f, 0x2c];
const SHADOW: Color = [0x50, 0x00, 0x08];
const WAX: Color = [0xa0, 0x10, 0x20];
const RIM: Color = [0x7d, 0x0a, 0x17];
const FACE: Color = [0xb2, 0x19, 0x26];
const TICK_SHADE: Color = [0x74, 0x08, 0x1a];
const TICK: Color = [0xff, 0xf1, 0xec];

const SHADOW_OPACITY = 0.25;
const SHADOW_DROP = 0.8;
const RIM_RADIUS = 8.8;
const FACE_RADIUS = 8.3;
const FACE_DROP = 0.5;
const TICK_WIDTH = 2.9;
const TICK_DROP = 0.8;
const TICK_POINTS: readonly [Point, Point, Point] = [[11.3, 16.4], [14.7, 19.8], [21, 12.5]];

/** The wavy edge of the wax: its distance from the middle at an angle. At most 12.65, inside what a maskable icon keeps. */
const waxRadius = (angle: number): number => 11.6 + 0.65 * Math.sin(9 * angle) + 0.4 * Math.sin(4 * angle + 1);
const inWax = (x: number, y: number): boolean => Math.hypot(x - 16, y - 16) <= waxRadius(Math.atan2(y - 16, x - 16));

function nearLine(x: number, y: number, [ax, ay]: Point, [bx, by]: Point): boolean {
  const [dx, dy] = [bx - ax, by - ay];
  const along = Math.min(Math.max(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy), 0), 1);
  return Math.hypot(x - ax - along * dx, y - ay - along * dy) <= TICK_WIDTH / 2;
}
const inTick = (x: number, y: number): boolean => nearLine(x, y, TICK_POINTS[0], TICK_POINTS[1]) || nearLine(x, y, TICK_POINTS[1], TICK_POINTS[2]);

const mix = (a: Color, b: Color, part: number): Color => [a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part, a[2] + (b[2] - a[2]) * part];

/** rounded: the icon. full: without rounded corners, for systems that cut their own shape. badge: only the seal's outline, in white. */
export type IconLook = 'rounded' | 'full' | 'badge';

/** The color at a point of the drawing; null is transparent. */
function colorAt(x: number, y: number, look: IconLook): Color | null {
  if (look === 'badge') {
    // Android fills this one with a color of its own, so only the shape counts. Enlarged to use the whole picture.
    const [bx, by] = [16 + (x - 16) / 1.2, 16 + (y - 16) / 1.2];
    return inWax(bx, by) && !inTick(bx, by) ? [0xff, 0xff, 0xff] : null;
  }
  if (look === 'rounded' && Math.hypot(Math.max(Math.abs(x - 16) - 8, 0), Math.max(Math.abs(y - 16) - 8, 0)) > 8) return null;
  if (inTick(x, y)) return TICK;
  if (inTick(x, y - TICK_DROP)) return TICK_SHADE;
  if (Math.hypot(x - 16, y - 16 - FACE_DROP) <= FACE_RADIUS) return FACE;
  if (Math.hypot(x - 16, y - 16) <= RIM_RADIUS) return RIM;
  if (inWax(x, y)) return WAX;
  const tile = mix(TILE_TOP, TILE_BOTTOM, y / 32);
  return inWax(x, y - SHADOW_DROP) ? mix(tile, SHADOW, SHADOW_OPACITY) : tile;
}

const STEPS = 4;

/** Rows of red, green, blue, alpha, not premultiplied. */
export function iconRgba(size: number, look: IconLook): Buffer {
  const out = Buffer.alloc(size * size * 4);
  const at = (pixel: number, step: number): number => ((pixel + (step + 0.5) / STEPS) * 32) / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sum = [0, 0, 0];
      let hits = 0;
      for (let i = 0; i < STEPS * STEPS; i++) {
        const color = colorAt(at(x, i % STEPS), at(y, Math.floor(i / STEPS)), look);
        if (!color) continue;
        hits++;
        color.forEach((c, k) => { sum[k]! += c; });
      }
      const start = (y * size + x) * 4;
      if (hits > 0) sum.forEach((s, k) => { out[start + k] = Math.round(s / hits); });
      out[start + 3] = Math.round((hits / STEPS ** 2) * 255);
    }
  }
  return out;
}

/** The icon as premultiplied BGRA pixels, as Electron takes them. */
export function iconPixels(size: number): Buffer {
  const pixels = iconRgba(size, 'rounded');
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3]! / 255;
    const red = pixels[i]!;
    pixels[i] = Math.round(pixels[i + 2]! * alpha);
    pixels[i + 1] = Math.round(pixels[i + 1]! * alpha);
    pixels[i + 2] = Math.round(red * alpha);
  }
  return pixels;
}

export function iconSvg(): string {
  const hex = (color: Color): string => `#${color.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
  const wax = Array.from({ length: 180 }, (_, i) => {
    const angle = (i * Math.PI) / 90;
    return `${(16 + waxRadius(angle) * Math.cos(angle)).toFixed(2)} ${(16 + waxRadius(angle) * Math.sin(angle)).toFixed(2)}`;
  }).join('L');
  const tick = `M${TICK_POINTS.map((p) => p.join(' ')).join('L')}`;
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">',
    `<defs><linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${hex(TILE_TOP)}"/><stop offset="1" stop-color="${hex(TILE_BOTTOM)}"/></linearGradient></defs>`,
    '<rect width="32" height="32" rx="8" fill="url(#tile)"/>',
    `<path d="M${wax}Z" fill="${hex(SHADOW)}" opacity="${SHADOW_OPACITY}" transform="translate(0 ${SHADOW_DROP})"/>`,
    `<path d="M${wax}Z" fill="${hex(WAX)}"/>`,
    `<circle cx="16" cy="16" r="${RIM_RADIUS}" fill="${hex(RIM)}"/><circle cx="16" cy="${16 + FACE_DROP}" r="${FACE_RADIUS}" fill="${hex(FACE)}"/>`,
    `<g fill="none" stroke-width="${TICK_WIDTH}" stroke-linecap="round" stroke-linejoin="round"><path d="${tick}" stroke="${hex(TICK_SHADE)}" transform="translate(0 ${TICK_DROP})"/><path d="${tick}" stroke="${hex(TICK)}"/></g>`,
    '</svg>\n',
  ].join('');
}

export const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 256];

/** A Windows icon file with one PNG per size in ICO_SIZES. */
export function icoFile(pngOf: (size: number) => Buffer): Buffer {
  const images = ICO_SIZES.map((size) => ({ size, png: pngOf(size) }));
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    // Width and height 0 mean 256.
    head[at] = size % 256;
    head[at + 1] = size % 256;
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...images.map(({ png }) => png)]);
}
