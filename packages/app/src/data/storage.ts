import { applyPatches, emptyState } from '@todoer/core';
import type { Patch, State } from '@todoer/core';

/** What the client keeps on the device. Implemented by IndexedDB, and by memory for tests and as a fallback. */
export interface Storage {
  load(): Promise<Snapshot>;
  /** Merges patches into the stored entities. With `queue` they are also put in the outbox, atomically and first. */
  save(patches: readonly Patch[], queue: boolean): Promise<void>;
  /** The oldest waiting patches, how many wait in all, and the cursor and database that belong to them. */
  pending(limit: number): Promise<Pending>;
  /** Stores a server reply: its patches, the new cursor, and the sent entries leaving the outbox, all or nothing. */
  finishSync(reply: { cursor: number; db?: string | undefined; patches: readonly Patch[]; sent: readonly OutboxEntry[] }): Promise<void>;
  /** For a server that lost data or has another database: queue everything known here and start again from cursor 0. */
  restart(db?: string): Promise<void>;
  /** Forgets everything, as when signing out. */
  clear(): Promise<void>;
}

export interface Snapshot {
  deviceId: string;
  cursor: number;
  /** The stored entities plus the outbox. Apply to an empty state. */
  patches: Patch[];
}

export interface OutboxEntry {
  key: number;
  patch: Patch;
}

export interface Pending {
  entries: OutboxEntry[];
  total: number;
  cursor: number;
  /** Id of the server's database the cursor belongs to; undefined until a server has told it. */
  db: string | undefined;
}

/** The fewest patches that rebuild a state: one for every group of fields sharing an entity and a clock. */
export function compact(state: State): Patch[] {
  const collections = {
    task: state.tasks, project: state.projects, section: state.sections, completion: state.completions, contact: state.contacts,
  };
  const out = new Map<string, Patch>();
  for (const [key, clock] of state.clocks) {
    // Ids can contain ":", types and field names cannot.
    const first = key.indexOf(':');
    const last = key.lastIndexOf(':');
    const type = key.slice(0, first) as Patch['type'];
    const id = key.slice(first + 1, last);
    const field = key.slice(last + 1);
    const entity = collections[type].get(id) as Record<string, unknown> | undefined;
    if (!entity) continue;
    const group = `${type}:${id}:${clock}`;
    let patch = out.get(group);
    if (!patch) out.set(group, (patch = { type, id, fields: {}, clock } as Patch));
    (patch.fields as Record<string, unknown>)[field] = entity[field];
  }
  return [...out.values()];
}

export function mergePatches(stored: readonly Patch[], incoming: readonly Patch[]): Patch[] {
  return compact(applyPatches(applyPatches(emptyState(), stored), incoming));
}

export function groupByEntity(patches: readonly Patch[]): Map<string, Patch[]> {
  const groups = new Map<string, Patch[]>();
  for (const patch of patches) {
    const key = `${patch.type}:${patch.id}`;
    const list = groups.get(key);
    if (list) list.push(patch);
    else groups.set(key, [patch]);
  }
  return groups;
}

export function newId(): string {
  // randomUUID only exists on https and localhost.
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

export class MemoryStorage implements Storage {
  private deviceId: string;
  private cursor = 0;
  private db: string | undefined;
  private entities: Patch[] = [];
  private outbox: OutboxEntry[] = [];
  private nextKey = 1;

  constructor(deviceId: string = newId()) {
    this.deviceId = deviceId;
  }

  async load(): Promise<Snapshot> {
    return {
      deviceId: this.deviceId,
      cursor: this.cursor,
      patches: [...this.entities, ...this.outbox.map((e) => e.patch)],
    };
  }

  async save(patches: readonly Patch[], queue: boolean): Promise<void> {
    if (queue) this.queue(patches);
    this.entities = mergePatches(this.entities, patches);
  }

  async pending(limit: number): Promise<Pending> {
    return { entries: this.outbox.slice(0, limit), total: this.outbox.length, cursor: this.cursor, db: this.db };
  }

  async finishSync({ cursor, db, patches, sent }: Parameters<Storage['finishSync']>[0]): Promise<void> {
    const keys = new Set(sent.map((e) => e.key));
    this.outbox = this.outbox.filter((e) => !keys.has(e.key));
    this.entities = mergePatches(this.entities, [...sent.map((e) => e.patch), ...patches]);
    this.cursor = Math.max(this.cursor, cursor);
    this.db = db ?? this.db;
  }

  async restart(db?: string): Promise<void> {
    this.cursor = 0;
    this.db = db ?? this.db;
    this.queue(this.entities);
  }

  async clear(): Promise<void> {
    Object.assign(this, { deviceId: newId(), cursor: 0, db: undefined, entities: [], outbox: [] });
  }

  private queue(patches: readonly Patch[]): void {
    for (const patch of patches) this.outbox.push({ key: this.nextKey++, patch });
  }
}
