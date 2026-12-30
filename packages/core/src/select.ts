import { addDays, weekday } from './dates.ts';
import type { Now } from './dates.ts';
import { DEFAULT_VIEW, compareOrder, isPerson, lineage, liveParent, locate, sortReminders } from './store.ts';
import type { Id, ISODate, Section, State, Task, ViewOptions } from './types.ts';

/** Turns a UTC timestamp into the user's calendar date. */
export type ToLocalDate = (utcIso: string) => ISODate;

/** Uses the zone of the machine it runs on; a server acting for the user should pass its own. */
export const deviceLocalDate: ToLocalDate = (utcIso) => {
  const d = new Date(utcIso);
  if (Number.isNaN(d.getTime())) return utcIso.slice(0, 10);
  const pad = (n: number, width = 2): string => String(n).padStart(width, '0');
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

type Compare = (a: Task, b: Task) => number;

/** Reminders have no day, also while one from another device still has a date. */
const dueDay = (task: Task): ISODate | null => (task.reminder ? null : task.due?.date.slice(0, 10) ?? null);

const deadlineDay = (task: Task): ISODate | null => task.deadline?.slice(0, 10) ?? null;
/** For sorting. A deadline without a time is the end of its day, so it comes after those with one. */
const deadlineKey = (task: Task): string | null => (task.deadline?.length === 10 ? `${task.deadline}~` : task.deadline);

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Open, and not inside an archived project or section. */
export function isActive(state: State, task: Task): boolean {
  return !task.deleted && task.completedAt === null && !isArchived(state, task);
}

function isArchived(state: State, task: Task): boolean {
  const at = locate(state, task);
  const section = at.sectionId === null ? undefined : state.sections.get(at.sectionId);
  return Boolean(state.projects.get(at.projectId)?.archivedAt ?? section?.archivedAt);
}

/** Compares tasks from different projects by where they appear: project, then section, then task tree. */
function manualOrder(state: State): Compare {
  const keys = new Map<Id, string[]>();
  const part = (x: { id: Id; order: string }): string => `${x.order}\u0000${x.id}`;
  const keyOf = (task: Task): string[] => {
    let key = keys.get(task.id);
    if (!key) {
      const at = locate(state, task);
      const project = state.projects.get(at.projectId);
      const section = at.sectionId === null ? undefined : state.sections.get(at.sectionId);
      key = [
        project?.isInbox ? '0' : '1',
        ...(project ? lineage(state.projects, project).reverse().map(part) : [at.projectId]),
        '', // sorts a project's own tasks before its subprojects
        section ? part(section) : '',
        ...lineage(state.tasks, task).reverse().map(part),
      ];
      keys.set(task.id, key);
    }
    return key;
  };
  return (a, b) => {
    const x = keyOf(a);
    const y = keyOf(b);
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      const c = compareText(x[i]!, y[i]!);
      if (c !== 0) return c;
    }
    return x.length - y.length;
  };
}

// ---------- Project view ----------

export interface TaskNode {
  task: Task;
  children: TaskNode[];
  /** Direct subtasks, counted before filtering, for the "1/3" label. */
  subtasksDone: number;
  subtasksTotal: number;
}

export interface TaskGroup {
  /**
   * Section id, or 'none' for tasks outside sections. When grouping: 'overdue', a date, a priority
   * number, or 'none' for no value.
   */
  key: string;
  section: Section | null;
  nodes: TaskNode[];
}

export interface ProjectViewOptions {
  /** Overrides on top of the project's saved view. */
  view?: Partial<ViewOptions>;
  toLocalDate?: ToLocalDate;
}

/**
 * The project's tasks as trees. Without grouping there is one group per section, empty ones
 * included, after a first group for tasks outside sections. A shown task whose parent is filtered
 * out moves up to the nearest shown ancestor, so filters never hide a match.
 */
