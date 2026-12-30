import type { MouseEvent, ReactNode, Ref, RefObject } from 'react';
import { Plus } from 'lucide-react';
import { useDroppable } from '@dnd-kit/core';
import { addDays } from '@todoer/core';
import type { Id, ISODate } from '@todoer/core';
import { useSelect, useToday } from '../../data/index.ts';
import { Button, cx, useIsPhone, useIsTouch } from '../../ui/index.ts';
import { dayTitle, weekdayName } from './dates.ts';
import { calendarDays } from './entries.ts';
import type { CalendarDay } from './entries.ts';
import { TaskPill } from './TaskPill.tsx';
import { WeekHours } from './WeekHours.tsx';
import type { WeekHandle } from './WeekHours.tsx';
import css from './calendar.module.css';

interface WeekViewProps {
  /** Nothing is behind it while the days are plain lists. */
  ref: Ref<WeekHandle>;
  start: ISODate;
  projectId?: Id;
  onAdd: (day: ISODate, time?: string) => void;
  grid: RefObject<HTMLDivElement | null>;
}

/** By the hour with a mouse. Seven columns of hours are too fine for a finger, which gets the days as lists. */
export function WeekView({ ref, start, projectId, onAdd, grid }: WeekViewProps): ReactNode {
  const phone = useIsPhone();
  const touch = useIsTouch();
  const days = useSelect((state, now) => calendarDays(state, now, start, addDays(start, 6), projectId), [start, projectId]);
  const among = days.flatMap((day) => day.entries.map((e) => e.task.id));
  if (!phone && !touch) return <WeekHours ref={ref} days={days} among={among} onAdd={onAdd} grid={grid} />;
  return (
    <div className={css.week}>
      {days.map((day) => <DayColumn key={day.date} day={day} among={among} onAdd={onAdd} />)}
    </div>
  );
}

interface DayColumnProps {
  day: CalendarDay;
  among: readonly Id[];
  onAdd: (day: ISODate) => void;
}

function DayColumn({ day: { date, entries }, among, onAdd }: DayColumnProps): ReactNode {
  const { setNodeRef, isOver } = useDroppable({ id: date });
  const today = useToday();
  const onClick = (event: MouseEvent): void => {
    if (!(event.target as Element).closest('button, [data-task-id]')) onAdd(date);
  };
  return (
    <section
      ref={setNodeRef} aria-label={dayTitle(date)} aria-current={date === today ? 'date' : undefined} data-day={date}
      className={cx(css.column, isOver && css.over)} onClick={onClick}
    >
      <div className={css.columnHead}>
        {weekdayName(date)}
        <span className={cx(css.dayNumber, date === today && css.today)}>{Number(date.slice(8))}</span>
      </div>
      {entries.map((entry) => <TaskPill key={`${entry.kind}-${entry.task.id}`} entry={entry} among={among} full />)}
      <Button
        variant="quiet" className={css.addInColumn} icon={<Plus size={16} />} aria-label={`Add task on ${dayTitle(date)}`}
        onClick={() => onAdd(date)}
      >
        Add task
      </Button>
    </section>
  );
}
