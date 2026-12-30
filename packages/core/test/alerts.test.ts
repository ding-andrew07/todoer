import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { alertBody, alertTime, openAlerts } from '../src/alerts.ts';
import { applyPatches, ClockSource, emptyState, execute } from '../src/store.ts';
import type { Command } from '../src/store.ts';
import type { Alert, Due, State } from '../src/types.ts';

const NY = 'America/New_York';
const due = (date: string): Due => ({ date, string: date, recurring: false });
const before = (minutesBefore: number): Alert => ({ id: `r${minutesBefore}`, type: 'relative', minutesBefore });
const beforeDeadline = (minutesBefore: number): Alert => ({ id: `d${minutesBefore}`, type: 'deadline', minutesBefore });
const fixed = (at: string): Alert => ({ id: `a${at}`, type: 'absolute', at });
const utc = (ms: number | null): string => new Date(ms!).toISOString().slice(0, 16);

describe('alertTime', () => {
  const at = (when: string, zone: string): string => utc(alertTime(fixed(when), { due: null, deadline: null }, zone));

  it('reads local times in the given zone', () => {
    expect(at('2026-12-25T09:00', NY)).toBe('2026-12-25T14:00');
    expect(at('2026-07-01T09:00', NY)).toBe('2026-07-01T13:00');
    expect(at('2026-12-25T09:00', 'Asia/Kathmandu')).toBe('2026-12-25T03:15');
    expect(at('2026-12-25T09:00', 'UTC')).toBe('2026-12-25T09:00');
    expect(utc(alertTime(before(30), { due: due('2026-12-25T00:10'), deadline: null }, NY))).toBe('2026-12-25T04:40');
    expect(alertTime(before(30), { due: null, deadline: null }, NY)).toBeNull();
    expect(() => alertTime(fixed('2026-12-25T09:00'), { due: null, deadline: null }, 'Nowhere/Town')).toThrow(RangeError);
  });

  it('counts back from 9:00 without a time', () => {
    expect(utc(alertTime(before(0), { due: due('2026-12-25'), deadline: null }, NY))).toBe('2026-12-25T14:00');
    expect(utc(alertTime(before(90), { due: due('2026-12-25'), deadline: null }, NY))).toBe('2026-12-25T12:30');
  });

  it('counts back from the deadline, not from the date', () => {
    const task = { due: due('2026-12-20T08:00'), deadline: '2026-12-25' };
    expect(utc(alertTime(beforeDeadline(1440), task, NY))).toBe('2026-12-24T14:00');
    expect(utc(alertTime(beforeDeadline(0), task, NY))).toBe('2026-12-25T14:00');
    expect(utc(alertTime(beforeDeadline(60), { due: null, deadline: '2026-12-25T17:00' }, NY))).toBe('2026-12-25T21:00');
    expect(alertTime(beforeDeadline(0), { ...task, deadline: null }, NY)).toBeNull();
  });

  it('handles the hour the clocks skip and the one they repeat', () => {
    // New York 2026: 2:00 becomes 3:00 on March 8, 2:00 becomes 1:00 on November 1.
    expect(at('2026-03-08T01:59', NY)).toBe('2026-03-08T06:59');
    expect(at('2026-03-08T02:30', NY)).toBe('2026-03-08T07:30');
    expect(at('2026-03-08T03:00', NY)).toBe('2026-03-08T07:00');
    expect(at('2026-11-01T00:30', NY)).toBe('2026-11-01T04:30');
    expect(at('2026-11-01T01:30', NY)).toBe('2026-11-01T05:30');
    expect(at('2026-11-01T02:00', NY)).toBe('2026-11-01T07:00');
    // Half an hour, on the southern side.
    expect(at('2026-04-05T01:45', 'Australia/Lord_Howe')).toBe('2026-04-04T14:45');
    expect(at('2026-04-05T02:00', 'Australia/Lord_Howe')).toBe('2026-04-04T15:30');
  });

  it('keeps the time of day for whole days, and real time for the rest', () => {
    expect(utc(alertTime(before(1440), { due: due('2026-03-08T09:00'), deadline: null }, NY))).toBe('2026-03-07T14:00');
    expect(utc(alertTime(before(1440), { due: due('2026-11-02'), deadline: null }, NY))).toBe('2026-11-01T14:00');
    expect(utc(alertTime(before(120), { due: due('2026-03-08T04:00'), deadline: null }, NY))).toBe('2026-03-08T06:00');
    expect(utc(alertTime(before(1440 + 60), { due: due('2026-03-08T09:00'), deadline: null }, NY))).toBe('2026-03-07T13:00');
  });

  it("agrees with JavaScript's own clock in the zone of this computer", () => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return fc.assert(fc.property(fc.integer({ min: 0, max: 40 * 365 * 24 * 60 }), (minutes) => {
      const text = utc(Date.UTC(2000, 0, 1) + minutes * 60_000);
      const [y, mo, d, h, mi] = text.split(/[-T:]/).map(Number) as [number, number, number, number, number];
      expect(alertTime(fixed(text), { due: null, deadline: null }, zone)).toBe(new Date(y, mo - 1, d, h, mi).getTime());
    }), { numRuns: 500 });
  });
});

