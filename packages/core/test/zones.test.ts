import { describe, expect, it } from 'vitest';
import { alertTime, openAlerts } from '../src/alerts.ts';
import { diffProject, renderProject } from '../src/markdown.ts';
import { applyPatches, ClockSource, emptyState, execute } from '../src/store.ts';
import type { Command } from '../src/store.ts';
import type { Patch, State } from '../src/types.ts';
import { localizer, mergeDeadlines, nextDueIn, nowIn, pinOldTimes, pinPatches, toLocal, toMoment } from '../src/zones.ts';

const NY = 'America/New_York';
const PARIS = 'Europe/Paris';
const clock = new ClockSource('t', () => 1000);
let n = 0;

/** What a client does with a command, at a moment and in a zone. */
function act(state: State, iso: string, timeZone: string, command: Command): State {
  const { patches } = execute(localizer()(state, timeZone), command, {
    now: nowIn(Date.parse(iso), timeZone), nowIso: iso, clock, newId: () => `n${++n}`, timeZone,
  });
  return applyPatches(state, pinPatches(patches, timeZone));
}
const seen = (state: State, timeZone: string) => localizer()(state, timeZone).tasks.get('t')!;
const add = (fields: object, timeZone = NY): State =>
  act(emptyState(), '2027-01-04T12:00:00Z', timeZone, { type: 'task.add', id: 't', title: 'T', projectId: 'p', ...fields });

describe('moments', () => {
  it('converts both ways and leaves whole days and nonsense alone', () => {
    expect(toMoment('2027-01-05T08:00', NY)).toBe('2027-01-05T13:00Z');
    expect(toLocal('2027-01-05T13:00Z', PARIS)).toBe('2027-01-05T14:00');
    expect(toLocal('2027-01-05T13:00Z', 'Asia/Tokyo')).toBe('2027-01-05T22:00');
    for (const text of ['2027-01-05', '2027-01-05T13:00Z', '2027-02-30T08:00', 'x']) expect(toMoment(text, NY)).toBe(text);
    expect(toLocal('2027-01-05', PARIS)).toBe('2027-01-05');
  });

  it('shows a task made in New York at the same moment in Paris', () => {
    const state = add({
      due: { date: '2027-01-05T20:00', string: 'x', recurring: false }, deadline: '2027-01-06T08:00',
      alerts: [{ id: 'a', type: 'absolute', at: '2027-01-05T07:00' }, { id: 'b', type: 'relative', minutesBefore: 30 }],
    });
    expect(state.tasks.get('t')!.due).toEqual({ date: '2027-01-06T01:00Z', string: 'x', recurring: false });
    expect(seen(state, PARIS)).toMatchObject({
      due: { date: '2027-01-06T02:00' }, deadline: '2027-01-06T14:00', alerts: [{ at: '2027-01-05T13:00' }, { minutesBefore: 30 }],
    });
    expect(seen(state, NY).due!.date).toBe('2027-01-05T20:00');
    const times = (zone: string): number[] => openAlerts(state, zone).map((a) => a.at);
    expect(times(PARIS)).toEqual(times(NY));
    expect(times(NY)).toEqual([Date.parse('2027-01-05T12:00Z'), Date.parse('2027-01-06T00:30Z')]);
    expect(openAlerts(state, PARIS)[0]!.due!.date).toBe('2027-01-06T02:00');
  });

  it('keeps the exact moment in the hour the clocks repeat', () => {
    const task = { due: { date: '2026-11-01T06:30Z', string: '', recurring: false }, deadline: null };
    expect(alertTime({ id: 'a', type: 'relative', minutesBefore: 0 }, task, NY)).toBe(Date.parse('2026-11-01T06:30Z'));
  });

  it('keeps the identity of what did not change', () => {
    const state = add({ due: { date: '2027-01-05T08:00', string: 'x', recurring: false } });
    const local = localizer();
    const first = local(state, NY);
    expect(local(state, NY)).toBe(first);
    const next = local(act(state, '2027-01-04T12:00:00Z', NY, { type: 'task.add', id: 'u', title: 'U', projectId: 'p' }), NY);
    expect(next.tasks.get('t')).toBe(first.tasks.get('t'));
    expect(local(state, PARIS).tasks.get('t')!.due!.date).toBe('2027-01-05T14:00');
  });
});

