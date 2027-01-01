/** Small date rules behind the pickers. Phrases themselves are read by core. */
import { addDays, diffDays, formatDue, parseDue, weekday } from '@todoer/core';
import type { Alert, AlertDraft, Due, ISODate, Now } from '@todoer/core';

export const dayOf = (date: string): ISODate => date.slice(0, 10);
export const timeOf = (date: string): string | null => (date.length > 10 ? date.slice(11, 16) : null);
export const isTimed = (due: Due | null): boolean => due !== null && due.date.length > 10;

/** A one-off date, written so that core reads it back the same. */
export function dueOn(day: ISODate, time: string | null = null): Due {
  return time === null
    ? { date: day, string: day, recurring: false }
    : { date: `${day}T${time}`, string: `${day} ${time}`, recurring: false };
}

/** "New York time", for a rule made in another time zone. */
export const zoneText = (zone: string): string => `${zone.split('/').at(-1)!.replaceAll('_', ' ')} time`;
/** The rule of a repeating task, with the zone its times are in when that is not this one. */
export const ruleText = (due: Due): string => (due.zone ? `${due.string} (${zoneText(due.zone)})` : due.string);

/** Another day, keeping the time. A repeating task only moves this one occurrence. */
export function setDay(due: Due | null, day: ISODate): Due {
  const time = due && timeOf(due.date);
  return due?.recurring ? { ...due, date: time ? `${day}T${time}` : day } : dueOn(day, time);
}

/** A deadline on another day, keeping its time. */
export const deadlineOn = (deadline: string | null, day: ISODate): string => dueOn(day, deadline && timeOf(deadline)).date;

/**
 * A date picked for several tasks at once: every task keeps its own time unless one was picked, and
 * its repeat rule unless a new one was.
 */
export function applyPicked(due: Due | null, picked: Due | null): Due | null {
  if (!picked || picked.recurring) return picked;
  const [day = '', time] = picked.date.split('T');
  if (time === undefined) return setDay(due, day);
  return due?.recurring ? { ...due, date: picked.date } : picked;
}

const CLOCK = String.raw`(?:noon|midnight|\d{1,2}:\d{2}(?: ?[ap]\.?m\.?)?|\d{1,2} ?[ap]\.?m\.?)`;
const RULE_TIME = new RegExp(
  String.raw`(?: (?:at |@ ?)?${CLOCK}(?![\w:])| (?:at |@ ?)\d{1,2}(?![\w:-]))(?: in the (?:morning|afternoon|evening)| at night)?`, 'i',
);

/** Another time on the same day, or none. For a repeating task the rule is rewritten too. */
export function setTime(due: Due | null, time: string | null, now: Now): Due {
  if (!due) return (time && parseDue(time, now)) || dueOn(now.date, time);
  const day = dayOf(due.date);
  if (!due.recurring) return dueOn(day, time);
  const date = time ? `${day}T${time}` : day;
  const [rule, end = ''] = due.string.split(/(?= (?:ending|ends|until|till|through|for) )/);
  const bare = rule!.replace(RULE_TIME, '');
  // "every morning" has a time of its own.
  for (const string of [bare.replace(/ (?:morning|afternoon|evening|night)\b/i, ' day'), bare]) {
    const next = `${string}${time ? ` at ${time}` : ''}${end}`;
    const read = parseDue(next, now);
    if (read?.recurring && timeOf(read.date) === time) return { date, string: read.string, recurring: true };
  }
  return { ...due, date };
}

const TIME_ONLY = new RegExp(
  String.raw`^(?:(?:at |@ ?)?${CLOCK}|(?:at |@ ?)\d{1,2})(?: in the (?:morning|afternoon|evening)| at night)?$`, 'i',
);

/** A time typed on its own belongs to the day that is already set. */
export function onBaseDay(due: Due, base: Due | null, now: Now): Due {
  if (!base || due.recurring || !isTimed(due) || !TIME_ONLY.test(due.string)) return due;
  return setTime(base, timeOf(due.date), now);
}

/** What the date field means while `base` is set. */
export function readDate(text: string, base: Due | null, now: Now): Due | null {
  const due = parseDue(text, now);
  return due && onBaseDay(due, base, now);
}

export function readTime(text: string, now: Now): string | null {
  const t = text.trim();
  if (t === '') return null;
  const due = parseDue(`today at ${t}`, now) ?? parseDue(`today ${t}`, now);
  return due && !due.recurring ? timeOf(due.date) : null;
}

