/** Dates as task rows and menus use them. */
import { addDays, diffDays, formatDue, weekday } from '@todoer/core';
import type { Due, ISODate, Now } from '@todoer/core';
import { dayOf, dueOn, timeLabel, timeOf } from '../quickadd/when.ts';

const at = (today: ISODate): { date: ISODate; time: string } => ({ date: today, time: '00:00' });

export const dueText = (due: Due, today: ISODate): string => formatDue(due, at(today));

/** Deadlines read as time left: "In 6 days", "In 6 days, 3:00 PM". Far ones show the date. */
export function deadlineText(deadline: string, today: ISODate): string {
  const [day, time] = [dayOf(deadline), timeOf(deadline)];
  const away = diffDays(day, today);
  if (Math.abs(away) <= 1 || Math.abs(away) > 30) return formatDue(dueOn(day, time), at(today));
  return `${away > 0 ? `In ${away} days` : `${-away} days ago`}${time ? `, ${timeLabel(time)}` : ''}`;
}

/** Without a time, a deadline lasts until the end of its day. */
export const deadlinePassed = (deadline: string, now: Now): boolean =>
  deadline < (timeOf(deadline) ? `${now.date}T${now.time}` : now.date);

/** The Monday after today. */
export const nextWeek = (today: ISODate): ISODate => addDays(today, ((8 - weekday(today)) % 7) || 7);
