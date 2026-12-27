/** Dropping cards of a board onto each other, which makes subtasks. */
import { isPerson, lineage, liveParent } from '@todoer/core';
import type { Command, Id, State } from '@todoer/core';
import { client } from '../data/index.ts';
import { moveCommands } from './rows.ts';

/** How much of a card at its top and bottom still means the gap beside it: a quarter, but no more than this. */
const EDGE = 16;

/** The card, or subtask in one, that the dragged tasks would go into when let go here. Null near its edges and where they cannot go. */
export function nestAt(ids: readonly Id[], { x, y }: { x: number; y: number }): { element: HTMLElement; command: Command } | null {
  // What follows the pointer can lie on top.
  const element = document.elementsFromPoint(x, y)
    .map((e) => e.closest<HTMLElement>('[data-board] [data-task-id]:not([data-moving], [data-leaving])')).find((e) => e !== null);
  if (!element) return null;
  const { top, bottom, height } = element.getBoundingClientRect();
  const edge = Math.min(EDGE, height / 4);
  if (y < top + edge || y > bottom - edge) return null;
  const command = nestCommand(client.getState(), ids, element.dataset.taskId!);
  return command && { element, command };
}

/** Puts tasks below the subtasks of another one. Null for finished ones, for people, and when they are its subtasks or contain it. */
export function nestCommand(state: State, ids: readonly Id[], parentId: Id): Command | null {
  const parent = state.tasks.get(parentId);
  if (!parent || parent.deleted || parent.completedAt !== null) return null;
  if (lineage(state.tasks, parent).some((t) => ids.includes(t.id))) return null;
  const tasks = ids.flatMap((id) => state.tasks.get(id) ?? []);
  if (tasks.length === 0 || tasks.some((t) => isPerson(state, t))) return null;
  if (tasks.every((t) => liveParent(state.tasks, t)?.id === parentId)) return null;
  return moveCommands(ids, { target: { parentId, position: 'bottom' }, expand: parent.collapsed ? parentId : undefined });
}
