import { startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import { ChevronRight, Ellipsis, Plus } from 'lucide-react';
import { contactsOf, isPerson, lastContact, locate, personOf, reachOutDue } from '@todoer/core';
import type { Contact, Id, Section, State, Task, TaskGroup } from '@todoer/core';
import { client, useAppState, useToday } from '../data/index.ts';
import { contactText } from '../people/contact-text.ts';
import { QuickAdd } from '../quickadd/QuickAdd.tsx';
import { forget, keptUnder } from '../quickadd/kept.ts';
import type { QuickAddProps } from '../quickadd/QuickAdd.tsx';
import { adjust } from '../shell/actions.ts';
import { openQuickAdd } from '../shell/dialogs.ts';
import { getLocation, routeHash } from '../shell/router.ts';
import { cx, IconButton, openMenu, plainText, useIsPhone, useIsTouch } from '../ui/index.ts';
import type { MenuEntry } from '../ui/index.ts';
import { topLayerId, useLayerId } from '../ui/layers.tsx';
import { isDragging } from './drag-state.ts';
import { DragLayer } from './DragLayer.tsx';
import { FoldGroup } from './FoldAll.tsx';
import { flatPlace, focusRow, pruneSelection, registerList, setCurrent, setUnfolded, startFolding, useFolding, useIsLeader, useLeaving, useUnfolded } from './lists.ts';
import type { AddProps, ListHandle } from './lists.ts';
import { flatNodes, flatten, keepFolding, keepLeaving, treeEnd } from './rows.ts';
import type { GroupRows, Row } from './rows.ts';
import { SelectionToolbar } from './SelectionToolbar.tsx';
import { setCollapsed } from './task-actions.ts';
import { LogRow, TaskRow } from './TaskRow.tsx';
import { TaskShortcuts } from './TaskShortcuts.tsx';
import { useSwipe } from './swipe.ts';
import css from './TaskList.module.css';

export interface TaskListOptions {
  /** Name for screen readers, such as "Missed". */
  label: string;
  /** Project icon and name at the right of each row, for lists across projects. */
  showProject?: boolean;
  /**
   * What dragging a row means. "tree": order, section and parent change (project lists in manual
   * order), also between lists on the same screen. "reminders": only the order on Home. "home":
   * the same, but only among tasks of the same priority. Left out: rows cannot be dragged. Rows of all kinds can be dropped on projects in the sidebar.
   */
  drag?: 'tree' | 'reminders' | 'home';
  /** Where "Add task" at the end of a group puts the task. No function, or null, shows no such row. */
  addTo?: (group: TaskGroup | null) => Omit<QuickAddProps, 'onClose' | 'variant'> | null;
  /** Text of the row that adds a task. */
  addLabel?: string | ((group: TaskGroup) => string);
  /** Heading of a group. Left out: the section name; for grouped views the caller supplies the text. An empty text shows none. */
  groupTitle?: (group: TaskGroup) => string | null;
  /** Extra buttons in the hover area of each row, such as "Move to today" for missed tasks. With `setsDate` it stands in for the usual date button. */
  rowActions?: (task: Task) => { label: string; icon: ReactNode; setsDate?: boolean; onSelect: () => void }[];
  /** Tasks cannot be completed from this list: a dot stands in for the checkbox. */
  lookOnly?: boolean;
  /** Entries for the menu of a section heading; the list shows its "more" button when given. */
  sectionMenu?: (section: Section) => MenuEntry[];
  /** Each group gets a button that folds or unfolds all its subtasks. */
  foldAll?: boolean;
  /** Shown when there is no task at all. */
  empty?: ReactNode;
  /** The task whose subtasks the list shows; tasks dropped at the top level become its subtasks. */
  parentId?: Id;
  /** "cards" draws each task as a box with its subtasks in it, for board columns. */
  look?: 'rows' | 'cards';
}

/** Either groups from core's tasksInProject, with sections and subtasks, or tasks from anywhere, whose subtasks are folded at first. */
export type TaskListProps = { options: TaskListOptions } & (
  | { groups: readonly TaskGroup[]; tasks?: undefined }
  | { tasks: readonly Task[]; groups?: undefined }
);

/** An open inline editor. Several can be open, so starting another one never throws away text. */
interface Editor {
  key: string;
  group: string;
  at: 'start' | 'end' | { before: Id } | { instead: Id };
  depth: number;
  props: AddProps;
  /** The row it was opened from, which gets the focus back. */
  from?: Id;
  /** Opened again with the text it was left with. */
  kept?: boolean;
}

/** Rows drawn at once; the rest follows right after, without blocking the screen change. */
const FIRST_ROWS = 60;
const NO_CONTACTS: readonly Contact[] = [];
/** Longer lists let the browser skip drawing what is out of sight. */
const LONG = 100;

export function TaskList({ groups, tasks, options }: TaskListProps): ReactNode {
  const state = useAppState();
  const today = useToday();
  const phone = useIsPhone();
  const touch = useIsTouch();
  const layer = useLayerId();
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  // Lists made of groups share a screen by group, so the list and the board find each other's editors.
  const [place] = useState(() => (options.parentId !== undefined ? `${UNDER_TASK}${options.parentId} `
    : groups ? `${routeHash(getLocation().route ?? { name: 'home' })} ` : flatPlace(options.label)));
  const [editors, setEditors] = useState<readonly Editor[]>(() => (phone ? [] : keptEditors(place, groups)));
  const cards = options.look === 'cards';

  const unfolded = useUnfolded();
  const flat = groups === undefined;
  // Most data has no such section; then no row has to look for its place.
  const people = useMemo(() => [...state.sections.values()].some((s) => s.people && !s.deleted), [state.sections]);
  /** The past contacts to show below a person. */
  const logOf = (task: Task): readonly Contact[] => (people && isPerson(state, task) ? contactsOf(state, task.id) : NO_CONTACTS);
  const isFolded = (task: Task): boolean => (flat ? !unfolded.has(place + task.id) : task.collapsed);
  const shown = useMemo((): readonly TaskGroup[] => (
    groups ?? [{ key: 'none', section: null, nodes: flatNodes(state, tasks!, isFolded) }]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ), [groups, tasks, state.tasks, unfolded]);
  const titled = (group: TaskGroup): string => options.groupTitle?.(group) ?? group.section?.name ?? '';
  // Without a heading nothing could unfold the group again, as in a board column.
  const isOpen = (group: TaskGroup): boolean => titled(group) === '' || (group.section ? !group.section.collapsed : !folded.has(group.key));
  const openKeys = shown.filter(isOpen).map((g) => g.key).join(' ');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rows = useMemo(() => flatten(shown, isOpen, isFolded, (task) => logOf(task).length > 0), [shown, openKeys, people, state.contacts]);

  const leaving = useLeaving();
  const folding = useFolding();
  const lastDrawn = useRef<readonly GroupRows[]>(rows);
  const drawn = keepFolding(lastDrawn.current, keepLeaving(lastDrawn.current, rows, leaving), folding);

  const close = (key: string): void => setEditors((old) => old.filter((e) => e.key !== key));
  const open = (editor: Editor): void => {
    if (phone) {
      openQuickAdd(editor.props);
      return;
    }
    const there = list.element?.querySelector(`[data-editor="${CSS.escape(editor.key)}"]`);
    if (there) focusIn(there);
    else setEditors((old) => [...old.filter((e) => e.key !== editor.key), editor]);
  };

  const add = (group: GroupRows, edge: 'top' | 'bottom'): boolean => {
    const props = options.addTo?.(group.group);
    if (!props) return false;
    const first = group.rows.find((r) => r.depth === 0 && r.task.completedAt === null);
    const position = edge === 'bottom' || options.drag !== 'tree' ? props.position : first ? { before: first.id } : 'top';
    open({ key: `${edge} ${group.key}`, group: group.key, at: edge === 'bottom' ? 'end' : first ? { before: first.id } : 'start', depth: 0, props: { ...props, position } });
    return true;
  };

  const [list] = useState<ListHandle>(() => ({
    element: null, layer, options, groups: rows, edit: () => {}, fold: () => {}, addNextTo: () => {}, addTo: () => false,
  }));
  useLayoutEffect(() => {
    lastDrawn.current = drawn;
    list.options = options;
    list.groups = rows;
    list.edit = (id) => {
      const group = rows.find((g) => g.rows.some((r) => r.id === id));
      const row = group?.rows.find((r) => r.id === id);
      if (group && row) open({ key: `edit ${id}`, group: group.key, at: { instead: id }, depth: row.depth, props: { taskId: id }, from: id });
    };
    list.fold = (task, fold) => {
      if (!flat) return setCollapsed([task], fold);
      startFolding([task.id], fold ? 'out' : 'in');
      setUnfolded([place + task.id], !fold);
    };
    list.addNextTo = (id, side) => {
      const group = rows.find((g) => g.rows.some((r) => r.id === id));
      if (!group) return;
      const index = group.rows.findIndex((r) => r.id === id);
      // What makes a task belong in this list, such as a date, is not meant for the subtasks of one.
      const start = flat && group.rows[index]!.depth > 0 ? {} : options.addTo?.(group.group) ?? {};
      open(nextTo(client.getState(), group, index, side, start));
    };
    list.addTo = (edge, near) => {
      const able = rows.filter((g) => g.open);
      const nearby = able.filter((g) => g.rows.some((r) => r.id === near));
      return [...nearby, ...able].some((g) => add(g, edge));
    };
  });
  useEffect(() => registerList(list), [list]);
  useEffect(pruneSelection, [rows]);

  const total = drawn.reduce((n, g) => n + g.rows.length, 0);
  const [limit, setLimit] = useState(FIRST_ROWS);
  useEffect(() => startTransition(() => setLimit(Infinity)), []);

  const leader = useIsLeader(list);
  // Cards are dragged over sideways to scroll the board.
  useSwipe(list, touch && !cards);

  const onPointerMove = (event: PointerEvent): void => {
    if (event.pointerType !== 'mouse' || !pointerMoved(event) || isDragging()) return;
    const row = (event.target as Element).closest<HTMLElement>('[data-task-id]');
    if (row && list.element?.contains(row) && !row.dataset.leaving) setCurrent(list, row.dataset.taskId!);
  };
  const onPointerLeave = (event: PointerEvent): void => {
    if (event.pointerType !== 'mouse' || topLayerId() !== list.layer) return;
    const focused = document.activeElement?.closest<HTMLElement>('[data-task-id]');
    setCurrent(list, focused && list.element?.contains(focused) ? focused.dataset.taskId! : null);
  };

  const personProps = ({ task, depth }: Row): { contactLine?: string; reachOut?: boolean; contacts?: number; personName?: string } => {
    if (!people) return {};
    if (isPerson(state, task)) return { contactLine: contactText(lastContact(state, task.id), today), reachOut: reachOutDue(state, task, today), contacts: logOf(task).length };
    const person = options.showProject && depth === 0 ? personOf(state, task) : null;
    return person ? { personName: plainText(person.title) } : {};
  };

  const draw = (row: Row): ReactNode => (
    <TaskRow
      key={row.id} list={list} task={row.task} depth={row.depth} hasChildren={row.hasChildren} folded={row.folded} done={row.done} total={row.total}
      leaving={row.leaving} entering={row.entering} cards={cards} today={today} draggable={options.drag === 'tree' || (options.drag !== undefined && row.depth === 0)} touch={touch}
      own={!flat || row.depth === 0 || tasks!.includes(row.task)}
      {...personProps(row)}
      project={options.showProject && row.depth === 0 ? state.projects.get(locate(state, row.task).projectId) : undefined}
    />
  );
  const drawLog = (row: Row): ReactNode => {
    const contacts = row.leaving ? NO_CONTACTS : logOf(row.task);
    const way = folding.get(row.id);
    if (contacts.length === 0 || (row.folded && way !== 'out')) return null;
    return <LogRow key={`log ${row.id}`} list={list} person={row.task} contacts={contacts} depth={row.depth} way={way} today={today} />;
  };
  const drawEditor = (editor: Editor, group: TaskGroup): ReactNode => (
    <InlineEditor
      key={editor.key} editor={editor} id={place + editor.key} due={editor.group === group.key && !(flat && editor.depth > 0) ? options.addTo?.(group)?.due : editor.props.due}
      onClose={() => {
        const { from } = editor;
        close(editor.key);
        if (from !== undefined) setTimeout(() => { if (nothingFocused()) focusRow(list, from); });
      }}
    />
  );

  let budget = limit;
  const content = drawn.map((group, index) => {
    const title = titled(group.group);
    const { section } = group.group;
    const mine = editors.filter((e) => e.group === group.key || (index === 0 && !drawn.some((g) => g.key === e.group)));
    const visible = group.rows.slice(0, budget);
    budget -= visible.length;
    // On phones the round button adds tasks; it cannot be reached from the task dialog.
    const addable = group.open && (!phone || layer !== 0) && !mine.some((e) => e.at === 'end') && options.addTo?.(group.group);
    const toggle = (): void => {
      if (section) adjust({ type: 'section.update', id: section.id, fields: { collapsed: group.open } });
      else setFolded((old) => new Set(old.has(group.key) ? [...old].filter((k) => k !== group.key) : [...old, group.key]));
    };
    const items = withEditors(visible, mine, draw, drawLog, (editor) => drawEditor(editor, group.group));
    return (
      <section key={group.key} aria-label={title || undefined} className={cx(css.group, title !== '' && css.titled)} data-group={group.key}>
        {title !== '' && (
          <div className={css.head} data-group-head={group.key}>
            <button type="button" className={cx(css.fold, group.open && css.unfolded)} aria-expanded={group.open} aria-label={`Tasks in ${title}`} onClick={toggle}>
              <ChevronRight size={18} />
            </button>
            <h2>{title}</h2>
            {group.count > 0 && <span className={css.count}><span className="visually-hidden">Open tasks: </span>{group.count}</span>}
            {options.foldAll && group.open && <FoldGroup group={group.group} />}
            {section && options.sectionMenu && (
              <IconButton
                label={`Menu for ${title}`} className={css.more} aria-haspopup="menu"
                onClick={(e) => openMenu({ anchor: e.currentTarget, align: 'end', label: `Menu for ${title}`, items: options.sectionMenu!(section) })}
              >
                <Ellipsis size={18} />
              </IconButton>
            )}
          </div>
        )}
        {title === '' && options.foldAll && <div className={css.foldAll}><FoldGroup group={group.group} text /></div>}
        {items.length > 0 && <ul>{items}</ul>}
        {addable && (
          <button type="button" className={css.add} onClick={() => add(group, 'bottom')}>
            <Plus size={18} />{(typeof options.addLabel === 'function' ? options.addLabel(group.group) : options.addLabel) ?? 'Add task'}
          </button>
        )}
      </section>
    );
  });

  const surface = (
    <div
      ref={(element) => { list.element = element; }} role="group" aria-label={options.label}
      className={cx(css.list, cards && css.cards, total > LONG && css.long)} onPointerMove={onPointerMove} onPointerLeave={onPointerLeave}
    >
      {content}
    </div>
  );
  return (
    <>
      <DragLayer list={list} disabled={options.drag === undefined}>{surface}</DragLayer>
      {total === 0 && editors.length === 0 && options.empty}
      {leader && <TaskShortcuts layer={layer} />}
      {leader && layer === 0 && <SelectionToolbar />}
    </>
  );
}

/** The editor for "Add above" and "Add below". It stays below the tasks added with it, so they appear in the order they are typed. */
function nextTo(state: State, group: GroupRows, index: number, side: 'above' | 'below', start: AddProps): Editor {
  const row = group.rows[index]!;
  const next = group.rows[treeEnd(group.rows, index)];
  const place = side === 'above' ? { before: row.id } : { after: row.id };
  return {
    key: `${side} ${row.id}`, group: group.key, depth: row.depth, from: row.id,
    at: side === 'above' ? { before: row.id } : next ? { before: next.id } : 'end',
    props: { ...start, ...locate(state, row.task), position: place },
  };
}

/** Puts the open editors between the rows. One whose neighbour is gone moves to the end, so its text is not lost. */
function withEditors(
  rows: readonly Row[], editors: readonly Editor[], draw: (row: Row) => ReactNode, drawLog: (row: Row) => ReactNode, drawEditor: (editor: Editor) => ReactNode,
): ReactNode[] {
  // The contacts of a person come after the last next step.
  const logs = new Map<number, ReactNode>();
  rows.forEach((row, i) => {
    const log = drawLog(row);
    if (log !== null) logs.set(treeEnd(rows, i) - 1, log);
  });
  if (editors.length === 0) return logs.size === 0 ? rows.map(draw) : rows.flatMap((row, i) => (logs.has(i) ? [draw(row), logs.get(i)] : [draw(row)]));
  const left = new Set(editors);
  const take = (test: (at: Editor['at'], depth: number) => boolean): ReactNode[] => [...left].filter((e) => test(e.at, e.depth)).map((editor) => {
    left.delete(editor);
    return drawEditor(editor);
  });
  const out = take((at) => at === 'start');
  for (const [i, row] of rows.entries()) {
    out.push(...take((at) => typeof at === 'object' && 'before' in at && at.before === row.id));
    const instead = take((at) => typeof at === 'object' && 'instead' in at && at.instead === row.id);
    out.push(...(instead.length > 0 ? instead : [draw(row)]));
    if (!logs.has(i)) continue;
    // One for another next step belongs above them.
    const next = rows[i + 1]?.id;
    out.push(...take((at, depth) => depth > 0 && (next === undefined ? at === 'end' : typeof at === 'object' && 'before' in at && at.before === next)), logs.get(i));
  }
  return [...out, ...take(() => true)];
}

const UNDER_TASK = 'task ';

/** Forgets what is being typed below a task, once the person agreed to discard it. */
export const forgetSubtasks = (taskId: Id): void => forget(`${UNDER_TASK}${taskId} `, true);

/** Editors that were left with text in them, in the groups of this list. */
function keptEditors(place: string, groups: readonly TaskGroup[] | undefined): Editor[] {
  return (keptUnder(place) as Editor[]).filter((e) => !groups || groups.some((g) => g.key === e.group)).map((e) => ({ ...e, kept: true }));
}

function InlineEditor({ editor, id, due, onClose }: {
  editor: Editor; id: string; due: AddProps['due']; onClose: () => void;
}): ReactNode {
  const holder = useRef<HTMLLIElement>(null);
  useEffect(() => {
    // One that was left earlier does not catch the shortcuts typed on coming back.
    if (!editor.kept) focusIn(holder.current!);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <li ref={holder} className={css.editor} data-editor={editor.key} style={{ '--depth': editor.depth }}>
      <QuickAdd {...editor.props} due={due} variant="inline" keepAs={{ id, editor }} onClose={onClose} />
    </li>
  );
}

function focusIn(element: Element): void {
  if (!element.contains(document.activeElement)) element.querySelector<HTMLElement>('[data-autofocus], input, textarea')?.focus();
}

const nothingFocused = (): boolean => document.activeElement === null || document.activeElement === document.body;

let lastPointer = '';
/** Scrolling and new rows under a resting mouse also cause pointer events, which must not change the current task. */
function pointerMoved({ screenX, screenY }: PointerEvent): boolean {
  const at = `${screenX} ${screenY}`;
  if (at === lastPointer) return false;
  lastPointer = at;
  return true;
}
