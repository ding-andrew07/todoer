/** Maps Todoist API v1 data to patches. Pure: fetching lives in packages/importer. */
import { parseDue, type Now } from './dates.ts';
import { orderBetween } from './order.ts';
import { nameOrUntitled } from './store.ts';
import type { ClockSource } from './store.ts';
import type { Alert, Due, Id, ISODate, Layout, Patch, Priority, Project, Section, Task, ViewOptions } from './types.ts';

// Todoist's shapes. Fields that newer or older accounts may leave out are optional.
export interface TodoistDue {
  date: string;
  string?: string | null;
  lang?: string;
  is_recurring?: boolean;
  timezone?: string | null;
}
export interface TodoistItem {
  id: string;
  content: string;
  description?: string | null;
  project_id: string;
  section_id?: string | null;
  parent_id?: string | null;
  child_order?: number;
  order_key?: string | null;
  priority?: number;
  due?: TodoistDue | null;
  deadline?: { date: string; lang?: string } | null;
  duration?: { amount: number; unit: string } | null;
  labels?: string[];
  is_collapsed?: boolean;
  is_deleted?: boolean;
  checked?: boolean;
  added_at?: string | null;
  updated_at?: string | null;
  completed_at?: string | null;
  responsible_uid?: string | null;
  note_count?: number;
  day_order?: number;
}
export interface TodoistProject {
  id: string;
  name: string;
  description?: string | null;
  color?: string;
  icon?: string | null;
  parent_id?: string | null;
  child_order?: number;
  order_key?: string | null;
  view_style?: string;
  is_favorite?: boolean;
  is_archived?: boolean;
  is_deleted?: boolean;
  inbox_project?: boolean;
  updated_at?: string | null;
}
export interface TodoistSection {
  id: string;
  name: string;
  description?: string | null;
  project_id: string;
  section_order?: number;
  order_key?: string | null;
  is_collapsed?: boolean;
  is_archived?: boolean;
  is_deleted?: boolean;
  archived_at?: string | null;
  updated_at?: string | null;
}
export interface TodoistReminder {
  id: string;
  item_id: string;
  type: string;
  minute_offset?: number | null;
  due?: TodoistDue | null;
  is_deleted?: boolean;
}
export interface TodoistViewOptions {
  view_type: string;
  object_id?: string | null;
  filtered_by?: string | null;
  deadline?: string | null;
  grouped_by?: string | null;
  sorted_by?: string | null;
  sort_order?: string | null;
  show_completed_tasks?: boolean;
  is_deleted?: boolean;
}
export interface TodoistNote {
  id: string;
  item_id?: string;
  project_id?: string;
  is_deleted?: boolean;
}
export interface TodoistSync {
  projects: TodoistProject[];
  sections: TodoistSection[];
  items: TodoistItem[];
  reminders?: TodoistReminder[];
  notes?: TodoistNote[];
  project_notes?: TodoistNote[];
  view_options?: TodoistViewOptions[];
  user?: { joined_at?: string; tz_info?: { timezone?: string } };
}

/** source = imported + the sum of skipped. */
export interface ImportCount {
  source: number;
  imported: number;
  skipped: Record<string, number>;
}
export type ImportCounts = Record<'projects' | 'sections' | 'openTasks' | 'completedTasks' | 'alerts', ImportCount>;
export interface ImportWarning {
  kind: WarningKind;
  message: string;
  count: number;
  /** Todoist ids of what is affected; never text, so a report is safe to print. */
  ids: string[];
}
export interface ImportReport {
  counts: ImportCounts;
  keptAsReminders: number;
  warnings: ImportWarning[];
}
export interface ImportOptions {
  clock: Pick<ClockSource, 'next'>;
  now: Now;
  /** Project names left out together with everything inside them. */
  skipProjects?: string[];
  /** IANA zone that `now` is in. Defaults to this device's zone. */
  timeZone?: string;
}

