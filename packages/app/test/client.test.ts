import { afterEach, expect, test, vi } from 'vitest';
import * as fc from 'fast-check';
import { applyPatches, emptyState, inboxId } from '@todoer/core';
import type { Command, Patch, State } from '@todoer/core';
import { Client } from '../src/data/client.ts';
import type { Channel } from '../src/data/client.ts';
import { compact, MemoryStorage } from '../src/data/storage.ts';
import { SyncError } from '../src/data/transport.ts';
import type { SyncReply, SyncRequest, Transport } from '../src/data/transport.ts';

/** The protocol of docs/architecture.md in memory. */
class FakeServer {
  state = emptyState();
  seq = 0;
  floor = 0;
  readonly seqs = new Map<string, number>();
  online = true;
  signedOut = false;
  loseReplies = 0;
  db: string | undefined = 'db-1';
  /** Titles this server cannot take. */
  refuses: string | null = null;
  limit = 2000;
  requests: SyncRequest[] = [];
  readonly listeners = new Set<(cursor: number | null) => void>();

  handle(request: SyncRequest): SyncReply {
    this.requests.push(request);
    const bad = request.patches.findIndex((p) => p.type === 'task' && p.fields.title === this.refuses);
    if (bad >= 0) throw new SyncError('refused', 'invalid_patch', bad);
    for (const patch of request.patches) {
      for (const [field, value] of Object.entries(patch.fields)) {
        const next = applyPatches(this.state, [{ ...patch, fields: { [field]: value } } as Patch]);
        if (next !== this.state) this.seqs.set(`${patch.type}:${patch.id}:${field}`, (this.seq = Math.max(this.seq, this.floor) + 1));
        this.state = next;
      }
    }
    const from = request.cursor > this.seq ? 0 : request.cursor;
    const news = [...this.seqs].filter(([, s]) => s > from).sort((a, b) => a[1] - b[1]);
    const page = news.slice(0, this.limit);
    const keys = new Set(page.map(([key]) => key));
    const clocks = new Map([...this.state.clocks].filter(([key]) => keys.has(key)));
    return {
      cursor: page.at(-1)?.[1] ?? from,
      patches: compact({ ...this.state, clocks }),
      more: news.length > page.length,
      db: this.db,
    };
  }

  transport(): Transport {
    return {
      reachable: async () => this.online,
      signIn: async (token) => {
        if (token !== 'secret') return 'wrong';
        this.signedOut = false;
        return 'ok';
      },
      signOut: async () => {
        if (!this.online) return 'offline';
        this.signedOut = true;
        return 'ok';
      },
      sync: async (request) => {
        if (!this.online) throw new SyncError('offline', 'down');
        if (this.signedOut) throw new SyncError('signed-out', '401');
        const before = this.seq;
        const reply = this.handle(structuredClone(request));
        if (this.seq > before) for (const l of [...this.listeners]) l(this.seq);
        if (this.loseReplies > 0) {
          this.loseReplies--;
          throw new SyncError('offline', 'reply lost');
        }
        return structuredClone(reply);
      },
      listen: (onSignal) => {
        this.listeners.add(onSignal);
        return () => this.listeners.delete(onSignal);
      },
    };
  }
}

const clients: Client[] = [];
afterEach(() => {
  for (const c of clients.splice(0)) c.stop();
});

function make(server: FakeServer, extra: Partial<ConstructorParameters<typeof Client>[0]> = {}): Client {
  const c = new Client({
    storage: new MemoryStorage(), transport: server.transport(), retryDelay: () => 1, ...extra,
  });
  clients.push(c);
  return c;
}

async function started(server: FakeServer, extra: Partial<ConstructorParameters<typeof Client>[0]> = {}): Promise<Client> {
  const c = make(server, extra);
  await c.start();
  return c;
}

/** Entities as plain data, without clocks. */
const view = (s: State): unknown => [s.tasks, s.projects, s.sections, s.completions]
  .map((m) => [...m.values()].sort((a, b) => (a.id < b.id ? -1 : 1)));

