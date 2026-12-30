/** The rows of a list as data: what is visible, and what dropping, indenting and stepping mean. No DOM here. */
import { compareOrder, liveParent } from '@todoer/core';
import type { Command, Id, Position, Priority, State, Target, Task, TaskGroup, TaskNode } from '@todoer/core';

export interface Row {
  id: Id;
  task: Task;
  depth: number;
  /** Has subtasks, or a person's contacts, that can be shown below it. */
  hasChildren: boolean;
  /** Those are hidden. */
  folded: boolean;
  done: number;
  total: number;
  /** Only drawn while it fades out ("done", just completed) or slides away ("fold", its parent was folded). */
  leaving?: 'done' | 'fold';
  /** Slides in, because its parent was just unfolded. */
  entering?: boolean;
}

export interface GroupRows {
  key: string;
  group: TaskGroup;
  /** False when the group is folded; `rows` is then empty. */
  open: boolean;
  rows: Row[];
  /** Open tasks in the group, folded ones included. */
  count: number;
}

export function flatten(
  groups: readonly TaskGroup[], isOpen: (group: TaskGroup) => boolean, isFolded: (task: Task) => boolean = (task) => task.collapsed,
  hasMore: (task: Task) => boolean = () => false,
): GroupRows[] {
  return groups.map((group) => {
    const rows: Row[] = [];
    let count = 0;
    const visit = (nodes: readonly TaskNode[], depth: number, shown: boolean): void => {
      for (const { task, children, subtasksDone, subtasksTotal } of nodes) {
        if (task.completedAt === null) count++;
        const hasChildren = children.length > 0 || hasMore(task);
        if (shown) rows.push({ id: task.id, task, depth, hasChildren, folded: isFolded(task), done: subtasksDone, total: subtasksTotal });
        visit(children, depth + 1, shown && !isFolded(task));
      }
    };
    const open = isOpen(group);
    visit(group.nodes, 0, open);
    return { key: group.key, group, open, rows, count };
  });
}

/** The subtasks of every task, open ones first. Kept per state, as many lists ask for the same. */
const childrenCache = new WeakMap<State['tasks'], Map<Id, Task[]>>();
function childrenIn(state: State): Map<Id, Task[]> {
  const known = childrenCache.get(state.tasks);
  if (known) return known;
  const children = new Map<Id, Task[]>();
  for (const task of state.tasks.values()) {
    if (task.deleted || task.parentId === null) continue;
    const parent = liveParent(state.tasks, task);
    if (!parent) continue;
    const list = children.get(parent.id);
    if (list) list.push(task);
    else children.set(parent.id, [task]);
  }
  for (const list of children.values()) list.sort((a, b) => Number(!isOpenTask(a)) - Number(!isOpenTask(b)) || compareOrder(a, b));
  childrenCache.set(state.tasks, children);
  return children;
}

const isOpenTask = (task: Task): boolean => task.completedAt === null;

function nodeOf(children: ReadonlyMap<Id, readonly Task[]>, task: Task): TaskNode {
  const below = children.get(task.id) ?? [];
  return {
    task, children: below.map((child) => nodeOf(children, child)),
    subtasksDone: below.filter((child) => !isOpenTask(child)).length, subtasksTotal: below.length,
  };
}

/** The subtasks of one task as trees, open ones first, finished ones included. */
export function subtaskNodes(state: State, taskId: Id): TaskNode[] {
  const children = childrenIn(state);
  return (children.get(taskId) ?? []).map((task) => nodeOf(children, task));
}

/**
 * The tasks of a list across projects, with their open subtasks. A subtask that is in the list itself is
 * left out at the top while it shows below its unfolded parent, so no task is there twice.
 */
export function flatNodes(state: State, tasks: readonly Task[], isFolded: (task: Task) => boolean): TaskNode[] {
  const children = childrenIn(state);
  const openOnly = (node: TaskNode): TaskNode => ({ ...node, children: node.children.filter((n) => isOpenTask(n.task)).map(openOnly) });
  const nodes = tasks.map((task) => openOnly(nodeOf(children, task)));
  const below = new Set<Id>();
  const visit = (node: TaskNode): void => {
    if (isFolded(node.task)) return;
    for (const child of node.children) {
      below.add(child.task.id);
      visit(child);
    }
  };
  nodes.forEach(visit);
  return nodes.filter((node) => !below.has(node.task.id));
}

/** The tasks that have something to fold, at any depth. */
export const foldable = (nodes: readonly TaskNode[], hasMore: (task: Task) => boolean = () => false): Task[] =>
  nodes.flatMap(({ task, children }) => (children.length > 0 || hasMore(task) ? [task, ...foldable(children, hasMore)] : []));

/** The index after the last row of the tree that starts at `index`. */
export function treeEnd(rows: readonly Row[], index: number): number {
  const { depth } = rows[index]!;
  let end = index + 1;
  while (end < rows.length && rows[end]!.depth > depth) end++;
  return end;
}