const WARNINGS = {
  labels: 'tasks lost their labels',
  comments: 'tasks or projects have comments that were not imported',
  durations: 'tasks lost their duration',
  assignees: 'tasks lost their assignee',
  sectionDescriptions: 'sections lost their description',
  unknownDueText: 'repeating tasks have date text that is not understood; text and date were kept, but they cannot repeat',
  ruleTime: 'repeating tasks say a different time in their text than their next date has in this time zone',
  badDate: 'tasks had an unreadable date or deadline, which was left empty',
  repeatingAlerts: 'repeating alerts became a single alert',
  missingParent: 'items lost their parent because it was not imported',
  missingSection: 'tasks lost their section because it was not imported',
  missingProject: 'open tasks moved to the Inbox because their project was not found',
  archivedProject: 'completed tasks were put in the project "Archived in Todoist" because their project is no longer listed',
  missingTimestamp: 'tasks had no created or completed time, so another known time was used',
  viewSettings: 'projects lost a table layout, a filter, or a grouping or sorting that is not available',
  timeZone: 'the Todoist account uses another time zone than this device; fixed times follow this device',
} as const;
export type WarningKind = keyof typeof WARNINGS;

const PREFIX = 'td-';
const ARCHIVE_ID = `${PREFIX}archived-projects`;
const DATE = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

