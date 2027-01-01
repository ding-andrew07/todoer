import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import { AlarmClock, Calendar, ChevronDown, ChevronUp, Ellipsis, Pin, Repeat, Target, X } from 'lucide-react';
import { contactsOf, isPerson, liveParent, locate, takePriorityMark } from '@todoer/core';
import type { Id, QuickAddTokenKind, Section, State, Task, TaskFields } from '@todoer/core';
import { client, newId, readNow, useAppState, useNow } from '../data/index.ts';
import { DESCRIPTION_LIMIT, TITLE_LIMIT } from '../data/limits.ts';
import { isReminder, REMINDERS } from '../features.ts';
import { Avatar } from '../people/Avatar.tsx';
import { PersonFields } from '../people/PersonFields.tsx';
import { Timeline } from '../people/Timeline.tsx';
import { draftOf, editCommands, editText, ignore, resolve } from '../quickadd/draft.ts';
import type { Draft } from '../quickadd/draft.ts';
import { alertLabel, dateTone, isDeadline, PriorityFlag, ruleText } from '../quickadd/index.ts';
import { Marked, tokenAt } from '../quickadd/TitleField.tsx';
import { act } from '../shell/actions.ts';
import { confirm } from '../shell/dialogs.ts';
import { navigate, openTask } from '../shell/router.ts';
import { keysFor } from '../shell/shortcut-catalog.ts';
import { Checkbox, cx, Dialog, IconButton, InlineMarkdown, openMenu, plainText, ProjectIcon } from '../ui/index.ts';
import { useLayerId } from '../ui/layers.tsx';
import { Field } from './Field.tsx';
import { subtaskNodes } from './rows.ts';
import { pickAlerts, pickDeadline, pickDue, pickPlace, setDeadline, setDue, setReminder, toggleComplete, toggleDeadline } from './task-actions.ts';
import { deadlinePassed, deadlineText, dueText } from './task-dates.ts';
import { menuLabel, priorityMenu, taskMenu } from './task-menu.tsx';
import { forgetSubtasks, TaskList } from './TaskList.tsx';
import { TaskShortcuts } from './TaskShortcuts.tsx';
import css from './TaskDialog.module.css';

export interface TaskDialogProps {
  /** May belong to a task that is deleted, or not here yet. */
  taskId: Id;
  /** Tasks of the view it was opened from, for previous and next. May be empty. Step with openTask(id). */
  siblings: readonly Id[];
  onClose: () => void;
}

