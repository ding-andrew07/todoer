import { useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent, ReactNode, Ref, RefObject } from 'react';
import { Plus } from 'lucide-react';
import { useDroppable } from '@dnd-kit/core';
import { addDays, diffDays } from '@todoer/core';
import type { Id, ISODate } from '@todoer/core';
import { useSelect, useToday } from '../../data/index.ts';
import { useSettings } from '../../data/settings.ts';
import { Button, cx, IconButton, Popover, useIsPhone } from '../../ui/index.ts';
import { isDragging } from '../../tasks/drag-state.ts';
import { useLayerDrag } from '../drag.tsx';
import { addMonths, dayTitle, monthName, shortMonthName, startOfWeek, weekdayName } from './dates.ts';
import { calendarDays } from './entries.ts';
import type { CalendarDay } from './entries.ts';
import { TaskPill } from './TaskPill.tsx';
import css from './calendar.module.css';

const PILL = 22;
const HEAD = 30;
const MIN_ROW = 100;
const MAX_ROWS = 6;
/** Weeks that can be scrolled to before and after this one: ten years. Only those on screen are drawn. */
const REACH = 520;
/** Drawn beyond the edges, so scrolling does not run into nothing. */
const SPARE = 2;
/** Further than this, scrolling there would only be a blur. */
const NEAR = 16;

export interface MonthHandle {
  /** Brings the week of this day to the top. */
  show: (date: ISODate) => void;
}

interface MonthGridProps {
  ref: Ref<MonthHandle>;
  /** Its week is at the top at first. */
  start: ISODate;
  projectId?: Id;
  onAdd: (day: ISODate) => void;
  /** After scrolling, a day of the week at the top: the 1st if there is one. Null for the week of today. */
  onShow: (date: ISODate | null) => void;
  grid: RefObject<HTMLDivElement | null>;
}

