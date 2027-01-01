import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { applyPatches, ClockSource, emptyState, execute, nextDue, parseDue } from '@todoer/core';
import type { Command, Now, State } from '@todoer/core';
import {
  addCommand, addLineCommands, choose, clear, cut, deadlineFields, draftOf, dueFields, editCommands, editText, ignore, newDraft,
  pastedLines, dateFields, kindFields, removeAlert, resolve, setAsDeadline,
} from '../src/quickadd/draft.ts';
import type { Draft } from '../src/quickadd/draft.ts';
import { placeOptions } from '../src/quickadd/MovePicker.tsx';
import {
  addMonth, alertLabel, dueOn, monthDays, onBaseDay, readTime, repeatChoices, setDay, setTime, shortDay,
} from '../src/quickadd/when.ts';

const now: Now = { date: '2026-03-11', time: '10:00' }; // a Wednesday
const clock = new ClockSource('test', () => 1_000);
let ids = 0;
const newId = (): string => `n${++ids}`;
const ctx = { now, nowIso: '2026-03-11T14:00:00.000Z', clock, newId };
const run = (state: State, ...commands: Command[]): State =>
  applyPatches(state, execute(state, { type: 'batch', commands }, ctx).patches);

const state = run(emptyState(),
  { type: 'project.add', id: 'inbox', name: 'Inbox', isInbox: true },
  { type: 'project.add', id: 'work', name: 'Work' },
  { type: 'project.add', id: 'home', name: 'Home' },
  { type: 'section.add', id: 'calls', projectId: 'work', name: 'Calls' },
  { type: 'section.add', id: 'mail', projectId: 'work', name: 'Mail' },
  { type: 'task.add', id: 'monday', title: 'Read Monday report', projectId: 'work', due: dueOn('2026-03-20') },
  { type: 'task.add', id: 'timed', title: 'Timed', projectId: 'work', due: dueOn('2026-03-20', '09:00') },
);
const typed = (text: string, start: Parameters<typeof newDraft>[0] = {}): Draft => editText(newDraft(start, state), text, text.length);
const read = (draft: Draft) => resolve(draft, state, now);

describe('values', () => {
  it('text beats the starting values', () => {
    const r = read(typed('Call mom friday p2 #Work /Calls', { due: dueOn('2026-03-11'), priority: 3, projectId: 'home' }));
    expect(r).toMatchObject({ title: 'Call mom', priority: 2, due: { date: '2026-03-13' }, place: { projectId: 'work', sectionId: 'calls' } });
  });

  it('a chosen value takes its words out, and a date typed after it counts again', () => {
    const draft = choose(typed('Call mom tomorrow p1 5pm'), 'due', dueOn('2026-03-20'), state, now);
    expect(draft.text).toBe('Call mom p1');
    expect(read(draft)).toMatchObject({ title: 'Call mom', priority: 1, due: { date: '2026-03-20' } });
    const more = editText(draft, 'Call mom p1 friday', 18);
    expect(read(more)).toMatchObject({ title: 'Call mom', due: { date: '2026-03-13' } });
    // A time alone goes to the day that was picked.
    expect(read(editText(draft, 'Call mom p1 5pm', 15))).toMatchObject({ title: 'Call mom', due: { date: '2026-03-20T17:00' } });
    const two = choose(typed('From monday or friday'), 'due', dueOn('2026-03-20'), state, now);
    expect(read(two)).toMatchObject({ title: 'From monday or', due: { date: '2026-03-20' } });
  });

  it('a chosen project can be narrowed down by a typed section only', () => {
    const place = { projectId: 'work', sectionId: null, parentId: null };
    const draft = choose(typed('Ring #Home'), 'place', place, state, now);
    expect(draft.text).toBe('Ring');
    expect(read(editText(draft, 'Ring /Calls', 11))).toMatchObject({ title: 'Ring', place: { projectId: 'work', sectionId: 'calls' } });
    expect(read(editText(draft, 'Ring #Home', 10))).toMatchObject({ title: 'Ring #Home', place });
  });

  it('removing a chip keeps the words, also when an earlier date could take over', () => {
    const draft = clear(typed('From monday or friday'), 'due', state, now);
    expect(read(draft)).toMatchObject({ title: 'From monday or friday', due: null, tokens: [] });
    expect(read(editText(draft, `${draft.text} on mar 20`, 31)).due?.date).toBe('2026-03-20');
  });

  it('a time alone goes to the day of the list', () => {
    expect(read(typed('Dinner 7pm', { due: dueOn('2026-03-20') })).due?.date).toBe('2026-03-20T19:00');
    expect(read(typed('Dinner today 7pm', { due: dueOn('2026-03-20') })).due?.date).toBe('2026-03-11T19:00');
  });

  it('keeps the section when its own project is typed, and survives a deleted place', () => {
    const draft = typed('Ring #Work', { sectionId: 'calls' });
    expect(read(draft).place).toEqual({ projectId: 'work', sectionId: 'calls', parentId: null });
    expect(resolve(draft, run(state, { type: 'project.delete', id: 'work' }), now).place.projectId).toBe('inbox');
  });
});