export function TaskDialog({ taskId, siblings, onClose }: TaskDialogProps): ReactNode {
  const state = useAppState();
  const task = state.tasks.get(taskId);
  const requestClose = (): void => void mayLeave(taskId).then((yes) => { if (yes) onClose(); });
  if (!task || task.deleted) {
    return (
      <Dialog label="Task" onClose={onClose} width={420} hasAddress>
        <div className={css.gone}>
          <p>This task does not exist any more.</p>
          <IconButton label="Close" onClick={onClose}><X size={20} /></IconButton>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog label={plainText(task.title)} onClose={requestClose} width={864} height={618} hasAddress className={css.dialog}>
      <Details state={state} task={task} siblings={siblings} onClose={requestClose} />
    </Dialog>
  );
}

/** Asks before a subtask or contact that is still being typed gets lost with the dialog. */
async function mayLeave(taskId: Id): Promise<boolean> {
  const fields = [...document.querySelectorAll<HTMLTextAreaElement>('[role="dialog"] [data-editor] textarea')];
  const { tasks } = client.getState();
  const unsaved = fields.some((field) => {
    const edited = tasks.get(/^edit (.*)$/.exec(field.closest<HTMLElement>('[data-editor]')!.dataset.editor!)?.[1] ?? '');
    return field.value.trim() !== '' && field.value !== edited?.title && field.value !== edited?.description && field.value !== field.dataset.saved;
  });
  if (!unsaved) return true;
  const discard = await confirmDiscard();
  if (discard) forgetSubtasks(taskId);
  return discard;
}

const confirmDiscard = (): Promise<boolean> =>
  confirm({ title: 'Discard unsaved changes?', body: 'What you typed will be lost.', confirmLabel: 'Discard', danger: true });

interface DetailsProps {
  state: State;
  task: Task;
  siblings: readonly Id[];
  onClose: () => void;
}

function Details({ state, task, siblings, onClose }: DetailsProps): ReactNode {
  const layer = useLayerId();
  const title = useRef<HTMLTextAreaElement>(null);
  const { projectId, sectionId } = locate(state, task);
  const project = state.projects.get(projectId);
  const section = sectionId === null ? undefined : state.sections.get(sectionId);
  const parent = liveParent(state.tasks, task);
  const nodes = useMemo(() => subtaskNodes(state, task.id), [state, task.id]);
  const done = nodes.filter((n) => n.task.completedAt !== null).length;
  const person = isPerson(state, task);

  const neighbour = (by: 1 | -1): Id | null => {
    const at = siblings.indexOf(task.id);
    for (let i = at + by; at >= 0 && i >= 0 && i < siblings.length; i += by) {
      const other = state.tasks.get(siblings[i]!);
      if (other && !other.deleted) return other.id;
    }
    return null;
  };
  const step = (by: 1 | -1): boolean => {
    const id = neighbour(by);
    if (id !== null) void mayLeave(task.id).then((yes) => { if (yes) openTask(id); });
    return id !== null;
  };
  const editTitle = (): void => {
    title.current?.focus();
    title.current?.select();
  };

  return (
    <>
      <TaskShortcuts layer={layer} task={task} onStep={step} onEdit={editTitle} />
      <header className={css.header}>
        <button type="button" className={css.path} onClick={() => navigate({ name: 'project', id: projectId })}>
          {project && <ProjectIcon project={project} size={16} />}
          <span>{project?.name}{section && ` / ${section.name}`}</span>
        </button>
        <IconButton label="Previous task" shortcut={keysFor('task.previous')} disabled={neighbour(-1) === null} onClick={() => step(-1)}><ChevronUp size={20} /></IconButton>
        <IconButton label="Next task" shortcut={keysFor('task.next')} disabled={neighbour(1) === null} onClick={() => step(1)}><ChevronDown size={20} /></IconButton>
        <IconButton
          label="More actions" aria-haspopup="menu"
          onClick={(e) => openMenu({
            anchor: e.currentTarget, align: 'end', label: menuLabel([task]), items: taskMenu([task], { anchor: e.currentTarget, onEdit: editTitle }),
          })}
        >
          <Ellipsis size={20} />
        </IconButton>
        <IconButton label="Close" shortcut="Esc" onClick={onClose}><X size={20} /></IconButton>
      </header>
      <div className={css.columns}>
        <div className={css.left}>
          {parent && (
            <button type="button" className={css.parent} onClick={() => openTask(parent.id)}>
              {isPerson(state, parent) ? 'Next time with' : 'Subtask of'} <b>{plainText(parent.title)}</b>
            </button>
          )}
          <div className={css.top} data-task-anchor="">
            {person ? <Avatar name={task.title} priority={task.priority} size={36} /> : (
              <Checkbox
                checked={task.completedAt !== null} priority={task.priority} reminder={isReminder(task)} size={22} className={css.check}
                label={`Complete ${plainText(task.title)}`} onChange={() => toggleComplete([task])}
              />
            )}
            <div className={css.texts}>
              <TextField
                field={title} task={task} name="title" label={person ? 'Name' : 'Task name'} limit={TITLE_LIMIT}
                className={cx(css.title, task.completedAt !== null && css.finished)}
              />
              <TextField task={task} name="description" label={person ? 'About' : 'Description'} limit={DESCRIPTION_LIMIT} className={css.description} />
            </div>
          </div>
          <div className={css.subtasks}>
            {person ? <h3>Next time</h3> : nodes.length > 0 && <h3>Subtasks <span>{done}/{nodes.length}</span></h3>}
            <TaskList
              groups={[{ key: 'none', section: null, nodes }]}
              options={{
                label: person ? 'Next time' : 'Subtasks', drag: 'tree', parentId: task.id, addLabel: person ? 'Add next step' : 'Add subtask',
                addTo: () => (task.completedAt === null ? { projectId, sectionId, parentId: task.id } : null),
              }}
            />
          </div>
          {/* Also for someone who was moved out of a section for people. */}
          {(person || contactsOf(state, task.id).length > 0) && <Timeline key={task.id} person={task} />}
        </div>
        <Fields task={task} person={person} project={project?.name ?? ''} icon={project && <ProjectIcon project={project} size={16} />} section={section} />
      </div>
    </>
  );
}

// ---------- Title and description ----------

interface TextFieldProps {
  field?: RefObject<HTMLTextAreaElement | null>;
  task: Task;
  name: 'title' | 'description';
  label: string;
  limit: number;
  className?: string;
}

/** What is recognized in the title of an open task, besides !!1 to !!4. */
const IN_TITLE: readonly QuickAddTokenKind[] = ['due', 'deadline'];

/**
 * Text that turns into a field where it is clicked. Leaving it in any way saves, only Escape takes
 * the changes back, after a question for the longer description. A new task from sync replaces the text unless it is being edited.
 * Dates typed into the title become the date of the task, or its deadline if it has one. A click on one leaves it as text.
 */
function TextField({ field, task, name, label, limit, className }: TextFieldProps): ReactNode {
  const own = useRef<HTMLTextAreaElement>(null);
  const ref = field ?? own;
  const saved = task[name];
  const [draft, setDraft] = useState<string | null>(null);
  /** The title as Quick Add reads it, now and when editing began: words that were there already mean nothing. */
  const [title, setTitle] = useState<{ first: Draft; draft: Draft } | null>(null);
  /** The text when editing began. Without a change there is nothing to save over a newer text from another device. */
  const before = useRef(saved);
  const asking = useRef(false);
  const latest = useRef({ id: task.id, draft, title });
  useEffect(() => {
    latest.current = { id: task.id, draft, title };
  });

  const [save] = useState(() => (): void => {
    const { id, draft: text, title: typing } = latest.current;
    latest.current.draft = null;
    setDraft(null);
    setTitle(null);
    if (text === null || text === before.current) return;
    const state = client.getState();
    const read = typing && resolve(typing.draft, state, readNow(), IN_TITLE);
    // A date alone is the title, as a task needs one.
    const dated = read !== null && read.tokens.length > 0 && read.title !== '';
    const typed = dated ? read.title : name === 'title' ? text.replaceAll(/\s*\n\s*/g, ' ').trim() : text.trimEnd();
    // Only a mark typed just now counts, not one that was already part of the title.
    const mark = name === 'title' && !takePriorityMark(before.current) ? takePriorityMark(typed) : null;
    const value = mark?.title ?? typed;
    const now = state.tasks.get(id);
    const fields: TaskFields = {};
    if (dated) {
      for (const command of editCommands(typing!.draft, typing!.first, id, state, readNow(), newId, IN_TITLE)) {
        if (command.type !== 'task.update') continue;
        const { due, deadline, alerts } = command.fields;
        Object.assign(fields, { ...(due !== undefined && { due }), ...(deadline !== undefined && { deadline }), ...(alerts && { alerts }) });
      }
    }
    const said = fields.deadline ? `Deadline set to ${deadlineText(fields.deadline, readNow().date)}`
      : fields.due ? `Date set to ${dueText(fields.due, readNow().date)}` : undefined;
    if (now?.[name] !== value && (name !== 'title' || value !== '')) fields[name] = value;
    if (mark && now?.priority !== mark.priority) fields.priority = mark.priority;
    if (Object.keys(fields).length > 0) act({ type: 'task.update', id, fields }, said);
  });
  // Closing the dialog or the window does not always take the focus away first.
  useEffect(() => {
    window.addEventListener('pagehide', save);
    return () => {
      window.removeEventListener('pagehide', save);
      save();
    };
  }, [save]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing) return;
    const done = event.key === 'Enter' && (name === 'title' || event.ctrlKey || event.metaKey);
    if (event.key !== 'Escape' && !done) return;
    event.preventDefault();
    const element = event.currentTarget;
    const finish = (): void => {
      if (!done) latest.current.draft = null;
      save();
      element.closest<HTMLElement>('[role="dialog"]')?.focus();
    };
    if (done || name === 'title' || draft === null || draft.trimEnd() === before.current) return finish();
    asking.current = true;
    void confirmDiscard().then((discard) => {
      asking.current = false;
      if (discard) finish();
      else element.focus();
    });
  };

  const text = draft ?? saved;
  const now = useNow();
  const tokens = title ? resolve(title.draft, client.getState(), now, IN_TITLE).tokens : [];
  return (
    <div className={cx(css.field, className)} data-editing={draft !== null || undefined}>
      {/* Gives the field its height, and shows the formatted text while it is not being edited. */}
      <div className={css.shown} data-empty={text === '' || undefined} aria-hidden="true">
        {draft === null && saved !== '' ? <InlineMarkdown text={saved} /> : tokens.length > 0 ? <Marked text={text} tokens={tokens} /> : text || label}{'\u200b'}
      </div>
      <textarea
        ref={ref} aria-label={label} placeholder={label} rows={1} maxLength={limit} value={text}
        onFocus={() => {
          if (draft !== null) return;
          before.current = saved;
          setDraft(saved);
          if (name !== 'title') return;
          const first = draftOf(task, client.getState(), now);
          setTitle({ first, draft: first });
        }}
        onBlur={() => { if (!asking.current) save(); }} onKeyDown={onKeyDown}
        onChange={(event) => {
          const { value, selectionEnd } = event.target;
          setDraft(value);
          setTitle((t) => t && { ...t, draft: editText(t.draft, value, selectionEnd) });
        }}
        onClick={(event) => {
          const { selectionStart, selectionEnd } = event.currentTarget;
          const token = selectionStart === selectionEnd ? tokenAt(event, tokens) : undefined;
          if (token) setTitle((t) => t && { ...t, draft: ignore(t.draft, token) });
        }}
      />
    </div>
  );
}

