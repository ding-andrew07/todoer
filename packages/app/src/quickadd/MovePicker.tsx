import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import { compareOrder, inboxId } from '@todoer/core';
import type { Id, Project, State } from '@todoer/core';
import { useAppState } from '../data/index.ts';
import { projectRows } from '../shell/project-tree.ts';
import { ProjectIcon } from '../ui/index.ts';
import { listKeys, optionId, OptionList } from './OptionList.tsx';
import css from './pickers.module.css';

export interface MovePlace {
  projectId: Id;
  sectionId: Id | null;
}

export interface MovePickerProps {
  /** Marked as current; null for tasks from several places. */
  value: MovePlace | null;
  onPick: (place: MovePlace) => void;
  onClose: () => void;
}

export interface PlaceOption extends MovePlace {
  label: string;
  project: Project;
  depth: number;
}

const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The Inbox, then the projects as in the sidebar, each followed by its sections. */
export function placeOptions(state: State, query = ''): PlaceOption[] {
  const inbox = state.projects.get(inboxId(state) ?? '');
  const rows = [...(inbox ? [{ project: inbox, depth: 0 }] : []), ...projectRows(state)];
  const sections = [...state.sections.values()].filter((s) => !s.deleted && s.archivedAt === null).sort(compareOrder);
  const words = fold(query).split(/[\s/#]+/).filter(Boolean);
  return rows.flatMap(({ project, depth }) => [
    { projectId: project.id, sectionId: null, label: project.name, project, depth },
    ...sections.filter((s) => s.projectId === project.id)
      .map((s) => ({ projectId: project.id, sectionId: s.id, label: s.name, project, depth: depth + 1 })),
  ]).filter((o) => {
    const path = fold(o.sectionId ? `${o.project.name} ${o.label}` : o.label);
    return words.every((w) => path.includes(w));
  });
}

/** Where Enter goes: the name typed in full, then one that starts with it. */
function bestMatch(options: readonly PlaceOption[], query: string): number {
  const q = fold(query.trim());
  const exact = options.findIndex((o) => fold(o.label) === q);
  return Math.max(0, exact >= 0 ? exact : options.findIndex((o) => fold(o.label).startsWith(q)));
}

/** "Move to". Only the content: openMovePicker() puts it in a popover. */
export function MovePicker({ value, onPick, onClose }: MovePickerProps): ReactNode {
  const state = useAppState();
  const id = useId();
  const [text, setText] = useState('');
  const options = placeOptions(state, text);
  const isCurrent = (o: MovePlace): boolean => o.projectId === value?.projectId && o.sectionId === value.sectionId;
  const [active, setActive] = useState(() => Math.max(0, options.findIndex(isCurrent)));
  const at = Math.min(active, Math.max(0, options.length - 1));
  const searching = text.trim() !== '';
  const pick = (i: number): void => {
    const { projectId, sectionId } = options[i]!;
    onPick({ projectId, sectionId });
    onClose();
  };
  return (
    <>
      <input
        data-autofocus="" className={css.field} aria-label="Type a project or section" placeholder="Type a project or section"
        autoComplete="off" value={text} role="combobox" aria-expanded aria-controls={id}
        aria-activedescendant={options.length > 0 ? optionId(id, at) : undefined}
        onChange={(e) => {
          setText(e.target.value);
          setActive(bestMatch(placeOptions(state, e.target.value), e.target.value));
        }}
        onKeyDown={(e) => { listKeys(e, options.length, at, setActive, pick); }}
      />
      {options.length === 0 ? <p className={css.note}>No project or section with this name</p> : (
        <OptionList
          id={id} label="Projects" active={at} onActive={setActive} onPick={pick}
          options={options.map((o) => ({
            key: o.sectionId ?? o.projectId, label: o.label, checked: isCurrent(o),
            depth: searching ? 0 : o.depth, hint: searching && o.sectionId ? o.project.name : undefined,
            icon: o.sectionId ? <SectionMark /> : <ProjectIcon project={o.project} />,
          }))}
        />
      )}
    </>
  );
}

export function SectionMark(): ReactNode {
  return <span aria-hidden="true" style={{ color: 'var(--text-faint)' }}>/</span>;
}
