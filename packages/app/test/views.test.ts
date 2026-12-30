import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { addDays, applyPatches, DEFAULT_VIEW, emptyState, parseDue, weekday } from '@todoer/core';
import type { TaskGroup, ViewOptions } from '@todoer/core';
import { applyPicked } from '../src/quickadd/when.ts';
import { addMonths, allDay, dayHeading, shortDate, startOfWeek, step, timeLabel } from '../src/screens/calendar/dates.ts';
import { calendarDays } from '../src/screens/calendar/entries.ts';
import { moveCommand } from '../src/screens/calendar/DayDrag.tsx';
import { lanes } from '../src/screens/calendar/lanes.ts';
import { activity, WEEKS } from '../src/screens/activity.ts';
import { addTo, groupTitle, isChanged, RESET } from '../src/screens/view-options.ts';
import { sampleSeed, SeedBuilder, TEST_NOW } from '../tests/e2e/seed.ts';

const TODAY = TEST_NOW.date;
const day = fc.integer({ min: -20_000, max: 40_000 }).map((n) => addDays('2026-01-01', n));

describe('months and weeks', () => {
  test('weeks begin on the chosen day', () => fc.assert(fc.property(day, fc.constantFrom(0, 1, 6), (date, start) => {
    const first = startOfWeek(date, start);
    expect(weekday(first)).toBe(start);
    expect(first <= date && date <= addDays(first, 6)).toBe(true);
  })));

  test('month steps cross years and undo each other', () => fc.assert(fc.property(day, fc.integer({ min: -30, max: 30 }), (date, n) => {
    expect(addMonths(addMonths(date, n), -n)).toBe(`${date.slice(0, 7)}-01`);
  })));

  test('steps', () => {
    expect(addMonths('2026-12-31', 1)).toBe('2027-01-01');
    expect(addMonths('2026-01-31', -1)).toBe('2025-12-01');
    expect(step('month', TODAY, 1, TODAY)).toBe('2026-04-01');
    expect(step('month', '2026-04-01', -1, TODAY)).toBe(TODAY);
    expect(step('week', TODAY, -1, TODAY)).toBe('2026-03-04');
  });
});

describe('activity', () => {
  test('has each of the last 365 days once, in the column of its week', () => fc.assert(fc.property(day, fc.constantFrom(0, 1, 6), (today, start) => {
    const { days, months } = activity(new Map(), today, start);
    expect(days.map((d) => d.date)).toEqual(Array.from({ length: 365 }, (_, i) => addDays(today, i - 364)));
    expect(new Set(days.map((d) => `${d.week} ${d.row}`)).size).toBe(365);
    for (const d of days) expect(weekday(d.date)).toBe((start + d.row) % 7);
    expect([days[0]!.week, days.at(-1)!.week]).toEqual([0, WEEKS - 1]);
    // Month names never touch.
    for (const [i, m] of months.entries()) if (i > 0) expect(m.week - months[i - 1]!.week).toBeGreaterThan(2);
  })));

  test('counts only the last year and shades by a busy day', () => {
    const levels = (...counts: number[]) => {
      const { days, total } = activity(new Map(counts.map((n, i) => [addDays(TODAY, -i), n])), TODAY, 0);
      return { total, levels: days.slice(-counts.length).reverse().map((d) => d.level) };
    };
    expect(levels(0, 1, 2, 3, 4)).toEqual({ total: 10, levels: [0, 1, 2, 3, 4] });
    expect(levels(1, 1)).toEqual({ total: 2, levels: [1, 1] });
    // One day of 100 does not make the others pale.
    expect(levels(...Array<number>(18).fill(8), 2, 100).levels).toEqual([...Array<number>(18).fill(4), 1, 4]);
    expect(activity(new Map([[addDays(TODAY, -364), 1], [addDays(TODAY, -365), 5]]), TODAY, 0).total).toBe(1);
  });
});

test('labels', () => {
  expect(timeLabel('2026-03-11T00:05')).toBe('12:05 AM');
  expect(timeLabel('2026-03-11T12:00')).toBe('12 PM');
  expect(timeLabel(TODAY)).toBeNull();
  expect(dayHeading(TODAY, TODAY)).toBe('Mar 11 · Today · Wednesday');
  expect(dayHeading('2027-03-11', TODAY)).toBe('Mar 11, 2027 · Thursday');
  expect(shortDate('2026-12-31', TODAY)).toBe('Dec 31');
});