const settled = async (...all: Client[]): Promise<void> => {
  await vi.waitFor(async () => {
    for (const c of all) {
      await c.saved();
      expect(await c.sync()).toBe(true);
      expect(c.getStatus()).toMatchObject({ pending: 0, syncing: false, problem: null });
    }
  });
};

const add = (id: string, title = id): Command => ({ type: 'task.add', id, title });

test('a change shows at once and reaches another device', async () => {
  const server = new FakeServer();
  const [a, b] = [await started(server), await started(server)];
  a.run(add('t1', 'Water the plants'));
  expect(a.getState().tasks.get('t1')?.title).toBe('Water the plants');
  await vi.waitFor(() => expect(b.getState().tasks.get('t1')?.title).toBe('Water the plants'));
});

test('a task given a date on one device and kept as a reminder on another loses the date everywhere', async () => {
  const server = new FakeServer();
  const [a, b] = [await started(server), await started(server)];
  a.run(add('t1'));
  await settled(a, b);
  server.online = false;
  a.run({ type: 'task.setReminder', id: 't1', reminder: true });
  b.run({ type: 'task.update', id: 't1', fields: { due: { date: '2026-12-26', string: 'tomorrow', recurring: false } } });
  server.online = true;
  await settled(a, b, a, b);
  for (const c of [a, b]) expect(c.getState().tasks.get('t1')).toMatchObject({ reminder: true, due: null });
});

test('two new devices share one Inbox, also when one starts offline', async () => {
  const server = new FakeServer();
  const a = await started(server);
  a.run({ type: 'project.update', id: 'inbox', fields: { name: 'Eingang' } });
  await settled(a);
  server.online = false;
  const b = await started(server);
  expect(b.getState().projects.get('inbox')?.name).toBe('Uncategorized');
  server.online = true;
  await settled(b, a);
  for (const c of [a, b]) {
    expect([...c.getState().projects.values()].filter((p) => !p.deleted)).toHaveLength(1);
    expect(c.getState().projects.get('inbox')?.name).toBe('Eingang');
  }
});

test('on first run the server is asked before an Inbox is made', async () => {
  const server = new FakeServer();
  const other = await started(server);
  other.run({ type: 'project.add', id: 'work', name: 'Work' });
  await settled(other);
  const requests = server.requests.length;
  const fresh = make(server);
  let firstSeen: State | null = null;
  fresh.subscribe(() => { if (inboxId(fresh.getState()) !== null) firstSeen ??= fresh.getState(); });
  await fresh.start();
  expect(server.requests[requests]!.patches).toEqual([]);
  expect(firstSeen!.projects.has('work')).toBe(true);
});

test('an imported Inbox takes over from the default one, with its tasks', async () => {
  const server = new FakeServer();
  const a = await started(server);
  a.run(add('mine'));
  await settled(a);
  const b = await started(server);
  b.run({ type: 'project.add', id: 'imported', name: 'Inbox', isInbox: true });
  await settled(b, a, b);
  for (const c of [a, b]) {
    expect(inboxId(c.getState())).toBe('imported');
    expect(c.getState().projects.get('inbox')?.deleted).toBe(true);
    expect(c.getState().tasks.get('mine')?.deleted).toBe(false);
  }
});

test('an Inbox with the old name is renamed everywhere, one with a chosen name is not', async () => {
  const server = new FakeServer();
  const a = await started(server);
  a.run({ type: 'project.update', id: 'inbox', fields: { name: 'Inbox' } });
  await settled(a);
  const b = await started(server);
  await settled(b, a);
  for (const c of [a, b]) expect(c.getState().projects.get('inbox')?.name).toBe('Uncategorized');
  expect(server.state.projects.get('inbox')?.name).toBe('Uncategorized');
  a.run({ type: 'project.update', id: 'inbox', fields: { name: 'Later' } });
  await settled(a, b);
  expect(b.getState().projects.get('inbox')?.name).toBe('Later');
});

