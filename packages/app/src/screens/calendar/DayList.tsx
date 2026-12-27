import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { useDroppable } from '@dnd-kit/core';
import { addDays, homeView } from '@todoer/core';
import type { ISODate } from '@todoer/core';
import { useSelect, useToday } from '../../data/index.ts';
import { openQuickAdd } from '../../shell/dialogs.ts';
import { TaskList } from '../../tasks/TaskList.tsx';
import { cx, IconButton, useIsPhone } from '../../ui/index.ts';
import { MissedTasks } from '../MissedTasks.tsx';
import { allDay, dayHeading } from './dates.ts';
import { calendarDays } from './entries.ts';
import type { CalendarDay } from './entries.ts';
import { TaskPill } from './TaskPill.tsx';
import css from './calendar.module.css';

const PAGE = 14;
/** Further days are reached with the next button. */
const LIMIT = 13 * PAGE;

/** Day after day from `start`; more days are added while scrolling. */
export function DayList({ start }: { start: ISODate }): ReactNode {
  const today = useToday();
  const [count, setCount] = useState(PAGE);
  const days = useSelect((state, now) => calendarDays(state, now, start, addDays(start, count - 1)), [start, count]);
  const { missed } = useSelect(homeView);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (count >= LIMIT) return;
    // Observing again after each page also covers a screen that is taller than one page.
    const observer = new IntersectionObserver(([seen]) => {
      if (seen?.isIntersecting) setCount(count + PAGE);
    }, { rootMargin: '400px' });
    observer.observe(end.current!);
    return () => observer.disconnect();
  }, [count]);

  return (
    <div className={css.days}>
      {start === today && missed.length > 0 && <MissedTasks tasks={missed} />}
      {days.map((day) => <DaySection key={day.date} day={day} today={today} />)}
      <div ref={end} />
    </div>
  );
}

function DaySection({ day: { date, entries }, today }: { day: CalendarDay; today: ISODate }): ReactNode {
  const { setNodeRef, isOver } = useDroppable({ id: date });
  const phone = useIsPhone();
  const heading = dayHeading(date, today);
  const deadlines = entries.filter((e) => e.kind === 'deadline');
  const tasks = entries.filter((e) => e.kind === 'due').map((e) => e.task);
  return (
    <section ref={setNodeRef} aria-label={heading} data-day={date} className={cx(css.daySection, isOver && css.over)}>
      <header className={css.dayHeading}>
        <h2>{heading}</h2>
        {/* Lists have no "Add task" row on phones. */}
        {phone && <IconButton label={`Add task on ${heading}`} onClick={() => openQuickAdd({ due: allDay(date) })}><Plus size={18} /></IconButton>}
      </header>
      {deadlines.map((entry) => (
        <TaskPill key={entry.task.id} entry={entry} among={deadlines.map((e) => e.task.id)} full />
      ))}
      <TaskList tasks={tasks} options={{ label: heading, showProject: true, addTo: () => ({ due: allDay(date) }) }} />
    </section>
  );
}
