import { memo } from 'react';
import type { FocusEvent, MouseEvent, ReactNode } from 'react';
import { CalendarDays, ChevronRight, Ellipsis, GripVertical, MessageSquarePlus, Pencil, Target } from 'lucide-react';
import type { Contact, ISODate, Project, Task } from '@todoer/core';
import { isReminder } from '../features.ts';
import { Avatar } from '../people/Avatar.tsx';
import { CardLog, onLink } from '../people/CardLog.tsx';
import { logContact } from '../people/ContactForm.tsx';
import { openTask } from '../shell/router.ts';
import { keysFor } from '../shell/shortcut-catalog.ts';
import { Checkbox, cx, IconButton, openContextMenu, openMenu, plainText } from '../ui/index.ts';
import { isDragging } from './drag-state.ts';
import { getSelection, rowElement, selectTo, setCurrent, toggleSelected, useRowFlags, visibleIds } from './lists.ts';
import type { ListHandle } from './lists.ts';
import { live, pickDeadline, pickDue, toggleComplete } from './task-actions.ts';
import { menuLabel, taskMenu } from './task-menu.tsx';
import { TaskContent } from './TaskContent.tsx';
import css from './TaskList.module.css';

interface TaskRowProps {
  list: ListHandle;
  task: Task;
  depth: number;
  hasChildren: boolean;
  folded: boolean;
  done: number;
  total: number;
  leaving?: 'done' | 'fold';
  entering?: boolean;
  cards: boolean;
  today: ISODate;
  project?: Project;
  personName?: string;
  /** Given for people, who have initials instead of a checkbox. */
  contactLine?: string;
  reachOut?: boolean;
  contacts?: number;
  /** In the list for itself, not only as a subtask of one that is. */
  own: boolean;
  draggable: boolean;
  touch: boolean;
}

