/** Natural-language due dates and repeating rules. Pure: "now" is always passed in. Weeks start on Sunday. */
import type { Due, ISODate } from './types.ts';

export interface Now {
  date: ISODate;
  /** HH:mm */
  time: string;
}

// ---------------------------------------------------------------- calendar arithmetic

/** Days since 1970-01-01 (Gregorian). */
function dayNumber(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719468;
}

function toDay(date: ISODate): number {
  return dayNumber(+date.slice(0, 4), +date.slice(5, 7), +date.slice(8, 10));
}

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');
const iso = (y: number, m: number, d: number): ISODate => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;

function fromDay(day: number): ISODate {
  const z = day + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const m = mp < 10 ? mp + 3 : mp - 9;
  return iso(yoe + era * 400 + (m <= 2 ? 1 : 0), m, doy - Math.floor((153 * mp + 2) / 5) + 1);
}

function monthLength(y: number, m: number): number {
  if (m === 2) return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28;
  return m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
}

export function addDays(d: ISODate, n: number): ISODate {
  return fromDay(toDay(d) + n);
}

/** Whole days from b to a: positive when a is later. */
export function diffDays(a: ISODate, b: ISODate): number {
  return toDay(a) - toDay(b);
}

/** 0 = Sunday. */
export function weekday(d: ISODate): number {
  return (((toDay(d) + 4) % 7) + 7) % 7;
}

const weekIndex = (d: ISODate): number => Math.floor((toDay(d) + 4) / 7);

/** Same day n months on, held back to the month's last day when it is too short. */
export function addMonths(date: ISODate, n: number): ISODate {
  const total = +date.slice(0, 4) * 12 + +date.slice(5, 7) - 1 + n;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  return iso(y, m, Math.min(+date.slice(8, 10), monthLength(y, m)));
}