test('one date for several tasks keeps their times and repeat rules', () => {
  const daily = parseDue('every day at 9am', TEST_NOW)!;
  const picked = allDay('2026-03-20');
  expect(applyPicked(daily, picked)).toEqual({ ...daily, date: '2026-03-20T09:00' });
  expect(applyPicked(null, picked)).toEqual(picked);
  expect(applyPicked(daily, null)).toBeNull();
  const timed = parseDue('mar 20 at 3pm', TEST_NOW)!;
  expect(applyPicked(daily, timed)).toEqual({ ...daily, date: '2026-03-20T15:00' });
  expect(applyPicked(allDay(TODAY), timed)).toEqual(timed);
  expect(applyPicked(allDay(TODAY), daily)).toEqual(daily);
});

describe('calendar entries', () => {
  const { state } = sampleSeed();
  const ids = (projectId?: string) => (date: string): string[] =>
    calendarDays(state, TEST_NOW, date, date, projectId)[0]!.entries.map((e) => `${e.kind} ${e.task.id}`);

  test('timed first, deadlines on top, and every project in Upcoming', () => {
    expect(ids()('2026-03-13')).toEqual(['deadline expenses', 'due timesheet', 'due chapter4']);
    expect(ids()('2026-03-12').slice(0, 2)).toEqual(['due standup', 'due oneonone']);
    expect(ids('work')('2026-03-13')).toEqual(['deadline expenses', 'due timesheet']);
  });

  test('a project agrees with Upcoming when nothing is filtered', () => {
    const range = [addDays(TODAY, -40), addDays(TODAY, 60)] as const;
    const all = calendarDays(state, TEST_NOW, ...range);
    for (const projectId of ['work', 'website', 'home', 'trip']) {
      const own = calendarDays(state, TEST_NOW, ...range, projectId);
      own.forEach((d, i) => expect(d.entries.map((e) => e.task.id).sort())
        .toEqual(all[i]!.entries.filter((e) => e.task.projectId === projectId).map((e) => e.task.id).sort()));
    }
  });

  test('a deadline with a time shows on its day and keeps the time when dragged to another', () => {
    const b = new SeedBuilder();
    b.run({ type: 'project.add', id: 'p', name: 'P' });
    b.run({ type: 'task.add', id: 'day', title: 'Day', projectId: 'p', deadline: TODAY });
    b.run({ type: 'task.add', id: 'timed', title: 'Timed', projectId: 'p', deadline: `${TODAY}T15:00` });
    b.run({ type: 'task.add', id: 'both', title: 'Both', projectId: 'p', due: allDay(TODAY), deadline: `${TODAY}T15:00` });
    for (const project of ['p', undefined]) {
      expect(calendarDays(b.state, TEST_NOW, TODAY, TODAY, project)[0]!.entries.map((e) => [e.task.id, e.kind, e.deadlineToo]))
        .toEqual([['timed', 'deadline', false], ['day', 'deadline', false], ['both', 'due', true]]);
    }
    const timed = b.state.tasks.get('timed')!;
    expect(moveCommand(timed, 'deadline', TODAY)).toBeNull();
    expect(moveCommand(timed, 'deadline', '2026-03-20')).toMatchObject({ fields: { deadline: '2026-03-20T15:00' } });
  });

  test('a task due on its deadline is one entry; filters and finished tasks follow the project', () => {
    const b = new SeedBuilder();
    b.run({ type: 'project.add', id: 'p', name: 'P' });
    b.run({ type: 'task.add', id: 'both', title: 'Both', projectId: 'p', due: allDay(TODAY), deadline: TODAY, priority: 1 });
    b.run({ type: 'task.add', id: 'done', title: 'Done', projectId: 'p', due: allDay(TODAY) });
    b.run({ type: 'task.complete', id: 'done' });
    const shown = (): unknown[] => calendarDays(b.state, TEST_NOW, TODAY, TODAY, 'p')[0]!.entries.map((e) => [e.task.id, e.deadlineToo]);
    expect(shown()).toEqual([['both', true]]);
    b.run({ type: 'project.update', id: 'p', fields: { view: { showCompleted: true } } });
    expect(shown()).toEqual([['both', true], ['done', false]]);
    b.run({ type: 'project.update', id: 'p', fields: { view: { filterPriority: [4] } } });
    expect(shown()).toEqual([['done', false]]);
  });
});