describe('alerts', () => {
  it('a time brings one 30 minutes before, until it is removed', () => {
    const draft = typed('Call at 3pm');
    const { alerts } = read(draft);
    expect(alerts).toEqual([{ type: 'relative', minutesBefore: 30 }]);
    expect(read(removeAlert(draft, alerts[0]!, state, now)).alerts).toEqual([]);
    expect(read(typed('Call today')).alerts).toEqual([]);
  });

  it('removes just the one alert that was typed', () => {
    const draft = typed('Call 3pm !10 min before !1 h before');
    const after = removeAlert(draft, { type: 'relative', minutesBefore: 10 }, state, now);
    expect(read(after)).toMatchObject({ title: 'Call !10 min before', alerts: [{ minutesBefore: 60 }] });
  });

  it('gives every alert an id when saving', () => {
    const c = addCommand(typed('Call 3pm !10 min before !friday 9am'), state, now, { id: 'x', newId });
    expect(c).toMatchObject({ alerts: [{ id: expect.any(String) }, { id: expect.any(String), at: '2026-03-13T09:00' }] });
  });

  it('dueFields follows the time', () => {
    expect(dueFields({ due: null, alerts: [] }, dueOn('2026-03-20', '09:00'), newId).alerts).toHaveLength(1);
    expect(dueFields({ due: dueOn('2026-03-20', '09:00'), alerts: [] }, dueOn('2026-03-21', '09:00'), newId)).not.toHaveProperty('alerts');
    expect(dueFields({ due: dueOn('2026-03-20', '09:00'), alerts: [{ id: 'a', type: 'relative', minutesBefore: 5 }] }, null, newId).alerts).toEqual([]);
  });
});

describe('editing a task', () => {
  const open = (id: string): Draft => draftOf(state.tasks.get(id)!, state, now);
  const commands = (draft: Draft, id: string): Command[] => editCommands(draft, open(id), id, state, now, newId);

  it('does not recognize words of the stored title, and saves only changes', () => {
    const draft = open('monday');
    expect(read(draft)).toMatchObject({ title: 'Read Monday report', tokens: [], due: { date: '2026-03-20' } });
    expect(commands(draft, 'monday')).toEqual([]);
    expect(commands(editText(draft, 'Read Monday report p1', 21), 'monday'))
      .toEqual([{ type: 'task.update', id: 'monday', fields: { priority: 1 } }]);
    expect(commands(choose(draft, 'place', { projectId: 'home', sectionId: null, parentId: null }, state, now), 'monday'))
      .toMatchObject([{ type: 'task.move', projectId: 'home' }]);
  });

  it('a reminder has no date, and gets it back when it is a task again', () => {
    const kept = { ...open('monday'), reminder: true };
    const typing = editText(kept, 'Read Monday report tomorrow', 27);
    expect(read(typing)).toMatchObject({ title: 'Read Monday report tomorrow', due: null });
    expect(commands(kept, 'monday')).toEqual([
      { type: 'task.setReminder', id: 'monday', reminder: true }, { type: 'task.update', id: 'monday', fields: { due: null } },
    ]);
    expect(read({ ...typing, reminder: false })).toMatchObject({ title: 'Read Monday report', due: { date: '2026-03-12' } });
  });

  it('does not bring back an alert that was removed earlier', () => {
    expect(read(open('timed')).alerts).toEqual([]);
    expect(read(editText(open('monday'), 'Read Monday report 3pm', 22))).toMatchObject({
      due: { date: '2026-03-20T15:00' }, alerts: [{ minutesBefore: 30 }],
    });
  });
});

