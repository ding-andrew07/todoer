import type { ReactNode } from 'react';
import { CalendarArrowDown, CalendarSearch, Pin } from 'lucide-react';
import type { Command, Due, Task } from '@todoer/core';
import { newId, useToday } from '../data/index.ts';
import { REMINDERS } from '../features.ts';
import { applyPicked, dateFields, dateOf, dueOn, isDeadline, setDay } from '../quickadd/index.ts';
import { act } from '../shell/actions.ts';
import { openDatePicker } from '../shell/dialogs.ts';
import { setReminder } from '../tasks/task-actions.ts';
import { TaskList } from '../tasks/TaskList.tsx';
import { Button } from '../ui/index.ts';
import { GroupHeading } from './GroupHeading.tsx';

const setDue = (task: Task, due: Due | null): Command => ({ type: 'task.update', id: task.id, fields: dateFields(task, due, newId) });
const keep = (task: Task): Command => ({ type: 'task.setReminder', id: task.id, reminder: true });
const counted = (n: number): string => `${n} ${n === 1 ? 'task' : 'tasks'}`;

/** The button that was pressed, or its row when the browser does not focus buttons on click. */
function rowAnchor(task: Task): Element {
  const row = document.querySelector(`[data-task-id="${CSS.escape(task.id)}"]`);
  const focused = document.activeElement;
  return focused && row?.contains(focused) ? focused : row ?? document.body;
}

/**
 * Overdue tasks that are not kept as reminders, with what can be done about them one by one or all at once.
 * Without `drag`, as in Calendar, dragging one is left to the screen around it.
 */
export function MissedTasks({ tasks, drag }: { tasks: readonly Task[]; drag?: 'home' }): ReactNode {
  const today = useToday();
  const all = (command: (task: Task) => Command, message: string): void =>
    void act({ type: 'batch', commands: tasks.map(command) }, message);

  // A reminder has no date, so a repeating task would stop repeating. That is only done one by one.
  const keepable = REMINDERS ? tasks.filter((t) => !t.due?.recurring) : [];

  return (
    <section aria-label="Missed">
      <GroupHeading title="Missed" tasks={tasks} tone="overdue">
        {keepable.length > 0 && (
          <Button
            variant="quiet" icon={<Pin size={16} />}
            onClick={() => void act({ type: 'batch', commands: keepable.map(keep) }, `${counted(keepable.length)} kept as reminders`)}
          >
            Keep all as reminders
          </Button>
        )}
        <Button variant="quiet" icon={<CalendarArrowDown size={16} />} onClick={() => all((t) => setDue(t, setDay(dateOf(t), today)), `${counted(tasks.length)} moved to today`)}>
          Move all to today
        </Button>
        <Button
          variant="quiet" icon={<CalendarSearch size={16} />}
          onClick={(event) => openDatePicker(event.currentTarget, {
            kind: 'due', value: null,
            onPick: (due) => all((t) => setDue(t, applyPicked(dateOf(t), due)), `Date changed for ${counted(tasks.length)}`),
          })}
        >
          Pick a date
        </Button>
      </GroupHeading>
      <TaskList
        tasks={tasks}
        options={{
          label: 'Missed',
          showProject: true,
          drag,
          rowActions: (task) => [
            ...(REMINDERS ? [{ label: 'Keep as reminder', icon: <Pin size={18} />, onSelect: () => setReminder([task], true) }] : []),
            { label: 'Move to today', icon: <CalendarArrowDown size={18} />, onSelect: () => act(setDue(task, setDay(dateOf(task), today)), 'Moved to today') },
            {
              label: 'Pick a date', setsDate: true,
              icon: <CalendarSearch size={18} />,
              onSelect: () => openDatePicker(rowAnchor(task), isDeadline(task)
                ? { kind: 'deadline', value: task.deadline, onPick: (deadline) => act(setDue(task, deadline === null ? null : dueOn(deadline.slice(0, 10), deadline.slice(11) || null)), 'Deadline changed') }
                : { kind: 'due', value: task.due, onPick: (due) => act(setDue(task, due), 'Date changed') }),
            },
          ],
        }}
      />
    </section>
  );
}
