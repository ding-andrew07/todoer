/**
 * Drag and drop for task lists. dnd-kit supplies the sensors, Escape and scrolling at the edges. A
 * list is one draggable element, whatever its length, and the drop place is worked out from the rows
 * on screen: thousands of rows stay fast, and a drag can end in another list or in the sidebar.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, ReactNode, TouchEvent as ReactTouchEvent } from 'react';
import { createPortal } from 'react-dom';
import { DndContext, MouseSensor, TouchSensor, useDraggable, useSensor, useSensors } from '@dnd-kit/core';
import type { DragEndEvent, DragStartEvent } from '@dnd-kit/core';
import { locate } from '@todoer/core';
import type { Command, Id, Target, TaskGroup } from '@todoer/core';
import { client } from '../data/index.ts';
import { act } from '../shell/actions.ts';
import { plainText } from '../ui/index.ts';
import { isHold, setDragging } from './drag-state.ts';
import { getSelection, listsIn, rowElement } from './lists.ts';
import type { ListHandle } from './lists.ts';
import { nestAt } from './nest.ts';
import { besideCard, dropBetween, homeCommands, moveCommands, prioritySpan, reminderCommands, rootsOf, withSubtrees } from './rows.ts';
import type { GroupRows, Row } from './rows.ts';
import { live, moveTasksTo } from './task-actions.ts';
import { openHeldMenu } from './task-menu.tsx';
import css from './DragLayer.module.css';

/** Width of one subtask level, as in the CSS. */
const INDENT = 28;
const CARD_INDENT = 20;
/** How far beside a list the pointer may be and still mean that list. */
const REACH = 48;

/** The mouse drags by the handle or the row itself, but not by the things in it that can be pressed, apart from the subtask count. */
function canStart(target: EventTarget | null): boolean {
  if (!(target instanceof Element) || !target.closest('[data-task-id]:not([data-leaving]), [data-log]:not([data-leaving])')) return false;
  return target.closest('button:not([data-drag-too]), a, input, textarea, [contenteditable="true"], [data-editor]') === null;
}

class RowMouseSensor extends MouseSensor {
  static override activators = [{
    eventName: 'onMouseDown' as const,
    handler: ({ nativeEvent }: ReactMouseEvent): boolean => nativeEvent.button === 0 && canStart(nativeEvent.target),
  }];
}

class RowTouchSensor extends TouchSensor {
  static override activators = [{
    eventName: 'onTouchStart' as const,
    handler: ({ nativeEvent }: ReactTouchEvent): boolean => nativeEvent.touches.length === 1 && canStart(nativeEvent.target),
  }];
}

/** Handlers instead of the usual sensor-made instructions: dragging has menu and keyboard counterparts. */
const accessibility = {
  announcements: { onDragStart: () => undefined, onDragOver: () => undefined, onDragEnd: () => undefined, onDragCancel: () => undefined },
  screenReaderInstructions: { draggable: '' },
  restoreFocus: false,
};
const autoScroll = { layoutShiftCompensation: false as const, threshold: { x: 0.1, y: 0.12 } };

interface Session {
  list: ListHandle;
  /** The dragged tasks, without the subtasks that come along. */
  ids: Id[];
  /** Those and all rows below them. */
  moving: ReadonlySet<Id>;
  grabbed: Row;
  start: { x: number; y: number };
  at: { x: number; y: number };
  /** The rows and headings of the lists passed over, kept until a list changes. */
  marks: Map<ListHandle, { groups: readonly GroupRows[]; elements: HTMLElement[] }>;
  stop: () => void;
}

type Place =
  | { kind: 'project'; element: HTMLElement; projectId: Id }
  | { kind: 'into'; element: HTMLElement; command: Command }
  | { kind: 'gap'; command: Command | null; left: number; top: number; width: number };