test('a task moved out of a project that another device deletes comes back everywhere', async () => {
  const server = new FakeServer();
  const a = await started(server);
  a.run({ type: 'batch', commands: [
    { type: 'project.add', id: 'P', name: 'P' }, { type: 'project.add', id: 'Q', name: 'Q' },
    { type: 'task.add', id: 'moved', title: 'moved', projectId: 'P' }, { type: 'task.add', id: 'stays', title: 'stays', projectId: 'P' },
  ] });
  const b = await started(server);
  await settled(a, b);
  server.online = false;
  b.run({ type: 'task.move', id: 'moved', projectId: 'Q' });
  a.run({ type: 'project.delete', id: 'P' });
  server.online = true;
  await settled(b, a, b);
  for (const c of [a, b]) expect([...c.getState().tasks.values()].filter((t) => !t.deleted).map((t) => t.projectId)).toEqual(['Q']);
  expect(view(server.state)).toEqual(view(a.getState()));
});

test('a server that wants a sign-in gets no made-up Inbox', async () => {
  const server = new FakeServer();
  server.signedOut = true;
  const a = await started(server);
  expect(a.getStatus()).toMatchObject({ ready: true, problem: 'signed-out' });
  expect(a.getState().projects.size).toBe(0);
  expect(await a.signIn('guess')).toBe('wrong');
  expect(await a.signIn('secret')).toBe('ok');
  await settled(a);
  expect(inboxId(a.getState())).toBe('inbox');
});

test('changes made offline survive a restart and are sent later', async () => {
  const server = new FakeServer();
  const storage = new MemoryStorage('d1');
  const first = await started(server, { storage });
  await settled(first);
  server.online = false;
  first.run(add('t1'));
  await first.saved();
  await vi.waitFor(() => expect(first.getStatus().problem).toBe('offline'));
  expect(first.getStatus().pending).toBeGreaterThan(0);
  first.stop();

  const second = await started(server, { storage });
  expect(second.getState().tasks.get('t1')).toBeDefined();
  server.online = true;
  await vi.waitFor(() => expect(server.state.tasks.has('t1')).toBe(true));
});

test('a lost reply only repeats the request', async () => {
  const server = new FakeServer();
  const a = await started(server);
  await settled(a);
  server.loseReplies = 2;
  a.run(add('t1'));
  await settled(a);
  expect(view(server.state)).toEqual(view(a.getState()));
});

test('fetches everything when the server answers in pages', async () => {
  const server = new FakeServer();
  const a = await started(server);
  a.run({ type: 'batch', commands: Array.from({ length: 40 }, (_, i) => add(`t${i}`)) });
  await settled(a);
  server.limit = 7;
  const b = await started(server);
  await settled(b);
  expect(view(b.getState())).toEqual(view(a.getState()));
});

test('a server that lost its data gets it back, also when a change is waiting', async () => {
  const server = new FakeServer();
  const storage = new MemoryStorage('d1');
  const a = await started(server, { storage });
  a.run(add('t1'));
  await settled(a);
  server.online = false;
  a.run(add('t2'));
  await a.saved();
  a.stop();
  server.state = emptyState();
  server.seqs.clear();
  // Like the real server, a fresh database numbers changes above all earlier ones.
  server.seq = 0;
  server.floor = 1_000_000;
  server.online = true;
  const again = await started(server, { storage });
  await settled(again);
  expect([...server.state.tasks.keys()].sort()).toEqual(['t1', 't2']);
  expect(view(server.state)).toEqual(view(again.getState()));
});

test('a change the server cannot accept does not hold up the others', async () => {
  const server = new FakeServer();
  server.refuses = 'bad';
  const a = await started(server);
  a.run(add('t1', 'bad'));
  a.run(add('t2', 'good'));
  await vi.waitFor(() => expect(server.state.tasks.has('t2')).toBe(true));
  await vi.waitFor(() => expect(a.getStatus()).toMatchObject({ pending: 1, rejected: [{ id: 't1', fields: { title: 'bad' } }], problem: null }));
  expect(a.getState().tasks.get('t1')?.title).toBe('bad');
});