export function mapTodoist(
  sync: TodoistSync,
  completed: TodoistItem[],
  options: ImportOptions,
): { patches: Patch[]; report: ImportReport } {
  const { clock, now } = options;
  const zone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const accountZone = sync.user?.tz_info?.timezone;
  const counts: ImportCounts = {
    projects: newCount(), sections: newCount(), openTasks: newCount(), completedTasks: newCount(), alerts: newCount(),
  };
  const warnings = new Map<WarningKind, Set<string>>();
  const warn = (kind: WarningKind, id: string): void => {
    warnings.set(kind, (warnings.get(kind) ?? new Set()).add(id));
  };
  const nowIso = new Date(wallToMs(now.date, now.time, zone)).toISOString();
  const patches: Patch[] = [];
  if (accountZone && !sameZone(accountZone, zone, Date.parse(nowIso))) warn('timeZone', 'account');

  // Projects
  const rawProjects = new Map(sync.projects.map((p) => [p.id, p]));
  const skipNames = new Set((options.skipProjects ?? []).map((name) => name.trim()));
  const skippedProjects = new Set<string>();
  const projects: TodoistProject[] = [];
  for (const p of sync.projects) {
    const chain = [p, ...ancestors(p, rawProjects)];
    const reason = p.is_deleted ? 'deleted'
      : chain.some((c) => skipNames.has(c.name.trim())) ? 'in a project that is left out'
      : null;
    if (reason) skippedProjects.add(p.id);
    else projects.push(p);
    tally(counts.projects, reason);
  }
  const projectParent = resolveParents(projects, warn);
  const projectOrder = assignOrder(projects, (p) => projectParent.get(p.id) ?? '', (p) => p.child_order);
  const views = new Map((sync.view_options ?? [])
    .filter((v) => v.view_type.toLowerCase() === 'project' && v.object_id && !v.is_deleted).map((v) => [v.object_id!, v]));
  for (const p of projects) {
    const fields: Omit<Project, 'id'> = {
      name: nameOrUntitled(p.name),
      description: p.description ?? '',
      color: p.color ?? 'charcoal',
      icon: p.icon ?? '',
      parentId: ref(projectParent.get(p.id)),
      order: projectOrder.get(p.id)!,
      favorite: p.is_favorite ?? false,
      isInbox: p.inbox_project ?? false,
      view: mapView(p, views.get(p.id), warn),
      archivedAt: p.is_archived ? toIso(p.updated_at) ?? nowIso : null,
      deleted: false,
    };
    patches.push({ type: 'project', id: PREFIX + p.id, fields, clock: clock.next() });
  }
  const projectIds = new Set(projects.map((p) => p.id));
  const inbox = projects.find((p) => p.inbox_project);

  // Sections
  const sections: TodoistSection[] = [];
  for (const s of sync.sections) {
    const reason = s.is_deleted ? 'deleted'
      : skippedProjects.has(s.project_id) ? 'in a project that is left out'
      : !projectIds.has(s.project_id) ? 'project not found'
      : null;
    if (!reason) sections.push(s);
    tally(counts.sections, reason);
  }
  const sectionOrder = assignOrder(sections, (s) => s.project_id, (s) => s.section_order);
  for (const s of sections) {
    if (s.description) warn('sectionDescriptions', s.id);
    const fields: Omit<Section, 'id'> = {
      projectId: PREFIX + s.project_id,
      name: nameOrUntitled(s.name),
      order: sectionOrder.get(s.id)!,
      collapsed: s.is_collapsed ?? false,
      people: false,
      archivedAt: s.is_archived ? toIso(s.archived_at) ?? toIso(s.updated_at) ?? nowIso : null,
      deleted: false,
    };
    patches.push({ type: 'section', id: PREFIX + s.id, fields, clock: clock.next() });
  }
  const sectionProject = new Map(sections.map((s) => [s.id, s.project_id]));

  // Tasks: open ones first, so an item that shows up in both lists keeps its current state.
  type Placed = { raw: TodoistItem; id: string; done: boolean; projectId: Id; sectionId: string | null; parent_id: string | null };
  const placed = new Map<string, Placed>();
  let archiveTime: string | null = null;
  const inputs = [
    ...sync.items.map((raw) => ({ raw, done: raw.checked ?? false })),
    ...completed.map((raw) => ({ raw, done: true })),
  ];
  for (const { raw, done } of inputs) {
    const count = done ? counts.completedTasks : counts.openTasks;
    const known = projectIds.has(raw.project_id);
    const reason = raw.is_deleted ? 'deleted'
      : placed.has(raw.id) ? 'listed twice'
      : skippedProjects.has(raw.project_id) ? 'in a project that is left out'
      : !known && !done && !inbox ? 'project not found'
      : null;
    tally(count, reason);
    if (reason) continue;

    let projectId = PREFIX + raw.project_id;
    if (!known && done) {
      warn('archivedProject', raw.id);
      projectId = ARCHIVE_ID;
      const at = toIso(raw.completed_at) ?? nowIso;
      if (!archiveTime || at > archiveTime) archiveTime = at;
    } else if (!known) {
      warn('missingProject', raw.id);
      projectId = PREFIX + inbox!.id;
    }
    const inSection = raw.section_id && sectionProject.get(raw.section_id) === raw.project_id;
    if (raw.section_id && !inSection) warn('missingSection', raw.id);
    placed.set(raw.id, {
      raw, id: raw.id, done, projectId, sectionId: inSection ? raw.section_id! : null, parent_id: raw.parent_id ?? null,
    });
  }
  if (archiveTime) {
    const fields: Omit<Project, 'id'> = {
      name: 'Archived in Todoist',
      description: '',
      color: 'charcoal',
      icon: '',
      parentId: null,
      order: orderBetween(lastOf(projectOrder.values()), null),
      favorite: false,
      isInbox: false,
      view: mapView({ id: ARCHIVE_ID, name: '' }, undefined, warn),
      archivedAt: archiveTime,
      deleted: false,
    };
    patches.push({ type: 'project', id: ARCHIVE_ID, fields, clock: clock.next() });
  }

  const tasks = [...placed.values()];
  const taskParent = resolveParents(tasks, warn);
  // Completed tasks go last, so the order of open tasks never depends on how much history there is.
  const taskOrder = assignOrder(
    [...tasks.filter((t) => !t.done), ...tasks.filter((t) => t.done)].map((t) => ({ id: t.id, order_key: t.raw.order_key, t })),
    // A subtask is shown under its parent, whatever section it names itself.
    ({ t }) => taskParent.get(t.id) ?? `${t.projectId}/${t.sectionId ?? ''}`,
    ({ t }) => t.raw.child_order,
    ({ t }) => t.done,
  );
  const alerts = mapAlerts(sync.reminders ?? [], placed, zone, counts.alerts, warn);
  const dues = new Map(tasks.map((t) => [t.id, mapDue(t.raw, now, zone, warn)]));

  // The user keeps overdue one-off tasks around as reminders. Repeating ones stay as they are and show as missed.
  const kept = tasks
    .filter((t) => {
      const due = dues.get(t.id);
      return !t.done && due && !due.recurring && due.date.slice(0, 10) < now.date;
    })
    .sort((a, b) => compare(dues.get(a.id)!.date, dues.get(b.id)!.date));
  const reminderOrder = new Map<string, string>();
  let last: string | null = null;
  for (const t of kept) reminderOrder.set(t.id, (last = orderBetween(last, null)));

  for (const t of tasks) {
    const { raw } = t;
    if (raw.labels?.length) warn('labels', raw.id);
    if (raw.duration) warn('durations', raw.id);
    if (raw.responsible_uid) warn('assignees', raw.id);
    if (raw.note_count) warn('comments', raw.id);
    const deadline = raw.deadline ? readDate(raw.deadline.date, null, zone)?.slice(0, 10) ?? null : null;
    if (raw.deadline && !deadline) warn('badDate', raw.id);
    const added = toIso(raw.added_at);
    const finished = t.done ? toIso(raw.completed_at) : null;
    if (!added || (t.done && !finished)) warn('missingTimestamp', raw.id);
    const fields: Omit<Task, 'id'> = {
      title: raw.content,
      description: raw.description ?? '',
      projectId: t.projectId,
      sectionId: ref(t.sectionId),
      parentId: ref(taskParent.get(t.id)),
      order: taskOrder.get(t.id)!,
      priority: mapPriority(raw.priority),
      due: reminderOrder.has(t.id) ? null : dues.get(t.id) ?? null,
      deadline,
      alerts: (alerts.get(t.id) ?? []).filter((a) => a.type === 'absolute' || !reminderOrder.has(t.id)),
      reminder: reminderOrder.has(t.id),
      reminderOrder: reminderOrder.get(t.id) ?? null,
      homeOrder: null,
      keepInTouch: null,
      collapsed: raw.is_collapsed ?? false,
      completedAt: t.done ? finished ?? toIso(raw.updated_at) ?? added ?? nowIso : null,
      createdAt: added ?? finished ?? toIso(raw.updated_at) ?? nowIso,
      deleted: false,
    };
    patches.push({ type: 'task', id: PREFIX + t.id, fields, clock: clock.next() });
  }
  for (const note of sync.notes ?? []) {
    if (!note.is_deleted && note.item_id && placed.has(note.item_id)) warn('comments', note.item_id);
  }
  for (const note of sync.project_notes ?? []) {
    if (!note.is_deleted && note.project_id && projectIds.has(note.project_id)) warn('comments', note.project_id);
  }

  return {
    patches,
    report: {
      counts,
      keptAsReminders: kept.length,
      warnings: [...warnings].map(([kind, ids]) => ({ kind, message: WARNINGS[kind], count: ids.size, ids: [...ids] })),
    },
  };
}

