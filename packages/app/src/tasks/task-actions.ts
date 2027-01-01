/** What the person can do with one or several tasks. The menu, toolbar, shortcuts and dialog all come here. */
import { isPerson, liveParent, locate } from '@todoer/core';
import type { Command, Due, Id, ISODate, Priority, Task } from '@todoer/core';
import { client, newId, readNow } from '../data/index.ts';
import { isReminder } from '../features.ts';
import { act, adjust } from '../shell/actions.ts';
import {
  applyPicked, dateFields, dateOf, deadlineFields, deadlineOn, isDeadline, kindFields, openAlertsPicker, openMovePicker, setDay,
} from '../quickadd/index.ts';
import type { MovePlace } from '../quickadd/index.ts';
import { openDatePicker } from '../shell/dialogs.ts';
import { closeTask, getLocation, taskLink } from '../shell/router.ts';
import { showToast } from '../ui/index.ts';
import type { Anchor } from '../ui/index.ts';
import { canComplete, clearSelection, startFolding, startLeaving } from './lists.ts';
import { topLevel } from './rows.ts';
import { dueText } from './task-dates.ts';

export const live = (ids: Iterable<Id>): Task[] => {
  const { tasks } = client.getState();
  return [...ids].map((id) => tasks.get(id)).filter((t): t is Task => t !== undefined && !t.deleted);
};

const count = (n: number): string => (n === 1 ? '1 task' : `${n} tasks`);
const batch = (commands: Command[]): Command => ({ type: 'batch', commands });
const roots = (tasks: readonly Task[]): Task[] => topLevel(client.getState(), tasks);

/** Whether all are people, who have no use for some of what tasks can do. */
export const arePeople = (tasks: readonly Task[]): boolean => tasks.length > 0 && tasks.every((t) => isPerson(client.getState(), t));

/** The checkbox: completes open tasks with their subtasks, or reopens when all are finished. People stay as they are. */
export function toggleComplete(chosen: readonly Task[]): void {
  const tasks = chosen.filter((t) => !isPerson(client.getState(), t));
  if (tasks.length === 0 && chosen.length > 0) {
    showToast({ message: 'People are not completed. Their next steps are.', key: 'people', duration: 4000 });
    return;
  }
  const open = roots(tasks.filter((t) => t.completedAt === null));
  if (open.length > 0) {
    startLeaving(open.map((t) => t.id));
    act(batch(open.map((t) => ({ type: 'task.complete', id: t.id }))), `${count(open.length)} completed`);
  } else if (tasks.length > 0) {
    act(batch(tasks.map((t) => ({ type: 'task.reopen', id: t.id }))), `${count(tasks.length)} reopened`);
  }
  if (chosen.length > 1) clearSelection();
}

/** The same for the selection or the current task, which can be in a list that is only to look at. */
export function completeChosen(tasks: readonly Task[], layer = 0): void {
  if (canComplete(layer)) toggleComplete(tasks);
  else showToast({ message: 'Tasks in Upcoming are completed in Due today, Calendar or their project.', key: 'look-only', duration: 4000 });
}

export function deleteTasks(tasks: readonly Task[]): void {
  const { taskId } = getLocation();
  act(batch(roots(tasks).map((t) => ({ type: 'task.delete', id: t.id }))), `${count(tasks.length)} deleted`);
  clearSelection();
  if (taskId === null) return;
  const open = client.getState().tasks.get(taskId);
  if (open?.deleted) closeTask({ name: 'project', id: open.projectId });
}

/** Another date. A deadline stays one: only its toggle changes that. */
export function setDue(tasks: readonly Task[], due: Due | null): void {
  const today = readNow().date;
  changeDue(tasks, () => due, due ? `Date set to ${dueText(due, today)}` : 'Date removed');
}

/** A date picked for several tasks: what was not picked, such as their own times, stays. */
function setPicked(tasks: readonly Task[], due: Due | null): void {
  changeDue(tasks, (task) => applyPicked(dateOf(task), due), due ? `Date set to ${dueText(due, readNow().date)}` : 'Date removed');
}

export const sayUndated = (): void =>
  void showToast({ message: 'Reminders have no date. You can give them a deadline.', key: 'undated', duration: 4000 });

/** Another day; times and repeat rules stay. */
export function moveToDay(tasks: readonly Task[], date: ISODate): void {
  const text = dueText({ date, string: date, recurring: false }, readNow().date);
  changeDue(tasks, (task) => setDay(dateOf(task), date), `Date set to ${text}`);
}

function changeDue(chosen: readonly Task[], dueOf: (task: Task) => Due | null, message: string): void {
  const tasks = chosen.filter((t) => !isReminder(t));
  if (tasks.length === 0) return sayUndated();
  act(batch(tasks.map((t) => ({ type: 'task.update', id: t.id, fields: dateFields(t, dueOf(t), newId) }))), message);
}

/** The Deadline toggle: on for all unless all are deadlines already. Without a date yet, it asks for one. */
export function toggleDeadline(anchor: Anchor, tasks: readonly Task[]): void {
  const on = !tasks.every(isDeadline);
  const able = tasks.filter((t) => !t.due?.recurring);
  if (able.length === 0) {
    showToast({ message: 'A repeating task cannot be a deadline', key: 'deadline', duration: 4000 });
    return;
  }
  if (able.every((t) => dateOf(t) === null)) return pickDeadline(anchor, able);
  const commands = able.flatMap((t): Command[] => {
    const fields = kindFields(t, on);
    return fields ? [{ type: 'task.update', id: t.id, fields }] : [];
  });
  const many = commands.length > 1;
  act(batch(commands), on ? (many ? `${commands.length} tasks are deadlines now` : 'The date is a deadline now') : many ? 'The dates are no deadlines any more' : 'The date is no deadline any more');
}

