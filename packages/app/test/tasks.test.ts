import { tasksInProject } from '@todoer/core';
import type { Command, Id, State } from '@todoer/core';
import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import {
  besideCard, dropBetween, flatNodes, flatten, homeCommands, indentCommand, keepFolding, keepLeaving, moveCommands, outdentCommand, prioritySpan, reminderCommands, rootsOf, subtaskNodes, topLevel,
  withSubtrees,
} from '../src/tasks/rows.ts';
import type { Row } from '../src/tasks/rows.ts';
import { deadlinePassed, deadlineText, nextWeek } from '../src/tasks/task-dates.ts';
import { SeedBuilder, TEST_NOW } from '../tests/e2e/seed.ts';

const TODAY = TEST_NOW.date;

/** a, b > (b1, b2 > b2x), c in project p; s1 in section s. */
function sample(): SeedBuilder {
  const b = new SeedBuilder();
  b.run({ type: 'project.add', id: 'inbox', name: 'Inbox', isInbox: true });
  b.run({ type: 'project.add', id: 'p', name: 'P' });
  b.run({ type: 'section.add', id: 's', projectId: 'p', name: 'S' });
  const add = (id: Id, at: object): void => b.run({ type: 'task.add', id, title: id, ...at });
  add('a', { projectId: 'p' });
  add('b', { projectId: 'p' });
  add('b1', { parentId: 'b' });
  add('b2', { parentId: 'b' });
  add('b2x', { parentId: 'b2' });
  add('c', { projectId: 'p' });
  add('s1', { sectionId: 's' });
  return b;
}

const groupsOf = (state: State): ReturnType<typeof flatten> => flatten(tasksInProject(state, TEST_NOW, 'p'), () => true);
const outline = (state: State): string[] => groupsOf(state).map((g) => g.rows.map((r) => '-'.repeat(r.depth) + r.id).join(' '));
const root = { projectId: 'p', sectionId: null, parentId: null };

/** Unlike in seed data, a drop may leave everything where it is. */
function attempt(b: SeedBuilder, command: Command): void {
  try {
    b.run(command);
  } catch (error) {
    if (!String(error).includes('did nothing')) throw error;
  }
}

/** Drags tasks to the gap at `index` of a group, counted without them. */
function drag(b: SeedBuilder, ids: Id[], group: number, index: number, depth: number): string[] {
  const groups = groupsOf(b.state);
  const all = groups.flatMap((g) => g.rows);
  const moving = withSubtrees(all, new Set(ids));
  const rows = groups[group]!.rows.filter((r) => !moving.has(r.id));
  const at = group === 0 ? root : { projectId: 'p', sectionId: 's', parentId: null };
  attempt(b, moveCommands(rootsOf(all, new Set(ids)).map((r) => r.id), dropBetween(rows, index, depth, at)));
  return outline(b.state);
}

