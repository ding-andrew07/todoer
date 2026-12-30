import { describe, expect, it } from 'vitest';
import { agoText, contactsOf, lastContact, lastMet, peopleToReach, personOf, reachOutDate, reachOutDue, renderPeople } from '../src/people.ts';
import { diffProject, renderProject } from '../src/markdown.ts';
import { homeView, openCounts, searchTasks, upcoming } from '../src/select.ts';
import { applyPatches, ClockSource, emptyState, execute, isPerson, undoPatches } from '../src/store.ts';
import type { Command, Result } from '../src/store.ts';
import type { ContactKind, Patch, State } from '../src/types.ts';

const now = { date: '2026-12-27', time: '09:00' };
const utcDay = (iso: string): string => iso.slice(0, 10);

class Box {
  state: State = emptyState();
  readonly patches: Patch[] = [];
  last!: Result;
  private readonly clock: ClockSource;
  private readonly name: string;
  private n = 0;

  constructor(name = 'dev', start?: State) {
    this.name = name;
    this.clock = new ClockSource(name, () => 1000);
    if (start) {
      this.state = start;
      for (const c of start.clocks.values()) this.clock.observe(c);
      return;
    }
    this.do(
      { type: 'project.add', id: 'inbox', name: 'Inbox', isInbox: true },
      { type: 'project.add', id: 'P', name: 'Career' },
      { type: 'section.add', id: 'N', projectId: 'P', name: 'Network' },
      { type: 'section.add', id: 'J', projectId: 'P', name: 'Job Hunt' },
      { type: 'task.add', id: 'ann', title: 'Ann Lee', sectionId: 'N', description: 'Works at Initech' },
      { type: 'task.add', id: 'bo', title: 'Bo', sectionId: 'N' },
      { type: 'task.add', id: 'step', title: 'Send the slides', parentId: 'ann', due: { date: '2026-12-27', string: 'today', recurring: false } },
      { type: 'task.add', id: 'job', title: 'Apply', sectionId: 'J' },
      { type: 'section.update', id: 'N', fields: { people: true } },
    );
  }

  do(...commands: Command[]): this {
    for (const c of commands) {
      this.last = execute(this.state, c, {
        now, nowIso: `2026-12-27T08:00:${String(++this.n).padStart(2, '0')}.000Z`, clock: this.clock, newId: () => `${this.name}-${++this.n}`,
      });
      this.state = this.last.state;
      this.patches.push(...this.last.patches);
    }
    return this;
  }

  undo(): this {
    this.state = applyPatches(this.state, undoPatches(this.state, this.last, this.clock));
    return this;
  }

  person = (id: string): boolean => isPerson(this.state, this.state.tasks.get(id)!);
}

const contact = (id: string, date: string, kind: ContactKind = 'met', personId = 'ann', note = ''): Command =>
  ({ type: 'contact.add', id, personId, date, kind, note });
const ids = (state: State, person = 'ann'): string => contactsOf(state, person).map((c) => c.id).join(' ');

describe('who is a person', () => {
  it('open top-level tasks of a section for people, and nobody else', () => {
    const box = new Box();
    expect(['ann', 'bo', 'step', 'job'].filter(box.person)).toEqual(['ann', 'bo']);
    expect(personOf(box.state, box.state.tasks.get('step')!)?.id).toBe('ann');
    box.do({ type: 'task.add', id: 'deep', title: 'Deep', parentId: 'step' });
    expect(personOf(box.state, box.state.tasks.get('deep')!)?.id).toBe('ann');
    for (const id of ['ann', 'job']) expect(personOf(box.state, box.state.tasks.get(id)!)).toBeNull();
    box.do({ type: 'task.move', id: 'bo', sectionId: 'J' });
    expect(box.person('bo')).toBe(false);
  });

  it('data from before people existed has none', () => {
    const state = applyPatches(emptyState(), [
      { type: 'section', id: 'S', clock: '1', fields: { projectId: 'P', name: 'Old' } },
      { type: 'project', id: 'P', clock: '1', fields: { name: 'P' } },
      { type: 'task', id: 't', clock: '1', fields: { title: 'Old', projectId: 'P', sectionId: 'S' } },
    ]);
    expect(isPerson(state, state.tasks.get('t')!)).toBe(false);
    expect(state.tasks.get('t')!.keepInTouch).toBeNull();
    expect(renderPeople(state)).toBeNull();
  });

  it('a person is never completed, their next steps are', () => {
    const box = new Box().do({ type: 'task.complete', id: 'ann' });
    expect(box.last.patches).toEqual([]);
    box.do({ type: 'task.update', id: 'ann', fields: { due: { date: '2026-12-20', string: 'every day', recurring: true } } }, { type: 'task.complete', id: 'ann' });
    expect(box.last.patches).toEqual([]);
    box.do({ type: 'task.complete', id: 'step' });
    expect(box.state.tasks.get('step')!.completedAt).not.toBeNull();
  });

  it('after switching the section back they are tasks again, with their timeline kept', () => {
    const box = new Box().do(contact('c', '2026-12-01'), { type: 'section.update', id: 'N', fields: { people: false } }, { type: 'task.complete', id: 'ann' });
    expect(box.state.tasks.get('ann')!.completedAt).not.toBeNull();
    expect(ids(box.state)).toBe('c');
  });

  it('are left out of the counts, unlike their next steps, which are on Home and in Upcoming', () => {
    const { state } = new Box();
    expect(openCounts(state).get('P')).toBe(2);
    expect(homeView(state, now).today.map((t) => t.id)).toEqual(['step']);
    expect(upcoming(state, now.date, now.date)[0]!.tasks.map((t) => t.id)).toEqual(['step']);
  });
});

