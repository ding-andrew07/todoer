import { useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Columns2, Ellipsis, Plus, Rows2 } from 'lucide-react';
import { useDroppable } from '@dnd-kit/core';
import type { Command, Id, Project, Section, Task, TaskGroup, TaskNode, ViewOptions } from '@todoer/core';
import { client, useToday } from '../data/index.ts';
import { useSettings } from '../data/settings.ts';
import { isReminder } from '../features.ts';
import { dateOf, deadlineOn, kindFields, setDay } from '../quickadd/index.ts';
import { act } from '../shell/actions.ts';
import { openQuickAdd } from '../shell/dialogs.ts';
import { useShortcut } from '../shell/shortcuts.ts';
import { FoldGroup } from '../tasks/FoldAll.tsx';
import { listsIn } from '../tasks/lists.ts';
import { nestAt } from '../tasks/nest.ts';
import { live, moveTasksTo, sayUndated } from '../tasks/task-actions.ts';
import { openHeldMenu } from '../tasks/task-menu.tsx';
import { TaskList } from '../tasks/TaskList.tsx';
import { cx, IconButton, openContextMenu, openMenu, plainText, useIsPhone } from '../ui/index.ts';
import type { MenuEntry } from '../ui/index.ts';
import { columnsOf, dropSection, saveStacks, widthKey } from './board-stacks.ts';
import type { Side } from './board-stacks.ts';
import { NONE, NORMAL_WIDTH, setBoardWidth, setColumnWidth } from './board-widths.ts';
import { ColumnEdge } from './ColumnEdge.tsx';
import { DragArea } from './drag.tsx';
import type { Point } from './drag.tsx';
import { AddSection, placeSection, sectionMenu } from './sections.tsx';
import { addLabel, addTo, groupTitle, isFiltered } from './view-options.ts';
import css from './Board.module.css';

export interface BoardProps {
  project: Project;
  /** One column each, from core's tasksInProject. */
  groups: readonly TaskGroup[];
}

type Dragged = { type: 'task'; id: Id; label: string } | { type: 'section'; id: Id; label: string };

/** Where a drop would go: into a section, or for a dragged section, to one side of it. */
interface Mark {
  column: string;
  side?: Side;
  /** Where the line goes for above and below, from the top of the section. */
  line?: number;
}

const NO_STACKS = {};

