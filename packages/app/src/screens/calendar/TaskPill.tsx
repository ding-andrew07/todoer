import type { MouseEvent, ReactNode } from 'react';
import { AlarmClock, Repeat2, Target } from 'lucide-react';
import { isPerson, personOf } from '@todoer/core';
import type { Id } from '@todoer/core';
import { useAppState } from '../../data/index.ts';
import { isReminder } from '../../features.ts';
import { Avatar } from '../../people/Avatar.tsx';
import { toggleTask } from '../../shell/actions.ts';
import { openTask } from '../../shell/router.ts';
import { isDragging } from '../../tasks/drag-state.ts';
import { openTaskMenu } from '../../tasks/task-menu.tsx';
import { Checkbox, cx, plainText } from '../../ui/index.ts';
import { shortTime, timeLabel } from './dates.ts';
import type { CalendarEntry } from './entries.ts';
import css from './calendar.module.css';

interface TaskPillProps {
  entry: CalendarEntry;
  /** All tasks on screen in order, for previous and next in the task dialog. */
  among: readonly Id[];
  /** Shows the whole title instead of one cut-off line. */
  full?: boolean;
  onOpen?: () => void;
}

/** A task in a calendar cell. DayDrag finds it by its data attributes. */
export function TaskPill({ entry, among, full = false, onOpen }: TaskPillProps): ReactNode {
  const { task, kind } = entry;
  const state = useAppState();
  const person = personOf(state, task);
  const done = task.completedAt !== null;
  const title = plainText(task.title);
  const time = timeLabel(kind === 'due' ? task.due?.date : task.deadline);
  const onContextMenu = (event: MouseEvent): void => {
    // Holding a finger on a task drags it, and Android reports that as a right click as well.
    if (isDragging()) event.preventDefault();
    else openTaskMenu(event, task);
  };
  return (
    <div
      className={cx(css.pill, full && css.full, done && css.done)} style={fill(entry)} data-task-id={task.id} data-entry={kind}
      onContextMenu={onContextMenu}
    >
      {isPerson(state, task) ? <Avatar name={task.title} priority={task.priority} size={16} /> : <Checkbox checked={done} priority={task.priority} reminder={isReminder(task)} size={13} label={`Complete ${title}`} className={css.check} onChange={() => toggleTask(task)} />}
      <button
        type="button" className={css.pillMain} title={full ? undefined : [title, person && `for ${plainText(person.title)}`, time, ...marks(entry)].filter(Boolean).join(', ')}
        onClick={() => { onOpen?.(); openTask(task.id, among); }}
      >
        <PillText entry={entry} />
      </button>
    </div>
  );
}

/** What follows the pointer while dragging. */
export function PillPreview({ entry }: { entry: CalendarEntry }): ReactNode {
  return <div className={cx(css.pill, css.preview)} style={fill(entry)}><PillText entry={entry} /></div>;
}

const fill = ({ task }: CalendarEntry): { background: string } => ({
  background: isReminder(task) && task.priority === 4 ? 'var(--reminder-fill)' : `var(--p${task.priority}-fill)`,
});

/** In words what the icons say. */
const marks = ({ task, kind, deadlineToo }: CalendarEntry): string[] => [
  ...(kind === 'deadline' ? ['deadline'] : deadlineToo ? [['deadline', timeLabel(task.deadline)].filter(Boolean).join(' ')] : []),
  ...(kind === 'due' && task.alerts.length > 0 ? ['has an alert'] : []),
  ...(kind === 'due' && task.due?.recurring ? ['repeats'] : []),
];

function PillText({ entry: { task, kind, deadlineToo } }: { entry: CalendarEntry }): ReactNode {
  const isDue = kind === 'due';
  const person = personOf(useAppState(), task);
  const time = timeLabel(isDue ? task.due?.date : task.deadline);
  return (
    <>
      {(kind === 'deadline' || deadlineToo) && <Target size={12} className={css.mark} aria-label="Deadline" />}
      <span className={css.pillTitle}>{person && <span className={css.pillPerson}>{plainText(person.title)}: </span>}{plainText(task.title)}</span>
      {time && (
        <span className={css.time}>
          <span className={css.longTime}>{time}</span>
          <span className={css.shortTime} aria-hidden="true">{shortTime(time)}</span>
        </span>
      )}
      {isDue && task.alerts.length > 0 && <AlarmClock size={12} className={cx(css.mark, css.extra)} aria-label="Has an alert" />}
      {isDue && task.due?.recurring && <Repeat2 size={12} className={cx(css.mark, css.extra)} aria-label="Repeats" />}
    </>
  );
}
