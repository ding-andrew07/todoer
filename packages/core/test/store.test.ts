import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import type { Due, Patch, Project, Section, State, Task } from '../src/types.ts';
import {
  ClockSource, DEFAULT_VIEW, applyPatches, compareOrder, emptyState, execute, liveParent, locate, restamp, sortReminders,
  clearReminderDates, deletedItems, isBlankName, movedAway, undoPatches,
} from '../src/store.ts';
import type { Command, Ctx, Result } from '../src/store.ts';

// Date rules have their own tests; here a repeating task just moves on one fixed step.
vi.mock('../src/dates.ts', () => ({
  nextDue: (due: Due) => (due.string === 'ended' ? null : { ...due, date: `${due.date}+` }),
}));

function makeCtx(device = 'dev', ms = 1000): Ctx {
  let n = 0;
  return {
    now: { date: '2026-12-25', time: '09:00' },
    nowIso: '2026-12-25T08:00:00.000Z',
    clock: new ClockSource(device, () => ms),
    newId: () => `${device}-${++n}`,
  };
}

const REPEAT: Due = { date: '2026-12-20', string: 'every day', recurring: true };

/** Runs commands one by one and keeps the last result. */
class Sandbox {
  ctx = makeCtx();
  state = emptyState();
  last: Result = { state: this.state, patches: [], undo: [] };

  constructor(...commands: Command[]) {
    this.do(
      { type: 'project.add', id: 'inbox', name: 'Inbox', isInbox: true },
      { type: 'project.add', id: 'P', name: 'P' },
      { type: 'section.add', id: 'S1', projectId: 'P', name: 'One' },
      { type: 'section.add', id: 'S2', projectId: 'P', name: 'Two' },
      ...commands,
    );
  }

  do(...commands: Command[]): this {
    for (const c of commands) {
      this.last = execute(this.state, c, this.ctx);
      this.state = this.last.state;
    }
    return this;
  }

  undo(): this {
    this.state = applyPatches(this.state, this.last.undo);
    return this;
  }

  task(id: string): Task {
    return this.state.tasks.get(id)!;
  }

  /** Ids of open and done tasks in one place, in order. */
  list(projectId: string, sectionId: string | null = null, parentId: string | null = null): string {
    return [...this.state.tasks.values()]
      .filter((t) => !t.deleted && t.projectId === projectId && t.sectionId === sectionId && t.parentId === parentId)
      .sort(compareOrder).map((t) => t.id).join(' ');
  }
}

const add = (id: string, more: Partial<Extract<Command, { type: 'task.add' }>> = {}): Command =>
  ({ type: 'task.add', id, title: id, projectId: 'P', ...more });

function visible(state: State): unknown {
  const live = (m: ReadonlyMap<string, { id: string; deleted: boolean }>): unknown[] =>
    [...m.values()].filter((e) => !e.deleted).sort((a, b) => (a.id < b.id ? -1 : 1));
  return [live(state.tasks), live(state.projects), live(state.sections), live(state.completions), live(state.contacts)];
}

function everything(state: State): unknown {
  const entries = (m: ReadonlyMap<string, unknown>): unknown[] => [...m].sort(([a], [b]) => (a < b ? -1 : 1));
  return [state.tasks, state.projects, state.sections, state.completions, state.contacts, state.clocks].map(entries);
}

// ---------- Generators ----------

const clockArb = fc.tuple(fc.nat(3), fc.nat(1), fc.constantFrom('a', 'b'))
  .map(([ms, n, dev]) => `${String(ms).padStart(15, '0')}-${String(n).padStart(5, '0')}-${dev}`);

const patchArb: fc.Arbitrary<Patch> = fc.oneof(
  fc.record({
    type: fc.constant('task' as const),
    id: fc.constantFrom('t1', 't2'),
    clock: clockArb,
    fields: fc.record({
      title: fc.constantFrom('x', 'y', 'z'),
      deleted: fc.boolean(),
      parentId: fc.constantFrom('t1', 't2', null),
      due: fc.constantFrom<Due | null>(null, REPEAT, { recurring: true, string: 'every day', date: '2026-12-20' }),
    }, { requiredKeys: [] }),
  }),
  fc.record({
    type: fc.constant('project' as const),
    id: fc.constantFrom('p1', 'p2'),
    clock: clockArb,
    fields: fc.record({ name: fc.constantFrom('m', 'n'), favorite: fc.boolean() }, { requiredKeys: [] }),
  }),
);

const ids = { task: ['a', 'b', 'c', 'd', 'e', 'f'], project: ['inbox', 'P', 'Q', 'R'], section: ['S1', 'S2', 'S3'] };
const taskId = fc.constantFrom(...ids.task);
const projectId = fc.constantFrom(...ids.project);
const sectionId = fc.constantFrom(...ids.section);
const position = (id: fc.Arbitrary<string>) => fc.oneof(
  fc.constantFrom('top' as const, 'bottom' as const),
  id.map((before) => ({ before })),
  id.map((after) => ({ after })),
);
const dueArb = fc.constantFrom<Due | null>(null, REPEAT, { ...REPEAT, string: 'ended' });
const target = fc.record({
  projectId, sectionId: fc.option(sectionId), parentId: fc.option(taskId), position: position(taskId),
}, { requiredKeys: [] });

