import type { Now } from './dates.ts';
import { orderBetween } from './order.ts';
import type {
  Alert, Clock, ContactKind, Due, Entities, EntityType, Id, ISODate, Patch, Priority, Project, Section, State, Task, ViewOptions,
} from './types.ts';
import { nextDueIn, toMoment } from './zones.ts';

// ---------- State and merging ----------

export const DEFAULT_VIEW: ViewOptions = {
  layout: 'list',
  showCompleted: false,
  groupBy: 'none',
  sortBy: 'manual',
  sortDir: 'asc',
  filterPriority: [],
  filterDue: 'all',
  filterDeadline: 'all',
};

const DEFAULT_ORDER = 'V';

const DEFAULTS: { [T in EntityType]: Omit<Entities[T], 'id'> } = {
  task: {
    title: '', description: '', projectId: '', sectionId: null, parentId: null, order: DEFAULT_ORDER, priority: 4,
    due: null, deadline: null, alerts: [], reminder: false, reminderOrder: null, homeOrder: null, keepInTouch: null, collapsed: false,
    completedAt: null, createdAt: '', deleted: false,
  },
  project: {
    name: '', description: '', color: 'charcoal', icon: '', parentId: null, order: DEFAULT_ORDER, favorite: false,
    isInbox: false, view: DEFAULT_VIEW, archivedAt: null, deleted: false,
  },
  section: {
    projectId: '', name: '', order: DEFAULT_ORDER, collapsed: false, people: false, archivedAt: null, deleted: false,
  },
  completion: { taskId: '', title: '', projectId: '', dueDate: null, completedAt: '', deleted: false },
  contact: { personId: '', date: '', kind: 'met', note: '', createdAt: '', deleted: false },
};

const COLLECTION = {
  task: 'tasks', project: 'projects', section: 'sections', completion: 'completions', contact: 'contacts',
} as const satisfies Record<EntityType, keyof State>;

export function emptyState(): State {
  return { tasks: new Map(), projects: new Map(), sections: new Map(), completions: new Map(), contacts: new Map(), clocks: new Map() };
}

/** Views stored before an option existed lack it; filled in here, so nothing else has to know. */
function upgraded(type: EntityType, field: string, value: unknown): unknown {
  if (type !== 'project' || field !== 'view' || value === null || typeof value !== 'object') return value;
  return Object.keys(DEFAULT_VIEW).every((key) => Object.hasOwn(value, key)) ? value : { ...DEFAULT_VIEW, ...value };
}

/** JSON with sorted keys, so equal values always serialize the same on every device. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v);
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  return canonical(a) === canonical(b);
}

/** Copies each collection at most once, on first write, so untouched ones keep their identity. */
class Draft {
  state: State;
  private readonly copied = new Set<keyof State>();

  constructor(state: State) {
    this.state = state;
  }

  private own<K extends keyof State>(key: K): State[K] {
    if (!this.copied.has(key)) {
      this.copied.add(key);
      this.state = { ...this.state, [key]: new Map(this.state[key] as Map<string, unknown>) };
    }
    return this.state[key];
  }

  merge(patch: Patch): void {
    // Data from a newer version may carry an entity type this one does not know.
    if (!Object.hasOwn(COLLECTION, patch.type)) return;
    const collection = COLLECTION[patch.type];
    const existing = this.state[collection].get(patch.id) as Record<string, unknown> | undefined;
    let next: Record<string, unknown> | null = existing ? null : { ...DEFAULTS[patch.type], id: patch.id };

    for (const [field, raw] of Object.entries(patch.fields)) {
      if (raw === undefined || field === 'id' || field === '__proto__') continue;
      const value = upgraded(patch.type, field, raw);
      const key = `${patch.type}:${patch.id}:${field}`;
      const current = this.state.clocks.get(key);
      const held = (next ?? existing!)[field];
      if (current !== undefined) {
        if (patch.clock < current) continue;
        if (patch.clock === current && canonical(value) <= canonical(held)) continue;
      }
      this.own('clocks').set(key, patch.clock);
      if (!Object.is(held, value)) {
        next ??= { ...existing };
        next[field] = value;
      }
    }
    if (next) (this.own(collection) as Map<Id, unknown>).set(patch.id, next);
  }
}

/** Last writer wins per field. Order and repetition of patches do not matter. */
export function applyPatches(state: State, patches: readonly Patch[]): State {
  const draft = new Draft(state);
  for (const patch of patches) draft.merge(patch);
  return draft.state;
}

export class ClockSource {
  private readonly deviceId: string;
  private readonly nowMs: () => number;
  private ms = 0;
  private counter = -1;

  constructor(deviceId: string, nowMs: () => number) {
    this.deviceId = deviceId;
    this.nowMs = nowMs;
  }

  next(): Clock {
    const wall = Math.floor(this.nowMs());
    if (wall > this.ms) {
      this.ms = wall;
      this.counter = 0;
    } else if (++this.counter > 99999) {
      this.ms++;
      this.counter = 0;
    }
    return `${String(this.ms).padStart(15, '0')}-${String(this.counter).padStart(5, '0')}-${this.deviceId}`;
  }

  /** Makes every later next() sort after c, even when this device's wall clock is behind. */
  observe(c: Clock): void {
    const match = /^(\d{15})-(\d{5})-/.exec(c);
    if (!match) return;
    const ms = Number(match[1]);
    const counter = Number(match[2]);
    if (ms > this.ms || (ms === this.ms && counter > this.counter)) {
      this.ms = ms;
      this.counter = counter;
    }
  }
}

/**
 * Gives patches new clocks, so they win over everything already in the state, including edits from
 * other devices. For undo use undoPatches, which leaves those alone.
 */