function addMinutes(date: ISODate, time: string, n: number): string {
  const total = +time.slice(0, 2) * 60 + +time.slice(3, 5) + n;
  const mins = ((total % 1440) + 1440) % 1440;
  return `${addDays(date, Math.floor(total / 1440))}T${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;
}

const maxDate = (a: ISODate, b: ISODate): ISODate => (a > b ? a : b);
const dateOf = (s: string): ISODate => s.slice(0, 10);
const timeOf = (s: string): string | null => (s.length > 10 ? s.slice(11, 16) : null);
const join = (date: ISODate, time: string | null): string => (time ? `${date}T${time}` : date);

// ---------------------------------------------------------------- vocabulary

const DOW = '(?:sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:s|nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?)';
const MONTH =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const NUM = `(?:\\d{1,4}|an?|${WORDS.join('|')})`;
const UNIT = '(minute|min|hour|hr|day|week|wk|month|quarter|year|yr)s?';
const ORDINAL_WORDS = ['last', 'first', 'second', 'third', 'fourth', 'fifth'];
const ORDINAL = `(?:\\d{1,2}(?:st|nd|rd|th)|${ORDINAL_WORDS.join('|')})`;
const HOLIDAYS: [RegExp, number, number][] = [
  [/^new year(?:'?s)? day$/, 1, 1],
  [/^valentine(?:'?s)?(?: day)?$/, 2, 14],
  [/^halloween$/, 10, 31],
  [/^christmas(?: day)?$/, 12, 25],
  [/^new year(?:'?s)? eve$/, 12, 31],
];

const re = (source: string): RegExp => new RegExp(`^${source}$`);
const MONTH_ONLY = re(MONTH);

const dowOf = (s: string): number => ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(s.slice(0, 3));
const monthOf = (s: string): number =>
  ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(s.slice(0, 3)) + 1;

function numberOf(s: string): number {
  if (s === 'a' || s === 'an') return 1;
  return /^\d/.test(s) ? parseInt(s, 10) : WORDS.indexOf(s);
}

/** "last" is -1. */
function ordinalOf(s: string): number {
  if (/^\d/.test(s)) return parseInt(s, 10);
  return s === 'last' ? -1 : ORDINAL_WORDS.indexOf(s);
}

type Unit = 'minute' | 'day' | 'month';
/** Every unit reduces to minutes, days or months. */
function spanOf(n: number, unit: string): { n: number; unit: Unit } {
  switch (unit) {
    case 'minute': case 'min': return { n, unit: 'minute' };
    case 'hour': case 'hr': return { n: n * 60, unit: 'minute' };
    case 'day': return { n, unit: 'day' };
    case 'week': case 'wk': return { n: n * 7, unit: 'day' };
    case 'month': return { n, unit: 'month' };
    case 'quarter': return { n: n * 3, unit: 'month' };
    default: return { n: n * 12, unit: 'month' };
  }
}

const addSpan = (date: ISODate, n: number, unit: 'day' | 'month'): ISODate =>
  unit === 'day' ? addDays(date, n) : addMonths(date, n);

const DOTTED_MONTH = new RegExp(`\\b(${MONTH})\\.(?=\\s)`, 'g');
const normalize = (text: string): string =>
  text.toLowerCase().replace(/[‘’]/g, "'").replace(DOTTED_MONTH, '$1').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- times

interface Time {
  h: number;
  m: number;
  /** An hour with no am/pm or minutes, so "at 8" may mean the evening. */
  bare: boolean;
  /** Bare and without "at", as in "monday 9". */
  loose: boolean;
}

const TIME = '(at |@ ?)?(noon|midnight|\\d{1,2}(?::\\d{2})?(?: ?(?:[ap]m|[ap]\\.m\\.?))?)';
const PART = '(?:in the |at (?=night))?(morning|afternoon|evening|night)';
const PART_HOUR: Record<string, number> = { morning: 9, afternoon: 12, evening: 19, night: 22 };

const TIME_ONLY = re(TIME);
const TIME_TAIL = new RegExp(`^(.+?)(,?) ${TIME}$`);
const TIME_HEAD = new RegExp(`^${TIME},? (?:on )?(.+)$`);
const PART_TAIL = new RegExp(`^(.+?) ${PART}$`);
const ENDS_IN_NUMBER = new RegExp(`(?:\\d(?:st|nd|rd|th)?|\\b${MONTH})$`);

function readTime(at: string | undefined, text: string, part?: string): Time | null {
  if (text === 'noon') return { h: 12, m: 0, bare: false, loose: false };
  if (text === 'midnight') return { h: 0, m: 0, bare: false, loose: false };
  const found = /^(\d{1,2})(?::(\d{2}))?(?: ?([ap]))?/.exec(text);
  if (!found) return null;
  let h = Number(found[1]);
  const m = Number(found[2] ?? 0);
  const half = found[3];
  if (m > 59) return null;
  if (half) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (half === 'p' ? 12 : 0);
  } else if (h > 23) return null;
  else if (part && part !== 'morning') {
    // "tonight at 12" or "at 2" would really be the next day; too ambiguous to guess.
    if (part === 'night' && (h === 12 || h < 5)) return null;
    if (h >= 1 && h < 12) h += 12;
  }
  const bare = !half && found[2] === undefined && !part;
  return { h, m, bare, loose: bare && !at };
}

interface Peeled {
  rest: string;
  time: Time | null;
  part: boolean;
}

/** All ways to read a time off either end. The reading without one comes first, so "jan 5" is never 5 o'clock. */
function peelTime(t: string): Peeled[] {
  const out: Peeled[] = [{ rest: t, time: null, part: false }];
  const add = (rest: string, time: Time | null, part = false): void => {
    if (time && !(time.loose && (rest === '' || ENDS_IN_NUMBER.test(rest)))) out.push({ rest, time, part });
  };

  const only = TIME_ONLY.exec(t);
  if (only) add('', readTime(only[1], only[2]!));

  const tail = TIME_TAIL.exec(t);
  if (tail) {
    const rest = tail[1]!;
    const time = readTime(tail[3], tail[4]!);
    if (!(time?.loose && tail[2])) add(rest, time);
    const inner = PART_TAIL.exec(rest);
    if (inner) add(inner[1]!, readTime(tail[3], tail[4]!, inner[2]), true);
  }

  const part = PART_TAIL.exec(t);
  if (part) {
    const rest = part[1]!;
    add(rest, { h: PART_HOUR[part[2]!]!, m: 0, bare: false, loose: false }, true);
    const inner = TIME_TAIL.exec(rest);
    if (inner) add(inner[1]!, readTime(inner[3], inner[4]!, part[2]), true);
    // "at 7 in the evening"
    const alone = TIME_ONLY.exec(rest);
    if (alone) add('', readTime(alone[1] ?? 'at ', alone[2]!, part[2]), true);
  }

  const head = TIME_HEAD.exec(t);
  if (head) {
    const time = readTime(head[1], head[2]!);
    if (!time?.loose) {
      add(head[3]!, time);
      // "at 8 tomorrow night"
      const inner = PART_TAIL.exec(head[3]!);
      if (inner) add(inner[1]!, readTime(head[1], head[2]!, inner[2]), true);
    }
  }
  return out;
}

const clockText = (t: Time): string => `${pad(t.h)}:${pad(t.m)}`;

// ---------------------------------------------------------------- one-off dates

interface Day {
  date: ISODate;
  /** Set only by "in 2 hours". */
  time?: string;
  /** Days to move on when the date is today and the time has already gone. 0 = stay put. */
  roll: number;
}

const fixed = (date: ISODate): Day => ({ date, roll: 0 });

function monthDay(m: number, d: number, year: string | undefined, now: Now): Day | null {
  let y = Number(year ?? now.date.slice(0, 4));
  if (year?.length === 2) y += 2000;
  if (year === undefined && `${pad(m)}-${pad(d)}` < now.date.slice(5)) y += 1;
  return m >= 1 && m <= 12 && d >= 1 && d <= monthLength(y, m) ? fixed(iso(y, m, d)) : null;
}

const MONTH_FIRST = re(`(${MONTH})(?: (\\d{1,2})(?:st|nd|rd|th)?)?(?: (\\d{4}))?`);
const DAY_FIRST = re(`(?:the )?(\\d{1,2})(?:st|nd|rd|th)?(?: of)? (${MONTH})(?: (\\d{4}))?`);
const DOW_THEN = re(
  `${DOW} ((?:the )?\\d{1,2}(?:st|nd|rd|th)|(?:the )?\\d{1,2}(?:st|nd|rd|th)?(?: of)? ${MONTH}(?: \\d{4})?|${MONTH} \\d.*|\\d+[-/].*)`,
);
const THIS_DOW = re(`(this |next )?(${DOW})`);
const MID_MONTH = re(`mid[ -](${MONTH})`);
const END_MONTH = re(`(?:the )?end of (${MONTH})`);
const THEN_DOW = re(`((?=.*\\d).*(?:${MONTH}|[-/]).*) ${DOW}`);
const SPAN_FROM = re(`(?:in )?(${NUM}) ${UNIT} from (.+)`);
const DURATIONS = [
  re(`(?:in )?(${NUM}) ${UNIT}`),
  re(`\\+ ?(\\d{1,4}) ?${UNIT}`),
  re(`(${NUM}) ${UNIT} from (?:now|today)`),
];

function parseDay(text: string, now: Now): Day | null {
  const t = text.replace(/,/g, ' ').replace(/ +/g, ' ').trim();
  const today = now.date;
  const y = +today.slice(0, 4);
  const m = +today.slice(5, 7);
  const monthEnd = iso(y, m, monthLength(y, m));
  // On a Sunday the current weekend began yesterday.
  const saturday = weekday(today) === 0 ? addDays(today, -1) : addDays(today, 6 - weekday(today));

  switch (t) {
    case 'today': case 'tod': return fixed(today);
    case 'tomorrow': case 'tom': case 'tmr': return fixed(addDays(today, 1));
    case 'day after tomorrow': case 'the day after tomorrow': return fixed(addDays(today, 2));
    case 'yesterday': return fixed(addDays(today, -1));
    case 'day before yesterday': case 'the day before yesterday': return fixed(addDays(today, -2));
    case 'next week': return fixed(addDays(today, ((8 - weekday(today)) % 7) || 7));
    case 'next month': return fixed(addMonths(today, 1));
    case 'next year': return fixed(addMonths(today, 12));
    case 'weekend': case 'this weekend': return fixed(maxDate(today, saturday));
    case 'next weekend': return fixed(addDays(saturday, 7));
    case 'later this week': return fixed(addDays(today, 2));
    case 'end of month': case 'end of the month': case 'the end of the month':
    case 'last day': case 'last day of month': case 'last day of the month': return fixed(monthEnd);
    case 'first day': return fixed(today.endsWith('-01') ? today : addDays(monthEnd, 1));
    case 'end of year': case 'end of the year': case 'the end of the year': return fixed(iso(y, 12, 31));
  }

  let x = THIS_DOW.exec(t);
  if (x) {
    const ahead = (dowOf(x[2]!) - weekday(today) + 7) % 7;
    return x[1] === 'next ' ? fixed(addDays(today, ahead + 7)) : { date: addDays(today, ahead), roll: 7 };
  }

  if ((x = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(t))) return monthDay(+x[2]!, +x[3]!, x[1], now);
  if ((x = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?$/.exec(t))) return monthDay(+x[1]!, +x[2]!, x[3], now);
  if ((x = MONTH_FIRST.exec(t))) return monthDay(monthOf(x[1]!), Number(x[2] ?? 1), x[3], now);
  if ((x = DAY_FIRST.exec(t))) return monthDay(monthOf(x[2]!), +x[1]!, x[3], now);
  if ((x = MID_MONTH.exec(t))) return monthDay(monthOf(x[1]!), 15, undefined, now);
  if ((x = END_MONTH.exec(t))) {
    const mm = monthOf(x[1]!);
    const yy = mm < m ? y + 1 : y;
    return fixed(iso(yy, mm, monthLength(yy, mm)));
  }

  if ((x = /^(?:the )?(\d{1,2})(?:st|nd|rd|th)$/.exec(t))) {
    const d = +x[1]!;
    if (d < 1 || d > 31) return null;
    // The next month that really has that day.
    for (let i = d >= +today.slice(8) ? 0 : 1; ; i++) {
      const first = addMonths(`${today.slice(0, 7)}-01`, i);
      if (d <= monthLength(+first.slice(0, 4), +first.slice(5, 7))) return fixed(addDays(first, d - 1));
    }
  }

  for (const pattern of DURATIONS) {
    if (!(x = pattern.exec(t))) continue;
    const span = spanOf(numberOf(x[1]!), x[2]!);
    if (span.unit !== 'minute') return fixed(addSpan(today, span.n, span.unit));
    const at = addMinutes(today, now.time, span.n);
    return { date: dateOf(at), time: at.slice(11), roll: 0 };
  }

  // "a week from friday"
  if ((x = SPAN_FROM.exec(t))) {
    const span = spanOf(numberOf(x[1]!), x[2]!);
    const base = span.unit === 'minute' ? null : parseDay(x[3]!, now);
    return base && !base.time && span.unit !== 'minute' ? fixed(addSpan(base.date, span.n, span.unit)) : null;
  }

  for (const [pattern, mm, dd] of HOLIDAYS) if (pattern.test(t)) return monthDay(mm, dd, undefined, now);

  // "fri jan 8", "jan 8 fri": the written date decides.
  x = DOW_THEN.exec(t) ?? THEN_DOW.exec(t);
  return x && parseDay(x[1]!, now);
}

interface OneOff {
  date: ISODate;
  time: string | null;
  /** The phrase without its time; empty for a time alone. */
  core: string;
  loose: boolean;
}

function parseOneOff(text: string, now: Now): OneOff | null {
  const t = text.replace(/\btonight\b/, 'this night');
  for (const { rest, time, part } of peelTime(t)) {
    const day =
      rest === '' || (rest === 'this' && part) ? { date: now.date, roll: 1 } : parseDay(rest, now);
    if (!day || day.date.length !== 10) continue;
    if (!time) return { date: day.date, time: day.time ?? null, core: rest, loose: false };
    if ('time' in day && day.time) continue;
    let { date } = day;
    let clock = clockText(time);
    if (date === now.date && clock < now.time) {
      const later = `${pad(time.h + 12)}:00`;
      if (time.bare && time.h >= 1 && time.h < 12 && later >= now.time) clock = later;
      else date = addDays(date, day.roll);
    }
    return { date, time: clock, core: rest, loose: time.loose };
  }
  return null;
}

// ---------------------------------------------------------------- repeating rules

/** One entry of a list such as "every 1st wed jan, 15, last day". */
interface Item {
  /** Position in the month, -1 = last, null = every one. */
  nth: number | null;
  of: 'day' | 'workday' | number; // number = weekday
  month: number | null;
  ordinal: boolean;
}

type Pattern =
  | { kind: 'interval'; n: number; unit: Unit }
  | { kind: 'list'; items: Item[]; weeks: number };

interface Rule {
  pattern: Pattern;
  /** "every!" and "after": count from completion. */
  fromDone: boolean;
  time: string | null;
}

const SHORTHAND: [RegExp, string][] = [
  [/^everyday\b/, 'every day'],
  [/^daily\b/, 'every day'],
  [/^weekly\b/, 'every week'],
  [/^monthly\b/, 'every month'],
  [/^quarterly\b/, 'every quarter'],
  [/^(?:yearly|annually)\b/, 'every year'],
  [/^hourly\b/, 'every hour'],
];
const INTERVAL = re(`(?:(other|${NUM}) )?${UNIT}`);
const NTH_INTERVAL = re(`(${ORDINAL}) (week|month|quarter|year)`);
const INTERVAL_ON = new RegExp(`^((?:(?:other|${NUM}) )?(?:week|wk|month|year)s?) on (?:the )?(.+)$`);
const ITEM_MONTH_FIRST = re(`(${MONTH})(?: (\\d{1,2})(?:st|nd|rd|th)?)?`);
const ITEM_DAY = re(`(\\d{1,2})(st|nd|rd|th)?(?: of)?(?: (${MONTH}))?`);
const ITEM_NTH = re(`(${ORDINAL}) (day|workday|weekday|${DOW})(?: of| in)?(?: (${MONTH}))?`);
const ITEM_FIRST_OF = re(`(${ORDINAL}) of (${MONTH})`);
const ITEM_COUNT = re(`(\\d) (${DOW})s`);
const ITEM_RANGE = re(`(${DOW}) ?- ?(${DOW})`);
const ITEM_DOW = re(`(${DOW})s?`);
/** Between two weekdays a space, slash or plus also separates: "mon wed fri", "mon/wed/fri". */
const DOW_GAP = new RegExp(`\\b(${DOW}) ?[ /+] ?(?=${DOW}\\b)`, 'g');

function parseItem(s: string): Item[] | null {
  const one = (nth: number | null, of: Item['of'], month: string | undefined, ordinal = false): Item[] | null => {
    const mm = month ? monthOf(month) : null;
    const max = of === 'day' ? (mm ? monthLength(2000, mm) : 31) : of === 'workday' ? 23 : 5;
    if (nth !== null && nth !== -1 && (nth < 1 || nth > max)) return null;
    return [{ nth, of, month: mm, ordinal }];
  };
  const kind = (w: string): Item['of'] => (w === 'day' ? 'day' : /^(?:work|week)day$/.test(w) ? 'workday' : dowOf(w));

  let x = ITEM_MONTH_FIRST.exec(s);
  if (x) return one(Number(x[2] ?? 1), 'day', x[1]);
  if ((x = ITEM_DAY.exec(s))) return one(+x[1]!, 'day', x[3], x[2] !== undefined && !x[3]);
  if ((x = ITEM_NTH.exec(s))) return one(ordinalOf(x[1]!), kind(x[2]!), x[3]);
  if ((x = ITEM_FIRST_OF.exec(s))) return one(ordinalOf(x[1]!), 'day', x[2]);
  if ((x = ITEM_COUNT.exec(s))) return one(+x[1]!, dowOf(x[2]!), undefined);
  if (/^(?:work|week)days?$/.test(s)) return one(null, 'workday', undefined);
  if (/^weekends?$/.test(s)) return one(null, 6, undefined);
  if ((x = ITEM_RANGE.exec(s))) {
    const from = dowOf(x[1]!);
    const count = (dowOf(x[2]!) - from + 7) % 7;
    return Array.from({ length: count + 1 }, (_, i) => ({ nth: null, of: (from + i) % 7, month: null, ordinal: false }));
  }
  if ((x = ITEM_DOW.exec(s))) return one(null, dowOf(x[1]!), undefined);
  return null;
}

function parseItems(text: string): Item[] | null {
  const items: Item[] = [];
  // "every monday and" is a list cut short; the "and" belongs to the sentence.
  if (/(?:^|[ ,&])(?:and|&)$/.test(text)) return null;
  for (const part of text.replace(/ of (?:the |each |every )?month$/, '').replace(DOW_GAP, '$1, ').split(/\s*(?:,|&|\band\b)\s*/)) {
    if (part === '') continue;
    const item = parseItem(part.trim());
    if (!item) return null;
    items.push(...item);
  }
  // "1st and 3rd monday" shares the weekday, "5, 20 jan" shares the month.
  for (let i = items.length - 2; i >= 0; i--) {
    const item = items[i]!;
    const next = items[i + 1]!;
    if (item.ordinal && next.nth !== null && next.of !== 'day') item.of = next.of;
    if (item.of === 'day' && next.of === 'day') item.month ??= next.month;
  }
  for (let i = 1; i < items.length; i++) {
    if (items[i]!.of === 'day' && items[i - 1]!.of === 'day') items[i]!.month ??= items[i - 1]!.month;
  }
  return items.length ? items : null;
}

const isWeekdays = (items: Item[]): boolean => items.every((i) => i.nth === null && typeof i.of === 'number');

function parsePattern(t: string): Pattern | null {
  const count = (s: string | undefined): number => (s === undefined ? 1 : s === 'other' ? 2 : numberOf(s));
  let x = INTERVAL.exec(t);
  if (x) {
    const n = count(x[1]);
    return n < 1 || n > 999 ? null : { kind: 'interval', ...spanOf(n, x[2]!) };
  }
  if ((x = NTH_INTERVAL.exec(t))) {
    const n = ordinalOf(x[1]!);
    return n < 1 ? null : { kind: 'interval', ...spanOf(n, x[2]!) };
  }
  if ((x = INTERVAL_ON.exec(t))) {
    const items = parseItems(x[2]!);
    const every = INTERVAL.exec(x[1]!);
    if (!items || !every) return null;
    const n = count(every[1]);
    if (n === 1) return { kind: 'list', items, weeks: 1 };
    return n > 1 && n < 1000 && /^w/.test(every[2]!) && isWeekdays(items) ? { kind: 'list', items, weeks: n } : null;
  }
  if (t.startsWith('other ')) {
    const items = parseItems(t.slice(6));
    return items && isWeekdays(items) ? { kind: 'list', items, weeks: 2 } : null;
  }
  const items = parseItems(t);
  return items && { kind: 'list', items, weeks: 1 };
}

const DAY_THEN_RULE = /^(?:the )?(?!every|each)(.+?) (?:of (?:every|each) (month)|every (week|year)|(week|year)ly)( .+)?$/;

/** Reads the rule itself, without its starting and ending clauses. */
function parseRule(text: string): Rule | null {
  // "the 1st of every month", "jan 5 every year", "monday every week": the day comes first.
  const x = DAY_THEN_RULE.exec(text);
  if (x) {
    const rule = parseEvery(`every ${x[1] === 'end' ? 'last day' : x[1]}${x[5] ?? ''}`);
    const items = rule?.pattern.kind === 'list' && rule.pattern.weeks === 1 ? rule.pattern.items : [];
    const fits = (i: Item): boolean => {
      if (x[2]) return i.nth !== null && i.month === null;
      return (x[3] ?? x[4]) === 'week' ? i.nth === null && typeof i.of === 'number' : i.month !== null && /\d/.test(x[1]!);
    };
    if (rule && items.length && items.every(fits)) return rule;
  }
  return parseEvery(text);
}

function parseEvery(text: string): Rule | null {
  for (const { rest, time, part } of peelTime(text)) {
    let t = rest;
    for (const [pattern, long] of SHORTHAND) t = t.replace(pattern, long);
    const prefix = /^(?:(?:every|ev)(!)?|(after))(?: |$)/.exec(t);
    if (!prefix) continue;
    let body = t.slice(prefix[0].length);
    if (part && (body === '' || body === 'other')) body = `${body} day`.trim();
    const pattern = parsePattern(body);
    if (!pattern || (prefix[2] && pattern.kind !== 'interval')) continue;
    if (time && pattern.kind === 'interval' && pattern.unit === 'minute') continue;
    return { pattern, fromDone: Boolean(prefix[1] || prefix[2]), time: time && clockText(time) };
  }
  return null;
}

function itemMatches(item: Item, date: ISODate): boolean {
  const y = +date.slice(0, 4);
  const m = +date.slice(5, 7);
  const d = +date.slice(8, 10);
  const length = monthLength(y, m);
  if (item.month !== null && item.month !== m) return false;
  // A day the month lacks falls on its last day: "every 31" and "every feb 29".
  if (item.of === 'day') return d === (item.nth === -1 ? length : Math.min(item.nth ?? d, length));
  const dow = weekday(date);
  if (typeof item.of === 'number') {
    if (dow !== item.of) return false;
    return item.nth === null || (item.nth === -1 ? d + 7 > length : Math.ceil(d / 7) === item.nth);
  }
  const works = (day: number): boolean => ![0, 6].includes((((dow + day - d) % 7) + 7) % 7);
  if (!works(d)) return false;
  if (item.nth === null) return true;
  const [from, to] = item.nth === -1 ? [d + 1, length] : [1, d];
  let seen = 0;
  for (let day = from; day <= to; day++) if (works(day)) seen++;
  return seen === (item.nth === -1 ? 0 : item.nth);
}

/** First matching day from `from` on. `anchor` lies in a week that counts, for fortnightly rules. */
function scan(items: Item[], weeks: number, anchor: ISODate | null, from: ISODate): ISODate | null {
  // 41 years is enough for the rarest rule, "every 5th monday feb" across a skipped leap year.
  const limit = Math.max(15000, weeks * 14);
  for (let i = 0; i < limit; i++) {
    const date = addDays(from, i);
    if (anchor && weeks > 1 && (weekIndex(date) - weekIndex(anchor)) % weeks !== 0) continue;
    if (items.some((item) => itemMatches(item, date))) return date;
  }
  return null;
}

interface Series {
  rule: Rule;
  start: OneOff | null;
  end: ISODate | null;
  string: string;
}

const CLAUSE = / (starting|starts|start|beginning|from|until|till|through|ending|ends|for)(?: (?:from|on))? /;
const FOR_SPAN = re(`(${NUM}) (day|week|month|year)s?`);

function parseSeries(text: string, now: Now): Series | null {
  const [head, ...clauses] = text.split(CLAUSE);
  const ruleText = head!.replace(/[ ,]+$/, '').replace(/^(?:on|by) /, '');
  const rule = parseRule(ruleText);
  if (!rule) return null;

  let startText: string | undefined;
  let endText: string | undefined;
  let endKind = '';
  for (let i = 0; i < clauses.length; i += 2) {
    const word = clauses[i]!;
    const value = clauses[i + 1]!.replace(/[ ,]+$/, '');
    if (/^(?:start|begin|from)/.test(word)) {
      if (startText !== undefined) return null;
      startText = value;
    } else {
      if (endText !== undefined) return null;
      endText = value;
      endKind = word;
    }
  }

  const start = startText === undefined ? null : parseOneOff(startText, now);
  if (startText !== undefined && !start) return null;

  let end: ISODate | null = null;
  let endTime: string | null = null;
  if (endText !== undefined) {
    const from = start?.date ?? now.date;
    if (endKind === 'for') {
      const x = FOR_SPAN.exec(endText);
      if (!x) return null;
      const span = spanOf(numberOf(x[1]!), x[2]!);
      end = addSpan(from, span.n, span.unit === 'month' ? 'month' : 'day');
    } else {
      // Read from the start date, so "from feb 1 until jan 20" ends the year after.
      const last = parseOneOff(endText, { date: from, time: '00:00' });
      if (!last || last.core === '' || last.core === 'this') return null;
      end = last.date;
      endTime = last.time;
    }
    if (end.length !== 10) return null;
  }

  // One time in total, wherever it was written: "every day starting jan 3 at 9am".
  const byMinutes = rule.pattern.kind === 'interval' && rule.pattern.unit === 'minute';
  const times = [rule.time, byMinutes ? null : start?.time, endTime].filter((v) => v != null);
  if (times.length > 1 || (byMinutes && endTime)) return null;
  const moved = rule.time ? null : (times[0] ?? null);
  return {
    rule: { ...rule, time: rule.time ?? moved },
    start,
    end,
    string: ruleText + (moved ? ` at ${moved}` : '') + (end ? ` ending ${end}` : ''),
  };
}

function firstDue({ rule, start }: Series, now: Now): string | null {
  const { pattern, time } = rule;
  const gone = (date: ISODate): boolean => date < now.date || (date === now.date && time !== null && time < now.time);

  if (pattern.kind === 'list') {
    let from = maxDate(start?.date ?? now.date, now.date);
    if (gone(from)) from = addDays(from, 1);
    const date = scan(pattern.items, pattern.weeks, start?.date ?? null, from);
    return date && join(date, time);
  }
  if (pattern.unit === 'minute') return join(start?.date ?? now.date, start?.time ?? now.time);
  if (!start) return join(gone(now.date) ? addDays(now.date, 1) : now.date, time);

  let date = start.date;
  // Always step from the start itself, so a clamped month end does not stick.
  for (let i = 1; gone(date); i++) date = addSpan(start.date, pattern.n * i, pattern.unit);
  return join(date, time);
}

/** Where a repeating task goes when completed now; null when it does not repeat or the series is over. */
export function nextDue(due: Due, now: Now): Due | null {
  if (!due.recurring) return null;
  const series = parseSeries(normalize(due.string), now);
  const date = series && following(series, due.date, now);
  return date ? { date, string: due.string, recurring: true } : null;
}

/** Enough for any calendar page; only rules that repeat within the day can run out sooner. */
const MAX_STEPS = 5000;

/**
 * The dates a repeating task will have after its present one, from `from` to `to` inclusive, in the form of
 * `Due.date`. Assumes each occurrence is done when it is due, and one that is overdue now. At most `limit`.
 */
export function nextOccurrences(due: Due, now: Now, from: ISODate, to: ISODate, limit = 100): string[] {
  const out: string[] = [];
  // Read once: "for 3 weeks" counts from now, not from each occurrence.
  const series = due.recurring ? parseSeries(normalize(due.string), now) : null;
  if (!series) return out;
  let at = due.date;
  for (let step = 0; step < MAX_STEPS && out.length < limit; step++) {
    const moment: Now = { date: dateOf(at), time: timeOf(at) ?? '00:00' };
    const done = join(moment.date, moment.time) > join(now.date, now.time) ? moment : now;
    const next = following(series, at, done);
    if (!next || dateOf(next) > to) break;
    if (dateOf(next) >= from) out.push(next);
    at = next;
  }
  return out;
}

function following(series: Series, current: string, now: Now): string | null {
  const { rule: { pattern, fromDone, time: ruleTime }, end } = series;
  const today = now.date;
  const dueDate = dateOf(current);
  const dueTime = timeOf(current);
  const time = ruleTime ?? dueTime;
  const nowAt = `${today}T${now.time}`;

  const pick = (): string | null => {
    if (pattern.kind === 'interval' && pattern.unit === 'minute') {
      const fromNow = addMinutes(today, now.time, pattern.n);
      const fromDue = addMinutes(dueDate, dueTime ?? '00:00', pattern.n);
      return fromDone ? (fromNow > current ? fromNow : fromDue) : fromDue > nowAt ? fromDue : fromNow;
    }

    // A time later today still counts as the next one for "every day at 9pm" and calendar patterns.
    const daily = pattern.kind === 'interval' && pattern.unit === 'day' && pattern.n === 1 && !fromDone;
    if (pattern.kind === 'list' || daily) {
      const later = (date: ISODate): boolean =>
        time
          ? `${date}T${time}` > nowAt && (dueTime ? `${date}T${time}` > current : date > dueDate)
          : date > today && date > dueDate;
      let from = maxDate(today, dueDate);
      if (!later(from)) from = addDays(from, 1);
      if (pattern.kind !== 'list') return join(from, time);
      const date = scan(pattern.items, pattern.weeks, dueDate, from);
      return date && join(date, time);
    }

    const unit = pattern.unit === 'month' ? 'month' : 'day';
    const latest = maxDate(today, dueDate);
    const counted = addSpan(fromDone ? today : latest, pattern.n, unit);
    return join(counted > dueDate ? counted : addSpan(latest, pattern.n, unit), time);
  };

  const date = pick();
  return !date || (end && dateOf(date) > end) ? null : date;
}

// ---------------------------------------------------------------- entry points

interface Parsed {
  due: Due;
  oneOff: OneOff | null;
}

function parse(text: string, now: Now): Parsed | null {
  const t = normalize(text);
  if (!t) return null;
  const series = parseSeries(t, now);
  if (series) {
    const date = firstDue(series, now);
    if (!date || (series.end && dateOf(date) > series.end)) return null;
    return { due: { date, string: series.string, recurring: true }, oneOff: null };
  }
  const string = t.replace(/^(?:on|by) /, '');
  const day = parseOneOff(string.replace(/^(\d{4}-\d{2}-\d{2})t(?=\d)/, '$1 '), now);
  if (!day) return null;
  return { due: { date: join(day.date, day.time), string, recurring: false }, oneOff: day };
}

/** The whole text must be a date phrase. */
export function parseDue(text: string, now: Now): Due | null {
  return parse(text, now)?.due ?? null;
}

const STARTER = new RegExp(
  `^(?:on|by|at|@.*|in|after|the|day|this|next|later|mid|end|first|last|every!?|ev!?|everyday|daily|weekly|monthly|quarterly|yearly|annually|hourly|today|tomorrow|tmr|tonight|yesterday|weekend|noon|midnight|new|valentine.*|halloween|christmas|\\+?\\d.*|${NUM}|${DOW},?|${MONTH}|mid-.*)$`,
);
const BARE_WORDS = /^(?:sat|sun|mon|weekend|first day|last day|1\/[234]|[23]\/[34]|new year.*|valentine.*|halloween|christmas.*)$/;
const BARE_SPAN = re(`${NUM} ${UNIT}`);
const BARE_ORDINAL = /^(?:the )?\d{1,2}(?:st|nd|rd|th)$/;
const AFTER_ORDINAL = /^(?:at|for|with|and|or|to|in|if|then|p[1-4])$/;
const AFTER_MAY = /^(?:be|have|not|need|also|come|go|take|want|get|or)$/;
const LOOSE_NUMBER = /(?:^|[ ,])\d{1,2}$/;
const DATED_NUMBER = new RegExp(`(?!may|mar)${MONTH} \\d{1,2}$`);

/** Whether a phrase that parses is really meant as a date inside a sentence, given what follows it. */
function meantAsDate(phrase: string, oneOff: OneOff | null, after: string): boolean {
  const t = normalize(phrase);
  const next = /^\s+([\p{L}\p{N}]+)/u.exec(after)?.[1]?.toLowerCase() ?? '';
  // Names: "call tom at 3pm".
  if (/\b(?:tom|tod)\b/.test(t)) return false;
  // A count, not a date: "look at 3 houses", "every 15 pages".
  if (LOOSE_NUMBER.test(t) && !DATED_NUMBER.test(t) && /(?:[^s]s|people)$/.test(next)) return false;
  if (!oneOff) return true;

  const { core, time, loose } = oneOff;
  if (MONTH_ONLY.test(core)) return false;
  if (BARE_SPAN.test(core) && !/^in /.test(core)) return false;
  if (loose && /^(?:sat|sun)$/.test(core)) return false;
  if (/^\d{1,2} (?:may|march)$/.test(core) && AFTER_MAY.test(next)) return false;
  // "meet at 3pm 2nd floor"
  if (time && !(BARE_ORDINAL.test(core) && t.endsWith(core))) return true;
  if (BARE_ORDINAL.test(core)) return next === '' || AFTER_ORDINAL.test(next);
  return !BARE_WORDS.test(core) || /^(?:on|by) /.test(t);
}

const PAST_DOW = new RegExp(`^${DOW}\\b`, 'i');
const MAX_WORDS = 24;

interface Phrase {
  due: Due;
  start: number;
  end: number;
}
interface Word {
  start: number;
  end: number;
}

function wordsOf(text: string): Word[] {
  return [...text.matchAll(/\S+/g)].map((w) => {
    const lead = /^[("'“‘[]*/.exec(w[0])![0].length;
    const trail = /[.,;:!?)\]"'”’…]*$/.exec(w[0])![0].length;
    return { start: w.index + lead, end: w.index + Math.max(lead, w[0].length - trail) };
  });
}

/** The longest date phrase that starts at word i, ends before word `limit` and has more than `atLeast` characters. */
function phraseAt(text: string, words: Word[], i: number, limit: number, now: Now, atLeast = 0): Phrase | null {
  const { start, end: firstEnd } = words[i]!;
  if (!STARTER.test(text.slice(start, firstEnd).toLowerCase())) return null;
  // "last friday" is over, not the coming one.
  if (i > 0 && /^last$/i.test(text.slice(words[i - 1]!.start, start).trim()) && PAST_DOW.test(text.slice(start, firstEnd))) return null;
  for (let j = Math.min(limit, i + MAX_WORDS) - 1; j >= i; j--) {
    const { end } = words[j]!;
    if (end - start <= atLeast) return null;
    const phrase = text.slice(start, end);
    const found = parse(phrase, now);
    if (found && meantAsDate(phrase, found.oneOff, text.slice(end, end + 40))) {
      // The dot of a closing "p.m." belongs to it.
      const dot = /\b[ap]\.m$/i.test(phrase) && text[end] === '.' ? 1 : 0;
      return { due: found.due, start, end: end + dot };
    }
  }
  return null;
}

/** The longest date phrase inside a sentence; the first one when lengths tie. */
export function findDue(text: string, now: Now): Phrase | null {
  const words = wordsOf(text);
  let best: Phrase | null = null;
  for (let i = 0; i < words.length; i++) {
    best = phraseAt(text, words, i, words.length, now, best ? best.end - best.start : 0) ?? best;
  }
  return best;
}

/** Every date phrase, in text order. Where two overlap the longer one is kept. */
export function findDues(text: string, now: Now): Phrase[] {
  const words = wordsOf(text);
  // Each word is read once, and again only when a longer phrase cuts its own short.
  const longest = words.map((_, i) => phraseAt(text, words, i, words.length, now));
  const out: Phrase[] = [];
  const search = (from: number, to: number): void => {
    while (from < to) {
      let at = -1;
      for (let i = from; i < to; i++) {
        let phrase = longest[i];
        if (phrase && phrase.end > words[to - 1]!.end + 1) phrase = longest[i] = phraseAt(text, words, i, to, now);
        if (phrase && (at < 0 || phrase.end - phrase.start > longest[at]!.end - longest[at]!.start)) at = i;
      }
      if (at < 0) return;
      const hit = longest[at]!;
      search(from, at);
      out.push(hit);
      while (from < to && words[from]!.start < hit.end) from++;
    }
  };
  search(0, words.length);
  return out;
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Short label for a task row: "Today 3:00 PM", "Monday", "Jan 5", "Jan 5 2028". */
export function formatDue(due: Due, now: Now): string {
  const date = dateOf(due.date);
  const time = timeOf(due.date);
  const away = diffDays(date, now.date);
  let label: string;
  if (away === 0) label = 'Today';
  else if (away === 1) label = 'Tomorrow';
  else if (away === -1) label = 'Yesterday';
  else if (away > 1 && away < 7) label = DAY_NAMES[weekday(date)]!;
  else {
    label = `${MONTH_NAMES[+date.slice(5, 7) - 1]} ${+date.slice(8, 10)}`;
    if (date.slice(0, 4) !== now.date.slice(0, 4)) label += ` ${date.slice(0, 4)}`;
  }
  if (!time) return label;
  const h = +time.slice(0, 2);
  return `${label} ${h % 12 || 12}:${time.slice(3, 5)} ${h < 12 ? 'AM' : 'PM'}`;
}
