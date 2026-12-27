import { openDB } from 'idb';
import type { DBSchema, IDBPDatabase, IDBPTransaction } from 'idb';
import type { Patch } from '@todoer/core';
import { groupByEntity, mergePatches, newId } from './storage.ts';
import type { OutboxEntry, Pending, Snapshot, Storage } from './storage.ts';

interface Schema extends DBSchema {
  /** Key `${type}:${id}`; the value holds the current fields with their clocks. */
  entities: { key: string; value: Patch[] };
  outbox: { key: number; value: Patch };
  meta: { key: string; value: string | number };
}

type Store = 'entities' | 'outbox' | 'meta';
const ALL: Store[] = ['entities', 'outbox', 'meta'];

/**
 * All tabs share this database. Entities are merged field by field inside a transaction, so a tab
 * never overwrites what another one stored, whichever writes last.
 */
export class IdbStorage implements Storage {
  private readonly name: string;
  private opening: Promise<IDBPDatabase<Schema>> | null = null;

  constructor(name = 'todoer') {
    this.name = name;
  }

  private db(): Promise<IDBPDatabase<Schema>> {
    if (this.opening) return this.opening;
    const forget = (): void => {
      this.opening = null;
    };
    this.opening = openDB<Schema>(this.name, 1, {
      upgrade(db) {
        db.createObjectStore('entities');
        db.createObjectStore('outbox', { autoIncrement: true });
        db.createObjectStore('meta');
      },
      blocking(_current, _blocked, event) {
        forget();
        (event.target as IDBDatabase).close();
      },
      terminated: forget,
    });
    this.opening.catch(forget);
    return this.opening;
  }

  async load(): Promise<Snapshot> {
    const db = await this.db();
    const meta = db.transaction('meta', 'readwrite');
    let deviceId = await meta.store.get('deviceId');
    if (typeof deviceId !== 'string') await meta.store.put((deviceId = newId()), 'deviceId');
    await meta.done;

    // One transaction, so a patch leaving the outbox meanwhile is seen either there or in the entities.
    const tx = db.transaction(ALL, 'readonly');
    const [entities, outbox, cursor] = await Promise.all([
      tx.objectStore('entities').getAll(),
      tx.objectStore('outbox').getAll(),
      tx.objectStore('meta').get('cursor'),
    ]);
    await tx.done;
    return { deviceId, cursor: Number(cursor ?? 0), patches: [...entities.flat(), ...outbox] };
  }

  async save(patches: readonly Patch[], queue: boolean): Promise<void> {
    if (patches.length === 0) return;
    const db = await this.db();
    if (queue) {
      // Write only and committed at once: this survives the window closing right after an edit. If the
      // merge below is then lost, loading applies the outbox again.
      const tx = db.transaction('outbox', 'readwrite');
      for (const patch of patches) void tx.store.add(patch);
      tx.commit();
      await tx.done;
    }
    const tx = db.transaction('entities', 'readwrite');
    await Promise.all([mergeInto(tx, patches), tx.done]);
  }

  async pending(limit: number): Promise<Pending> {
    const db = await this.db();
    const tx = db.transaction(['outbox', 'meta'], 'readonly');
    const outbox = tx.objectStore('outbox');
    const [keys, patches, total, cursor, id] = await Promise.all([
      outbox.getAllKeys(null, limit),
      outbox.getAll(null, limit),
      outbox.count(),
      tx.objectStore('meta').get('cursor'),
      tx.objectStore('meta').get('db'),
    ]);
    await tx.done;
    const entries: OutboxEntry[] = keys.map((key, i) => ({ key, patch: patches[i]! }));
    return { entries, total, cursor: Number(cursor ?? 0), db: typeof id === 'string' ? id : undefined };
  }

  async finishSync({ cursor, db: id, patches, sent }: Parameters<Storage['finishSync']>[0]): Promise<void> {
    const db = await this.db();
    const tx = db.transaction(ALL, 'readwrite');
    const write = async (): Promise<void> => {
      const meta = tx.objectStore('meta');
      const held = Number((await meta.get('cursor')) ?? 0);
      if (cursor > held) await meta.put(cursor, 'cursor');
      if (id !== undefined) await meta.put(id, 'db');
      for (const { key } of sent) void tx.objectStore('outbox').delete(key);
      await mergeInto(tx, [...sent.map((e) => e.patch), ...patches]);
    };
    await Promise.all([write(), tx.done]);
  }

  async restart(id?: string): Promise<void> {
    const db = await this.db();
    const tx = db.transaction(ALL, 'readwrite');
    const write = async (): Promise<void> => {
      await tx.objectStore('meta').put(0, 'cursor');
      if (id !== undefined) await tx.objectStore('meta').put(id, 'db');
      const entities = await tx.objectStore('entities').getAll();
      for (const patch of entities.flat()) void tx.objectStore('outbox').add(patch);
    };
    await Promise.all([write(), tx.done]);
  }

  async clear(): Promise<void> {
    const db = await this.db();
    const tx = db.transaction(ALL, 'readwrite');
    // Emptied rather than deleted: deleting would wait for every other tab to let go.
    await Promise.all([...ALL.map((name) => tx.objectStore(name).clear()), tx.done]);
  }
}

async function mergeInto<S extends Store[]>(
  tx: IDBPTransaction<Schema, S, 'readwrite'>, patches: readonly Patch[],
): Promise<void> {
  const store = (tx as unknown as IDBPTransaction<Schema, Store[], 'readwrite'>).objectStore('entities');
  await Promise.all([...groupByEntity(patches)].map(async ([key, group]) => {
    await store.put(mergePatches((await store.get(key)) ?? [], group), key);
  }));
}
