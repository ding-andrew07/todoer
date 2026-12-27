import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { addDays } from '@todoer/core';
import type { ISODate } from '@todoer/core';
import { tip } from '../ui/index.ts';
import { activity, WEEKS } from './activity.ts';
import type { ActivityDay } from './activity.ts';
import { shortDate, shortMonthName, startOfWeek, weekdayName } from './calendar/dates.ts';
import css from './ActivityGrid.module.css';

const LEVELS = [0, 1, 2, 3, 4] as const;

const tasks = (count: number): string => `${count === 0 ? 'No' : count.toLocaleString('en-US')} ${count === 1 ? 'task' : 'tasks'}`;
const dayText = ({ date, count }: ActivityDay, today: ISODate): string =>
  `${tasks(count)} on ${weekdayName(date)}, ${shortDate(date, today)}`;

interface ActivityGridProps {
  /** Tasks finished per day. */
  counts: ReadonlyMap<ISODate, number>;
  today: ISODate;
  weekStart: number;
}

/** A square for each day of the last year, darker or brighter the more tasks were finished. */
export function ActivityGrid({ counts, today, weekStart }: ActivityGridProps): ReactNode {
  const { days, total, months } = useMemo(() => activity(counts, today, weekStart), [counts, today, weekStart]);
  /** The text of the square under the mouse or tapped last, in place of the total. */
  const [picked, setPicked] = useState<string | null>(null);
  const pick = (target: EventTarget): void =>
    setPicked((target as Element).closest('[data-tip]')?.getAttribute('data-tip') ?? null);

  const scroller = useRef<HTMLDivElement>(null);
  // Where the year does not fit, it opens at today.
  useLayoutEffect(() => {
    scroller.current!.scrollLeft = scroller.current!.scrollWidth;
  }, []);

  const firstDay = startOfWeek(today, weekStart);
  const summary = `${tasks(total)} completed in the last year`;
  return (
    <section className={css.card} aria-label="Activity">
      <h2>{picked ?? summary}</h2>
      <div className={css.chart}>
        <div className={css.weekdays} aria-hidden="true">
          {[0, 1, 2, 3, 4, 5, 6].filter((row) => (weekStart + row) % 2 === 1).map((row) => (
            <span key={row} style={{ gridRow: row + 1 }}>{weekdayName(addDays(firstDay, row))}</span>
          ))}
        </div>
        <div ref={scroller} className={css.scroller}>
          <div className={css.months} style={{ gridTemplateColumns: `repeat(${WEEKS}, var(--square))` }} aria-hidden="true">
            {months.map(({ date, week }) => <span key={date} style={{ gridColumn: week + 1 }}>{shortMonthName(date)}</span>)}
          </div>
          {/* The numbers themselves are in the headings of the days below. */}
          <div
            className={css.days} role="img" aria-label={`${summary}, by day`}
            onPointerOver={(event) => event.pointerType === 'mouse' && pick(event.target)}
            onPointerLeave={(event) => event.pointerType === 'mouse' && setPicked(null)}
            onClick={(event) => pick(event.target)}
          >
            {days.map((day) => (
              <span
                key={day.date} data-date={day.date} data-level={day.level} className={css.square}
                style={{ gridColumn: day.week + 1, gridRow: day.row + 1 }} {...tip(dayText(day, today))}
              />
            ))}
          </div>
        </div>
      </div>
      <div className={css.legend} aria-hidden="true">
        Less {LEVELS.map((level) => <span key={level} data-level={level} className={css.square} />)} More
      </div>
    </section>
  );
}
