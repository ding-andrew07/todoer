/** The button next to the name of a section or group: hides or shows the subtasks of all its tasks. */
import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronsDownUp, ChevronsUpDown } from 'lucide-react';
import { contactsOf, isPerson } from '@todoer/core';
import type { State, Task, TaskGroup, TaskNode } from '@todoer/core';
import { useAppState } from '../data/index.ts';
import { Button, IconButton } from '../ui/index.ts';
import { flatPlace, setUnfolded, startFolding, useUnfolded } from './lists.ts';
import { flatNodes, foldable } from './rows.ts';
import { setCollapsed } from './task-actions.ts';

interface FoldAllProps {
  nodes: readonly TaskNode[];
  isFolded: (task: Task) => boolean;
  onFold: (tasks: Task[], folded: boolean) => void;
  /** With its text beside the icon, where no name says what it belongs to. */
  text?: boolean;
}

/** Shows nothing without subtasks. As long as one task is unfolded, it folds them all. */
function FoldAll({ nodes, isFolded, onFold, text = false }: FoldAllProps): ReactNode {
  const state = useAppState();
  const { tasks, people } = useMemo(() => find(state, nodes), [state, nodes]);
  if (tasks.length === 0) return null;
  // What is unfolded below a folded task cannot be seen, so only the top counts.
  const top = new Set(nodes.map((n) => n.task));
  const fold = tasks.some((t) => top.has(t) && !isFolded(t));
  const label = `${fold ? 'Collapse' : 'Expand'} all ${people ? 'timelines' : 'subtasks'}`;
  const icon = fold ? <ChevronsDownUp size={16} /> : <ChevronsUpDown size={16} />;
  const onClick = (): void => onFold(tasks.filter((t) => isFolded(t) !== fold), fold);
  return text ? <Button variant="quiet" icon={icon} onClick={onClick}>{label}</Button> : <IconButton label={label} onClick={onClick}>{icon}</IconButton>;
}

function find(state: State, nodes: readonly TaskNode[]): { tasks: Task[]; people: boolean } {
  const tasks = foldable(nodes, (task) => isPerson(state, task) && contactsOf(state, task.id).length > 0);
  return { tasks, people: nodes.length > 0 && nodes.every((n) => isPerson(state, n.task)) };
}

/** For a section or other group of a project. What is folded there is kept with the tasks. */
export function FoldGroup({ group, text }: { group: TaskGroup; text?: boolean }): ReactNode {
  return <FoldAll nodes={group.nodes} isFolded={(task) => task.collapsed} onFold={setCollapsed} text={text} />;
}

/** For a TaskList of tasks across projects, on the same screen and with the same label. */
export function FoldList({ tasks, label }: { tasks: readonly Task[]; label: string }): ReactNode {
  const state = useAppState();
  const unfolded = useUnfolded();
  const [place] = useState(() => flatPlace(label));
  const isFolded = (task: Task): boolean => !unfolded.has(place + task.id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const nodes = useMemo(() => flatNodes(state, tasks, isFolded), [state, tasks, unfolded]);
  return (
    <FoldAll
      nodes={nodes} isFolded={isFolded}
      onFold={(all, folded) => {
        startFolding(all.map((t) => t.id), folded ? 'out' : 'in');
        setUnfolded(all.map((t) => place + t.id), !folded);
      }}
    />
  );
}
