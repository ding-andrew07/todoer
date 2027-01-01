import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { formatDue, quickAddCompletions } from '@todoer/core';
import type { Alert, Due, Id, Position, Priority } from '@todoer/core';
import { AlarmClock, ArrowUp, Calendar, Check, Flag, Pin, Plus, Repeat, Target, X } from 'lucide-react';
import { client, INBOX_NAME, newId, useAppState, useNow } from '../data/index.ts';
import { DESCRIPTION_LIMIT } from '../data/limits.ts';
import { REMINDERS } from '../features.ts';
import { act } from '../shell/actions.ts';
import { confirm, openDatePicker } from '../shell/dialogs.ts';
import { cx, Dialog, IconButton, openMenu, Popover, ProjectIcon, showToast, tip, useClickAway } from '../ui/index.ts';
import type { MenuEntry } from '../ui/index.ts';
import { addCommand, addLineCommands, choose, clear, cut, draftOf, editCommands, editText, ignore, isForPerson, newDraft, removeAlert, resolve, setAsDeadline } from './draft.ts';
import type { Draft, Part } from './draft.ts';
import { SectionMark } from './MovePicker.tsx';
import { forget, getKept, keep } from './kept.ts';
import { listKeys, optionId, OptionList } from './OptionList.tsx';
import { openAlertsPicker, openMovePicker, openPriorityPicker, PriorityFlag } from './pickers.tsx';
import { TitleField, typeText, useFieldValue } from './TitleField.tsx';
import { alertLabel, dateTone, dayOf, dueOn, ruleText, timeOf } from './when.ts';
import css from './QuickAdd.module.css';

