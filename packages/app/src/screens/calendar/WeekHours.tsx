import { useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent, ReactNode, Ref, RefObject } from 'react';
import { Plus } from 'lucide-react';
import { useDroppable } from '@dnd-kit/core';
import type { Id, ISODate } from '@todoer/core';
import { useNow, useToday } from '../../data/index.ts';
import { cx, IconButton } from '../../ui/index.ts';
import type { Point } from '../drag.tsx';
import { dayTitle, timeLabel, weekdayName } from './dates.ts';
import type { CalendarDay, CalendarEntry } from './entries.ts';
import { lanes } from './lanes.ts';
import { TaskPill } from './TaskPill.tsx';
import css from './calendar.module.css';

/** Pixels per hour. Half of it is what a task takes up, as tasks have no length. */
const HOUR = 48;
const LENGTH = 30;
/** Dropped tasks begin at a quarter of an hour, new ones at a half. */
const DROP_STEP = 15;
const ADD_STEP = 30;
/** Where the day begins on screen, unless something is planned before. */
const MORNING = 7;
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

/** A place in the week. Without a time: the row for the whole day. */
export interface Slot {
  day: ISODate;
  time: string | null;
}

export interface WeekHandle {
  /** What lies under a point of the window. */
  slotAt: (at: Point) => Slot | null;
  /** Shows where a dragged task would go; null when none is dragged. */
  point: (at: Point | null) => void;
}

const pad = (n: number): string => String(n).padStart(2, '0');
const timeOfEntry = ({ task, kind }: CalendarEntry): string | null =>
  (kind === 'due' ? task.due?.date : task.deadline)?.slice(11) || null;
const minutesOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const keyOf = (entry: CalendarEntry): string => `${entry.kind}-${entry.task.id}`;

/** The time at a height within a day, rounded down. */
function timeAt(y: number, step: number): string {
  const minutes = Math.min(24 * 60 - step, Math.max(0, Math.floor(((y / HOUR) * 60) / step) * step));
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

interface WeekHoursProps {
  ref: Ref<WeekHandle>;
  days: readonly CalendarDay[];
  among: readonly Id[];
  onAdd: (day: ISODate, time?: string) => void;
  /** What scrolls. */
  grid: RefObject<HTMLDivElement | null>;
}

/** A week by the hour, with the tasks without a time above. */
export function WeekHours({ ref, days, among, onAdd, grid }: WeekHoursProps): ReactNode {
  const today = useToday();
  const drop = useDroppable({ id: 'week' });
  const head = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<Slot | null>(null);

  useLayoutEffect(() => {
    const times = days.flatMap((day) => day.entries.map(timeOfEntry)).filter((time) => time !== null);
    // A little above the line, so the name of that hour is readable.
    grid.current!.scrollTop = Math.min(MORNING, ...times.map((time) => Number(time.slice(0, 2)))) * HOUR - 10;
    // Only at first; from then on the hours stay where the person put them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const slotAt = ({ x, y }: Point): Slot | null => {
    const box = grid.current!.getBoundingClientRect();
    if (y < box.top || y > box.bottom) return null;
    const column = [...body.current!.querySelectorAll<HTMLElement>('[data-hours]')].find((element) => {
      const { left, right } = element.getBoundingClientRect();
      return x >= left && x < right;
    });
    if (!column) return null;
    const above = y < head.current!.getBoundingClientRect().bottom;
    return { day: column.dataset.hours!, time: above ? null : timeAt(y - column.getBoundingClientRect().top, DROP_STEP) };
  };
  const pointer = useRef<Point | null>(null);
  const point = (at: Point | null): void => {
    pointer.current = at;
    const next = at && slotAt(at);
    setTarget((old) => (old?.day === next?.day && old?.time === next?.time ? old : next));
  };
  useImperativeHandle(ref, () => ({ slotAt, point }));

  const isEmptyPlace = (event: MouseEvent): boolean => !(event.target as Element).closest('button, [data-task-id]');
  return (
    <div ref={(element) => { grid.current = element; drop.setNodeRef(element); }} className={css.hours} data-week=""
      // A task held at the edge scrolls the hours past a pointer that stands still.
      onScroll={() => { if (pointer.current) point(pointer.current); }}
    >
      <div ref={head} className={css.hoursHead} data-stuck="">
        <div className={css.hoursRow}>
          <span />
          {days.map(({ date }) => (
            <div key={date} className={css.hoursDay} aria-hidden="true">
              {weekdayName(date)}
              <span className={cx(css.dayNumber, date === today && css.today)}>{Number(date.slice(8))}</span>
            </div>
          ))}
        </div>
        <div className={cx(css.hoursRow, css.allDay)}>
          <span className={css.hourName}>All day</span>
          {days.map(({ date, entries }) => (
            <section
              key={date} aria-label={dayTitle(date)} aria-current={date === today ? 'date' : undefined} data-day={date}
              className={cx(css.allDayCell, target?.day === date && target.time === null && css.over)}
              onClick={(event) => { if (isEmptyPlace(event)) onAdd(date); }}
            >
              {entries.filter((entry) => timeOfEntry(entry) === null).map((entry) => <TaskPill key={keyOf(entry)} entry={entry} among={among} full />)}
              <IconButton label={`Add task on ${dayTitle(date)}`} size={20} className={css.addHere} onClick={() => onAdd(date)}>
                <Plus size={14} />
              </IconButton>
            </section>
          ))}
        </div>
      </div>
      <div ref={body} className={css.hoursRow} style={{ height: 24 * HOUR, '--hour': `${HOUR}px` }}>
        <div className={css.hourNames} aria-hidden="true">
          {HOURS.slice(1).map((hour) => <span key={hour} className={css.hourName} style={{ top: hour * HOUR }}>{hourLabel(hour)}</span>)}
        </div>
        {days.map(({ date, entries }) => (
          <section
            key={date} aria-label={`${dayTitle(date)}, by the hour`} data-hours={date} className={css.hoursColumn}
            onClick={(event) => {
              if (isEmptyPlace(event)) onAdd(date, timeAt(event.clientY - event.currentTarget.getBoundingClientRect().top, ADD_STEP));
            }}
          >
            <Timed entries={entries} among={among} />
            {date === today && <NowLine />}
            {target?.day === date && target.time !== null && (
              <div className={css.dropLine} style={{ top: (minutesOf(target.time) / 60) * HOUR }}><span>{timeLabel(`${date}T${target.time}`)}</span></div>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

const hourLabel = (hour: number): string => timeLabel(`2000-01-01T${pad(hour)}:00`)!;

/** The tasks with a time; those too close to each other share the width. */
function Timed({ entries, among }: { entries: readonly CalendarEntry[]; among: readonly Id[] }): ReactNode {
  const timed = entries.flatMap((entry) => {
    const time = timeOfEntry(entry);
    // The last half hour has to fit in as well.
    return time === null ? [] : [{ entry, start: Math.min(24 * 60 - LENGTH, minutesOf(time)) }];
  }).sort((a, b) => a.start - b.start);
  const places = lanes(timed.map((t) => t.start), LENGTH);
  return timed.map(({ entry, start }, i) => {
    const { lane, of } = places[i]!;
    return (
      <div key={keyOf(entry)} className={css.timed} style={{ top: (start / 60) * HOUR, left: `${(lane / of) * 100}%`, width: `${100 / of}%` }}>
        <TaskPill entry={entry} among={among} />
      </div>
    );
  });
}

function NowLine(): ReactNode {
  const { time } = useNow();
  return <div className={css.nowLine} style={{ top: (minutesOf(time) / 60) * HOUR }} data-now="" />;
}