const simpleCommand: fc.Arbitrary<Command> = fc.oneof(
  fc.tuple(taskId, target, dueArb, fc.boolean()).map(([id, at, due, reminder]): Command =>
    ({ type: 'task.add', id, title: id, due, reminder, ...at })),
  fc.tuple(taskId, target).map(([id, at]): Command => ({ type: 'task.move', id, ...at })),
  fc.tuple(taskId, fc.constantFrom('v', 'w'), dueArb).map(([id, title, due]): Command =>
    ({ type: 'task.update', id, fields: { title, due } })),
  fc.tuple(taskId, fc.constantFrom('task.complete', 'task.complete', 'task.reopen', 'task.delete', 'task.duplicate'))
    .map(([id, type]) => ({ type, id }) as Command),
  fc.tuple(taskId, fc.boolean()).map(([id, reminder]): Command => ({ type: 'task.setReminder', id, reminder })),
  fc.tuple(taskId, position(taskId)).map(([id, p]): Command => ({ type: 'task.reorderReminder', id, position: p })),
  fc.tuple(taskId, position(taskId)).map(([id, p]): Command => ({ type: 'task.reorderHome', id, among: ids.task, position: p })),
  fc.tuple(projectId, fc.option(projectId), position(projectId)).chain(([id, parentId, p]) => fc.constantFrom<Command>(
    { type: 'project.add', id, name: id, parentId, position: p },
    { type: 'project.move', id, parentId, position: p },
    { type: 'project.update', id, fields: { name: 'renamed', view: { layout: 'board' } } },
  )),
  fc.tuple(projectId, fc.constantFrom('project.archive', 'project.unarchive', 'project.delete'))
    .map(([id, type]) => ({ type, id }) as Command),
  fc.tuple(sectionId, projectId, position(sectionId)).chain(([id, pid, p]) => fc.constantFrom<Command>(
    { type: 'section.add', id, projectId: pid, name: id, position: p },
    { type: 'section.move', id, projectId: pid, position: p },
    { type: 'section.move', id, position: p },
    { type: 'section.update', id, fields: { collapsed: true } },
    { type: 'section.update', id, fields: { people: true } },
  )),
  fc.tuple(fc.constantFrom('c1', 'c2'), taskId).chain(([id, personId]) => fc.constantFrom<Command>(
    { type: 'contact.add', id, personId, date: '2026-12-20', kind: 'met', note: 'n' },
    { type: 'contact.update', id, fields: { date: '2026-12-21', note: personId } },
    { type: 'contact.delete', id },
  )),
  fc.tuple(sectionId, fc.constantFrom('section.duplicate', 'section.archive', 'section.unarchive', 'section.delete'))
    .map(([id, type]) => ({ type, id }) as Command),
);
const commandArb: fc.Arbitrary<Command> = fc.oneof(
  { weight: 9, arbitrary: simpleCommand },
  { weight: 1, arbitrary: fc.array(simpleCommand, { maxLength: 4 }).map((commands): Command => ({ type: 'batch', commands })) },
);

// ---------- Tests ----------

describe('applyPatches', () => {
  it('converges for shuffled and duplicated patches, in any grouping', async () => {
    const cases = fc.array(patchArb, { maxLength: 25 }).chain((patches) => fc.record({
      patches: fc.constant(patches),
      shuffled: fc.tuple(
        fc.shuffledSubarray(patches, { minLength: patches.length }), fc.subarray(patches),
      ).map(([all, again]) => [...all, ...again]),
      cut: fc.nat(30),
    }));
    await fc.assert(fc.property(cases, ({ patches, shuffled, cut }) => {
      const once = applyPatches(emptyState(), patches);
      const twice = applyPatches(applyPatches(emptyState(), shuffled.slice(0, cut)), shuffled.slice(cut));
      expect(everything(twice)).toEqual(everything(once));
    }), { numRuns: 500 });
  });

  it('keeps the higher clock per field', () => {
    const c = (n: number): string => `${String(n).padStart(15, '0')}-00000-a`;
    const s = applyPatches(emptyState(), [
      { type: 'task', id: 't', clock: c(5), fields: { title: 'new' } },
      { type: 'task', id: 't', clock: c(3), fields: { title: 'old', priority: 1 } },
    ]);
    expect(s.tasks.get('t')).toMatchObject({ title: 'new', priority: 1 });
  });

  it('fills in defaults for partial data and ignores unknown types', () => {
    const s = applyPatches(emptyState(), [
      { type: 'task', id: 't', clock: '1', fields: { title: 'only a title' } },
      { type: 'label', id: 'l', clock: '1', fields: { name: 'x' } } as unknown as Patch,
    ]);
    expect(s.tasks.get('t')).toEqual({
      id: 't', title: 'only a title', description: '', projectId: '', sectionId: null, parentId: null, order: 'V',
      priority: 4, due: null, deadline: null, alerts: [], reminder: false, reminderOrder: null, homeOrder: null, keepInTouch: null, collapsed: false,
      completedAt: null, createdAt: '', deleted: false,
    });
  });

  it('never mutates its input, copies only what changed, and returns the same state on a replay', () => {
    const box = new Sandbox(add('a'));
    const before = structuredClone(box.state);
    const patch: Patch = { type: 'task', id: 'a', clock: box.ctx.clock.next(), fields: { title: 'x' } };
    const after = applyPatches(box.state, [patch]);
    expect(box.state).toEqual(before);
    expect(after.tasks).not.toBe(box.state.tasks);
    expect(after.projects).toBe(box.state.projects);
    expect(after.sections).toBe(box.state.sections);
    expect(applyPatches(after, [patch])).toBe(after);
  });
});

describe('ClockSource', () => {
  it('always increases, even when the wall clock stalls or goes back', () => {
    const times = [5, 5, 5, 3, 9, 1];
    let i = 0;
    const source = new ClockSource('d', () => times[i++] ?? 0);
    const clocks = Array.from({ length: 10 }, () => source.next());
    expect([...clocks].sort()).toEqual(clocks);
    expect(new Set(clocks).size).toBe(10);
    expect(clocks[0]).toBe('000000000000005-00000-d');
  });

  it('moves past an observed clock and survives a full counter', () => {
    const source = new ClockSource('a', () => 1);
    source.observe('000000000000007-99999-z');
    expect(source.next()).toBe('000000000000008-00000-a');
    source.observe('garbage');
    expect(source.next()).toBe('000000000000008-00001-a');
  });
});