export function tasksInProject(
  state: State, now: Now, projectId: Id, options: ProjectViewOptions = {},
): TaskGroup[] {
  const project = state.projects.get(projectId);
  if (!project || project.deleted) return [];
  const view: ViewOptions = { ...DEFAULT_VIEW, ...project.view, ...options.view };
  const toLocalDate = options.toLocalDate ?? deviceLocalDate;

  const sections = [...state.sections.values()]
    .filter((s) => !s.deleted && s.archivedAt === null && s.projectId === projectId)
    .sort(compareOrder);
  const visibleSections = new Set<Id | null>([null, ...sections.map((s) => s.id)]);

  const nodes = new Map<Id, TaskNode>();
  const counts = new Map<Id, { done: number; total: number }>();
  for (const task of state.tasks.values()) {
    if (task.deleted) continue;
    const at = locate(state, task);
    if (at.projectId !== projectId || !visibleSections.has(at.sectionId)) continue;
    if (at.parentId !== null) {
      const count = counts.get(at.parentId) ?? { done: 0, total: 0 };
      count.total++;
      if (task.completedAt !== null) count.done++;
      counts.set(at.parentId, count);
    }
    if ((view.showCompleted || task.completedAt === null) && matchesFilter(task, view, now)) {
      nodes.set(task.id, { task, children: [], subtasksDone: 0, subtasksTotal: 0 });
    }
  }

  const roots: TaskNode[] = [];
  for (const node of nodes.values()) {
    const count = counts.get(node.task.id);
    if (count) {
      node.subtasksDone = count.done;
      node.subtasksTotal = count.total;
    }
    let above = liveParent(state.tasks, node.task);
    while (above && !nodes.has(above.id)) above = liveParent(state.tasks, above);
    (above ? nodes.get(above.id)!.children : roots).push(node);
  }

  const compare = viewOrder(state, view);
  const byView = (a: TaskNode, b: TaskNode): number => compare(a.task, b.task);
  for (const node of nodes.values()) node.children.sort(byView);
  roots.sort(byView);

  const groups = new Map<string, TaskGroup>();
  if (view.groupBy === 'none') {
    groups.set('none', { key: 'none', section: null, nodes: [] });
    for (const section of sections) groups.set(section.id, { key: section.id, section, nodes: [] });
    for (const node of roots) groups.get(locate(state, node.task).sectionId ?? 'none')!.nodes.push(node);
    return [...groups.values()];
  }

  for (const node of roots) {
    const key = groupKey(node.task, view.groupBy, now, toLocalDate);
    const group = groups.get(key);
    if (group) group.nodes.push(node);
    else groups.set(key, { key, section: null, nodes: [node] });
  }
  // Overdue first, no value last, newest creation day first, everything else ascending.
  const rank = (key: string): number => (key === 'overdue' ? 0 : key === 'none' ? 2 : 1);
  const direction = view.groupBy === 'created' ? -1 : 1;
  return [...groups.values()].sort((a, b) =>
    rank(a.key) - rank(b.key) || direction * compareText(a.key, b.key));
}

function matchesFilter(task: Task, view: ViewOptions, now: Now): boolean {
  if (view.filterPriority.length > 0 && !view.filterPriority.includes(task.priority)) return false;
  return matchesDay(dueDay(task), view.filterDue, now) && matchesDay(deadlineDay(task), view.filterDeadline, now);
}

function matchesDay(day: ISODate | null, filter: ViewOptions['filterDue'], now: Now): boolean {
  switch (filter) {
    case 'all': return true;
    case 'none': return day === null;
    case 'today': return day === now.date;
    case 'overdue': return day !== null && day < now.date;
    // Today and the six days after it.
    case 'week': return day !== null && day >= now.date && day <= addDays(now.date, 6);
  }
}

function groupKey(
  task: Task, groupBy: Exclude<ViewOptions['groupBy'], 'none'>, now: Now, toLocalDate: ToLocalDate,
): string {
  switch (groupBy) {
    case 'priority': return String(task.priority);
    case 'created': return task.createdAt === '' ? 'none' : toLocalDate(task.createdAt);
    case 'date':
    case 'deadline': {
      const day = groupBy === 'date' ? dueDay(task) : deadlineDay(task);
      return day === null ? 'none' : day < now.date ? 'overdue' : day;
    }
  }
}

/** Completed tasks go below open ones; tasks without the sorted value go last in both directions. */
function viewOrder(state: State, view: ViewOptions): Compare {
  const manual = manualOrder(state);
  const direction = view.sortDir === 'desc' ? -1 : 1;
  const nullable = (a: string | null, b: string | null): number => {
    if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
    return direction * compareText(a, b);
  };
  const bySort: Compare = (a, b) => {
    switch (view.sortBy) {
      case 'manual': return 0;
      case 'date': return nullable(a.due?.date ?? null, b.due?.date ?? null);
      case 'deadline': return nullable(deadlineKey(a), deadlineKey(b));
      case 'priority': return direction * (a.priority - b.priority);
      case 'title': return direction * a.title.localeCompare(b.title);
      case 'created': return direction * compareText(a.createdAt, b.createdAt);
    }
  };
  return (a, b) =>
    Number(a.completedAt !== null) - Number(b.completedAt !== null) || bySort(a, b) || manual(a, b);
}

// ---------- Home ----------