describe('text ranges', () => {
  it('ignored words move along and are read again once edited', () => {
    const draft = ignore(typed('Plan tomorrow'), { start: 5, end: 13 });
    expect(read(draft).due).toBeNull();
    const moved = editText(draft, 'Really plan tomorrow', 11);
    expect(read(moved)).toMatchObject({ title: 'Really plan tomorrow', due: null });
    expect(read(editText(moved, 'Really plan monday', 18)).due?.date).toBe('2026-03-16');
  });

  it('follow their words through any edit elsewhere', () => fc.assert(fc.property(
    fc.stringMatching(/^[ab ]{0,8}$/), fc.stringMatching(/^[ab ]{0,8}$/), fc.nat(8), fc.nat(8), fc.stringMatching(/^[ab ]{0,4}$/), fc.boolean(),
    (left, right, i, j, insert, inLeft) => {
      const draft = ignore({ ...typed(`${left}XYZ${right}`) }, { start: left.length, end: left.length + 3 });
      const side = inLeft ? left : right;
      const [from, to] = [Math.min(i, j, side.length), Math.min(Math.max(i, j), side.length)];
      const next = side.slice(0, from) + insert + side.slice(to);
      const text = inLeft ? `${next}XYZ${right}` : `${left}XYZ${next}`;
      const after = editText(draft, text, (inLeft ? 0 : left.length + 3) + from + insert.length);
      expect(after.ignored.map((r) => text.slice(r.start, r.end))).toEqual(['XYZ']);
    },
  )));

  it('cut takes one space along', () => {
    expect(cut(typed('a xx b'), [{ start: 2, end: 4 }]).text).toBe('a b');
    expect(cut(typed('a xx'), [{ start: 2, end: 4 }]).text).toBe('a');
    expect(cut(typed('xx a'), [{ start: 0, end: 2 }]).text).toBe('a');
  });
});

describe('dates', () => {
  it('writes dates that core reads back the same', () => {
    for (const due of [dueOn('2026-03-20'), dueOn('2026-03-20', '15:30')]) expect(parseDue(due.string, now)).toEqual(due);
  });

  it('another day keeps the time and the rule', () => {
    expect(setDay(dueOn('2026-03-20', '15:30'), '2026-03-22').date).toBe('2026-03-22T15:30');
    const weekly = parseDue('every friday at 3pm', now)!;
    expect(setDay(weekly, '2026-03-14')).toEqual({ ...weekly, date: '2026-03-14T15:00' });
  });

  it.each([
    ['every friday', 'every friday at 17:00'],
    ['every friday at 3pm', 'every friday at 17:00'],
    ['every day 9:30am', 'every day at 17:00'],
    ['every morning', 'every day at 17:00'],
    ['every 15th at 9', 'every 15th at 17:00'],
    ['every fri at 3pm ending 2026-05-01', 'every fri at 17:00 ending 2026-05-01'],
    ['every mar 14 at noon', 'every mar 14 at 17:00'],
    ['every! 3 days', 'every! 3 days at 17:00'],
  ])('another time for "%s"', (rule, wanted) => {
    const due = parseDue(rule, now)!;
    const changed = setTime(due, '17:00', now);
    expect(changed).toEqual({ date: `${due.date.slice(0, 10)}T17:00`, string: wanted, recurring: true });
    expect(nextDue(changed, now)?.date).toMatch(/T17:00$/);
    expect(setTime(changed, null, now).date).toHaveLength(10);
  });

  it('a lone time joins a repeating rule', () => {
    expect(onBaseDay(parseDue('5pm', now)!, parseDue('every friday', now), now)).toMatchObject({ recurring: true, date: '2026-03-13T17:00' });
  });

  it('repeat choices start on the chosen day', () => {
    const choices = repeatChoices(dueOn('2026-03-20', '15:00'), now);
    expect(choices.map((c) => c.due.date)).toEqual(Array(5).fill('2026-03-20T15:00'));
    expect(choices.map((c) => c.label)).toContain('Every month on the 20th');
    for (const day of ['2026-03-01', '2026-03-22', '2026-03-31', '2028-02-29']) expect(repeatChoices(dueOn(day), now)).toHaveLength(5);
  });

  it('months, times and labels', () => {
    expect(addMonth('2026-01', -1)).toBe('2025-12');
    expect(monthDays('2026-03').slice(0, 2)).toEqual(['2026-03-01', '2026-03-02']);
    expect(monthDays('2026-04')[0]).toBe('2026-03-29');
    expect(monthDays('2026-03', 1)[0]).toBe('2026-02-23');
    expect([readTime('3pm', now), readTime('15:30', now), readTime('soon', now)]).toEqual(['15:00', '15:30', null]);
    expect([0, 30, 60, 120, 90, 1440, 10080].map((minutesBefore) => alertLabel({ type: 'relative', minutesBefore }, now)))
      .toEqual(['At time of task', '30 min before', '1 hour before', '2 hours before', '90 min before', '1 day before', '1 week before']);
    expect(shortDay('2026-03-23', now.date)).toBe('Mon Mar 23');
  });
});

