import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { Completion, Due, Patch, Project, Section, State, Task, ViewOptions } from '../src/types.ts';
import { ClockSource, DEFAULT_VIEW, applyPatches, emptyState, execute, locate } from '../src/store.ts';
import type { Command, Ctx } from '../src/store.ts';
import { addDays, parseDue, weekday } from '../src/dates.ts';
import {
  completionsByDay, deviceLocalDate, homeCount, homeView, nextDeadlines, openCounts, searchTasks, streaks, tasksInProject, upcoming,
} from '../src/select.ts';
import type { TaskNode } from '../src/select.ts';

const now = { date: '2026-12-25', time: '09:00' }; // a Friday
const utcDay = (iso: string): string => iso.slice(0, 10);
const DONE = '2026-12-24T10:00:00.000Z';

const due = (date: string): Due => ({ date, string: date, recurring: false });

type Rows<T> = Record<string, Partial<Omit<T, 'id'>>>;

/** Builds a state from plain rows; order defaults to the row's position. */
function build(rows: { tasks?: Rows<Task>; projects?: Rows<Project>; sections?: Rows<Section>; completions?: Rows<Completion> }): State {
  const patches: Patch[] = [];
  const put = (type: Patch['type'], items: Rows<unknown> = {}, base: object = {}): void => {
    Object.entries(items).forEach(([id, fields], i) => {
      const order = type === 'completion' ? {} : { order: `a${String.fromCharCode(97 + i)}` };
      patches.push({ type, id, clock: '1', fields: { ...order, ...base, ...fields } } as Patch);
    });
  };
  put('project', { inbox: { isInbox: true, name: 'Inbox' }, P: { name: 'P' }, ...rows.projects });
  put('section', rows.sections, { projectId: 'P' });
  put('task', rows.tasks, { projectId: 'P' });
  put('completion', rows.completions);
  return applyPatches(emptyState(), patches);
}

const names = (tasks: readonly Task[]): string => tasks.map((t) => t.id).join(' ');
const outline = (nodes: readonly TaskNode[]): string =>
  nodes.map((n) => n.task.id + (n.children.length ? `(${outline(n.children)})` : '')).join(' ');
const show = (state: State, view: Partial<ViewOptions> = {}, id = 'P'): string[] =>
  tasksInProject(state, now, id, { view, toLocalDate: utcDay }).map((g) => `${g.key}: ${outline(g.nodes)}`);