export function DragLayer({ list, disabled, children }: { list: ListHandle; disabled: boolean; children: ReactNode }): ReactNode {
  const sensors = useSensors(
    useSensor(RowMouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(RowTouchSensor, { activationConstraint: { delay: 300, tolerance: 8 } }),
  );
  const session = useRef<Session | null>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLDivElement>(null);
  const [label, setLabel] = useState<{ title: string; more: number } | null>(null);

  const { show, finish, ...handlers } = useMemo(() => {
    let over: HTMLElement | null = null;
    const markOver = (element: HTMLElement | null): void => {
      if (over === element) return;
      over?.removeAttribute('data-task-over');
      element?.setAttribute('data-task-over', '');
      over = element;
    };

    const show = (): void => {
      const { current } = session;
      if (!current) return;
      const place = findPlace(current);
      if (ghost.current) ghost.current.style.translate = `${current.at.x + 12}px ${current.at.y + 8}px`;
      markOver(place && place.kind !== 'gap' ? place.element : null);
      if (!line.current) return;
      const gap = place?.kind === 'gap' ? place : null;
      line.current.hidden = gap === null;
      if (gap) Object.assign(line.current.style, { translate: `${gap.left}px ${gap.top - 1}px`, width: `${gap.width}px` });
    };

    const finish = (): Session | null => {
      const { current } = session;
      session.current = null;
      setLabel(null);
      markOver(null);
      setDragging(false);
      current?.stop();
      return current;
    };

    return {
      show,
      finish,
      onDragStart: ({ activatorEvent }: DragStartEvent) => {
        const source = activatorEvent as MouseEvent | TouchEvent;
        const point = 'touches' in source ? source.touches[0]! : source;
        const held = (source.target as Element).closest<HTMLElement>('[data-task-id], [data-log]')?.dataset;
        const id = held?.taskId ?? held?.log;
        const group = list.groups.find((g) => g.rows.some((r) => r.id === id));
        const grabbed = group?.rows.find((r) => r.id === id);
        if (!grabbed) return;
        const all = list.groups.flatMap((g) => g.rows);
        const chosen = getSelection().has(grabbed.id) && list.layer === 0 ? getSelection() : new Set([grabbed.id]);
        const ids = rootsOf(all, chosen).map((r) => r.id);
        const moving = withSubtrees(all, chosen);
        const elements = [...moving].flatMap((m) => [rowElement(list, m), logElement(list, m)]).filter((e) => e !== null);
        for (const element of elements) element.setAttribute('data-moving', '');

        const start = { x: point.clientX, y: point.clientY };
        const track = (event: MouseEvent | TouchEvent): void => {
          const p = 'touches' in event ? event.touches[0] : event;
          if (p && session.current) session.current.at = { x: p.clientX, y: p.clientY };
          show();
        };
        const passive = { capture: true, passive: true };
        window.addEventListener('mousemove', track, passive);
        window.addEventListener('touchmove', track, passive);
        window.addEventListener('scroll', show, passive);
        document.documentElement.classList.add(css.dragging!);
        session.current = {
          list, ids, moving, grabbed, start, at: start, marks: new Map(),
          stop: () => {
            window.removeEventListener('mousemove', track, true);
            window.removeEventListener('touchmove', track, true);
            window.removeEventListener('scroll', show, true);
            document.documentElement.classList.remove(css.dragging!);
            for (const element of elements) element.removeAttribute('data-moving');
          },
        };
        setDragging(true);
        setLabel({ title: plainText(grabbed.task.title), more: ids.length - 1 });
      },
      onDragEnd: ({ activatorEvent, delta }: DragEndEvent) => {
        const hold = isHold(activatorEvent, delta);
        const place = session.current && !hold && findPlace(session.current);
        const done = finish();
        const row = hold && done && rowElement(list, done.grabbed.id);
        if (row) return openHeldMenu(row, list);
        if (!done || !place) return;
        if (place.kind === 'project') moveTasksTo(live(done.ids), { projectId: place.projectId, sectionId: null });
        else if (place.command) act(place.command);
      },
      onDragCancel: () => void finish(),
    };
  }, [list]);
  // Places what follows the pointer as soon as it is there; from then on the pointer's own events do.
  useLayoutEffect(() => {
    if (label) show();
  }, [label, show]);
  // The screen may change under a drag. Letting go must then not drop the tasks into whatever is there now.
  useEffect(() => () => {
    if (session.current) finish();
  }, [finish]);

  return (
    <DndContext sensors={sensors} accessibility={accessibility} autoScroll={autoScroll} {...handlers}>
      <Surface disabled={disabled}>{children}</Surface>
      {label && createPortal(
        <>
          <div ref={line} className={css.line} hidden data-drop-line="" />
          <div ref={ghost} className={css.ghost} aria-hidden="true">
            <span>{label.title}</span>
            {label.more > 0 && <span className={css.more}>+{label.more}</span>}
          </div>
        </>,
        document.body,
      )}
    </DndContext>
  );
}

function Surface({ disabled, children }: { disabled: boolean; children: ReactNode }): ReactNode {
  const { setNodeRef, listeners } = useDraggable({ id: 'rows', disabled });
  return <div ref={setNodeRef} {...listeners}>{children}</div>;
}

// ---------- Where the pointer is ----------

function findPlace(session: Session): Place | null {
  const { list, at } = session;
  const sidebar = document.elementFromPoint(at.x, at.y)?.closest<HTMLElement>('[data-project-drop]');
  if (sidebar) return { kind: 'project', element: sidebar, projectId: sidebar.dataset.projectDrop! };

  const into = list.options.look === 'cards' && nestAt(session.ids, at);
  if (into) return { kind: 'into', ...into };

  const others = list.options.drag !== 'tree' ? [] : listsIn(list.layer).filter((l) => l !== list && l.options.drag === 'tree');
  let best: { list: ListHandle; rect: DOMRect; away: number } | null = null;
  // The own list comes first, so it wins when two are equally near.
  for (const candidate of [list, ...others]) {
    const rect = candidate.element?.getBoundingClientRect();
    if (!rect) continue;
    const inX = at.x >= rect.left - REACH && at.x <= rect.right + REACH / 2;
    if (!inX && candidate !== list) continue;
    // Cards can be scrolled out of sight, under a section that is above or below theirs.
    const view = candidate.element!.closest('[data-list-window]')?.getBoundingClientRect() ?? rect;
    const away = Math.max(rect.top - at.y, view.top - at.y, at.y - rect.bottom, at.y - view.bottom, 0) + (inX ? 0 : 1e6);
    if (!best || away < best.away) best = { list: candidate, rect, away };
  }
  // Sideways of a plain list still means that list, but next to a column of cards there is nothing.
  if (best && best.away >= 1e6 && best.list.options.look === 'cards') return null;
  return best && placeInList(session, best.list, best.rect);
}

function placeInList(session: Session, list: ListHandle, rect: DOMRect): Place | null {
  const { at, start, grabbed, ids, moving } = session;
  const marks = marksOf(session, list);
  // Marks follow each other down the page, so the last one that starts above the pointer can be searched by halves.
  let low = 0;
  let high = marks.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (marks[middle]!.getBoundingClientRect().top <= at.y) low = middle + 1;
    else high = middle;
  }
  const mark = marks[low - 1];
  let group: GroupRows | undefined;
  let index = 0;
  let rows: Row[] = [];
  if (!mark) {
    group = list.groups[0];
    rows = still(group, moving);
  } else if (mark.dataset.groupHead !== undefined) {
    group = list.groups.find((g) => g.key === mark.dataset.groupHead);
    rows = still(group, moving);
  } else {
    const id = mark.dataset.taskId;
    group = list.groups.find((g) => g.rows.some((r) => r.id === id));
    rows = still(group, moving);
    const box = mark.getBoundingClientRect();
    index = rows.findIndex((r) => r.id === id) + (at.y > box.top + box.height / 2 ? 1 : 0);
  }
  if (!group) return null;

  const cards = list.options.look === 'cards';
  const indent = cards ? CARD_INDENT : INDENT;
  // Tasks on Home and cards are only put next to each other; a subtask also moves within its column's cards, and out of them.
  const flat = list.options.drag !== 'tree';
  // A subtask shown below its task has no place of its own there.
  if (flat && grabbed.depth > 0) return null;
  const whole = flat || (cards && (grabbed.depth === 0 || list !== session.list));
  if (whole) {
    index = besideCard(rows, index, (from, to) => {
      const top = rowElement(list, rows[from]!.id)?.getBoundingClientRect().top ?? 0;
      const bottom = (logElement(list, rows[from]!.id) ?? rowElement(list, rows[to - 1]!.id))?.getBoundingClientRect().bottom ?? 0;
      return at.y < (top + bottom) / 2;
    });
  }
  if (list.options.drag === 'home') {
    // Past the tasks of its priority, a task goes to the nearest end of them.
    const span = prioritySpan(rows, grabbed.task.priority);
    if (!span) return null;
    index = Math.max(span[0], Math.min(span[1], index));
  }
  const { depth, command } = dropCommand(session, list, group, rows, index, grabbed.depth + (at.x - start.x) / indent, whole);
  // At the level of a person the place is below their contacts, for a next step above them.
  const before = rows.slice(0, index).findLast((r) => r.depth <= depth);
  const above = index > 0 ? (before?.depth === depth ? logElement(list, before.id) : null) ?? rowElement(list, rows[index - 1]!.id) : null;
  const below = rows[index] ? rowElement(list, rows[index]!.id) : null;
  const head = list.element!.querySelector(`[data-group-head="${CSS.escape(group.key)}"]`);
  const gap = cards && depth === 0 ? 5 : 0;
  // While the dragged rows still take up room, the line belongs right below the row above.
  const top = above ? above.getBoundingClientRect().bottom + gap
    : head ? head.getBoundingClientRect().bottom : below ? below.getBoundingClientRect().top - gap : rect.top;
  const unchanged = ids.length === 1 && sameSpot(list, grabbed, group, index, depth, moving);
  return { kind: 'gap', command: unchanged ? null : command, left: rect.left + depth * indent, top, width: rect.width - depth * indent };
}