describe('undo', () => {
  it('restores everything visible after any command', async () => {
    let changed = 0;
    await fc.assert(fc.property(fc.array(commandArb, { maxLength: 15 }), commandArb, (setup, command) => {
      const box = new Sandbox(add('a'), add('b', { parentId: 'a' }), add('c', { sectionId: 'S1', due: REPEAT }));
      box.do(...setup);
      const before = box.state;
      const result = execute(before, command, box.ctx);
      if (result.patches.length > 0) changed++;
      expect(visible(applyPatches(result.state, result.undo))).toEqual(visible(before));
      // Another device may receive the undo before the change.
      const elsewhere = applyPatches(applyPatches(before, result.undo), result.patches);
      expect(visible(elsewhere)).toEqual(visible(before));
      // The patches alone reproduce the result.
      expect(everything(applyPatches(before, result.patches))).toEqual(everything(result.state));
    }), { numRuns: 1200 });
    expect(changed).toBeGreaterThan(200);
  });

  it('wins when the replaced value came from a device whose clock is far ahead', () => {
    const box = new Sandbox(add('a'));
    const ahead = new ClockSource('zzz', () => 9e12);
    box.state = applyPatches(box.state, [
      { type: 'task', id: 'a', clock: ahead.next(), fields: { title: 'from the future' } },
    ]);
    box.do({ type: 'task.update', id: 'a', fields: { title: 'mine' } });
    expect(box.task('a').title).toBe('mine');
    expect(box.undo().task('a').title).toBe('from the future');
  });

  it('can step back through several edits of one field with restamp', () => {
    const box = new Sandbox(add('a'));
    const undos: Patch[][] = [];
    for (const title of ['one', 'two']) {
      box.do({ type: 'task.update', id: 'a', fields: { title } });
      undos.push(box.last.undo);
    }
    const titles = undos.reverse().map((undo) => {
      box.state = applyPatches(box.state, restamp(undo, box.ctx.clock));
      return box.task('a').title;
    });
    expect(titles).toEqual(['one', 'a']);
  });

  it('steps back through any commands to exactly where they started', async () => {
    await fc.assert(fc.property(fc.array(commandArb, { maxLength: 6 }), fc.array(commandArb, { maxLength: 6 }), (setup, commands) => {
      const box = new Sandbox(add('a'), add('b', { parentId: 'a' }), add('c', { sectionId: 'S1', due: REPEAT })).do(...setup);
      const before = visible(box.state);
      const done = commands.map((c) => box.do(c).last);
      for (const step of done.reverse()) {
        box.state = applyPatches(box.state, undoPatches(box.state, step, box.ctx.clock));
      }
      expect(visible(box.state)).toEqual(before);
    }), { numRuns: 400 });
  });

  it('leaves alone what another device changed since', () => {
    const box = new Sandbox(add('a', { due: REPEAT }), { type: 'project.add', id: 'Q', name: 'Q' }, { type: 'project.add', id: 'R', name: 'R' });
    const other = makeCtx('other', 5000);
    const undoAfter = (mine: Command, theirs: Command): Task => {
      const done = execute(box.state, mine, box.ctx);
      const merged = execute(done.state, theirs, other).state;
      // The undo comes last, so nothing but the check itself protects the other change.
      return applyPatches(merged, undoPatches(merged, done, new ClockSource('dev', () => 9000))).tasks.get('a')!;
    };
    expect(undoAfter({ type: 'task.update', id: 'a', fields: { title: 'mine', priority: 1 } },
      { type: 'task.update', id: 'a', fields: { title: 'theirs' } })).toMatchObject({ title: 'theirs', priority: 4 });
    expect(undoAfter({ type: 'task.complete', id: 'a' },
      { type: 'task.update', id: 'a', fields: { due: null } }).due).toBeNull();
    // Restoring only the section would pull the task back out of the project it was sent to.
    box.do({ type: 'task.move', id: 'a', sectionId: 'S1' });
    expect(undoAfter({ type: 'task.move', id: 'a', projectId: 'Q' }, { type: 'task.move', id: 'a', projectId: 'R' }))
      .toMatchObject({ projectId: 'R', sectionId: null });
  });

  it('puts a completed task back in its place', () => {
    const box = new Sandbox(add('a'), add('b'), add('c')).do({ type: 'task.complete', id: 'b' }).undo();
    expect(box.task('b').completedAt).toBeNull();
    expect(box.list('P')).toBe('a b c');
  });
});

