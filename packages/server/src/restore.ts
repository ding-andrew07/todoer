/**
 * Puts back a backup. Stop the server first.
 *   node packages/server/src/restore.ts                      lists the backups
 *   node packages/server/src/restore.ts <backup>             a name from that list, or a path
 *   node packages/server/src/restore.ts <backup> <database>  default TODOER_DB, or data/todoer.sqlite
 * The present database is kept in the backups folder. The restored one gets a new id, on which every
 * device sends its full copy again; so this repairs a lost or broken database, but does not undo edits.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { backupFolder } from './backup.ts';
import { renewDatabaseId, Store } from './store.ts';

export function listBackups(dbPath: string): string[] {
  const folder = backupFolder(dbPath);
  return existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith('.sqlite')).sort() : [];
}

/** Returns where the database that was there before is kept, or null when there was none. */
export function restoreBackup(dbPath: string, backup: string, nowMs: number): string | null {
  const source = existsSync(backup) ? backup : join(backupFolder(dbPath), backup);
  if (!existsSync(source)) throw new Error(`There is no backup ${backup}`);
  if (resolve(source) === resolve(dbPath)) throw new Error('That is the database itself, not a backup');

  // Prepared as a copy, so nothing is replaced unless the backup is good.
  const copy = `${dbPath}.restoring`;
  const discard = (path: string): void => {
    for (const end of ['', '-wal', '-shm', '-journal']) rmSync(path + end, { force: true });
  };
  discard(copy);
  copyFileSync(source, copy);
  // The copy has the rights of the backup, which may be readable for all or not writable.
  chmodSync(copy, 0o600);
  try {
    checkBackup(copy);
    const kept = setAside(dbPath, nowMs);
    renameSync(copy, dbPath);
    return kept;
  } finally {
    discard(copy);
  }
}

function checkBackup(path: string): void {
  const db = new DatabaseSync(path);
  try {
    // Files that are not a database, or not ours, fail here.
    const { integrity_check: result } = db.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    if (result !== 'ok') throw new Error(result);
    db.prepare('SELECT seq, type, id, field, value, clock FROM field LIMIT 1').get();
    renewDatabaseId(db);
  } catch (error) {
    throw new Error(`This is not a good Todoer backup: ${(error as Error).message}`);
  } finally {
    db.close();
  }
  // Also refuses one from a newer version.
  new Store(path, 0).close();
}

function setAside(dbPath: string, nowMs: number): string | null {
  if (!existsSync(dbPath)) return null;
  const stamp = new Date(nowMs).toISOString().slice(0, 19).replaceAll(':', '-');
  const kept = join(backupFolder(dbPath), `${basename(dbPath, extname(dbPath))}-before-restore-${stamp}.sqlite`);
  mkdirSync(backupFolder(dbPath), { recursive: true });
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath);
    // Moves everything into the one file, and only succeeds when no server has it open.
    db.exec('PRAGMA journal_mode = DELETE');
  } catch (error) {
    const { errcode } = error as { errcode?: number };
    if (errcode === 5) throw new Error('The database is in use. Stop the server first');
    // A broken database is a reason to restore; it is kept as it is.
  } finally {
    db?.close();
  }
  for (const end of ['-wal', '-shm']) if (existsSync(dbPath + end)) renameSync(dbPath + end, kept + end);
  renameSync(dbPath, kept);
  return kept;
}

function main(args: string[]): void {
  const [backup, database] = args;
  const dbPath = database ?? (process.env.TODOER_DB?.trim() || 'data/todoer.sqlite');
  if (backup === undefined) {
    const names = listBackups(dbPath);
    console.log(names.length > 0 ? names.join('\n') : `No backups in ${backupFolder(dbPath)}`);
    return;
  }
  const kept = restoreBackup(dbPath, backup, Date.now());
  console.log(`Restored ${basename(backup)}. Start the server again; every device then sends what the backup lacks.`);
  if (kept) console.log(`The database from before is kept as ${kept}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // As in main.ts: only for the user who runs the server.
  process.umask(0o077);
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
