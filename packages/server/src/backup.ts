import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

const KEEP = 14;

/** Backups live beside the database: `backups/<name>-YYYY-MM-DD.sqlite`. restore.ts puts one back. */
export function backupFolder(dbPath: string): string {
  return join(dirname(dbPath), 'backups');
}

/** Writes today's backup unless it exists, then deletes the oldest beyond 14. Days are in UTC. */
export function backupDaily(db: DatabaseSync, dbPath: string, nowMs: number): void {
  const folder = backupFolder(dbPath);
  const prefix = `${basename(dbPath, extname(dbPath))}-`;
  const target = join(folder, `${prefix}${new Date(nowMs).toISOString().slice(0, 10)}.sqlite`);
  if (existsSync(target)) return;

  mkdirSync(folder, { recursive: true });
  // Written under another name first, so a crash halfway never leaves a broken file that looks like a backup.
  const partial = `${target}.partial`;
  rmSync(partial, { force: true });
  db.prepare('VACUUM INTO ?').run(partial);
  const file = openSync(partial, 'r+');
  try {
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  renameSync(partial, target);

  const old = readdirSync(folder)
    .filter((name) => name.startsWith(prefix) && /^\d{4}-\d\d-\d\d\.sqlite$/.test(name.slice(prefix.length)))
    .sort()
    .slice(0, -KEEP);
  for (const name of old) rmSync(join(folder, name), { force: true });
}