/** Week after week without pages, beginning with this one. Lines and names show where a month begins. */
export function MonthGrid({ ref, start, projectId, onAdd, onShow, grid }: MonthGridProps): ReactNode {
  const today = useToday();
  const { weekStart } = useSettings();
  const thisWeek = startOfWeek(today, weekStart);
  const rowOf = (date: ISODate): number => REACH + diffDays(startOfWeek(date, weekStart), thisWeek) / 7;
  const { row: height, rows } = useRowHeight(grid);

  /** The row at the top, with the part of it that is scrolled away. */
  const top = useRef(rowOf(start));
  const [first, setFirst] = useState(Math.floor(top.current));
  /** Where the page is moving by itself. */
  const target = useRef<number | null>(null);
  const seen = useRef(today + weekStart);
  useLayoutEffect(() => {
    // A new day begins with a fresh look ahead.
    if (seen.current !== today + weekStart) {
      seen.current = today + weekStart;
      top.current = REACH;
      onShow(null);
    }
    target.current = null;
    grid.current!.scrollTo({ top: top.current * height, behavior: 'instant' });
    setFirst(Math.floor(top.current));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [height, today, weekStart]);

  const report = (): void => {
    // A week that is mostly gone does not count.
    const row = Math.round(top.current);
    const day = addDays(thisWeek, (row - REACH) * 7);
    const month = addMonths(day, 1);
    onShow(row === REACH ? null : month <= addDays(day, 6) ? month : day);
  };
  const onScroll = (): void => {
    top.current = grid.current!.scrollTop / height;
    // Half a pixel is lost where rows are not whole pixels high.
    setFirst(Math.floor(top.current + 0.02));
    if (target.current === null) report();
    else if (Math.abs(top.current - target.current) < 0.02) target.current = null;
  };
  // Also when something else got in the way of the movement.
  const onScrollEnd = (): void => {
    target.current = null;
    report();
  };
  // Taking over by hand ends the movement.
  const onTakeOver = (): void => {
    target.current = null;
  };
  useImperativeHandle(ref, () => ({
    show: (date) => {
      const row = rowOf(date);
      const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
      target.current = Math.abs(row - top.current) < 0.02 ? null : row;
      grid.current!.scrollTo({ top: row * height, behavior: calm || Math.abs(row - top.current) > NEAR ? 'instant' : 'smooth' });
    },
  }));

  const from = Math.max(0, first - SPARE);
  const to = Math.min(2 * REACH, first + rows + SPARE);
  const firstDay = addDays(thisWeek, (from - REACH) * 7);
  const lastDay = addDays(thisWeek, (to - REACH) * 7 + 6);
  const days = useSelect((state, now) => calendarDays(state, now, firstDay, lastDay, projectId), [firstDay, lastDay, projectId]);
  const phone = useIsPhone();
  const fits = Math.max(1, Math.floor((height - 1 - HEAD) / PILL));
  const [open, setOpen] = useState<{ date: ISODate; anchor: Element } | null>(null);
  // Its tasks can be dragged to the days behind it. A cancelled drag brings it back, unless its week was scrolled away.
  const layerDrag = useLayerDrag((dropped) => {
    if (dropped || !open?.anchor.isConnected) setOpen(null);
  });
  // Escape then only ends the drag.
  const onClose = (): void => {
    if (!isDragging()) setOpen(null);
  };
  const among = days.flatMap((day) => day.entries.map((e) => e.task.id));
  const opened = open && days.find((day) => day.date === open.date);

  return (
    <>
      <div className={css.weekdays} aria-hidden="true">
        {days.slice(0, 7).map(({ date }) => <span key={weekdayName(date)}>{weekdayName(date)}</span>)}
      </div>
      <div ref={grid} className={css.month} onScroll={onScroll} onScrollEnd={onScrollEnd} onWheel={onTakeOver} onTouchStart={onTakeOver} data-weeks="">
        <div style={{ height: (2 * REACH + 1) * height }}>
          {Array.from({ length: days.length / 7 }, (_, i) => (
            <div key={days[i * 7]!.date} className={css.monthWeek} style={{ top: (from + i) * height, height }}>
              {days.slice(i * 7, i * 7 + 7).map((day, column) => (
                <DayCell
                  key={day.date} day={day} among={among} fits={fits} firstColumn={column === 0}
                  onAdd={onAdd} onOpen={(anchor) => setOpen({ date: day.date, anchor })} phone={phone}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
      {open && opened && (
        <Popover anchor={open.anchor} label={dayTitle(open.date)} width={260} hidden={layerDrag.dragging} onClose={onClose}>
          <div className={css.dayPanel} onMouseDown={layerDrag.onMouseDown}>
            <h3>{dayTitle(open.date)}</h3>
            {opened.entries.map((entry) => (
              <TaskPill key={`${entry.kind}-${entry.task.id}`} entry={entry} among={among} full onOpen={() => setOpen(null)} />
            ))}
            {opened.entries.length === 0 && <p className={css.nothing}>Nothing planned</p>}
            <Button variant="quiet" icon={<Plus size={16} />} onClick={() => { setOpen(null); onAdd(open.date); }}>Add task</Button>
          </div>
        </Popover>
      )}
    </>
  );
}

/** As many weeks as fit well, and as high as fills the screen with them. */
function useRowHeight(grid: RefObject<HTMLElement | null>): { row: number; rows: number } {
  const [size, setSize] = useState({ row: MIN_ROW, rows: MAX_ROWS });
  useLayoutEffect(() => {
    const element = grid.current!;
    const measure = (): void => {
      const height = element.clientHeight;
      if (height === 0) return;
      const rows = Math.min(MAX_ROWS, Math.max(1, Math.floor(height / MIN_ROW)));
      setSize((old) => (old.row === height / rows ? old : { row: height / rows, rows }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [grid]);
  return size;
}

interface DayCellProps {
  day: CalendarDay;
  among: readonly Id[];
  fits: number;
  firstColumn: boolean;
  phone: boolean;
  onAdd: (day: ISODate) => void;
  /** Shows the whole day. */
  onOpen: (anchor: Element) => void;
}

function DayCell({ day: { date, entries }, among, fits, firstColumn, phone, onAdd, onOpen }: DayCellProps): ReactNode {
  const { setNodeRef, isOver } = useDroppable({ id: date });
  const today = useToday();
  const dayOfMonth = Number(date.slice(8));
  const shown = entries.length > fits ? entries.slice(0, fits - 1) : entries;
  const more = entries.length - shown.length;
  const onClick = (event: MouseEvent<HTMLElement>): void => {
    if ((event.target as Element).closest('button, [data-task-id]')) return;
    onAdd(date);
  };
  // Entries are too small for a finger, so all of the cell leads to the day, where they are large. Holding one still drags it.
  const onTouch = (event: MouseEvent<HTMLElement>): void => {
    event.stopPropagation();
    onOpen(event.currentTarget);
  };
  return (
    <section
      ref={setNodeRef} aria-label={dayTitle(date)} aria-current={date === today ? 'date' : undefined} data-day={date}
      className={cx(
        css.cell, date < today && css.past, Number(date.slice(5, 7)) % 2 === 0 && css.evenMonth, isOver && css.over,
        dayOfMonth <= 7 && css.monthAbove, dayOfMonth === 1 && !firstColumn && css.monthBefore,
      )}
      onClick={onClick} onClickCapture={phone ? onTouch : undefined}
    >
      <div className={css.cellHead}>
        <IconButton label={`Add task on ${dayTitle(date)}`} size={20} className={css.addHere} onClick={() => onAdd(date)}>
          <Plus size={14} />
        </IconButton>
        <span className={cx(css.dayNumber, dayOfMonth === 1 && css.firstDay, date === today && css.today)}>
          {dayOfMonth === 1 && `${phone ? shortMonthName(date) : monthName(date)} `}{dayOfMonth}
        </span>
      </div>
      {shown.map((entry) => <TaskPill key={`${entry.kind}-${entry.task.id}`} entry={entry} among={among} />)}
      {more > 0 && (
        <button type="button" className={css.more} aria-label={`${more} more on ${dayTitle(date)}`} onClick={(e) => onOpen(e.currentTarget)}>
          {more} more
        </button>
      )}
    </section>
  );
}