// ---------- Right column ----------

function Fields({ task, person, project, icon, section }: { task: Task; person: boolean; project: string; icon: ReactNode; section: Section | undefined }): ReactNode {
  const now = useNow();
  const today = now.date;
  const { due, deadline } = task;
  const asDeadline = isDeadline(task);
  return (
    <div className={css.right}>
      {person && <PersonFields person={task} />}
      <Field label="Project" icon={icon} value={section ? `${project} / ${section.name}` : project} onOpen={(at) => pickPlace(at, [task])} />
      {/* What people have no use for shows only when it was set before. */}
      {!isReminder(task) && (due || (!person && !asDeadline)) && <Field
        label="Date" icon={due?.recurring ? <Repeat size={16} /> : <Calendar size={16} />} value={due && dueText(due, today)} hint={due?.recurring ? ruleText(due) : undefined}
        color={due ? `var(--date-${dateTone(due.date, today)})` : undefined}
        onOpen={(at) => pickDue(at, [task])} onClear={() => setDue([task], null)}
      />}
      {(deadline !== null || isReminder(task)) && <Field
        label="Deadline" icon={<Target size={16} />} value={deadline && deadlineText(deadline, today)}
        color={deadline === null ? undefined : deadlinePassed(deadline, now) ? 'var(--date-overdue)' : 'var(--date-deadline)'}
        onOpen={(at) => pickDeadline(at, [task])} onClear={() => setDeadline([task], null)}
      />}
      {!isReminder(task) && (!person || asDeadline) && (
        <button type="button" role="switch" aria-checked={asDeadline} disabled={due?.recurring} className={cx(css.switch, css.item)} onClick={(e) => toggleDeadline(e.currentTarget, [task])}>
          <Target size={16} />
          <span>Deadline<small>{due?.recurring ? 'A repeating task cannot be a deadline' : asDeadline ? 'The date is when it must be done' : 'Make the date a deadline'}</small></span>
          <i aria-hidden="true" />
        </button>
      )}
      <Field
        label="Priority" icon={<PriorityFlag priority={task.priority} size={16} />} value={`P${task.priority}`}
        onOpen={(anchor) => openMenu({ anchor, label: 'Priority', items: priorityMenu([task]) })}
      />
      {(!person || task.alerts.length > 0) && <Field
        label="Alerts" icon={<AlarmClock size={16} />}
        value={task.alerts.length === 0 ? null : task.alerts.map((a) => alertLabel(a, { date: today, time: '00:00' })).join(', ')}
        onOpen={(at) => pickAlerts(at, task)}
      />}
      {REMINDERS && (!person || task.reminder) && <button type="button" role="switch" aria-checked={task.reminder} className={css.switch} onClick={() => setReminder([task], !task.reminder)}>
        <Pin size={16} />
        <span>Keep as reminder<small>Stays on Home until done, without a date</small></span>
        <i aria-hidden="true" />
      </button>}
    </div>
  );
}