describe('tasks', () => {
  it('adds at the bottom by default, or at the top or beside a neighbour', () => {
    const box = new Sandbox(
      add('a', { sectionId: 'S1' }), add('b', { sectionId: 'S1' }), add('c', { sectionId: 'S1', position: 'top' }),
      { type: 'task.add', id: 'd', title: 'd', position: { before: 'b' } },
      { type: 'task.add', id: 'e', title: 'e', position: { after: 'b' } },
    );
    expect(box.list('P', 'S1')).toBe('c a d b e');
  });

  it('puts tasks without a usable place in the Inbox', () => {
    const box = new Sandbox(
      { type: 'task.add', id: 'a', title: 'a' }, add('b', { projectId: 'gone' }), add('c', { parentId: 'gone' }),
    );
    expect(box.list('inbox')).toBe('a b');
    expect(box.list('P')).toBe('c');
  });

  it('emits only the fields that changed', () => {
    const box = new Sandbox(add('a', { due: REPEAT }));
    box.do({ type: 'task.update', id: 'a', fields: { title: 'a', due: { ...REPEAT }, priority: 2 } });
    expect(box.last.patches.map((p) => p.fields)).toEqual([{ priority: 2 }]);
  });

  it('moves a parent with its subtasks and refuses cycles', () => {
    const box = new Sandbox(add('a'), add('b', { parentId: 'a' }), add('c', { parentId: 'b' }), add('z', { projectId: 'inbox' }));
    box.do({ type: 'task.move', id: 'a', sectionId: 'S2' });
    for (const id of ['a', 'b', 'c']) expect(box.task(id)).toMatchObject({ projectId: 'P', sectionId: 'S2' });
    box.do({ type: 'task.move', id: 'a', parentId: 'z' });
    for (const id of ['a', 'b', 'c']) expect(box.task(id)).toMatchObject({ projectId: 'inbox', sectionId: null });
    expect(box.task('c').parentId).toBe('b');

    for (const bad of [{ parentId: 'c' }, { parentId: 'a' }, { position: { after: 'b' } }, { position: { after: 'a' } }]) {
      const state = box.state;
      box.do({ type: 'task.move', id: 'a', ...bad });
      expect(box.last.patches).toEqual([]);
      expect(box.state).toBe(state);
    }
    box.do({ type: 'task.move', id: 'b', parentId: null });
    expect(box.list('inbox')).toBe('z b');
  });

  it('completes open subtasks but leaves already finished ones alone', () => {
    const box = new Sandbox(add('a'), add('b', { parentId: 'a' }), add('c', { parentId: 'b' }));
    box.do({ type: 'task.complete', id: 'c' });
    box.ctx.nowIso = '2026-12-26T08:00:00.000Z';
    box.do({ type: 'task.complete', id: 'a' });
    expect(['a', 'b', 'c'].map((id) => box.task(id).completedAt?.slice(8, 10))).toEqual(['26', '26', '25']);
    expect(box.state.completions.size).toBe(0);
    box.do({ type: 'task.reopen', id: 'c' });
    expect(['a', 'b', 'c'].map((id) => box.task(id).completedAt)).toEqual([null, null, null]);
  });

  it('advances a repeating task, logs it, and reopens its subtasks', () => {
    const box = new Sandbox(add('a', { due: REPEAT }), add('b', { parentId: 'a' }), add('c', { parentId: 'a' }));
    box.do({ type: 'task.complete', id: 'b' }, { type: 'task.complete', id: 'a' });
    expect(box.task('a')).toMatchObject({ completedAt: null, due: { date: '2026-12-20+' } });
    expect([box.task('b').completedAt, box.task('c').completedAt]).toEqual([null, null]);
    const log = [...box.state.completions.values()].map(({ taskId, dueDate, title }) => ({ taskId, dueDate, title }));
    expect(log).toEqual([
      { taskId: 'a', dueDate: '2026-12-20', title: 'a' },
      { taskId: 'b', dueDate: null, title: 'b' }, // had been finished, so it stays in the history
    ]);
  });

  it('completes a repeating task for good when its series has ended', () => {
    const box = new Sandbox(add('a', { due: { ...REPEAT, string: 'ended' } }), { type: 'task.complete', id: 'a' });
    expect(box.task('a').completedAt).toBe(box.ctx.nowIso);
    expect(box.state.completions.size).toBe(0);
  });

  it('deletes with subtasks', () => {
    const box = new Sandbox(add('a'), add('b', { parentId: 'a' }), add('c'), { type: 'task.delete', id: 'a' });
    expect(box.list('P')).toBe('c');
    expect(box.task('b').deleted).toBe(true);
  });

  it('duplicates below the original with open subtasks and new alert ids', () => {
    const box = new Sandbox(
      add('a', { alerts: [{ id: 'al', type: 'relative', minutesBefore: 30 }] }), add('z'),
      add('b', { parentId: 'a' }), add('c', { parentId: 'b' }), add('d', { parentId: 'a' }),
      { type: 'task.complete', id: 'd' }, { type: 'task.duplicate', id: 'a', copyId: 'A' },
    );
    expect(box.list('P')).toBe('a A z');
    expect(box.task('A').alerts).toMatchObject([{ type: 'relative', minutesBefore: 30 }]);
    expect(box.task('A').alerts[0]!.id).not.toBe('al');
    const child = [...box.state.tasks.values()].filter((t) => t.parentId === 'A');
    expect(child.map((t) => t.title)).toEqual(['b']);
    expect([...box.state.tasks.values()].filter((t) => t.parentId === child[0]!.id).map((t) => t.title)).toEqual(['c']);
  });

  it('flags and reorders reminders', () => {
    const box = new Sandbox(add('a', { reminder: true }), add('b'), add('c'));
    const order = (): string => sortReminders([...box.state.tasks.values()].filter((t) => t.reminder)).map((t) => t.id).join(' ');
    box.do({ type: 'task.setReminder', id: 'c', reminder: true }, { type: 'task.setReminder', id: 'b', reminder: true });
    expect(order()).toBe('a c b');
    box.do({ type: 'task.reorderReminder', id: 'b', position: { before: 'c' } });
    expect(order()).toBe('a b c');
    box.do({ type: 'task.setReminder', id: 'a', reminder: false });
    expect(order()).toBe('b c');
    expect(box.task('a').reminderOrder).toBeNull();
    box.do({ type: 'task.reorderReminder', id: 'a', position: 'top' });
    expect(box.last.patches).toEqual([]);
  });

  it('keeps no date on a reminder, only its deadline and alerts at a fixed time', () => {
    const due = { date: '2026-12-26T09:00', string: 'every day at 9', recurring: true };
    const fixed = { id: 'f', type: 'absolute' as const, at: '2026-12-30T09:00' };
    const alerts = [{ id: 'r', type: 'relative' as const, minutesBefore: 30 }, fixed];
    const box = new Sandbox(add('new', { reminder: true, due, alerts }), add('a', { due, alerts, deadline: '2026-12-31' }));
    expect(box.task('new')).toMatchObject({ due: null, alerts: [fixed] });
    box.do({ type: 'task.setReminder', id: 'a', reminder: true });
    expect(box.task('a')).toMatchObject({ due: null, deadline: '2026-12-31', alerts: [fixed] });
    expect(applyPatches(box.state, undoPatches(box.state, box.last, box.ctx.clock)).tasks.get('a')).toMatchObject({ reminder: false, due, alerts });
    box.do({ type: 'task.update', id: 'a', fields: { due, title: 'b' } });
    expect(box.task('a')).toMatchObject({ due: null, title: 'b' });
    box.do({ type: 'task.setReminder', id: 'a', reminder: false }, { type: 'task.update', id: 'a', fields: { due } });
    expect(box.task('a').due).toEqual(due);
  });

  it('clears the dates of open reminders that still have one', () => {
    const due = { date: '2026-12-26', string: 'tomorrow', recurring: false };
    const box = new Sandbox(add('a', { due }), add('b', { due }));
    const old = applyPatches(box.state, [{ type: 'task', id: 'a', fields: { reminder: true }, clock: box.ctx.clock.next() }]);
    const next = applyPatches(old, clearReminderDates(old, box.ctx.clock));
    expect([next.tasks.get('a')!.due, next.tasks.get('b')!.due]).toEqual([null, due]);
    expect(clearReminderDates(next, box.ctx.clock)).toEqual([]);
  });

  it('renumbers siblings when two devices gave them the same key', () => {
    const box = new Sandbox();
    const other = new ClockSource('other', () => 5000);
    box.state = applyPatches(box.state, ['a', 'b', 'c'].map((id): Patch =>
      ({ type: 'task', id, clock: other.next(), fields: { projectId: 'P', order: 'k' } })));
    box.do(add('x', { position: { after: 'a' } }));
    expect(box.list('P')).toBe('a x b c');
    expect(box.undo().list('P')).toBe('a b c');
    expect(box.task('b').order).toBe('k');
  });

  it('keeps keys bounded when always inserting at the same spot', () => {
    const box = new Sandbox(add('a'), add('b'));
    for (let i = 0; i < 400; i++) box.do(add(`n${i}`, { position: { after: 'a' } }));
    expect(Math.max(...[...box.state.tasks.values()].map((t) => t.order.length))).toBeLessThanOrEqual(32);
    expect(box.list('P').startsWith('a n399 n398 n397')).toBe(true);
  });
});

