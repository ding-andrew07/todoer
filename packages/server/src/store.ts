import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Patch } from '@todoer/core';
import type { SyncRequest } from './validate.ts';

export interface SyncResponse {
  /** Names this database. Another id than before means it was replaced or restored, and may lack changes it had confirmed. */
  db: string;
  cursor: number;
  patches: Patch[];
  more: boolean;
}

const PAGE_FIELDS = 2000;
/** Keeps a page of long descriptions from growing without bound. */
const PAGE_CHARS = 4 * 1024 * 1024;
const SCHEMA_VERSION = 1;

// seq is the rowid, so reading what is new since a cursor is a plain scan from there.
const SCHEMA = `
  CREATE TABLE field (
    seq INTEGER PRIMARY KEY,
    type TEXT NOT NULL,
    id TEXT NOT NULL,
    field TEXT NOT NULL,
    value TEXT NOT NULL,
    clock TEXT NOT NULL,
    UNIQUE (type, id, field)
  ) STRICT;
  PRAGMA user_version = ${SCHEMA_VERSION};
`;

// Added without a new schema version, so an older Todoer can still open the file.
const META = `
  CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
`;

interface Row {
  seq: number;
  type: string;
  id: string;
  field: string;
  value: string;
  clock: string;
}

/** Same form as core's: equal clocks are settled by comparing this text, so both sides must agree on it. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v);
}

const newDatabaseId = (): string => randomBytes(12).toString('base64url');

/** Marks a restored copy as a different database, so clients notice and send what the backup lacks. */
export function renewDatabaseId(db: DatabaseSync): void {
  db.exec(META);
  db.prepare("INSERT OR REPLACE INTO meta VALUES ('id', ?)").run(newDatabaseId());
}

export class Store {
  readonly db: DatabaseSync;
  readonly id: string;
  /**
   * New sequence numbers start above the time of opening. After an old backup is put back, new changes
   * therefore still get numbers above every cursor handed out before, and no client misses them.
   */
  private readonly floor: number;

  constructor(dbPath: string, nowMs: number) {
    if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
    this.floor = Math.floor(nowMs);
    this.db = new DatabaseSync(dbPath, { timeout: 5000 });
    try {
      // FULL: clients forget a change once the server has confirmed it, so it must survive a power cut.
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
      this.transaction(() => {
        const version = this.db.prepare('PRAGMA user_version').get()!.user_version as number;
        if (version > SCHEMA_VERSION) throw new Error('The database was written by a newer version of Todoer');
        if (version === 0) this.db.exec(SCHEMA);
        this.db.exec(META);
        this.db.prepare("INSERT OR IGNORE INTO meta VALUES ('id', ?)").run(newDatabaseId());
      });
      this.id = this.db.prepare("SELECT value FROM meta WHERE name = 'id'").get()!.value as string;
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private transaction(run: () => void): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      run();
      this.db.exec('COMMIT');
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /** The highest sequence number in use; 0 for an empty database. */
  cursor(): number {
    return (this.db.prepare('SELECT max(seq) AS seq FROM field').get()!.seq as number | null) ?? 0;
  }

  /** Merges by the same rule as core's applyPatches. Returns whether anything changed. */
  merge(patches: readonly Patch[]): boolean {
    if (patches.length === 0) return false;
    let changed = false;
    this.transaction(() => {
      const find = this.db.prepare('SELECT clock, value FROM field WHERE type = ? AND id = ? AND field = ?');
      const put = this.db.prepare(`
        INSERT INTO field (seq, type, id, field, value, clock) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (type, id, field) DO UPDATE SET seq = excluded.seq, value = excluded.value, clock = excluded.clock
      `);
      let seq = Math.max(this.cursor(), this.floor);
      for (const { type, id, fields, clock } of patches) {
        for (const [field, raw] of Object.entries(fields)) {
          if (raw === undefined) continue;
          const value = canonical(raw);
          const held = find.get(type, id, field) as Pick<Row, 'clock' | 'value'> | undefined;
          if (held && (clock < held.clock || (clock === held.clock && value <= held.value))) continue;
          put.run(++seq, type, id, field, value, clock);
          changed = true;
        }
      }
    });
    return changed;
  }

  read(cursor: number): SyncResponse {
    // A cursor beyond our newest change comes from a history this database no longer has: send everything.
    let last = cursor > this.cursor() ? 0 : cursor;
    const groups = new Map<string, { type: string; id: string; fields: Record<string, unknown>; clock: string }>();
    let count = 0;
    let chars = 0;
    let more = false;
    const rows = this.db.prepare('SELECT * FROM field WHERE seq > ? ORDER BY seq LIMIT ?').iterate(last, PAGE_FIELDS + 1);
    for (const row of rows as Iterable<unknown> as Iterable<Row>) {
      chars += row.value.length;
      if (count === PAGE_FIELDS || (count > 0 && chars > PAGE_CHARS)) {
        more = true;
        break;
      }
      const { type, id, field, clock } = row;
      const key = `${type} ${id} ${clock}`;
      let group = groups.get(key);
      if (!group) groups.set(key, (group = { type, id, fields: {}, clock }));
      group.fields[field] = JSON.parse(row.value);
      last = row.seq;
      count++;
    }
    return { db: this.id, cursor: last, patches: [...groups.values()] as Patch[], more };
  }

  sync(request: SyncRequest): SyncResponse & { changed: boolean } {
    const changed = this.merge(request.patches);
    return { ...this.read(request.cursor), changed };
  }

  close(): void {
    this.db.close();
  }
}