/** A day picked for several tasks leaves each its own time. */
export function setDeadline(tasks: readonly Task[], deadline: Task['deadline']): void {
  const of = (t: Task): Task['deadline'] => (tasks.length > 1 && deadline?.length === 10 ? deadlineOn(t.deadline, deadline) : deadline);
  act(batch(tasks.map((t) => ({ type: 'task.update', id: t.id, fields: deadlineFields(t, of(t), newId) }))), deadline ? 'Deadline set' : 'Deadline removed');
}

export function setPriority(tasks: readonly Task[], priority: Priority): void {
  act(batch(tasks.map((t) => ({ type: 'task.update', id: t.id, fields: { priority } }))));
}

/** Reminders have no date, so theirs goes. */
export function setReminder(tasks: readonly Task[], reminder: boolean): void {
  const lost = tasks.some((t) => t.due?.recurring) ? ', and it no longer repeats' : tasks.some((t) => t.due) ? ', without a date' : '';
  act(
    batch(tasks.map((t) => ({ type: 'task.setReminder', id: t.id, reminder }))),
    reminder ? `Kept as reminder on Home${lost}` : 'No longer kept as reminder',
  );
}

export function setCollapsed(tasks: readonly Task[], collapsed: boolean): void {
  startFolding(tasks.map((t) => t.id), collapsed ? 'out' : 'in');
  adjust(batch(tasks.map((t) => ({ type: 'task.update', id: t.id, fields: { collapsed } }))));
}

export function duplicateTasks(tasks: readonly Task[]): void {
  act(batch(roots(tasks).map((t) => ({ type: 'task.duplicate', id: t.id }))), `${count(tasks.length)} duplicated`);
}

/** To the end of a project or section. Tasks that are already right there stay where they are. */
export function moveTasksTo(tasks: readonly Task[], place: MovePlace): void {
  const state = client.getState();
  const moving = roots(tasks).filter((t) => {
    const at = locate(state, t);
    return at.projectId !== place.projectId || at.sectionId !== place.sectionId || at.parentId !== null;
  });
  if (moving.length === 0) return;
  const section = place.sectionId ? state.sections.get(place.sectionId)?.name : undefined;
  const project = state.projects.get(place.projectId)?.name ?? '';
  act(
    batch(moving.map((t) => ({ type: 'task.move', id: t.id, ...place, position: 'bottom' }))),
    `${count(moving.length)} moved to ${section ? `${project} / ${section}` : project}`,
  );
  clearSelection();
}

export async function copyLinks(tasks: readonly Task[]): Promise<void> {
  const text = tasks.map((t) => taskLink(t.id)).join('\n');
  try {
    await navigator.clipboard.writeText(text);
    showToast({ message: tasks.length === 1 ? 'Link copied' : 'Links copied', key: 'copy', duration: 4000 });
  } catch {
    showToast({ message: 'The browser did not allow copying the link', key: 'copy', duration: 4000 });
  }
}

// ---------- Pickers ----------
// They work on ids, because the tasks may change while a picker is open. `around` runs the change;
// the keyboard uses it to stay at its place when that takes the task off the list.

type Around = (change: () => void) => void;
const directly: Around = (change) => change();

const idsOf = (tasks: readonly Task[]): Id[] => tasks.map((t) => t.id);

export function pickDue(anchor: Anchor, chosen: readonly Task[], around = directly): void {
  const tasks = chosen.filter((t) => !isReminder(t));
  if (tasks.length === 0) return sayUndated();
  // The same for a deadline, which cannot repeat.
  if (tasks.length === 1 && isDeadline(tasks[0]!)) return pickDeadline(anchor, tasks, around);
  const ids = idsOf(tasks);
  openDatePicker(anchor, {
    kind: 'due', value: tasks.length === 1 ? tasks[0]!.due : null,
    onPick: (due) => around(() => (ids.length === 1 ? setDue(live(ids), due) : setPicked(live(ids), due))),
  });
}

export function pickDeadline(anchor: Anchor, tasks: readonly Task[], around = directly): void {
  const ids = idsOf(tasks);
  openDatePicker(anchor, {
    kind: 'deadline', value: tasks.length === 1 ? tasks[0]!.deadline : null,
    onPick: (deadline) => around(() => setDeadline(live(ids), deadline)),
  });
}

export function pickPlace(anchor: Anchor, tasks: readonly Task[], around = directly): void {
  const ids = idsOf(tasks);
  const state = client.getState();
  const only = tasks.length === 1 ? tasks[0] : undefined;
  const at = only && liveParent(state.tasks, only) === null ? locate(state, only) : null;
  openMovePicker(anchor, { value: at, onPick: (place) => around(() => moveTasksTo(live(ids), place)) });
}

export function pickAlerts(anchor: Anchor, task: Task): void {
  openAlertsPicker(anchor, {
    value: task.alerts, due: task.due, deadline: task.deadline, onChange: (alerts) => act({ type: 'task.update', id: task.id, fields: { alerts } }),
  });
}