describe('projects', () => {
  it('protects the Inbox', () => {
    const box = new Sandbox();
    for (const type of ['project.delete', 'project.archive', 'project.move'] as const) {
      box.do({ type, id: 'inbox' });
      expect(box.last.patches).toEqual([]);
    }
  });

  it('nests, refuses cycles, and deletes everything inside', () => {
    const box = new Sandbox(
      { type: 'project.add', id: 'Q', name: 'Q', parentId: 'P' }, add('a', { projectId: 'Q' }), add('b', { sectionId: 'S1' }),
      add('keep', { projectId: 'inbox' }), { type: 'project.move', id: 'P', parentId: 'Q' },
    );
    expect(box.last.patches).toEqual([]);
    box.do({ type: 'project.delete', id: 'P' });
    expect([...box.state.projects.values()].filter((p) => !p.deleted).map((p) => p.id)).toEqual(['inbox']);
    expect([...box.state.tasks.values()].filter((t) => !t.deleted).map((t) => t.id)).toEqual(['keep']);
    expect([...box.state.sections.values()].every((s) => s.deleted)).toBe(true);
  });

  it('archives with subprojects and restores only those archived together', () => {
    const box = new Sandbox(
      { type: 'project.add', id: 'Q', name: 'Q', parentId: 'P' }, { type: 'project.add', id: 'R', name: 'R', parentId: 'P' },
      { type: 'project.archive', id: 'R' },
    );
    box.ctx.nowIso = '2026-12-26T08:00:00.000Z';
    const archived = (): string => [...box.state.projects.values()].filter((p) => p.archivedAt).map((p) => p.id).join(' ');
    box.do({ type: 'project.archive', id: 'P' });
    expect(archived()).toBe('P Q R');
    box.do({ type: 'project.unarchive', id: 'P' });
    expect(archived()).toBe('R');
    box.do({ type: 'project.archive', id: 'P' }, { type: 'project.unarchive', id: 'Q' });
    expect(archived()).toBe('P R');
    expect(box.state.projects.get('Q')!.parentId).toBeNull();
  });

  it('merges view options', () => {
    const box = new Sandbox({ type: 'project.update', id: 'P', fields: { view: { layout: 'board' } } });
    expect(box.state.projects.get('P')!.view).toMatchObject({ layout: 'board', sortBy: 'manual' });
  });
});

describe('sections', () => {
  const order = (box: Sandbox, projectId = 'P'): string => [...box.state.sections.values()]
    .filter((s: Section) => !s.deleted && s.projectId === projectId).sort(compareOrder).map((s) => s.id).join(' ');

  it('reorders, and moves to another project with its tasks', () => {
    const box = new Sandbox(add('a', { sectionId: 'S1' }), add('b', { parentId: 'a' }));
    box.do({ type: 'section.move', id: 'S1', position: { after: 'S2' } });
    expect(order(box)).toBe('S2 S1');
    box.do({ type: 'section.move', id: 'S1', projectId: 'inbox' });
    expect(order(box)).toBe('S2');
    for (const id of ['a', 'b']) expect(box.task(id)).toMatchObject({ projectId: 'inbox', sectionId: 'S1' });
  });

  it('duplicates with open tasks only, and deletes with all tasks', () => {
    const box = new Sandbox(
      add('a', { sectionId: 'S1' }), add('b', { parentId: 'a' }), add('done', { sectionId: 'S1' }),
      { type: 'task.complete', id: 'done' }, { type: 'section.duplicate', id: 'S1', copyId: 'copy' },
    );
    expect(order(box)).toBe('S1 copy S2');
    const inside = (id: string): string => [...box.state.tasks.values()]
      .filter((t) => !t.deleted && t.sectionId === id).map((t) => t.title).sort().join(' ');
    expect(inside('copy')).toBe('a b');
    box.do({ type: 'section.delete', id: 'S1' });
    expect(inside('S1')).toBe('');
    expect(inside('copy')).toBe('a b');
  });
});