/** The given tasks and everything shown below them. */
export function withSubtrees(rows: readonly Row[], ids: ReadonlySet<Id>): Set<Id> {
  const out = new Set<Id>();
  for (let i = 0; i < rows.length;) {
    if (!ids.has(rows[i]!.id)) {
      i++;
      continue;
    }
    const end = treeEnd(rows, i);
    for (; i < end; i++) out.add(rows[i]!.id);
  }
  return out;
}

/** Tasks to act on as a whole: those with a chosen task above them come along anyway. */
export function topLevel(state: State, tasks: readonly Task[]): Task[] {
  const ids = new Set(tasks.map((t) => t.id));
  return tasks.filter((task) => {
    for (let up = liveParent(state.tasks, task); up; up = liveParent(state.tasks, up)) if (ids.has(up.id)) return false;
    return true;
  });
}

// ---------- Dropping ----------

export interface Drop {
  depth: number;
  target: Target;
  /** A folded task that receives the dropped one and should open. */
  expand?: Id;
}

const isOpen = (row: Row): boolean => row.task.completedAt === null;

/**
 * Where a task goes when dropped between two rows of a group. `rows` leaves out what is being
 * dragged. The horizontal position picks the level, within what the rows around the gap allow.
 */
export function dropBetween(
  rows: readonly Row[], index: number, wantedDepth: number, root: Target, maxDepth = Infinity,
  parentOf: (task: Task) => Id | null = (task) => task.parentId,
): Drop {
  const prev = rows[index - 1];
  const next = rows[index];
  if (!prev) {
    const joins = next && isOpen(next) && parentOf(next.task) === (root.parentId ?? null);
    return { depth: 0, target: joins ? { position: { before: next.id } } : { ...root, position: 'top' } };
  }
  const max = Math.min(maxDepth, prev.depth + (isOpen(prev) ? 1 : 0));
  const min = Math.min(next?.depth ?? 0, max);
  const depth = Math.max(min, Math.min(max, Math.round(wantedDepth)));

  if (depth > prev.depth) {
    const folded = prev.hasChildren && prev.folded;
    const target: Target = { parentId: prev.id, position: prev.hasChildren && !folded ? 'top' : 'bottom' };
    return folded ? { depth, target, expand: prev.id } : { depth, target };
  }
  // Finished tasks are listed below open ones whatever their order, so only an open one can be the neighbour.
  // Nor one that a filter lifted out of its parent: next to it means inside that hidden parent.
  const above = rows.slice(0, index).findLast((r) => r.depth < depth)?.id ?? root.parentId ?? null;
  let i = index - 1;
  for (; i >= 0 && rows[i]!.depth >= depth; i--) {
    const row = rows[i]!;
    if (row.depth === depth && isOpen(row) && parentOf(row.task) === above) return { depth, target: { position: { after: row.id } } };
  }
  const parent = rows[i];
  return { depth, target: parent ? { parentId: parent.id, position: 'top' } : { ...root, position: 'top' } };
}

/** Moves several tasks to one place, keeping their order. */
export function moveCommands(ids: readonly Id[], { target, expand }: Pick<Drop, 'target' | 'expand'>): Command {
  const commands: Command[] = ids.map((id, i) =>
    i === 0 ? { type: 'task.move', id, ...target } : { type: 'task.move', id, position: { after: ids[i - 1]! } });
  if (expand !== undefined) commands.push({ type: 'task.update', id: expand, fields: { collapsed: false } });
  return { type: 'batch', commands };
}

/** Reorders reminders; `rows` leaves out the dragged ones. Subtasks between them do not count. */
export function reminderCommands(ids: readonly Id[], rows: readonly Row[], index: number): Command | null {
  const prev = rows.slice(0, index).findLast((r) => r.depth === 0);
  const next = rows.slice(index).find((r) => r.depth === 0);
  if (ids.length === 0 || (!prev && !next)) return null;
  const first: Position = next ? { before: next.id } : { after: prev!.id };
  return {
    type: 'batch',
    commands: ids.map((id, i) => ({ type: 'task.reorderReminder', id, position: i === 0 ? first : { after: ids[i - 1]! } })),
  };
}

/** The gaps, first to last, where a task of this priority can go on Home. Null when it is the only one. */
export function prioritySpan(rows: readonly Row[], priority: Priority): [number, number] | null {
  const fits = (r: Row): boolean => r.depth === 0 && r.task.priority === priority;
  const last = rows.findLastIndex(fits);
  return last < 0 ? null : [rows.findIndex(fits), treeEnd(rows, last)];
}

/** Rearranges tasks of one priority on Home; `rows` leaves out the dragged ones. */
export function homeCommands(ids: readonly Id[], priority: Priority, rows: readonly Row[], index: number): Command | null {
  const fits = (r: Row): boolean => r.depth === 0 && r.task.priority === priority;
  const above = rows.slice(0, index).filter(fits).map((r) => r.id);
  const below = rows.slice(index).filter(fits).map((r) => r.id);
  if (ids.length === 0 || above.length + below.length === 0) return null;
  const first: Position = below.length > 0 ? { before: below[0]! } : { after: above.at(-1)! };
  return {
    type: 'batch',
    commands: ids.map((id, i) => ({
      type: 'task.reorderHome', id, among: [...above, ...ids.slice(0, i), ...below], position: i === 0 ? first : { after: ids[i - 1]! },
    })),
  };
}

