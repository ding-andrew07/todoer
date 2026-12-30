import { findDues, parseDue, type Now } from './dates.ts';
import type { Alert, Due, Id, ISODate, Priority, Project, Section } from './types.ts';

export type QuickAddTokenKind = 'due' | 'priority' | 'project' | 'section' | 'alert' | 'deadline';

/** Offsets are UTF-16 indices into the original text: text === input.slice(start, end). */
export interface QuickAddToken {
  kind: QuickAddTokenKind;
  start: number;
  end: number;
  text: string;
}

export interface TextRange {
  start: number;
  end: number;
}

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;
/** An alert that has not been saved yet; the caller adds the id. */
export type AlertDraft = WithoutId<Alert>;

export interface QuickAddContext {
  now: Now;
  projects: readonly Project[];
  sections: readonly Section[];
  /** Ranges the user un-recognized; kept as plain text. */
  ignored?: readonly TextRange[];
  /** Project the task goes to when the text names none. Only used to look up /Section. */
  projectId?: Id | null;
}

export interface QuickAddResult {
  title: string;
  /** In text order. A date and its time typed apart ("tomorrow p1 5pm") are two `due` tokens. An earlier token that lost to a later one of its kind is not listed and stays in the title. */
  tokens: QuickAddToken[];
  due: Due | null;
  /** null when the text sets none. */
  priority: Priority | null;
  projectId: Id | null;
  sectionId: Id | null;
  alerts: AlertDraft[];
  /** With a time when one was given, like Task.deadline. */
  deadline: string | null;
  /** Suggested alert for a timed due without explicit alerts; not included in `alerts`. */
  defaultAlert: AlertDraft | null;
}

export interface QuickAddCompletions {
  kind: 'project' | 'section';
  /** Text typed after the # or /. */
  query: string;
  /** Range to replace, trigger character included. */
  start: number;
  end: number;
  items: { id: Id; name: string }[];
}

interface Found<T> extends TextRange {
  value: T;
}

const DEFAULT_ALERT_MINUTES = 30;
const MAX_ALERT_WORDS = 10;

/** Stands in for text that is already claimed or off limits. Same length, so offsets never shift. */
const BLOCK = '\uFFFC';

const START = String.raw`(?<![^\s(])`;
const END = String.raw`(?=$|\s|[,.;:!?)\]]+(?:\s|$))`;

