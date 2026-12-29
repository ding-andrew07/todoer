import { addDays, diffDays, weekday } from '@todoer/core';
import type { Due, ISODate } from '@todoer/core';

export type Period = 'month' | 'week' | 'list';

export const firstOfMonth = (date: ISODate): ISODate => `${date.slice(0, 8)}01`;
/** `weekStart` is the first day of the week: 0 for Sunday, 1 for Monday, as in the settings. */
export const startOfWeek = (date: ISODate, weekStart = 0): ISODate => addDays(date, -((weekday(date) - weekStart + 7) % 7));

/** The first day of the month `n` months away. */
export function addMonths(date: ISODate, n: number): ISODate {
  const months = Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1 + n;
  return `${String(Math.floor(months / 12)).padStart(4, '0')}-${String((months % 12) + 1).padStart(2, '0')}-01`;
}

/** Where previous and next lead. Coming back to the current month lands on today, not on the 1st. */
export function step(period: Period, date: ISODate, by: 1 | -1, today: ISODate): ISODate {
  if (period !== 'month') return addDays(date, 7 * by);
  const next = addMonths(date, by);
  return firstOfMonth(today) === next ? today : next;
}

const format = (options: Intl.DateTimeFormatOptions): ((date: ISODate) => string) => {
  const formatter = new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' });
  return (date) => formatter.format(new Date(`${date}T00:00:00Z`));
};

/** "March 2026" */
export const monthTitle = format({ month: 'long', year: 'numeric' });
/** "March" and "Mar" */
export const monthName = format({ month: 'long' });
export const shortMonthName = format({ month: 'short' });
/** "Wednesday, March 11" */
export const dayTitle = format({ weekday: 'long', month: 'long', day: 'numeric' });
/** "Wed" */
export const weekdayName = format({ weekday: 'short' });
const longWeekday = format({ weekday: 'long' });
const shortDay = format({ month: 'short', day: 'numeric' });
const shortDayWithYear = format({ month: 'short', day: 'numeric', year: 'numeric' });

/** "Mar 11", with the year when it is not the current one. */
export const shortDate = (date: ISODate, today: ISODate): string =>
  (date.slice(0, 4) === today.slice(0, 4) ? shortDay : shortDayWithYear)(date);

/** "Mar 11 · Today · Wednesday" */
export function dayHeading(date: ISODate, today: ISODate): string {
  const away = diffDays(date, today);
  const near = away === 0 ? 'Today' : away === 1 ? 'Tomorrow' : away === -1 ? 'Yesterday' : null;
  return [shortDate(date, today), near, longWeekday(date)].filter((part) => part !== null).join(' · ');
}

/** "3 PM" or "9:30 AM", or null for an all-day date. Takes `Due.date` or a deadline. */
export function timeLabel(date: string | null | undefined): string | null {
  const time = date?.slice(11);
  if (!time) return null;
  const hour = Number(time.slice(0, 2));
  const minutes = time.slice(3, 5);
  return `${hour % 12 || 12}${minutes === '00' ? '' : `:${minutes}`} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** "3p" or "9:30a", where every letter counts. */
export const shortTime = (label: string): string => label.replace(/ ([AP])M$/, (_, half: string) => half.toLowerCase());

export const allDay = (date: ISODate): Due => ({ date, string: date, recurring: false });
