/** The devices that get alerts and what was sent to them. In files of their own, so restoring a backup of the tasks leaves them alone. */
import { scryptSync } from 'node:crypto';
import { chmodSync, closeSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createVapidKeys } from './webpush.ts';
import type { PushTarget, VapidKeys } from './webpush.ts';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS device (
    endpoint TEXT PRIMARY KEY,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    time_zone TEXT NOT NULL,
    name TEXT NOT NULL,
    since INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS sent (
    endpoint TEXT NOT NULL REFERENCES device ON DELETE CASCADE,
    task_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (endpoint, task_id, at)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
`;

export interface Device extends PushTarget {
  timeZone: string;
  name: string;
  /** When it subscribed first; alerts from before are not sent to it. */
  since: number;
}

export class PushStore {
  readonly keys: VapidKeys;
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    const inMemory = dbPath === ':memory:';
    const beside = (name: string): string => join(dirname(dbPath), `${basename(dbPath, extname(dbPath))}-${name}`);
    const { keys, created } = inMemory ? { keys: createVapidKeys(), created: true } : loadKeys(beside('push-keys.json'));
    this.keys = keys;
    this.db = new DatabaseSync(inMemory ? dbPath : beside('push.sqlite'), { timeout: 5000 });
    try {
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;');
      this.db.exec(SCHEMA);
      // Subscriptions belong to the key they were made with; with another one every message would be refused.
      if (created) this.db.exec('DELETE FROM device');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  /**
   * Subscriptions end together with the sessions they were made in: when the token is not the one of last
   * time, all are removed. Devices that sign in again subscribe again.
   */
  endOthers(token: string | undefined): void {
    // Slow to compute, so the file is no help in guessing the token.
    const mark = scryptSync(token ?? '', this.keys.publicKey, 32).toString('base64url');
    const held = this.db.prepare("SELECT value FROM meta WHERE name = 'token'").get()?.value;
    if (held === mark) return;
    this.db.exec('DELETE FROM device');
    this.db.prepare("INSERT OR REPLACE INTO meta VALUES ('token', ?)").run(mark);
  }

  devices(): Device[] {
    return this.db.prepare('SELECT endpoint, p256dh, auth, time_zone AS timeZone, name, since FROM device ORDER BY since, endpoint')
      .all() as unknown as Device[];
  }

  device(endpoint: string): Device | undefined {
    return this.devices().find((device) => device.endpoint === endpoint);
  }

  save(device: Device): void {
    this.db.prepare(`
      INSERT INTO device (endpoint, p256dh, auth, time_zone, name, since) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (endpoint) DO UPDATE SET
        p256dh = excluded.p256dh, auth = excluded.auth, time_zone = excluded.time_zone, name = excluded.name
    `).run(device.endpoint, device.p256dh, device.auth, device.timeZone, device.name, device.since);
  }

  remove(endpoint: string): void {
    this.db.prepare('DELETE FROM device WHERE endpoint = ?').run(endpoint);
  }

  wasSent(endpoint: string, taskId: string, at: number): boolean {
    return this.db.prepare('SELECT 1 FROM sent WHERE endpoint = ? AND task_id = ? AND at = ?').get(endpoint, taskId, at) !== undefined;
  }

  noteSent(endpoint: string, taskId: string, at: number): void {
    // The device may have been removed while the message was on its way.
    this.db.prepare('INSERT OR IGNORE INTO sent SELECT endpoint, ?, ? FROM device WHERE endpoint = ?').run(taskId, at, endpoint);
  }

  forgetBefore(at: number): void {
    this.db.prepare('DELETE FROM sent WHERE at < ?').run(at);
  }

  close(): void {
    this.db.close();
  }
}

function loadKeys(file: string): { keys: VapidKeys; created: boolean } {
  let text: string | null = null;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (text !== null) {
    chmodSync(file, 0o600);
    try {
      const { publicKey, privateKey } = JSON.parse(text) as VapidKeys;
      if (Buffer.from(publicKey, 'base64url').length === 65 && Buffer.from(privateKey, 'base64url').length === 32) {
        return { keys: { publicKey, privateKey }, created: false };
      }
    } catch { /* reported below */ }
    // New keys would silently end every subscription, so that is left to a person.
    throw new Error(`${file} is damaged. Put back a copy, or delete it and turn on alerts again on every device`);
  }
  const keys = createVapidKeys();
  const partial = `${file}.partial`;
  rmSync(partial, { force: true });
  const handle = openSync(partial, 'wx', 0o600);
  try {
    writeFileSync(handle, `${JSON.stringify(keys)}\n`);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  renameSync(partial, file);
  return { keys, created: true };
}