const CODE = /(?<!`)(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g;
const LINK = /\[[^\][]*\]\([^\s()]*\)/g;
// Lookbehinds pin each alternative to the start of its run, which keeps long pasted text fast.
const URL_LIKE =
  /(?<![a-z0-9+.-])[a-z0-9+.-]+:\/\/\S+|\bwww\.\S+|(?<![^\s(])[^\s@]+@[^\s@]+\.\S+|(?<![a-z0-9.-])[a-z0-9.-]+\.[a-z]{2,}\/\S*/gi;
const BRACES = /\{([^{}]*)\}/g;
const PRIORITY = new RegExp(`${START}(?:p|!!)([1-4])${END}`, 'gi');
const PRIORITY_MARK = new RegExp(`${START}!!([1-4])${END}`, 'g');
const RELATIVE_ALERT = new RegExp(
  `${START}!(\\d{1,5})\\s*(minutes?|mins?|m|hours?|hrs?|hr|h|days?|d|weeks?|w)\\s+before(\\s+(?:the\\s+)?deadline)?${END}`,
  'gi',
);
/** "@3pm" is left out: it reads as "at 3pm". */
const SIGIL_WORD = new RegExp(`${START}(?:[#/!]|@(?!\\d|(?:noon|midnight)\\b))\\S+`, 'gi');
const TIME_ONLY =
  /^(?:at |@ ?)?(?:noon|midnight|\d{1,2}(?::\d{2})?(?: ?[ap]\.?m\.?)?)(?: in the (?:morning|afternoon|evening)| at night)?$/i;
/** Words that tie a date to the repeat before it: "every weekday except friday", "every hour until 5pm". */
const LINK_TO_REPEAT = /^[\s,(]*(?:(?:and|or|to|until|till|except|but|not|on|-|–|&)\s*)*$/i;

const UNIT_MINUTES: Record<string, number> = { m: 1, h: 60, d: 1440, w: 10080 };

function block(text: string, ranges: readonly TextRange[]): string {
  let out = text;
  for (const range of ranges) {
    const start = Math.max(0, range.start);
    const end = Math.min(text.length, range.end);
    if (end > start) out = out.slice(0, start) + BLOCK.repeat(end - start) + out.slice(end);
  }
  return out;
}

function matches(re: RegExp, text: string): Found<RegExpExecArray>[] {
  return Array.from(text.matchAll(re), (m) => ({ start: m.index, end: m.index + m[0].length, value: m }));
}

/** Text with URLs, links, code and ignored ranges blocked out. */
function openText(text: string, ignored: readonly TextRange[]): string {
  return block(text, [...matches(CODE, text), ...matches(LINK, text), ...matches(URL_LIKE, text), ...ignored]);
}

function startsWord(text: string, i: number): boolean {
  return i === 0 || /[\s(]/.test(text[i - 1]!);
}

function endsWord(text: string, i: number): boolean {
  return /^(?:$|\s|[,.;:!?)\]]+(?:\s|$))/.test(text.slice(i));
}

/** Longest name written at `at`, ignoring case. */
function matchName<T extends { name: string }>(
  text: string,
  at: number,
  items: readonly T[],
  ends: (i: number) => boolean,
): Found<T> | null {
  let best: Found<T> | null = null;
  for (const item of items) {
    const name = item.name.trim();
    const end = at + name.length;
    if (!name || (best && end <= best.end)) continue;
    // Compare slices rather than a lowercased copy: lowercasing can change a string's length.
    if (text.slice(at, end).toLowerCase() === name.toLowerCase() && ends(end)) best = { start: at, end, value: item };
  }
  return best;
}

function findNames<T extends { name: string }>(
  text: string,
  sigil: string,
  items: readonly T[],
  starts: (i: number) => boolean,
  ends: (i: number) => boolean,
): Found<T>[] {
  const found: Found<T>[] = [];
  let i = text.indexOf(sigil);
  while (i !== -1) {
    const hit = starts(i) ? matchName(text, i + 1, items, ends) : null;
    if (hit) found.push({ ...hit, start: i });
    i = text.indexOf(sigil, hit ? hit.end : i + 1);
  }
  return found;
}

function findProjects(text: string, projects: readonly Project[]): Found<Project>[] {
  const live = projects.filter((p) => !p.deleted && !p.archivedAt);
  // "/" may follow directly, as in #Work/Errands.
  return findNames(text, '#', live, (i) => startsWord(text, i), (i) => text[i] === '/' || endsWord(text, i));
}

function sectionsOf(sections: readonly Section[], projectId: Id | null): Section[] {
  return projectId === null ? [] : sections.filter((s) => s.projectId === projectId && !s.deleted && !s.archivedAt);
}

/** Longest date phrase that begins exactly at `at`. */
function phraseAt(text: string, at: number, now: Now): Found<Due> | null {
  const stop = text.indexOf(BLOCK, at);
  const tail = text.slice(at, stop === -1 ? undefined : stop);
  if (!/^\S/.test(tail)) return null;
  const ends: number[] = [];
  for (const word of tail.matchAll(/\S+/g)) {
    if (ends.length >= MAX_ALERT_WORDS * 2) break;
    const bare = word[0].replace(/[,.;:!?)\]]+$/, '');
    ends.push(word.index + word[0].length, word.index + bare.length);
  }
  for (const end of ends.reverse()) {
    const due = end > 0 ? parseDue(tail.slice(0, end), now) : null;
    if (due) return { start: at, end: at + end, value: due };
  }
  return null;
}

interface Reading {
  value: Due;
  ranges: TextRange[];
}

/**
 * The last date wins, but a time on its own never does over a day: it completes a day written elsewhere, or is
 * left alone when that day already has a time ("every day at 9am and 9pm").
 */
function readDue(text: string, now: Now): Reading | null {
  // Each open stretch is searched alone so a phrase can never reach across a token.
  const hits = [...text.matchAll(new RegExp(`[^${BLOCK}]+`, 'g'))].flatMap((part) =>
    findDues(part[0], now).map(({ due, start, end }) => ({ value: due, start: part.index + start, end: part.index + end })),
  );
  const timeOnly = (due: Due): boolean => !due.recurring && TIME_ONLY.test(due.string);
  let best: Reading | null = null;
  for (const hit of hits) {
    const next: Reading = { value: hit.value, ranges: [hit] };
    if (best && timeOnly(best.value) !== timeOnly(hit.value)) {
      const [day, time]: [Reading, Reading] = timeOnly(hit.value) ? [best, next] : [next, best];
      // The written text, because Due.string has lost any "starting ..." clause.
      const written = text.slice(day.ranges[0]!.start, day.ranges[0]!.end);
      const value = parseDue(`${written} ${time.value.string}`, now);
      if (value) best = { value, ranges: [...best.ranges, hit] };
      else best = day.value.date.includes('T') ? day : next;
      continue;
    }
    const between: string = best ? text.slice(best.ranges.at(-1)!.end, hit.start) : '';
    if (best?.value.recurring && !hit.value.recurring && LINK_TO_REPEAT.test(between)) continue;
    best = next;
  }
  return best;
}

function sameAlert(a: AlertDraft, b: AlertDraft): boolean {
  if (a.type === 'absolute') return b.type === 'absolute' && a.at === b.at;
  return a.type === b.type && a.minutesBefore === b.minutesBefore;
}

function buildTitle(text: string, tokens: readonly TextRange[]): string {
  let out = '';
  let at = 0;
  for (const token of tokens) {
    out += text.slice(at, token.start) + BLOCK;
    at = token.end;
  }
  out += text.slice(at);
  if (tokens.length > 0) {
    // Tidy only the punctuation that removed tokens leave stranded.
    const gap = `${BLOCK}(?:(?:[\\s,;]|(?<=\\s)[-–—](?=\\s))*${BLOCK})*`;
    out = out
      .replace(new RegExp(`\\(\\s*${gap}\\s*\\)`, 'g'), BLOCK)
      .replace(new RegExp(`^\\s*${gap}\\s*[,;:–—-](?=\\s|$)`), '')
      .replace(new RegExp(`(?:[,;]|\\s[-–—])?\\s*${gap}\\s*[,;]?\\s*$`), '')
      .replace(new RegExp(`[,;]?\\s*${gap}\\s*([,;])(?=\\s)`, 'g'), '$1')
      .replace(new RegExp(`\\s*${gap}\\s*([.!?]+)(?=\\s|$)`, 'g'), '$1')
      .replace(new RegExp(gap, 'g'), BLOCK)
      .replaceAll(BLOCK, ' ');
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** Takes "!!1" to "!!4" out of a title that is otherwise kept as typed. null when there is none. */
export function takePriorityMark(text: string): { title: string; priority: Priority } | null {
  const mark = matches(PRIORITY_MARK, openText(text, [])).at(-1);
  return mark ? { title: buildTitle(text, [mark]), priority: Number(mark.value[1]) as Priority } : null;
}

export function parseQuickAdd(text: string, ctx: QuickAddContext): QuickAddResult {
  const { now } = ctx;
  const tokens: QuickAddToken[] = [];
  const add = (kind: QuickAddTokenKind, { start, end }: TextRange) =>
    tokens.push({ kind, start, end, text: text.slice(start, end) });

  // Every candidate is blocked out once read, winners and losers alike, so no later step rereads it.
  let open = openText(text, ctx.ignored ?? []);

  let deadline: string | null = null;
  const braces = matches(BRACES, open);
  for (const hit of braces.toReversed()) {
    const due = startsWord(open, hit.start) ? parseDue(hit.value[1]!.trim(), now) : null;
    // Deadlines do not repeat. A repeat stays visible as text instead of being dropped.
    if (!due || due.recurring) continue;
    deadline = due.date;
    add('deadline', hit);
    break;
  }
  open = block(open, braces);

  const projects = findProjects(open, ctx.projects);
  const project = projects.at(-1);
  if (project) add('project', project);
  open = block(open, projects);

  const slashes = findNames(
    open,
    '/',
    sectionsOf(ctx.sections, project?.value.id ?? ctx.projectId ?? null),
    (i) => startsWord(open, i) || projects.some((p) => p.end === i),
    (i) => endsWord(open, i),
  );
  const section = slashes.at(-1);
  if (section) add('section', section);
  open = block(open, slashes);

  const priorities = matches(PRIORITY, open);
  const priority = priorities.at(-1);
  if (priority) add('priority', priority);
  open = block(open, priorities);

  const alertHits: Found<AlertDraft>[] = matches(RELATIVE_ALERT, open).map(({ start, end, value }) => ({
    start,
    end,
    value: { type: value[3] ? 'deadline' : 'relative', minutesBefore: Number(value[1]) * UNIT_MINUTES[value[2]![0]!.toLowerCase()]! },
  }));
  open = block(open, alertHits);
  for (let i = open.indexOf('!'); i !== -1; i = open.indexOf('!', i + 1)) {
    const phrase = startsWord(open, i) ? phraseAt(open, i + 1, now) : null;
    if (!phrase) continue;
    const { date, recurring } = phrase.value;
    const range = { start: i, end: phrase.end };
    if (date.includes('T') && !recurring) alertHits.push({ ...range, value: { type: 'absolute', at: date } });
    // An unusable phrase such as "!tomorrow" is blocked too, or it would be read as the due date.
    open = block(open, [range]);
  }
  alertHits.sort((a, b) => a.start - b.start);
  const alerts: AlertDraft[] = [];
  for (const hit of alertHits) {
    add('alert', hit);
    if (!alerts.some((a) => sameAlert(a, hit.value))) alerts.push(hit.value);
  }

  // Unknown #words and the like stay whole: "#friday" is not a date.
  open = block(open, matches(SIGIL_WORD, open));
  const due = readDue(open, now);
  for (const range of due?.ranges ?? []) add('due', range);

  tokens.sort((a, b) => a.start - b.start);
  return {
    title: buildTitle(text, tokens),
    tokens,
    due: due?.value ?? null,
    priority: priority ? (Number(priority.value[1]) as Priority) : null,
    projectId: project?.value.id ?? null,
    sectionId: section?.value.id ?? null,
    alerts,
    deadline,
    defaultAlert:
      due?.value.date.includes('T') && alerts.length === 0
        ? { type: 'relative', minutesBefore: DEFAULT_ALERT_MINUTES }
        : null,
  };
}

/** Names that fit the query: those that start with it, then a later word that does, then any other match. */
function rankNames(items: readonly { id: Id; name: string }[], query: string): { id: Id; name: string }[] {
  const q = query.toLowerCase();
  const ranks: { id: Id; name: string }[][] = [[], [], []];
  for (const { id, name } of items) {
    const n = name.trim().toLowerCase();
    const rank = n.startsWith(q) ? 0 : n.includes(` ${q}`) ? 1 : n.includes(q) ? 2 : -1;
    // Past the first word only a prefix counts, or the popup would stay open over ordinary text.
    if (rank === 0 || (rank > 0 && !/\s/.test(q))) ranks[rank]!.push({ id, name });
  }
  return ranks.flat();
}

/** Contents of the # or / popup at the caret, or null when none should show. */
export function quickAddCompletions(
  text: string,
  caret: number,
  projects: readonly Project[],
  sections: readonly Section[],
  options: { projectId?: Id | null; ignored?: readonly TextRange[] } = {},
): QuickAddCompletions | null {
  const open = openText(text, options.ignored ?? []);
  const named = findProjects(open, projects);
  for (let i = Math.min(caret, text.length) - 1; i >= 0; i--) {
    const sigil = open[i]!;
    if (sigil === BLOCK || sigil === '\n') return null;
    if (sigil !== '#' && sigil !== '/') continue;
    const kind = sigil === '#' ? 'project' : 'section';
    if (!startsWord(open, i) && !(kind === 'section' && named.some((p) => p.end === i))) continue;
    const query = text.slice(i + 1, caret);
    if (/^\s/.test(query)) continue;
    const pool =
      kind === 'project'
        ? projects.filter((p) => !p.deleted && !p.archivedAt)
        : sectionsOf(sections, named.at(-1)?.value.id ?? options.projectId ?? null);
    const items = rankNames(pool, query);
    if (items.length > 0) return { kind, query, start: i, end: Math.min(caret, text.length), items };
  }
  return null;
}