type Warn = (kind: WarningKind, id: string) => void;

const newCount = (): ImportCount => ({ source: 0, imported: 0, skipped: {} });

function tally(count: ImportCount, skipReason: string | null): void {
  count.source++;
  if (skipReason) count.skipped[skipReason] = (count.skipped[skipReason] ?? 0) + 1;
  else count.imported++;
}

const ref = (id: string | null | undefined): Id | null => (id ? PREFIX + id : null);
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function lastOf(keys: Iterable<string>): string | null {
  let last: string | null = null;
  for (const key of keys) if (last === null || key > last) last = key;
  return last;
}

/** Parents from nearest to furthest; stops at a missing one or at a loop. */
function ancestors<T extends { id: string; parent_id?: string | null }>(item: T, all: Map<string, T>): T[] {
  const found: T[] = [];
  const seen = new Set([item.id]);
  for (let id = item.parent_id; id && !seen.has(id); ) {
    seen.add(id);
    const parent = all.get(id);
    if (!parent) break;
    found.push(parent);
    id = parent.parent_id;
  }
  return found;
}

/** Drops links to parents that were not imported, and the link that would close a loop. */
function resolveParents(items: { id: string; parent_id?: string | null }[], warn: Warn): Map<string, string> {
  const ids = new Set(items.map((item) => item.id));
  const parents = new Map<string, string>();
  for (const { id, parent_id } of items) {
    if (!parent_id) continue;
    let up: string | undefined = parent_id;
    while (up && up !== id) up = parents.get(up);
    if (ids.has(parent_id) && up !== id) parents.set(id, parent_id);
    else warn('missingParent', id);
  }
  return parents;
}