export function Board({ project, groups }: BoardProps): ReactNode {
  const { id, view } = project;
  const board = useRef<HTMLDivElement>(null);
  const [mark, setMark] = useState<Mark | null>(null);
  const [adding, setAdding] = useState(false);
  const bySection = view.groupBy === 'none';
  const phone = useIsPhone();
  const { boardWidths, boardStacks } = useSettings();
  const today = useToday();
  const { all, own } = boardWidths[id] ?? NONE;
  // A phone shows one column at a time, which is long enough with one section.
  const stacks = (bySection && !phone && boardStacks[id]) || NO_STACKS;
  useShortcut('view.addSection', () => setAdding(true), { enabled: bySection });

  const element = (key: string): HTMLElement =>
    board.current!.querySelector<HTMLElement>(`[data-column="${CSS.escape(key)}"]`)!;

  const kept = isFiltered(view) ? groups.filter((g) => g.nodes.length > 0 || g.key === 'none') : groups;
  // Without tasks outside sections there is no column for them, unless the board would have no column at all.
  const shown = bySection && kept.length > 1 ? kept.filter((g) => g.nodes.length > 0 || g.key !== 'none') : kept;
  const columns = columnsOf(shown.map((g) => g.key), stacks);

  const place = (section: Id, over: string, side: Side): ReturnType<typeof dropSection> =>
    dropSection({ shown: shown.map((g) => g.key), all: groups.map((g) => g.key), stacks, item: section, over, side });
  const moveSection = (section: Id, over: string, side: Side): void => {
    const drop = place(section, over, side);
    if (!drop) return;
    if (!phone) saveStacks(id, drop.stacks, over);
    const command = placeSection(client.getState(), section, drop.before);
    if (command) act(command);
  };
  const menuOf = (section: Section): MenuEntry[] => {
    const at = columns.findIndex((keys) => keys.includes(section.id));
    const above = columns[at - 1]?.at(-1);
    const entries: MenuEntry[] = [];
    if (bySection && !phone && columns[at]?.[0] === section.id && above !== undefined) {
      entries.push({ label: 'Put below previous section', icon: <Rows2 size={16} />, onSelect: () => moveSection(section.id, above, 'below') });
    }
    if (bySection && (columns[at]?.length ?? 0) > 1) {
      entries.push({ label: 'Give its own column', icon: <Columns2 size={16} />, onSelect: () => moveSection(section.id, section.id, 'right') });
    }
    return entries.length > 0 ? [...entries, { kind: 'divider' }, ...sectionMenu(section)] : sectionMenu(section);
  };

  const sectionTarget = (over: string, at: Point): Mark & { side: Side } => (over.startsWith(GAP)
    ? { column: over.slice(GAP.length), side: 'right' }
    : { column: over, ...sideOf(element(over), at, !phone) });

  // Set on the element, as DragLayer does for boards in manual order.
  const card = useRef<HTMLElement | null>(null);
  const markCard = (next: HTMLElement | null): void => {
    if (card.current === next) return;
    card.current?.removeAttribute('data-task-over');
    next?.setAttribute('data-task-over', '');
    card.current = next;
  };

  const onMove = (item: Dragged, over: string | null, at: Point): void => {
    const into = over !== null && item.type === 'task' ? nestAt([item.id], at) : null;
    markCard(into?.element ?? null);
    if (into) return setMark(null);
    if (over !== null && item.type === 'section') {
      const target = sectionTarget(over, at);
      setMark(place(item.id, target.column, target.side) ? target : null);
    } else setMark(over !== null && !over.startsWith(GAP) && canDrop(view, over) ? { column: over } : null);
  };

  const onDrop = (item: Dragged, over: string, at: Point): void => {
    if (item.type === 'section') {
      const { column, side } = sectionTarget(over, at);
      return moveSection(item.id, column, side);
    }
    const into = nestAt([item.id], at);
    if (into) return void act(into.command);
    if (over.startsWith(GAP)) return;
    let command: Command | null = null;
    const task = client.getState().tasks.get(item.id);
    const from = groups.find((group) => holds(group.nodes, item.id));
    if (task && isReminder(task) && view.groupBy === 'date') {
      if (over !== 'none') sayUndated();
    } else if (task && !bySection) command = regroup(view, task, over);
    else if (from?.key !== over) command = { type: 'task.move', id: item.id, projectId: id, sectionId: over === 'none' ? null : over };
    if (command) act(command);
  };

  // Only sections last: other columns, such as days, come and go, and share one width.
  const edge = (key: string, index: number): ReactNode => (
    <ColumnEdge
      title={titleOf(view, shown.find((g) => g.key === key)!, today)} width={bySection ? own[widthKey(key, stacks)] ?? all : all}
      moving={bySection ? 1 : index + 1}
      onPreview={(width) => (bySection ? element(key).closest<HTMLElement>('[data-stack]')! : board.current!).style.setProperty(WIDTH, `${width}px`)}
      onChange={(width) => {
        if (bySection) setColumnWidth(id, widthKey(key, stacks), width);
        else setBoardWidth(id, width ?? NORMAL_WIDTH);
      }}
    />
  );

  return (
    <DragArea<Dragged>
      className={css.area} find={(target) => findDragged(target, bySection)} onMove={onMove} onDrop={onDrop} onEnd={() => { setMark(null); markCard(null); }}
      onProject={{
        accepts: (item) => item.type === 'task', drop: (item, projectId) => moveTasksTo(live([item.id]), { projectId, sectionId: null }),
      }}
      onHold={(element) => {
        const section = client.getState().sections.get(element.dataset.sectionHeading ?? '');
        if (section) openMenu({ anchor: element, items: menuOf(section), label: `Menu for ${section.name}` });
        else openHeldMenu(element, listsIn(0).find((list) => list.element?.contains(element)));
      }}
      preview={(item) => <div className={css.preview}>{item.label}</div>}
    >
      <div ref={board} className={css.board} style={widthStyle(all)} data-board="">
        {columns.map((keys, index) => {
          const beside = keys.includes(mark?.column ?? '') && (mark?.side === 'left' || mark?.side === 'right') ? css[mark.side] : undefined;
          return (
            <div
              key={keys[0]} className={cx(css.stack, beside)} data-stack=""
              style={widthStyle(bySection ? own[widthKey(keys[0]!, stacks)] : undefined)}
            >
              <div className={css.tiles} style={{ gridTemplateRows: tileRows(keys.length) }}>
                {keys.map((key) => (
                  <Column
                    key={key} project={project} group={shown.find((g) => g.key === key)!} mark={mark?.column === key ? mark : null} menuOf={menuOf}
                  />
                ))}
              </div>
              <Gap column={keys[0]!} />
              {edge(keys[0]!, index)}
            </div>
          );
        })}
        {bySection && <div className={css.newColumn}><AddSection projectId={id} open={adding} onOpen={setAdding} /></div>}
      </div>
    </DragArea>
  );
}