describe('rows', () => {
  test('flatten hides what is folded and counts it anyway', () => {
    const b = sample();
    expect(outline(b.state)).toEqual(['a b -b1 -b2 --b2x c', 's1']);
    b.run({ type: 'task.update', id: 'b', fields: { collapsed: true } });
    const [first] = groupsOf(b.state);
    expect(first!.rows.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(first!.count).toBe(6);
    expect(first!.rows[1]).toMatchObject({ hasChildren: true, done: 0, total: 2 });
  });

  test('subtasks of one task, finished ones last', () => {
    const b = sample();
    b.run({ type: 'task.complete', id: 'b1' });
    expect(subtaskNodes(b.state, 'b').map((n) => n.task.id)).toEqual(['b2', 'b1']);
    expect(subtaskNodes(b.state, 'b')[0]!.children.map((n) => n.task.id)).toEqual(['b2x']);
  });

  test('topLevel leaves out tasks below another chosen one', () => {
    const { state } = sample();
    const pick = (ids: Id[]): Id[] => topLevel(state, ids.map((id) => state.tasks.get(id)!)).map((t) => t.id);
    expect(pick(['b2x', 'b', 'a'])).toEqual(['b', 'a']);
  });
});

describe('dropping', () => {
  test('reorders and nests by the horizontal position', () => {
    expect(drag(sample(), ['c'], 0, 0, 0)).toEqual(['c a b -b1 -b2 --b2x', 's1']);
    expect(drag(sample(), ['c'], 0, 1, 0)).toEqual(['a c b -b1 -b2 --b2x', 's1']);
    expect(drag(sample(), ['c'], 0, 1, 1)).toEqual(['a -c b -b1 -b2 --b2x', 's1']);
    expect(drag(sample(), ['c'], 0, 5, 0)[0]).toBe('a b -b1 -b2 --b2x c');
    expect(drag(sample(), ['c'], 0, 5, 1)[0]).toBe('a b -b1 -b2 --b2x -c');
    expect(drag(sample(), ['c'], 0, 5, 2)[0]).toBe('a b -b1 -b2 --b2x --c');
    expect(drag(sample(), ['c'], 0, 5, 9)[0]).toBe('a b -b1 -b2 --b2x ---c');
  });

  test('stays inside a parent whose other subtasks follow', () => {
    expect(drag(sample(), ['c'], 0, 3, 0)[0]).toBe('a b -b1 -c -b2 --b2x');
    expect(drag(sample(), ['c'], 0, 2, 0)[0]).toBe('a b -c -b1 -b2 --b2x');
  });

  test('takes subtasks along, into other groups too', () => {
    expect(drag(sample(), ['b'], 1, 1, 0)).toEqual(['a c', 's1 b -b1 -b2 --b2x']);
    expect(drag(sample(), ['b2'], 1, 0, 0)).toEqual(['a b -b1 c', 'b2 -b2x s1']);
    const b = sample();
    b.run({ type: 'task.delete', id: 's1' });
    expect(drag(b, ['a'], 1, 0, 0)).toEqual(['b -b1 -b2 --b2x c', 'a']);
  });

  test('several tasks keep their order', () => {
    expect(drag(sample(), ['c', 'a'], 1, 0, 0)).toEqual(['b -b1 -b2 --b2x', 'a c s1']);
  });

  test('a folded task takes the drop and opens', () => {
    const b = sample();
    b.run({ type: 'task.update', id: 'b', fields: { collapsed: true } });
    expect(drag(b, ['c'], 0, 2, 1)[0]).toBe('a b -b1 -b2 --b2x -c');
  });

  test('nothing goes inside a finished task', () => {
    const b = sample();
    b.run({ type: 'task.complete', id: 'a' });
    const groups = flatten(tasksInProject(b.state, TEST_NOW, 'p', { view: { showCompleted: true } }), () => true);
    const { rows } = groups[0]!;
    expect(rows.at(-1)!.id).toBe('a');
    const drop = dropBetween(rows.filter((r) => r.id !== 'c'), 5, 3, root);
    expect(drop).toEqual({ depth: 0, target: { position: { after: 'b' } } });
  });

  test('a row that a filter lifted out of its parent is no neighbour to drop next to', () => {
    // b1 is shown at the top level, because its parent b does not match the filter.
    const row = (id: Id): Row => ({ id, task: sample().state.tasks.get(id)!, depth: 0, hasChildren: false, folded: false, done: 0, total: 0 });
    expect(dropBetween([row('a'), row('b1')], 2, 0, root)).toEqual({ depth: 0, target: { position: { after: 'a' } } });
    expect(dropBetween([row('b1')], 1, 0, root)).toEqual({ depth: 0, target: { ...root, position: 'top' } });
  });

  test('any drop gives exactly the order and level shown while dragging', () => fc.assert(fc.property(
    fc.constantFrom('a', 'b', 'b1', 'b2', 'b2x', 'c'), fc.nat(6), fc.nat(4),
    (id, gap, depth) => {
      const b = sample();
      const { rows } = groupsOf(b.state)[0]!;
      const moving = withSubtrees(rows, new Set([id]));
      const still = rows.filter((r) => !moving.has(r.id));
      const index = Math.min(gap, still.length);
      const drop = dropBetween(still, index, depth, root);
      const shift = drop.depth - rows.find((r) => r.id === id)!.depth;
      const moved = rows.filter((r) => moving.has(r.id)).map((r) => ({ ...r, depth: r.depth + shift }));
      const expected = [...still.slice(0, index), ...moved, ...still.slice(index)].map((r) => '-'.repeat(r.depth) + r.id).join(' ');
      attempt(b, moveCommands([id], drop));
      expect(outline(b.state)[0]).toBe(expected);
    },
  )));

  test('reminders only change their own order', () => {
    const row = (id: Id): Row => ({ id, task: sample().state.tasks.get('a')!, depth: 0, hasChildren: false, folded: false, done: 0, total: 0 });
    expect(reminderCommands(['x'], [row('y'), row('z')], 1)).toEqual({
      type: 'batch', commands: [{ type: 'task.reorderReminder', id: 'x', position: { before: 'z' } }],
    });
    expect(reminderCommands(['x', 'w'], [row('y')], 1)).toMatchObject({ commands: [{ position: { after: 'y' } }, { position: { after: 'x' } }] });
    expect(reminderCommands(['x'], [], 0)).toBeNull();
  });
});

describe('dropping on Home', () => {
  const row = (id: Id, priority: 1 | 2, depth = 0): Row =>
    ({ id, task: { ...sample().state.tasks.get('a')!, id, priority }, depth, hasChildren: false, folded: false, done: 0, total: 0 });
  // A subtask's own priority does not count.
  const rows = [row('a', 1), row('b', 1), row('b1', 2, 1), row('x', 2)];

  test('only between tasks of the same priority', () => {
    expect(prioritySpan(rows, 1)).toEqual([0, 3]);
    expect(prioritySpan(rows, 2)).toEqual([3, 4]);
    expect(prioritySpan(rows.slice(0, 3), 2)).toBeNull();
  });

  test('several at once keep their order', () => {
    expect(homeCommands(['c', 'd'], 1, rows, 1)).toEqual({ type: 'batch', commands: [
      { type: 'task.reorderHome', id: 'c', among: ['a', 'b'], position: { before: 'b' } },
      { type: 'task.reorderHome', id: 'd', among: ['a', 'c', 'b'], position: { after: 'c' } },
    ] });
    expect(homeCommands(['c'], 1, rows, 3)).toMatchObject({ commands: [{ position: { after: 'b' } }] });
  });
});

describe('indent and outdent', () => {
  const press = (b: SeedBuilder, make: typeof indentCommand, ids: Id[]): string => {
    const command: Command | null = make(groupsOf(b.state)[0]!.rows, new Set(ids));
    if (command) b.run(command);
    return outline(b.state)[0]!;
  };

  test('one level at a time', () => {
    const b = sample();
    expect(press(b, indentCommand, ['c'])).toBe('a b -b1 -b2 --b2x -c');
    expect(press(b, indentCommand, ['c'])).toBe('a b -b1 -b2 --b2x --c');
    expect(press(b, outdentCommand, ['c'])).toBe('a b -b1 -b2 --b2x -c');
    expect(press(b, outdentCommand, ['c'])).toBe('a b -b1 -b2 --b2x c');
    expect(press(b, outdentCommand, ['c'])).toBe('a b -b1 -b2 --b2x c');
    expect(press(b, indentCommand, ['a'])).toBe('a b -b1 -b2 --b2x c');
  });

  test('several at once', () => {
    expect(press(sample(), indentCommand, ['b', 'c'])).toBe('a -b --b1 --b2 ---b2x -c');
    expect(press(sample(), outdentCommand, ['b1', 'b2'])).toBe('a b b1 b2 -b2x c');
  });

  test('stops at the task whose subtasks are listed', () => {
    const { state } = sample();
    const [group] = flatten([{ key: 'none', section: null, nodes: subtaskNodes(state, 'b') }], () => true);
    expect(outdentCommand(group!.rows, new Set(['b1']), 'b')).toBeNull();
    expect(outdentCommand(group!.rows, new Set(['b2x']), 'b')).not.toBeNull();
  });
});

test('a card is never dropped into another card', () => {
  const { rows } = groupsOf(sample().state)[0]!;
  const beside = (index: number, start: boolean): number => besideCard(rows, index, () => start);
  // a, b > (b1, b2 > b2x), c
  expect([0, 1, 5, 6].map((i) => beside(i, true))).toEqual([0, 1, 5, 6]);
  expect([2, 3, 4].map((i) => [beside(i, true), beside(i, false)])).toEqual([[1, 5], [1, 5], [1, 5]]);
});

test('subtasks stay while they slide away, and are marked while they slide in', () => {
  const b = sample();
  const open = groupsOf(b.state);
  b.run({ type: 'task.update', id: 'b', fields: { collapsed: true } });
  const folded = groupsOf(b.state);
  const show = (groups: ReturnType<typeof keepFolding>): string[] =>
    groups[0]!.rows.map((r) => (r.leaving ? `(${r.id})` : r.entering ? `+${r.id}` : r.id));
  const out = keepFolding(open, folded, new Map([['b', 'out']]));
  expect(show(out)).toEqual(['a', 'b', '(b1)', '(b2)', '(b2x)', 'c']);
  // Also when drawn again meanwhile, and not longer than that.
  expect(show(keepFolding(out, folded, new Map([['b', 'out']])))).toEqual(show(out));
  expect(show(keepFolding(out, folded, new Map()))).toEqual(['a', 'b', 'c']);
  expect(show(keepFolding(out, open, new Map([['b', 'in']])))).toEqual(['a', 'b', '+b1', '+b2', '+b2x', 'c']);
});

test('lists across projects show open subtasks on request, and no task twice', () => {
  const b = sample();
  const list = (ids: Id[], open: Id[]): string => {
    const folded = (task: { id: Id }): boolean => !open.includes(task.id);
    const nodes = flatNodes(b.state, ids.map((id) => b.state.tasks.get(id)!), folded);
    return flatten([{ key: 'none', section: null, nodes }], () => true, folded)[0]!.rows
      .map((r) => `${'-'.repeat(r.depth)}${r.id}${r.hasChildren ? (r.folded ? '>' : 'v') : ''}`).join(' ');
  };
  expect(list(['b2x', 'b', 'a'], [])).toBe('b2x b> a');
  // b2x shows below b2 only once that is unfolded too.
  expect(list(['b2x', 'b', 'a'], ['b'])).toBe('b2x bv -b1 -b2> a');
  expect(list(['b2x', 'b', 'a'], ['b', 'b2'])).toBe('bv -b1 -b2v --b2x a');
  b.run({ type: 'task.complete', id: 'b1' });
  expect(list(['b'], ['b'])).toBe('bv -b2>');
  expect(flatNodes(b.state, [b.state.tasks.get('b')!], () => true)[0]).toMatchObject({ subtasksDone: 1, subtasksTotal: 2 });
});

test('completed rows stay at their place while they fade out', () => {
  const b = sample();
  const before = groupsOf(b.state);
  b.run({ type: 'task.complete', id: 'b' });
  const drawn = keepLeaving(before, groupsOf(b.state), new Set(['b']));
  expect(drawn[0]!.rows.map((r) => (r.leaving ? `(${r.id})` : r.id))).toEqual(['a', '(b)', '(b1)', '(b2)', '(b2x)', 'c']);
  // A row that went for another reason goes at once.
  expect(keepLeaving(before, groupsOf(b.state), new Set(['x']))[0]!.rows.map((r) => r.id)).toEqual(['a', 'c']);
  // One that is back after Undo is not drawn twice.
  expect(keepLeaving(before, before, new Set(['b']))[0]!.rows).toHaveLength(6);
});

test('deadlines and the coming Monday', () => {
  expect(['2026-03-11', '2026-03-12', '2026-03-17', '2026-03-10', '2026-03-05', '2026-06-01', '2027-01-02'].map((d) => deadlineText(d, TODAY)))
    .toEqual(['Today', 'Tomorrow', 'In 6 days', 'Yesterday', '6 days ago', 'Jun 1', 'Jan 2 2027']);
  expect(['2026-03-11T15:00', '2026-03-17T09:30', '2026-03-05T15:00', '2026-06-01T15:00'].map((d) => deadlineText(d, TODAY)))
    .toEqual(['Today 3:00 PM', 'In 6 days, 9:30 AM', '6 days ago, 3:00 PM', 'Jun 1 3:00 PM']);
  const passed = (deadline: string, time: string): boolean => deadlinePassed(deadline, { date: TODAY, time });
  expect([passed(TODAY, '23:59'), passed(`${TODAY}T15:00`, '15:00'), passed(`${TODAY}T15:00`, '15:01'), passed('2026-03-10', '00:00'), passed('2026-03-12T01:00', '23:00')])
    .toEqual([false, false, true, true, false]);
  expect(['2026-03-11', '2026-03-15', '2026-03-16'].map(nextWeek)).toEqual(['2026-03-16', '2026-03-16', '2026-03-23']);
});