describe('tasksInProject', () => {
  it('groups by section in order, with nested subtasks and empty sections', () => {
    const state = build({
      sections: { S2: { order: 'b' }, S1: { order: 'a' }, old: { archivedAt: DONE }, gone: { deleted: true } },
      tasks: {
        b: { order: 'b' }, a: { order: 'a' }, a2: { parentId: 'a', order: 'b' }, a1: { parentId: 'a', order: 'a' },
        deep: { parentId: 'a1' }, s: { sectionId: 'S2' }, hidden: { sectionId: 'old' }, orphan: { sectionId: 'gone', order: 'c' },
        elsewhere: { projectId: 'inbox' }, deleted: { deleted: true },
      },
    });
    expect(show(state)).toEqual(['none: a(a1(deep) a2) b orphan', 'S1: ', 'S2: s']);
    expect(show(state, {}, 'inbox')).toEqual(['none: elsewhere']);
    expect(show(state, {}, 'missing')).toEqual([]);
  });

  it('hides completed tasks unless asked, below open ones, and counts subtasks either way', () => {
    const state = build({ tasks: {
      a: { completedAt: DONE }, b: {}, b1: { parentId: 'b', completedAt: DONE }, b2: { parentId: 'b' },
      stray: { parentId: 'a' },
    } });
    expect(show(state)).toEqual(['none: stray b(b2)']);
    expect(show(state, { showCompleted: true })).toEqual(['none: b(b2 b1) a(stray)']);
    const b = tasksInProject(state, now, 'P')[0]!.nodes.find((n) => n.task.id === 'b')!;
    expect([b.subtasksDone, b.subtasksTotal]).toEqual([1, 2]);
  });

  it('sorts both ways with missing values last and manual order for ties', () => {
    const state = build({ tasks: {
      a: { title: 'pear', priority: 3, createdAt: '2026-01-03' },
      b: { title: 'Apple', priority: 1, due: due('2026-12-26'), deadline: '2027-01-02', createdAt: '2026-01-01' },
      c: { title: 'fig', priority: 3, due: due('2026-12-25T10:00'), deadline: '2027-01-01', createdAt: '2026-01-02' },
      d: { title: 'zoo', priority: 4, due: due('2026-12-25'), createdAt: '2026-01-04' },
    } });
    const sorted = (sortBy: ViewOptions['sortBy'], sortDir: ViewOptions['sortDir'] = 'asc'): string =>
      show(state, { sortBy, sortDir })[0]!.slice(6);
    expect(sorted('manual')).toBe('a b c d');
    expect(sorted('date')).toBe('d c b a');
    expect(sorted('date', 'desc')).toBe('b c d a');
    expect(sorted('deadline')).toBe('c b a d');
    expect(sorted('priority')).toBe('b a c d');
    expect(sorted('priority', 'desc')).toBe('d a c b');
    expect(sorted('title')).toBe('b c a d');
    expect(sorted('created')).toBe('b c a d');
  });

  it('groups by date, deadline, priority and creation day', () => {
    const state = build({ tasks: {
      a: { priority: 2, createdAt: '2026-12-01T00:00:00Z' },
      b: { due: due('2026-12-26'), createdAt: '2026-12-02T00:00:00Z' },
      c: { due: due('2026-12-25T10:00'), deadline: '2026-12-30', createdAt: '2026-12-02T09:00:00Z' },
      d: { due: due('2026-12-01') }, e: { due: due('2026-12-02') }, c1: { parentId: 'c' },
    } });
    expect(show(state, { groupBy: 'date' })).toEqual(['overdue: d e', '2026-12-25: c(c1)', '2026-12-26: b', 'none: a']);
    expect(show(state, { groupBy: 'deadline' })).toEqual(['2026-12-30: c(c1)', 'none: a b d e']);
    expect(show(state, { groupBy: 'priority' })).toEqual(['2: a', '4: b c(c1) d e']);
    expect(show(state, { groupBy: 'created' })).toEqual(['2026-12-02: b c(c1)', '2026-12-01: a', 'none: d e']);
  });

  it('filters by priority and date, keeping matches whose parent does not match', () => {
    const state = build({ tasks: {
      a: { due: due('2026-12-24') }, b: { due: due('2026-12-25T08:00') }, c: { due: due('2026-12-31') },
      d: { due: due('2027-01-01') }, e: {}, e1: { parentId: 'e', priority: 1, due: due('2026-12-25') },
    } });
    const filtered = (view: Partial<ViewOptions>): string => show(state, view)[0]!.slice(6);
    expect(filtered({ filterDue: 'overdue' })).toBe('a');
    expect(filtered({ filterDue: 'today' })).toBe('b e1');
    expect(filtered({ filterDue: 'week' })).toBe('b c e1');
    expect(filtered({ filterDue: 'none' })).toBe('e');
    expect(filtered({ filterPriority: [1, 2] })).toBe('e1');
  });

  it('filters by deadline, together with the other filters', () => {
    const state = build({ tasks: {
      a: { deadline: '2026-12-24' }, b: { deadline: '2026-12-25', due: due('2026-12-31') }, c: { deadline: '2026-12-31' },
      d: { deadline: '2027-01-01' }, e: { due: due('2026-12-25') },
    } });
    const filtered = (view: Partial<ViewOptions>): string => show(state, view)[0]!.slice(6);
    expect(filtered({ filterDeadline: 'all' })).toBe('a b c d e');
    expect(filtered({ filterDeadline: 'overdue' })).toBe('a');
    expect(filtered({ filterDeadline: 'today' })).toBe('b');
    expect(filtered({ filterDeadline: 'week' })).toBe('b c');
    expect(filtered({ filterDeadline: 'none' })).toBe('e');
    expect(filtered({ filterDeadline: 'week', filterDue: 'none' })).toBe('c');
  });

  it("uses the project's saved view", () => {
    const state = build({
      projects: { Q: { view: { ...DEFAULT_VIEW, sortBy: 'title', sortDir: 'desc' } } },
      tasks: { a: { projectId: 'Q', title: 'a' }, b: { projectId: 'Q', title: 'b' } },
    });
    expect(tasksInProject(state, now, 'Q').map((g) => outline(g.nodes))).toEqual(['b a']);
  });

  it('shows every open task exactly once, whatever the parents are', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    await fc.assert(fc.property(fc.array(fc.option(fc.constantFrom(...ids, 'gone')), { minLength: 5, maxLength: 5 }), (parents) => {
      const state = build({ tasks: Object.fromEntries(ids.map((id, i) => [id, { parentId: parents[i]! }])) });
      const flat = (nodes: readonly TaskNode[]): string[] => nodes.flatMap((n) => [n.task.id, ...flat(n.children)]);
      expect(flat(tasksInProject(state, now, 'P')[0]!.nodes).sort()).toEqual(ids);
    }));
  });
});

