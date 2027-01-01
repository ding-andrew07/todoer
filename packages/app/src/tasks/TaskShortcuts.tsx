import { useEffect } from 'react';
import type { Task } from '@todoer/core';
import { isReminder } from '../features.ts';
import { dateOf } from '../quickadd/index.ts';
import { act } from '../shell/actions.ts';
import { keysFor } from '../shell/shortcut-catalog.ts';
import type { ShortcutId } from '../shell/shortcut-catalog.ts';
import { openTask } from '../shell/router.ts';
import { useShortcut } from '../shell/shortcuts.ts';
import { openMenu } from '../ui/index.ts';
import type { Anchor } from '../ui/index.ts';
import { topLayerId } from '../ui/layers.tsx';
import { isDragging } from './drag-state.ts';
import { clearSelection, currentSpot, focusRow, getSelection, listsIn, rowElement, selectAll, spotsIn, toggleSelected, visibleIds } from './lists.ts';
import type { ListHandle } from './lists.ts';
import { indentCommand, outdentCommand, withSubtrees } from './rows.ts';
import {
  completeChosen, deleteTasks, live, pickDeadline, pickDue, pickPlace, setDue, toggleDeadline,
} from './task-actions.ts';
import { priorityMenu } from './task-menu.tsx';

interface TaskShortcutsProps {
  layer: number;
  /** The task to act on when no row of a list is current: the one in the task dialog, or an entry of the calendar. */
  task?: Task;
  /** In the task dialog: goes to the next or previous task. */
  onStep?: (by: 1 | -1) => boolean;
  onEdit?: () => void;
}

/** The task keys of docs/spec.md. They act on the selection, or else on the task under the mouse or focus. */
export function TaskShortcuts({ layer, task, onStep, onEdit }: TaskShortcutsProps): null {
  const chosen = (): Task[] => {
    if (layer === 0 && getSelection().size > 0) return live(getSelection());
    const spot = currentSpot(layer);
    return spot ? live([spot.row.id]) : task ? live([task.id]) : [];
  };
  const anchor = (): Anchor => {
    const spot = currentSpot(layer);
    const row = spot && rowElement(spot.list, spot.row.id);
    if (row) return row;
    if (task) return document.querySelector(`[data-task-anchor], main [data-task-id="${CSS.escape(task.id)}"]`) ?? { x: window.innerWidth / 2, y: 120 };
    const first = spotsIn(layer).find((s) => getSelection().has(s.row.id));
    return (first && rowElement(first.list, first.row.id)) ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  };
  const useTasks = (id: ShortcutId, run: (tasks: Task[], at: Anchor) => void | boolean): void =>
    useShortcut(id, () => {
      const tasks = chosen();
      return tasks.length === 0 ? false : run(tasks, anchor());
    });

  const step = (by: 1 | -1): boolean => {
    if (onStep) return onStep(by);
    const spots = spotsIn(layer);
    const now = currentSpot(layer);
    const at = now ? spots.findIndex((s) => s.list === now.list && s.row.id === now.row.id) : by === 1 ? -1 : spots.length;
    const next = spots[at + by];
    if (next) focusRow(next.list, next.row.id);
    return next !== undefined;
  };
  useShortcut('task.next', () => step(1));
  useShortcut('task.previous', () => step(-1));
  useShortcut('task.open', () => {
    const spot = currentSpot(layer);
    if (spot) openTask(spot.row.id, visibleIds(layer));
    else if (task && !onStep) openTask(task.id);
    else return false;
  });
  useShortcut('task.edit', () => {
    const spot = currentSpot(layer);
    if (spot) spot.list.edit(spot.row.id);
    else if (onEdit) onEdit();
    else return false;
  });
  const add = (edge: 'top' | 'bottom'): boolean => {
    const spot = currentSpot(layer);
    const lists = listsIn(layer);
    return [...(spot ? [spot.list] : []), ...lists].some((l) => l.addTo(edge, spot?.row.id ?? null));
  };
  useShortcut('task.addBottom', () => add('bottom'));
  useShortcut('task.addTop', () => add('top'));

  useTasks('task.complete', (tasks) => keepingPlace(layer, tasks, () => completeChosen(tasks, layer)));
  useTasks('task.delete', (tasks) => keepingPlace(layer, tasks, () => deleteTasks(tasks)));
  useTasks('task.date', (tasks, at) => pickDue(at, tasks, (change) => keepingPlace(layer, tasks, change)));
  useTasks('task.noDate', (tasks) => {
    if (tasks.some((t) => dateOf(t) !== null)) keepingPlace(layer, tasks, () => setDue(tasks, null));
  });
  // Reminders have no other date than a deadline, so there is nothing to switch.
  useTasks('task.deadline', (tasks, at) => (tasks.every(isReminder) ? pickDeadline : toggleDeadline)(at, tasks));
  useTasks('task.priority', (tasks, at) => openMenu({ anchor: at, label: `Priority (${keysFor('task.priority')})`, items: priorityMenu(tasks) }));
  useTasks('task.move', (tasks, at) => pickPlace(at, tasks, (change) => keepingPlace(layer, tasks, change)));
  useTasks('task.collapse', (tasks) => {
    const spot = currentSpot(layer);
    if (!spot?.row.hasChildren) return false;
    spot.list.fold(spot.row.task, !spot.row.folded);
    return tasks.length > 0;
  });

  useShortcut('task.select', () => {
    const spot = layer === 0 ? currentSpot(layer) : null;
    if (!spot) return false;
    toggleSelected(spot.row.id);
  });
  useShortcut('task.selectAll', () => layer === 0 && selectAll());

  const shift = (by: 'in' | 'out'): boolean => {
    const ids = new Set(chosen().map((t) => t.id));
    const list = listsIn(layer).find((l) => l.options.drag === 'tree' && holds(l, ids));
    const group = list?.groups.find((g) => g.rows.some((r) => ids.has(r.id)));
    if (!list || !group) return false;
    const command = by === 'in' ? indentCommand(group.rows, ids) : outdentCommand(group.rows, ids, list.options.parentId);
    if (command) act(command);
    return true;
  };
  useShortcut('task.indent', () => shift('in'));
  useShortcut('task.outdent', () => shift('out'));

  useEffect(() => {
    if (layer !== 0) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || topLayerId() !== 0 || isDragging()) return;
      clearSelection();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [layer]);
  return null;
}

const holds = (list: ListHandle, ids: ReadonlySet<string>): boolean => list.groups.some((g) => g.rows.some((r) => ids.has(r.id)));

/** When the current row goes away, its neighbour becomes current, so the keyboard can go on from there. */
function keepingPlace(layer: number, tasks: readonly Task[], change: () => void): void {
  const spot = currentSpot(layer);
  const spots = spotsIn(layer).filter((s) => s.list === spot?.list);
  const ids = new Set(tasks.map((t) => t.id));
  const at = spots.findIndex((s) => s.row.id === spot?.row.id);
  const going = spot ? withSubtrees(spot.list.groups.flatMap((g) => g.rows), ids) : new Set<string>();
  const neighbour = spots.slice(at + 1).find((s) => !going.has(s.row.id)) ?? spots.slice(0, Math.max(at, 0)).findLast((s) => !going.has(s.row.id));
  change();
  if (!spot || !neighbour) return;
  // After React has drawn the change.
  setTimeout(() => {
    const active = document.activeElement;
    if (holds(spot.list, new Set([spot.row.id])) || (active && active !== document.body && !active.closest('[data-leaving]'))) return;
    focusRow(neighbour.list, neighbour.row.id);
  });
}
