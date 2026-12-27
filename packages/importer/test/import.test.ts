import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPatches, ClockSource, emptyState, execute, type Command } from '../../core/src/store.ts';
import {
  mapTodoist, type ImportOptions, type TodoistDue, type TodoistItem, type TodoistProject, type TodoistSync,
} from '../../core/src/todoist-import.ts';
import type { State } from '../../core/src/types.ts';
import { createServer } from '../../server/src/index.ts';
import { localNow, run } from '../src/cli.ts';
import { fetchTodoist } from '../src/fetch.ts';

const NOW_MS = Date.parse('2026-12-25T15:00:00Z');
const options = (more: Partial<ImportOptions> = {}): ImportOptions => ({
  clock: new ClockSource('import', () => NOW_MS),
  now: { date: '2026-12-25', time: '10:00' },
  timeZone: 'America/New_York',
  skipProjects: ['Clone Lab'],
  ...more,
});
const inbox: TodoistProject = { id: 'in', name: 'Inbox', inbox_project: true, order_key: 'a0' };
const item = (id: string, more: Partial<TodoistItem> = {}): TodoistItem => ({
  id, content: `Task ${id}`, project_id: 'in', priority: 1, added_at: '2026-01-02T03:04:05.678901Z', ...more,
});
const sync = (more: Partial<TodoistSync> = {}): TodoistSync => ({ projects: [inbox], sections: [], items: [], ...more });
const day = (date: string, more: Partial<TodoistDue> = {}): TodoistDue => ({ date, string: date, is_recurring: false, lang: 'en', ...more });

function importInto(state: State, data: TodoistSync, completed: TodoistItem[] = [], more: Partial<ImportOptions> = {}) {
  const { patches, report } = mapTodoist(data, completed, options(more));
  const next = applyPatches(state, patches);
  return { state: next, patches, report, task: (id: string) => next.tasks.get(`td-${id}`)! };
}
const load = (data: TodoistSync, completed: TodoistItem[] = [], more: Partial<ImportOptions> = {}) =>
  importInto(emptyState(), data, completed, more);
const warned = (report: { warnings: { kind: string; ids: string[] }[] }, kind: string) =>
  report.warnings.find((w) => w.kind === kind)?.ids;

