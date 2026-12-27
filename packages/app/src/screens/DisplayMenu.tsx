import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import { CalendarDays, Columns3, Flag, List, SlidersHorizontal } from 'lucide-react';
import type { Layout, Priority, Project, ViewOptions } from '@todoer/core';
import { useSettings } from '../data/settings.ts';
import { adjust } from '../shell/actions.ts';
import { keysFor } from '../shell/shortcut-catalog.ts';
import { useShortcut } from '../shell/shortcuts.ts';
import { Button, cx, Popover, tip, useIsPhone } from '../ui/index.ts';
import { NONE, setBoardWidth, WIDTHS } from './board-widths.ts';
import { Segmented } from './Segmented.tsx';
import { FILTER_DEADLINE, FILTER_DUE, GROUP_BY, isChanged, LAYOUTS, RESET, SORT_BY } from './view-options.ts';
import css from './DisplayMenu.module.css';

const ICONS: Record<Layout, ReactNode> = {
  list: <List size={16} />, board: <Columns3 size={16} />, calendar: <CalendarDays size={16} />,
};
const PRIORITIES: readonly Priority[] = [1, 2, 3, 4];

/** The Display button of a project. Every choice is saved with the project at once. */
export function DisplayMenu({ project }: { project: Project }): ReactNode {
  const [anchor, setAnchor] = useState<Element | null>(null);
  const phone = useIsPhone();
  const { view } = project;
  const change = (options: Partial<ViewOptions>): void =>
    adjust({ type: 'project.update', id: project.id, fields: { view: options } });

  useShortcut('view.layout', () => {
    const at = LAYOUTS.findIndex((l) => l.value === view.layout);
    change({ layout: LAYOUTS[(at + 1) % LAYOUTS.length]!.value });
  });

  return (
    <>
      <Button
        variant="quiet" icon={<SlidersHorizontal size={18} />} className={cx(isChanged(view) && css.changed)}
        aria-haspopup="dialog" aria-expanded={anchor !== null} onClick={(event) => setAnchor(event.currentTarget)}
        {...tip('Layout, sorting and filters', keysFor('view.layout'))}
      >
        Display
      </Button>
      {anchor && (
        <Popover anchor={anchor} align="end" label="Display" width={300} onClose={() => setAnchor(null)}>
          <Options view={view} change={change} boardWidth={view.layout === 'board' && !phone && <BoardWidth project={project} />} />
        </Popover>
      )}
    </>
  );
}

/** For all columns at once. One by one, they are dragged by their edges. */
function BoardWidth({ project: { id, view } }: { project: Project }): ReactNode {
  const { all, own } = useSettings().boardWidths[id] ?? NONE;
  const bySection = view.groupBy === 'none';
  const value = String(all);
  const custom = !WIDTHS.some((width) => width.value === value) || (bySection && Object.keys(own).length > 0);
  return (
    <Select
      label={bySection ? 'Section width' : 'Column width'} value={custom ? 'custom' : value}
      choices={custom ? [...WIDTHS, { value: 'custom', label: 'Custom' }] : WIDTHS}
      onChange={(width) => { if (width !== 'custom') setBoardWidth(id, Number(width)); }}
    />
  );
}

interface OptionsProps {
  view: ViewOptions;
  change: (options: Partial<ViewOptions>) => void;
  /** Kept on this device, unlike the rest. */
  boardWidth: ReactNode;
}

function Options({ view, change, boardWidth }: OptionsProps): ReactNode {
  const arranged = view.layout !== 'calendar';
  const togglePriority = (p: Priority): void => {
    const others = view.filterPriority.filter((x) => x !== p);
    change({ filterPriority: others.length < view.filterPriority.length ? others : [...others, p].sort() });
  };
  return (
    <div className={css.panel}>
      <Segmented
        label="Layout" value={view.layout} onChange={(layout) => change({ layout })}
        options={LAYOUTS.map((l) => ({ ...l, icon: ICONS[l.value] }))}
      />
      <label className={css.line}>
        Completed tasks
        <input
          type="checkbox" role="switch" className={css.switch} checked={view.showCompleted}
          onChange={(event) => change({ showCompleted: event.target.checked })}
        />
      </label>
      {boardWidth}

      {arranged && (
        <fieldset className={css.group}>
          <legend>Sort</legend>
          <Select label="Grouping" value={view.groupBy} choices={GROUP_BY} onChange={(groupBy) => change({ groupBy })} />
          <Select label="Sorting" value={view.sortBy} choices={SORT_BY} onChange={(sortBy) => change({ sortBy })} />
          {view.sortBy !== 'manual' && (
            <Select
              label="Direction" value={view.sortDir} onChange={(sortDir) => change({ sortDir })}
              choices={[{ value: 'asc', label: 'Ascending' }, { value: 'desc', label: 'Descending' }]}
            />
          )}
        </fieldset>
      )}

      <fieldset className={css.group}>
        <legend>Filter</legend>
        <Select label="Date" value={view.filterDue} choices={FILTER_DUE} onChange={(filterDue) => change({ filterDue })} />
        <Select
          label="Deadline" value={view.filterDeadline} choices={FILTER_DEADLINE}
          onChange={(filterDeadline) => change({ filterDeadline })}
        />
        <div className={css.line} role="group" aria-label="Priority">
          Priority
          <span className={css.flags}>
            {PRIORITIES.map((p) => (
              <button
                key={p} type="button" className={css.flag} aria-pressed={view.filterPriority.includes(p)}
                aria-label={`Priority ${p}`} onClick={() => togglePriority(p)} {...tip(`Priority ${p}`)}
              >
                <Flag size={16} color={`var(--p${p})`} fill={p === 4 ? 'none' : `var(--p${p})`} />
              </button>
            ))}
          </span>
        </div>
      </fieldset>
      {isChanged(view) && <Button variant="quiet" className={css.reset} onClick={() => change(RESET)}>Reset to default</Button>}
    </div>
  );
}

interface SelectProps<T extends string> {
  label: string;
  value: T;
  choices: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}

function Select<T extends string>({ label, value, choices, onChange }: SelectProps<T>): ReactNode {
  const id = useId();
  return (
    <div className={css.line}>
      <label htmlFor={id}>{label}</label>
      <select id={id} className={css.select} value={value} onChange={(event) => onChange(event.target.value as T)}>
        {choices.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
      </select>
    </div>
  );
}