describe('batch', () => {
  it('runs in order with one undo for all', () => {
    const box = new Sandbox(add('a'), add('b'));
    const before = visible(box.state);
    box.do({ type: 'batch', commands: [
      { type: 'task.update', id: 'a', fields: { title: 'x' } },
      { type: 'task.update', id: 'a', fields: { title: 'y' } },
      { type: 'task.move', id: 'b', position: 'top' },
      add('c', { parentId: 'a' }),
      { type: 'task.complete', id: 'a' },
    ] });
    expect(box.task('a').title).toBe('y');
    expect(box.task('c').completedAt).not.toBeNull();
    expect(box.list('P')).toBe('b a');
    expect(visible(box.undo().state)).toEqual(before);
  });
});

describe('conflicting structure from other devices', () => {
  const at = (n: number): string => `${String(n).padStart(15, '0')}-00000-x`;

  it('cuts a cycle at one item and keeps every task reachable', () => {
    const box = new Sandbox(add('a'), add('b'), add('c', { parentId: 'b' }));
    box.state = applyPatches(box.state, [
      { type: 'task', id: 'a', clock: at(9000), fields: { parentId: 'b' } },
      { type: 'task', id: 'b', clock: at(9001), fields: { parentId: 'a' } },
    ]);
    const parent = (id: string): string | undefined => liveParent(box.state.tasks, box.task(id))?.id;
    expect([parent('a'), parent('b'), parent('c')]).toEqual([undefined, 'a', 'b']);
    box.do({ type: 'task.delete', id: 'a' });
    expect(box.list('P')).toBe('');
  });

  it('places tasks of a deleted parent, section or project somewhere visible', () => {
    const box = new Sandbox();
    const project: Partial<Project> = { deleted: true };
    box.state = applyPatches(box.state, [
      { type: 'section', id: 'S1', clock: at(9000), fields: { deleted: true } },
      { type: 'project', id: 'X', clock: at(9000), fields: project },
      { type: 'task', id: 'a', clock: at(9000), fields: { projectId: 'P', sectionId: 'S1', parentId: 'gone' } },
      { type: 'task', id: 'b', clock: at(9000), fields: { projectId: 'X' } },
    ]);
    expect(locate(box.state, box.task('a'))).toEqual({ projectId: 'P', sectionId: null, parentId: null });
    expect(locate(box.state, box.task('b'))).toEqual({ projectId: 'inbox', sectionId: null, parentId: null });
  });
});