describe('repeating rules', () => {
  const daily = { date: '2027-01-05T08:00', string: 'every day at 8am', recurring: true };

  it('go by the clock of their own zone, also across a clock change there', () => {
    let state = add({ due: daily });
    expect(state.tasks.get('t')!.due).toEqual({ ...daily, date: '2027-01-05T13:00Z', zone: NY });
    expect(seen(state, NY).due).toEqual(daily);
    expect(seen(state, PARIS).due).toEqual({ ...daily, date: '2027-01-05T14:00', zone: NY });
    state = act(state, '2027-01-05T13:05:00Z', PARIS, { type: 'task.complete', id: 't' });
    expect(state.tasks.get('t')!.due).toEqual({ ...daily, date: '2027-01-06T13:00Z', zone: NY });
    expect([...state.completions.values()]).toMatchObject([{ id: 't@2027-01-05T13:00Z', dueDate: '2027-01-05T13:00Z' }]);
    // New York changes its clocks on March 14, Paris on March 28.
    state = act(state, '2027-03-13T20:00:00Z', PARIS, { type: 'task.complete', id: 't' });
    expect(state.tasks.get('t')!.due!.date).toBe('2027-03-14T12:00Z');
    expect(seen(state, PARIS).due!.date).toBe('2027-03-14T13:00');
  });

  it('keep their weekday when it is another day here', () => {
    const due = { date: '2027-01-09T05:00', string: 'every friday at 11pm', recurring: true, zone: NY };
    expect(nextDueIn(due, { date: '2027-01-09', time: '06:00' }, PARIS)).toEqual({ ...due, date: '2027-01-16T05:00' });
  });

  it('keep their zone when the Markdown file postpones one', () => {
    const state = applyPatches(add({ due: daily }), [{ type: 'project', id: 'p', fields: { name: 'P' }, clock: clock.next() }]);
    const local = localizer()(state, PARIS);
    const base = renderProject(local, 'p');
    expect(base).toContain('(due: every day at 8am | next: 2027-01-05T14:00)');
    const { commands, errors } = diffProject(base, base.replace('01-05T14', '01-07T14'), local, { date: '2027-01-04', time: '13:00' });
    expect(errors).toEqual([]);
    const after = act(state, '2027-01-04T12:00:00Z', PARIS, { type: 'batch', commands });
    expect(after.tasks.get('t')!.due).toEqual({ ...daily, date: '2027-01-07T13:00Z', zone: NY });
  });
});

describe('mergeDeadlines', () => {
  const made = (fields: object): State => applyPatches(emptyState(), [{ type: 'task', id: 't', clock: '000000000001000-00000-old', fields }]);
  const due = (date: string, recurring = false) => ({ date, string: 'x', recurring });
  const merged = (fields: object, zone = NY) => {
    const state = made(fields);
    return applyPatches(state, mergeDeadlines(state, zone)).tasks.get('t')!;
  };

  it('makes a task with both on one day a deadline, with the time and alerts of the date', () => {
    expect(merged({ due: due('2027-01-05'), deadline: '2027-01-05' })).toMatchObject({ due: null, deadline: '2027-01-05' });
    const alerts = [{ id: 'a', type: 'relative', minutesBefore: 30 }, { id: 'b', type: 'deadline', minutesBefore: 30 }, { id: 'c', type: 'absolute', at: '2027-01-26T14:00Z' }];
    // 9 in the morning in Shanghai is the evening before in UTC.
    expect(merged({ due: due('2027-01-27T01:00Z'), deadline: '2027-01-27', alerts }, 'Asia/Shanghai')).toMatchObject({
      due: null, deadline: '2027-01-27T01:00Z', alerts: [{ id: 'a', type: 'deadline', minutesBefore: 30 }, { id: 'c' }],
    });
    expect(merged({ due: due('2027-01-05T13:00Z'), deadline: '2027-01-05T22:00Z' }).deadline).toBe('2027-01-05T22:00Z');
  });

  it('leaves alone two days, repeats, finished and deleted tasks, and does nothing twice', () => {
    const same = { due: due('2027-01-05'), deadline: '2027-01-05' };
    for (const fields of [
      { ...same, deadline: '2027-01-06' }, { ...same, due: due('2027-01-05', true) }, { ...same, completedAt: '2027-01-01T00:00:00Z' },
      { ...same, deleted: true }, { ...same, due: null }, { ...same, deadline: null },
    ]) expect(mergeDeadlines(made(fields), NY)).toEqual([]);
    const state = made(same);
    const patches = mergeDeadlines(state, NY);
    expect(patches).toEqual(mergeDeadlines(state, NY));
    expect(mergeDeadlines(applyPatches(state, patches), NY)).toEqual([]);
  });
});

describe('pinOldTimes', () => {
  const old: Patch = {
    type: 'task', id: 't', clock: '000000000001000-00000-old',
    fields: { due: { date: '2027-01-05T08:00', string: 'every day at 8am', recurring: true }, deadline: '2027-01-06', alerts: [{ id: 'a', type: 'absolute', at: '2027-01-05T07:00' }] },
  };

  it('turns old times into moments once, the same on every device, and loses to a later edit', () => {
    const state = applyPatches(emptyState(), [old]);
    const patches = pinOldTimes(state, NY);
    expect(patches).toEqual(pinOldTimes(state, NY));
    const pinned = applyPatches(state, patches);
    expect(pinned.tasks.get('t')).toMatchObject({
      due: { date: '2027-01-05T13:00Z', zone: NY }, deadline: '2027-01-06', alerts: [{ at: '2027-01-05T12:00Z' }],
    });
    expect(pinOldTimes(pinned, NY)).toEqual([]);
    const edit: Patch = { type: 'task', id: 't', fields: { due: null }, clock: '000000000001001-00000-phone' };
    expect(applyPatches(pinned, [edit]).tasks.get('t')!.due).toBeNull();
  });

  it('gives up on times that do not exist', () => {
    const state = applyPatches(emptyState(), [{ type: 'task', id: 't', fields: { deadline: '2027-02-30T08:00' }, clock: '000000000001000-00000-x' }]);
    expect(pinOldTimes(state, NY)).toEqual([]);
  });
});