test('a refused change is told about until it is corrected', async () => {
  const server = new FakeServer();
  const storage = new MemoryStorage('d1');
  const a = await started(server, { storage });
  a.run(add('t1', 'fine'));
  await settled(a);
  server.refuses = 'bad';
  a.run({ type: 'task.update', id: 't1', fields: { title: 'bad' } });
  await vi.waitFor(() => expect(a.getStatus().rejected).toHaveLength(1));
  // Offline or not, it is still there, also for the next start.
  server.online = false;
  await a.sync();
  expect(a.getStatus()).toMatchObject({ problem: 'offline', rejected: [{ id: 't1' }] });
  a.stop();
  server.online = true;
  const again = await started(server, { storage });
  await vi.waitFor(() => expect(again.getStatus().rejected).toHaveLength(1));
  // Sending everything again finds the same change twice, which is still one.
  server.db = 'db-2';
  await again.sync();
  expect(again.getStatus().rejected).toHaveLength(1);

  again.run({ type: 'task.update', id: 't1', fields: { title: 'short' } });
  await settled(again);
  expect(again.getStatus().rejected).toEqual([]);
  expect(server.state.tasks.get('t1')?.title).toBe('short');
});

test('a new task whose name was refused arrives complete once the name is corrected', async () => {
  const server = new FakeServer();
  const a = await started(server);
  await settled(a);
  server.refuses = 'bad';
  a.run({ type: 'task.add', id: 't1', title: 'bad', projectId: 'inbox', priority: 2, reminder: true });
  await vi.waitFor(() => expect(a.getStatus().rejected).toHaveLength(1));
  a.run({ type: 'task.update', id: 't1', fields: { title: 'fine' } });
  await vi.waitFor(() => expect(a.getStatus()).toMatchObject({ rejected: [], pending: 0 }));
  expect(server.state.tasks.get('t1')).toEqual(a.getState().tasks.get('t1'));
  expect(server.state.tasks.get('t1')).toMatchObject({ title: 'fine', priority: 2, reminder: true });
});

test('one change too large for the server is set aside, not repeated for ever', async () => {
  const server = new FakeServer();
  const real = server.transport();
  const a = await started(server, {
    transport: {
      ...real,
      sync: (request) => {
        if (!request.patches.some((p) => p.type === 'task' && p.fields.title === 'huge')) return real.sync(request);
        // What transport.ts makes of a 413.
        throw new SyncError('refused', '413', request.patches.length === 1 ? 0 : undefined);
      },
    },
  });
  await settled(a);
  a.run(add('t1', 'huge'));
  await vi.waitFor(() => expect(a.getStatus().rejected).toHaveLength(1));
  a.run(add('t2'));
  await vi.waitFor(() => expect(server.state.tasks.has('t2')).toBe(true));
});

test('another database behind the same address gets the full copy, whatever its cursor', async () => {
  const server = new FakeServer();
  const storage = new MemoryStorage('d1');
  const a = await started(server, { storage });
  a.run(add('t1', 'before the backup'));
  await settled(a);
  const backup = { state: server.state, seqs: new Map(server.seqs), seq: server.seq };
  a.run(add('t2', 'after the backup'));
  a.run({ type: 'task.update', id: 't1', fields: { title: 'changed after it' } });
  await settled(a);

  // Put back, and already further on than this client: the cursor alone does not give it away.
  Object.assign(server, { ...backup, floor: 1_000_000, db: 'db-2' });
  const other = await started(server);
  other.run(add('t3', 'from another device'));
  await settled(other);
  await settled(a, other, a);
  for (const c of [a, other]) {
    expect(view(c.getState())).toEqual(view(server.state));
    expect(c.getState().tasks.get('t1')?.title).toBe('changed after it');
  }
  expect([...server.state.tasks.keys()].sort()).toEqual(['t1', 't2', 't3']);

  // Only once.
  server.requests = [];
  await a.sync();
  expect(server.requests.flatMap((r) => r.patches)).toEqual([]);
});

test('a copy from before the server had an id keeps its place', async () => {
  const server = new FakeServer();
  server.db = undefined;
  const a = await started(server);
  a.run(add('t1'));
  await settled(a);
  server.db = 'db-1';
  server.requests = [];
  await a.sync();
  expect(server.requests.every((r) => r.patches.length === 0 && r.cursor > 0)).toBe(true);
});

