/** Choices of the Display menu and what they mean for the groups of a project. */
import { DEFAULT_VIEW } from '@todoer/core';
import type { Id, ISODate, Layout, Priority, TaskGroup, ViewOptions } from '@todoer/core';
import type { QuickAddProps } from '../quickadd/QuickAdd.tsx';
import { allDay, dayHeading } from './calendar/dates.ts';

export const LAYOUTS: readonly { value: Layout; label: string }[] = [
  { value: 'list', label: 'List' },
  { value: 'board', label: 'Board' },
  { value: 'calendar', label: 'Calendar' },
];

type Choices<K extends keyof ViewOptions> = readonly { value: ViewOptions[K]; label: string }[];

export const GROUP_BY: Choices<'groupBy'> = [
  { value: 'none', label: 'None (sections)' },
  { value: 'date', label: 'Date' },
  { value: 'deadline', label: 'Deadline' },
  { value: 'priority', label: 'Priority' },
  { value: 'created', label: 'Date added' },
];

export const SORT_BY: Choices<'sortBy'> = [
  { value: 'manual', label: 'Manual' },
  { value: 'title', label: 'Name' },
  { value: 'date', label: 'Date' },
  { value: 'deadline', label: 'Deadline' },
  { value: 'priority', label: 'Priority' },
  { value: 'created', label: 'Date added' },
];

export const FILTER_DUE: Choices<'filterDue'> = [
  { value: 'all', label: 'All' },
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'Next 7 days' },
  { value: 'overdue', label: 'Overdue' },
  { value: 'none', label: 'No date' },
];

export const FILTER_DEADLINE: Choices<'filterDeadline'> =
  FILTER_DUE.map((choice) => (choice.value === 'none' ? { ...choice, label: 'No deadline' } : choice));

/** The layout is a choice of its own; resetting leaves it. */
export const RESET: Partial<ViewOptions> = (({ layout: _layout, ...rest }) => rest)(DEFAULT_VIEW);

export const isFiltered = (view: ViewOptions): boolean =>
  view.filterDue !== 'all' || view.filterDeadline !== 'all' || view.filterPriority.length > 0;

/** Whether something other than the layout differs from the default. */
export const isChanged = (view: ViewOptions): boolean =>
  isFiltered(view) || view.showCompleted || view.groupBy !== 'none' || view.sortBy !== 'manual';

/** Stands in when grouping an empty project leaves no group to add the first task to. */
export const NO_GROUPS: readonly TaskGroup[] = [{ key: 'none', section: null, nodes: [] }];

/** Heading of a group; null for the tasks outside sections. */
export function groupTitle(view: ViewOptions, group: TaskGroup, today: ISODate): string | null {
  const { key, section } = group;
  if (group === NO_GROUPS[0]) return null;
  switch (view.groupBy) {
    case 'none': return section?.name ?? null;
    case 'priority': return `Priority ${key}`;
    case 'date':
    case 'deadline':
    case 'created':
      if (key === 'overdue') return 'Overdue';
      if (key === 'none') return view.groupBy === 'date' ? 'No date' : view.groupBy === 'deadline' ? 'No deadline' : 'Unknown';
      return dayHeading(key, today);
  }
}

export const addLabel = (group: TaskGroup): string => (group.section?.people ? 'Add person' : 'Add task');

/** What a task added in this group starts with, or null when it would not land there. */
export function addTo(
  projectId: Id, view: ViewOptions, group: TaskGroup | null, today: ISODate,
): Omit<QuickAddProps, 'onClose' | 'variant'> | null {
  if (!group || (group.key === 'none' && view.groupBy !== 'none')) return { projectId };
  switch (view.groupBy) {
    case 'none': return { projectId, sectionId: group.section?.id ?? null };
    case 'priority': return { projectId, priority: Number(group.key) as Priority };
    case 'date': return group.key === 'overdue' ? null : { projectId, due: allDay(group.key) };
    case 'deadline': return null;
    case 'created': return group.key === today ? { projectId } : null;
  }
}