export function restamp(patches: readonly Patch[], clock: ClockSource): Patch[] {
  return patches.map((patch) => ({ ...patch, clock: clock.next() }));
}

const PLACE_FIELDS = ['projectId', 'sectionId', 'parentId', 'order'];

/**
 * The patches that undo a finished command now, after any number of later steps. Only values the
 * command wrote and that still stand are restored, so a change made since on another device survives.
 */
export function undoPatches(state: State, done: Pick<Result, 'patches' | 'undo'>, clock: ClockSource): Patch[] {
  const written = new Map<string, unknown>();
  for (const { type, id, fields } of done.patches) {
    for (const [field, value] of Object.entries(fields)) written.set(`${type}:${id}:${field}`, value);
  }
  const out: Patch[] = [];
  for (const patch of done.undo) {
    const { type, id } = patch;
    const entity = state[COLLECTION[type]].get(id) as Record<string, unknown> | undefined;
    if (!entity) continue;
    const stands = (field: string): boolean => sameValue(entity[field], written.get(`${type}:${id}:${field}`));
    let fields = Object.entries(patch.fields);
    // Where a task lives is one value in several fields: half of it would name a place nobody chose.
    const place = fields.filter(([f]) => type === 'task' && PLACE_FIELDS.includes(f) && f !== 'order');
    const placeStands = place.every(([f]) => stands(f));
    fields = fields.filter(([f]) =>
      place.length > 0 && PLACE_FIELDS.includes(f) ? placeStands : stands(f));
    if (fields.length > 0) out.push({ type, id, fields: Object.fromEntries(fields), clock: clock.next() } as Patch);
  }
  return out;
}

// ---------- Where things live ----------
// Concurrent edits can leave a parent deleted, a project missing or two items inside each other.
// These helpers define one place for every item in such cases, so nothing disappears from view.

interface Nested {
  id: Id;
  parentId: Id | null;
  deleted: boolean;
}

/** The parent, or null when it is gone. A cycle is cut at its smallest id. */
export function liveParent<T extends Nested>(items: ReadonlyMap<Id, T>, item: T): T | null {
  const up = (from: T): T | null => {
    const parent = from.parentId === null ? undefined : items.get(from.parentId);
    return parent && !parent.deleted ? parent : null;
  };
  const parent = up(item);
  const seen = new Set<Id>();
  let smallest = item.id;
  for (let at = parent; at && !seen.has(at.id); at = up(at)) {
    if (at.id === item.id) return smallest === item.id ? null : parent;
    seen.add(at.id);
    if (at.id < smallest) smallest = at.id;
  }
  return parent;
}

/** From the item itself up to its root. */
export function lineage<T extends Nested>(items: ReadonlyMap<Id, T>, item: T): T[] {
  const path = [item];
  for (let at = liveParent(items, item); at; at = liveParent(items, at)) path.push(at);
  return path;
}

export function inboxId(state: State): Id | null {
  let found: Id | null = null;
  for (const p of state.projects.values()) {
    if (p.isInbox && !p.deleted && (found === null || p.id < found)) found = p.id;
  }
  return found;
}

export interface Place {
  projectId: Id;
  sectionId: Id | null;
  parentId: Id | null;
}

/** Subtasks live where their root task lives; tasks of a missing project live in the Inbox. */
export function locate(state: State, task: Task): Place {
  const path = lineage(state.tasks, task);
  const root = path[path.length - 1]!;
  const parentId = path[1]?.id ?? null;
  const section = root.sectionId === null ? undefined : state.sections.get(root.sectionId);
  const inSection = section && !section.deleted ? section : null;
  const projectId = inSection?.projectId ?? root.projectId;
  const project = state.projects.get(projectId);
  if (project && !project.deleted) return { projectId, sectionId: inSection?.id ?? null, parentId };
  return { projectId: inboxId(state) ?? projectId, sectionId: null, parentId };
}

/**
 * People are the open top-level tasks of a section that is used for people. They are never finished;
 * their subtasks are what to do next time.
 */
export function isPerson(state: State, task: Task): boolean {
  if (task.deleted || task.completedAt !== null) return false;
  const { sectionId, parentId } = locate(state, task);
  return parentId === null && sectionId !== null && state.sections.get(sectionId)!.people;
}