describe('the timeline', () => {
  it('is newest first, by when it was written down within a day', () => {
    const box = new Box().do(contact('b', '2026-06-29'), contact('c', '2026-11-28', 'message'), contact('d', '2026-11-28', 'call'), contact('a', '2025-01-02'), contact('x', '2026-12-01', 'met', 'bo'));
    expect(ids(box.state)).toBe('d c b a');
    expect(lastContact(box.state, 'ann')?.id).toBe('d');
    expect(lastMet(box.state, 'ann')?.id).toBe('b');
    expect(lastMet(box.state, 'nobody')).toBeNull();
  });

  it('adds, changes, deletes and undoes', () => {
    const box = new Box().do(contact('c', '2026-11-28', 'message', 'ann', 'Sent the letter'));
    expect(box.state.contacts.get('c')).toMatchObject({ personId: 'ann', note: 'Sent the letter', deleted: false });
    box.do({ type: 'contact.update', id: 'c', fields: { date: '2026-11-29', kind: 'call' } });
    expect(box.state.contacts.get('c')).toMatchObject({ date: '2026-11-29', kind: 'call', note: 'Sent the letter' });
    expect(box.undo().state.contacts.get('c')).toMatchObject({ date: '2026-11-28', kind: 'message' });
    box.do({ type: 'contact.delete', id: 'c' });
    expect(ids(box.state)).toBe('');
    expect(ids(box.undo().state)).toBe('c');
  });

  it('a contact and its next step are one step to undo', () => {
    const box = new Box().do({ type: 'batch', commands: [contact('c', '2026-12-27'), { type: 'task.add', id: 'next', title: 'Call back', parentId: 'ann' }] });
    expect(box.state.tasks.get('next')).toMatchObject({ parentId: 'ann', sectionId: 'N' });
    box.undo();
    expect(ids(box.state)).toBe('');
    expect(box.state.tasks.get('next')!.deleted).toBe(true);
  });

  it('refuses what cannot be', () => {
    const box = new Box().do({ type: 'task.delete', id: 'bo' });
    for (const command of [
      contact('c', '2026-12-01', 'met', 'bo'), contact('c', '2026-12-01', 'met', 'nobody'),
      { type: 'contact.update', id: 'none', fields: { note: 'x' } }, { type: 'contact.delete', id: 'none' },
    ] as Command[]) expect(box.do(command).last.patches).toEqual([]);
  });

  it('two devices end up with the same, in either order', () => {
    const base = new Box().do(contact('c', '2026-11-28', 'message', 'ann', 'first')).state;
    const a = new Box('a', base).do({ type: 'contact.update', id: 'c', fields: { note: 'from a' } }, contact('a1', '2026-12-02'));
    const b = new Box('b', base).do({ type: 'contact.update', id: 'c', fields: { kind: 'call' } }, contact('b1', '2026-12-03'), { type: 'task.update', id: 'ann', fields: { keepInTouch: 3 } });
    const ab = applyPatches(applyPatches(base, a.patches), b.patches);
    const ba = applyPatches(applyPatches(base, b.patches), a.patches);
    expect([...ab.contacts].sort()).toEqual([...ba.contacts].sort());
    expect(ab.contacts.get('c')).toMatchObject({ note: 'from a', kind: 'call' });
    expect(ids(ab)).toBe('b1 a1 c');
    expect(ab.tasks.get('ann')!.keepInTouch).toBe(3);
  });

  it('search finds the notes', () => {
    const box = new Box().do(contact('c', '2026-11-28', 'message', 'ann', 'Talked about Réunion island'), contact('d', '2026-11-28', 'met', 'bo', 'secret'), { type: 'contact.delete', id: 'd' });
    expect(searchTasks(box.state, 'reunion ann').map((t) => t.id)).toEqual(['ann']);
    expect(searchTasks(box.state, 'secret')).toEqual([]);
  });
});

