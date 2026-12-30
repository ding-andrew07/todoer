/**
 * What the task lists on screen share: which lists there are, the current task (the one the mouse
 * or the focus is on, which the shortcuts act on), the selection, and tasks that are fading out.
 */
import { useSyncExternalStore } from 'react';
import type { Id, Task } from '@todoer/core';
import type { QuickAddProps } from '../quickadd/QuickAdd.tsx';
import { getLocation, routeHash } from '../shell/router.ts';
import type { GroupRows, Row } from './rows.ts';
import type { TaskListOptions } from './TaskList.tsx';

export type AddProps = Omit<QuickAddProps, 'onClose' | 'variant'>;

/** One mounted TaskList. The object stays the same; its fields follow the latest render. */
export interface ListHandle {
  element: HTMLElement | null;
  layer: number;
  options: TaskListOptions;
  groups: readonly GroupRows[];
  edit: (id: Id) => void;
  /** Hides or shows the subtasks of a task. */
  fold: (task: Task, folded: boolean) => void;
  addNextTo: (id: Id, side: 'above' | 'below') => void;
  /** Opens the editor of a group; false when the list has no place to add to. */
  addTo: (edge: 'top' | 'bottom', near: Id | null) => boolean;
}

function createSignal(): { emit: () => void; subscribe: (listener: () => void) => () => void } {
  const listeners = new Set<() => void>();
  return {
    emit: () => { for (const listener of [...listeners]) listener(); },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// ---------- Lists ----------

let lists: readonly ListHandle[] = [];
const listsChanged = createSignal();

export function registerList(list: ListHandle): () => void {
  lists = [...lists, list];
  listsChanged.emit();
  return () => {
    lists = lists.filter((l) => l !== list);
    if (current?.list === list) current = null;
    if (!lists.some((l) => l.layer === 0)) clearSelection();
    listsChanged.emit();
  };
}

/** The lists of a layer from top to bottom. */
export function listsIn(layer: number): ListHandle[] {
  return lists.filter((l) => l.layer === layer && l.element?.isConnected)
    .sort((a, b) => (a.element!.compareDocumentPosition(b.element!) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
}

/** One list per layer answers for all of them, so shortcuts and the toolbar exist once. */
export function useIsLeader(list: ListHandle): boolean {
  return useSyncExternalStore(listsChanged.subscribe, () => lists.find((l) => l.layer === list.layer) === list);
}

export interface Spot {
  list: ListHandle;
  row: Row;
}

export const spotsIn = (layer: number): Spot[] =>
  listsIn(layer).flatMap((list) => list.groups.flatMap((g) => g.rows.map((row) => ({ list, row }))));

/** Ids of all tasks shown, in order: what previous and next in the task dialog step through. */
export const visibleIds = (layer: number): Id[] => [...new Set(spotsIn(layer).map((s) => s.row.id))];

export function rowElement(list: ListHandle, id: Id): HTMLElement | null {
  return list.element?.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(id)}"]:not([data-leaving])`) ?? null;
}

// ---------- Current task ----------

let current: { list: ListHandle; id: Id } | null = null;
const rowsChanged = createSignal();

export function setCurrent(list: ListHandle, id: Id | null): void {
  if (id === null ? current?.list !== list : current?.list === list && current.id === id) return;
  current = id === null ? null : { list, id };
  rowsChanged.emit();
}

export function currentSpot(layer: number): Spot | null {
  if (current?.list.layer !== layer) return null;
  const { list, id } = current;
  for (const group of list.groups) {
    const row = group.rows.find((r) => r.id === id);
    if (row) return { list, row };
  }
  return null;
}

export function focusRow(list: ListHandle, id: Id): void {
  const element = rowElement(list, id);
  if (!element) return;
  setCurrent(list, id);
  element.focus({ preventScroll: true });
  element.scrollIntoView({ block: 'nearest' });
}

// ---------- Selection ----------

const NONE: ReadonlySet<Id> = new Set();
let selected = NONE;
/** Where a Shift+click range starts. */
let rangeStart: Id | null = null;

export const getSelection = (): ReadonlySet<Id> => selected;
export const useSelection = (): ReadonlySet<Id> => useSyncExternalStore(rowsChanged.subscribe, getSelection);

function select(ids: ReadonlySet<Id>): void {
  selected = ids.size === 0 ? NONE : ids;
  rowsChanged.emit();
}

export function clearSelection(): void {
  rangeStart = null;
  if (selected.size > 0) select(NONE);
}

export function toggleSelected(id: Id): void {
  const next = new Set(selected);
  if (!next.delete(id)) next.add(id);
  rangeStart = id;
  select(next);
}

export function selectTo(id: Id): void {
  const ids = visibleIds(0);
  const from = ids.indexOf(rangeStart ?? current?.id ?? id);
  const to = ids.indexOf(id);
  if (to < 0) return;
  rangeStart = ids[from] ?? id;
  const range = from < 0 ? [id] : ids.slice(Math.min(from, to), Math.max(from, to) + 1);
  select(new Set([...selected, ...range]));
}

export function selectAll(): boolean {
  const open = spotsIn(0).filter((s) => s.row.task.completedAt === null);
  if (open.length > 0) select(new Set(open.map((s) => s.row.id)));
  return open.length > 0;
}

/** Nothing out of sight stays selected, so an action never hits a task the person cannot see. */
export function pruneSelection(): void {
  if (selected.size === 0) return;
  const shown = new Set(visibleIds(0));
  const kept = [...selected].filter((id) => shown.has(id));
  if (kept.length < selected.size) select(new Set(kept));
}

/** Whether a row is current (1) and selected (2). One number, so a row renders only when it changes. */
export function useRowFlags(list: ListHandle, id: Id): number {
  return useSyncExternalStore(rowsChanged.subscribe, () =>
    (current?.id === id && current.list === list ? 1 : 0) + (list.layer === 0 && selected.has(id) ? 2 : 0));
}

/** Whether what is chosen can be completed: a selected task has to be in a list that allows it, too. */
export function canComplete(layer: number): boolean {
  if (layer !== 0 || selected.size === 0) return !currentSpot(layer)?.list.options.lookOnly;
  const able = new Set(spotsIn(0).filter((s) => !s.list.options.lookOnly).map((s) => s.row.id));
  return [...selected].every((id) => able.has(id));
}

// ---------- Fading out ----------

/** Slightly longer than the CSS animation. */
const LEAVE_MS = 340;
let leaving = NONE;
const leavingChanged = createSignal();

export function startLeaving(ids: readonly Id[]): void {
  leaving = new Set([...leaving, ...ids]);
  leavingChanged.emit();
  setTimeout(() => {
    leaving = new Set([...leaving].filter((id) => !ids.includes(id)));
    leavingChanged.emit();
  }, LEAVE_MS);
}

export const useLeaving = (): ReadonlySet<Id> => useSyncExternalStore(leavingChanged.subscribe, () => leaving);

// ---------- Folding ----------

/** Slightly longer than the CSS animation. */
const FOLD_MS = 240;
type Folding = ReadonlyMap<Id, 'in' | 'out'>;
let folding: Folding = new Map();
const foldingChanged = createSignal();
/** The latest folding of each task, as one can be folded again before it has come to rest. */
const foldRuns = new Map<Id, object>();

/** The subtasks of these tasks slide in or out. Folding that comes from another device just happens. */
export function startFolding(ids: readonly Id[], way: 'in' | 'out'): void {
  const run = {};
  for (const id of ids) foldRuns.set(id, run);
  folding = new Map([...folding, ...ids.map((id) => [id, way] as const)]);
  foldingChanged.emit();
  setTimeout(() => {
    const ended = new Set(ids.filter((id) => foldRuns.get(id) === run));
    for (const id of ended) foldRuns.delete(id);
    folding = new Map([...folding].filter(([id]) => !ended.has(id)));
    foldingChanged.emit();
  }, FOLD_MS);
}

/**
 * Tasks unfolded in lists across projects, such as Home, as list and id. There subtasks are hidden until asked
 * for, whatever is unfolded in the project, so these lists stay short. Kept until the app closes.
 */
let unfolded: ReadonlySet<string> = new Set();
const unfoldedChanged = createSignal();

/** What the keys of such a list on the present screen begin with. */
export const flatPlace = (label: string): string => `${routeHash(getLocation().route ?? { name: 'home' })} ${label} `;

export function setUnfolded(keys: readonly string[], open: boolean): void {
  const next = new Set(unfolded);
  for (const key of keys) {
    if (open) next.add(key);
    else next.delete(key);
  }
  unfolded = next;
  unfoldedChanged.emit();
}

export const useUnfolded = (): ReadonlySet<string> => useSyncExternalStore(unfoldedChanged.subscribe, () => unfolded);

export const useFolding = (): Folding => useSyncExternalStore(foldingChanged.subscribe, () => folding);