export interface QuickAddProps {
  /**
   * "dialog" (default) opens near the top of the page. "inline" is drawn in place, inside a list or
   * board column, and stays open after adding so several tasks can be typed.
   */
  variant?: 'dialog' | 'inline';
  /** Edits this task instead of adding one. The fields below are then ignored. */
  taskId?: Id;
  /** Where the task goes unless the text says otherwise. Default: the Inbox. */
  projectId?: Id;
  sectionId?: Id | null;
  parentId?: Id | null;
  /** Default: the bottom. */
  position?: Position;
  /** Values set from the start, shown as chips. */
  title?: string;
  due?: Due | null;
  priority?: Priority;
  reminder?: boolean;
  /** Unfinished text is kept under this id (kept.ts), with what is needed to open the editor again. */
  keepAs?: { id: string; editor: unknown };
  /** Called when done or dismissed. The component itself asks before throwing away text. */
  onClose: () => void;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export function QuickAdd({ variant = 'dialog', taskId, keepAs, onClose, ...start }: QuickAddProps): ReactNode {
  const state = useAppState();
  const now = useNow();
  const listId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLFormElement>(null);

  const fresh = (): Draft => {
    const data = client.getState();
    const task = taskId === undefined ? undefined : data.tasks.get(taskId);
    return task ? draftOf(task, data, now) : newDraft(start, data);
  };
  const [kept] = useState(() => (keepAs ? getKept(keepAs.id) : undefined));
  const [first, setFirst] = useState(() => kept?.first ?? fresh());
  const [draft, setDraft] = useState(kept?.draft ?? first);
  const [position, setPosition] = useState(kept ? kept.position : start.position);
  const notes = useRef<HTMLTextAreaElement>(null);
  useFieldValue(notes, draft.description);
  const editing = taskId !== undefined;
  // In "Due today", the date to start with changes at midnight, also for an editor that is already open.
  const startDue = start.due ?? null;
  if (!editing && !same(first.due.value, startDue)) {
    const due = { value: startDue, chosen: false };
    if (!draft.due.chosen && same(draft.due.value, first.due.value)) setDraft({ ...draft, due });
    setFirst({ ...first, due });
  }
  const task = useMemo(() => resolve(draft, state, now), [draft, state, now]);
  const canSave = task.title !== '';
  const person = isForPerson(draft, state);
  const noun = person ? 'person' : 'task';

  const isUnsaved = (): boolean => {
    const changed = draft.text.trim() !== first.text.trim() || draft.description.trim() !== first.description.trim();
    return editing ? changed || editCommands(draft, first, taskId, state, now, newId).length > 0
      : changed && (draft.text + draft.description).trim() !== '';
  };
  useEffect(() => {
    if (!keepAs) return;
    if (isUnsaved()) keep(keepAs.id, { first, draft, position, editor: keepAs.editor });
    else forget(keepAs.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first, draft, position]);
  const close = (): void => {
    if (keepAs) forget(keepAs.id);
    onClose();
  };

  useEffect(() => {
    if (variant === 'inline') form.current?.scrollIntoView({ block: 'nearest' });
  }, [variant]);

  // ---------- The # and / popup ----------

  const [caret, setCaret] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [marker, setMarker] = useState<HTMLElement | null>(null);
  const [active, setActive] = useState(0);
  const popup = useMemo(() => {
    if (caret === null) return null;
    const found = quickAddCompletions(draft.text, caret, [...state.projects.values()], [...state.sections.values()], {
      projectId: task.place.projectId, ignored: draft.ignored,
    });
    if (!found) return null;
    const isExact = (name: string): boolean => name.trim().toLowerCase() === found.query.toLowerCase();
    const items = [...found.items.filter((i) => isExact(i.name)), ...found.items.filter((i) => !isExact(i.name))];
    // Typed out in full, so there is nothing left to choose and Enter saves.
    return items.length === 1 && isExact(items[0]!.name) && !draft.place.chosen ? null : { ...found, items };
  }, [draft.text, draft.ignored, draft.place.chosen, caret, state, task.place.projectId]);
  if (dismissed !== null && popup?.start !== dismissed) setDismissed(null);
  const [query, setQuery] = useState(popup?.query);
  if (query !== popup?.query) {
    setQuery(popup?.query);
    setActive(0);
  }
  const shown = popup && popup.start !== dismissed ? popup : null;

  const pickItem = (index: number): void => {
    const { kind, start: from, end, items } = shown!;
    const item = items[index]!;
    const sigil = kind === 'project' ? '#' : '/';
    const rest = draft.text.slice(end);
    const name = `${sigil}${item.name.trim()}${/^\s/.test(rest) ? '' : ' '}`;
    const text = draft.text.slice(0, from) + name + rest;
    const typed = resolve(editText(draft, text, from + name.length), state, now);
    const reads = typed.tokens.some((t) => t.kind === kind && t.start === from)
      && (kind === 'project' ? typed.place.projectId : typed.place.sectionId) === item.id;
    if (reads) {
      typeText(field.current!, from, end, name);
      setDismissed(from);
      return;
    }
    // The words alone do not lead there: two projects share the name, or a chip has the say.
    const place = kind === 'project'
      ? { projectId: item.id, sectionId: null, parentId: null }
      : { projectId: state.sections.get(item.id)!.projectId, sectionId: item.id, parentId: null };
    setDraft((d) => choose(cut(d, [{ start: from, end }]), 'place', place, state, now));
  };

  const onFieldKey = (event: KeyboardEvent): void => {
    if (!shown) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      setDismissed(shown.start);
    } else if (event.key === 'Tab' && !event.shiftKey) {
      event.preventDefault();
      pickItem(active);
    } else listKeys(event, shown.items.length, active, setActive, pickItem);
  };

  // ---------- Saving and closing ----------

  const save = (): void => {
    if (!canSave) return;
    if (editing) {
      const live = state.tasks.get(taskId);
      if (!live || live.deleted) {
        showToast({ message: 'This task was deleted meanwhile', key: 'quick-add' });
        return;
      }
      const commands = editCommands(draft, first, taskId, state, now, newId);
      if (commands.length > 0) act({ type: 'batch', commands }, commands.some((c) => c.type === 'task.move') ? `Task moved to ${placeName}` : undefined);
      close();
      return;
    }
    add([addCommand(draft, state, now, { id: newId(), position, newId })]);
  };

  /** Runs what was made here, and closes or gets ready for the next one. */
  const add = (commands: ReturnType<typeof addLineCommands>): void => {
    const { projectId, sectionId } = resolve(first, state, now).place;
    const here = commands.filter((c) => c.projectId === projectId && (c.sectionId ?? null) === sectionId);
    const [{ projectId: toProject, sectionId: toSection }] = commands as [(typeof commands)[0]];
    const together = commands.every((c) => c.projectId === toProject && c.sectionId === toSection);
    const count = commands.length;
    const what = `${count === 1 ? '' : `${count} `}${count === 1 ? noun : person ? 'people' : 'tasks'} added`;
    const message = `${what[0]!.toUpperCase()}${what.slice(1)}${together ? ` to ${nameOf(toProject!, toSection ?? null)}` : ''}`;
    // Before the task appears: that may give this editor a new place, where it would start with the kept text again.
    if (keepAs) forget(keepAs.id);
    // In a list the new row itself is the answer.
    act(count === 1 ? commands[0]! : { type: 'batch', commands }, variant === 'dialog' || here.length < count ? message : undefined);
    if (variant === 'dialog') {
      close();
      return;
    }
    // The next one goes below this one, not above it.
    const last = here.at(-1);
    if (last && (position === 'top' || (typeof position === 'object' && 'after' in position))) setPosition({ after: last.id! });
    const next = newDraft({ ...start, title: '' }, state);
    setFirst(next);
    setDraft(next);
    field.current?.focus();
  };

  const addLines = async (lines: string[], join: () => void): Promise<void> => {
    const what = `${lines.length} ${person ? 'people' : 'tasks'}`;
    const yes = await confirm({
      title: `Add ${what}?`, body: `You pasted ${lines.length} lines. Each can become a ${noun} of its own.`,
      confirmLabel: `Add ${what}`, cancelLabel: `As one ${noun}`,
    });
    if (yes) add(addLineCommands(draft, lines, client.getState(), now, { position, newId }));
    else join();
  };

  const asking = useRef(false);
  const requestClose = async (): Promise<void> => {
    if (asking.current) return;
    if (isUnsaved()) {
      asking.current = true;
      const yes = await confirm({ title: 'Discard unsaved changes?', body: 'What you typed will be lost.', confirmLabel: 'Discard', danger: true });
      asking.current = false;
      if (!yes) {
        field.current?.focus();
        return;
      }
    }
    close();
  };

  useClickAway(form, () => { if (!isUnsaved()) close(); }, variant === 'inline' && !editing);

  const onFormKey = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      save();
    } else if (event.key === 'Escape' && variant === 'inline') {
      event.preventDefault();
      void requestClose();
    }
  };

  // ---------- Chips ----------

  /** Runs on the newest draft, because the alerts picker stays open over several changes. */
  const change = (edit: (draft: Draft) => Draft): void => setDraft(edit);
  const pick = <P extends Part>(part: P, value: Draft[P]['value']): void => {
    change((d) => choose(d, part, value, client.getState(), now));
    field.current?.focus();
  };
  const remove = (part: Part): void => {
    change((d) => clear(d, part, client.getState(), now));
    field.current?.focus();
  };

  const project = state.projects.get(task.place.projectId);
  const section = task.place.sectionId === null ? undefined : state.sections.get(task.place.sectionId);
  const nameOf = (projectId: Id, sectionId: Id | null): string => {
    const inSection = sectionId === null ? undefined : state.sections.get(sectionId);
    return `${state.projects.get(projectId)?.name ?? INBOX_NAME}${inSection ? ` / ${inSection.name}` : ''}`;
  };
  const placeName = nameOf(task.place.projectId, task.place.sectionId);
  const parent = task.place.parentId === null ? undefined : state.tasks.get(task.place.parentId);

  const pickPlace = (anchor: Element): void => void openMovePicker(anchor, {
    value: parent ? null : task.place, onPick: (place) => pick('place', { ...place, parentId: null }),
  });
  const pickDate = (anchor: Element): void => void openDatePicker(anchor, {
    kind: 'due', value: task.due, onPick: (due) => (due ? pick('due', due) : remove('due')),
  });
  const pickDeadline = (anchor: Element): void => void openDatePicker(anchor, {
    kind: 'deadline', value: task.deadline, onPick: (deadline) => (deadline ? pick('deadline', deadline) : remove('deadline')),
  });
  const pickPriority = (anchor: Element): void => openPriorityPicker(anchor, {
    value: task.priority, onPick: (p) => pick('priority', p),
  });
  const pickAlerts = (anchor: Element): void => void openAlertsPicker(anchor, {
    value: task.alerts.map((a): Alert => ('id' in a ? a : { ...a, id: newId() })), due: task.due, deadline: task.deadline,
    onChange: (alerts) => change((d) => choose(d, 'alerts', alerts, client.getState(), now)),
  });
  const openMore = (event: MouseEvent<HTMLElement>): void => {
    // The menu is gone by the time an entry opens its picker.
    const anchor = event.currentTarget;
    const items: MenuEntry[] = [
      ...(draft.reminder || person ? [] : [{ label: 'Date', icon: <Calendar size={18} />, onSelect: () => (task.asDeadline ? pickDeadline : pickDate)(anchor) }]),
      ...(draft.reminder && !person ? [{ label: 'Deadline', icon: <Target size={18} />, onSelect: () => pickDeadline(anchor) }] : []),
      { label: 'Priority', icon: <Flag size={18} />, onSelect: () => pickPriority(anchor) },
      ...(person ? [] : [{ label: 'Alerts', icon: <AlarmClock size={18} />, onSelect: () => pickAlerts(anchor) }]),
      { label: 'Move to', icon: project && <ProjectIcon project={project} />, onSelect: () => pickPlace(anchor) },
      ...(!REMINDERS || (person && !draft.reminder) ? [] : [{ kind: 'divider' as const }, {
        label: 'Keep as reminder', icon: <Pin size={18} />, checked: draft.reminder,
        onSelect: () => change((d) => ({ ...d, reminder: !d.reminder })),
      }]),
    ];
    openMenu({ anchor, items, label: 'More' });
  };

  const inInbox = project?.isInbox === true && !section;
  const content = (
    <form
      ref={form} className={cx(css.form, variant === 'inline' && css.inline)} aria-label={`${editing ? 'Edit' : 'Add'} ${noun}`}
      onSubmit={(e) => { e.preventDefault(); save(); }} onKeyDown={onFormKey}
    >
      <div className={css.texts}>
        <TitleField
          field={field} value={draft.text} tokens={task.tokens} marker={shown?.start ?? null} onMarker={setMarker}
          onEdit={(text, at) => { change((d) => editText(d, text, at)); setCaret(at); }}
          onCaret={setCaret} onToken={(token) => change((d) => ignore(d, token))}
          onLines={editing ? undefined : (lines, join) => void addLines(lines, join)}
          onSubmit={save} onKeyDown={onFieldKey} focus={variant === 'inline' && !kept}
          label={person ? 'Name' : undefined} listId={shown ? listId : undefined} activeId={shown ? optionId(listId, active) : undefined}
        />
        <div className={css.description}>
          <div aria-hidden="true">{draft.description}{'\u200b'}</div>
          <textarea
            aria-label={person ? 'About' : 'Description'} placeholder={person ? 'About' : 'Description'} rows={1} maxLength={DESCRIPTION_LIMIT} ref={notes} defaultValue=""
            onChange={(e) => { const { value } = e.target; change((d) => ({ ...d, description: value })); }}
          />
        </div>
      </div>
      {shown && marker && (
        <Popover key={shown.start} anchor={marker} modal={false} gap={6} width={260} label="Suggestions" onClose={() => setDismissed(shown.start)}>
          <OptionList
            id={listId} label={shown.kind === 'project' ? 'Projects' : 'Sections'} active={active} onActive={setActive} onPick={pickItem}
            options={shown.items.map(({ id, name }) => {
              const p = shown.kind === 'project' ? state.projects.get(id) : undefined;
              return {
                key: id, label: name, icon: p ? <ProjectIcon project={p} /> : <SectionMark />,
                hint: p?.parentId ? state.projects.get(p.parentId)?.name : undefined,
              };
            })}
          />
        </Popover>
      )}
      <div className={css.bar}>
        <div className={css.chips}>
          <IconButton label="More" aria-haspopup="menu" onClick={openMore}><Plus size={18} /></IconButton>
          <Chip
            name="project" title={parent ? `Subtask of ${parent.title}` : undefined} label={placeName}
            icon={project && <ProjectIcon project={project} size={16} />} onOpen={pickPlace}
            onRemove={inInbox || parent || editing ? undefined : () => remove('place')}
          />
          {!draft.reminder && (task.due || (!person && !task.asDeadline)) && (
            <Chip
              name="date" label={task.due ? formatDue(task.due, now) : null} title={task.due?.recurring ? ruleText(task.due) : undefined}
              tone={task.due ? `var(--date-${dateTone(task.due.date, now.date)})` : undefined}
              icon={task.due?.recurring ? <Repeat size={16} /> : <Calendar size={16} />} onOpen={pickDate} onRemove={() => remove('due')}
            />
          )}
          {(task.deadline || draft.reminder || (task.asDeadline && !person)) && (
            <Chip
              name="deadline" heading={draft.reminder ? undefined : 'Date'} label={task.deadline && formatDue(dueOn(dayOf(task.deadline), timeOf(task.deadline)), now)} tone="var(--date-deadline)" icon={<Target size={16} />}
              onOpen={pickDeadline} onRemove={() => remove('deadline')}
            />
          )}
          {!draft.reminder && (!person || task.asDeadline) && (
            <button
              type="button" role="switch" aria-checked={task.asDeadline} aria-label="Deadline" className={css.toggle} disabled={task.due?.recurring}
              {...tip(task.due?.recurring ? 'A repeating task cannot be a deadline' : task.asDeadline ? 'The date is a deadline' : 'Make the date a deadline')}
              onClick={() => { change((d) => setAsDeadline(d, !task.asDeadline, client.getState(), now)); field.current?.focus(); }}
            >
              <span>Deadline</span><i aria-hidden="true" />
            </button>
          )}
          <Chip
            name="priority" label={task.priority === 4 ? null : `P${task.priority}`} icon={<PriorityFlag priority={task.priority} size={16} />}
            onOpen={pickPriority} onRemove={() => remove('priority')}
          />
          {task.alerts.length === 0 ? !person && <Chip name="alert" label={null} icon={<AlarmClock size={16} />} onOpen={pickAlerts} /> : task.alerts.map((alert) => {
            const label = alertLabel(alert, now);
            return (
              <Chip
                key={label} name="alert" label={label} icon={<AlarmClock size={16} />} onOpen={pickAlerts}
                title={alert.type === 'relative' && !task.due?.date.includes('T') ? 'Needs a time to count from'
                  : alert.type === 'deadline' && !task.deadline ? 'Needs a deadline to count from' : undefined}
                onRemove={() => { change((d) => removeAlert(d, alert, client.getState(), now)); field.current?.focus(); }}
              />
            );
          })}
          {draft.reminder && (
            <Chip name="reminder" label="Reminder" icon={<Pin size={16} />} onRemove={() => change((d) => ({ ...d, reminder: false }))} />
          )}
        </div>
        <div className={css.buttons}>
          <IconButton label="Cancel" size={32} onClick={() => void requestClose()}><X size={20} /></IconButton>
          <button type="submit" className={css.submit} disabled={!canSave} aria-label={editing ? 'Save' : `Add ${noun}`} {...tip(editing ? 'Save' : `Add ${noun}`, 'Enter')}>
            {editing ? <Check size={20} /> : <ArrowUp size={20} />}
          </button>
        </div>
      </div>
    </form>
  );
  if (variant === 'inline') return content;
  return (
    <Dialog label={`${editing ? 'Edit' : 'Add'} ${noun}`} onClose={() => void requestClose()} width={580} top={100}>{content}</Dialog>
  );
}