/** Fresh keys per sibling group, following order_key when the whole group has one and the older number otherwise. */
function assignOrder<T extends { id: string; order_key?: string | null }>(
  items: T[],
  groupOf: (item: T) => string,
  numberOf: (item: T) => number | undefined,
  isLater: (item: T) => boolean = () => false,
): Map<string, string> {
  const result = new Map<string, string>();
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = groupOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  for (const group of groups.values()) {
    let last: string | null = null;
    for (const later of [false, true]) {
      const part = group.filter((item) => isLater(item) === later);
      const keyed = part.every((item) => item.order_key);
      part.sort((a, b) => {
        if (keyed) return compare(a.order_key!, b.order_key!);
        const x = numberOf(a) ?? Number.MAX_SAFE_INTEGER;
        return x - (numberOf(b) ?? Number.MAX_SAFE_INTEGER);
      });
      for (const item of part) result.set(item.id, (last = orderBetween(last, null)));
    }
  }
  return result;
}

/** Todoist stores p1 as 4 and p4 as 1. */
function mapPriority(value: number | undefined): Priority {
  return value === 4 ? 1 : value === 3 ? 2 : value === 2 ? 3 : 4;
}

const GROUPS: Record<string, ViewOptions['groupBy']> = {
  due_date: 'date', deadline: 'deadline', priority: 'priority', added_date: 'created',
};
const SORTS: Record<string, ViewOptions['sortBy']> = {
  manual: 'manual', due_date: 'date', deadline: 'deadline', priority: 'priority', alphabetically: 'title', added_date: 'created',
};

function mapView(project: TodoistProject, view: TodoistViewOptions | undefined, warn: Warn): ViewOptions {
  const style = project.view_style?.toLowerCase() ?? 'list';
  const layout: Layout = style === 'board' || style === 'calendar' ? style : 'list';
  const groupBy = view?.grouped_by ? GROUPS[view.grouped_by.toLowerCase()] : 'none';
  const sortBy = view?.sorted_by ? SORTS[view.sorted_by.toLowerCase()] : 'manual';
  if ((style !== 'list' && layout === 'list') || !groupBy || !sortBy || view?.filtered_by || view?.deadline) {
    warn('viewSettings', project.id);
  }
  return {
    layout,
    showCompleted: view?.show_completed_tasks ?? false,
    groupBy: groupBy ?? 'none',
    sortBy: sortBy ?? 'manual',
    sortDir: view?.sort_order?.toLowerCase() === 'desc' ? 'desc' : 'asc',
    filterPriority: [],
    filterDue: 'all',
    filterDeadline: 'all',
  };
}

function mapDue(raw: TodoistItem, now: Now, zone: string, warn: Warn): Due | null {
  if (!raw.due) return null;
  const date = readDate(raw.due.date, raw.due.timezone, zone);
  if (!date) {
    warn('badDate', raw.id);
    return null;
  }
  const recurring = raw.due.is_recurring ?? false;
  const string = raw.due.string || date.replace('T', ' ');
  if (recurring) {
    // Read at two times of day: "every 2 hours" gives different answers and so names no fixed time.
    const [time, other] = ['00:00', '12:34'].map((t) => {
      const rule = parseDue(string, { date: now.date, time: t });
      return rule?.recurring ? rule.date.slice(10) : null;
    });
    if (time === null) warn('unknownDueText', raw.id);
    else if (time && time === other && time !== date.slice(10)) warn('ruleTime', raw.id);
  }
  return { date, string, recurring };
}

