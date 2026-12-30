import { useState } from 'react';
import type { ReactNode } from 'react';
import { ArchiveRestore, CircleCheckBig, Ellipsis, FolderX } from 'lucide-react';
import { tasksInProject } from '@todoer/core';
import type { Id, Project as ProjectData, TaskGroup } from '@todoer/core';
import { client, useAppState, useSelect, useToday } from '../data/index.ts';
import { act, adjust } from '../shell/actions.ts';
import { projectMenu } from '../shell/project-menu.tsx';
import { Screen } from '../shell/Screen.tsx';
import { useShortcut } from '../shell/shortcuts.ts';
import { TaskList } from '../tasks/TaskList.tsx';
import { Button, IconButton, InlineMarkdown, openMenu } from '../ui/index.ts';
import type { MenuEntry } from '../ui/index.ts';
import { Board } from './Board.tsx';
import { DisplayMenu } from './DisplayMenu.tsx';
import { EmptyState } from './EmptyState.tsx';
import { AddSection, sectionMenu } from './sections.tsx';
import { SectionDrag } from './SectionDrag.tsx';
import css from './screens.module.css';
import { Upcoming } from './Upcoming.tsx';
import { addLabel, addTo, groupTitle, isFiltered, NO_GROUPS } from './view-options.ts';

export interface ProjectProps {
  /** May belong to a project that is deleted, archived or unknown. The Inbox comes here too. */
  projectId: Id;
}

export function Project({ projectId }: ProjectProps): ReactNode {
  const project = useAppState().projects.get(projectId);
  const groups = useSelect((state, now) => {
    const found = tasksInProject(state, now, projectId);
    return found.length > 0 ? found : NO_GROUPS;
  }, [projectId]);
  if (!project || project.deleted) {
    return (
      <Screen title="Not found">
        <EmptyState icon={<FolderX size={40} strokeWidth={1.5} />} title="This project does not exist any more">
          It may have been deleted on another device.
        </EmptyState>
      </Screen>
    );
  }

  const { layout } = project.view;
  const noTasks = groups.every((group) => group.nodes.length === 0);
  return (
    <Screen
      title={project.name} breadcrumb="Projects /" wide={layout !== 'list'}
      actions={(
        <>
          <DisplayMenu project={project} />
          <IconButton
            label="Project menu"
            onClick={(event) => openMenu({ anchor: event.currentTarget, items: menuItems(project), label: 'Project menu', align: 'end' })}
          >
            <Ellipsis size={20} />
          </IconButton>
        </>
      )}
    >
      {project.archivedAt !== null && (
        <div className={css.archived}>
          This project is archived.
          <Button icon={<ArchiveRestore size={16} />} onClick={() => act({ type: 'project.unarchive', id: projectId }, `"${project.name}" restored`)}>
            Restore
          </Button>
        </div>
      )}
      {project.description !== '' && <p className={css.description}><InlineMarkdown text={project.description} /></p>}
      {layout !== 'calendar' && noTasks && isFiltered(project.view) && <NothingMatches project={project} />}
      {layout === 'calendar' ? <Upcoming projectId={projectId} />
        : layout === 'board' ? <Board project={project} groups={groups} />
          : <ListLayout project={project} groups={groups} noTasks={noTasks} />}
    </Screen>
  );
}

/** The project menu plus the way back for archived sections. */
function menuItems(project: ProjectData): MenuEntry[] {
  const archived = [...client.getState().sections.values()]
    .filter((s) => s.projectId === project.id && !s.deleted && s.archivedAt !== null)
    .sort((a, b) => (a.archivedAt! < b.archivedAt! ? 1 : -1));
  if (archived.length === 0) return projectMenu(project);
  return [
    ...projectMenu(project),
    { kind: 'divider' },
    {
      kind: 'submenu', label: 'Restore section', icon: <ArchiveRestore size={16} />,
      items: archived.map(({ id, name }) => ({
        label: name, onSelect: () => act({ type: 'section.unarchive', id }, `"${name}" restored`),
      })),
    },
  ];
}

function ListLayout({ project, groups, noTasks }: {
  project: ProjectData; groups: readonly TaskGroup[]; noTasks: boolean;
}): ReactNode {
  const { id, view } = project;
  const today = useToday();
  const [adding, setAdding] = useState(false);
  const grouped = view.groupBy !== 'none';
  const filtered = isFiltered(view);
  useShortcut('view.addSection', () => setAdding(true), { enabled: !grouped });

  // Empty sections would only be in the way among the results of a filter.
  const shown = filtered ? groups.filter((group) => group.nodes.length > 0 || group.key === 'none') : groups;
  return (
    <>
      {noTasks && !filtered && groups.length <= 1 && (
        <EmptyState icon={<CircleCheckBig size={40} strokeWidth={1.5} />} title={project.isInbox ? 'Nothing uncategorized' : 'No tasks here yet'}>
          {project.isInbox ? 'New tasks land here until you move them to another project.' : 'Add the first task, or a section to give the project some structure.'}
        </EmptyState>
      )}
      <SectionDrag projectId={id}>
        <TaskList
          groups={shown}
          options={{
            label: project.name,
            drag: !grouped && view.sortBy === 'manual' ? 'tree' : undefined,
            addTo: (group) => addTo(id, view, group, today),
            addLabel,
            groupTitle: (group) => groupTitle(view, group, today),
            sectionMenu,
            foldAll: true,
          }}
        />
      </SectionDrag>
      {!grouped && !filtered && <AddSection projectId={id} open={adding} onOpen={setAdding} />}
    </>
  );
}

function NothingMatches({ project }: { project: ProjectData }): ReactNode {
  return (
    <EmptyState title="No tasks match the filters">
      <Button onClick={() => adjust({ type: 'project.update', id: project.id, fields: { view: { filterDue: 'all', filterDeadline: 'all', filterPriority: [] } } })}>
        Clear filters
      </Button>
    </EmptyState>
  );
}
