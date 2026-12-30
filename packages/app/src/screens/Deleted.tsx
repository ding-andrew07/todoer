import type { ReactNode } from 'react';
import { Circle, CircleCheck, Hash, Rows3 } from 'lucide-react';
import { deletedItems, deviceLocalDate, locate } from '@todoer/core';
import type { Deleted as Entry, ISODate, Project, State } from '@todoer/core';
import { INBOX_NAME, useAppState, useSelect } from '../data/index.ts';
import { act } from '../shell/actions.ts';
import { Screen } from '../shell/Screen.tsx';
import { Button, InlineMarkdown, plainText, ProjectIcon } from '../ui/index.ts';
import { ByDay, clockTime } from './ByDay.tsx';
import css from './Completed.module.css';

function byDay(entries: readonly Entry[]): [ISODate, Entry[]][] {
  const days = new Map<ISODate, Entry[]>();
  for (const entry of entries) {
    const day = deviceLocalDate(new Date(entry.at).toISOString());
    const list = days.get(day);
    if (list) list.push(entry);
    else days.set(day, [entry]);
  }
  return [...days];
}

/** Deleted things are kept for good, so this goes back to the first one. */
export function Deleted(): ReactNode {
  const days = useSelect((state) => byDay(deletedItems(state)));
  return (
    <Screen title="Recently deleted">
      <p className={css.intro}>
        {days.length === 0 ? 'Tasks, sections and projects you delete can be brought back here.' : 'Restoring something also brings back what was deleted with it.'}
      </p>
      <ByDay days={days} row={(entry) => <Row key={`${entry.type} ${entry.id}`} entry={entry} />} />
    </Screen>
  );
}

function Row({ entry }: { entry: Entry }): ReactNode {
  const state = useAppState();
  const { type, id, at } = entry;
  const name = plainText(entry.name);
  const project = type === 'project' ? undefined : placeOf(state, entry);
  const along = alongText(entry);
  const time = new Date(at);
  const restore = (): void => {
    act({ type: 'restore', item: { type, id } }, `"${name}" restored${project ? ` to ${project.isInbox ? INBOX_NAME : project.name}` : ''}`);
  };
  return (
    <li className={css.row}>
      <Mark state={state} entry={entry} />
      <div className={css.title}>
        <InlineMarkdown text={entry.name} />
        {along && <p className={css.along}>{along}</p>}
      </div>
      {project && <span className={css.project}><span>{project.name}</span><ProjectIcon project={project} size={14} /></span>}
      <time className={css.time} dateTime={time.toISOString()}>{clockTime.format(time)}</time>
      <Button aria-label={`Restore ${name}`} onClick={restore}>Restore</Button>
    </li>
  );
}

function Mark({ state, entry: { type, id } }: { state: State; entry: Entry }): ReactNode {
  if (type === 'project') return <Hash size={18} className={css.mark} aria-label="Project" />;
  if (type === 'section') return <Rows3 size={18} className={css.mark} aria-label="Section" />;
  return state.tasks.get(id)!.completedAt === null
    ? <Circle size={18} className={css.mark} aria-label="Task" /> : <CircleCheck size={18} className={css.mark} aria-label="Completed task" />;
}

/** Where it goes when it is restored. */
function placeOf(state: State, { type, id }: Entry): Project | undefined {
  const projectId = type === 'section' ? state.sections.get(id)!.projectId : locate(state, state.tasks.get(id)!).projectId;
  const project = state.projects.get(projectId);
  return project && !project.deleted ? project : undefined;
}

function alongText({ type, items }: Entry): string {
  const count = (kind: Entry['type'], one: string): string[] => {
    const n = items.filter((i) => i.type === kind).length - (kind === type ? 1 : 0);
    return n === 0 ? [] : [`${n} ${one}${n === 1 ? '' : 's'}`];
  };
  return [...count('project', 'subproject'), ...count('section', 'section'), ...count('task', type === 'task' ? 'subtask' : 'task')].join(', ');
}
