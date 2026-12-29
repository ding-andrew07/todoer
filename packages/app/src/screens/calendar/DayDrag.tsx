import type { ReactNode, RefObject } from 'react';
import type { Command, ISODate, Task } from '@todoer/core';
import { client, useToday } from '../../data/index.ts';
import { deadlineOn, setDay } from '../../quickadd/index.ts';
import { act } from '../../shell/actions.ts';
import { listsIn } from '../../tasks/lists.ts';
import { live, moveTasksTo } from '../../tasks/task-actions.ts';
import { openHeldMenu } from '../../tasks/task-menu.tsx';
import { plainText } from '../../ui/index.ts';
import { DragArea } from '../drag.tsx';
import type { Point } from '../drag.tsx';
import { shortDate } from './dates.ts';
import type { CalendarEntry } from './entries.ts';
import { PillPreview } from './TaskPill.tsx';

interface DayDragProps {
  /** Where the pointer is, in window coordinates. */
  onMove?: (at: Point) => void;
  /** After a drop and after a cancelled drag. */
  onEnd?: () => void;
  view?: RefObject<HTMLElement | null>;
  className?: string;
  children: ReactNode;
}

/** Dragging tasks between days. A day is a useDroppable whose id is its date. */
export function DayDrag({ onMove, onEnd, view, className, children }: DayDragProps): ReactNode {
  const today = useToday();
  return (
    <DragArea<CalendarEntry>
      className={className} find={findEntry} preview={(entry) => <PillPreview entry={entry} />}
      onMove={(_entry, _over, at) => onMove?.(at)} onEnd={onEnd} view={view}
      onProject={{ accepts: () => true, drop: ({ task }, projectId) => moveTasksTo(live([task.id]), { projectId, sectionId: null }) }}
      onHold={(element) => openHeldMenu(element, listsIn(0).find((list) => list.element?.contains(element)))}
      onDrop={({ task, kind }, day) => {
        const command = moveCommand(client.getState().tasks.get(task.id) ?? task, kind, day);
        if (command) act(command, `${plainText(task.title)} moved to ${shortDate(day, today)}`);
      }}
    >
      {children}
    </DragArea>
  );
}

/** Null when the task is on that day already. */
export function moveCommand(task: Task, kind: CalendarEntry['kind'], day: ISODate): Command | null {
  if (kind === 'deadline') {
    if (task.deadline?.slice(0, 10) === day) return null;
    return { type: 'task.update', id: task.id, fields: { deadline: deadlineOn(task.deadline, day) } };
  }
  if (task.due?.date.slice(0, 10) === day) return null;
  return { type: 'task.update', id: task.id, fields: { due: setDay(task.due, day) } };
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