describe('Home', () => {
  const state = build({
    projects: { Z: { archivedAt: DONE }, C: { parentId: 'P' } },
    sections: { old: { archivedAt: DONE }, S: {} },
    tasks: {
      today4: { due: due('2026-12-25') },
      earlierToday: { due: due('2026-12-25T01:00'), order: 'a0' },
      child: { due: due('2026-12-25'), projectId: 'C', order: 'a' },
      sectioned: { due: due('2026-12-25'), sectionId: 'S', order: 'a' },
      today1: { due: due('2026-12-25'), priority: 1 },
      inbox4: { due: due('2026-12-25'), projectId: 'inbox', order: 'z' },
      missedNew: { due: due('2026-12-24T23:00'), priority: 1 },
      missedOld: { due: due('2026-12-01') },
      keepToday: { due: due('2026-12-25'), reminder: true, reminderOrder: 'c' },
      keepOverdue: { due: due('2026-11-01'), reminder: true, reminderOrder: 'b' },
      keepFuture: { due: due('2027-11-01'), reminder: true, reminderOrder: null },
      keepUndated: { reminder: true, reminderOrder: 'a' },
      keepDone: { reminder: true, completedAt: DONE },
      done: { due: due('2026-12-25'), completedAt: DONE },
      deleted: { due: due('2026-12-25'), deleted: true },
      tomorrow: { due: due('2026-12-26') },
      undated: {},
      archived: { due: due('2026-12-25'), projectId: 'Z' },
      archivedSection: { due: due('2026-12-25'), sectionId: 'old' },
    },
  });

  it('splits into today, missed and reminders', () => {
    const view = homeView(state, now);
    expect(names(view.today)).toBe('today1 inbox4 earlierToday today4 sectioned child');
    expect(names(view.missed)).toBe('missedNew missedOld');
    expect(names(view.reminders)).toBe('keepUndated keepOverdue keepToday keepFuture');
  });

  it('has a deadline in Due today on its day, and in Missed once that is over', () => {
    const s = build({ tasks: {
      overdue: { due: due('2026-12-20') }, passed: { deadline: '2026-12-18' }, passedTime: { deadline: '2026-12-24T09:00' },
      todayStill: { deadline: '2026-12-25T07:00' }, planned: { deadline: '2026-12-18', due: due('2026-12-28') },
      both: { deadline: '2026-12-18', due: due('2026-12-25') }, kept: { deadline: '2026-12-18', reminder: true }, ahead: { deadline: '2027-01-02' },
    } });
    const view = homeView(s, now);
    expect(names(view.missed)).toBe('passed overdue passedTime');
    expect(names(view.today)).toBe('todayStill both');
    expect(homeCount(s, now)).toBe(5);
    // Every open task with a deadline is somewhere on Home, or planned for another day.
    expect(names(nextDeadlines(s, now))).toBe('todayStill ahead');
  });

  it('keeps an arrangement within each priority, and what is new goes below it', () => {
    const today = due('2026-12-25');
    let s = build({ tasks: {
      a: { due: today, priority: 1 }, b: { due: today, priority: 1 }, c: { due: today, priority: 1 }, x: { due: today, priority: 2 }, y: { due: today, priority: 2 },
    } });
    const ctx: Ctx = { now, nowIso: '2026-12-25T09:00:00.000Z', clock: new ClockSource('d', () => 1e14), newId: () => 'new' };
    const run = (command: Command): string => names(homeView((s = execute(s, command, ctx).state), now).today);
    expect(run({ type: 'task.reorderHome', id: 'c', among: ['a', 'b'], position: { before: 'a' } })).toBe('c a b x y');
    expect(run({ type: 'task.reorderHome', id: 'a', among: ['c', 'b'], position: { after: 'b' } })).toBe('c b a x y');
    expect(run({ type: 'task.add', id: 'n', title: 'n', projectId: 'P', priority: 1, due: today, position: 'top' })).toBe('c b a n x y');
    expect(run({ type: 'task.update', id: 'y', fields: { priority: 1 } })).toBe('c b a n y x');
    expect(names(tasksInProject(s, now, 'P')[0]!.nodes.map((node) => node.task))).toBe('n a b c x y');
  });

  it('counts today and missed but not reminders', () => {
    expect(homeCount(state, now)).toBe(8);
  });
});

