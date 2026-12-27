import { compareOrder, inboxId, isActive, lineage, liveParent, locate } from '@todoer/core';
import type { Command, Id, Project, State } from '@todoer/core';

export interface ProjectRow {
  project: Project;
  depth: number;
  hasChildren: boolean;
  /** Ids of the projects above it, nearest first. */
  above: Id[];
}

/**
 * The projects as shown in the sidebar and in pickers, parents before children, without the Inbox
 * and archived ones. Children of `folded` projects are left out. A project whose parent is archived
 * or missing moves to the top level.
 */
export function projectRows(state: State, folded: ReadonlySet<Id> = new Set()): ProjectRow[] {
  const inbox = inboxId(state);
  return treeRows(state, (p) => p.archivedAt === null && p.id !== inbox, folded);
}

/** Whether the Inbox holds anything open. People count here, though not in the number beside it. */
export function inboxInUse(state: State): boolean {
  const inbox = inboxId(state);
  return [...state.tasks.values()].some((t) => isActive(state, t) && locate(state, t).projectId === inbox);
}

/** Archived projects, with the subprojects that are archived too below them. */
export function archivedRows(state: State): ProjectRow[] {
  return treeRows(state, (p) => p.archivedAt !== null);
}

function treeRows(state: State, shown: (project: Project) => boolean, folded: ReadonlySet<Id> = new Set()): ProjectRow[] {
  const children = new Map<Id | null, Project[]>();
  for (const project of state.projects.values()) {
    if (project.deleted || !shown(project)) continue;
    const parent = liveParent(state.projects, project);
    const key = parent && shown(parent) ? parent.id : null;
    const list = children.get(key);
    if (list) list.push(project);
    else children.set(key, [project]);
  }
  const rows: ProjectRow[] = [];
  const visit = (parentId: Id | null, above: Id[]): void => {
    for (const project of (children.get(parentId) ?? []).sort(compareOrder)) {
      const hasChildren = children.has(project.id);
      rows.push({ project, depth: above.length, hasChildren, above });
      if (hasChildren && !folded.has(project.id)) visit(project.id, [project.id, ...above]);
    }
  };
  visit(null, []);
  return rows;
}

/** What deleting a project takes along: everything below it, completed and archived things included. */
export function projectContents(state: State, id: Id): { subprojects: number; tasks: number; completed: number } {
  const ids = new Set<Id>();
  for (const p of state.projects.values()) {
    if (!p.deleted && lineage(state.projects, p).some((q) => q.id === id)) ids.add(p.id);
  }
  let tasks = 0;
  let completed = 0;
  for (const task of state.tasks.values()) {
    if (task.deleted || !ids.has(locate(state, task).projectId)) continue;
    tasks++;
    if (task.completedAt !== null) completed++;
  }
  return { subprojects: ids.size - 1, tasks, completed };
}

export type DropZone = 'before' | 'inside' | 'after';

/** What dropping a project on a row does, or null when it cannot go there. */
export function dropCommand(rows: readonly ProjectRow[], id: Id, over: Id, zone: DropZone): Command | null {
  const at = rows.findIndex((r) => r.project.id === over);
  const target = rows[at];
  if (!target || id === over || target.above.includes(id)) return null;
  if (zone === 'inside') return { type: 'project.move', id, parentId: over };
  // Below a parent whose children are showing is the place of its first child.
  if (zone === 'after' && rows[at + 1]?.above[0] === over) return { type: 'project.move', id, parentId: over, position: 'top' };
  return besideCommand(rows, id, target, zone);
}

function besideCommand(rows: readonly ProjectRow[], id: Id, target: ProjectRow, zone: 'before' | 'after'): Command {
  const over = target.project.id;
  const parentId = target.above[0] ?? null;
  const move: Command = { type: 'project.move', id, parentId, position: zone === 'before' ? { before: over } : { after: over } };

  // Projects shown here only because their parent is archived are not yet siblings of the others,
  // so an order between them has no meaning. Settle them where they are shown first.
  const level = rows.filter((r) => r.project.id !== id && (r.above[0] ?? null) === parentId).map((r) => r.project);
  if (level.every((p) => p.parentId === parentId)) return move;
  const settle = level.flatMap((p, i): Command[] => (p.parentId === parentId ? []
    : [{ type: 'project.move', id: p.id, parentId, position: i === 0 ? 'top' : { after: level[i - 1]!.id } }]));
  return { type: 'batch', commands: [...settle, move] };
}

/** Moves a project past its neighbour on the same level, or null at the end of the level. */
export function stepCommand(rows: readonly ProjectRow[], id: Id, by: 1 | -1): Command | null {
  const row = rows.find((r) => r.project.id === id);
  if (!row) return null;
  const level = rows.filter((r) => (r.above[0] ?? null) === (row.above[0] ?? null));
  const neighbour = level[level.indexOf(row) + by];
  return neighbour ? besideCommand(rows, id, neighbour, by === 1 ? 'after' : 'before') : null;
}
