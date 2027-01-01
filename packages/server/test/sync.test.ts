import { copyFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ClockSource, applyPatches, emptyState, execute, mapTodoist, undoPatches } from '@todoer/core';
import type { Alert, Command, Patch, Result, State } from '@todoer/core';
import { SyncError } from '../src/index.ts';
import type { TodoerServer } from '../src/index.ts';
import { clockAt, push, start, tempFolder, titlePatch } from './helpers.ts';

const T0 = Date.parse('2026-12-25T08:00:00Z');
const DAY = 86_400_000;

/** A minimal copy of what the app does: full state, outbox, cursor. */
class Client {
  state: State = emptyState();
  outbox: Patch[] = [];
  cursor = 0;
  last: Result | null = null;
  readonly clock: ClockSource;
  readonly name: string;
  private ids = 0;

  constructor(name: string, wallMs: number) {
    this.name = name;
    this.clock = new ClockSource(name, () => wallMs);
  }

  run(command: Command): void {
    const result = execute(this.state, command, {
      now: { date: '2026-12-25', time: '09:00' }, nowIso: '2026-12-25T08:00:00.000Z', clock: this.clock,
      newId: () => `${this.name}-${++this.ids}`,
    });
    this.last = result;
    this.keep(result.patches);
  }

  undo(): void {
    if (this.last) this.keep(undoPatches(this.state, this.last, this.clock));
    this.last = null;
  }

  private keep(patches: Patch[]): void {
    this.state = applyPatches(this.state, patches);
    this.outbox.push(...patches);
  }

  sync(server: TodoerServer, replyLost = false): void {
    for (let more = true; more; ) {
      const reply = server.sync({ deviceId: this.name, cursor: this.cursor, patches: this.outbox });
      if (replyLost) return;
      // Through JSON, as over HTTP.
      const patches = JSON.parse(JSON.stringify(reply.patches)) as Patch[];
      for (const p of patches) this.clock.observe(p.clock);
      this.state = applyPatches(this.state, patches);
      this.outbox = [];
      this.cursor = reply.cursor;
      more = reply.more;
    }
  }

  dump(): unknown {
    return Object.fromEntries(Object.entries(this.state).map(([key, map]) =>
      [key, [...(map as Map<string, unknown>)].sort(([a], [b]) => (a < b ? -1 : 1))]));
  }
}

const id = fc.constantFrom<string>('p1', 'p2', 's1', 's2', 't1', 't2', 't3', 't4');
const title = fc.constantFrom<string>('Water plants', 'Emoji 🌱', '"quoted" \\ \n', '__proto__', '');
const command: fc.Arbitrary<Command> = fc.oneof(
  fc.record({ type: fc.constant('project.add' as const), id, name: title, isInbox: fc.boolean() }),
  fc.record({ type: fc.constant('section.add' as const), id, projectId: id, name: title }),
  fc.record({ type: fc.constant('task.add' as const), id, title, projectId: id, parentId: fc.option(id), reminder: fc.boolean() }),
  fc.record({
    type: fc.constant('task.add' as const), id, title, projectId: id, priority: fc.constantFrom(1 as const, 3 as const),
    due: fc.constantFrom({ date: '2026-12-24', string: 'every day', recurring: true }, { date: '2026-12-26T15:00', string: 'x', recurring: false }),
    alerts: fc.constant<Alert[]>([{ id: 'a1', type: 'relative', minutesBefore: 30 }, { id: 'a2', type: 'absolute', at: '2026-12-26T09:00' }, { id: 'a3', type: 'deadline', minutesBefore: 1440 }]),
    deadline: fc.constantFrom('2026-12-31', '2026-12-31T15:00'),
  }),
  fc.record({ type: fc.constant('task.update' as const), id, fields: fc.record({ title, description: title }) }),
  fc.record({ type: fc.constant('task.update' as const), id, fields: fc.record({ keepInTouch: fc.option(fc.constantFrom(1, 3, 6)) }) }),
  fc.record({ type: fc.constant('section.update' as const), id, fields: fc.record({ people: fc.boolean() }) }),
  fc.record({ type: fc.constant('contact.add' as const), id, personId: id, date: fc.constant('2026-12-20'), kind: fc.constantFrom('met' as const, 'call' as const, 'message' as const), note: title }),
  fc.record({ type: fc.constant('contact.update' as const), id, fields: fc.record({ note: title, date: fc.constantFrom('2026-12-21', '2026-12-22') }) }),
  fc.record({ type: fc.constant('contact.delete' as const), id }),
  fc.record({ type: fc.constant('project.update' as const), id, fields: fc.record({ name: title, view: fc.constant({ layout: 'board' as const }) }) }),
  fc.record({ type: fc.constant('task.move' as const), id, parentId: fc.option(id), position: fc.constantFrom('top' as const, 'bottom' as const) }),
  fc.record({ type: fc.constantFrom('task.complete' as const, 'task.reopen' as const, 'task.delete' as const, 'task.duplicate' as const), id }),
  fc.record({ type: fc.constantFrom('project.archive' as const, 'project.delete' as const, 'section.duplicate' as const, 'section.delete' as const), id }),
);
const step = fc.record({
  who: fc.constantFrom(0, 1),
  what: fc.oneof({ weight: 5, arbitrary: command }, { weight: 3, arbitrary: fc.constantFrom('sync' as const, 'lost' as const, 'undo' as const) }),
});

