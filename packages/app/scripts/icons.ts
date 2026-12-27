/**
 * Writes the icons of the web app into public/. The picture itself is drawn in packages/desktop/src/icon.ts:
 *   node packages/app/scripts/icons.ts
 * Only needed again when the picture changes.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { iconPng as png } from '../../desktop/scripts/png.ts';
import { iconSvg } from '../../desktop/src/icon.ts';

const out = join(import.meta.dirname, '../public');
writeFileSync(join(out, 'icon.svg'), iconSvg());
writeFileSync(join(out, 'icon-192.png'), png(192, 'rounded'));
writeFileSync(join(out, 'icon-512.png'), png(512, 'rounded'));
// The system cuts these into a shape of its own. The seal stays well inside the middle 80%, which is always kept.
writeFileSync(join(out, 'icon-maskable-192.png'), png(192, 'full'));
writeFileSync(join(out, 'icon-maskable-512.png'), png(512, 'full'));
writeFileSync(join(out, 'badge-96.png'), png(96, 'badge'));
