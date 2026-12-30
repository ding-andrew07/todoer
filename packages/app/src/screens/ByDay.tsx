import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { addDays } from '@todoer/core';
import type { ISODate } from '@todoer/core';
import { useToday } from '../data/index.ts';
import { Button } from '../ui/index.ts';
import css from './Completed.module.css';

/** Rows added to the page at a time, so a long history opens at once. */
const PAGE = 100;

export const clockTime = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const thisYear = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const otherYear = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

function dayTitle(day: ISODate, today: ISODate): string {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const text = (day.slice(0, 4) === today.slice(0, 4) ? thisYear : otherYear).format(new Date(year, month - 1, date));
  if (day === today) return `Today, ${text}`;
  return day === addDays(today, -1) ? `Yesterday, ${text}` : text;
}

interface ByDayProps<T> {
  /** Newest day first. */
  days: readonly (readonly [ISODate, readonly T[]])[];
  /** An `<li>` with a key. */
  row: (entry: T) => ReactNode;
}

/** Things that happened, under the day they did. */
export function ByDay<T>({ days, row }: ByDayProps<T>): ReactNode {
  const today = useToday();
  const [limit, setLimit] = useState(PAGE);
  const shown: { day: ISODate; total: number; entries: readonly T[] }[] = [];
  let left = limit;
  for (const [day, entries] of days) {
    if (left <= 0) break;
    shown.push({ day, total: entries.length, entries: entries.slice(0, left) });
    left -= entries.length;
  }
  const more = days.reduce((sum, [, entries]) => sum + entries.length, 0) > limit;
  return (
    <>
      {shown.map(({ day, total, entries }) => (
        <section key={day} className={css.day} aria-label={dayTitle(day, today)}>
          <h2>{dayTitle(day, today)} <span className={css.count}>{total}</span></h2>
          <ul>{entries.map(row)}</ul>
        </section>
      ))}
      {more && <More key={limit} onMore={() => setLimit(limit + PAGE)} />}
    </>
  );
}

/** Loads the next rows when it scrolls into view. */
function More({ onMore }: { onMore: () => void }): ReactNode {
  const button = useRef<HTMLButtonElement>(null);
  const load = useRef(onMore);
  useEffect(() => {
    load.current = onMore;
  });
  useEffect(() => {
    const observer = new IntersectionObserver(([seen]) => {
      if (seen?.isIntersecting) load.current();
    });
    observer.observe(button.current!);
    return () => observer.disconnect();
  }, []);
  return <Button ref={button} variant="quiet" className={css.more} onClick={onMore}>Show more</Button>;
}