describe('nextDeadlines', () => {
  it('sorts by deadline, then priority, then place, and leaves out what has passed or is not open', () => {
    const state = build({ projects: { Z: { archivedAt: DONE } }, tasks: {
      far: { deadline: '2027-02-01' }, low: { deadline: '2026-12-30' }, high: { deadline: '2026-12-30', priority: 1 }, low2: { deadline: '2026-12-30' },
      today: { deadline: now.date }, passed: { deadline: '2026-12-24' }, kept: { deadline: '2026-12-26', reminder: true },
      dated: { due: due('2026-12-26') }, later: { due: due('2026-12-26'), deadline: '2027-01-15' },
      done: { deadline: '2026-12-26', completedAt: DONE }, gone: { deadline: '2026-12-26', deleted: true }, shelved: { deadline: '2026-12-26', projectId: 'Z' },
    } });
    expect(names(nextDeadlines(state, now))).toBe('today kept high low low2 later far');
  });

  it('puts deadlines with a time before those that last all day, and keeps a passed one until its day is over', () => {
    const state = build({ tasks: {
      day: { deadline: '2026-12-26', priority: 1 }, late: { deadline: '2026-12-26T18:00' }, early: { deadline: '2026-12-26T08:00' },
      now: { deadline: `${now.date}T00:00` }, gone: { deadline: '2026-12-24T23:59' },
    } });
    expect(names(nextDeadlines(state, now))).toBe('now early late day');
    expect(names(upcoming(state, '2026-12-26', '2026-12-26')[0]!.deadlines)).toBe('early late day');
    const by = (filterDeadline: 'today' | 'overdue'): string =>
      names(tasksInProject(state, now, 'P', { view: { filterDeadline } })[0]!.nodes.map((n) => n.task));
    expect([by('today'), by('overdue')]).toEqual(['now', 'gone']);
    expect(tasksInProject(state, now, 'P', { view: { groupBy: 'deadline' } }).map((g) => g.key)).toEqual(['overdue', now.date, '2026-12-26']);
  });
});

describe('openCounts', () => {
  it('counts open tasks per project, with zero for empty ones', () => {
    const state = build({
      projects: { E: {}, Z: { archivedAt: DONE } },
      tasks: { a: {}, b: { parentId: 'a' }, c: { completedAt: DONE }, d: { projectId: 'Z' }, lost: { projectId: 'never-seen' } },
    });
    expect(Object.fromEntries(openCounts(state))).toEqual({ inbox: 1, P: 2, E: 0 });
  });
});

describe('upcoming', () => {
  it('lists every day in range with tasks by time and deadlines apart', () => {
    const state = build({ tasks: {
      allDay: { due: due('2026-12-31') }, urgent: { due: due('2026-12-31'), priority: 1 },
      late: { due: due('2026-12-31T18:00') }, early: { due: due('2026-12-31T08:00') },
      both: { due: due('2027-01-02'), deadline: '2027-01-02' }, deadline: { deadline: '2027-01-01' },
      kept: { due: due('2026-12-31'), deadline: '2027-01-01', reminder: true },
      before: { due: due('2026-12-30') }, after: { due: due('2027-01-03') }, done: { due: due('2026-12-31'), completedAt: DONE },
    } });
    const days = upcoming(state, '2026-12-31', '2027-01-02');
    expect(days.map((d) => [d.date, names(d.tasks), names(d.deadlines)])).toEqual([
      ['2026-12-31', 'early late urgent allDay', ''],
      ['2027-01-01', '', 'deadline kept'],
      ['2027-01-02', 'both', 'both'],
    ]);
  });
});

