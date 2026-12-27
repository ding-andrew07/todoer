import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const isTempName = (name: string): boolean => /^\.todoer-[0-9a-f]{12}\.tmp$/.test(name);

export const errorCode = (error: unknown): string => (error as NodeJS.ErrnoException | null)?.code ?? '';

/**
 * Replaces a file in one step, so readers see the old or the new text and never a part. `mayReplace` runs right
 * before that step, after all slow work is done; when it returns false nothing changes.
 */
export function writeAtomic(path: string, data: string | Buffer, mayReplace: () => boolean = () => true, mode = 0o666): boolean {
  const temp = join(dirname(path), `.todoer-${randomBytes(6).toString('hex')}.tmp`);
  let renamed = false;
  try {
    const file = openSync(temp, 'wx', mode);
    try {
      const bytes = Buffer.from(data as string);
      for (let at = 0; at < bytes.length;) at += writeSync(file, bytes, at);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    if (!mayReplace()) return false;
    renameSync(temp, path);
    renamed = true;
    return true;
  } finally {
    if (!renamed) rmSync(temp, { force: true });
  }
}
