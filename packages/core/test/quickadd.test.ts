import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import type { Now } from '../src/dates.ts';
import { parseQuickAdd, quickAddCompletions, takePriorityMark, type TextRange } from '../src/quickadd.ts';
import type { Due, Project, Section } from '../src/types.ts';

// Small stand-in for dates.ts: a fixed phrase list, longest match first.
vi.mock('../src/dates.ts', () => {
  const phrases: Record<string, [date: string, recurring?: boolean]> = {
    today: ['2026-12-25'],
    tomorrow: ['2026-12-26'],
    'tomorrow 5pm': ['2026-12-26T17:00'],
    'tomorrow at 9am': ['2026-12-26T09:00'],
    friday: ['2027-01-01'],
    'friday 3pm': ['2027-01-01T15:00'],
    'jan 5': ['2027-01-05'],
    '5pm': ['2026-12-25T17:00'],
    'every friday': ['2027-01-01', true],
    'every day at 9am': ['2026-12-26T09:00', true],
  };
  const make = (s: string): Due | null => {
    const hit = phrases[s.toLowerCase()];
    return hit ? { date: hit[0], string: s, recurring: hit[1] ?? false } : null;
  };
  const all = Object.keys(phrases).sort((a, b) => b.length - a.length);
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${all.join('|')})(?![\\p{L}\\p{N}_])`, 'giu');
  return {
    parseDue: (text: string) => make(text.trim()),
    findDues: (text: string) =>
      Array.from(text.matchAll(re), (m) => ({ due: make(m[0])!, start: m.index, end: m.index + m[0].length })),
  };
});

const now: Now = { date: '2026-12-25', time: '09:20' };

const project = (id: string, name: string, extra: Partial<Project> = {}) =>
  ({ id, name, archivedAt: null, deleted: false, ...extra }) as Project;
const section = (id: string, projectId: string, name: string, extra: Partial<Section> = {}) =>
  ({ id, projectId, name, archivedAt: null, deleted: false, ...extra }) as Section;

const projects = [
  project('home', 'Home'),
  project('office', 'Home Office'),
  project('work', 'Work'),
  project('fire', 'Side 🔥 Project'),
  project('fri', 'Friday Club'),
  project('old', 'Old', { archivedAt: '2026-01-01T00:00:00Z' }),
  project('gone', 'Gone', { deleted: true }),
];
const sections = [
  section('w-err', 'work', 'Errands'),
  section('w-long', 'work', 'Errands Later'),
  section('h-err', 'home', 'Errands'),
  section('w-old', 'work', 'Archive', { archivedAt: '2026-01-01T00:00:00Z' }),
];

const parse = (text: string, ignored?: TextRange[], projectId?: string) =>
  parseQuickAdd(text, { now, projects, sections, ignored, projectId });
const shown = (text: string, ignored?: TextRange[]) => parse(text, ignored).tokens.map((t) => `${t.kind}:${t.text}`);
const range = (text: string, part: string): TextRange => {
  const start = text.indexOf(part);
  return { start, end: start + part.length };
};

describe('parseQuickAdd', () => {
  it('reads every kind of token at once', () => {
    const r = parse('Call mom tomorrow 5pm p1 #Work /Errands {jan 5} !30 min before');
    expect(r).toMatchObject({
      title: 'Call mom',
      priority: 1,
      projectId: 'work',
      sectionId: 'w-err',
      deadline: '2027-01-05',
      alerts: [{ type: 'relative', minutesBefore: 30 }],
      defaultAlert: null,
    });
    expect(r.due).toEqual({ date: '2026-12-26T17:00', string: 'tomorrow 5pm', recurring: false });
    expect(r.tokens.map((t) => t.kind)).toEqual(['due', 'priority', 'project', 'section', 'deadline', 'alert']);
  });

  it('returns empty values for plain and empty text', () => {
    const none = { tokens: [], due: null, priority: null, projectId: null, sectionId: null, alerts: [], deadline: null, defaultAlert: null };
    expect(parse('  Buy   milk ')).toEqual({ title: 'Buy milk', ...none });
    expect(parse('')).toEqual({ title: '', ...none });
  });

  it('reads priorities only as whole words', () => {
    expect(parse('Fix P2').priority).toBe(2);
    expect(parse('p4 fix').priority).toBe(4);
    for (const text of ['mp3 p5', 'p1x', 'xp1', 'p1-p4', 'p10', 'a/p1']) expect(shown(text)).toEqual([]);
  });

  it('reads !!1 to !!4 as priorities too', () => {
    for (const n of [1, 2, 3, 4]) expect(parse(`Fix !!${n} sink`)).toMatchObject({ title: 'Fix sink', priority: n, alerts: [] });
    expect(parse('Call mom !!2 tomorrow 5pm !30 min before')).toMatchObject({
      title: 'Call mom', priority: 2, due: { date: '2026-12-26T17:00' }, alerts: [{ type: 'relative', minutesBefore: 30 }],
    });
    expect(parse('a p1 b !!3')).toMatchObject({ title: 'a p1 b', priority: 3 });
    for (const text of ['!!5', '!!0', '!!12', '!1', '!!!1', 'wow!!1', '!!1x', '`!!1`']) expect(parse(text).priority).toBeNull();
  });

  it('takes only the !! mark out of a title kept as typed', () => {
    expect(takePriorityMark('Read p1 friday !!2')).toEqual({ title: 'Read p1 friday', priority: 2 });
    expect(takePriorityMark('!!1')).toEqual({ title: '', priority: 1 });
    expect(takePriorityMark('Read p1 friday')).toBeNull();
  });

  it('lets the last token of a kind win and keeps earlier ones in the title', () => {
    expect(parse('a p1 b p3')).toMatchObject({ title: 'a p1 b', priority: 3 });
    expect(parse('today or friday')).toMatchObject({ title: 'today or', due: { string: 'friday' } });
    expect(parse('#Home vs #Work')).toMatchObject({ title: '#Home vs', projectId: 'work' });
    expect(parse('x {today} {jan 5}')).toMatchObject({ title: 'x {today}', deadline: '2027-01-05' });
    expect(parse('x {jan 5} {soon}')).toMatchObject({ title: 'x {soon}', deadline: '2027-01-05' });
  });

  it('matches the longest existing project name, ignoring case', () => {
    expect(parse('Tidy #home office shelves')).toMatchObject({ title: 'Tidy shelves', projectId: 'office' });
    expect(parse('Tidy #home shelves')).toMatchObject({ title: 'Tidy shelves', projectId: 'home' });
    expect(parse('#Side 🔥 project go')).toMatchObject({ title: 'go', projectId: 'fire' });
    expect(parse('Go #Friday Club')).toMatchObject({ projectId: 'fri', due: null });
  });

  it('keeps unknown, partial, archived and deleted projects in the title', () => {
    for (const text of ['Issue #42', '#Workshop', '#Work-related', '#Old', '#Gone', 'C#Work', '#friday']) {
      expect(parse(text)).toMatchObject({ title: text, tokens: [] });
    }
  });

  it('looks for sections only in the chosen project', () => {
    expect(parse('/Errands #Home').sectionId).toBe('h-err');
    expect(parse('#Work /errands later').sectionId).toBe('w-long');
    expect(parse('#Work/Errands go')).toMatchObject({ title: 'go', projectId: 'work', sectionId: 'w-err' });
    expect(parse('go /Errands')).toMatchObject({ title: 'go /Errands', sectionId: null });
    expect(parse('go /Errands', [], 'home')).toMatchObject({ title: 'go', projectId: null, sectionId: 'h-err' });
    expect(parse('#Work /Archive').sectionId).toBeNull();
  });

  it('reads relative alerts', () => {
    const minutes = (text: string) => parse(text).alerts;
    expect(minutes('x !1 hour before')).toEqual([{ type: 'relative', minutesBefore: 60 }]);
    expect(minutes('x !30min before !2 days before')).toEqual([
      { type: 'relative', minutesBefore: 30 },
      { type: 'relative', minutesBefore: 2880 },
    ]);
    expect(minutes('x !30 min before !30 min before')).toHaveLength(1);
    expect(parse('Tax {jan 5} !1 day before deadline')).toMatchObject({ title: 'Tax', alerts: [{ type: 'deadline', minutesBefore: 1440 }] });
    expect(minutes('x !2 hours before the deadline !2 hours before')).toEqual([
      { type: 'deadline', minutesBefore: 120 }, { type: 'relative', minutesBefore: 120 },
    ]);
    expect(parse('x !1 day before deadlines').title).toBe('x deadlines');
    expect(parse('wow!30 min before')).toMatchObject({ title: 'wow!30 min before', alerts: [] });
  });

  it('reads alerts at a fixed time', () => {
    expect(parse('Trip friday !tomorrow at 9am pack bags')).toMatchObject({
      title: 'Trip pack bags',
      due: { string: 'friday' },
      alerts: [{ type: 'absolute', at: '2026-12-26T09:00' }],
    });
    expect(parse('Trip !tomorrow 5pm, pack').title).toBe('Trip, pack');
  });

  it('leaves an alert without a time, or that repeats, as text', () => {
    for (const text of ['x !tomorrow', 'x !every day at 9am', 'x !important', 'x !']) {
      expect(parse(text)).toMatchObject({ title: text, tokens: [] });
    }
  });

  it('offers a default alert only for a timed due without its own alert', () => {
    expect(parse('x tomorrow 5pm')).toMatchObject({ alerts: [], defaultAlert: { type: 'relative', minutesBefore: 30 } });
    expect(parse('x tomorrow').defaultAlert).toBeNull();
    expect(parse('x tomorrow 5pm !1 hour before').defaultAlert).toBeNull();
  });

  it('takes a day with or without a time as deadline, no repeats, and never reads braces as due', () => {
    for (const text of ['x {someday}', 'x {every friday}', 'x {}', 'cost ${today}']) {
      expect(parse(text)).toMatchObject({ title: text, tokens: [] });
    }
    expect(parse('x {tomorrow 5pm}')).toMatchObject({ title: 'x', deadline: '2026-12-26T17:00', due: null, defaultAlert: null });
  });

  it('keeps ignored ranges as text', () => {
    const text = 'Read friday p1 today';
    expect(parse(text, [range(text, 'today')])).toMatchObject({ title: 'Read today', priority: 1, due: { string: 'friday' } });
    expect(shown(text, [range(text, 'today'), range(text, 'friday'), range(text, 'p1')])).toEqual([]);
    const split = 'every 🎉 friday';
    expect(parse(split, [range(split, '🎉')]).due?.string).toBe('friday');
    expect(parse('x p1', [{ start: -5, end: 1 }, { start: 90, end: 99 }]).priority).toBe(1);
  });

  it('never reads tokens inside URLs, links or code', () => {
    for (const text of [
      'See https://x.com/friday?p1#Work',
      'See www.x.com/today',
      'See x.com/today',
      'Mail friday@x.com',
      'Read [p1 friday](https://x.com)',
      'Run `p1 friday #Work`',
      'Run ``a ` p1 friday``',
    ]) {
      expect(parse(text)).toMatchObject({ title: text, tokens: [] });
    }
    expect(parse('Run `p1` p2')).toMatchObject({ title: 'Run `p1`', priority: 2 });
  });

  it('gives offsets into the original text around emoji', () => {
    const text = '👩‍👩‍👧 İ Party 🎉 friday 3pm 🎂 p2 #Side 🔥 Project';
    const r = parse(text);
    expect(r.title).toBe('👩‍👩‍👧 İ Party 🎉 🎂');
    expect(r.tokens.map((t) => text.slice(t.start, t.end))).toEqual(['friday 3pm', 'p2', '#Side 🔥 Project']);
  });

  it('tidies punctuation left behind by a token', () => {
    expect(parse('Pay rent, tomorrow').title).toBe('Pay rent');
    expect(parse('Pay rent tomorrow.').title).toBe('Pay rent.');
    expect(parse('Pay rent (tomorrow) now').title).toBe('Pay rent now');
    expect(parse('Pay p1, #Work, rent').title).toBe('Pay, rent');
    expect(parse('Pay, p1, rent').title).toBe('Pay, rent');
    expect(parse('Tomorrow, pay rent').title).toBe('pay rent');
    expect(parse('Odd , text ( ) p1').title).toBe('Odd , text ( )');
  });

  it('holds its invariants on arbitrary mixes', () => {
    const piece = fc.oneof(
      fc.constantFrom('p1', 'P3', '!!2', '#Work', '#home office', '#nope', '/Errands', '{jan 5}', '{', '}', '`', '``', '!', '!5 min before',
        '!tomorrow 5pm', 'friday', 'every friday', 'today', '🎉', 'İ', 'https://a.b/p1', ',', '(', ')', '.', '\n'),
      fc.string({ unit: 'grapheme', maxLength: 6 }),
    );
    const input = fc.array(piece, { maxLength: 12 }).chain((p) => fc.constantFrom(p.join(' '), p.join('')));
    return fc.assert(
      fc.property(input, (text) => {
        const r = parse(text);
        let end = 0;
        for (const t of r.tokens) {
          expect(t.text).toBe(text.slice(t.start, t.end));
          expect(t.start).toBeGreaterThanOrEqual(end);
          expect(t.end).toBeGreaterThan(t.start);
          end = t.end;
        }
        expect(r.title).toBe(r.title.replace(/\s+/g, ' ').trim());
        if (r.tokens.length === 0) expect(r.title).toBe(text.replace(/\s+/g, ' ').trim());
        // Un-recognizing a token must stick.
        for (const t of r.tokens) {
          const again = parse(text, [t]);
          expect(again.tokens.some((u) => u.start < t.end && u.end > t.start)).toBe(false);
        }
      }),
      { numRuns: 1000 },
    );
  });
});