describe('two devices editing offline', () => {
  const DEVICES = { a: 5000, b: 6000 };

  /** Runs one command on each device from the same start; b acts later. Both sync orders must agree. */
  function sync(start: State, a: Command, b: Command): State {
    const [x, y] = [execute(start, a, makeCtx('a', DEVICES.a)), execute(start, b, makeCtx('b', DEVICES.b))];
    const merged = applyPatches(x.state, y.patches);
    expect(everything(applyPatches(y.state, x.patches))).toEqual(everything(merged));
    return merged;
  }
  const place = (state: State, id: string): string => {
    const at = locate(state, state.tasks.get(id)!);
    return [at.projectId, at.sectionId, at.parentId].join(' ');
  };
  const base = (): State => new Sandbox(
    { type: 'project.add', id: 'Q', name: 'Q' }, add('a'), add('b'), add('c', { parentId: 'b' }),
  ).state;

  it('the later move of a task decides its whole place', () => {
    const toQ: Command = { type: 'task.move', id: 'a', projectId: 'Q' };
    const toSection: Command = { type: 'task.move', id: 'a', sectionId: 'S1' };
    const toParent: Command = { type: 'task.move', id: 'a', parentId: 'b' };
    expect(place(sync(base(), toSection, toQ), 'a')).toBe('Q  ');
    expect(place(sync(base(), toParent, toQ), 'a')).toBe('Q  ');
    expect(place(sync(base(), toQ, toSection), 'a')).toBe('P S1 ');
    expect(place(sync(base(), toQ, toParent), 'a')).toBe('P  b');
  });

  it('a subtask or section task follows a later move as a whole, not halfway', () => {
    const lifted = sync(base(), { type: 'task.move', id: 'c', parentId: null }, { type: 'task.move', id: 'b', projectId: 'Q' });
    expect(place(lifted, 'c')).toBe('Q  b');
    const start = new Sandbox({ type: 'project.add', id: 'Q', name: 'Q' }, add('a', { sectionId: 'S1' })).state;
    const taken = sync(start, { type: 'task.move', id: 'a', projectId: 'P' }, { type: 'section.move', id: 'S1', projectId: 'Q' });
    expect(place(taken, 'a')).toBe('Q S1 ');
  });

  it('a move does not drag along the task it was in a cycle with', () => {
    let state = sync(base(), { type: 'task.move', id: 'a', parentId: 'b' }, { type: 'task.move', id: 'b', parentId: 'a' });
    expect([place(state, 'a'), place(state, 'b')]).toEqual(['P  ', 'P  a']);
    const moved = execute(state, { type: 'task.move', id: 'b', projectId: 'Q' }, makeCtx('a', 7000));
    expect([place(moved.state, 'a'), place(moved.state, 'b'), place(moved.state, 'c')]).toEqual(['P  ', 'Q  ', 'Q  b']);
    expect(visible(applyPatches(moved.state, moved.undo))).toEqual(visible(state));

    state = sync(base(), { type: 'project.move', id: 'P', parentId: 'Q' }, { type: 'project.move', id: 'Q', parentId: 'P' });
    state = execute(state, { type: 'project.move', id: 'Q', parentId: null }, makeCtx('a', 7000)).state;
    expect(['P', 'Q'].map((id) => liveParent(state.projects, state.projects.get(id)!))).toEqual([null, null]);
  });

  it('a task moved out of what the other device deletes is kept, whoever came first', () => {
    const start = new Sandbox(
      { type: 'project.add', id: 'Q', name: 'Q' }, { type: 'project.add', id: 'R', name: 'R', parentId: 'P' },
      add('a', { sectionId: 'S1' }), add('b', { sectionId: 'S1' }), add('c', { parentId: 'b' }), add('d'), add('e', { projectId: 'R' }),
    ).state;
    const settled = (state: State): string[] => {
      const clock = makeCtx('z', 9000).clock;
      const back = applyPatches(state, movedAway(state, clock));
      expect(movedAway(back, clock)).toEqual([]);
      return [...back.tasks.values()].filter((t) => !t.deleted).map((t) => `${t.id}: ${place(back, t.id).trim()}`);
    };
    const both = (a: Command, b: Command): string[] => {
      const result = settled(sync(start, a, b));
      expect(settled(sync(start, b, a))).toEqual(result);
      return result;
    };
    const noP: Command = { type: 'project.delete', id: 'P' };
    const noS1: Command = { type: 'section.delete', id: 'S1' };
    expect(both(noP, { type: 'task.move', id: 'b', projectId: 'Q' })).toEqual(['b: Q', 'c: Q  b']);
    expect(both(noP, { type: 'task.move', id: 'c', projectId: 'Q' })).toEqual(['c: Q']);
    expect(both(noP, { type: 'section.move', id: 'S1', projectId: 'Q' })).toEqual(['a: Q S1', 'b: Q S1', 'c: Q S1 b']);
    expect(both(noS1, { type: 'task.move', id: 'b', sectionId: 'S2' })).toEqual(['b: P S2', 'c: P S2 b', 'd: P', 'e: R']);
    expect(both(noS1, { type: 'task.move', id: 'a', projectId: 'P' })).toEqual(['a: P', 'd: P', 'e: R']);
    // Still inside, or meant to go by itself.
    expect(both(noP, { type: 'task.move', id: 'e', projectId: 'P' })).toEqual([]);
    expect(both(noP, { type: 'task.update', id: 'a', fields: { title: 'x' } })).toEqual([]);
    expect(both({ type: 'task.delete', id: 'b' }, { type: 'task.move', id: 'b', projectId: 'Q' })).toEqual(['a: P S1', 'd: P', 'e: R']);
    // Deleting it again, or the project it went to, is final.
    expect(settled(sync(applyPatches(start, []), noP, { type: 'batch', commands: [{ type: 'task.move', id: 'b', projectId: 'Q' }, { type: 'project.delete', id: 'Q' }] }))).toEqual([]);
  });

  it('one device alone never has anything to bring back', () => fc.assert(fc.property(fc.array(commandArb, { maxLength: 25 }), (commands) => {
    const box = new Sandbox(...commands);
    expect(movedAway(box.state, box.ctx.clock)).toEqual([]);
    box.state = applyPatches(box.state, undoPatches(box.state, box.last, box.ctx.clock));
    expect(movedAway(box.state, box.ctx.clock)).toEqual([]);
  }), { numRuns: 300 }));

  it('one occurrence completed on both is logged once, also after an undo', () => {
    const start = new Sandbox(add('r', { due: REPEAT }), add('s', { parentId: 'r' }), { type: 'task.complete', id: 's' }).state;
    const done: Command = { type: 'task.complete', id: 'r' };
    const live = (state: State): string => [...state.completions.values()].filter((c) => !c.deleted).map((c) => c.taskId).sort().join(' ');
    expect(live(sync(start, done, done))).toBe('r s');

    const ctx = makeCtx('a', 5000);
    const first = execute(start, done, ctx);
    const undone = applyPatches(first.state, first.undo);
    expect(live(undone)).toBe('');
    const again = execute(undone, done, ctx).state;
    expect(live(again)).toBe('r s');
    // Setting the date back and finishing it once more is a new entry.
    const reset = execute(again, { type: 'task.update', id: 'r', fields: { due: REPEAT } }, ctx).state;
    expect(live(execute(reset, done, ctx).state)).toBe('r r s');
  });
});

describe('names', () => {
  const blanks = ['', '  ', '\n', '\u200b\u2060', '\u3164', '\ufeff\u00ad'];

  it('knows blank from visible', () => {
    expect(blanks.filter((name) => !isBlankName(name))).toEqual([]);
    expect(['0', '.', '\u2764\ufe0f', ' x '].filter(isBlankName)).toEqual([]);
  });

  it.each(blanks)('refuses the blank name %j', (name) => {
    const box = new Sandbox(add('a'));
    const before = box.state;
    box.do({ type: 'project.add', id: 'X', name }, { type: 'section.add', id: 'Y', projectId: 'P', name });
    expect([box.state.projects.has('X'), box.state.sections.has('Y')]).toEqual([false, false]);
    box.do({ type: 'project.update', id: 'P', fields: { name } }, { type: 'section.update', id: 'S1', fields: { name } });
    expect(box.state).toEqual(before);
    box.do({ type: 'project.update', id: 'P', fields: { name, color: 'red' } }, { type: 'section.update', id: 'S1', fields: { name, collapsed: true } });
    expect(box.state.projects.get('P')).toMatchObject({ name: 'P', color: 'red' });
    expect(box.state.sections.get('S1')).toMatchObject({ name: 'One', collapsed: true });
  });

  it('a task meant for a refused section stays in the project', () => {
    const box = new Sandbox();
    box.do({ type: 'batch', commands: [
      { type: 'section.add', id: 'Y', projectId: 'P', name: '' }, { type: 'task.add', id: 'a', title: 'A', projectId: 'P', sectionId: 'Y' },
    ] });
    expect(box.state.tasks.get('a')).toMatchObject({ projectId: 'P', sectionId: null });
  });

  it('a copy of a section that already has a blank name gets a name', () => {
    const { state } = new Sandbox();
    const old = applyPatches(state, [{ type: 'section', id: 'S1', fields: { name: '' }, clock: '000000000005000-00000-old' }]);
    const copy = execute(old, { type: 'section.duplicate', id: 'S1', copyId: 'C' }, makeCtx('a', 7000)).state;
    expect(copy.sections.get('C')!.name).toBe('Untitled');
  });
});