/** The day that decides where a task is on Home: once it has a date, that says when it will be done. */
const homeDay = (task: Task): ISODate | null => dueDay(task) ?? deadlineDay(task);

export interface HomeView {
  today: Task[];
  missed: Task[];
  reminders: Task[];
}

/**
 * Both lists go by priority. Within one the user's own arrangement comes first; tasks not arranged yet
 * follow, in Missed the oldest first. A task without a date is missed once the day of its deadline is over.
 */
export function homeView(state: State, now: Now): HomeView {
  const today: Task[] = [];
  const missed: Task[] = [];
  const reminders: Task[] = [];
  for (const task of state.tasks.values()) {
    const day = homeDay(task);
    if (!task.reminder && (day === null || day > now.date)) continue;
    if (!task.reminder && dueDay(task) === null && day === now.date) continue;
    if (!isActive(state, task)) continue;
    if (task.reminder) reminders.push(task);
    else if (day === now.date) today.push(task);
    else missed.push(task);
  }
  const manual = manualOrder(state);
  // "~" sorts after any key, which puts tasks without one last.
  const arranged: Compare = (a, b) => a.priority - b.priority || compareText(a.homeOrder ?? '~', b.homeOrder ?? '~');
  today.sort((a, b) => arranged(a, b) || manual(a, b));
  missed.sort((a, b) => arranged(a, b) || compareText(homeDay(a)!, homeDay(b)!) || manual(a, b));
  return { today, missed, reminders: sortReminders(reminders) };
}

/** Due today plus missed; reminders do not count. */
export function homeCount(state: State, now: Now): number {
  const { today, missed } = homeView(state, now);
  return today.length + missed.length;
}

/** Open tasks with a deadline today or later, closest first, reminders too. The deadline counts, not the due date. */
export function nextDeadlines(state: State, now: Now): Task[] {
  const manual = manualOrder(state);
  return [...state.tasks.values()]
    .filter((t) => t.deadline !== null && t.deadline >= now.date && isActive(state, t))
    .sort((a, b) => compareText(deadlineKey(a)!, deadlineKey(b)!) || a.priority - b.priority || manual(a, b));
}

/** Open tasks per project, subtasks included and people left out. Every unarchived project has an entry. */
export function openCounts(state: State): Map<Id, number> {
  const counts = new Map<Id, number>();
  for (const p of state.projects.values()) if (!p.deleted && p.archivedAt === null) counts.set(p.id, 0);
  for (const task of state.tasks.values()) {
    if (!isActive(state, task) || isPerson(state, task)) continue;
    const { projectId } = locate(state, task);
    counts.set(projectId, (counts.get(projectId) ?? 0) + 1);
  }
  return counts;
}

// ---------- Upcoming ----------

export interface UpcomingDay {
  date: ISODate;
  /** Timed tasks by time, then all-day ones by priority. */
  tasks: Task[];
  /** Tasks whose deadline is this day, in the same order. One due the same day appears in both lists. */
  deadlines: Task[];
}

/** One entry per day from `from` to `to` inclusive, empty days too. */
export function upcoming(state: State, from: ISODate, to: ISODate): UpcomingDay[] {
  const days = new Map<ISODate, UpcomingDay>();
  for (let date = from; date <= to; date = addDays(date, 1)) {
    days.set(date, { date, tasks: [], deadlines: [] });
  }
  for (const task of state.tasks.values()) {
    const onDue = days.get(dueDay(task) ?? '');
    const onDeadline = days.get(deadlineDay(task) ?? '');
    if ((!onDue && !onDeadline) || !isActive(state, task)) continue;
    onDue?.tasks.push(task);
    onDeadline?.deadlines.push(task);
  }
  const manual = manualOrder(state);
  const byPriority: Compare = (a, b) => a.priority - b.priority || manual(a, b);
  // "~" sorts after any time, which puts all-day tasks last.
  const time = (t: Task): string => t.due?.date.slice(11) || '~';
  for (const day of days.values()) {
    day.tasks.sort((a, b) => compareText(time(a), time(b)) || byPriority(a, b));
    day.deadlines.sort((a, b) => compareText(deadlineKey(a)!, deadlineKey(b)!) || byPriority(a, b));
  }
  return [...days.values()];
}

// ---------- Search ----------

const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * Tasks containing every word of the query in the title, the description or the notes about contacts,
 * ignoring case and accents.
 * Open ones first, then title matches before description matches.
 */