describe('searchTasks', () => {
  const state = build({
    projects: { Z: { archivedAt: DONE } },
    tasks: {
      desc: { title: 'Errand', description: 'buy milk' }, inside: { title: 'Please buy milk' },
      words: { title: 'Milk to buy' }, start: { title: 'Buy milk' }, done: { title: 'Buy milk', completedAt: DONE },
      cafe: { title: 'Café visit' }, archived: { title: 'Buy milk', projectId: 'Z' }, deleted: { title: 'Buy milk', deleted: true },
    },
  });

  it('needs every word and ranks open title matches first', () => {
    expect(names(searchTasks(state, ' BUY milk '))).toBe('start inside words desc done');
    expect(names(searchTasks(state, 'cafe'))).toBe('cafe');
    expect(searchTasks(state, 'buy bread')).toEqual([]);
    expect(searchTasks(state, '  ')).toEqual([]);
  });
});

describe('completionsByDay', () => {
  it('merges finished tasks and logged occurrences, newest first, without duplicates', () => {
    const state = build({
      tasks: {
        a: { title: 'A', completedAt: '2026-12-24T09:00:00Z', due: due('2026-12-20') },
        removed: { completedAt: '2026-12-23T09:00:00Z', deleted: true }, open: {},
      },
      completions: {
        c1: { taskId: 'r', title: 'R', projectId: 'P', completedAt: '2026-12-24T11:00:00Z' },
        c2: { taskId: 'a', title: 'A', projectId: 'P', completedAt: '2026-12-24T09:00:00Z' },
        undone: { taskId: 'r', completedAt: '2026-12-24T12:00:00Z', deleted: true },
      },
    });
    const days = completionsByDay(state, utcDay);
    expect([...days].map(([day, list]) => [day, list.map((e) => e.taskId)])).toEqual([
      ['2026-12-24', ['r', 'a']], ['2026-12-23', ['removed']],
    ]);
    expect(days.get('2026-12-24')![1]).toEqual({
      taskId: 'a', title: 'A', projectId: 'P', dueDate: '2026-12-20', completedAt: '2026-12-24T09:00:00Z',
    });
  });

  it('uses the local day by default', () => {
    const lateEvening = new Date(2026, 11, 24, 23, 59).toISOString();
    expect(deviceLocalDate(lateEvening)).toBe('2026-12-24');
  });
});

describe('streaks', () => {
  /** One entry per finished task. */
  const history = (...days: string[]): State => build({
    completions: Object.fromEntries(days.map((d, i) => [`c${i}`, { taskId: `t${i}`, completedAt: `${d}T12:00:00Z` }])),
  });

  it('counts days in a row; an unfinished today does not break it', () => {
    const past = ['2026-12-24', '2026-12-23', '2026-12-22'];
    expect(streaks(history(...past), now, { daily: 1, weekly: 0 }, utcDay).daily)
      .toEqual({ goal: 1, done: 0, current: 3, best: 3 });
    expect(streaks(history(...past, now.date), now, { daily: 1, weekly: 0 }, utcDay).daily)
      .toMatchObject({ done: 1, current: 4, best: 4 });
  });

  it('resets after a missed day but remembers the best', () => {
    const s = history('2026-12-24', '2026-12-20', '2026-12-19', '2026-12-18');
    expect(streaks(s, now, { daily: 1, weekly: 0 }, utcDay).daily).toMatchObject({ current: 1, best: 3 });
    expect(streaks(s, now, { daily: 2, weekly: 0 }, utcDay).daily).toMatchObject({ current: 0, best: 0 });
  });

  it('counts weeks from the chosen first day', () => {
    // Monday 21st, Sunday 20th, Monday 14th, Sunday 13th.
    const s = history('2026-12-21', '2026-12-20', '2026-12-14', '2026-12-13');
    expect(streaks(s, now, { daily: 0, weekly: 2 }, utcDay).weekly)
      .toEqual({ goal: 2, done: 1, current: 1, best: 1 });
    expect(streaks(s, now, { daily: 0, weekly: 2, weekStart: 0 }, utcDay).weekly)
      .toEqual({ goal: 2, done: 2, current: 2, best: 2 });
    expect(streaks(s, now, { daily: 0, weekly: 2 }, utcDay).daily).toMatchObject({ current: 0, best: 0 });
  });
});