test('signing out empties this device, but not without an answer from the server', async () => {
  const server = new FakeServer();
  const storage = new MemoryStorage('d1');
  const a = await started(server, { storage });
  a.run(add('t1'));
  await settled(a);
  server.online = false;
  expect(await a.signOut()).toBe('offline');
  a.run(add('t2'));
  await a.saved();
  expect((await storage.load()).patches.length).toBeGreaterThan(0);

  server.online = true;
  expect(await a.signOut()).toBe('ok');
  a.run(add('t3'));
  await a.saved();
  const { patches, cursor, deviceId } = await storage.load();
  expect({ patches, cursor }).toEqual({ patches: [], cursor: 0 });
  expect(deviceId).not.toBe('d1');
  const next = await started(server, { storage });
  expect(next.getStatus().problem).toBe('signed-out');
  expect(next.getState().tasks.size).toBe(0);
});

test('large changes are sent in several requests', async () => {
  const server = new FakeServer();
  const a = await started(server);
  await settled(a);
  server.online = false;
  for (let i = 0; i < 12; i++) a.run({ type: 'task.add', id: `t${i}`, title: 'x', description: 'ä'.repeat(100_000) });
  server.online = true;
  server.requests = [];
  await settled(a);
  expect(server.state.tasks.size).toBe(12);
  for (const r of server.requests) expect(Buffer.byteLength(JSON.stringify(r))).toBeLessThan(1024 * 1024);
});

test('undo takes back one action at a time, or a given one', async () => {
  const a = await started(new FakeServer());
  const added = a.run(add('t1', 'one'));
  const renamed = a.run({ type: 'task.update', id: 't1', fields: { title: 'two' } });
  a.run({ type: 'task.update', id: 't1', fields: { priority: 1 } });
  expect(a.undo(renamed!)).toBe(true);
  expect(a.getState().tasks.get('t1')).toMatchObject({ title: 'one', priority: 1 });
  expect(a.undo()).toBe(true);
  expect(a.getState().tasks.get('t1')).toMatchObject({ title: 'one', priority: 4 });
  expect(a.undo(renamed!)).toBe(false);
  expect(a.undo(added!)).toBe(true);
  expect(a.getState().tasks.get('t1')?.deleted).toBe(true);
  expect(a.undo()).toBe(false);
});

test('undo leaves later changes from another device alone', async () => {
  const server = new FakeServer();
  const [a, b] = [await started(server), await started(server)];
  a.run(add('t1', 'one'));
  await settled(a, b);
  a.run({ type: 'task.update', id: 't1', fields: { title: 'two', priority: 1 } });
  await settled(a, b);
  b.run({ type: 'task.update', id: 't1', fields: { title: 'three' } });
  await settled(b, a);
  a.undo();
  await settled(a, b);
  for (const c of [a, b]) expect(c.getState().tasks.get('t1')).toMatchObject({ title: 'three', priority: 4 });
});

/** Two tabs: shared storage, and messages between them. */
function tabs(count: number): Channel[] {
  const listeners = Array.from({ length: count }, () => new Set<(p: Patch[]) => void>());
  return listeners.map((own) => ({
    post: (patches) => {
      for (const other of listeners) {
        if (other !== own) for (const l of other) queueMicrotask(() => l(structuredClone([...patches])));
      }
    },
    onMessage: (l) => {
      own.add(l);
      return () => own.delete(l);
    },
  }));
}

test('two tabs show each other\'s changes without a server and store both', async () => {
  const server = new FakeServer();
  server.online = false;
  const storage = new MemoryStorage('d1');
  const [x, y] = tabs(2);
  const a = await started(server, { storage, channel: x });
  const b = await started(server, { storage, channel: y });
  a.run(add('t1', 'one'));
  await a.saved();
  await vi.waitFor(() => expect(b.getState().tasks.get('t1')?.title).toBe('one'));
  a.run({ type: 'task.update', id: 't1', fields: { title: 'two' } });
  b.run({ type: 'task.update', id: 't1', fields: { priority: 2 } });
  await Promise.all([a.saved(), b.saved()]);
  const { patches } = await storage.load();
  expect(applyPatches(emptyState(), patches).tasks.get('t1')).toMatchObject({ title: 'two', priority: 2 });
  await vi.waitFor(() => expect(view(a.getState())).toEqual(view(b.getState())));
});

