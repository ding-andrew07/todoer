/** Dates as task rows and menus use them. */
import { addDays, diffDays, formatDue, weekday } from '@todoer/core';
import type { Due, ISODate } from '@todoer/core';

const at = (today: ISODate): { date: ISODate; time: string } => ({ date: today, time: '00:00' });

export const dueText = (due: Due, today: ISODate): string => formatDue(due, at(today));

/** Deadlines read as time left: "In 6 days". Far ones show the date. */
export function deadlineText(deadline: ISODate, today: ISODate): string {
  const away = diffDays(deadline, today);
  if (away === 0) return 'Today';
  if (away === 1) return 'Tomorrow';
  if (away === -1) return 'Yesterday';
  if (away > 1 && away <= 30) return `In ${away} days`;
  if (away < 0 && away >= -30) return `${-away} days ago`;
  return formatDue({ date: deadline, string: deadline, recurring: false }, at(today));
}

/** The Monday after today. */
export const nextWeek = (today: ISODate): ISODate => addDays(today, ((8 - weekday(today)) % 7) || 7);