/** Before the id of a drop place that is the gap right of a column. */
const GAP = 'gap ';

function Gap({ column }: { column: string }): ReactNode {
  const { setNodeRef } = useDroppable({ id: GAP + column });
  return <div ref={setNodeRef} className={css.gap} aria-hidden="true" />;
}

const WIDTH = '--column-width';
const widthStyle = (width: number | undefined): CSSProperties | undefined =>
  (width === undefined ? undefined : { [WIDTH]: `${width}px` } as CSSProperties);

interface ColumnProps {
  project: Project;
  group: TaskGroup;
  mark: Mark | null;
  menuOf: (section: Section) => MenuEntry[];
}

/** The last one also gets the room that is left. */
const tileRows = (count: number): string =>
  (count === 1 ? 'minmax(0, auto)' : `repeat(${count - 1}, minmax(130px, max-content)) minmax(130px, auto)`);

const titleOf = (view: ViewOptions, group: TaskGroup, today: string): string =>
  groupTitle(view, group, today) ?? (view.groupBy === 'none' ? '(No Section)' : 'Tasks');

function Column({ project, group, mark, menuOf }: ColumnProps): ReactNode {
  const { key, section, nodes } = group;
  const { view } = project;
  const today = useToday();
  const { setNodeRef } = useDroppable({ id: key });
  const title = titleOf(view, group, today);
  const label = `Menu for ${title}`;
  const phone = useIsPhone();
  const start = addTo(project.id, view, group, today);
  return (
    <section
      ref={setNodeRef} aria-label={title} data-column={key} style={mark?.line === undefined ? undefined : { '--line': `${mark.line}px` } as CSSProperties}
      className={cx(css.column, mark && !mark.side && css.over, mark?.line !== undefined && mark.side && css[mark.side])}
    >
      <header
        className={cx(css.heading, section && css.movable)} data-section-heading={section?.id}
        onContextMenu={section ? (event) => openContextMenu(event, label, menuOf(section)) : undefined}
      >
        <h2>{title}</h2>
        <div className={css.about}>
          <span><span className="visually-hidden">Tasks: </span>{nodes.filter((node) => node.task.completedAt === null).length}</span>
          <FoldGroup group={group} />
        </div>
        {/* Lists have no "Add task" row on phones. */}
        {phone && start && <IconButton label={`${addLabel(group)} to ${title}`} onClick={() => openQuickAdd(start)}><Plus size={18} /></IconButton>}
        {section && (
          <IconButton label={label} onClick={(event) => openMenu({ anchor: event.currentTarget, items: menuOf(section), label, align: 'end' })}>
            <Ellipsis size={18} />
          </IconButton>
        )}
      </header>
      <div className={css.cards} data-list-window="">
        <TaskList
          groups={[group]}
          options={{ label: title, look: 'cards', drag: isManual(view) ? 'tree' : undefined, groupTitle: () => '', addTo: () => start, addLabel }}
        />
      </div>
    </section>
  );
}