it('places: the Inbox first, sections under their project, words found in either name', () => {
  expect(placeOptions(state).map((o) => o.label)).toEqual(['Inbox', 'Work', 'Calls', 'Mail', 'Home']);
  expect(placeOptions(state, 'work/ca').map((o) => o.label)).toEqual(['Calls']);
});

describe('deadlines with a time', () => {
  const read = (text: string, deadline: string | null = null): string | null =>
    resolve({ ...editText(newDraft({}, state), text, text.length), deadline: { value: deadline, chosen: false } }, state, now).deadline;

  it('reads one in braces; a time alone belongs to the day already set', () => {
    expect(read('Report {fri 5pm}')).toBe('2026-03-13T17:00');
    expect(read('Report {5pm}')).toBe('2026-03-11T17:00');
    expect(read('Report {5pm}', '2026-03-20')).toBe('2026-03-20T17:00');
    expect(read('Report {fri}', '2026-03-20T17:00')).toBe('2026-03-13');
    expect(read('Report', '2026-03-20T17:00')).toBe('2026-03-20T17:00');
  });
});

describe('the deadline toggle', () => {
  const on = (draft: Draft): Draft => setAsDeadline(draft, true, state, now);
  const off = (draft: Draft): Draft => setAsDeadline(draft, false, state, now);

  it('makes typed dates the deadline, before or after typing', () => {
    const want = { title: 'Essay', due: null, deadline: '2026-03-13T17:00', asDeadline: true, alerts: [{ type: 'deadline', minutesBefore: 30 }] };
    expect(read(on(typed('Essay friday 5pm')))).toMatchObject(want);
    expect(read(editText(on(newDraft({}, state)), 'Essay friday 5pm', 16))).toMatchObject(want);
    expect(read(off(on(typed('Essay friday 5pm'))))).toMatchObject({
      title: 'Essay', due: { date: '2026-03-13T17:00' }, deadline: null, asDeadline: false, alerts: [{ type: 'relative', minutesBefore: 30 }],
    });
    expect(read(typed('Essay friday 5pm'))).toMatchObject({ due: { date: '2026-03-13T17:00' }, deadline: null });
  });

  it('takes the day of the list along, and a time alone goes to it', () => {
    const draft = on(typed('Essay', { due: dueOn('2026-03-20') }));
    expect(read(draft)).toMatchObject({ due: null, deadline: '2026-03-20' });
    expect(read(editText(draft, 'Essay 5pm', 9))).toMatchObject({ title: 'Essay', due: null, deadline: '2026-03-20T17:00' });
    expect(read(off(draft))).toMatchObject({ due: { date: '2026-03-20' }, deadline: null });
  });

  it('leaves a repeat as text', () => {
    expect(read(on(typed('Essay every friday')))).toMatchObject({ title: 'Essay every friday', due: null, deadline: null });
  });

  it('goes on by braces, which have the say over other dates, and off again', () => {
    const draft = typed('Essay tomorrow {mar 20}', { due: dueOn('2026-03-11') });
    expect(read(draft)).toMatchObject({ title: 'Essay tomorrow', due: null, deadline: '2026-03-20', asDeadline: true });
    expect(read(off(typed('Essay {mar 20}')))).toMatchObject({ title: 'Essay', due: { date: '2026-03-20' }, deadline: null, asDeadline: false });
  });

  it('typed alerts count from the deadline and can be removed', () => {
    const draft = on(typed('Essay friday 5pm !1 hour before'));
    expect(read(draft).alerts).toEqual([{ type: 'deadline', minutesBefore: 60 }]);
    expect(read(removeAlert(draft, { type: 'deadline', minutesBefore: 60 }, state, now)).alerts).toEqual([]);
  });

  it('works on a task that is there, and only says what changed', () => {
    const s = run(state,
      { type: 'task.add', id: 'dl', title: 'Hand in by friday', projectId: 'work', deadline: '2026-03-20' },
      { type: 'task.add', id: 'rep', title: 'Rent', projectId: 'work', due: parseDue('every friday', now)! });
    const first = draftOf(s.tasks.get('dl')!, s, now);
    const fields = (draft: Draft): unknown => editCommands(draft, first, 'dl', s, now, newId);
    expect(fields(first)).toEqual([]);
    expect(fields(editText(first, 'Hand in by friday 5pm', 21))).toMatchObject([{ fields: { deadline: '2026-03-20T17:00', alerts: [{ type: 'deadline', minutesBefore: 30 }] } }]);
    expect(fields(setAsDeadline(first, false, s, now))).toMatchObject([{ fields: { due: { date: '2026-03-20' }, deadline: null } }]);
    expect(resolve(draftOf(s.tasks.get('rep')!, s, now), s, now)).toMatchObject({ asDeadline: false, due: { recurring: true } });
  });

  it('only some kinds of words when asked', () => {
    expect(resolve(typed('Call p1 #Work 5pm !fri 9am'), state, now, ['due', 'deadline']))
      .toMatchObject({ title: 'Call p1 #Work !fri 9am', priority: 4, due: { date: '2026-03-11T17:00' } });
  });

  it('kindFields and dateFields keep the time and the alerts', () => {
    const alerts = [{ id: 'a', type: 'relative' as const, minutesBefore: 30 }, { id: 'b', type: 'deadline' as const, minutesBefore: 30 }];
    const timed = { due: dueOn('2026-03-20', '09:00'), deadline: null, alerts };
    expect(kindFields(timed, true)).toEqual({ due: null, deadline: '2026-03-20T09:00', alerts: [{ id: 'a', type: 'deadline', minutesBefore: 30 }] });
    const deadline = { due: null, deadline: '2026-03-20T09:00', alerts: [alerts[1]!] };
    expect(kindFields(deadline, false)).toEqual({ due: dueOn('2026-03-20', '09:00'), deadline: null, alerts: [{ id: 'b', type: 'relative', minutesBefore: 30 }] });
    expect(kindFields(deadline, true)).toBeNull();
    expect(kindFields({ due: null, deadline: null, alerts: [] }, true)).toBeNull();
    expect(kindFields({ due: parseDue('every day', now), deadline: null, alerts: [] }, true)).toBeNull();
    expect(dateFields(deadline, dueOn('2026-03-21', '09:00'), newId)).toEqual({ deadline: '2026-03-21T09:00' });
    expect(dateFields(deadline, null, newId)).toEqual({ deadline: null, alerts: [] });
    expect(dateFields(deadline, parseDue('every day at 9am', now), newId)).toMatchObject({ due: { recurring: true }, deadline: null });
  });
});