export function timeLabel(time: string): string {
  const h = Number(time.slice(0, 2));
  return `${h % 12 || 12}:${time.slice(3, 5)} ${h < 12 ? 'AM' : 'PM'}`;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December',
];
const monthName = (date: ISODate): string => MONTHS[Number(date.slice(5, 7)) - 1]!;
const dayNumber = (date: ISODate): number => Number(date.slice(8, 10));

/** "Wednesday, March 11 2026", for screen readers. */
export const longDay = (day: ISODate): string => `${DAYS[weekday(day)]}, ${monthName(day)} ${dayNumber(day)} ${day.slice(0, 4)}`;
/** "Wed", or "Mon Mar 23" when it is not one of the next days. */
export function shortDay(day: ISODate, today: ISODate): string {
  const name = DAYS[weekday(day)]!.slice(0, 3);
  const away = diffDays(day, today);
  return away >= 0 && away < 7 ? name : `${name} ${monthName(day).slice(0, 3)} ${dayNumber(day)}`;
}
export const monthLabel = (month: string): string => `${monthName(`${month}-01`)} ${month.slice(0, 4)}`;

export const monthOf = (day: ISODate): string => day.slice(0, 7);
export function addMonth(month: string, by: number): string {
  const total = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + by;
  return `${String(Math.floor(total / 12)).padStart(4, '0')}-${String((total % 12) + 1).padStart(2, '0')}`;
}
/** How many days after the first day of its week a day is. */
export const dayInWeek = (day: ISODate, weekStart: number): number => (weekday(day) - weekStart + 7) % 7;

/** Six weeks, so the grid never changes its height. `weekStart` is 0 for Sunday, 1 for Monday. */
export function monthDays(month: string, weekStart = 0): ISODate[] {
  const first = `${month}-01`;
  const start = addDays(first, -dayInWeek(first, weekStart));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

function nth(n: number): string {
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
  return `${n}${suffix}`;
}

/** Common rules that fit the day already chosen, or today. */
export function repeatChoices(due: Due | null, now: Now): { label: string; due: Due }[] {
  const day = due ? dayOf(due.date) : now.date;
  const time = due && timeOf(due.date);
  const name = DAYS[weekday(day)]!;
  const rules = [
    ['Every day', 'every day'],
    [`Every week on ${name}`, `every ${name.toLowerCase()}`],
    ['Every weekday (Mon to Fri)', 'every weekday'],
    [`Every month on the ${nth(dayNumber(day))}`, `every ${nth(dayNumber(day))}`],
    [`Every year on ${monthName(day)} ${dayNumber(day)}`, `every ${monthName(day).slice(0, 3).toLowerCase()} ${dayNumber(day)}`],
  ];
  return rules.flatMap(([label, rule]) => {
    const read = parseDue(`${rule}${time ? ` at ${time}` : ''} starting ${day}`, now);
    return read ? [{ label: label!, due: read }] : [];
  });
}

/** Which of the date colors suits a day. */
export function dateTone(date: string, today: ISODate): 'overdue' | 'today' | 'tomorrow' | 'week' | 'later' {
  const away = diffDays(dayOf(date), today);
  return away < 0 ? 'overdue' : away === 0 ? 'today' : away === 1 ? 'tomorrow' : away < 7 ? 'week' : 'later';
}

export function alertLabel(alert: Alert | AlertDraft, now: Now): string {
  if (alert.type === 'absolute') return formatDue({ date: alert.at, string: '', recurring: false }, now);
  const m = alert.minutesBefore;
  const forDeadline = alert.type === 'deadline';
  if (m === 0) return forDeadline ? 'On the deadline' : 'At time of task';
  const [n, unit] = m % 10080 === 0 ? [m / 10080, 'week'] : m % 1440 === 0 ? [m / 1440, 'day'] : m % 60 === 0 ? [m / 60, 'hour'] : [m, 'min'];
  return `${n} ${unit}${n === 1 || unit === 'min' ? '' : 's'} before${forDeadline ? ' deadline' : ''}`;
}

export function sameAlert(a: Alert | AlertDraft, b: Alert | AlertDraft): boolean {
  if (a.type === 'absolute') return b.type === 'absolute' && a.at === b.at;
  return a.type === b.type && a.minutesBefore === b.minutesBefore;
}

export const DEFAULT_ALERT: AlertDraft = { type: 'relative', minutesBefore: 30 };