interface ChipProps {
  /** What it sets, such as "date". */
  name: string;
  /** What it is called while not set. Default: the name. */
  heading?: string;
  /** null: not set, shown faintly under its name. */
  label: string | null;
  icon: ReactNode;
  tone?: string;
  title?: string;
  onOpen?: (anchor: Element) => void;
  onRemove?: () => void;
}

function Chip({ name, heading: unset, label, icon, tone, title, onOpen, onRemove }: ChipProps): ReactNode {
  const heading = name[0]!.toUpperCase() + name.slice(1);
  const content = <>{icon}<span>{label ?? unset ?? heading}</span></>;
  return (
    <span className={cx(css.chip, label === null && css.unset)} style={{ color: tone }} data-chip={name}>
      {onOpen ? (
        <button
          type="button" aria-haspopup="dialog" aria-label={label === null ? unset ?? heading : `${heading}: ${label}`}
          onClick={(e) => onOpen(e.currentTarget)} {...(title ? tip(title) : {})}
        >
          {content}
        </button>
      ) : <span className={css.plain}>{content}</span>}
      {label !== null && onRemove && (
        <button type="button" className={css.remove} aria-label={`Remove ${name}${name === 'alert' ? ` ${label}` : ''}`} onClick={onRemove}>
          <X size={14} />
        </button>
      )}
    </span>
  );
}