describe('mapTodoist', () => {
  it('maps every task field', () => {
    const { task } = load(sync({
      sections: [{ id: 's', name: 'Sec', project_id: 'in', section_order: 1 }],
      items: [
        item('p'),
        item('a', {
          content: '**Bold**', description: 'line', section_id: 's', parent_id: 'p', priority: 4, is_collapsed: true,
          due: day('2026-12-30T15:00:00', { string: '30 dec 3pm' }), deadline: { date: '2027-01-05', lang: 'en' },
        }),
      ],
      reminders: [
        { id: 'r1', item_id: 'a', type: 'relative', minute_offset: 30 },
        { id: 'r2', item_id: 'a', type: 'absolute', due: day('2026-12-29T14:00:00.000000Z') },
      ],
    }));
    expect(task('a')).toMatchObject({
      id: 'td-a', title: '**Bold**', description: 'line', projectId: 'td-in', sectionId: 'td-s', parentId: 'td-p',
      priority: 1, collapsed: true, deadline: '2027-01-05', completedAt: null, createdAt: '2026-01-02T03:04:05.678Z',
      due: { date: '2026-12-30T15:00', string: '30 dec 3pm', recurring: false }, reminder: false, deleted: false,
      alerts: [
        { id: 'td-r1', type: 'relative', minutesBefore: 30 },
        { id: 'td-r2', type: 'absolute', at: '2026-12-29T09:00' },
      ],
    });
    expect([1, 2, 3, 4].map((priority) => load(sync({ items: [item('x', { priority })] })).task('x').priority)).toEqual([4, 3, 2, 1]);
  });

  it('turns zoned times into local wall-clock time', () => {
    const due = (d: TodoistDue, timeZone = 'America/New_York') =>
      load(sync({ items: [item('x', { due: d })] }), [], { timeZone }).task('x').due?.date;
    expect(due(day('2027-01-05T03:30:00.000000Z', { timezone: 'Europe/Madrid' }))).toBe('2027-01-04T22:30');
    expect(due(day('2027-07-05T03:30:00Z'))).toBe('2027-07-04T23:30');
    expect(due(day('2027-01-05T09:00:00', { timezone: 'Europe/Madrid' }))).toBe('2027-01-05T03:00');
    expect(due(day('2027-01-05T09:00:00+0530'))).toBe('2027-01-04T22:30');
    expect(due(day('2027-01-05T05:00:00Z'))).toBe('2027-01-05T00:00');
    expect(due(day('2027-01-05T09:00:00.000000'))).toBe('2027-01-05T09:00');
    expect(due(day('2027-01-05', { timezone: 'Asia/Tokyo' }))).toBe('2027-01-05');
    // Madrid moves its clocks on 2027-03-28 at 02:00; 01:30 is before that and 03:30 after.
    expect(due(day('2027-03-28T01:30:00', { timezone: 'Europe/Madrid' }), 'UTC')).toBe('2027-03-28T00:30');
    expect(due(day('2027-03-28T03:30:00', { timezone: 'Europe/Madrid' }), 'UTC')).toBe('2027-03-28T01:30');
  });

  it('keeps only overdue one-off open tasks as reminders, oldest first', () => {
    const { task, report } = load(sync({
      items: [
        item('late', { due: day('2026-12-24T09:00:00') }),
        item('older', { due: day('2026-10-01') }),
        item('repeat', { due: day('2026-12-20', { string: 'every day', is_recurring: true }) }),
        item('today', { due: day('2026-12-25T08:00:00') }),
        item('future', { due: day('2026-12-26') }),
        item('none'),
      ],
    }), [item('done', { due: day('2026-11-01'), completed_at: '2026-11-02T00:00:00Z' })]);
    const flags = ['late', 'older', 'repeat', 'today', 'future', 'none', 'done'].filter((id) => task(id).reminder);
    expect(flags).toEqual(['late', 'older']);
    expect(task('older').reminderOrder! < task('late').reminderOrder!).toBe(true);
    expect(task('today').reminderOrder).toBeNull();
    expect(task('repeat').due).toEqual({ date: '2026-12-20', string: 'every day', recurring: true });
    expect([task('late').due, task('older').due]).toEqual([null, null]);
    expect(report.keptAsReminders).toBe(2);
  });

  it('updates instead of duplicating on a second import', () => {
    const first = load(sync({ items: [item('a'), item('b')] }));
    const later = { clock: new ClockSource('import', () => NOW_MS + 60_000) };
    const second = importInto(first.state, sync({ items: [item('a', { content: 'Renamed' })] }),
      [item('b', { completed_at: '2026-12-25T14:00:00Z' })], later);
    expect(second.state.tasks.size).toBe(2);
    expect(second.state.projects.size).toBe(first.state.projects.size);
    expect(second.task('a').title).toBe('Renamed');
    expect(second.task('b').completedAt).toBe('2026-12-25T14:00:00.000Z');
  });

  it('leaves out a skipped project with everything inside it', () => {
    const { state, report } = load(sync({
      projects: [inbox, { id: 'lab', name: 'Clone Lab' }, { id: 'sub', name: 'Nested', parent_id: 'lab' }],
      sections: [{ id: 's', name: 'S', project_id: 'lab' }],
      items: [item('a', { project_id: 'lab' }), item('b', { project_id: 'sub' }), item('keep')],
      reminders: [{ id: 'r', item_id: 'a', type: 'relative', minute_offset: 5 }],
    }), [item('c', { project_id: 'lab', completed_at: '2026-12-01T00:00:00Z' })]);
    expect([...state.projects.keys()]).toEqual(['td-in']);
    expect([...state.tasks.keys()]).toEqual(['td-keep']);
    expect(state.sections.size).toBe(0);
    const reason = 'in a project that is left out';
    expect(report.counts).toEqual({
      projects: { source: 3, imported: 1, skipped: { [reason]: 2 } },
      sections: { source: 1, imported: 0, skipped: { [reason]: 1 } },
      openTasks: { source: 3, imported: 1, skipped: { [reason]: 2 } },
      completedTasks: { source: 1, imported: 0, skipped: { [reason]: 1 } },
      alerts: { source: 1, imported: 0, skipped: { 'task not imported': 1 } },
    });
  });

  it('keeps sibling order, by order_key or by the older number', () => {
    const { task } = load(sync({
      items: [
        item('k3', { order_key: 'a2', child_order: 1 }), item('k1', { order_key: 'Zz', child_order: 3 }), item('k2', { order_key: 'a1', child_order: 2 }),
        item('p'), item('n2', { parent_id: 'k1', child_order: 9 }), item('n1', { parent_id: 'k1', child_order: 2, order_key: 'zz' }),
      ].map((i) => (i.id === 'p' ? { ...i, order_key: 'a3' } : i)),
    }));
    const sorted = (ids: string[]) => ids.toSorted((a, b) => (task(a).order < task(b).order ? -1 : 1));
    expect(sorted(['p', 'k3', 'k2', 'k1'])).toEqual(['k1', 'k2', 'k3', 'p']);
    expect(sorted(['n2', 'n1'])).toEqual(['n1', 'n2']);
  });

  it('orders subtasks together even when Todoist gives them different sections', () => {
    const { task } = load(sync({
      sections: [{ id: 's', name: 'S', project_id: 'in' }],
      items: [
        item('p', { section_id: 's' }),
        item('c2', { parent_id: 'p', section_id: 's', child_order: 2 }), item('c1', { parent_id: 'p', section_id: null, child_order: 1 }),
        item('c3', { parent_id: 'p', section_id: null, child_order: 3 }),
      ],
    }));
    const orders = ['c1', 'c2', 'c3'].map((id) => task(id).order);
    expect(new Set(orders).size).toBe(3);
    expect(orders.toSorted()).toEqual(orders);
  });

  it('reads view settings in either case', () => {
    const { state, report } = load(sync({
      projects: [{ ...inbox, view_style: 'BOARD' }],
      view_options: [{ view_type: 'PROJECT', object_id: 'in', grouped_by: 'PRIORITY', sorted_by: 'DUE_DATE', sort_order: 'DESC' }],
    }));
    expect(state.projects.get('td-in')!.view).toMatchObject({ layout: 'board', groupBy: 'priority', sortBy: 'date', sortDir: 'desc' });
    expect(report.warnings).toEqual([]);
  });

  it('keeps completed history when its project, section or parent is gone', () => {
    const { state, task, report } = load(sync(), [
      item('old', { project_id: 'gone', section_id: 'gs', parent_id: 'gp', completed_at: '2024-05-01T10:00:00Z' }),
    ]);
    const home = state.projects.get(task('old').projectId)!;
    expect(home).toMatchObject({ name: 'Archived in Todoist', archivedAt: '2024-05-01T10:00:00.000Z' });
    expect(task('old')).toMatchObject({ sectionId: null, parentId: null, completedAt: '2024-05-01T10:00:00.000Z' });
    for (const kind of ['archivedProject', 'missingSection', 'missingParent']) expect(warned(report, kind)).toEqual(['old']);
  });

  it('never drops an open task whose project is unknown, and breaks parent loops', () => {
    const { task, report } = load(sync({
      items: [item('lost', { project_id: 'gone' }), item('x', { parent_id: 'y' }), item('y', { parent_id: 'x' })],
    }));
    expect(task('lost').projectId).toBe('td-in');
    expect(warned(report, 'missingProject')).toEqual(['lost']);
    expect([task('x').parentId, task('y').parentId]).toEqual(['td-y', null]);
  });

  it('counts skipped, duplicate and lossy entries', () => {
    const { task, report } = load(sync({
      items: [
        item('a', {
          labels: ['x'], duration: { amount: 15, unit: 'minute' },
          due: day('2027-01-02', { string: 'every blue moon', is_recurring: true }),
        }),
        item('gone', { is_deleted: true }),
        item('bad', { due: day('2027-02-30') }),
      ],
      notes: [{ id: 'n1', item_id: 'a' }, { id: 'n2', item_id: 'a' }, { id: 'n3', item_id: 'bad', is_deleted: true }],
      reminders: [
        { id: 'r1', item_id: 'a', type: 'location' },
        { id: 'r2', item_id: 'a', type: 'absolute', due: day('2027-01-02T09:00:00', { is_recurring: true }) },
      ],
    }), [item('a', { completed_at: '2026-01-01T00:00:00Z' })]);
    expect(task('a')).toMatchObject({ completedAt: null, due: { date: '2027-01-02', string: 'every blue moon', recurring: true } });
    expect(task('bad').due).toBeNull();
    expect(report.counts.openTasks).toEqual({ source: 3, imported: 2, skipped: { deleted: 1 } });
    expect(report.counts.completedTasks).toEqual({ source: 1, imported: 0, skipped: { 'listed twice': 1 } });
    expect(report.counts.alerts).toEqual({ source: 2, imported: 1, skipped: { 'location alert': 1 } });
    for (const kind of ['labels', 'durations', 'comments', 'unknownDueText', 'repeatingAlerts']) expect(warned(report, kind)).toEqual(['a']);
    expect(warned(report, 'badDate')).toEqual(['bad']);
  });

  it('warns when the repeat text and the local time disagree', () => {
    const due = day('2027-01-05T13:00:00Z', { string: 'every day at 2pm', is_recurring: true, timezone: 'Europe/Madrid' });
    expect(warned(load(sync({ items: [item('a', { due })] })).report, 'ruleTime')).toEqual(['a']);
    expect(warned(load(sync({ items: [item('a', { due })] }), [], { timeZone: 'Europe/Madrid' }).report, 'ruleTime')).toBeUndefined();
    const hourly = day('2027-01-05T09:20:00', { string: 'every 2 hours', is_recurring: true });
    expect(load(sync({ items: [item('a', { due: hourly })] })).report.warnings).toEqual([]);
  });

  it('maps projects with nesting and view settings', () => {
    const { state, report } = load(sync({
      projects: [
        inbox,
        { id: 'a', name: 'A', color: 'lime_green', icon: 'lightbulb', is_favorite: true, view_style: 'board', order_key: 'a1' },
        { id: 'b', name: 'B', parent_id: 'a', view_style: 'table', order_key: 'a0' },
      ],
      view_options: [{ view_type: 'project', object_id: 'a', grouped_by: 'due_date', sorted_by: 'alphabetically', sort_order: 'desc', show_completed_tasks: true }],
    }));
    expect(state.projects.get('td-in')?.isInbox).toBe(true);
    expect(state.projects.get('td-a')).toMatchObject({
      color: 'lime_green', icon: 'lightbulb', favorite: true, parentId: null, archivedAt: null,
      view: { layout: 'board', groupBy: 'date', sortBy: 'title', sortDir: 'desc', showCompleted: true },
    });
    expect(state.projects.get('td-b')).toMatchObject({ parentId: 'td-a', view: { layout: 'list' } });
    expect(warned(report, 'viewSettings')).toEqual(['b']);
  });
});