/** TaskList then moves the cards itself, to an exact place. Otherwise only the column of a card can change. */
const isManual = (view: ViewOptions): boolean => view.groupBy === 'none' && view.sortBy === 'manual';

function findDragged(target: Element, bySection: boolean): { element: HTMLElement; item: Dragged } | null {
  if (target.closest('input, textarea, [contenteditable="true"]')) return null;
  const card = target.closest<HTMLElement>('[data-task-id]');
  if (card) {
    const task = client.getState().tasks.get(card.dataset.taskId ?? '');
    if (!task || task.completedAt !== null) return null;
    return { element: card, item: { type: 'task', id: task.id, label: plainText(task.title) } };
  }
  const heading = target.closest<HTMLElement>('[data-section-heading]');
  const section = client.getState().sections.get(heading?.dataset.sectionHeading ?? '');
  if (!heading || !section || !bySection) return null;
  return { element: heading, item: { type: 'section', id: section.id, label: section.name } };
}

const holds = (nodes: readonly TaskNode[], id: Id): boolean => nodes.some((node) => node.task.id === id || holds(node.children, id));

/** Near its sides a section goes beside the column, otherwise above or below this one. */
function sideOf(section: HTMLElement, at: Point, stacking: boolean): { side: Side; line?: number } {
  const { left, width, top } = section.getBoundingClientRect();
  const x = at.x - left;
  // Narrow, as a section is mostly held by its title, which is at the left. The gap between columns counts as well.
  const beside = stacking ? 24 : width / 2;
  if (x < beside) return { side: 'left' };
  if (x >= width - beside) return { side: 'right' };
  // The section may be much higher than its cards; what counts is what can be seen of them.
  const cards = section.querySelector('[data-list-window]')!;
  const height = Math.min(cards.getBoundingClientRect().bottom, cards.firstElementChild!.getBoundingClientRect().bottom + 8) - top;
  return at.y - top < height / 2 ? { side: 'above', line: 0 } : { side: 'below', line: height - 2 };
}

/** Nothing can be made overdue or be given another creation date. */
const canDrop = (view: ViewOptions, column: string): boolean => view.groupBy !== 'created' && column !== 'overdue';

/** In a grouped board, another column means another value. */
function regroup(view: ViewOptions, task: Task, column: string): Command | null {
  if (!canDrop(view, column)) return null;
  const value = column === 'none' ? null : column;
  switch (view.groupBy) {
    case 'priority':
      return task.priority === Number(column) ? null
        : { type: 'task.update', id: task.id, fields: { priority: Number(column) as Task['priority'] } };
    case 'date':
      return (task.due?.date.slice(0, 10) ?? null) === value ? null
        : { type: 'task.update', id: task.id, fields: { ...(value !== null && kindFields(task, false)), due: value === null ? null : setDay(dateOf(task), value) } };
    case 'deadline':
      if ((task.deadline?.slice(0, 10) ?? null) === value || (value !== null && task.due?.recurring)) return null;
      return {
        type: 'task.update', id: task.id,
        fields: value === null ? kindFields(task, false) ?? { deadline: null }
          : { ...(task.deadline === null && kindFields(task, true)), deadline: deadlineOn(dateOf(task)?.date ?? null, value) },
      };
    default: return null;
  }
}