describe('streaks against a plain count', () => {
  it('agree for any history, goal and first day of the week, across a year boundary', async () => {
    const offsets = fc.array(fc.integer({ min: -70, max: 0 }), { maxLength: 60 });
    await fc.assert(fc.property(offsets, fc.integer({ min: 1, max: 4 }), fc.nat(6), fc.nat(6), (days, goal, weekStart, shift) => {
      const today = { date: addDays('2027-01-05', shift), time: '09:00' };
      const dates = days.map((d) => addDays(today.date, d));
      const state = build({ completions: Object.fromEntries(dates.map((d, i) => [`c${i}`, { taskId: `t${i}`, completedAt: `${d}T12:00:00Z` }])) });
      const runs = (from: string, length: number): number[] => {
        // Whether each period met the goal, the running one first.
        const met = Array.from({ length: 15 * 7 }, (_, back) => {
          const start = addDays(from, -back * length);
          return dates.filter((d) => d >= start && d < addDays(start, length)).length >= goal;
        });
        const text = met.map((m) => (m ? 'x' : '.')).join('');
        const current = /^\.?(x*)/.exec(text)![1]!.length;
        return [current, Math.max(...text.split('.').map((r) => r.length))];
      };
      let first = today.date;
      while (weekday(first) !== weekStart) first = addDays(first, -1);
      const { daily, weekly } = streaks(state, today, { daily: goal, weekly: goal, weekStart }, utcDay);
      expect([daily.current, daily.best]).toEqual(runs(today.date, 1));
      expect([weekly.current, weekly.best]).toEqual(runs(first, 7));
    }), { numRuns: 300 });
  });
});

