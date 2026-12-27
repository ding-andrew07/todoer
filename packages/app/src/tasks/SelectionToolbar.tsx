import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { CalendarDays, CircleCheck, Ellipsis, Flag, FolderInput, Trash2, X } from 'lucide-react';
import { useAppState } from '../data/index.ts';
import { keysFor } from '../shell/shortcut-catalog.ts';
import { IconButton, openMenu, tip } from '../ui/index.ts';
import { onBack } from '../ui/back.ts';
import { clearSelection, useSelection } from './lists.ts';
import { arePeople, deleteTasks, live, pickDue, pickPlace, toggleComplete } from './task-actions.ts';
import { menuLabel, priorityMenu, taskMenu } from './task-menu.tsx';
import css from './SelectionToolbar.module.css';

/** The bar at the bottom while tasks are selected. */
export function SelectionToolbar(): ReactNode {
  const selected = useSelection();
  useAppState();
  const tasks = live(selected);
  const shown = tasks.length > 0;
  useEffect(() => (shown ? onBack(clearSelection) : undefined), [shown]);
  if (!shown) return null;
  return (
    <div className={css.bar} role="toolbar" aria-label="Selected tasks">
      <span className={css.count} role="status">{tasks.length} selected</span>
      <button type="button" className={css.button} onClick={(e) => pickDue(e.currentTarget, tasks)} {...tip('Set date', keysFor('task.date'))}>
        <CalendarDays size={18} /><span>Date</span>
      </button>
      <button
        type="button" className={css.button} aria-haspopup="menu" {...tip('Set priority', keysFor('task.priority'))}
        onClick={(e) => openMenu({ anchor: e.currentTarget, label: 'Priority', side: 'top', items: priorityMenu(tasks) })}
      >
        <Flag size={18} /><span>Priority</span>
      </button>
      <button type="button" className={css.button} onClick={(e) => pickPlace(e.currentTarget, tasks)} {...tip('Move to a project', keysFor('task.move'))}>
        <FolderInput size={18} /><span>Move to</span>
      </button>
      {!arePeople(tasks) && <IconButton label="Complete" shortcut={keysFor('task.complete')} onClick={() => toggleComplete(tasks)}><CircleCheck size={18} /></IconButton>}
      <IconButton label="Delete" shortcut={keysFor('task.delete')} onClick={() => deleteTasks(tasks)}><Trash2 size={18} /></IconButton>
      <IconButton
        label="More actions" aria-haspopup="menu"
        onClick={(e) => openMenu({ anchor: e.currentTarget, side: 'top', align: 'end', label: menuLabel(tasks), items: taskMenu(tasks, { anchor: e.currentTarget }) })}
      >
        <Ellipsis size={18} />
      </IconButton>
      <IconButton label="Clear selection" shortcut="Esc" onClick={clearSelection}><X size={18} /></IconButton>
    </div>
  );
}
