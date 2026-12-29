/** What can be done with sections, for the list and the board. */
import { useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, ReactNode } from 'react';
import { Archive, ArrowDown, ArrowUp, Copy, FolderInput, Pencil, Plus, Trash2, Users } from 'lucide-react';
import { compareOrder, inboxId } from '@todoer/core';
import type { Command, Id, Position, Section, State } from '@todoer/core';
import { client } from '../data/index.ts';
import { act } from '../shell/actions.ts';
import { confirmDelete, openCustom } from '../shell/dialogs.ts';
import { projectRows } from '../shell/project-tree.ts';
import { Button, Dialog, ProjectIcon, useClickAway } from '../ui/index.ts';
import type { MenuEntry } from '../ui/index.ts';
import css from './screens.module.css';

const NAME_LIMIT = 120;

export function liveSections(state: State, projectId: Id): Section[] {
  return [...state.sections.values()]
    .filter((s) => s.projectId === projectId && !s.deleted && s.archivedAt === null)
    .sort(compareOrder);
}

/** Moves a section in front of another one, or to the end. Null when it is there already. */
export function placeSection(state: State, id: Id, before: Id | null): Command | null {
  const section = state.sections.get(id);
  if (!section || before === id) return null;
  const others = liveSections(state, section.projectId);
  const at = others.findIndex((s) => s.id === id);
  if ((others[at + 1]?.id ?? null) === before) return null;
  return { type: 'section.move', id, position: before === null ? 'bottom' : { before } };
}

export function sectionMenu(section: Section): MenuEntry[] {
  const { id, name, projectId, people } = section;
  const state = client.getState();
  const all = liveSections(state, projectId);
  const at = all.findIndex((s) => s.id === id);
  const move = (label: string, icon: ReactNode, anchor: Section | undefined, side: 'before' | 'after'): MenuEntry => ({
    label, icon, disabled: anchor === undefined,
    onSelect: () => {
      if (anchor) act({ type: 'section.move', id, position: side === 'before' ? { before: anchor.id } : { after: anchor.id } });
    },
  });
  const inbox = state.projects.get(inboxId(state) ?? '');
  const targets = [...(inbox ? [inbox] : []), ...projectRows(state).map((row) => row.project)].filter((p) => p.id !== projectId);
  return [
    { label: 'Rename', icon: <Pencil size={16} />, onSelect: () => openSectionDialog({ section, projectId }) },
    {
      label: 'Use for people', icon: <Users size={16} />, checked: people,
      onSelect: () => act({ type: 'section.update', id, fields: { people: !people } }, people ? `"${name}" holds tasks again` : `"${name}" is now for people`),
    },
    { label: 'Add section below', icon: <Plus size={16} />, onSelect: () => openSectionDialog({ projectId, position: { after: id } }) },
    { kind: 'divider' },
    move('Move up', <ArrowUp size={16} />, all[at - 1], 'before'),
    move('Move down', <ArrowDown size={16} />, all[at + 1], 'after'),
    {
      kind: 'submenu', label: 'Move to project', icon: <FolderInput size={16} />, disabled: targets.length === 0,
      items: targets.map((project) => ({
        label: project.name,
        icon: <ProjectIcon project={project} size={16} />,
        onSelect: () => act({ type: 'section.move', id, projectId: project.id }, `"${name}" moved to ${project.name}`),
      })),
    },
    { kind: 'divider' },
    { label: 'Duplicate', icon: <Copy size={16} />, onSelect: () => act({ type: 'section.duplicate', id }, `"${name}" duplicated`) },
    { label: 'Archive', icon: <Archive size={16} />, onSelect: () => act({ type: 'section.archive', id }, `"${name}" archived`) },
    {
      label: 'Delete', icon: <Trash2 size={16} />, danger: true,
      onSelect: () => void confirmDelete('section', name).then((yes) => {
        if (yes) act({ type: 'section.delete', id }, `"${name}" deleted`);
      }),
    },
  ];
}

interface SectionFormProps {
  projectId: Id;
  /** Renames this section. Left out: adds one. */
  section?: Section;
  position?: Position;
  onClose: () => void;
  /** After adding, keeps the empty form open for the next one. */
  stay?: boolean;
  className?: string;
}

export function SectionForm({ projectId, section, position, onClose, stay = false, className }: SectionFormProps): ReactNode {
  const [name, setName] = useState(section?.name ?? '');
  const trimmed = name.trim();
  const form = useRef<HTMLFormElement>(null);
  useClickAway(form, onClose, stay && trimmed === '');
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (trimmed === '') return;
    if (section) act({ type: 'section.update', id: section.id, fields: { name: trimmed } });
    else act({ type: 'section.add', projectId, name: trimmed, position });
    if (stay) setName('');
    else onClose();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !stay) return;
    event.preventDefault();
    onClose();
  };
  return (
    <form ref={form} className={className ?? css.sectionForm} onSubmit={submit} onKeyDown={onKeyDown}>
      <input
        // In a dialog the layer moves the focus; in the page nothing else does.
        ref={(input) => { if (stay) input?.focus(); }}
        data-autofocus="" aria-label="Section name" placeholder="Name this section" maxLength={NAME_LIMIT}
        value={name} onChange={(event) => setName(event.target.value)}
      />
      <div className={css.formButtons}>
        <Button type="submit" variant="primary" disabled={trimmed === ''}>{section ? 'Save' : 'Add section'}</Button>
        <Button onClick={onClose}>Cancel</Button>
      </div>
    </form>
  );
}

function openSectionDialog(props: Omit<SectionFormProps, 'onClose' | 'stay' | 'className'>): void {
  const title = props.section ? 'Rename section' : 'Add section';
  openCustom((close) => (
    <Dialog label={title} width={400} onClose={close}>
      <SectionForm {...props} className={`${css.sectionForm} ${css.dialogForm}`} onClose={close} />
    </Dialog>
  ));
}

/** The "Add section" button that turns into a form. `open` is kept by the screen, for the S key. */
export function AddSection({ projectId, open, onOpen }: {
  projectId: Id; open: boolean; onOpen: (open: boolean) => void;
}): ReactNode {
  if (open) return <SectionForm projectId={projectId} stay onClose={() => onOpen(false)} />;
  return (
    <button type="button" className={css.addSection} onClick={() => onOpen(true)}>
      <Plus size={18} /> Add section
    </button>
  );
}