describe('groups of the Display menu', () => {
  const view = (change: Partial<ViewOptions>): ViewOptions => ({ ...DEFAULT_VIEW, ...change });
  const group = (key: string): TaskGroup => ({ key, section: null, nodes: [] });

  test('headings', () => {
    expect(groupTitle(view({}), group('none'), TODAY)).toBeNull();
    expect(groupTitle(view({ groupBy: 'priority' }), group('2'), TODAY)).toBe('Priority 2');
    expect(groupTitle(view({ groupBy: 'date' }), group('overdue'), TODAY)).toBe('Overdue');
    expect(groupTitle(view({ groupBy: 'deadline' }), group('none'), TODAY)).toBe('No deadline');
  });

  test('a new task lands in the group it was added to, or cannot be added there', () => {
    expect(addTo('p', view({ groupBy: 'date' }), group('2026-03-20'), TODAY)).toEqual({ projectId: 'p', due: allDay('2026-03-20') });
    expect(addTo('p', view({ groupBy: 'date' }), group('overdue'), TODAY)).toBeNull();
    expect(addTo('p', view({ groupBy: 'priority' }), group('1'), TODAY)).toEqual({ projectId: 'p', priority: 1 });
    expect(addTo('p', view({}), group('none'), TODAY)).toEqual({ projectId: 'p', sectionId: null });
  });

  test('reset clears everything but the layout', () => {
    const changed = view({ layout: 'board', groupBy: 'date', sortBy: 'title', filterDue: 'week', showCompleted: true });
    expect(isChanged(changed)).toBe(true);
    expect(isChanged(view({ filterDeadline: 'none' }))).toBe(true);
    const after = { ...changed, filterDeadline: 'week' as const, ...RESET };
    expect([isChanged(after), after.layout]).toEqual([false, 'board']);
  });
});

describe('the week by the hour', () => {
  const show = (...starts: number[]): string => lanes(starts, 30).map(({ lane, of }) => `${lane}/${of}`).join(' ');

  test('tasks close in time stand beside each other', () => {
    expect(show(0, 30, 60)).toBe('0/1 0/1 0/1');
    expect(show(0, 0, 15, 30, 100)).toBe('0/3 1/3 2/3 0/3 0/1');
    expect(show()).toBe('');
  });

  test('none covers another', () => fc.assert(fc.property(fc.array(fc.integer({ min: 0, max: 95 }), { maxLength: 30 }), (quarters) => {
    const starts = quarters.map((q) => q * 15).sort((a, b) => a - b);
    const places = lanes(starts, 30);
    for (const [i, a] of places.entries()) {
      expect(a.lane).toBeLessThan(a.of);
      for (const [j, b] of places.entries()) {
        if (j <= i || starts[j]! >= starts[i]! + 30) continue;
        expect(b.lane).not.toBe(a.lane);
        expect(b.of).toBe(a.of);
      }
    }
  })));

  test('a drop sets the time, and on the whole day takes it away', () => {
    const b = new SeedBuilder();
    b.run({ type: 'project.add', id: 'p', name: 'P' });
    b.run({ type: 'task.add', id: 'a', title: 'A', projectId: 'p', due: allDay(TODAY), deadline: '2026-03-20' });
    b.run({ type: 'task.add', id: 'r', title: 'R', projectId: 'p', due: parseDue('every day at 9am', { date: TODAY, time: '08:00' }) });
    const tasks = applyPatches(emptyState(), b.seed.patches).tasks;
    const [a, r] = [tasks.get('a')!, tasks.get('r')!];
    expect(moveCommand(a, 'due', TODAY, '15:30')).toMatchObject({ fields: { due: { date: `${TODAY}T15:30` }, alerts: [{ minutesBefore: 30 }] } });
    expect(moveCommand(a, 'due', TODAY, null)).toBeNull();
    expect(moveCommand(a, 'deadline', '2026-03-21', '17:00')).toMatchObject({ fields: { deadline: '2026-03-21T17:00' } });
    // Only this occurrence moves, the rule stays.
    expect(moveCommand(r, 'due', TODAY, '10:15')).toMatchObject({ fields: { due: { date: `${TODAY}T10:15`, string: r.due!.string, recurring: true } } });
    expect(moveCommand(r, 'due', TODAY, '09:00')).toBeNull();
    expect(moveCommand(r, 'due', TODAY, null)).toMatchObject({ fields: { due: { date: TODAY, recurring: true } } });
  });
});