test('when the device cannot store anything, changes still reach the server', async () => {
  const server = new FakeServer();
  const storage = new MemoryStorage('d1');
  const a = await started(server, { storage });
  await settled(a);
  storage.save = () => Promise.reject(new Error('disk full'));
  a.run(add('t1'));
  await settled(a);
  expect(a.getStatus().storageFailed).toBe(true);
  expect(server.state.tasks.has('t1')).toBe(true);
});

test('any mix of edits, undo, outages and lost replies ends with equal copies everywhere', async () => {
  const action = fc.record({
    who: fc.nat(2),
    what: fc.constantFrom('add', 'rename', 'move', 'complete', 'delete', 'undo', 'offline', 'online', 'lose', 'wait'),
    x: fc.nat(4),
    y: fc.nat(4),
  });
  await fc.assert(fc.asyncProperty(fc.array(action, { maxLength: 25 }), async (actions) => {
    const server = new FakeServer();
    server.limit = 5;
    const shared = new MemoryStorage('shared');
    const [x, y] = tabs(2);
    // The first two are tabs of one browser, the third is another device.
    const all = [
      await started(server, { storage: shared, channel: x }),
      await started(server, { storage: shared, channel: y }),
      await started(server),
    ];
    try {
      for (const { who, what, x: i, y: j } of actions) {
        const c = all[who]!;
        const id = `t${i}`;
        if (what === 'add') c.run(add(`${id}`, `by ${who}`));
        else if (what === 'rename') c.run({ type: 'task.update', id, fields: { title: `${who}-${j}` } });
        else if (what === 'move') c.run({ type: 'task.move', id, parentId: i === j ? null : `t${j}` });
        else if (what === 'complete') c.run({ type: 'task.complete', id });
        else if (what === 'delete') c.run({ type: 'task.delete', id });
        else if (what === 'undo') c.undo();
        else if (what === 'offline') server.online = false;
        else if (what === 'online') server.online = true;
        else if (what === 'lose') server.loseReplies = 1;
        else await new Promise((resolve) => setTimeout(resolve, 0));
      }
      server.online = true;
      await settled(...all, ...all);
      for (const c of all) expect(view(c.getState())).toEqual(view(server.state));
      expect(view(applyPatches(emptyState(), (await shared.load()).patches))).toEqual(view(server.state));
    } finally {
      for (const c of all) c.stop();
    }
  }), { numRuns: 60 });
}, 30_000);

test('times are moments on the server and follow the device to another zone', async () => {
  const server = new FakeServer();
  let zone = 'America/New_York';
  const c = await started(server, { timeZone: () => zone, nowMs: () => Date.parse('2027-01-04T12:00:00Z') });
  c.run({ type: 'task.add', id: 't', title: 'Call', due: { date: '2027-01-05T08:00', string: 'x', recurring: false } });
  await settled(c);
  expect(server.state.tasks.get('t')!.due!.date).toBe('2027-01-05T13:00Z');
  expect(c.getState().tasks.get('t')!.due!.date).toBe('2027-01-05T08:00');

  const heard = vi.fn();
  c.subscribe(heard);
  zone = 'Europe/Paris';
  c.checkZone();
  expect(heard).toHaveBeenCalled();
  expect(c.getState().tasks.get('t')!.due!.date).toBe('2027-01-05T14:00');
  c.run({ type: 'task.update', id: 't', fields: { due: { date: '2027-01-05T15:00', string: 'x', recurring: false } } });
  expect(c.undo()).toBe(true);
  expect(c.getState().tasks.get('t')!.due!.date).toBe('2027-01-05T14:00');
});

test('times from an older version become moments after a sync', async () => {
  const server = new FakeServer();
  server.handle({ deviceId: 'old', cursor: 0, patches: [{
    type: 'task', id: 't', clock: '000000000001000-00000-old', fields: { title: 'Old', deadline: '2027-01-05T08:00' },
  }] });
  const c = await started(server, { timeZone: () => 'America/New_York' });
  await vi.waitFor(() => expect(server.state.tasks.get('t')!.deadline).toBe('2027-01-05T13:00Z'));
  expect(c.getState().tasks.get('t')!.deadline).toBe('2027-01-05T08:00');
});