describe('openAlerts', () => {
  const run = (state: State, ms: number, ...commands: Command[]): State => execute(state, { type: 'batch', commands }, {
    now: { date: '2026-12-25', time: '09:00' }, nowIso: '2026-12-25T14:00:00Z', clock: new ClockSource('t', () => ms), newId: () => 'n',
  }).state;
  const base = run(emptyState(), 1000,
    { type: 'project.add', id: 'p', name: 'P' }, { type: 'project.add', id: 'q', name: 'Q' },
    { type: 'task.add', id: 'a', title: 'A', projectId: 'p', due: due('2026-12-25T15:00'), alerts: [before(30), fixed('2026-12-25T14:30'), before(0)] },
    { type: 'task.add', id: 'done', title: 'Done', projectId: 'p', alerts: [fixed('2026-12-25T14:30')] }, { type: 'task.complete', id: 'done' },
    { type: 'task.add', id: 'gone', title: 'Gone', projectId: 'p', alerts: [fixed('2026-12-25T14:30')] }, { type: 'task.delete', id: 'gone' },
    { type: 'task.add', id: 'archived', title: 'Archived', projectId: 'q', alerts: [fixed('2026-12-25T14:30')] }, { type: 'project.archive', id: 'q' },
    { type: 'task.add', id: 'undated', title: 'Undated', projectId: 'p', alerts: [before(30)] },
  );
  const show = (state: State, zone = NY): string[] => openAlerts(state, zone).map((a) => `${a.taskId} ${utc(a.at)}`);

  it('has one per open task and moment, in the given zone', () => {
    expect(show(base)).toEqual(['a 2026-12-25T19:30', 'a 2026-12-25T20:00']);
    expect(show(base, 'Asia/Tokyo')).toEqual(['a 2026-12-25T05:30', 'a 2026-12-25T06:00']);
    expect(openAlerts(base, NY)[0]).toMatchObject({ title: 'A', due: { date: '2026-12-25T15:00' } });
  });

  it('follows a task to where it is shown', () => {
    const inInbox = run(emptyState(), 1000,
      { type: 'project.add', id: 'inbox', name: 'Inbox', isInbox: true }, { type: 'project.add', id: 'td-inbox', name: 'Inbox', isInbox: true },
      { type: 'task.add', id: 'call', title: 'Call', projectId: 'inbox', alerts: [fixed('2026-12-25T14:30')] },
      { type: 'section.add', id: 's', projectId: 'td-inbox', name: 'S' },
      { type: 'task.add', id: 'shelved', title: 'Shelved', sectionId: 's', alerts: [fixed('2026-12-25T14:30')] }, { type: 'section.archive', id: 's' },
    );
    // What makes one Inbox out of two after a phone and an imported list were joined.
    const joined = applyPatches(inInbox, [{ type: 'project', id: 'inbox', fields: { deleted: true }, clock: '000000000002000-00000-x' }]);
    expect(show(joined)).toEqual(['call 2026-12-25T19:30']);
  });

  it('moves along with the deadline and tells of it', () => {
    const s = run(emptyState(), 1000, { type: 'project.add', id: 'p', name: 'P' },
      { type: 'task.add', id: 'tax', title: 'Tax', projectId: 'p', due: due('2026-12-28'), deadline: '2027-01-10', alerts: [beforeDeadline(1440), before(0)] });
    const at = { date: '2027-01-09', time: '09:00' };
    expect(show(s)).toEqual(['tax 2027-01-09T14:00', 'tax 2026-12-28T14:00']);
    expect(openAlerts(s, NY).map((a) => alertBody(a, at))).toEqual(['Deadline: Tomorrow', 'Dec 28 2026']);
    const moved = run(s, 5000, { type: 'task.update', id: 'tax', fields: { deadline: '2027-01-12' } });
    expect(show(moved)).toEqual(['tax 2027-01-11T14:00', 'tax 2026-12-28T14:00']);
    expect(openAlerts(moved, NY).map((a) => a.setAt)).toEqual([5000, 1000]);
    expect(alertBody({ due: null, deadline: '2027-01-09T15:00', forDeadline: false }, at)).toBe('Deadline: Today 3:00 PM');
    expect(alertBody({ due: null, deadline: null, forDeadline: false }, at)).toBe('');
  });

  it('tells when an alert got its present time', () => {
    const setAt = (state: State): number[] => openAlerts(state, NY).map((a) => a.setAt);
    const moved = run(base, 5000, { type: 'task.update', id: 'a', fields: { due: due('2026-12-26T15:00') } });
    // The fixed one does not depend on the due date.
    expect(show(moved)).toEqual(['a 2026-12-26T19:30', 'a 2026-12-25T19:30', 'a 2026-12-26T20:00']);
    expect(setAt(moved)).toEqual([5000, 1000, 5000]);
    expect(setAt(run(base, 6000, { type: 'task.update', id: 'a', fields: { title: 'B' } }))).toEqual([1000, 1000]);
  });
});