/** The contacts shown below a person. */
const logElement = (list: ListHandle, id: Id): HTMLElement | null =>
  list.element?.querySelector<HTMLElement>(`[data-log="${CSS.escape(id)}"]:not([data-leaving])`) ?? null;

function marksOf({ marks }: Session, list: ListHandle): HTMLElement[] {
  const known = marks.get(list);
  if (known?.groups === list.groups && known.elements.every((e) => e.isConnected)) return known.elements;
  const elements = [...list.element!.querySelectorAll<HTMLElement>('[data-task-id]:not([data-moving], [data-leaving]), [data-group-head]')];
  marks.set(list, { groups: list.groups, elements });
  return elements;
}

const still = (group: GroupRows | undefined, moving: ReadonlySet<Id>): Row[] => group?.rows.filter((r) => !moving.has(r.id)) ?? [];

function sameSpot(list: ListHandle, grabbed: Row, group: GroupRows, index: number, depth: number, moving: ReadonlySet<Id>): boolean {
  if (depth !== grabbed.depth || !list.groups.includes(group)) return false;
  const old = group.rows.findIndex((r) => r.id === grabbed.id);
  return old >= 0 && group.rows.slice(0, old).filter((r) => !moving.has(r.id)).length === index;
}

function dropCommand(
  session: Session, list: ListHandle, group: GroupRows, rows: readonly Row[], index: number, wanted: number, whole: boolean,
): { depth: number; command: Command | null } {
  const own = (fits: (row: Row) => boolean): Id[] => session.ids.filter((id) => group.rows.some((r) => r.id === id && r.depth === 0 && fits(r)));
  if (list.options.drag === 'reminders') return { depth: 0, command: reminderCommands(own(() => true), rows, index) };
  if (list.options.drag === 'home') {
    // Chosen tasks of another priority stay where they are.
    const { priority } = session.grabbed.task;
    return { depth: 0, command: homeCommands(own((r) => r.task.priority === priority), priority, rows, index) };
  }
  const root = rootTarget(session, list, group.group);
  // A folded section shows no rows to drop between.
  if (!group.open) return { depth: 0, command: moveCommands(session.ids, { target: { ...root, position: 'bottom' } }) };
  const state = client.getState();
  const drop = dropBetween(rows, index, wanted, root, whole ? 0 : Infinity, (task) => locate(state, task).parentId);
  return { depth: drop.depth, command: moveCommands(session.ids, drop) };
}

/** Where tasks at the top level of a group live. */
function rootTarget({ grabbed }: Session, list: ListHandle, group: TaskGroup): Target {
  const { parentId, addTo } = list.options;
  if (parentId !== undefined) return { parentId };
  if (group.section) return { projectId: group.section.projectId, sectionId: group.section.id, parentId: null };
  const state = client.getState();
  const neighbour = list.groups.flatMap((g) => g.rows)[0]?.task ?? grabbed.task;
  const section = list.groups.find((g) => g.group.section)?.group.section;
  const projectId = section?.projectId ?? addTo?.(group)?.projectId ?? locate(state, neighbour).projectId;
  return { projectId, sectionId: null, parentId: null };
}
