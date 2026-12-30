import { useRef, useState } from 'react';
import type { ReactNode, SyntheticEvent, WheelEvent } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { Id, ISODate } from '@todoer/core';
import { useAppState, useToday } from '../../data/index.ts';
import { useSettings } from '../../data/settings.ts';
import { dueOn } from '../../quickadd/index.ts';
import { openQuickAdd } from '../../shell/dialogs.ts';
import { keysFor } from '../../shell/shortcut-catalog.ts';
import { useShortcut } from '../../shell/shortcuts.ts';
import { isDragging } from '../../tasks/drag-state.ts';
import { TaskShortcuts } from '../../tasks/TaskShortcuts.tsx';
import { Button, IconButton } from '../../ui/index.ts';
import { Segmented } from '../Segmented.tsx';
import { monthTitle, startOfWeek, step } from './dates.ts';
import type { Period } from './dates.ts';
import { DayDrag } from './DayDrag.tsx';
import { DayList } from './DayList.tsx';
import { useEdgeScroll } from './edge-scroll.ts';
import { MonthGrid } from './MonthGrid.tsx';
import type { MonthHandle } from './MonthGrid.tsx';
import type { WeekHandle } from './WeekHours.tsx';
import { WeekView } from './WeekView.tsx';
import css from './calendar.module.css';

/** Layer id of the page itself. */
const PAGE = 0;
const NAMES: Record<Period, string> = { month: 'Month', week: 'Week', list: 'List' };

interface CalendarProps {
  /** Only this project, with its filters. */
  projectId?: Id;
  periods: readonly Period[];
  period: Period;
  onPeriod: (period: Period) => void;
}

/** The month, week or list of days with its own navigation. */
export function Calendar({ projectId, periods, period, onPeriod }: CalendarProps): ReactNode {
  const today = useToday();
  const { weekStart } = useSettings();
  // Null follows today, also past midnight.
  const [chosen, setChosen] = useState<ISODate | null>(null);
  const date = chosen ?? today;
  const grid = useRef<HTMLDivElement>(null);
  const weeks = useRef<MonthHandle>(null);
  const hours = useRef<WeekHandle>(null);
  const go = (by: 1 | -1): void => {
    let next = step(period, date, by, today);
    if (period === 'month') {
      // The 1st can be in the week that is at the top already.
      if (startOfWeek(next, weekStart) === startOfWeek(date, weekStart)) next = step(period, next, by, today);
      weeks.current?.show(next);
    }
    setChosen(next === today ? null : next);
  };
  const goToday = (): void => {
    weeks.current?.show(today);
    setChosen(null);
  };
  // The mouse is up there after a click on Today.
  const onToolbarWheel = (event: WheelEvent): void => {
    if (!event.ctrlKey && !event.shiftKey) grid.current?.scrollBy({ top: event.deltaY });
  };
  const add = (day: ISODate, time?: string): void => void openQuickAdd({ projectId, due: dueOn(day, time) });

  const edge = useEdgeScroll(grid);

  useShortcut('view.previousPeriod', () => go(-1));
  useShortcut('view.nextPeriod', () => go(1));
  // In the list, the rows of TaskList answer to this key.
  useShortcut('task.addBottom', () => add(date), { enabled: period !== 'list' });

  // The entry under the mouse or focus, for the task keys. In the list the rows of TaskList have them.
  const [current, setCurrent] = useState<Id | null>(null);
  const task = useAppState().tasks.get(current ?? '');
  const onEntry = (event: SyntheticEvent): void => {
    if (!isDragging()) setCurrent((event.target as Element).closest<HTMLElement>('[data-task-id]')?.dataset.taskId ?? null);
  };

  const unit = period === 'month' ? 'month' : 'week';
  const first = period === 'week' ? startOfWeek(date, weekStart) : date;
  return (
    <DayDrag
      className={css.calendar} view={grid} hours={hours}
      onMove={(at) => { edge.onMove(at); hours.current?.point(at); }}
      onEnd={() => { edge.onEnd(); hours.current?.point(null); }}
    >
      <div className={css.toolbar} onWheel={onToolbarWheel}>
        <h2 className={css.period} aria-live="polite">{monthTitle(first)}</h2>
        <Segmented
          label="Calendar view" value={period} onChange={onPeriod}
          options={periods.map((value) => ({ value, label: NAMES[value] }))}
        />
        <div className={css.steps}>
          <IconButton label={`Previous ${unit}`} shortcut={keysFor('view.previousPeriod')} onClick={() => go(-1)}><ChevronLeft size={20} /></IconButton>
          <Button variant="quiet" onClick={goToday}>Today</Button>
          <IconButton label={`Next ${unit}`} shortcut={keysFor('view.nextPeriod')} onClick={() => go(1)}><ChevronRight size={20} /></IconButton>
        </div>
      </div>
      {period !== 'list' && (
        <div style={{ display: 'contents' }} onPointerOver={onEntry} onPointerLeave={() => setCurrent(null)} onFocus={onEntry}>
          {period === 'month' ? <MonthGrid ref={weeks} start={date} projectId={projectId} onAdd={add} onShow={setChosen} grid={grid} /> : <WeekView ref={hours} start={first} projectId={projectId} onAdd={add} grid={grid} />}
          {task && !task.deleted && <TaskShortcuts layer={PAGE} task={task} onEdit={() => void openQuickAdd({ taskId: task.id })} />}
        </div>
      )}
      {period === 'list' && <DayList key={date} start={date} />}
    </DayDrag>
  );
}