describe('views from before the deadline filter', () => {
  const { filterDeadline: _new, ...old } = { ...DEFAULT_VIEW, layout: 'board' as const };
  const stored = { type: 'project', id: 'p', fields: { name: 'P', view: old }, clock: '000000000001000-00000-old' } as unknown as Patch;

  it('are completed when loaded, and stay stable when loaded again', () => {
    const state = applyPatches(emptyState(), [stored]);
    expect(state.projects.get('p')!.view).toEqual({ ...DEFAULT_VIEW, layout: 'board' });
    expect(applyPatches(state, [stored])).toBe(state);
    // What this copy sends back has the same clock and must not count as a change either.
    const upgraded = { ...stored, fields: state.projects.get('p')! } as unknown as Patch;
    expect(applyPatches(state, [upgraded]).projects.get('p')!.view).toEqual(state.projects.get('p')!.view);
  });

  it('can be changed like any other', () => {
    const state = applyPatches(emptyState(), [stored]);
    const next = execute(state, { type: 'project.update', id: 'p', fields: { view: { filterDeadline: 'week' } } }, makeCtx('a', 7000));
    expect(next.patches[0]!.fields).toEqual({ view: { ...DEFAULT_VIEW, layout: 'board', filterDeadline: 'week' } });
  });
});

describe('deleted things', () => {
  /** Every command a minute after the one before, as when a person gives them. */
  let time = 1_000_000;
  class Later extends Sandbox {
    override do(...commands: Command[]): this {
      for (const c of commands) {
        const ms = (time += 60_000);
        this.ctx = { ...this.ctx, clock: new ClockSource('dev', () => ms) };
        super.do(c);
      }
      return this;
    }
  }
  const show = (state: State): string[] => deletedItems(state).map((d) => `${d.type} ${d.id}: ${d.items.map((i) => i.id).sort().join(' ')}`);
  const restore = (type: 'task' | 'project' | 'section', id: string): Command => ({ type: 'restore', item: { type, id } });

  it('lists them newest first, subtasks with their task only when they went together', () => {
    const box = new Later(add('a'), add('a1', { parentId: 'a' }), add('a2', { parentId: 'a' }), add('a11', { parentId: 'a1' }), add('b'), add('done'));
    box.do({ type: 'task.complete', id: 'done' }, { type: 'task.delete', id: 'done' }, { type: 'task.delete', id: 'a2' }, { type: 'task.delete', id: 'a' });
    expect(show(box.state)).toEqual(['task a: a a1 a11', 'task a2: a2', 'task done: done']);
    expect(deletedItems(box.state)[0]!.at).toBeGreaterThan(deletedItems(box.state)[1]!.at);

    box.do(restore('task', 'a'));
    expect(['a', 'a1', 'a11', 'a2'].map((id) => box.task(id).deleted)).toEqual([false, false, false, true]);
    expect(show(box.state)).toEqual(['task a2: a2', 'task done: done']);
    box.undo();
    expect(box.task('a11').deleted).toBe(true);
    // Completed ones come back completed.
    box.do(restore('task', 'done'));
    expect(box.task('done')).toMatchObject({ deleted: false, completedAt: expect.any(String) as string });
  });

  it('brings back a project with its sections, subprojects and tasks, but not what was deleted before', () => {
    const box = new Later({ type: 'project.add', id: 'Q', name: 'Q', parentId: 'P' }, add('a'), add('early'), add('s', { sectionId: 'S1' }), add('q', { projectId: 'Q' }));
    const before = visible(box.do({ type: 'task.delete', id: 'early' }).state);
    box.do({ type: 'project.delete', id: 'P' });
    expect(show(box.state)).toEqual(['project P: P Q S1 S2 a q s', 'task early: early']);
    box.do(restore('project', 'P'));
    expect(visible(box.state)).toEqual(before);
    expect(movedAway(box.state, box.ctx.clock)).toEqual([]);
    expect(show(box.state)).toEqual(['task early: early']);
  });

  it('brings back a section, and a task whose place is gone', () => {
    const box = new Later(add('s', { sectionId: 'S1' }), add('early', { sectionId: 'S1' }));
    box.do({ type: 'task.delete', id: 'early' }, { type: 'section.delete', id: 'S1' });
    expect(show(box.state)).toEqual(['section S1: S1 s', 'task early: early']);
    box.do(restore('task', 'early'));
    expect(locate(box.state, box.task('early'))).toEqual({ projectId: 'P', sectionId: null, parentId: null });
    box.do(restore('section', 'S1'));
    expect(locate(box.state, box.task('early'))).toEqual({ projectId: 'P', sectionId: 'S1', parentId: null });
    expect(box.task('s').deleted).toBe(false);
    expect(show(box.state)).toEqual([]);
  });

  it('leaves out an extra Inbox, and does nothing for what is not deleted', () => {
    const box = new Later({ type: 'project.add', id: 'other', name: 'Inbox', isInbox: true }, add('a'));
    box.state = applyPatches(box.state, [{ type: 'project', id: 'other', fields: { deleted: true }, clock: box.ctx.clock.next() }]);
    expect(show(box.state)).toEqual([]);
    expect(box.do(restore('task', 'a'), restore('task', 'nope')).last.patches).toEqual([]);
  });
});