/** All props are plain or keep their identity, so a change renders only the rows it concerns. */
export const TaskRow = memo(function TaskRow(props: TaskRowProps): ReactNode {
  const { list, task, depth, hasChildren, folded, done, total, leaving, entering, cards, today, project, personName, contactLine, reachOut, contacts, own, draggable, touch } = props;
  const { id } = task;
  const flags = useRowFlags(list, id);
  const hot = (flags & 1) !== 0 && !leaving;
  const selected = (flags & 2) !== 0;
  const name = plainText(task.title);
  const finished = task.completedAt !== null;
  const person = contactLine !== undefined;

  const onClick = (event: MouseEvent): void => {
    if (leaving) return;
    if (list.layer === 0) {
      if (event.ctrlKey || event.metaKey || (touch && getSelection().size > 0)) return toggleSelected(id);
      if (event.shiftKey) return selectTo(id);
    }
    openTask(id, visibleIds(list.layer));
  };
  const onContextMenu = (event: MouseEvent): void => {
    // A long press drags on touch screens, and Android reports it as a right click as well.
    if (isDragging()) return event.preventDefault();
    if (leaving || (event.target as Element).closest('a')) return;
    const tasks = selected ? live(getSelection()) : [task];
    openContextMenu(event, menuLabel(tasks), taskMenu(tasks, { anchor: event.currentTarget, list }));
  };
  const onBlur = (event: FocusEvent): void => {
    const to = event.relatedTarget;
    // Focus going to a menu or picker comes back; focus going elsewhere on the page does not.
    if (to instanceof Element && !list.element?.contains(to) && list.element?.closest('[role="dialog"], #root')?.contains(to)) {
      setCurrent(list, null);
    }
  };

  const fold = (): void => {
    if (!leaving) list.fold(task, !folded);
  };

  const extra = own && (hot || touch) ? list.options.rowActions?.(task) ?? [] : [];
  return (
    <li
      className={css.row} data-task-id={id} aria-level={depth + 1} tabIndex={leaving ? undefined : 0} style={{ '--depth': depth }}
      data-current={hot || undefined} data-selected={selected || undefined} data-reminder={isReminder(task) || undefined} data-leaving={leaving} data-entering={entering || undefined}
      aria-hidden={leaving ? true : undefined}
      onClick={onClick} onContextMenu={onContextMenu} onFocus={() => setCurrent(list, id)} onBlur={onBlur}
    >
      <div className={css.slide}>
        {draggable && !touch && <span className={css.handle} data-drag-handle="" aria-hidden="true"><GripVertical size={18} /></span>}
        {hasChildren && !cards && (
          <button
            type="button" className={cx(css.fold, !folded && css.unfolded)} aria-expanded={!folded} aria-label={`${person ? 'Timeline' : 'Subtasks'} of ${name}`}
            onClick={(event) => { event.stopPropagation(); fold(); }}
          >
            <ChevronRight size={18} />
          </button>
        )}
        {person ? <Avatar name={task.title} priority={task.priority} /> : list.options.lookOnly ? (
          <span className={css.dot} style={{ '--priority': `var(--p${task.priority})` }} aria-hidden="true" />
        ) : (
          <Checkbox
            checked={finished || leaving === 'done'} priority={task.priority} reminder={isReminder(task)} label={`Complete ${name}`} disabled={leaving !== undefined} className={css.check}
            onChange={() => toggleComplete([task])}
          />
        )}
        <div className={css.main}>
          <TaskContent task={task} today={today} done={done} total={total} project={project} personName={personName} contactLine={contactLine} reachOut={reachOut} contacts={contacts} folded={folded} onFold={hasChildren ? fold : undefined} />
        </div>
        {selected && <span className="visually-hidden">Selected</span>}
        {((hot && !touch) || extra.length > 0) && !leaving && (
          <div className={cx(css.actions, touch && css.inline)} onClick={(event) => event.stopPropagation()}>
            {extra.map(({ label, icon, onSelect }) => <IconButton key={label} label={label} onClick={onSelect}>{icon}</IconButton>)}
            {!touch && (
              <>
                {!finished && (
                  <>
                    <IconButton label="Edit" shortcut={keysFor('task.edit')} onClick={() => list.edit(id)}><Pencil size={17} /></IconButton>
                    {person ? (
                      <IconButton label="Log contact" onClick={() => logContact(task)}><MessageSquarePlus size={17} /></IconButton>
                    ) : isReminder(task) ? (
                      <IconButton label="Set deadline" shortcut={keysFor('task.deadline')} onClick={(e) => pickDeadline(e.currentTarget, [task])}><Target size={17} /></IconButton>
                    ) : !extra.some((e) => e.setsDate) && (
                      <IconButton label="Set date" shortcut={keysFor('task.date')} onClick={(e) => pickDue(e.currentTarget, [task])}><CalendarDays size={17} /></IconButton>
                    )}
                  </>
                )}
                <IconButton
                  label="More actions" aria-haspopup="menu"
                  onClick={(e) => openMenu({
                    anchor: e.currentTarget, align: 'end', label: menuLabel([task]), items: taskMenu([task], { anchor: rowElement(list, id) ?? e.currentTarget, list }),
                  })}
                >
                  <Ellipsis size={18} />
                </IconButton>
              </>
            )}
          </div>
        )}
      </div>
    </li>
  );
});

interface LogRowProps {
  list: ListHandle;
  person: Task;
  contacts: readonly Contact[];
  depth: number;
  way: 'in' | 'out' | undefined;
  today: ISODate;
}

/** The past contacts of a person, after their next steps. It belongs to the person's row and is none of its own. */
export const LogRow = memo(function LogRow({ list, person, contacts, depth, way, today }: LogRowProps): ReactNode {
  return (
    <li
      className={cx(css.row, css.log)} data-log={person.id} aria-level={depth + 2} style={{ '--depth': depth + 1 }}
      data-leaving={way === 'out' ? 'fold' : undefined} data-entering={way === 'in' || undefined} aria-hidden={way === 'out' ? true : undefined}
      onClick={(event) => { if (!onLink(event)) openTask(person.id, visibleIds(list.layer)); }}
      onContextMenu={(event) => {
        if (isDragging()) event.preventDefault();
        else if (!onLink(event)) openContextMenu(event, menuLabel([person]), taskMenu([person], { anchor: event.currentTarget, list }));
      }}
    >
      <div className={css.slide}><CardLog person={person} contacts={contacts} today={today} /></div>
    </li>
  );
});