describe('keeping in touch', () => {
  const box = (months: number | null, ...dates: string[]): State =>
    new Box().do({ type: 'task.update', id: 'ann', fields: { keepInTouch: months } }, ...dates.map((d, i) => contact(`c${i}`, d))).state;
  const dateOf = (state: State): string | null => reachOutDate(state, state.tasks.get('ann')!, utcDay);

  it('counts from the last contact, held back to the end of a short month', () => {
    expect(dateOf(box(null, '2026-01-01'))).toBeNull();
    expect(dateOf(box(1, '2026-01-31', '2025-12-01'))).toBe('2026-02-28');
    expect(dateOf(box(3, '2026-11-30'))).toBe('2027-02-28');
    expect(dateOf(box(6, '2026-08-31'))).toBe('2027-02-28');
  });

  it('counts from the day the person was added without any contact', () => {
    expect(dateOf(box(1))).toBe('2027-01-27');
  });

  it('is due on the day itself', () => {
    const state = box(1, '2026-11-27');
    const due = (today: string): boolean => reachOutDue(state, state.tasks.get('ann')!, today, utcDay);
    expect([due('2026-12-26'), due('2026-12-27'), due('2027-03-01')]).toEqual([false, true, true]);
  });
});

it('says how long ago something was', () => {
  const ago = (date: string): string => agoText(date, '2026-12-27');
  expect(['2026-12-28', '2026-12-27', '2026-12-26', '2026-12-14', '2026-12-13', '2026-11-28', '2026-10-28', '2026-10-27', '2026-06-29', '2025-12-28', '2025-12-27', '2024-01-01'].map(ago)).toEqual([
    'tomorrow', 'today', 'yesterday', '13 days ago', '2 weeks ago', '4 weeks ago', '8 weeks ago', '2 months ago', '5 months ago', '11 months ago', '1 year ago', '2 years ago',
  ]);
});

describe('Markdown', () => {
  it('writes everything about people', () => {
    const { state } = new Box().do(
      contact('a', '2026-06-29', 'met', 'ann', 'Met in Lisbon\nTalked about tea'), contact('b', '2026-11-28', 'message'),
      { type: 'task.update', id: 'ann', fields: { keepInTouch: 3 } }, { type: 'task.add', id: 'done', title: 'Old step', parentId: 'ann' }, { type: 'task.complete', id: 'done' },
    );
    expect(renderPeople(state)).toBe(`## Career / Network

### Ann Lee

Works at Initech

- Last contact: 2026-11-28
- Last met: 2026-06-29
- Keep in touch: every 3 months

Next time:

- Send the slides (2026-12-27)

Timeline:

- 2026-11-28, Message
- 2026-06-29, Met: Met in Lisbon
  Talked about tea

### Bo

- Last contact: none
- Last met: never
`);
  });

  it('lists who it is time to be in touch with, those waiting longest first', () => {
    const box = new Box().do(
      { type: 'contact.add', id: 'c1', personId: 'ann', date: '2026-09-20', kind: 'call' },
      { type: 'contact.add', id: 'c2', personId: 'bo', date: '2026-08-01', kind: 'met' },
      { type: 'task.update', id: 'ann', fields: { keepInTouch: 3 } },
    );
    const who = (): string[] => peopleToReach(box.state, now.date, utcDay).map((p) => p.id);
    expect(who()).toEqual(['ann']);
    box.do({ type: 'task.update', id: 'bo', fields: { keepInTouch: 1 } });
    expect(who()).toEqual(['bo', 'ann']);
    // Only people, also when the wish is left over from when a task was one.
    box.do({ type: 'task.update', id: 'job', fields: { keepInTouch: 1 } }, { type: 'contact.add', id: 'c3', personId: 'job', date: '2026-01-01', kind: 'met' });
    expect(who()).toEqual(['bo', 'ann']);
    box.do({ type: 'contact.add', id: 'c4', personId: 'bo', date: '2026-12-27', kind: 'message' });
    expect(who()).toEqual(['ann']);
    expect(peopleToReach(box.do({ type: 'section.archive', id: 'N' }).state, now.date, utcDay)).toEqual([]);
  });

  it('leaves out archived sections and projects', () => {
    expect(renderPeople(new Box().do({ type: 'section.archive', id: 'N' }).state)).toBeNull();
    expect(renderPeople(new Box().do({ type: 'project.archive', id: 'P' }).state)).toBeNull();
  });

  it('checking a person off in the project file does nothing', () => {
    const { state } = new Box();
    const text = renderProject(state, 'P');
    expect(text).toContain('- [ ] Ann Lee');
    const box = new Box().do(...diffProject(text, text.replace('- [ ] Ann Lee', '- [x] Ann Lee'), state, now).commands);
    expect(box.state.tasks.get('ann')).toMatchObject({ completedAt: null, deleted: false });
    expect(box.state.tasks.get('step')).toMatchObject({ completedAt: null, deleted: false });
  });
});