/** Fake Todoist server. The answers queue is used first, then the normal routes. */
function fakeApi(completedPages: { items: TodoistItem[]; next_cursor?: string }[] = [], queue: Response[] = []) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const pages = [...completedPages];
  const fetchImpl = (async (input: string, init: RequestInit) => {
    const url = new URL(input);
    calls.push({ url, init });
    const queued = queue.shift();
    if (queued) return queued;
    if (url.pathname === '/api/v1/sync') {
      return Response.json({
        projects: [inbox], sections: [], items: [item('open', { content: 'SECRET TITLE' })],
        user: { token: 'USER-TOKEN', email: 'me@example.com', joined_at: '2026-06-01T00:00:00Z', tz_info: { timezone: 'UTC' } },
      });
    }
    return Response.json(pages.shift() ?? { items: [] });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe('fetchTodoist', () => {
  it('reads only, covers all dates in short windows and follows cursors', async () => {
    const done = item('done', { completed_at: '2026-06-05T00:00:00Z' });
    const api = fakeApi([{ items: [done], next_cursor: 'c1' }, { items: [{ ...done, id: 'done2' }] }]);
    const data = await fetchTodoist({ token: 'KEY', nowMs: NOW_MS, fetchImpl: api.fetchImpl });
    expect(data.completed.map((i) => i.id)).toEqual(['done', 'done2']);
    expect(JSON.stringify(data)).not.toMatch(/USER-TOKEN|me@example/);

    const [first, ...rest] = api.calls;
    expect(first!.init.method).toBe('POST');
    const body = first!.init.body as URLSearchParams;
    expect([...body.keys()].sort()).toEqual(['resource_types', 'sync_token']);
    expect(body.get('sync_token')).toBe('*');
    expect(rest.every((c) => c.init.method === 'GET' && c.url.pathname === '/api/v1/tasks/completed/by_completion_date')).toBe(true);
    expect(rest[1]!.url.searchParams.get('cursor')).toBe('c1');
    expect(rest[1]!.url.searchParams.get('since')).toBe(rest[0]!.url.searchParams.get('since'));

    const windows = rest.filter((c) => !c.url.searchParams.has('cursor'))
      .map((c) => ['since', 'until'].map((k) => Date.parse(c.url.searchParams.get(k)!)));
    expect(windows[0]![0]).toBeLessThanOrEqual(Date.parse('2026-06-01T00:00:00Z'));
    expect(windows.at(-1)![1]).toBeGreaterThan(NOW_MS);
    windows.forEach(([since, until], i) => {
      expect(until! - since!).toBeLessThanOrEqual(89 * 86_400_000);
      if (i) expect(since).toBe(windows[i - 1]![1]);
    });
  });

  it('waits and retries when rate limited, and stops on a rejected key', async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    const limited = fakeApi([], [new Response('', { status: 429, headers: { 'retry-after': '7' } }), new Response('', { status: 503 })]);
    await fetchTodoist({ token: 'KEY', nowMs: NOW_MS, fetchImpl: limited.fetchImpl, sleep });
    expect(waits).toEqual([7000, 4000]);

    const denied = fakeApi([], [new Response('KEY', { status: 401 })]);
    const error = await fetchTodoist({ token: 'KEY', nowMs: NOW_MS, fetchImpl: denied.fetchImpl, sleep }).catch((e: Error) => e);
    expect(String(error)).toMatch(/HTTP 401/);
    expect(String(error)).not.toMatch(/KEY/);
    expect(denied.calls).toHaveLength(1);
  });
});

describe('cli', () => {
  let root = '';
  let lines: string[] = [];
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'todoer-import-'));
    await writeFile(join(root, '.env'), '\uFEFFTODOIST_API_KEY="FAKE-KEY"\r\n');
    lines = [];
  });
  afterEach(() => rm(root, { recursive: true, force: true }));
  const cli = (args: string[], api = fakeApi()) =>
    run(args, { root, cwd: root, nowMs: () => NOW_MS, print: (l) => lines.push(l), fetchImpl: api.fetchImpl });

  it('check prints counts without the key or any task text', async () => {
    const api = fakeApi();
    expect(await cli(['check'], api)).toBe(0);
    expect((api.calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer FAKE-KEY');
    const text = lines.join('\n');
    expect(text).toContain('openTasks: 1 in Todoist, 1 imported');
    expect(text).not.toMatch(/FAKE-KEY|SECRET TITLE/);
    await expect(readFile(join(root, 'data/todoist-import.json'))).rejects.toThrow();
  });

  it('export writes patches that load into a state', async () => {
    expect(await cli(['export'])).toBe(0);
    expect(await cli(['export', 'other/file.json'])).toBe(0);
    for (const file of ['data/todoist-import.json', 'other/file.json']) {
      const state = applyPatches(emptyState(), JSON.parse(await readFile(join(root, file), 'utf8')));
      expect(state.tasks.get('td-open')?.title).toBe('SECRET TITLE');
    }
    expect(lines.join('\n')).not.toMatch(/FAKE-KEY|SECRET TITLE/);
  });

  it('a second import never overwrites what was changed in Todoer', async () => {
    const server = (items: TodoistItem[], completed: TodoistItem[] = []) => (async (input: string) => Response.json(
      new URL(input).pathname.endsWith('/sync') ? sync({ items }) : { items: completed })) as typeof fetch;
    const importAt = async (state: State, nowMs: number, fetchImpl: typeof fetch) => {
      expect(await run(['export'], { root, cwd: root, nowMs: () => nowMs, print: () => {}, fetchImpl })).toBe(0);
      return applyPatches(state, JSON.parse(await readFile(join(root, 'data/todoist-import.json'), 'utf8')));
    };
    const every = { due: day('2026-12-25', { string: 'every day', is_recurring: true }) };
    const ids = ['done', 'gone', 'edited', 'untouched', 'finished'];
    const first = await importAt(emptyState(), NOW_MS, server([...ids.map((id) => item(id)), item('repeat', every)]));

    // The app runs right after the import, on a computer whose clock is an hour behind.
    const ctx = {
      now: { date: '2026-12-25', time: '10:00' }, nowIso: '2026-12-25T15:00:00.000Z', newId: () => 'log',
      clock: new ClockSource('app', () => NOW_MS - 3_600_000),
    };
    const commands: Command[] = [
      { type: 'task.complete', id: 'td-done' }, { type: 'task.delete', id: 'td-gone' }, { type: 'task.complete', id: 'td-repeat' },
      { type: 'task.update', id: 'td-edited', fields: { title: 'Mine' } },
    ];
    const changed = commands.reduce((s, c) => execute(s, c, ctx).state, first);

    const again = ['done', 'gone', 'edited', 'untouched'].map((id) => item(id, { content: 'Todoist', priority: 4 }));
    const second = await importAt(changed, NOW_MS + 60_000,
      server([...again, item('repeat', every)], [item('finished', { completed_at: '2026-12-25T15:00:30Z' })]));
    const task = (id: string) => second.tasks.get(`td-${id}`)!;
    expect(task('done').completedAt).toBe(ctx.nowIso);
    expect(task('gone').deleted).toBe(true);
    expect(task('repeat').due!.date).toBe('2026-12-26');
    expect(task('edited')).toMatchObject({ title: 'Mine', priority: 1 });
    expect(task('untouched')).toMatchObject({ title: 'Todoist', priority: 1 });
    expect(task('finished').completedAt).toBe('2026-12-25T15:00:30.000Z');
    expect(second.tasks.size).toBe(6);
  });

  it('loads into a database, but not while it is in use', async () => {
    expect(await cli(['load'])).toBe(1);
    expect(await cli(['load', 'app.sqlite'])).toBe(0);
    const server = await createServer({ dbPath: join(root, 'app.sqlite'), host: '127.0.0.1', port: 0 });
    try {
      const { patches, more } = server.sync({ deviceId: 'x', cursor: 0, patches: [] });
      expect(more).toBe(false);
      const { tasks, projects } = applyPatches(emptyState(), patches);
      expect(tasks.size).toBeGreaterThan(0);
      expect(projects.size).toBeGreaterThan(0);
      expect(await cli(['load', 'app.sqlite'])).toBe(1);
      expect(lines.at(-1)).toContain('Quit it');
    } finally {
      await server.close();
    }
  });

  it('never prints the key, whatever goes wrong', async () => {
    const leaks = 'FAKE-KEY';
    const answers: (() => Promise<Response>)[] = [
      async () => { throw new TypeError(`invalid header Bearer ${leaks}`); },
      async () => new Response(leaks, { status: 403, statusText: leaks }),
      async () => new Response(`{"token": "${leaks}", `),
      async () => Response.json({ error: leaks }),
      async () => Response.json(null),
      async () => Response.json({ projects: [], sections: [], items: [null], user: { token: leaks } }),
    ];
    for (const answer of answers) {
      const deps = { root, cwd: root, nowMs: () => NOW_MS, print: (l: string) => void lines.push(l), sleep: async () => {} };
      expect(await run(['check'], { ...deps, fetchImpl: answer as typeof fetch })).toBe(1);
      expect(lines.at(-1)).toMatch(/^Import failed: /);
    }
    expect(lines.join('\n')).not.toContain(leaks);
  });

  it('fails cleanly on bad arguments and a missing key', async () => {
    expect(await cli([])).toBe(1);
    expect(await cli(['check', 'extra'])).toBe(1);
    await writeFile(join(root, '.env'), 'OTHER=1\n');
    expect(await cli(['check'])).toBe(1);
    expect(lines.at(-1)).toContain('TODOIST_API_KEY is not set');
  });

  it('reads the local clock', () => {
    expect(localNow(new Date(2026, 0, 5, 7, 8).getTime())).toEqual({ date: '2026-01-05', time: '07:08' });
  });
});
