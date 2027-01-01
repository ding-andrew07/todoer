import {
  AlarmClock, ArrowDownToLine, ArrowUpToLine, CalendarArrowUp, CalendarDays, CalendarX, CircleCheck, CircleDashed, Copy, Ellipsis, FolderInput, Link,
  MessageSquarePlus, Pencil, Pin, SquareCheck, Sun, Target, Trash2,
} from 'lucide-react';
import type { MouseEvent, ReactNode } from 'react';
import { addDays } from '@todoer/core';
import type { Task } from '@todoer/core';
import { readNow } from '../data/index.ts';
import { isReminder, REMINDERS } from '../features.ts';
import { logContact } from '../people/ContactForm.tsx';
import { dateOf, isDeadline, priorityItems } from '../quickadd/index.ts';
import { openQuickAdd } from '../shell/dialogs.ts';
import { keysFor } from '../shell/shortcut-catalog.ts';
import { openContextMenu, openMenu, plainText } from '../ui/index.ts';
import type { Anchor, MenuEntry, MenuRow } from '../ui/index.ts';
import { getSelection, toggleSelected } from './lists.ts';
import type { ListHandle } from './lists.ts';
import {
  arePeople, completeChosen, copyLinks, deleteTasks, duplicateTasks, live, moveToDay, pickAlerts, pickDeadline, pickDue, pickPlace, setDue, setPriority, setReminder,
  toggleDeadline,
} from './task-actions.ts';
import { nextWeek } from './task-dates.ts';

/** The value all tasks share, or undefined. */
function common<T>(tasks: readonly Task[], value: (task: Task) => T): T | undefined {
  const first = tasks[0] && value(tasks[0]);
  return tasks.every((t) => value(t) === first) ? first : undefined;
}

const priorities = (tasks: readonly Task[]): ReturnType<typeof priorityItems> =>
  priorityItems(common(tasks, (t) => t.priority) ?? null, (priority) => setPriority(tasks, priority));

/** The menu behind the Y key: pick with 1 to 4. */
export const priorityMenu = (tasks: readonly Task[]): MenuEntry[] =>
  priorities(tasks).map((item) => ({ ...item, shortcut: item.accessKey }));

interface TaskMenuOptions {
  /** Pickers opened from the menu appear here. */
  anchor: Anchor;
  /** The list the task is in; gives "Add above", "Add below" and editing in place. */
  list?: ListHandle;
  /** Left out: edits in the list, or else in a dialog. */
  onEdit?: () => void;
}