describe('two devices syncing, with the real date rules', () => {
  function device(name: string): Ctx {
    let n = 0;
    let ms = name === 'A' ? 1000 : 1003;
    return { now, nowIso: DONE, clock: new ClockSource(name, () => (ms += 7)), newId: () => `${name}${++n}` };
  }
  const run = (state: State, commands: readonly Command[], ctx: Ctx): { state: State; patches: Patch[] } => {
    const patches: Patch[] = [];
    for (const c of commands) {
      const result = execute(state, c, ctx);
      state = result.state;
      patches.push(...result.patches);
    }
    return { state, patches };
  };
  const daily = parseDue('every day', { date: '2026-12-20', time: '09:00' })!;

  const T = fc.constantFrom('a', 'b', 'c', 'd', 'nA', 'nB');
  const P = fc.constantFrom('inbox', 'P', 'Q');
  const S = fc.constantFrom('S', 'S2');
  const commandArb: fc.Arbitrary<Command> = fc.oneof(
    fc.record({ type: fc.constant('task.move' as const), id: T, parentId: T }),
    fc.record({ type: fc.constant('task.move' as const), id: T, projectId: P }),
    fc.record({ type: fc.constant('task.move' as const), id: T, sectionId: S }),
    fc.record({ type: fc.constant('task.move' as const), id: T, position: T.map((after) => ({ after })) }),
    fc.record({ type: fc.constantFrom('task.complete' as const, 'task.reopen' as const, 'task.delete' as const), id: T }),
    fc.record({ type: fc.constant('task.setReminder' as const), id: T, reminder: fc.boolean() }),
    fc.record({ type: fc.constant('project.move' as const), id: P, parentId: fc.option(P) }),
    fc.record({ type: fc.constantFrom('project.delete' as const, 'project.archive' as const, 'project.unarchive' as const), id: P }),
    fc.record({ type: fc.constant('section.move' as const), id: S, projectId: P }),
    fc.record({ type: fc.constantFrom('section.delete' as const, 'section.archive' as const), id: S }),
  );

  it('agrees in either order and shows every task exactly once', async () => {
    const start = run(emptyState(), [
      { type: 'project.add', id: 'inbox', name: 'Inbox', isInbox: true },
      { type: 'project.add', id: 'P', name: 'P' }, { type: 'project.add', id: 'Q', name: 'Q' },
      { type: 'section.add', id: 'S', projectId: 'P', name: 'S' }, { type: 'section.add', id: 'S2', projectId: 'Q', name: 'S2' },
      { type: 'task.add', id: 'a', title: 'a', projectId: 'P', due: due('2026-12-25') },
      { type: 'task.add', id: 'b', title: 'b', parentId: 'a', due: daily },
      { type: 'task.add', id: 'c', title: 'c', sectionId: 'S', due: due('2026-12-24') },
      { type: 'task.add', id: 'd', title: 'd', projectId: 'Q', due: daily },
      { type: 'task.add', id: 'e', title: 'e', projectId: 'Q', reminder: true },
    ], device('0')).state;
    const added = (name: string): Command[] => [
      { type: 'task.add', id: `n${name}`, title: 'new', sectionId: 'S', due: due('2026-12-25') },
    ];
    const commands = fc.array(commandArb, { maxLength: 7 });
    await fc.assert(fc.property(commands, commands, (forA, forB) => {
      const a = run(start, [...added('A'), ...forA], device('A'));
      const b = run(start, [...added('B'), ...forB], device('B'));
      const state = applyPatches(a.state, b.patches);
      expect(applyPatches(b.state, a.patches)).toEqual(state);

      const flat = (nodes: readonly TaskNode[]): string[] => nodes.flatMap((n) => [n.task.id, ...flat(n.children)]);
      const shown = [...state.projects.values()].flatMap((p) =>
        tasksInProject(state, now, p.id, { view: { showCompleted: true } }).flatMap((g) => flat(g.nodes)));
      const expected: Task[] = [];
      const active: Task[] = [];
      for (const task of state.tasks.values()) {
        if (task.deleted) continue;
        const at = locate(state, task);
        const sectionArchived = at.sectionId !== null && state.sections.get(at.sectionId)!.archivedAt !== null;
        if (!sectionArchived) expected.push(task);
        if (!sectionArchived && !state.projects.get(at.projectId)!.archivedAt && !task.completedAt) active.push(task);
      }
      expect(shown.sort()).toEqual(expected.map((t) => t.id).sort());

      const home = homeView(state, now);
      const pick = (test: (t: Task, day: string) => boolean): string =>
        active.filter((t) => test(t, t.due?.date.slice(0, 10) ?? '~')).map((t) => t.id).sort().join(' ');
      expect([home.today, home.missed, home.reminders].map((l) => l.map((t) => t.id).sort().join(' '))).toEqual([
        pick((t, day) => !t.reminder && day === now.date), pick((t, day) => !t.reminder && day < now.date), pick((t) => t.reminder),
      ]);
      expect(homeCount(state, now)).toBe(home.today.length + home.missed.length);
      expect([...openCounts(state).values()].reduce((x, y) => x + y, 0)).toBe(active.length);
    }), { numRuns: 500 });
  });

  it('counts an occurrence finished on both devices once, and moves the date on once', () => {
    const start = run(build({}), [{ type: 'task.add', id: 'r', title: 'r', projectId: 'P', due: daily }], device('0')).state;
    const a = run(start, [{ type: 'task.complete', id: 'r' }], device('A'));
    const b = run(start, [{ type: 'task.complete', id: 'r' }], { ...device('B'), nowIso: '2026-12-24T18:00:00.000Z' });
    const state = applyPatches(a.state, b.patches);
    expect(state.tasks.get('r')!.due!.date).toBe('2026-12-26');
    expect(streaks(state, now, { daily: 2, weekly: 0 }, utcDay).daily).toMatchObject({ current: 0, best: 0 });
    expect(completionsByDay(state, utcDay).get('2026-12-24')).toHaveLength(1);
  });
});
