import { readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { describe, expect, it, test } from 'vitest';
import { addDays, diffDays, findDue, formatDue, nextDue, nextOccurrences, parseDue, weekday } from '../src/dates.ts';
import type { Now } from '../src/dates.ts';
import { parseQuickAdd } from '../src/quickadd.ts';
import type { Due } from '../src/types.ts';

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../../tests/fixtures/${name}`, import.meta.url), 'utf8'));
const at = (s: string): Now => ({ date: s.slice(0, 10), time: s.slice(11, 16) || '00:00' });

interface Recorded {
  phrase: string;
  error?: string;
  due?: { date: string; string: string; is_recurring: boolean } | null;
}
const dates: { now: string; results: Recorded[] } = fixture('todoist-dates.json');
const completions: { now: string; results: { string: string; before: string; after: string }[] } =
  fixture('todoist-completions.json');
const NOW = at(dates.now);
const on = (phrase: string, now: Now = NOW): string | null => parseDue(phrase, now)?.date ?? null;
const repeat = (string: string, date: string): Due => ({ date, string, recurring: true });
const next = (string: string, date: string, now: string): string | null =>
  nextDue(repeat(string, date), at(now))?.date ?? null;

/** Every fixture phrase we answer differently from Todoist, with our answer and why. */
const EXCEPTIONS: Record<string, { date: string | null; why: string }> = {
  '15': { date: null, why: 'a bare number is far more often a quantity than a date' },
  '32nd': { date: null, why: 'no such day; Todoist clamps it to the 31st' },
  'every feb 29': { date: '2027-02-28', why: 'accepted; uses the last day of February like "every 31" does' },
  'every feb 29 starting jan 1 2027': { date: '2027-02-28', why: 'as "every feb 29"' },
  someday: { date: null, why: 'not a date; Todoist invents one two months away' },
  '25:00': { date: null, why: 'not a time' },
  '13pm': { date: null, why: 'not a time' },
  'in 2 hours': { date: '2026-12-25T11:20', why: 'minute precision, Todoist keeps seconds' },
  'in 30 minutes': { date: '2026-12-25T09:50', why: 'minute precision, Todoist keeps seconds' },
  'every hour': { date: '2026-12-25T09:20', why: 'minute precision, Todoist keeps seconds' },
  'every 2 hours': { date: '2026-12-25T09:20', why: 'minute precision, Todoist keeps seconds' },
};

describe('recorded Todoist phrases', () => {
  test.each(dates.results.filter((r) => !(r.phrase in EXCEPTIONS)))('$phrase', ({ phrase, due }) => {
    const want = due
      ? { date: due.date.replace(/(T\d\d:\d\d):00$/, '$1'), string: due.string, recurring: due.is_recurring }
      : null;
    expect(parseDue(phrase, NOW)).toEqual(want);
  });

  test.each(Object.entries(EXCEPTIONS))('deliberately different: %s', (phrase, { date }) => {
    const recorded = dates.results.find((r) => r.phrase === phrase);
    expect(recorded).toBeDefined();
    expect(on(phrase)).toBe(date);
    // An exception that no longer differs should be removed from the table.
    expect(date).not.toBe(recorded!.due?.date.replace(/(T\d\d:\d\d):00$/, '$1') ?? null);
  });

  test.each(completions.results)('completing "$string" due $before', ({ string, before, after }) => {
    expect(next(string, before.slice(0, 16), completions.now)).toBe(after.slice(0, 16));
  });
});

describe('calendar helpers', () => {
  it('agrees with the platform calendar', () => {
    return fc.assert(
      fc.property(fc.integer({ min: -100000, max: 200000 }), fc.integer({ min: -5000, max: 5000 }), (day, n) => {
        const native = (d: number) => new Date(d * 86400000);
        const date = native(day).toISOString().slice(0, 10);
        const moved = native(day + n).toISOString().slice(0, 10);
        expect(addDays(date, n)).toBe(moved);
        expect(diffDays(moved, date)).toBe(n);
        expect(weekday(date)).toBe(native(day).getUTCDay());
      }),
    );
  });
});

describe('one-off dates', () => {
  test.each([
    ['2027-01-31T10:00', 'next month', '2027-02-28'],
    ['2028-01-31T10:00', 'next month', '2028-02-29'],
    ['2027-02-10T10:00', 'end of month', '2027-02-28'],
    ['2028-02-10T10:00', 'last day', '2028-02-29'],
    ['2027-02-01T10:00', '30th', '2027-03-30'],
    ['2027-01-31T10:00', '30th', '2027-03-30'],
    ['2028-02-29T10:00', 'next year', '2029-02-28'],
    ['2027-03-01T10:00', 'feb 29', '2028-02-29'],
    ['2026-12-31T23:59', 'tomorrow', '2027-01-01'],
    ['2026-12-31T23:59', 'in 2 minutes', '2027-01-01T00:01'],
    ['2027-01-01T00:00', 'yesterday', '2026-12-31'],
    ['2026-12-28T08:00', 'next week', '2027-01-04'],
    ['2026-12-27T08:00', 'next week', '2026-12-28'],
    ['2026-12-27T08:00', 'weekend', '2026-12-27'],
    ['2026-12-27T08:00', 'next weekend', '2027-01-02'],
    ['2026-12-25T09:20', 'fri 8am', '2027-01-01T08:00'],
    ['2026-12-25T21:00', 'at 8', '2026-12-26T08:00'],
    ['2026-12-25T07:00', 'at 8', '2026-12-25T08:00'],
    ['2026-12-25T15:00', '3pm', '2026-12-25T15:00'],
    ['2026-12-25T15:01', '3pm', '2026-12-26T15:00'],
    ['2026-12-31T12:30', 'noon', '2027-01-01T12:00'],
    ['2026-12-25T09:20', '12am tomorrow', '2026-12-26T00:00'],
    ['2026-12-25T09:20', '12pm', '2026-12-25T12:00'],
    ['2026-12-25T09:20', 'tonight at 8', '2026-12-25T20:00'],
    ['2026-12-25T09:20', 'at 7 in the evening', '2026-12-25T19:00'],
    ['2026-12-25T09:20', '7 in the evening', '2026-12-25T19:00'],
    ['2026-12-25T09:20', 'fri the 8th', '2027-01-08'],
    ['2026-12-25T09:20', 'Friday, January 8 at 3 p.m.', '2027-01-08T15:00'],
    ['2026-12-25T09:20', 'Jan 5, 2028', '2028-01-05'],
    ['2026-12-25T09:20', 'the 5th of january', '2027-01-05'],
    ['2026-12-25T09:20', '1/5/27', '2027-01-05'],
    ['2026-12-25T09:20', '2027-01-05T14:30', '2027-01-05T14:30'],
    ['2026-12-25T09:20', 'in two weeks', '2027-01-08'],
  ])('at %s, "%s" is %s', (now, phrase, want) => {
    expect(on(phrase, at(now))).toBe(want);
  });

  test.each([
    '', ' ', 'at', 'at 24', '9:60', '0am', '1/32', '13/1', 'jan 0', 'jan 32', 'june 31', 'every 0 days', 'every feb 30',
    'every 6th friday', 'every 32', 'every day until yesterday', 'every day until 5pm', 'this', 'this 3pm', 'every 3pm',
    'next', 'last night', 'night', 'monday 3 days', 'monday tuesday', 'in 2 hours at 5pm', 'every hour at 5pm', 'every day at 9am at 10am', 'every other 5',
    'every day starting never', 'every day starting jan 3 starting jan 4', 'morning', 'in 9999 years', 'tomorrow buy milk',
  ])('rejects "%s"', (phrase) => {
    expect(parseDue(phrase, NOW)).toBeNull();
  });
});

describe('repeating rules', () => {
  test.each([
    ['every 1st and 3rd monday', '2027-01-04'],
    ['every 5, 20 jan', '2027-01-05'],
    ['every jan 5 and 20', '2027-01-05'],
    ['every month on the 15th', '2027-01-15'],
    ['weekly on tuesday', '2026-12-29'],
    ['every 2 weeks on monday', '2026-12-28'],
    ['every last day of the month', '2026-12-31'],
    ['every mon-fri at 8:30', '2026-12-28T08:30'],
    ['every evening at 8', '2026-12-25T20:00'],
    ['every two weeks', '2026-12-25'],
    ['every 3 days starting 2026-12-01', '2026-12-25'],
    ['every 3 days starting 2026-12-02', '2026-12-26'],
    ['every month starting 2026-01-31', '2026-12-31'],
  ])('%s starts %s', (phrase, want) => {
    expect(on(phrase)).toBe(want);
  });

  it('keeps the time and end date in the string', () => {
    expect(parseDue('Every day starting Jan 3 at 9am until Jan 9', NOW)).toEqual({
      date: '2027-01-03T09:00',
      string: 'every day at 09:00 ending 2027-01-09',
      recurring: true,
    });
    expect(parseDue('every day from feb 1 until jan 20', NOW)?.string).toBe('every day ending 2028-01-20');
  });

  test.each([
    // month ends, leap years, year rollover
    ['every month', '2027-01-31', '2027-01-31', '2027-02-28'],
    ['every month', '2028-01-31', '2028-01-31', '2028-02-29'],
    ['every 31', '2027-01-31', '2027-01-31', '2027-02-28'],
    ['every 31', '2027-02-28', '2027-02-28', '2027-03-31'],
    ['every last day', '2028-01-31', '2028-01-31', '2028-02-29'],
    ['every feb 29', '2027-02-28', '2027-02-28', '2028-02-29'],
    ['every year', '2028-02-29', '2028-02-29', '2029-02-28'],
    ['every quarter', '2026-11-30', '2026-11-30', '2027-02-28'],
    ['every day', '2026-12-31', '2026-12-31', '2027-01-01'],
    ['every last workday', '2026-12-31', '2026-12-31', '2027-01-29'],
    ['every 5th friday', '2027-01-29', '2027-01-29', '2027-04-30'],
    ['every weekday', '2026-12-25', '2026-12-25', '2026-12-28'],
    // done early
    ['every monday', '2026-12-28', '2026-12-25', '2027-01-04'],
    ['every 3 days', '2026-12-27', '2026-12-25', '2026-12-30'],
    ['every! 3 days', '2026-12-27', '2026-12-25', '2026-12-28'],
    ['after 3 days', '2026-12-20', '2026-12-25', '2026-12-28'],
    ['every other mon, fri', '2026-12-21', '2026-12-21', '2026-12-25'],
    ['every other mon, fri', '2026-12-25', '2026-12-25', '2027-01-04'],
    // time of day
    ['every day at 9pm', '2026-12-24T21:00', '2026-12-25T08:00', '2026-12-25T21:00'],
    ['every day at 9pm', '2026-12-25T21:00', '2026-12-25T08:00', '2026-12-26T21:00'],
    ['every! day at 9pm', '2026-12-24T21:00', '2026-12-25T08:00', '2026-12-26T21:00'],
    ['every fri at 6pm', '2026-12-18T18:00', '2026-12-25T10:00', '2026-12-25T18:00'],
    ['every fri at 6pm', '2026-12-18T18:00', '2026-12-25T18:00', '2027-01-01T18:00'],
    ['every week at 9am', '2026-12-20T09:00', '2026-12-25T10:00', '2027-01-01T09:00'],
    ['every day', '2026-12-25T07:15', '2026-12-25T10:00', '2026-12-26T07:15'],
    ['every 2 hours', '2026-12-25T09:00', '2026-12-25T09:20', '2026-12-25T11:00'],
    ['every 2 hours', '2026-12-25T05:00', '2026-12-25T23:20', '2026-12-26T01:20'],
    // the end date itself is included
    ['every day ending 2027-01-05', '2027-01-04', '2027-01-04', '2027-01-05'],
    ['every day ending 2027-01-05', '2027-01-05', '2027-01-05', null],
    ['every day ending 2027-01-05', '2027-01-02', '2027-02-01', null],
  ])('"%s" due %s, done %s, goes to %s', (string, due, now, want) => {
    expect(next(string, due, now)).toBe(want);
  });

  it('does nothing for one-off dates', () => {
    expect(nextDue({ date: '2026-12-25', string: 'today', recurring: false }, NOW)).toBeNull();
  });
});

describe('repeating rules, any date', () => {
  const day = fc.integer({ min: 0, max: 8000 }).map((n) => addDays('2020-01-01', n));
  const time = fc.tuple(fc.nat(23), fc.nat(59)).map(([h, m]) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
  const now = fc.record({ date: day, time });
  const count = fc.integer({ min: 1, max: 40 });
  const body = fc.oneof(
    fc.tuple(count, fc.constantFrom('days', 'weeks', 'months', 'quarters', 'years')).map(([n, u]) => `${n} ${u}`),
    fc.integer({ min: 1, max: 31 }).map(String),
    fc.uniqueArray(fc.constantFrom('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'), { minLength: 1 }).map((d) => d.join(', ')),
    fc.constantFrom(
      'day', 'week', 'weekday', 'weekend', 'other day', 'other friday', 'other mon, thu', 'last day', 'last friday',
      '1st monday', '5th friday', 'first workday', 'last workday', 'feb 29', '14 jan, 14 apr', '1st wed jan, 3rd thu jul',
    ),
  );
  const rule = fc
    .tuple(fc.constantFrom('every', 'every!', 'ev'), body, fc.option(time, { nil: null }))
    .map(([prefix, b, t]) => `${prefix} ${b}${t ? ` at ${t}` : ''}`);
  const minutes = fc.tuple(count, fc.constantFrom('hours', 'minutes')).map(([n, u]) => `every ${n} ${u}`);

  it('always moves strictly past both now and the current due date', () => {
    return fc.assert(
      fc.property(fc.oneof({ weight: 9, arbitrary: rule }, minutes), now, now, (text, made, done) => {
        const due = parseDue(text, made)!;
        expect(due.recurring).toBe(true);
        expect(due.date >= made.date).toBe(true);
        const after = nextDue(due, done)!;
        expect(after.date > due.date).toBe(true);
        expect(after.date.length).toBe(due.date.length);
        if (after.date.length === 10) expect(after.date > done.date).toBe(true);
        else expect(after.date > `${done.date}T${done.time}`).toBe(true);
      }),
      { numRuns: 1000 },
    );
  });

  it('keeps the same rule when its string is read again', () => {
    return fc.assert(
      fc.property(rule, now, now, day, fc.boolean(), fc.boolean(), (text, made, done, other, starts, ends) => {
        const start = other > made.date ? other : made.date;
        const phrase = text + (starts ? ` starting ${start}` : '') + (ends ? ` until ${addDays(start, 400)}` : '');
        const due = parseDue(phrase, made);
        // A rule rarer than yearly may not occur at all before the end date.
        if (!due) {
          expect(ends).toBe(true);
          return;
        }
        expect(due.string).toBe(text + (ends ? ` ending ${addDays(start, 400)}` : ''));
        const again = parseDue(due.string, made);
        if (again) {
          expect(again.string).toBe(due.string);
          expect(nextDue({ ...due, string: again.string }, done)).toEqual(nextDue(due, done));
        } else expect(ends).toBe(true);
        const after = nextDue(due, done);
        if (after && ends) expect(after.date.slice(0, 10) <= addDays(start, 400)).toBe(true);
      }),
      { numRuns: 1000 },
    );
  });

  it('never throws on arbitrary text', () => {
    const word = fc.constantFrom('every', 'at', 'on', 'last', 'jan', 'mon', '3', '31', '3rd', 'day', 'until', 'from', 'for', ',', '9am', 'in', 'night');
    return fc.assert(
      fc.property(fc.oneof(fc.string(), fc.array(word, { maxLength: 8 }).map((w) => w.join(' '))), now, (text, n) => {
        parseDue(text, n);
        const found = findDue(text, n);
        if (found) expect(parseDue(text.slice(found.start, found.end), n)).toEqual(found.due);
      }),
      { numRuns: 1000 },
    );
  });
});

describe('dates inside a sentence', () => {
  test.each([
    ['pay rent every 1st', 'every 1st', '2027-01-01'],
    ['call mom tomorrow at 3pm', 'tomorrow at 3pm', '2026-12-26T15:00'],
    ['gym mon 6pm', 'mon 6pm', '2026-12-28T18:00'],
    ['Gym Every Mon, Wed at 6pm!', 'Every Mon, Wed at 6pm', '2026-12-28T18:00'],
    ['Report (due Friday), then rest', 'Friday', '2026-12-25'],
    ['submit taxes by jan 5 2028', 'by jan 5 2028', '2028-01-05'],
    ['meds every day until jan 5 with food', 'every day until jan 5', '2026-12-25'],
    ['call tom at 3pm', 'at 3pm', '2026-12-25T15:00'],
    ['call mom on the 27th', 'on the 27th', '2026-12-27'],
    ['tomorrow buy 3 apples', 'tomorrow', '2026-12-26'],
    ['lunch on sat', 'on sat', '2026-12-26'],
    ['trip in 3 weeks maybe', 'in 3 weeks', '2027-01-15'],
    ['dinner jan 5 friends coming', 'jan 5', '2027-01-05'],
    ['stretch every 45 minutes', 'every 45 minutes', '2026-12-25T09:20'],
    ['p1 today', 'today', '2026-12-25'],
  ])('%s', (text, phrase, date) => {
    const found = findDue(text, NOW);
    expect(found && text.slice(found.start, found.end)).toBe(phrase);
    expect(found?.due.date).toBe(date);
  });

  test.each([
    'I may call the sun company', 'sat down with mom', 'buy 15 apples', 'chapter 3', 'march with them', 'wait a second',
    'the sun', 'mon petit chou', 'call tom', 'email jan at work', 'look at 3 houses', 'we sat 3 hours', 'we sat 5 minutes', "today's news",
    'add 1/2 cup sugar', '3rd attempt', 'book 3 days off', 'christmas gifts', 'first day of school', 'weekend bag',
    'monday-ish', 'room 25:00', 'someday', 'they 5 may come', 'read every 15 pages', 'no date', '',
  ])('finds nothing in "%s"', (text) => {
    expect(findDue(text, NOW)).toBeNull();
  });

  it('copes with long text', () => {
    const text = 'every 3 at mon in the last day of jan and '.repeat(60);
    const began = performance.now();
    findDue(text, NOW);
    expect(performance.now() - began).toBeLessThan(1000);
  });
});

describe('formatDue', () => {
  test.each([
    ['2026-12-25', 'Today'],
    ['2026-12-26T15:00', 'Tomorrow 3:00 PM'],
    ['2026-12-24T00:05', 'Yesterday 12:05 AM'],
    ['2026-12-31', 'Thursday'],
    ['2027-01-01T12:00', 'Jan 1 2027 12:00 PM'],
    ['2026-12-18', 'Dec 18'],
  ])('%s is "%s"', (date, want) => {
    expect(formatDue({ date, string: '', recurring: false }, NOW)).toBe(want);
  });
});

describe('24 completions in a row', () => {
  const DAY = 86400000;
  const native = (d: string) => new Date(`${d}T00:00:00Z`);
  const text = (d: Date) => d.toISOString().slice(0, 10);
  /** Written with the platform calendar, independently of dates.ts. */
  const facts = (d: Date) => {
    const day = d.getUTCDate();
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    const works = (n: number) => ![0, 6].includes(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), n)).getUTCDay());
    const workdays = Array.from({ length: last }, (_, i) => i + 1).filter(works);
    return { day, last, dow: d.getUTCDay(), month: d.getUTCMonth() + 1, workdays };
  };
  type Facts = ReturnType<typeof facts>;
  const calendar: Record<string, (f: Facts) => boolean> = {
    'every weekday': (f) => f.dow > 0 && f.dow < 6,
    'every mon, wed, fri': (f) => [1, 3, 5].includes(f.dow),
    'every mon wed fri': (f) => [1, 3, 5].includes(f.dow),
    'every tue/thu': (f) => [2, 4].includes(f.dow),
    'monday every week': (f) => f.dow === 1,
    'every 15': (f) => f.day === 15,
    'every 31': (f) => f.day === f.last,
    'every 30': (f) => f.day === Math.min(30, f.last),
    'every 2, 15, 27': (f) => [2, 15, 27].includes(f.day),
    'every last day': (f) => f.day === f.last,
    'the end of every month': (f) => f.day === f.last,
    'the 1st of every month': (f) => f.day === 1,
    'every 2nd friday': (f) => f.dow === 5 && f.day > 7 && f.day < 15,
    'every 5th friday': (f) => f.dow === 5 && f.day > 28,
    'every last friday': (f) => f.dow === 5 && f.day + 7 > f.last,
    'last friday of each month': (f) => f.dow === 5 && f.day + 7 > f.last,
    'every first workday': (f) => f.day === f.workdays[0],
    'every last workday': (f) => f.day === f.workdays.at(-1),
    'every 4th thursday in november': (f) => f.month === 11 && f.dow === 4 && f.day > 21 && f.day < 29,
    'every 14 jan, 14 apr': (f) => f.day === 14 && [1, 4].includes(f.month),
    'jan 5 every year': (f) => f.day === 5 && f.month === 1,
    'every feb 29': (f) => f.month === 2 && f.day === f.last,
  };
  const starts = ['2026-12-31T23:59', '2027-02-28T10:00', '2028-02-29T00:00', '2026-12-27T08:00'];

  const FIRST = Date.UTC(2026, 11, 1);
  const days = Array.from({ length: 30 * 366 }, (_, i) => new Date(FIRST + i * DAY)).map((d) => ({ date: text(d), ...facts(d) }));

  test.each(Object.entries(calendar))('%s', (phrase, matches) => {
    const hits = days.filter(matches).map((d) => d.date);
    const from = (d: string): string => hits.find((hit) => hit >= d)!;
    for (const start of starts) {
      for (const late of [0, 3]) {
        let due = parseDue(phrase, at(start))!;
        expect(due.date).toBe(from(start.slice(0, 10)));
        for (let i = 0; i < 24; i++) {
          const done = text(new Date(+native(due.date) + late * DAY));
          due = nextDue(due, { date: done, time: '10:00' })!;
          expect(due).toEqual({ date: from(text(new Date(+native(done) + DAY))), string: phrase, recurring: true });
        }
      }
    }
  });

  test.each([
    ['every day', 1], ['every other day', 2], ['every! 3 days', 3], ['after 3 days', 3], ['every week', 7],
    ['every other week', 14], ['every 2 weeks', 14], ['every other friday', 14], ['every 2 weeks on monday', 14],
  ])('%s keeps a gap of %i days', (phrase, gap) => {
    for (const start of starts) {
      let due = parseDue(phrase, at(start))!;
      for (let i = 0; i < 24; i++) {
        const after = nextDue(due, { date: due.date, time: '10:00' })!;
        expect(+native(after.date) - +native(due.date)).toBe(gap * DAY);
        due = after;
      }
    }
  });
});

describe('wordings that used to give a wrong or missing date', () => {
  test.each([
    ['day after tomorrow', '2026-12-27'],
    ['the day after tomorrow at 5pm', '2026-12-27T17:00'],
    ['day before yesterday', '2026-12-23'],
    ['a week from friday', '2027-01-01'],
    ['2 weeks from monday', '2027-01-11'],
    ['jan 5 monday', '2027-01-05'],
    ['the end of the month', '2026-12-31'],
    ['Dec. 27', '2026-12-27'],
    ['at 8 tonight', '2026-12-25T20:00'],
    ['8am tomorrow morning', '2026-12-26T08:00'],
    ['tomorrow at 8 at night', '2026-12-26T20:00'],
    ['the 1st of every month at 9am', '2027-01-01T09:00'],
    ['every day until the end of the month', '2026-12-25'],
  ])('%s', (phrase, want) => {
    expect(on(phrase)).toBe(want);
  });

  it('does not take a dangling "and" into a rule', () => {
    expect(parseDue('every monday and', NOW)).toBeNull();
  });
});

describe('Quick Add with real dates', () => {
  const add = (text: string) => parseQuickAdd(text, { now: NOW, projects: [], sections: [] });

  test.each([
    // whole phrases
    ['pay rent on the 1st of every month', 'pay rent', '2027-01-01', true],
    ['gas bill by the 28th of each month', 'gas bill', '2026-12-28', true],
    ['birthday jan 5 every year', 'birthday', '2027-01-05', true],
    ['yoga every mon wed fri at 7am', 'yoga', '2026-12-28T07:00', true],
    ['gym every mon/wed/fri', 'gym', '2026-12-25', true],
    ['mop every monday and feed cat', 'mop and feed cat', '2026-12-28', true],
    ['lunch @3pm', 'lunch', '2026-12-25T15:00', false],
    ['call at 3 p.m.', 'call', '2026-12-25T15:00', false],
    ['meet 3pm 2nd floor', 'meet 2nd floor', '2026-12-25T15:00', false],
    // a time apart from its day
    ['call sam tomorrow p1 5pm', 'call sam', '2026-12-26T17:00', false],
    ['2pm call with sam tomorrow', 'call with sam', '2026-12-26T14:00', false],
    ['report due tomorrow by 5pm', 'report due', '2026-12-26T17:00', false],
    ['party tonight p1 8pm', 'party', '2026-12-25T20:00', false],
    ['run every day starting jan 3 p1 9am', 'run', '2027-01-03T09:00', true],
    // a second time or a limit does not end the repeat
    ['pills every day at 9am and 9pm', 'pills and 9pm', '2026-12-26T09:00', true],
    ['standup every weekday except friday', 'standup except friday', '2026-12-25', true],
    ['drink every hour until 5pm', 'drink until 5pm', '2026-12-25T09:20', true],
    ['Meeting tomorrow 2pm, send deck before 5pm', 'Meeting, send deck before 5pm', '2026-12-26T14:00', false],
    // the last day still wins
    ['lunch today or monday', 'lunch today or', '2026-12-28', false],
    ['weekly report by monday', 'weekly report', '2026-12-28', false],
    // punctuation
    ['today: call bob', 'call bob', '2026-12-25', false],
    ['call bob - tomorrow', 'call bob', '2026-12-26', false],
  ])('%s', (text, title, date, recurring) => {
    expect(add(text)).toMatchObject({ title, due: { date, recurring } });
  });

  test.each(['last friday expenses', 'dinner photos from last sat', 'mail @bob', 'print @3d', 'email jan', 'fix 24/7 page'])(
    'leaves "%s" alone', (text) => {
      expect(add(text)).toMatchObject({ title: text, due: null });
    },
  );

  it('marks a date and its separate time as two tokens, each of which can be undone', () => {
    const text = 'call tomorrow p1 5pm';
    const due = add(text).tokens.filter((t) => t.kind === 'due');
    expect(due.map((t) => t.text)).toEqual(['tomorrow', '5pm']);
    const without = (i: number) => parseQuickAdd(text, { now: NOW, projects: [], sections: [], ignored: [due[i]!] }).due?.date;
    expect(without(0)).toBe('2026-12-25T17:00');
    expect(without(1)).toBe('2026-12-26');
  });

  it('leaves no stray space in a rule when a comma stands apart', () => {
    const due = parseDue('every monday , until jan 20', NOW)!;
    expect(due.string).toBe('every monday ending 2027-01-20');
    expect(add('call every monday , until jan 20').due?.string).toBe(due.string);
  });

  it('gives a due date whose text reads back as the same rule', () => {
    const word = fc.constantFrom('every', 'day', 'monday', 'fri', 'and', 'at', '5pm', '9', 'tomorrow', 'jan', '5', '1st', 'of', 'month',
      'p1', 'call', ',', '-', 'until', 'last', 'the', 'tonight', '@3pm', 'week', 'from', 'year', '3', 'days', '(', ')');
    return fc.assert(
      fc.property(fc.array(word, { maxLength: 12 }).map((w) => w.join(' ')), (text) => {
        const { due, tokens } = add(text);
        for (const t of tokens) expect(t.text).toBe(text.slice(t.start, t.end));
        if (!due) return;
        const again = parseDue(due.string, NOW);
        expect(again).toMatchObject({ string: due.string, recurring: due.recurring });
        if (!due.recurring) expect(again!.date).toBe(due.date);
      }),
      { numRuns: 3000 },
    );
  });

  it('stays quick when a long text full of dates is pasted', () => {
    const began = performance.now();
    add('at 5pm friday x tomorrow '.repeat(150));
    expect(performance.now() - began).toBeLessThan(2000);
  });
});

describe('occurrences in a date range', () => {
  const list = (string: string, date: string, from: string, to: string, now = '2026-12-25T09:20', limit?: number): string[] =>
    nextOccurrences(repeat(string, date), at(now), from, to, limit);

  it('lists those after the present one, which is not included', () => {
    expect(list('every friday at 3pm', '2026-12-25T15:00', '2026-12-01', '2027-01-15'))
      .toEqual(['2027-01-01T15:00', '2027-01-08T15:00', '2027-01-15T15:00']);
    expect(list('every day at 9pm', '2026-12-25T21:00', '2026-12-25', '2026-12-27')).toEqual(['2026-12-26T21:00', '2026-12-27T21:00']);
    expect(list('every 3 days', '2026-12-26', '2026-12-30', '2027-01-05')).toEqual(['2027-01-01', '2027-01-04']);
    expect(list('every 31', '2026-12-31', '2027-01-01', '2027-04-30')).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  });

  it('takes an overdue one as done now', () => {
    expect(list('every! 3 days', '2026-12-01', '2026-12-01', '2027-01-01')).toEqual(['2026-12-28', '2026-12-31']);
    expect(list('every day at 9pm', '2026-12-20T21:00', '2026-12-01', '2026-12-26')).toEqual(['2026-12-25T21:00', '2026-12-26T21:00']);
  });

  it('stops at the end of the series', () => {
    expect(list('every day ending 2026-12-28', '2026-12-26', '2026-12-01', '2027-12-31')).toEqual(['2026-12-27', '2026-12-28']);
    expect(list('every day for 3 days', '2026-12-25', '2026-12-01', '2027-12-31')).toHaveLength(3);
  });

  it('is empty without a readable rule or a range', () => {
    expect(nextOccurrences({ date: '2026-12-26', string: 'tomorrow', recurring: false }, NOW, '2026-01-01', '2028-01-01')).toEqual([]);
    expect(list('gibberish', '2026-12-26', '2026-01-01', '2028-01-01')).toEqual([]);
    expect(list('every day', '2026-12-26', '2027-01-02', '2027-01-01')).toEqual([]);
  });

  it('is bounded', () => {
    expect(list('every day', '2026-12-26', '2027-01-01', '9999-12-31')).toHaveLength(100);
    expect(list('every day', '2026-12-26', '2027-01-01', '9999-12-31', undefined, 5)).toHaveLength(5);
    const began = performance.now();
    expect(list('every minute', '2026-12-25T09:00', '2030-01-01', '2030-01-31')).toEqual([]);
    expect(performance.now() - began).toBeLessThan(1000);
  });

  it('agrees with completing the task each time on its date', () => {
    const rules = ['every day', 'every 2 weeks on mon, thu', 'every month', 'every last friday', 'every! 10 days', 'every 5 hours', 'every weekday at 8am'];
    return fc.assert(fc.property(fc.constantFrom(...rules), fc.nat({ max: 400 }), (string, days) => {
      let due = parseDue(string, { date: addDays('2026-12-25', days), time: '07:00' })!;
      const found = nextOccurrences(due, { date: '2026-12-25', time: '00:00' }, '2026-12-25', '2035-01-01', 12);
      expect(found).toHaveLength(12);
      for (const date of found) expect((due = nextDue(due, at(due.date))!).date).toBe(date);
    }));
  });
});