/** The menu of one task, or of all selected ones. */
export function taskMenu(tasks: readonly Task[], { anchor, list, onEdit }: TaskMenuOptions): MenuEntry[] {
  const only = tasks.length === 1 ? tasks[0]! : null;
  const today = readNow().date;
  const allOn = (day: string): boolean => tasks.every((t) => dateOf(t)?.date.slice(0, 10) === day);
  const day = (label: string, icon: ReactNode, date: string): MenuRow['items'][number] =>
    ({ label, icon, checked: allOn(date), onSelect: () => moveToDay(tasks, date) });
  const kept = tasks.every(isReminder);
  const done = tasks.every((t) => t.completedAt !== null);
  const people = arePeople(tasks);
  const edit = onEdit ?? (() => {
    if (list) list.edit(only!.id);
    else openQuickAdd({ taskId: only!.id });
  });
  return [
    ...(only && list ? [
      { label: 'Add above', icon: <ArrowUpToLine size={16} />, onSelect: () => list.addNextTo(only.id, 'above') },
      { label: 'Add below', icon: <ArrowDownToLine size={16} />, onSelect: () => list.addNextTo(only.id, 'below') },
      { kind: 'divider' as const },
    ] : []),
    ...(only ? [
      { label: 'Edit', icon: <Pencil size={16} />, shortcut: keysFor('task.edit'), onSelect: edit },
      ...(people ? [{ label: 'Log contact', icon: <MessageSquarePlus size={16} />, onSelect: () => logContact(only) }] : []),
      // From here on a tap on other tasks selects them too.
      ...(list?.layer === 0 && !getSelection().has(only.id)
        ? [{ label: 'Select', icon: <SquareCheck size={16} />, shortcut: keysFor('task.select'), onSelect: () => toggleSelected(only.id) }] : []),
      { kind: 'divider' as const },
    ] : []),
    // What people have no use for shows only when it was set before.
    ...(kept || (people && !tasks.some(dateOf)) ? [] : [{
      kind: 'row' as const, label: 'Date', items: [
        day('Today', <CalendarDays size={18} color="var(--date-today)" />, today),
        day('Tomorrow', <Sun size={18} color="var(--date-tomorrow)" />, addDays(today, 1)),
        day('Next week', <CalendarArrowUp size={18} color="var(--date-week)" />, nextWeek(today)),
        ...(tasks.some((t) => dateOf(t) !== null)
          ? [{ label: 'No date', icon: <CalendarX size={18} />, shortcut: keysFor('task.noDate'), onSelect: () => setDue(tasks, null) }] : []),
        { label: 'More dates', icon: <Ellipsis size={18} />, shortcut: keysFor('task.date'), onSelect: () => pickDue(anchor, tasks) },
      ],
    }]),
    { kind: 'row', label: 'Priority', items: priorities(tasks) },
    { kind: 'divider' },
    ...(people && !tasks.some((t) => t.deadline) ? []
      : [kept ? { label: 'Deadline', icon: <Target size={16} />, onSelect: () => pickDeadline(anchor, tasks) } : {
        label: 'Deadline', icon: <Target size={16} />, shortcut: keysFor('task.deadline'), checked: tasks.every(isDeadline), onSelect: () => toggleDeadline(anchor, tasks),
      }]),
    ...(only && !(people && only.alerts.length === 0) ? [{ label: 'Alerts', icon: <AlarmClock size={16} />, onSelect: () => pickAlerts(anchor, only) }] : []),
    ...(!REMINDERS || (people && !tasks.some(isReminder)) ? []
      : [{ label: 'Keep as reminder', icon: <Pin size={16} />, checked: kept, onSelect: () => setReminder(tasks, !kept) }]),
    { kind: 'divider' },
    ...(only || people ? [] : [{
      label: done ? 'Reopen' : 'Complete', icon: done ? <CircleDashed size={16} /> : <CircleCheck size={16} />,
      shortcut: keysFor('task.complete'), onSelect: () => completeChosen(tasks),
    }]),
    { label: 'Move to', icon: <FolderInput size={16} />, shortcut: keysFor('task.move'), onSelect: () => pickPlace(anchor, tasks) },
    { label: 'Duplicate', icon: <Copy size={16} />, onSelect: () => duplicateTasks(tasks) },
    { label: only ? 'Copy link' : 'Copy links', icon: <Link size={16} />, onSelect: () => void copyLinks(tasks) },
    { kind: 'divider' },
    { label: 'Delete', icon: <Trash2 size={16} />, danger: true, shortcut: keysFor('task.delete'), onSelect: () => deleteTasks(tasks) },
  ];
}

export const menuLabel = (tasks: readonly Task[]): string =>
  (tasks.length === 1 ? `Menu for ${plainText(tasks[0]!.title)}` : `Menu for ${tasks.length} tasks`);

/** For a finger that was held on a row or card and let go in the same place. */
export function openHeldMenu(element: HTMLElement, list?: ListHandle): void {
  const id = element.dataset.taskId ?? '';
  const tasks = live(list?.layer === 0 && getSelection().has(id) ? getSelection() : [id]);
  if (tasks.length > 0) openMenu({ anchor: element, label: menuLabel(tasks), items: taskMenu(tasks, { anchor: element, list }) });
}

/** For onContextMenu of a task drawn elsewhere, such as in the calendar. */
export function openTaskMenu(event: MouseEvent, task: Task): void {
  openContextMenu(event, menuLabel([task]), taskMenu([task], { anchor: event.currentTarget }));
}
