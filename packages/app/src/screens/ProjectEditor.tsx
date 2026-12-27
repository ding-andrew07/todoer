import { useEffect, useId, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Archive, ArchiveRestore, CalendarDays, Columns3, List, Trash2, X } from 'lucide-react';
import { isBlankName } from '@todoer/core';
import type { Command, Id, Layout, Position, Project, ProjectFields } from '@todoer/core';
import { client, newId, useAppState } from '../data/index.ts';
import { act } from '../shell/actions.ts';
import { confirm } from '../shell/dialogs.ts';
import { archiveProject, deleteProject, restoreProject } from '../shell/project-menu.tsx';
import { projectRows } from '../shell/project-tree.ts';
import { navigate } from '../shell/router.ts';
import { Button, Dialog, IconButton, PROJECT_COLORS, PROJECT_ICONS, projectColor } from '../ui/index.ts';
import { Choice } from './Choice.tsx';
import css from './ProjectEditor.module.css';

export interface ProjectEditorProps {
  /** Edits this project. Left out: adds one. */
  projectId?: Id;
  /** For a new project. */
  parentId?: Id | null;
  position?: Position;
  onClose: () => void;
}

const NAME_LIMIT = 120;
const DESCRIPTION_LIMIT = 16_000;

const LAYOUTS: { value: Layout; label: string; icon: ReactNode }[] = [
  { value: 'list', label: 'List', icon: <List size={18} /> },
  { value: 'board', label: 'Board', icon: <Columns3 size={18} /> },
  { value: 'calendar', label: 'Calendar', icon: <CalendarDays size={18} /> },
];

interface Values {
  name: string;
  description: string;
  parentId: Id | null;
  color: string;
  icon: string;
  layout: Layout;
  favorite: boolean;
}

function valuesOf(project: Project | undefined, parentId: Id | null): Values {
  if (!project) return { name: '', description: '', parentId, color: 'charcoal', icon: '', layout: 'list', favorite: false };
  const { name, description, color, icon, view, favorite } = project;
  return { name, description, parentId, color, icon, layout: view.layout, favorite };
}

