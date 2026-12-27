import {
  Archive, ArchiveRestore, ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, Heart, HeartOff, Pencil, Plus, Trash2,
} from 'lucide-react';
import type { Project } from '@todoer/core';
import { client } from '../data/index.ts';
import type { MenuEntry } from '../ui/index.ts';
import { act } from './actions.ts';
import { confirm, openProjectEditor } from './dialogs.ts';
import { projectContents, projectRows, stepCommand } from './project-tree.ts';
import { getLocation, navigate } from './router.ts';

/** Leaves the open project when it is gone. It may be a subproject that went along. */
function leave(): void {
  const { route } = getLocation();
  if (route?.name !== 'project') return;
  const open = client.getState().projects.get(route.id);
  if (!open || open.deleted || open.archivedAt !== null) navigate({ name: 'home' }, { replace: true });
}

export function archiveProject({ id, name }: Project): void {
  act({ type: 'project.archive', id }, `"${name}" archived`);
  leave();
}

export function restoreProject({ id, name }: Project): void {
  act({ type: 'project.unarchive', id }, `"${name}" restored`);
}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Asks first, saying how much goes with it. Resolves true when it was deleted. */
export async function deleteProject({ id, name }: Project): Promise<boolean> {
  const { subprojects, tasks, completed } = projectContents(client.getState(), id);
  const count = plural(tasks, 'task') + (completed > 0 ? ` (${completed} completed)` : '');
  const body = tasks + subprojects === 0
    ? `"${name}" has no tasks.`
    : `This deletes "${name}"${subprojects > 0 ? `, its ${plural(subprojects, 'subproject')}` : ''} and ${count}.`;
  if (!(await confirm({ title: 'Delete project?', body, confirmLabel: 'Delete', danger: true }))) return false;
  act({ type: 'project.delete', id }, `"${name}" deleted`);
  leave();
  return true;
}

/** The project menu, the same in the sidebar and in the project's own top bar. */
export function projectMenu(project: Project): MenuEntry[] {
  const { id, favorite } = project;
  const edit: MenuEntry = { label: 'Edit', icon: <Pencil size={16} />, onSelect: () => openProjectEditor({ projectId: id }) };
  const remove: MenuEntry = { label: 'Delete', icon: <Trash2 size={16} />, danger: true, onSelect: () => void deleteProject(project) };
  if (project.isInbox) return [edit];
  if (project.archivedAt !== null) {
    return [
      { label: 'Restore', icon: <ArchiveRestore size={16} />, onSelect: () => restoreProject(project) },
      edit,
      { kind: 'divider' },
      remove,
    ];
  }
  const rows = projectRows(client.getState());
  const parentId = rows.find((r) => r.project.id === id)?.above[0] ?? null;
  const move = (by: 1 | -1): Pick<Extract<MenuEntry, { onSelect: () => void }>, 'disabled' | 'onSelect'> => {
    const command = stepCommand(rows, id, by);
    return { disabled: command === null, onSelect: () => { if (command) act(command); } };
  };
  return [
    edit,
    {
      label: favorite ? 'Remove from favorites' : 'Add to favorites',
      icon: favorite ? <HeartOff size={16} /> : <Heart size={16} />,
      onSelect: () => act({ type: 'project.update', id, fields: { favorite: !favorite } }),
    },
    { kind: 'divider' },
    { label: 'Add project above', icon: <ArrowUpToLine size={16} />, onSelect: () => openProjectEditor({ parentId, position: { before: id } }) },
    { label: 'Add project below', icon: <ArrowDownToLine size={16} />, onSelect: () => openProjectEditor({ parentId, position: { after: id } }) },
    { label: 'Add subproject', icon: <Plus size={16} />, onSelect: () => openProjectEditor({ parentId: id }) },
    { kind: 'divider' },
    { label: 'Move up', icon: <ArrowUp size={16} />, ...move(-1) },
    { label: 'Move down', icon: <ArrowDown size={16} />, ...move(1) },
    { kind: 'divider' },
    { label: 'Archive', icon: <Archive size={16} />, onSelect: () => archiveProject(project) },
    remove,
  ];
}