describe('sync', () => {
  it('makes two clients converge through random concurrent edits, lost replies and undo', async () => {
    const server = await start({ nowMs: () => T0 });
    let run = 0;
    await fc.assert(fc.asyncProperty(fc.array(step, { maxLength: 50 }), async (steps) => {
      // Every run uses the same ids, so a run also starts from what the runs before left behind.
      run++;
      // The second device's clock is four minutes ahead.
      const clients = [new Client(`a${run}`, T0), new Client(`b${run}`, T0 + 240_000)] as const;
      for (const { who, what } of steps) {
        const client = clients[who as 0 | 1];
        if (what === 'sync' || what === 'lost') client.sync(server, what === 'lost');
        else if (what === 'undo') client.undo();
        else client.run(what);
      }
      for (const client of [...clients, clients[0]]) client.sync(server);
      const fresh = new Client(`c${run}`, T0);
      fresh.sync(server);
      expect(clients[0].dump()).toEqual(clients[1].dump());
      expect(clients[0].dump()).toEqual(fresh.dump());
    }), { numRuns: 150 });
  }, 60_000);

  it('settles equal clocks like core does, in either order', async () => {
    const patches: Patch[] = [
      { type: 'task', id: 't', fields: { due: { date: '2026-12-25', string: 'b', recurring: false } }, clock: clockAt(5) },
      { type: 'task', id: 't', fields: { due: { string: 'a', recurring: true, date: '2026-12-25' } }, clock: clockAt(5) },
    ];
    for (const order of [patches, [...patches].reverse()]) {
      const reply = (await start()).sync(push(...order));
      expect(applyPatches(emptyState(), reply.patches)).toEqual(applyPatches(emptyState(), order));
    }
  });

  it('changes nothing when the same request is sent again', async () => {
    const server = await start();
    const seen: number[] = [];
    const stop = server.onChange((cursor) => seen.push(cursor));
    const request = push(titlePatch('t1', 'One'), titlePatch('t2', 'Two'));
    const first = server.sync(request);
    expect(server.sync(request)).toEqual(first);
    expect(seen).toEqual([first.cursor]);
    expect(server.sync({ ...request, cursor: first.cursor })).toEqual({ db: first.db, cursor: first.cursor, patches: [], more: false });
    stop();
    server.sync(push(titlePatch('t3', 'Three')));
    expect(seen).toHaveLength(1);
  });

  it('keeps one value per field, sends only what is new, and ignores older clocks', async () => {
    const server = await start();
    const first = server.sync(push({ type: 'task', id: 't', fields: { title: 'Old', priority: 1 }, clock: clockAt(10) }));
    server.sync(push(titlePatch('t', 'New', clockAt(20))));
    server.sync(push(titlePatch('t', 'Late', clockAt(15))));
    expect(server.sync({ ...push(), cursor: first.cursor }).patches).toEqual([titlePatch('t', 'New', clockAt(20))]);
    expect(server.sync(push()).patches).toHaveLength(2);
  });

  it('survives a throwing listener', async () => {
    const server = await start();
    const { error } = console;
    console.error = () => {};
    server.onChange(() => { throw new Error('listener'); });
    expect(server.sync(push(titlePatch('t', 'A'))).patches).toHaveLength(1);
    console.error = error;
  });

  it('pages through more than 2000 fields, and splits long texts sooner', async () => {
    const server = await start();
    const many = Array.from({ length: 1501 }, (_, i): Patch =>
      ({ type: 'task', id: `t${i}`, fields: { title: `Task ${i}`, priority: 2, deleted: false }, clock: clockAt(i) }));
    const pages = [server.sync(push(...many))];
    while (pages.at(-1)!.more) pages.push(server.sync({ ...push(), cursor: pages.at(-1)!.cursor }));
    const sizes = pages.map((p) => p.patches.reduce((n, patch) => n + Object.keys(patch.fields).length, 0));
    expect(sizes).toEqual([2000, 2000, 503]);
    expect(applyPatches(emptyState(), pages.flatMap((p) => p.patches))).toEqual(applyPatches(emptyState(), many));

    const long = await start();
    const text = 'x'.repeat(200_000);
    const reply = long.sync(push(...Array.from({ length: 30 }, (_, i) =>
      ({ type: 'task', id: `t${i}`, fields: { description: text }, clock: clockAt(1) }))));
    expect(reply).toMatchObject({ more: true });
    expect(long.sync({ ...push(), cursor: reply.cursor })).toMatchObject({ more: false });
  });

  it('refuses clocks more than five minutes ahead, and stores nothing of that request', async () => {
    const server = await start({ nowMs: () => T0 });
    server.sync(push(titlePatch('ok', 'Fine', clockAt(T0 + 300_000))));
    const bad = push(titlePatch('x', 'Before'), titlePatch('y', 'Ahead', clockAt(T0 + 300_001)));
    expect(() => server.sync(bad)).toThrow(expect.objectContaining({ code: 'clock_skew', status: 400, index: 1 }));
    expect(server.sync(push()).patches).toHaveLength(1);
  });

  it('refuses malformed input', async () => {
    const server = await start();
    const patch = (fields: unknown, type = 'task'): unknown => ({ type, id: 'x', fields, clock: clockAt(1) });
    // Without filterDeadline, as clients from before that filter send it.
    const view = { layout: 'list', showCompleted: false, groupBy: 'none', sortBy: 'manual', sortDir: 'asc', filterPriority: [1], filterDue: 'all' };
    server.sync(push(patch({ view }, 'project')));
    server.sync(push(patch({ view: { ...view, filterDeadline: 'week' } }, 'project')));
    const bad: unknown[] = [
      null, [], 'x', { ...push(), deviceId: '' }, { ...push(), deviceId: 'a b' }, { ...push(), cursor: -1 },
      { ...push(), cursor: 1.5 }, { ...push(), cursor: '0' }, { ...push(), patches: {} }, push(null),
      push(patch({}, 'label')), push(patch({}, 'toString')), push(patch(null)), push(patch([])),
      push({ ...titlePatch('x', 'A'), id: '' }), push({ ...titlePatch('x', 'A'), id: 'a b' }),
      push({ ...titlePatch('x', 'A'), id: 'x'.repeat(201) }), push({ ...titlePatch('x', 'A'), id: 7 }),
      push({ ...titlePatch('x', 'A'), clock: '5' }), push({ ...titlePatch('x', 'A'), clock: `${clockAt(1)}\n` }),
      ...[
        { nope: 1 }, { id: 'y' }, { constructor: 1 }, JSON.parse('{"__proto__":1}'), { title: 5 }, { title: null },
        { title: 'x'.repeat(20_001) }, { priority: 5 }, { priority: '1' }, { deadline: '2026-02-30' }, { deadline: '2026-12-31T25:00' }, { deadline: '25/12/2026' },
        { due: {} }, { due: { date: '2026-12-25T25:00', string: '', recurring: false } },
        { due: { date: '2026-12-25', string: '', recurring: false, extra: 1 } }, { alerts: {} },
        { alerts: [{ id: 'a', type: 'relative', at: '2026-12-25T09:00' }] }, { alerts: [{ id: 'a', type: 'deadline', minutesBefore: 0.5 }] }, { order: '' }, { order: 'a-b' },
        { completedAt: 'yesterday' }, { completedAt: 0 }, { deleted: 0 }, { projectId: null },
      ].map((fields) => push(patch(fields))),
      push(patch({ view: { layout: 'list' } }, 'project')), push(patch({ view: { ...view, layout: 'table' } }, 'project')),
      push(patch({ view: { ...view, filterDeadline: 'soon' } }, 'project')), push(patch({ view: { ...view, extra: 1 } }, 'project')),
    ];
    const before = server.sync(push());
    for (const request of bad) {
      expect(() => server.sync(request as never), JSON.stringify(request).slice(0, 200)).toThrow(SyncError);
    }
    expect(server.sync(push())).toEqual(before);
  });

  it('accepts what the Todoist import produces', async () => {
    const { patches } = mapTodoist({
      projects: [{ id: '1', name: 'Inbox', inbox_project: true }, { id: '2', name: 'Garden', is_archived: true, updated_at: '2026-12-01T10:00:00.123456Z' }],
      sections: [{ id: '3', project_id: '1', name: 'Later' }],
      items: [{
        id: '4', project_id: '1', section_id: '3', content: 'Sow seeds', added_at: '2026-12-01T10:00:00.000000Z', priority: 4,
        due: { date: '2026-12-20', string: 'Dec 20', is_recurring: false }, deadline: { date: '2026-12-30' },
      }],
      reminders: [{ id: '5', item_id: '4', type: 'relative', minute_offset: 30 }],
    } as never, [{ id: '6', project_id: '9', content: 'Done', checked: true, completed_at: '2026-11-01T10:00:00Z' }] as never, {
      clock: new ClockSource('todoist-import', () => T0 / 1000), now: { date: '2026-12-25', time: '09:00' }, timeZone: 'UTC',
    });
    expect(patches.length).toBeGreaterThanOrEqual(6);
    const reply = (await start()).sync(push(...patches));
    expect(applyPatches(emptyState(), reply.patches)).toEqual(applyPatches(emptyState(), patches));
  });
});