describe('quickAddCompletions', () => {
  const complete = (marked: string, projectId?: string) => {
    const caret = marked.indexOf('|');
    const r = quickAddCompletions(marked.replace('|', ''), caret, projects, sections, { projectId });
    return r && { ...r, items: r.items.map((i) => i.id) };
  };

  it('lists live projects after #', () => {
    expect(complete('Buy #|')).toEqual({ kind: 'project', query: '', start: 4, end: 5, items: ['home', 'office', 'work', 'fire', 'fri'] });
    expect(complete('Buy #ho| milk')).toMatchObject({ query: 'ho', start: 4, end: 7, items: ['home', 'office'] });
    expect(complete('#home o|')).toMatchObject({ query: 'home o', items: ['office'] });
  });

  it('ranks name starts above word starts above other matches', () => {
    expect(complete('#o|')?.items).toEqual(['office', 'home', 'work', 'fire']);
  });

  it('lists sections of the named or default project after /', () => {
    expect(complete('#Work /|')).toMatchObject({ kind: 'section', start: 6, items: ['w-err', 'w-long'] });
    expect(complete('#Work/err|')).toMatchObject({ kind: 'section', start: 5, items: ['w-err', 'w-long'] });
    expect(complete('/er|', 'home')?.items).toEqual(['h-err']);
    expect(complete('/er|')).toBeNull();
  });

  it('stays closed elsewhere', () => {
    for (const text of ['|', 'plain|', '# |', '#zzz|', '#Work done|', 'C#|', '1/2|', '`#wo|`', 'https://x.com/#wo|', '#Work\n|']) {
      expect(complete(text)).toBeNull();
    }
  });
});
