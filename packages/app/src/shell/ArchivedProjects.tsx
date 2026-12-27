import type { ReactNode } from 'react';
import { ArchiveRestore, Trash2, X } from 'lucide-react';
import { useSelect } from '../data/index.ts';
import { Button, Dialog, IconButton, ProjectIcon } from '../ui/index.ts';
import { openCustom } from './dialogs.ts';
import { deleteProject, restoreProject } from './project-menu.tsx';
import { archivedRows } from './project-tree.ts';
import { navigate } from './router.ts';
import css from './ArchivedProjects.module.css';

const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

export const openArchivedProjects = (): (() => void) => openCustom((close) => <ArchivedProjects onClose={close} />);

function ArchivedProjects({ onClose }: { onClose: () => void }): ReactNode {
  const rows = useSelect(archivedRows);
  return (
    <Dialog label="Archived projects" onClose={onClose} width={520} className={css.dialog}>
      <header className={css.head}>
        <h2>Archived projects</h2>
        <IconButton label="Close" onClick={onClose}><X size={20} /></IconButton>
      </header>
      {rows.length === 0 && <p className={css.none}>No archived projects.</p>}
      <ul className={css.list}>
        {rows.map(({ project, depth }) => (
          <li key={project.id} className={css.row} style={{ '--depth': depth }}>
            <button
              type="button" className={css.open}
              onClick={() => {
                onClose();
                navigate({ name: 'project', id: project.id });
              }}
            >
              <ProjectIcon project={project} />
              <span className={css.name}>{project.name}</span>
              <span className={css.date}>{day.format(new Date(project.archivedAt!))}</span>
            </button>
            <Button aria-label={`Restore ${project.name}`} icon={<ArchiveRestore size={16} />} onClick={() => restoreProject(project)}>Restore</Button>
            <IconButton label={`Delete ${project.name}`} onClick={() => void deleteProject(project)}><Trash2 size={16} /></IconButton>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