describe('alerts before the deadline', () => {
  const alert = (minutesBefore: number) => ({ id: `d${minutesBefore}`, type: 'deadline' as const, minutesBefore });

  it('are read, named, and go when the deadline goes', () => {
    const draft = typed('Tax {mar 20 5pm} !1 day before deadline !30 min before deadline');
    expect(read(draft).alerts.map((a) => alertLabel(a, now))).toEqual(['1 day before deadline', '30 min before deadline']);
    const picked = choose(typed('Tax {mar 20}'), 'alerts', [alert(1440)], state, now);
    expect(read(picked).alerts).toEqual([alert(1440)]);
    expect(read(clear(picked, 'deadline', state, now)).alerts).toEqual([]);
    expect(alertLabel(alert(0), now)).toBe('On the deadline');
  });

  it('only whole days count back from a deadline without a time', () => {
    const alerts = [alert(30), alert(1440), alert(0), { id: 'r', type: 'relative' as const, minutesBefore: 30 }];
    expect(deadlineFields({ deadline: null, alerts }, '2026-03-20T17:00', newId)).toEqual({ deadline: '2026-03-20T17:00' });
    expect(deadlineFields({ deadline: null, alerts }, '2026-03-20', newId)).toEqual({ deadline: '2026-03-20', alerts: alerts.slice(1) });
    expect(deadlineFields({ deadline: null, alerts }, null, newId)).toEqual({ deadline: null, alerts: [alerts[3]] });
  });

  it('stay when the task loses its date', () => {
    const alerts = [alert(1440), { id: 'r', type: 'relative' as const, minutesBefore: 30 }];
    expect(dueFields({ due: dueOn('2026-03-20', '09:00'), alerts }, null, newId)).toEqual({ due: null, alerts: [alerts[0]] });
  });
});

