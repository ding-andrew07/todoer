import { addDays, diffDays } from '@todoer/core';
import type { ISODate } from '@todoer/core';
import { firstOfMonth, startOfWeek } from './calendar/dates.ts';

/** Columns of the grid. A year back is the same weekday 52 weeks earlier, so it is always this many. */
export const WEEKS = 53;

export type Level = 0 | 1 | 2 | 3 | 4;

export interface ActivityDay {
  date: ISODate;
  count: number;
  /** Shade of the square. 0 is only for days without tasks. */
  level: Level;
  /** Column, from 0. */
  week: number;
  /** Row, 0 for the first day of the week. */
  row: number;
}

export interface Activity {
  days: ActivityDay[];
  total: number;
  /** Where a month's name goes: above the week with its 1st. */
  months: { date: ISODate; week: number }[];
}

/** The last 365 days up to today, one column per week. */
export function activity(counts: ReadonlyMap<ISODate, number>, today: ISODate, weekStart: number): Activity {
  const first = addDays(today, -7 * (WEEKS - 1));
  const origin = startOfWeek(first, weekStart);
  const dates = Array.from({ length: diffDays(today, first) + 1 }, (_, i) => addDays(first, i));
  const shade = shades(dates.map((date) => counts.get(date) ?? 0));

  const days = dates.map((date): ActivityDay => {
    const count = counts.get(date) ?? 0;
    const offset = diffDays(date, origin);
    return { date, count, level: shade(count), week: Math.floor(offset / 7), row: offset % 7 };
  });

  const months = days.filter((d) => d.date === firstOfMonth(d.date)).map(({ date, week }) => ({ date, week }));
  // A name is almost two columns wide: it must not run into the next one or out of the grid.
  if (months[0]!.week > 2) months.unshift({ date: first, week: 0 });
  return { days, total: days.reduce((sum, d) => sum + d.count, 0), months: months.filter((m) => m.week < WEEKS - 1) };
}

/**
 * Four equal steps up to a busy day, which is the 90th percentile of the days with tasks, so one
 * exceptional day does not make all others pale. At least 4, so a single task is always the palest.
 */
function shades(counts: number[]): (count: number) => Level {
  const active = counts.filter((n) => n > 0).sort((a, b) => a - b);
  const busy = Math.max(4, active[Math.floor((active.length - 1) * 0.9)] ?? 0);
  return (count) => Math.min(4, Math.ceil((count / busy) * 4)) as Level;
}