export function ProjectEditor({ projectId, parentId = null, position, onClose }: ProjectEditorProps): ReactNode {
  const state = useAppState();
  const project = projectId === undefined ? undefined : state.projects.get(projectId);
  const rows = projectRows(state);
  // What the form opened with. Only what was changed here is saved, so edits made elsewhere meanwhile stay.
  const [initial] = useState(() =>
    valuesOf(project, projectId === undefined ? parentId : rows.find((r) => r.project.id === projectId)?.above[0] ?? null));
  const [values, setValues] = useState(initial);
  const id = useId();
  const set = (change: Partial<Values>): void => setValues((old) => ({ ...old, ...change }));

  const gone = projectId !== undefined && (!project || project.deleted);
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);
  if (gone) return null;

  const archived = project !== undefined && project.archivedAt !== null;
  const inbox = project?.isInbox ?? false;
  const title = project ? 'Edit project' : 'Add project';
  const name = values.name.trim();
  const nameless = isBlankName(name);
  const dirty = (Object.keys(values) as (keyof Values)[]).some((k) => values[k] !== initial[k]);

  const askDiscard = async (): Promise<boolean> =>
    !dirty || confirm({ title: 'Discard unsaved changes?', confirmLabel: 'Discard', danger: true });
  const cancel = async (): Promise<void> => {
    if (await askDiscard()) onClose();
  };

  const save = (event: FormEvent): void => {
    event.preventDefault();
    if (nameless) return;
    onClose();
    if (!project) {
      const { layout, description, ...rest } = values;
      const added = newId();
      act({ type: 'project.add', id: added, position, ...rest, name, description: description.trim(), view: { layout } });
      navigate({ name: 'project', id: added });
      return;
    }
    const fields: ProjectFields = {};
    if (values.name !== initial.name) fields.name = name;
    if (values.description !== initial.description) fields.description = values.description.trim();
    if (values.color !== initial.color) fields.color = values.color;
    if (values.icon !== initial.icon) fields.icon = values.icon;
    if (values.favorite !== initial.favorite) fields.favorite = values.favorite;
    if (values.layout !== initial.layout) fields.view = { layout: values.layout };
    const commands: Command[] = [{ type: 'project.update', id: project.id, fields }];
    if (values.parentId !== initial.parentId) commands.push({ type: 'project.move', id: project.id, parentId: values.parentId });
    act({ type: 'batch', commands });
  };

  const archive = async (): Promise<void> => {
    if (!project || !(await askDiscard())) return;
    onClose();
    archiveProject(project);
  };

  // A project cannot go inside itself. The chosen parent stays listed even if it is archived meanwhile.
  const parents = rows.filter((r) => r.project.id !== projectId && !r.above.includes(projectId ?? ''));
  const lostParent = values.parentId !== null && !parents.some((r) => r.project.id === values.parentId)
    ? client.getState().projects.get(values.parentId) : undefined;

  return (
    <Dialog label={title} onClose={() => void cancel()} width={480} className={css.dialog}>
      <header className={css.head}>
        <h2>{title}</h2>
        <IconButton label="Close" onClick={() => void cancel()}><X size={20} /></IconButton>
      </header>
      <form
        id={id} className={css.form} onSubmit={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save(e);
        }}
      >
        <label className={css.field}>
          <span>Name</span>
          <input
            data-autofocus="" maxLength={NAME_LIMIT} value={values.name} autoComplete="off"
            aria-describedby={`${id}-count`} onChange={(e) => set({ name: e.target.value })}
          />
        </label>
        <p id={`${id}-count`} className={css.count}>{values.name.length}/{NAME_LIMIT}</p>
        <label className={css.field}>
          <span>Description</span>
          <textarea
            rows={2} maxLength={DESCRIPTION_LIMIT} value={values.description}
            onChange={(e) => set({ description: e.target.value })}
          />
        </label>
        {!inbox && !archived && (
          <label className={css.field}>
            <span>Parent project</span>
            <select value={values.parentId ?? ''} onChange={(e) => set({ parentId: e.target.value || null })}>
              <option value="">No parent</option>
              {lostParent && <option value={lostParent.id}>{lostParent.name}</option>}
              {parents.map(({ project: p, depth }) => <option key={p.id} value={p.id}>{'\u2003'.repeat(depth) + p.name}</option>)}
            </select>
          </label>
        )}
        {!inbox && (
          <>
            <div className={css.field}>
              <span>Color</span>
              <Choice
                label="Color" compact value={values.color} onChange={(color) => set({ color })}
                options={PROJECT_COLORS.map((c) => ({
                  value: c.name as string, label: c.label, icon: <span className={css.swatch} style={{ background: projectColor(c.name) }} />,
                }))}
              />
            </div>
            <div className={css.field}>
              <span>Icon</span>
              <Choice
                label="Icon" compact value={values.icon} onChange={(icon) => set({ icon })}
                options={PROJECT_ICONS.map(({ name: value, label, icon: Icon }) => ({
                  value, label, icon: <Icon size={18} color={projectColor(values.color)} aria-hidden="true" />,
                }))}
              />
            </div>
          </>
        )}
        <div className={css.field}>
          <span>Layout</span>
          <Choice label="Layout" options={LAYOUTS} value={values.layout} onChange={(layout) => set({ layout })} />
        </div>
        {!inbox && (
          <label className={css.check}>
            <input type="checkbox" checked={values.favorite} onChange={(e) => set({ favorite: e.target.checked })} />
            Add to favorites
          </label>
        )}
      </form>
      <footer className={css.foot}>
        {project && !inbox && (
          <div className={css.more}>
            {archived
              ? <IconButton label="Restore project" size={32} onClick={() => restoreProject(project)}><ArchiveRestore size={18} /></IconButton>
              : <IconButton label="Archive project" size={32} onClick={() => void archive()}><Archive size={18} /></IconButton>}
            <IconButton label="Delete project" size={32} onClick={() => void deleteProject(project)}><Trash2 size={18} /></IconButton>
          </div>
        )}
        <Button onClick={() => void cancel()}>Cancel</Button>
        <Button type="submit" form={id} variant="primary" disabled={nameless}>{project ? 'Save' : 'Add'}</Button>
      </footer>
    </Dialog>
  );
}
