import { addDays, tasksInProject, upcoming } from '@todoer/core';
import type { Id, ISODate, Now, State, Task, TaskNode } from '@todoer/core';
import { isReminder } from '../../features.ts';

/** One line of a day. A task due and with its deadline on the same day is one entry with both marks. */
export interface CalendarEntry {
  task: Task;
  kind: 'due' | 'deadline';
  /** For a due entry whose deadline is the same day. */
  deadlineToo: boolean;
}

export interface CalendarDay {
  date: ISODate;
  entries: CalendarEntry[];
}

/** The days from `from` to `to`, for all projects or, with its filters applied, for one. */
export function calendarDays(state: State, now: Now, from: ISODate, to: ISODate, projectId?: Id): CalendarDay[] {
  if (projectId !== undefined) return projectDays(state, now, from, to, projectId);
  return upcoming(state, from, to).map(({ date, tasks, deadlines }) => ({ date, entries: entriesOf(date, tasks, deadlines) }));
}

/** Deadlines come first, so "N more" does not hide them. */
function entriesOf(date: ISODate, tasks: readonly Task[], deadlines: readonly Task[]): CalendarEntry[] {
  const due = new Set(tasks);
  return [
    ...deadlines.filter((task) => !due.has(task)).map((task) => ({ task, kind: 'deadline' as const, deadlineToo: false })),
    ...tasks.map((task) => ({ task, kind: 'due' as const, deadlineToo: task.deadline?.slice(0, 10) === date })),
  ];
}

export const flatten = (nodes: readonly TaskNode[]): Task[] => nodes.flatMap((n) => [n.task, ...flatten(n.children)]);

/** Core's upcoming() leaves out finished tasks and archived projects, which a project can show. */
function projectDays(state: State, now: Now, from: ISODate, to: ISODate, projectId: Id): CalendarDay[] {
  const view = { groupBy: 'none', sortBy: 'priority', sortDir: 'asc' } as const;
  const tasks = tasksInProject(state, now, projectId, { view }).flatMap((group) => flatten(group.nodes));
  const compareBy = (time: (task: Task) => string) => (a: Task, b: Task): number =>
    Number(a.completedAt !== null) - Number(b.completedAt !== null)
    || (time(a) < time(b) ? -1 : time(a) > time(b) ? 1 : 0)
    || a.priority - b.priority;
  const byDue = compareBy((task) => task.due?.date.slice(11) || '~');
  const byDeadline = compareBy((task) => task.deadline?.slice(11) || '~');

  const byDay = new Map<ISODate, { due: Task[]; deadlines: Task[] }>();
  const at = (date: ISODate): { due: Task[]; deadlines: Task[] } => {
    let day = byDay.get(date);
    if (!day) byDay.set(date, (day = { due: [], deadlines: [] }));
    return day;
  };
  for (const task of tasks) {
    if (task.due && !isReminder(task)) at(task.due.date.slice(0, 10)).due.push(task);
    if (task.deadline !== null) at(task.deadline.slice(0, 10)).deadlines.push(task);
  }

  const days: CalendarDay[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const day = byDay.get(date);
    days.push({ date, entries: day ? entriesOf(date, day.due.sort(byDue), day.deadlines.sort(byDeadline)) : [] });
  }
  return days;
}