describe('storage', () => {
  it('keeps everything when the database is reopened', async () => {
    const dbPath = join(tempFolder(), 'new', 'todoer.sqlite');
    const first = await start({ dbPath });
    const before = first.sync(push(titlePatch('t1', 'One'), titlePatch('t2', 'Two')));
    await first.close();
    await first.close();
    expect(() => first.sync(push())).toThrow('closed');

    const second = await start({ dbPath });
    expect(second.sync(push())).toEqual(before);
    expect(second.sync({ ...push(titlePatch('t3', 'Three')), cursor: before.cursor }).patches).toHaveLength(1);
  });

  it('uses WAL, and refuses a database from a newer version', async () => {
    const dbPath = join(tempFolder(), 'todoer.sqlite');
    await (await start({ dbPath })).close();
    const db = new DatabaseSync(dbPath);
    expect(db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
    db.exec('PRAGMA user_version = 99');
    db.close();
    await expect(start({ dbPath })).rejects.toThrow('newer version');
  });

  it('makes one backup a day and keeps the newest 14', async () => {
    const folder = tempFolder();
    const dbPath = join(folder, 'todoer.sqlite');
    const backups = join(folder, 'backups');
    for (let day = 0; day < 16; day++) {
      const server = await start({ dbPath, nowMs: () => T0 + day * DAY });
      server.sync(push(titlePatch(`t${day}`, 'x')));
      await server.close();
      if (day === 0) writeFileSync(join(backups, 'notes.txt'), 'mine');
    }
    await (await start({ dbPath, nowMs: () => T0 + 15 * DAY })).close();
    const names = readdirSync(backups).sort();
    expect(names).toHaveLength(15);
    expect(names[0]).toBe('notes.txt');
    expect(names[1]).toBe('todoer-2026-12-27.sqlite');
    expect(names.at(-1)).toBe('todoer-2027-01-09.sqlite');
  });

  it('restores a backup, after which clients with newer cursors still converge', async () => {
    const folder = tempFolder();
    const dbPath = join(folder, 'todoer.sqlite');
    let now = T0;
    const open = (): Promise<TodoerServer> => start({ dbPath, nowMs: () => now });

    let server = await open();
    server.sync(push(titlePatch('t1', 'Backed up')));
    await server.close();
    now += DAY;
    server = await open();
    const client = new Client('a', now);
    client.run({ type: 'project.add', id: 'p', name: 'Not in the backup' });
    client.sync(server);
    await server.close();

    for (const name of readdirSync(folder).filter((n) => n.startsWith('todoer.sqlite'))) rmSync(join(folder, name));
    copyFileSync(join(folder, 'backups', 'todoer-2026-12-26.sqlite'), dbPath);
    now += 1000;
    server = await open();
    expect(server.sync(push()).patches).toEqual([titlePatch('t1', 'Backed up')]);
    // The lower cursor in the reply tells the client that the server lost changes.
    const { cursor } = server.sync({ ...push(), cursor: client.cursor });
    expect(cursor).toBeLessThan(client.cursor);

    // More changes than the client had seen before, so plain counting on would reuse numbers it has passed.
    server.sync(push(...Array.from({ length: 50 }, (_, i) => titlePatch(`new${i}`, 'After the restore'))));
    client.sync(server);
    expect(client.state.tasks.size).toBe(51);
  });
});

describe('people', () => {
  const patch = (type: string, fields: object): unknown => ({ type, id: 'x', fields, clock: clockAt(1000) });

  it('takes contacts and the fields that belong to them', async () => {
    const server = await start();
    const fields = { personId: 'ann', date: '2026-11-28', kind: 'message', note: 'Sent it', createdAt: '2026-11-28T10:00:00.000Z', deleted: false };
    server.sync(push(patch('contact', fields), patch('section', { people: true }), patch('task', { keepInTouch: 3 })));
    const { patches } = server.sync({ deviceId: 'other', cursor: 0, patches: [] });
    expect(patches.find((p) => p.type === 'contact')?.fields).toEqual(fields);
  });

  it.each([
    ['contact', { date: '2026-02-30' }], ['contact', { date: '' }], ['contact', { date: '2026-02-01T10:00' }], ['contact', { kind: 'lunch' }],
    ['contact', { note: 5 }], ['contact', { note: 'x'.repeat(200_001) }], ['contact', { title: 'x' }], ['contact', { personId: null }],
    ['section', { people: 1 }], ['task', { keepInTouch: 0 }], ['task', { keepInTouch: 1.5 }], ['task', { keepInTouch: 121 }],
  ])('refuses a bad %s: %o', async (type, fields) => {
    const server = await start();
    expect(() => server.sync(push(patch(type, fields)))).toThrow(SyncError);
  });
});

it('takes moments, and a zone that exists', async () => {
  const server = await start();
  const send = (fields: object): unknown => server.sync(push({ type: 'task', id: 't', fields, clock: clockAt(1000) }));
  const due = { date: '2027-01-05T13:00Z', string: 'every day at 8am', recurring: true };
  send({ due: { ...due, zone: 'America/New_York' }, deadline: '2027-01-05T13:00Z', alerts: [{ id: 'a', type: 'absolute', at: '2027-01-05T13:00Z' }] });
  send({ due });
  for (const bad of [{ ...due, zone: 'Mars/Base' }, { ...due, zone: null }, { ...due, date: '2027-02-30T13:00Z' }, { ...due, date: '2027-01-05Z' }]) {
    expect(() => send({ due: bad })).toThrow('task.due');
  }
});