export function searchTasks(state: State, query: string): Task[] {
  const phrase = fold(query).trim();
  if (phrase === '') return [];
  const words = phrase.split(/\s+/);
  const found: { task: Task; rank: number }[] = [];
  const notes = new Map<Id, string>();
  for (const c of state.contacts.values()) {
    if (!c.deleted) notes.set(c.personId, `${notes.get(c.personId) ?? ''}\n${c.note}`);
  }
  for (const task of state.tasks.values()) {
    if (task.deleted) continue;
    const title = fold(task.title);
    const all = `${title}\n${fold(task.description + (notes.get(task.id) ?? ''))}`;
    if (!words.every((w) => all.includes(w)) || isArchived(state, task)) continue;
    const match = title.startsWith(phrase) ? 0 : title.includes(phrase) ? 1
      : words.every((w) => title.includes(w)) ? 2 : 3;
    found.push({ task, rank: match + (task.completedAt === null ? 0 : 4) });
  }
  const manual = manualOrder(state);
  return found
    .sort((a, b) => a.rank - b.rank
      || compareText(b.task.completedAt ?? '', a.task.completedAt ?? '')
      || manual(a.task, b.task))
    .map((f) => f.task);
}

// ---------- History and goals ----------

export interface HistoryEntry {
  taskId: Id;
  title: string;
  projectId: Id;
  dueDate: string | null;
  completedAt: string;
}

/**
 * Everything finished, by local day, newest first: completed tasks plus logged occurrences of
 * repeating ones. Tasks deleted after completion stay in the history.
 */
export function completionsByDay(
  state: State, toLocalDate: ToLocalDate = deviceLocalDate,
): Map<ISODate, HistoryEntry[]> {
  const entries = new Map<string, HistoryEntry>();
  for (const c of state.completions.values()) {
    if (c.deleted || c.completedAt === '') continue;
    const { taskId, title, projectId, dueDate, completedAt } = c;
    entries.set(`${taskId} ${completedAt}`, { taskId, title, projectId, dueDate, completedAt });
  }
  for (const t of state.tasks.values()) {
    if (t.completedAt === null) continue;
    entries.set(`${t.id} ${t.completedAt}`, {
      taskId: t.id, title: t.title, projectId: t.projectId, dueDate: t.due?.date ?? null, completedAt: t.completedAt,
    });
  }
  const sorted = [...entries.values()].sort((a, b) =>
    compareText(b.completedAt, a.completedAt) || compareText(a.taskId, b.taskId));
  const days = new Map<ISODate, HistoryEntry[]>();
  for (const entry of sorted) {
    const day = toLocalDate(entry.completedAt);
    const list = days.get(day);
    if (list) list.push(entry);
    else days.set(day, [entry]);
  }
  return days;
}

export interface Goals {
  daily: number;
  weekly: number;
  /** 0 = Sunday, 1 = Monday (default). */
  weekStart?: number;
}

export interface Streak {
  goal: number;
  /** Finished in the current day or week. */
  done: number;
  /** Periods in a row that met the goal. The running one only adds; it never breaks the streak. */
  current: number;
  best: number;
}

/** A goal of 0 is off and has no streak. */
export function streaks(
  state: State, now: Now, goals: Goals, toLocalDate: ToLocalDate = deviceLocalDate,
): { daily: Streak; weekly: Streak } {
  const weekStart = goals.weekStart ?? 1;
  const startOfWeek = (d: ISODate): ISODate => addDays(d, -((weekday(d) - weekStart + 7) % 7));
  const perDay = new Map<ISODate, number>();
  const perWeek = new Map<ISODate, number>();
  for (const [day, entries] of completionsByDay(state, toLocalDate)) {
    const week = startOfWeek(day);
    perDay.set(day, entries.length);
    perWeek.set(week, (perWeek.get(week) ?? 0) + entries.length);
  }
  return {
    daily: streak(perDay, now.date, goals.daily, 1),
    weekly: streak(perWeek, startOfWeek(now.date), goals.weekly, 7),
  };
}

function streak(counts: ReadonlyMap<ISODate, number>, period: ISODate, goal: number, step: number): Streak {
  const done = counts.get(period) ?? 0;
  if (goal <= 0) return { goal, done, current: 0, best: 0 };
  const met = (d: ISODate): boolean => (counts.get(d) ?? 0) >= goal;

  let current = met(period) ? 1 : 0;
  for (let d = addDays(period, -step); met(d); d = addDays(d, -step)) current++;

  let best = current;
  let run = 0;
  let previous: ISODate | null = null;
  for (const d of [...counts.keys()].filter(met).sort()) {
    run = previous !== null && addDays(previous, step) === d ? run + 1 : 1;
    best = Math.max(best, run);
    previous = d;
  }
  return { goal, done, current, best };
}