describe('several pasted lines', () => {
  const titles = (text: string) => pastedLines(text);

  it('drops empty lines and list marks', () => {
    expect(titles('- eggs\r\n* milk\n\n  • bread \n- [ ] tea\n[x] salt')).toEqual(['eggs', 'milk', 'bread', 'tea', 'salt']);
    expect(titles('1. Pack\n2) Leave\n10. Rest')).toEqual(['Pack', 'Leave', 'Rest']);
    expect(titles('3. Avenue\nCall Bo')).toEqual(['3. Avenue', 'Call Bo']);
    expect(titles('-5 degrees\n*bold* text\n-')).toEqual(['-5 degrees', '*bold* text', '-']);
    expect(titles('one line\n')).toEqual(['one line']);
  });

  const add = (lines: string[], start: Parameters<typeof newDraft>[0] = {}, change: (d: Draft) => Draft = (d) => d) =>
    addLineCommands(change(newDraft(start, state)), lines, state, now, { position: start.position, newId });

  it('reads each line and keeps the chips for all', () => {
    const made = add(['Call Ann tomorrow', 'Write Bo p1 #Home', 'Tomorrow'], { projectId: 'work', due: dueOn('2026-03-20') }, (d) => ({ ...d, description: 'about it' }));
    expect(made).toMatchObject([
      { title: 'Call Ann', due: { date: '2026-03-12' }, projectId: 'work', description: 'about it' },
      { title: 'Write Bo', due: { date: '2026-03-20' }, priority: 1, projectId: 'home', description: '' },
      { title: 'Tomorrow', due: { date: '2026-03-20' }, projectId: 'work' },
    ]);
  });

  it('gives each task its own copy of a picked alert', () => {
    const made = add(['a', 'b'], {}, (d) => choose(d, 'alerts', [{ id: 'x', type: 'absolute', at: '2026-03-20T09:00' }], state, now));
    expect(made.map((c) => c.alerts)).toMatchObject([[{ at: '2026-03-20T09:00' }], [{ at: '2026-03-20T09:00' }]]);
    expect(new Set(made.flatMap((c) => c.alerts!.map((a) => a.id))).size).toBe(2);
  });

  it('keeps the order of the lines wherever they go', () => {
    const order = (position?: Parameters<typeof newDraft>[0]['position']): string => {
      const made = add(['a', 'b #Home', 'c'], { projectId: 'work', position });
      const after = run(state, ...made);
      return [...after.tasks.values()].filter((t) => t.projectId === 'work').sort((x, y) => (x.order < y.order ? -1 : 1)).map((t) => t.title).join(' ');
    };
    expect(order()).toBe('Read Monday report Timed a c');
    expect(order('top')).toBe('a c Read Monday report Timed');
    expect(order({ after: 'monday' })).toBe('Read Monday report a c Timed');
    expect(order({ before: 'timed' })).toBe('Read Monday report a c Timed');
  });
});
