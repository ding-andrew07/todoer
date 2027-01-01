import type { ReactNode, RefObject } from 'react';
import type { Command, ISODate, Task } from '@todoer/core';
import { client, newId, useToday } from '../../data/index.ts';
import { deadlineFields, deadlineOn, dueFields, dueOn, setDay } from '../../quickadd/index.ts';
import { act } from '../../shell/actions.ts';
import { listsIn } from '../../tasks/lists.ts';
import { live, moveTasksTo } from '../../tasks/task-actions.ts';
import { openHeldMenu } from '../../tasks/task-menu.tsx';
import { plainText } from '../../ui/index.ts';
import { DragArea } from '../drag.tsx';
import type { Point } from '../drag.tsx';
import { shortDate, timeLabel } from './dates.ts';
import type { CalendarEntry } from './entries.ts';
import { PillPreview } from './TaskPill.tsx';
import type { WeekHandle } from './WeekHours.tsx';

interface DayDragProps {
  /** Where the pointer is, in window coordinates. */
  onMove?: (at: Point) => void;
  /** After a drop and after a cancelled drag. */
  onEnd?: () => void;
  view?: RefObject<HTMLElement | null>;
  /** While the week is shown by the hour: tells the day and the time of a drop. */
  hours?: RefObject<WeekHandle | null>;
  className?: string;
  children: ReactNode;
}

/** Dragging tasks between days, and in the week between hours. A day is a useDroppable whose id is its date. */
export function DayDrag({ onMove, onEnd, view, hours, className, children }: DayDragProps): ReactNode {
  const today = useToday();
  return (
    <DragArea<CalendarEntry>
      className={className} find={findEntry} preview={(entry) => <PillPreview entry={entry} />}
      onMove={(_entry, _over, at) => onMove?.(at)} onEnd={onEnd} view={view}
      onProject={{ accepts: () => true, drop: ({ task }, projectId) => moveTasksTo(live([task.id]), { projectId, sectionId: null }) }}
      onHold={(element) => openHeldMenu(element, listsIn(0).find((list) => list.element?.contains(element)))}
      onDrop={({ task, kind }, over, at) => {
        const slot = hours?.current ? hours.current.slotAt(at) : { day: over, time: undefined };
        if (!slot) return;
        const { day, time } = slot;
        const command = moveCommand(client.getState().tasks.get(task.id) ?? task, kind, day, time);
        const clock = time ? `, ${timeLabel(`${day}T${time}`)}` : '';
        if (command) act(command, `${plainText(task.title)} moved to ${shortDate(day, today)}${clock}`);
      }}
    >
      {children}
    </DragArea>
  );
}

/**
 * Null when the task is there already. Without `time` it keeps the one it has; null takes it away.
 * A repeating task only moves this one occurrence.
 */
export function moveCommand(task: Task, kind: CalendarEntry['kind'], day: ISODate, time?: string | null): Command | null {
  if (kind === 'deadline') {
    const deadline = time === undefined ? deadlineOn(task.deadline, day) : dueOn(day, time).date;
    return deadline === task.deadline ? null : { type: 'task.update', id: task.id, fields: deadlineFields(task, deadline, newId) };
  }
  const there = time === undefined ? setDay(task.due, day) : dueOn(day, time);
  if (there.date === task.due?.date) return null;
  const due = task.due?.recurring ? { ...task.due, date: there.date } : there;
  return { type: 'task.update', id: task.id, fields: dueFields(task, due, newId) };
}

function findEntry(target: Element): { element: HTMLElement; item: CalendarEntry } | null {
  const element = target.closest<HTMLElement>('[data-task-id]');
  // A press in the text field of an inline editor selects text.
  if (!element || target.closest('input, textarea, [contenteditable="true"]')) return null;
  const task = client.getState().tasks.get(element.dataset.taskId ?? '');
  if (!task || task.completedAt !== null) return null;
  const kind = element.dataset.entry === 'deadline' ? 'deadline' : 'due';
  return { element, item: { task, kind, deadlineToo: false } };
}