function mapAlerts(
  reminders: TodoistReminder[],
  tasks: { has(id: string): boolean },
  zone: string,
  count: ImportCount,
  warn: Warn,
): Map<string, Alert[]> {
  const result = new Map<string, Alert[]>();
  for (const r of reminders) {
    const id = PREFIX + r.id;
    const at = r.type === 'absolute' && r.due ? readDate(r.due.date, r.due.timezone, zone) : null;
    let alert: Alert | null = null;
    if (r.type === 'relative' && typeof r.minute_offset === 'number') {
      alert = { id, type: 'relative', minutesBefore: r.minute_offset };
    } else if (at && at.length > 10) {
      alert = { id, type: 'absolute', at };
    }
    const reason = r.is_deleted ? 'deleted'
      : r.type === 'location' ? 'location alert'
      : !tasks.has(r.item_id) ? 'task not imported'
      : !alert ? 'no usable time'
      : null;
    tally(count, reason);
    if (reason || !alert) continue;
    if (alert.type === 'absolute' && r.due?.is_recurring) warn('repeatingAlerts', r.item_id);
    result.set(r.item_id, [...(result.get(r.item_id) ?? []), alert]);
  }
  return result;
}

/** Todoist date text to a local ISODate or ISODateTime, or null when unreadable. */
function readDate(text: string | undefined, sourceZone: string | null | undefined, zone: string): string | null {
  const match = DATE.exec(text ?? '');
  if (!match) return null;
  const [, date = '', time, offset] = match;
  if (!isRealDate(date)) return null;
  if (!time) return date;
  if (offset) {
    const ms = Date.parse(`${date}T${time}:00${offset.replace(/^([+-]\d{2})(\d{2})$/, '$1:$2')}`);
    return Number.isNaN(ms) ? null : msToWall(ms, zone);
  }
  if (Number.isNaN(Date.parse(`${date}T${time}:00Z`))) return null;
  return sourceZone && isZone(sourceZone) ? msToWall(wallToMs(date, time, sourceZone), zone) : `${date}T${time}`;
}

function isRealDate(date: ISODate): boolean {
  const ms = Date.parse(`${date}T00:00:00Z`);
  // Some engines roll Feb 30 over to March instead of rejecting it.
  return !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(date);
}

function toIso(text: string | null | undefined): string | null {
  const ms = Date.parse(text ?? '');
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function msToWall(ms: number, zone: string): string {
  let format = formatters.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    });
    formatters.set(zone, format);
  }
  const parts = Object.fromEntries(format.formatToParts(ms).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** The instant a wall clock in `zone` shows this time. A time skipped by a clock change moves forward by the gap. */
function wallToMs(date: ISODate, time: string, zone: string): number {
  const wanted = Date.parse(`${date}T${time}:00Z`);
  const offsetAt = (ms: number): number => Date.parse(`${msToWall(ms, zone)}:00Z`) - ms;
  const day = 86_400_000;
  // The offset is one of those in force just before or just after; the earlier one wins when both fit.
  const before = wanted - offsetAt(wanted - day);
  const after = wanted - offsetAt(wanted + day);
  return offsetAt(before) === wanted - before ? before : offsetAt(after) === wanted - after ? after : before;
}

function isZone(zone: string): boolean {
  try {
    msToWall(0, zone);
    return true;
  } catch {
    return false;
  }
}

/** Compares offsets half a year apart, since one zone can go by several names. */
function sameZone(a: string, b: string, ms: number): boolean {
  const checks = [ms, ms + 182 * 86_400_000];
  // Todoist can report a plain offset such as "GMT +8:00" instead of a zone name.
  const offset = /^GMT ?([+-])(\d{1,2}):(\d{2})$/.exec(a);
  if (offset) {
    const shift = (offset[1] === '-' ? -1 : 1) * (+offset[2]! * 60 + +offset[3]!) * 60_000;
    return checks.every((t) => msToWall(t + shift, 'UTC') === msToWall(t, b));
  }
  if (!isZone(a)) return false;
  return checks.every((t) => msToWall(t, a) === msToWall(t, b));
}
