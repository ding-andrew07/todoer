import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

/** Builds into a folder of its own, so a build in use is not disturbed. */
export default function setup(): void {
  execFileSync(process.execPath, [join(import.meta.dirname, '../scripts/build.ts'), '--out', join(process.env.TODOER_DESKTOP_OUT!, 'dist')], { stdio: ['ignore', 'ignore', 'inherit'] });
}