export function compareOrder(a: { id: Id; order: string }, b: { id: Id; order: string }): number {
  if (a.order !== b.order) return a.order < b.order ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Tasks kept as reminders, in the order shown on Home. Never-ordered ones come last. */
export function sortReminders(tasks: readonly Task[]): Task[] {
  return [...tasks].sort((a, b) => {
    if (a.reminderOrder === null || b.reminderOrder === null) {
      if (a.reminderOrder === b.reminderOrder) return compareOrder(a, b);
      return a.reminderOrder === null ? 1 : -1;
    }
    return compareOrder({ id: a.id, order: a.reminderOrder }, { id: b.id, order: b.reminderOrder });
  });
}

/**
 * Brings back what was deleted along with a project or section although another device, unknown to the one
 * deleting, had moved it out or did so later. For clients to run once they have received everything; running
 * it on several of them does no harm.
 */
export function movedAway(state: State, clock: ClockSource): Patch[] {
  const deletedAt = (type: EntityType, id: Id): Clock => state.clocks.get(`${type}:${id}:deleted`) ?? '';
  const isLive = (projectId: Id): boolean => state.projects.get(projectId)?.deleted === false;
  const withProject = new Set([...state.projects.values()].filter((p) => p.deleted).map((p) => deletedAt('project', p.id)));
  const sections = [...state.sections.values()].filter((s) => s.deleted);
  const withSection = new Map(sections.map((s) => [deletedAt('section', s.id), s.id]));
  if (withProject.size + withSection.size === 0) return [];
  const back = (type: 'task' | 'section', id: Id): Patch => ({ type, id, fields: { deleted: false }, clock: clock.next() });
  return [
    ...sections.filter((s) => withProject.has(deletedAt('section', s.id)) && isLive(s.projectId)).map((s) => back('section', s.id)),
    ...[...state.tasks.values()].filter((t) => {
      if (!t.deleted || !isLive(t.projectId)) return false;
      const at = deletedAt('task', t.id);
      return withProject.has(at) || (withSection.has(at) && withSection.get(at) !== t.sectionId);
    }).map((t) => back('task', t.id)),
  ];
}

/** What a reminder cannot keep: a date, and the alerts counted from it. */
const undated = (alerts: readonly Alert[]): { due: null; alerts: Alert[] } =>
  ({ due: null, alerts: alerts.filter((a) => a.type !== 'relative') });

// ---------- Deleted things ----------
// Nothing is ever erased, only marked, so all of it can come back.

export interface Deleted {
  type: 'task' | 'project' | 'section';
  id: Id;
  /** Name or title. */
  name: string;
  /** In ms since 1970. */
  at: number;
  /** All that went with it and comes back with it, itself included. */
  items: { type: 'task' | 'project' | 'section'; id: Id }[];
}

/** Deleting a task and its subtasks takes a few milliseconds; two deletions by hand are further apart. */
const ONE_ACT_MS = 500;

const actOf = (clock: Clock): { ms: number; device: string } => ({ ms: Number(clock.slice(0, 15)), device: clock.slice(22) });
const isOneAct = (a: Clock, b: Clock): boolean => {
  const [x, y] = [actOf(a), actOf(b)];
  return x.device === y.device && Math.abs(x.ms - y.ms) <= ONE_ACT_MS;
};

/**
 * What was deleted, newest first. A project or section has one entry with everything that was in it, and
 * a task one with the subtasks that went along. Extra Inboxes are left out: two devices had made one each.
 */
export function deletedItems(state: State): Deleted[] {
  const clockOf = (type: EntityType, id: Id): Clock => state.clocks.get(`${type}:${id}:deleted`) ?? '';
  const out: Deleted[] = [];
  // Everything deleted along with a project or section has its very clock: see deleteWithTasks.
  const acts = new Map<Clock, Deleted>();
  const entry = (type: Deleted['type'], id: Id, name: string, clock: Clock): Deleted => {
    const made: Deleted = { type, id, name, at: actOf(clock).ms, items: [{ type, id }] };
    out.push(made);
    return made;
  };
  const gone = [...state.projects.values()].filter((p) => p.deleted && !p.isInbox);
  const goneIds = new Map(gone.map((p) => [p.id, clockOf('project', p.id)]));
  const isRoot = (p: Project): boolean => p.parentId === null || goneIds.get(p.parentId) !== goneIds.get(p.id);
  for (const p of gone.filter(isRoot)) acts.set(goneIds.get(p.id)!, entry('project', p.id, p.name, goneIds.get(p.id)!));
  for (const p of gone.filter((q) => !isRoot(q))) acts.get(goneIds.get(p.id)!)?.items.push({ type: 'project', id: p.id });
  for (const s of state.sections.values()) {
    if (!s.deleted) continue;
    const clock = clockOf('section', s.id);
    const act = acts.get(clock);
    if (act) act.items.push({ type: 'section', id: s.id });
    else acts.set(clock, entry('section', s.id, s.name, clock));
  }

  const single = new Map<Id, Clock>();
  for (const t of state.tasks.values()) {
    if (!t.deleted) continue;
    const clock = clockOf('task', t.id);
    const act = acts.get(clock);
    if (act) act.items.push({ type: 'task', id: t.id });
    else single.set(t.id, clock);
  }
  const roots = new Map<Id, Deleted>();
  for (const [id, clock] of single) {
    let top = id;
    const seen = new Set([id]);
    for (;;) {
      const above = state.tasks.get(top)!.parentId;
      const aboveClock = above === null || seen.has(above) ? undefined : single.get(above);
      if (above === null || aboveClock === undefined || !isOneAct(aboveClock, clock)) break;
      seen.add(above);
      top = above;
    }
    let root = roots.get(top);
    if (!root) roots.set(top, (root = entry('task', top, state.tasks.get(top)!.title, single.get(top)!)));
    if (top !== id) root.items.push({ type: 'task', id });
  }
  return out.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
}

/**
 * Takes the dates off open reminders. Commands never leave one, but reminders from before that rule
 * have dates, and so does a task that got a date on one device and became a reminder on another.
 */
export function clearReminderDates(state: State, clock: ClockSource): Patch[] {
  return [...state.tasks.values()].filter((t) => t.reminder && t.due !== null && !t.deleted && t.completedAt === null)
    .map((t) => ({ type: 'task', id: t.id, fields: undated(t.alerts), clock: clock.next() }));
}

// ---------- Names ----------

/** Whether a project or section name shows nothing: empty, or only spaces and invisible characters. */
export const isBlankName = (name: string): boolean => /^[\s\p{Cc}\p{Default_Ignorable_Code_Point}]*$/u.test(name);

/** For copies of items that have a blank name from before those were refused. */
export const nameOrUntitled = (name: string): string => (isBlankName(name) ? 'Untitled' : name);

/** A new name to save, or undefined to keep the old one. */
const newName = (name: string | undefined): string | undefined =>
  (name === undefined || isBlankName(name) ? undefined : name);

// ---------- Commands ----------

export type Position = 'top' | 'bottom' | { before: Id } | { after: Id };

/**
 * Where a task goes. parentId wins over sectionId, which wins over projectId. With only a
 * before/after position the task joins that neighbour; parentId null alone lifts it to the top level.
 */
export interface Target {
  projectId?: Id;
  sectionId?: Id | null;
  parentId?: Id | null;
  /** Defaults to the bottom. */
  position?: Position;
}

export interface TaskFields {
  title?: string;
  description?: string;
  priority?: Priority;
  due?: Due | null;
  deadline?: Task['deadline'];
  alerts?: Alert[];
  collapsed?: boolean;
  /** Months, at least 1. */
  keepInTouch?: number | null;
}

export interface ContactFields {
  date?: ISODate;
  kind?: ContactKind;
  note?: string;
}

export interface ProjectFields {
  name?: string;
  description?: string;
  color?: string;
  icon?: string;
  favorite?: boolean;
  /** Merged into the current view options. */
  view?: Partial<ViewOptions>;
}

export type Command =
  | ({ type: 'task.add'; id?: Id; title: string; reminder?: boolean } & TaskFields & Target)
  | { type: 'task.update'; id: Id; fields: TaskFields }
  | ({ type: 'task.move'; id: Id } & Target)
  | { type: 'task.complete'; id: Id }
  | { type: 'task.reopen'; id: Id }
  | { type: 'task.delete'; id: Id }
  | { type: 'task.duplicate'; id: Id; copyId?: Id }
  | { type: 'task.setReminder'; id: Id; reminder: boolean }
  | { type: 'task.reorderReminder'; id: Id; position: Position }
  /** `among`: the other tasks of the same priority in that list on Home, in the order shown. */
  | { type: 'task.reorderHome'; id: Id; among: Id[]; position: Position }
  | ({ type: 'project.add'; id?: Id; name: string; parentId?: Id | null; isInbox?: boolean; position?: Position } & ProjectFields)
  | { type: 'project.update'; id: Id; fields: ProjectFields }
  | { type: 'project.move'; id: Id; parentId?: Id | null; position?: Position }
  | { type: 'project.archive'; id: Id }
  | { type: 'project.unarchive'; id: Id }
  | { type: 'project.delete'; id: Id }
  | { type: 'section.add'; id?: Id; projectId: Id; name: string; position?: Position }
  | { type: 'section.update'; id: Id; fields: { name?: string; collapsed?: boolean; people?: boolean } }
  | { type: 'section.move'; id: Id; projectId?: Id; position?: Position }
  | { type: 'section.duplicate'; id: Id; copyId?: Id }
  | { type: 'section.archive'; id: Id }
  | { type: 'section.unarchive'; id: Id }
  | { type: 'section.delete'; id: Id }
  | ({ type: 'contact.add'; id?: Id; personId: Id; date: ISODate; kind: ContactKind } & ContactFields)
  | { type: 'contact.update'; id: Id; fields: ContactFields }
  | { type: 'contact.delete'; id: Id }
  /** Brings back something deleted, with all that went with it: see deletedItems. */
  | { type: 'restore'; item: Pick<Deleted, 'type' | 'id'> }
  | { type: 'batch'; commands: Command[] };

export interface Ctx {
  now: Now;
  nowIso: string;
  clock: ClockSource;
  newId: () => Id;
  /** The zone of `now` and of all times in the state and command. Only needed for rules from other zones. */
  timeZone?: string;
}

export interface Result {
  state: State;
  patches: Patch[];
  undo: Patch[];
}

/**
 * Runs a command. One that cannot apply (missing target, cycle, deleting the Inbox, adding a project or section
 * with a blank name) changes nothing and returns no patches. An update with a blank name keeps the old name. To know the id of a new item, pass one: `id` when adding, `copyId` when duplicating.
 */
export function execute(state: State, command: Command, ctx: Ctx): Result {
  const tx = new Transaction(state, ctx);
  run(tx, command);
  return { state: tx.state, patches: tx.patches, undo: tx.undo() };
}

type Fields<T extends EntityType> = Partial<Omit<Entities[T], 'id'>>;

interface Before {
  type: EntityType;
  id: Id;
  created: boolean;
  fields: Record<string, unknown>;
}

class Transaction {
  readonly ctx: Ctx;
  readonly patches: Patch[] = [];
  private readonly draft: Draft;
  private clock: Clock | null = null;
  private readonly before = new Map<string, Before>();

  constructor(state: State, ctx: Ctx) {
    this.draft = new Draft(state);
    this.ctx = ctx;
  }

  get state(): State {
    return this.draft.state;
  }

  create<T extends EntityType>(type: T, id: Id, fields: Omit<Entities[T], 'id'>): void {
    this.before.set(`${type}:${id}`, { type, id, created: true, fields: {} });
    this.write(type, id, fields as Record<string, unknown>);
  }

  /**
   * Writes only the fields that differ, remembering what they were. With `whole` it writes all of
   * them, for fields that only make sense together and must win or lose a merge as one.
   */
  set<T extends EntityType>(type: T, id: Id, fields: Fields<T>, whole = false): void {
    const entity = this.state[COLLECTION[type]].get(id) as Record<string, unknown> | undefined;
    if (!entity) return;
    const changed = Object.entries(fields).filter(([f, v]) => v !== undefined && (whole || !sameValue(v, entity[f])));
    if (changed.length === 0) return;

    const key = `${type}:${id}`;
    let before = this.before.get(key);
    if (!before) this.before.set(key, (before = { type, id, created: false, fields: {} }));
    if (!before.created) {
      for (const [field] of changed) {
        if (!Object.hasOwn(before.fields, field)) before.fields[field] = entity[field];
      }
    }
    this.write(type, id, Object.fromEntries(changed));
  }

  /** Gives everything `run` writes one clock, which marks it as a single act: see movedAway. */
  asOne(items: readonly { type: EntityType; id: Id }[], run: () => void): void {
    for (const { type, id } of items) this.observe(type, id, Object.keys(DEFAULTS[type]));
    this.clock = this.ctx.clock.next();
    run();
    this.clock = null;
  }

  /** The value being replaced may come from a device whose clock runs ahead of ours. */
  private observe(type: EntityType, id: Id, fields: readonly string[]): void {
    for (const field of fields) {
      const current = this.state.clocks.get(`${type}:${id}:${field}`);
      if (current !== undefined) this.ctx.clock.observe(current);
    }
  }

  private write(type: EntityType, id: Id, fields: Record<string, unknown>): void {
    this.observe(type, id, Object.keys(fields));
    const patch = { type, id, fields, clock: this.clock ?? this.ctx.clock.next() } as Patch;
    this.patches.push(patch);
    this.draft.merge(patch);
  }

  undo(): Patch[] {
    return [...this.before.values()].map(({ type, id, created, fields }) =>
      ({ type, id, fields: created ? { deleted: true } : fields, clock: this.ctx.clock.next() }) as Patch);
  }
}

function run(tx: Transaction, c: Command): void {
  switch (c.type) {
    case 'batch':
      for (const command of c.commands) run(tx, command);
      return;
    case 'task.add': return addTask(tx, c);
    case 'task.update': {
      const { title, description, priority, due, deadline, alerts, collapsed, keepInTouch } = c.fields;
      const task = liveTask(tx, c.id);
      if (task) {
        tx.set('task', c.id, {
          title, description, priority, due: task.reminder && due ? undefined : due, deadline, alerts, collapsed, keepInTouch,
        });
      }
      return;
    }
    case 'task.move': return moveTask(tx, c.id, c);
    case 'task.complete': return completeTask(tx, c.id);
    case 'task.reopen': {
      const task = liveTask(tx, c.id);
      if (!task || task.completedAt === null) return;
      // An open subtask under a finished parent would be out of place, so parents reopen too.
      for (const t of lineage(tx.state.tasks, task)) tx.set('task', t.id, { completedAt: null });
      return;
    }
    case 'task.delete': {
      const task = liveTask(tx, c.id);
      if (task) for (const t of taskTree(tx.state, task)) tx.set('task', t.id, { deleted: true });
      return;
    }
    case 'task.duplicate': {
      const task = liveTask(tx, c.id);
      if (!task) return;
      const at = locate(tx.state, task);
      const copyId = c.copyId ?? tx.ctx.newId();
      if (tx.state.tasks.has(copyId)) return;
      const order = taskOrder(tx, at, { after: task.id }, copyId);
      copyTasks(tx, task, copyId, { ...at, order });
      return;
    }
    case 'task.setReminder': {
      const task = liveTask(tx, c.id);
      if (!task || task.reminder === c.reminder) return;
      const reminderOrder = c.reminder ? reminderOrderAt(tx, 'bottom', c.id) : null;
      tx.set('task', c.id, { reminder: c.reminder, reminderOrder, ...(c.reminder && undated(task.alerts)) });
      return;
    }
    case 'task.reorderReminder':
      if (!liveTask(tx, c.id)?.reminder || anchorOf(c.position) === c.id) return;
      tx.set('task', c.id, { reminderOrder: reminderOrderAt(tx, c.position, c.id) });
      return;
    case 'task.reorderHome': {
      if (!liveTask(tx, c.id) || anchorOf(c.position) === c.id) return;
      const siblings = c.among.filter((id) => id !== c.id).flatMap((id) => {
        const task = liveTask(tx, id);
        return task ? [{ id, order: task.homeOrder }] : [];
      });
      const homeOrder = orderAt(siblings, c.position, (id, order) => tx.set('task', id, { homeOrder: order }));
      tx.set('task', c.id, { homeOrder });
      return;
    }

    case 'project.add': return addProject(tx, c);
    case 'project.update': {
      const project = liveProject(tx, c.id);
      if (!project) return;
      const { name, description, color, icon, favorite, view } = c.fields;
      tx.set('project', c.id, {
        name: newName(name), description, color, icon, favorite, view: view && { ...project.view, ...view },
      });
      return;
    }
    case 'project.move': return moveProject(tx, c.id, c.parentId, c.position);
    case 'project.archive': {
      const project = liveProject(tx, c.id);
      if (!project || project.isInbox) return;
      for (const p of projectTree(tx.state, project)) {
        if (p.archivedAt === null) tx.set('project', p.id, { archivedAt: tx.ctx.nowIso });
      }
      return;
    }
    case 'project.unarchive': {
      const project = liveProject(tx, c.id);
      if (!project || project.archivedAt === null) return;
      // Subprojects archived on their own earlier stay archived.
      for (const p of projectTree(tx.state, project)) {
        if (p.archivedAt === project.archivedAt) tx.set('project', p.id, { archivedAt: null });
      }
      if (liveParent(tx.state.projects, project)?.archivedAt) moveProject(tx, project.id, null, 'bottom');
      return;
    }
    case 'project.delete': {
      const project = liveProject(tx, c.id);
      if (!project || project.isInbox) return;
      const ids = new Set(projectTree(tx.state, project).map((p) => p.id));
      const tasks = tasksWhere(tx.state, (at) => ids.has(at.projectId));
      const sections = [...tx.state.sections.values()].filter((s) => !s.deleted && ids.has(s.projectId));
      deleteWithTasks(tx, tasks, [
        ...sections.map(({ id }) => ({ type: 'section' as const, id })), ...[...ids].map((id) => ({ type: 'project' as const, id })),
      ]);
      return;
    }

    case 'section.add': {
      if (!liveProject(tx, c.projectId) || isBlankName(c.name)) return;
      const id = c.id ?? tx.ctx.newId();
      if (tx.state.sections.has(id)) return;
      const order = sectionOrder(tx, c.projectId, c.position, id);
      tx.create('section', id, { ...DEFAULTS.section, projectId: c.projectId, name: c.name, order });
      return;
    }
    case 'section.update':
      if (liveSection(tx, c.id)) {
        tx.set('section', c.id, { name: newName(c.fields.name), collapsed: c.fields.collapsed, people: c.fields.people });
      }
      return;
    case 'section.move': {
      const section = liveSection(tx, c.id);
      if (!section || anchorOf(c.position) === c.id) return;
      const anchor = tx.state.sections.get(anchorOf(c.position) ?? '');
      const projectId = c.projectId ?? anchor?.projectId ?? section.projectId;
      if (!liveProject(tx, projectId)) return;
      const tasks = tasksWhere(tx.state, (at) => at.sectionId === c.id);
      tx.set('section', c.id, { projectId, order: sectionOrder(tx, projectId, c.position, c.id) });
      const moved = projectId !== section.projectId;
      for (const t of tasks) tx.set('task', t.id, { projectId, sectionId: c.id }, moved);
      return;
    }
    case 'section.duplicate': {
      const section = liveSection(tx, c.id);
      if (!section) return;
      const id = c.copyId ?? tx.ctx.newId();
      if (tx.state.sections.has(id)) return;
      const roots = tasksWhere(tx.state, (at) => at.sectionId === c.id && at.parentId === null)
        .filter((t) => t.completedAt === null);
      const order = sectionOrder(tx, section.projectId, { after: c.id }, id);
      const { id: _id, ...fields } = section;
      tx.create('section', id, { ...fields, name: nameOrUntitled(fields.name), archivedAt: null, order });
      for (const t of roots) {
        copyTasks(tx, t, tx.ctx.newId(), {
          projectId: section.projectId, sectionId: id, parentId: null, order: t.order,
        });
      }
      return;
    }
    case 'section.archive':
      if (liveSection(tx, c.id)?.archivedAt === null) {
        tx.set('section', c.id, { archivedAt: tx.ctx.nowIso });
      }
      return;
    case 'section.unarchive':
      if (liveSection(tx, c.id)) tx.set('section', c.id, { archivedAt: null });
      return;
    case 'section.delete': {
      if (!liveSection(tx, c.id)) return;
      deleteWithTasks(tx, tasksWhere(tx.state, (at) => at.sectionId === c.id), [{ type: 'section', id: c.id }]);
      return;
    }

    case 'contact.add': {
      const id = c.id ?? tx.ctx.newId();
      if (!liveTask(tx, c.personId) || tx.state.contacts.has(id)) return;
      tx.create('contact', id, {
        personId: c.personId, date: c.date, kind: c.kind, note: c.note ?? '', createdAt: tx.ctx.nowIso, deleted: false,
      });
      return;
    }
    case 'contact.update': {
      const { date, kind, note } = c.fields;
      if (tx.state.contacts.get(c.id)?.deleted === false) tx.set('contact', c.id, { date, kind, note });
      return;
    }
    case 'contact.delete':
      if (tx.state.contacts.get(c.id)?.deleted === false) tx.set('contact', c.id, { deleted: true });
      return;

    case 'restore': {
      const found = deletedItems(tx.state).find((d) => d.type === c.item.type && d.id === c.item.id);
      for (const { type, id } of found?.items ?? []) tx.set(type, id, { deleted: false });
      return;
    }
  }
}

function deleteWithTasks(tx: Transaction, tasks: readonly Task[], containers: { type: 'project' | 'section'; id: Id }[]): void {
  // Noting where they were, as a place that differs later on means that another device moved them.
  const places = tasks.map((t) => ({ id: t.id, at: locate(tx.state, t) }));
  tx.asOne([...places.map(({ id }) => ({ type: 'task' as const, id })), ...containers], () => {
    for (const { id, at } of places) tx.set('task', id, { projectId: at.projectId, sectionId: at.sectionId, deleted: true });
    for (const { type, id } of containers) tx.set(type, id, { deleted: true });
  });
}

function liveTask(tx: Transaction, id: Id): Task | null {
  const task = tx.state.tasks.get(id);
  return task && !task.deleted ? task : null;
}

function liveProject(tx: Transaction, id: Id): Project | null {
  const project = tx.state.projects.get(id);
  return project && !project.deleted ? project : null;
}

function liveSection(tx: Transaction, id: Id): Section | null {
  const section = tx.state.sections.get(id);
  return section && !section.deleted ? section : null;
}

/** The item and everything below it, parents before children. */
function tree<T extends Nested>(items: ReadonlyMap<Id, T>, root: T): T[] {
  const children = new Map<Id, T[]>();
  for (const item of items.values()) {
    if (item.deleted || item.parentId === null) continue;
    const parent = liveParent(items, item);
    if (!parent) continue;
    const list = children.get(parent.id);
    if (list) list.push(item);
    else children.set(parent.id, [item]);
  }
  const out = [root];
  for (let i = 0; i < out.length; i++) out.push(...(children.get(out[i]!.id) ?? []));
  return out;
}

const taskTree = (state: State, root: Task): Task[] => tree(state.tasks, root);
const projectTree = (state: State, root: Project): Project[] => tree(state.projects, root);

function tasksWhere(state: State, test: (at: Place) => boolean): Task[] {
  return [...state.tasks.values()].filter((t) => !t.deleted && test(locate(state, t)));
}

// ---------- Ordering ----------

const MAX_KEY = 32;

function anchorOf(position: Position | undefined): Id | null {
  if (typeof position !== 'object') return null;
  return 'before' in position ? position.before : position.after;
}

/**
 * Key for a slot among sorted siblings (which exclude the item being placed). When two devices
 * produced the same key, or keys got long, the siblings are renumbered through `rewrite`.
 */
function orderAt(
  siblings: readonly { id: Id; order: string | null }[],
  position: Position | undefined,
  rewrite: (id: Id, order: string) => void,
): string {
  const anchor = anchorOf(position);
  const found = anchor === null ? -1 : siblings.findIndex((s) => s.id === anchor);
  let index = position === 'top' ? 0 : siblings.length;
  if (found >= 0) index = found + (typeof position === 'object' && 'after' in position ? 1 : 0);

  const left = siblings[index - 1];
  const right = siblings[index];
  if (left?.order !== null && right?.order !== null) {
    try {
      const key = orderBetween(left?.order ?? null, right?.order ?? null);
      if (key.length <= MAX_KEY) return key;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  }

  let last: string | null = null;
  let result = '';
  for (let i = 0; i <= siblings.length; i++) {
    if (i === index) result = last = orderBetween(last, null);
    const sibling = siblings[i];
    if (sibling) {
      last = orderBetween(last, null);
      rewrite(sibling.id, last);
    }
  }
  return result;
}

function taskOrder(tx: Transaction, at: Place, position: Position | undefined, self: Id): string {
  const siblings = tasksWhere(tx.state, (p) =>
    p.parentId === at.parentId && p.projectId === at.projectId && p.sectionId === at.sectionId)
    .filter((t) => t.id !== self)
    .sort(compareOrder);
  return orderAt(siblings, position, (id, order) => tx.set('task', id, { order }));
}

function reminderOrderAt(tx: Transaction, position: Position, self: Id): string {
  const others = [...tx.state.tasks.values()].filter((t) => t.reminder && !t.deleted && t.id !== self);
  const siblings = sortReminders(others).map((t) => ({ id: t.id, order: t.reminderOrder }));
  return orderAt(siblings, position, (id, reminderOrder) => tx.set('task', id, { reminderOrder }));
}

function sectionOrder(tx: Transaction, projectId: Id, position: Position | undefined, self: Id): string {
  const siblings = [...tx.state.sections.values()]
    .filter((s) => !s.deleted && s.projectId === projectId && s.id !== self)
    .sort(compareOrder);
  return orderAt(siblings, position, (id, order) => tx.set('section', id, { order }));
}

function projectOrder(tx: Transaction, parentId: Id | null, position: Position | undefined, self: Id): string {
  const { projects } = tx.state;
  const siblings = [...projects.values()]
    .filter((p) => !p.deleted && p.id !== self && (liveParent(projects, p)?.id ?? null) === parentId)
    .sort(compareOrder);
  return orderAt(siblings, position, (id, order) => tx.set('project', id, { order }));
}

// ---------- Task commands ----------

/** Null when the target does not exist. */
function resolvePlace(tx: Transaction, target: Target, current: Place): Place | null {
  if (typeof target.parentId === 'string') {
    const parent = liveTask(tx, target.parentId);
    return parent && { ...locate(tx.state, parent), parentId: parent.id };
  }
  if (typeof target.sectionId === 'string') {
    const section = liveSection(tx, target.sectionId);
    return section && { projectId: section.projectId, sectionId: section.id, parentId: null };
  }
  if (target.projectId !== undefined) {
    return liveProject(tx, target.projectId) && { projectId: target.projectId, sectionId: null, parentId: null };
  }
  if (target.sectionId === null) return { ...current, sectionId: null, parentId: null };
  if (target.parentId === null) return { ...current, parentId: null };
  const anchor = anchorOf(target.position);
  if (anchor === null) return current;
  const neighbour = liveTask(tx, anchor);
  return neighbour && locate(tx.state, neighbour);
}

function addTask(tx: Transaction, c: Extract<Command, { type: 'task.add' }>): void {
  const id = c.id ?? tx.ctx.newId();
  if (tx.state.tasks.has(id)) return;
  // A new task is never refused: with an unknown target it lands in the Inbox instead of being lost.
  const inbox: Place = { projectId: inboxId(tx.state) ?? c.projectId ?? '', sectionId: null, parentId: null };
  const at = resolvePlace(tx, c, inbox)
    ?? resolvePlace(tx, { sectionId: c.sectionId, projectId: c.projectId }, inbox)
    ?? resolvePlace(tx, { projectId: c.projectId }, inbox)
    ?? inbox;

  tx.create('task', id, {
    ...DEFAULTS.task,
    ...at,
    title: c.title,
    description: c.description ?? '',
    priority: c.priority ?? 4,
    due: c.due ?? null,
    deadline: c.deadline ?? null,
    alerts: c.alerts ?? [],
    ...(c.reminder && undated(c.alerts ?? [])),
    collapsed: c.collapsed ?? false,
    keepInTouch: c.keepInTouch ?? null,
    reminder: c.reminder ?? false,
    reminderOrder: c.reminder ? reminderOrderAt(tx, 'bottom', id) : null,
    order: taskOrder(tx, at, c.position, id),
    createdAt: tx.ctx.nowIso,
  });
}

function moveTask(tx: Transaction, id: Id, target: Target): void {
  const task = liveTask(tx, id);
  if (!task || anchorOf(target.position) === id) return;
  const from = locate(tx.state, task);
  const at = resolvePlace(tx, target, from);
  if (!at) return;
  const moving = taskTree(tx.state, task);
  if (moving.some((t) => t.id === at.parentId)) return;
  const elsewhere = at.projectId !== from.projectId || at.sectionId !== from.sectionId;
  const subtasks = moving.slice(1).map((t) => ({ id: t.id, parentId: locate(tx.state, t).parentId }));
  if (at.parentId !== from.parentId) settleCycle(tx, 'task', task);
  const order = taskOrder(tx, at, target.position, id);
  tx.set('task', id, { ...at, order }, elsewhere || at.parentId !== from.parentId);
  for (const t of subtasks) {
    const { projectId, sectionId } = at;
    if (elsewhere) tx.set('task', t.id, { projectId, sectionId, parentId: t.parentId }, true);
    else tx.set('task', t.id, { projectId, sectionId });
  }
}

/**
 * Two devices can put items inside each other; liveParent then hides one link of the loop. Moving
 * another item of the loop would bring that link back and drag the hidden one along, so drop it first.
 */
function settleCycle(tx: Transaction, type: 'task' | 'project', item: Nested): void {
  const items: ReadonlyMap<Id, Nested> = tx.state[COLLECTION[type]];
  const path = lineage(items, item);
  const top = path[path.length - 1]!;
  if (top.id !== item.id && path.some((p) => p.id === top.parentId)) tx.set(type, top.id, { parentId: null });
}

function completeTask(tx: Transaction, id: Id): void {
  const task = liveTask(tx, id);
  if (!task || task.completedAt !== null || isPerson(tx.state, task)) return;
  const { nowIso, now, timeZone } = tx.ctx;
  const subtasks = taskTree(tx.state, task).slice(1);
  const next = task.due?.recurring ? nextDueIn(task.due, now, timeZone ?? task.due.zone ?? '') : null;

  if (!next) {
    for (const t of [task, ...subtasks]) {
      if (t.completedAt === null) tx.set('task', t.id, { completedAt: nowIso });
    }
    return;
  }

  const log = (t: Task, completedAt: string, occurrence: string): void => {
    // The same id on every device, so one occurrence finished on two of them is logged once.
    const shared = `${t.id}@${occurrence}`;
    const taken = tx.state.completions.get(shared)?.deleted === false;
    tx.create('completion', taken ? tx.ctx.newId() : shared, {
      taskId: t.id,
      title: t.title,
      projectId: locate(tx.state, t).projectId,
      dueDate: t.due?.date ?? null,
      completedAt,
      deleted: false,
    });
  };
  log(task, nowIso, timeZone === undefined ? task.due!.date : toMoment(task.due!.date, timeZone));
  tx.set('task', id, { due: next });
  for (const t of subtasks) {
    if (t.completedAt === null) continue;
    // Reopening clears completedAt, so the finished subtask moves into the log to stay in the history.
    log(t, t.completedAt, t.completedAt);
    tx.set('task', t.id, { completedAt: null });
  }
}

/** Copies a task and its open subtasks. Copies start open. */
function copyTasks(tx: Transaction, root: Task, rootId: Id, at: Place & { order: string }): void {
  const ids = new Map<Id, Id>([[root.id, rootId]]);
  for (const t of taskTree(tx.state, root)) {
    const parentId = t === root ? at.parentId : ids.get(liveParent(tx.state.tasks, t)?.id ?? '');
    if (parentId === undefined || (t !== root && t.completedAt !== null)) continue;
    const id = t === root ? rootId : tx.ctx.newId();
    ids.set(t.id, id);
    const { id: _id, ...fields } = t;
    tx.create('task', id, {
      ...fields,
      projectId: at.projectId,
      sectionId: at.sectionId,
      parentId,
      order: t === root ? at.order : t.order,
      alerts: t.alerts.map((a) => ({ ...a, id: tx.ctx.newId() })),
      reminderOrder: t.reminder ? reminderOrderAt(tx, 'bottom', id) : null,
      completedAt: null,
      createdAt: tx.ctx.nowIso,
    });
  }
}

// ---------- Project commands ----------

function addProject(tx: Transaction, c: Extract<Command, { type: 'project.add' }>): void {
  const id = c.id ?? tx.ctx.newId();
  if (tx.state.projects.has(id) || isBlankName(c.name)) return;
  const anchor = liveProject(tx, anchorOf(c.position) ?? '');
  const wanted = c.parentId !== undefined ? c.parentId : anchor && liveParent(tx.state.projects, anchor)?.id;
  const parent = liveProject(tx, wanted ?? '');
  const parentId = parent && !parent.isInbox ? parent.id : null;
  tx.create('project', id, {
    ...DEFAULTS.project,
    name: c.name,
    description: c.description ?? '',
    color: c.color ?? DEFAULTS.project.color,
    icon: c.icon ?? '',
    favorite: c.favorite ?? false,
    isInbox: c.isInbox ?? false,
    view: { ...DEFAULT_VIEW, ...c.view },
    parentId,
    order: projectOrder(tx, parentId, c.position, id),
  });
}

function moveProject(tx: Transaction, id: Id, to: Id | null | undefined, position: Position | undefined): void {
  const project = liveProject(tx, id);
  if (!project || project.isInbox || anchorOf(position) === id) return;
  const { projects } = tx.state;
  const anchor = liveProject(tx, anchorOf(position) ?? '');
  const parentId = to !== undefined ? to : (liveParent(projects, anchor ?? project)?.id ?? null);
  if (parentId !== null) {
    const parent = liveProject(tx, parentId);
    if (!parent || parent.isInbox || projectTree(tx.state, project).some((p) => p.id === parentId)) return;
  }
  if (parentId !== (liveParent(projects, project)?.id ?? null)) settleCycle(tx, 'project', project);
  tx.set('project', id, { parentId, order: projectOrder(tx, parentId, position, id) });
}