/**
 * For cards, which stay whole: the gap next to the card that `index` falls inside of, whichever end is
 * nearer. A gap between two cards stays.
 */
export function besideCard(rows: readonly Row[], index: number, nearStart: (start: number, end: number) => boolean): number {
  if (index <= 0 || !rows[index] || rows[index]!.depth === 0) return index;
  let start = index - 1;
  while (start > 0 && rows[start]!.depth > 0) start--;
  const end = treeEnd(rows, start);
  return nearStart(start, end) ? start : end;
}

// ---------- Keyboard: indent and outdent ----------

/** Makes the chosen rows subtasks of the open task above them, or null when there is none. */
export function indentCommand(rows: readonly Row[], ids: ReadonlySet<Id>): Command | null {
  const chosen = rootsOf(rows, ids);
  const first = chosen[0];
  if (!first) return null;
  for (let i = rows.indexOf(first) - 1; i >= 0 && rows[i]!.depth >= first.depth; i--) {
    const row = rows[i]!;
    if (row.depth !== first.depth || !isOpen(row)) continue;
    const same = chosen.filter((r) => r.depth === first.depth).map((r) => r.id);
    return moveCommands(same, {
      target: { parentId: row.id, position: 'bottom' }, expand: row.folded ? row.id : undefined,
    });
  }
  return null;
}

/** Moves the chosen rows out of their parent, right below it. `rootParent` is the task whose subtasks are listed. */
export function outdentCommand(rows: readonly Row[], ids: ReadonlySet<Id>, rootParent: Id | null = null): Command | null {
  const chosen = rootsOf(rows, ids);
  const parentId = chosen[0]?.task.parentId ?? null;
  if (parentId === null || parentId === rootParent) return null;
  const same = chosen.filter((r) => r.task.parentId === parentId).map((r) => r.id);
  return moveCommands(same, { target: { position: { after: parentId } } });
}

/** Chosen rows without those below another chosen one. */
export function rootsOf(rows: readonly Row[], ids: ReadonlySet<Id>): Row[] {
  const out: Row[] = [];
  for (let i = 0; i < rows.length;) {
    const row = rows[i]!;
    if (!ids.has(row.id)) {
      i++;
      continue;
    }
    out.push(row);
    i = treeEnd(rows, i);
  }
  return out;
}

// ---------- Fading out ----------

/** Adds rows that were just completed back at their old place, so they can fade out there. */
export function keepLeaving(before: readonly GroupRows[], now: readonly GroupRows[], leaving: ReadonlySet<Id>): readonly GroupRows[] {
  if (leaving.size === 0) return now;
  const present = new Set(now.flatMap((g) => g.rows.map((r) => r.id)));
  return now.map((group) => {
    const old = before.find((g) => g.key === group.key);
    if (!old || !group.open) return group;
    let rows: Row[] | null = null;
    let under = Infinity;
    old.rows.forEach((row, i) => {
      if (row.depth <= under) under = leaving.has(row.id) ? row.depth : Infinity;
      if (under === Infinity || present.has(row.id)) return;
      rows ??= [...group.rows];
      const above = old.rows[i - 1]?.id;
      rows.splice(rows.findIndex((r) => r.id === above) + 1, 0, { ...row, leaving: 'done' });
    });
    return rows ? { ...group, rows } : group;
  });
}

// ---------- Folding ----------

/** Keeps the rows below a task that was just folded while they slide away, and marks those that slide in. */
export function keepFolding(before: readonly GroupRows[], now: readonly GroupRows[], folding: ReadonlyMap<Id, 'in' | 'out'>): readonly GroupRows[] {
  if (folding.size === 0) return now;
  const present = new Set(now.flatMap((g) => g.rows.map((r) => r.id)));
  return now.map((group) => {
    if (!group.open || !group.rows.some((r) => folding.has(r.id))) return group;
    const old = before.find((g) => g.key === group.key)?.rows ?? [];
    const rows: Row[] = [];
    // Depth of the unfolded task that the rows are below.
    let under = Infinity;
    for (const row of group.rows) {
      if (row.depth <= under) under = Infinity;
      rows.push(under === Infinity || row.leaving ? row : { ...row, entering: true });
      const way = row.leaving ? undefined : folding.get(row.id);
      if (way === 'in' && under === Infinity) under = row.depth;
      const at = way === 'out' ? old.findIndex((r) => r.id === row.id) : -1;
      if (at < 0) continue;
      for (const child of old.slice(at + 1, treeEnd(old, at))) {
        if (!present.has(child.id) && child.leaving !== 'done') rows.push({ ...child, entering: undefined, leaving: 'fold' });
      }
    }
    return { ...group, rows };
  });
}
