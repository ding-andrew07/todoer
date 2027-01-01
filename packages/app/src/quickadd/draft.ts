/**
 * What the editor holds while someone types, and what a task made from it would be. Pure.
 *
 * Every value has three sources. The text beats the starting values (from the list the editor was
 * opened in, or from the task being edited), and a value picked with a chip beats the text. Text
 * that lost to a chip is ordinary text again: it is neither highlighted nor taken out of the title.
 * For the date, what came last counts: one typed after picking a day replaces it, and a time goes to that day.
 *
 * A task has one date. It is a deadline with the toggle on, or with the date in {braces}.
 */
import { inboxId, locate, parseQuickAdd } from '@todoer/core';
import type {
  Alert, AlertDraft, Command, Due, Id, ISODate, Now, Place, Position, Priority, QuickAddResult, QuickAddToken,
  QuickAddTokenKind, State, Task, TaskFields, TextRange,
} from '@todoer/core';
import { ALERTS_LIMIT, TITLE_LIMIT } from '../data/limits.ts';
import { isReminder } from '../features.ts';
import { DEFAULT_ALERT, dayOf, dueOn, isTimed, onBaseDay, readDate, sameAlert, timeOf } from './when.ts';

interface Value<T> {
  value: T;
  /** Picked with a chip, so the text cannot change it. */
  chosen: boolean;
}

export interface Draft {
  text: string;
  /** Recognized text the person turned back into plain text. */
  ignored: readonly TextRange[];
  description: string;
  due: Value<Due | null>;
  deadline: Value<Task['deadline']>;
  /** The toggle: dates in the text are the deadline. */
  asDeadline: boolean;
  priority: Value<Priority>;
  place: Value<Place>;
  alerts: Value<readonly (Alert | AlertDraft)[]>;
  /** Adds the usual alert once there is a time. Off after the person removed one. */
  autoAlert: boolean;
  /** Began with a time, so losing it also drops the alerts counted from it. */
  wasTimed: boolean;
  reminder: boolean;
}

export type Part = 'due' | 'deadline' | 'priority' | 'place' | 'alerts';

/** The words that set a part. Braces always mean the deadline; with the toggle on, so does any other date. */
const kindsOf = (part: Part, asDeadline: boolean): readonly QuickAddTokenKind[] =>
  (part === 'deadline' && asDeadline ? DATES : KINDS[part]);

const DATES: readonly QuickAddTokenKind[] = ['due', 'deadline'];
const KINDS: Record<Part, readonly QuickAddTokenKind[]> = {
  due: ['due'], deadline: ['deadline'], priority: ['priority'], place: ['project', 'section'], alerts: ['alert'],
};

export interface Resolved {
  title: string;
  tokens: QuickAddToken[];
  due: Due | null;
  deadline: Task['deadline'];
  asDeadline: boolean;
  priority: Priority;
  place: Place;
  alerts: (Alert | AlertDraft)[];
}

export interface Start {
  projectId?: Id;
  sectionId?: Id | null;
  parentId?: Id | null;
  position?: Position;
  title?: string;
  due?: Due | null;
  priority?: Priority;
  reminder?: boolean;
}

/** The place, or the nearest thing that still exists. Something may be deleted elsewhere meanwhile. */
function livePlace(state: State, place: Place): Place {
  const parent = place.parentId === null ? undefined : state.tasks.get(place.parentId);
  if (parent && !parent.deleted) return { ...locate(state, parent), parentId: parent.id };
  const section = place.sectionId === null ? undefined : state.sections.get(place.sectionId);
  const projectId = section && !section.deleted ? section.projectId : place.projectId;
  const project = state.projects.get(projectId);
  if (!project || project.deleted) return { projectId: inboxId(state) ?? projectId, sectionId: null, parentId: null };
  return { projectId, sectionId: section && !section.deleted ? section.id : null, parentId: null };
}

export function newDraft(start: Start, state: State): Draft {
  const { position, due = null } = start;
  const inbox: Place = { projectId: inboxId(state) ?? 'inbox', sectionId: null, parentId: null };
  const neighbour = typeof position === 'object' ? state.tasks.get('before' in position ? position.before : position.after) : undefined;
  const named = start.projectId !== undefined || Boolean(start.sectionId) || Boolean(start.parentId);
  const place = named || !neighbour
    ? { projectId: start.projectId ?? inbox.projectId, sectionId: start.sectionId ?? null, parentId: start.parentId ?? null }
    : locate(state, neighbour);
  return {
    text: start.title ?? '', ignored: [], description: '',
    due: { value: due, chosen: false }, deadline: { value: null, chosen: false }, asDeadline: false,
    priority: { value: start.priority ?? 4, chosen: false }, place: { value: livePlace(state, place), chosen: false },
    alerts: { value: [], chosen: false }, autoAlert: true, wasTimed: false, reminder: start.reminder ?? false,
  };
}

/** The title is shown as it is stored: only what is typed from now on is recognized. */
export function draftOf(task: Task, state: State, now: Now): Draft {
  const draft: Draft = {
    text: task.title, ignored: [], description: task.description,
    due: { value: task.due, chosen: false }, deadline: { value: task.deadline, chosen: false }, asDeadline: isDeadline(task),
    priority: { value: task.priority, chosen: false }, place: { value: locate(state, task), chosen: false },
    alerts: { value: task.alerts, chosen: false }, autoAlert: !isTimed(dateOf(task)), wasTimed: isTimed(dateOf(task)),
    reminder: isReminder(task),
  };
  return { ...draft, ignored: read(draft, state, now, () => true).ignored };
}

const MAX_ROUNDS = 50;

/** Reads the text, treating what `plain` names as ordinary text. */
function read(
  draft: Draft, state: State, now: Now, plain: (kind: QuickAddTokenKind, result: QuickAddResult) => boolean,
): { result: QuickAddResult; ignored: readonly TextRange[] } {
  const ctx = {
    now, projects: [...state.projects.values()], sections: [...state.sections.values()],
    projectId: livePlace(state, draft.place.value).projectId,
  };
  let { ignored } = draft;
  // Another date in the text may take the place of the one ignored, so look again until none is left.
  for (let round = 0; ; round++) {
    const result = parseQuickAdd(draft.text, { ...ctx, ignored });
    const lost = result.tokens.filter((t) => plain(t.kind, result));
    if (lost.length === 0 || round === MAX_ROUNDS) return { result, ignored };
    ignored = [...ignored, ...lost.map(({ start, end }) => ({ start, end }))];
  }
}

/** People have no dates, and names like April or May are not meant as one. */
const FOR_TASKS: readonly QuickAddTokenKind[] = ['due', 'deadline', 'alert'];

/** Whether the editor adds or edits a person rather than a task. */
export function isForPerson(draft: Draft, state: State): boolean {
  const { sectionId, parentId } = livePlace(state, draft.place.value);
  return parentId === null && sectionId !== null && state.sections.get(sectionId)!.people;
}

function overruled(draft: Draft, kind: QuickAddTokenKind, person: boolean, result: QuickAddResult): boolean {
  if (person && FOR_TASKS.includes(kind)) return true;
  // Reminders have no date, so words like "tomorrow" are part of the title.
  if (kind === 'due' && draft.reminder) return true;
  // There is one date, and braces say which. A deadline cannot repeat, so a rule stays visible as text.
  if (kind === 'due') return result.deadline !== null || (draft.asDeadline && result.due?.recurring === true);
  if (kind === 'deadline') return false;
  // A project picked without a section can still be narrowed down by typing "/Section".
  if (kind === 'section') return draft.place.chosen && draft.place.value.sectionId !== null;
  const part = (Object.keys(KINDS) as Part[]).find((p) => KINDS[p].includes(kind))!;
  return draft[part].chosen;
}

/** `only` limits what is recognized to some kinds of words. */
export function resolve(draft: Draft, state: State, now: Now, only?: readonly QuickAddTokenKind[]): Resolved {
  const person = isForPerson(draft, state);
  const { result } = read(draft, state, now, (kind, found) => only?.includes(kind) === false || overruled(draft, kind, person, found));
  const braces = result.tokens.find((t) => t.kind === 'deadline');
  const asDeadline = draft.asDeadline || (braces !== undefined && !draft.reminder);

  let due = draft.reminder || asDeadline !== draft.asDeadline ? null : draft.due.value;
  let deadline = draft.deadline.value;
  // A time alone, such as "{5pm}", belongs to the day that is already set.
  const base = deadline !== null ? dateOn(deadline) : draft.due.value?.recurring ? null : draft.due.value;
  if (braces) deadline = readDate(braces.text.slice(1, -1), base, now)?.date ?? result.deadline;
  else if (result.due && draft.asDeadline) deadline = onBaseDay(result.due, base, now).date;
  else if (result.due) due = onBaseDay(result.due, draft.due.value, now);

  const from = livePlace(state, draft.place.value);
  let place = from;
  if (result.sectionId) place = { projectId: result.projectId ?? from.projectId, sectionId: result.sectionId, parentId: null };
  else if (result.projectId && result.projectId !== from.projectId) {
    place = { projectId: result.projectId, sectionId: null, parentId: null };
  }

  // Alerts count from the one date there is, whichever kind it was when they were set.
  const onlyDeadline = asDeadline && due === null;
  let alerts = onlyDeadline ? alertsFor('deadline', draft.alerts.value)
    : deadline === null && isTimed(due) ? alertsFor('relative', draft.alerts.value) : [...draft.alerts.value];
  alerts = fitAlerts(alerts, deadline);
  if (!draft.alerts.chosen) {
    if (draft.wasTimed && !isTimed(due)) alerts = alerts.filter((a) => a.type !== 'relative');
    const written = onlyDeadline ? alertsFor('deadline', result.alerts) : result.alerts;
    alerts.push(...written.filter((a) => !alerts.some((b) => sameAlert(a, b))));
    const timed = isTimed(onlyDeadline && deadline !== null ? dateOn(deadline) : due);
    if (alerts.length === 0 && draft.autoAlert && timed) alerts = onlyDeadline ? alertsFor('deadline', [DEFAULT_ALERT]) : [DEFAULT_ALERT];
  }
  return {
    title: result.title, tokens: result.tokens, due, deadline, asDeadline,
    priority: result.priority ?? draft.priority.value, place, alerts: alerts.slice(0, ALERTS_LIMIT),
  };
}

// ---------- Changing the text ----------

/** Moves the ranges along when text[start, end) is replaced. One that was edited itself is dropped. */
function shift(ranges: readonly TextRange[], start: number, end: number, inserted: number): TextRange[] {
  const by = inserted - (end - start);
  return ranges.flatMap((r) => {
    if (r.end <= start) return [r];
    return r.start >= end ? [{ start: r.start + by, end: r.end + by }] : [];
  });
}

/** After typing, pasting, undo and so on. `caret` tells which of several equal letters is the new one. */
export function editText(draft: Draft, text: string, caret: number): Draft {
  const before = draft.text;
  if (before === text) return draft;
  const room = Math.min(before.length, text.length);
  const maxTail = Math.min(room, Math.max(0, text.length - caret));
  let tail = 0;
  while (tail < maxTail && before[before.length - 1 - tail] === text[text.length - 1 - tail]) tail++;
  let head = 0;
  while (head < room - tail && before[head] === text[head]) head++;
  return { ...draft, text, ignored: shift(draft.ignored, head, before.length - tail, text.length - tail - head) };
}

/** Takes ranges out of the text, each with one of the spaces around it. */
export function cut(draft: Draft, ranges: readonly TextRange[]): Draft {
  let { text, ignored } = draft;
  for (const range of [...ranges].sort((a, b) => b.start - a.start)) {
    let { start, end } = range;
    if ((start === 0 || /\s/.test(text[start - 1]!)) && /\s/.test(text[end] ?? '')) end++;
    else if (end === text.length && /\s/.test(text[start - 1] ?? '')) start--;
    text = text.slice(0, start) + text.slice(end);
    ignored = shift(ignored, start, end, 0);
  }
  return { ...draft, text, ignored };
}

/** Clicking a highlight: that text stays, but means nothing. */
export function ignore(draft: Draft, { start, end }: TextRange): Draft {
  return { ...draft, ignored: [...draft.ignored, { start, end }] };
}

// ---------- Chips ----------

/** Picking a value. The words it replaces leave the text, as they would otherwise end up in the title. */
export function choose<P extends Part>(draft: Draft, part: P, value: Draft[P]['value'], state: State, now: Now): Draft {
  const { tokens, asDeadline } = resolve(draft, state, now);
  const kinds = kindsOf(part, asDeadline);
  const next = cut(draft, tokens.filter((t) => kinds.includes(t.kind)));
  const chosen = { [part]: { value, chosen: true } };
  if (part !== 'due' && part !== 'deadline') return { ...next, ...chosen };
  return {
    ...next, ...(part === 'deadline' && asDeadline && !draft.asDeadline && { asDeadline, due: { value: null, chosen: false } }), ...chosen,
    // An earlier date in the text does not take over. One typed from now on does.
    ignored: read(next, state, now, (kind) => kinds.includes(kind)).ignored,
  };
}

/** The toggle. The date moves along, and so does what the text says. */
export function setAsDeadline(draft: Draft, on: boolean, state: State, now: Now): Draft {
  const { tokens, deadline, asDeadline } = resolve(draft, state, now);
  if (on === asDeadline) return draft;
  const none = { value: null, chosen: false };
  if (on) {
    const { value, chosen } = draft.due;
    const moves = draft.deadline.value === null && value !== null && !value.recurring;
    return { ...draft, asDeadline: true, due: none, deadline: moves ? { value: value.date, chosen } : draft.deadline };
  }
  const braces = tokens.filter((t) => t.kind === 'deadline');
  const value = braces.length > 0 ? deadline : draft.deadline.value;
  return {
    ...cut(draft, braces), asDeadline: false, deadline: none,
    due: value === null ? draft.due : { value: dateOn(value), chosen: draft.deadline.chosen },
  };
}

const EMPTY: { [P in Part]: (state: State) => Draft[P]['value'] } = {
  due: () => null, deadline: () => null, priority: () => 4, alerts: () => [],
  place: (state) => ({ projectId: inboxId(state) ?? 'inbox', sectionId: null, parentId: null }),
};

/** Removing a chip. Words that set it stay in the title as plain text; new ones may set it again. */
export function clear(draft: Draft, part: Part, state: State, now: Now): Draft {
  const kinds = kindsOf(part, resolve(draft, state, now).asDeadline);
  const { ignored } = read(draft, state, now, (kind) => kinds.includes(kind));
  return {
    ...draft, ignored, [part]: { value: EMPTY[part](state), chosen: false },
    autoAlert: draft.autoAlert && part !== 'alerts',
  };
}

export function removeAlert(draft: Draft, alert: Alert | AlertDraft, state: State, now: Now): Draft {
  const { tokens, asDeadline } = resolve(draft, state, now);
  const from = tokens.filter((t) =>
    t.kind === 'alert' && parseQuickAdd(t.text, { now, projects: [], sections: [] }).alerts
      .some((a) => sameAlert(a, alert) || (asDeadline && sameAlert(alertsFor('deadline', [a])[0]!, alert))));
  return {
    ...draft, autoAlert: false, ignored: [...draft.ignored, ...from.map(({ start, end }) => ({ start, end }))],
    alerts: { ...draft.alerts, value: draft.alerts.value.filter((a) => !sameAlert(a, alert) && !(asDeadline && sameAlert(alertsFor('deadline', [a])[0]!, alert))) },
  };
}

// ---------- Saving ----------

const withIds = (alerts: readonly (Alert | AlertDraft)[], newId: () => Id): Alert[] =>
  alerts.map((a) => ('id' in a ? a : { ...a, id: newId() }));

const samePlace = (a: Place, b: Place): boolean =>
  a.projectId === b.projectId && a.sectionId === b.sectionId && a.parentId === b.parentId;

export function addCommand(
  draft: Draft, state: State, now: Now, { id, position, newId }: { id: Id; position?: Position; newId: () => Id },
): Extract<Command, { type: 'task.add' }> {
  const { title, due, deadline, priority, place, alerts } = resolve(draft, state, now);
  // The position is meant for the place the editor was opened in.
  const there = samePlace(place, livePlace(state, draft.place.value)) && !draft.place.chosen;
  return {
    type: 'task.add', id, title, description: draft.description.trimEnd(), due, deadline, priority, ...place,
    alerts: withIds(alerts, newId), reminder: draft.reminder, position: there ? position : undefined,
  };
}

const BULLET = /^(?:[-*+•–]\s+)?(?:\[[ xX]?\]\s+)?/;
const NUMBER = /^\d+[.)]\s+/;

/** The lines of a pasted list, without empty ones and without what marks them as a list. */
export function pastedLines(text: string): string[] {
  const lines = text.split(/[\r\n\u2028\u2029]+/).map((line) => line.trim()).filter((line) => line !== '');
  // A number is only a mark when all have one: "3. Avenue" may well be a title.
  const mark = lines.every((line) => NUMBER.test(line)) ? NUMBER : BULLET;
  return lines.map((line) => line.replace(mark, '')).filter((line) => line !== '');
}

/** One task per line, each read like typed text, with the chips of the draft. The description goes to the first. */
export function addLineCommands(
  draft: Draft, lines: readonly string[], state: State, now: Now, { position, newId }: { position?: Position; newId: () => Id },
): Extract<Command, { type: 'task.add' }>[] {
  let next = position;
  return lines.map((line, i) => {
    const text = line.slice(0, TITLE_LIMIT);
    const one: Draft = { ...draft, text, ignored: [], description: i === 0 ? draft.description : '' };
    // A line such as "Tomorrow" would leave no title, so there it is the title.
    const read = resolve(one, state, now).title === '' ? { ...one, ignored: [{ start: 0, end: text.length }] } : one;
    const command = addCommand(read, state, now, { id: newId(), position: next, newId });
    if (command.position !== undefined) next = { after: command.id! };
    // An alert picked for all has an id already, but each task needs its own.
    return { ...command, alerts: command.alerts?.map((a) => ({ ...a, id: newId() })) };
  });
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Only what was changed here, so an edit made meanwhile on another device is kept. */
export function editCommands(
  draft: Draft, first: Draft, id: Id, state: State, now: Now, newId: () => Id, only?: readonly QuickAddTokenKind[],
): Command[] {
  const to = resolve(draft, state, now, only);
  const fields: TaskFields = {};
  if (draft.text !== first.text && to.title !== first.text) fields.title = to.title;
  if (draft.description !== first.description) fields.description = draft.description.trimEnd();
  if (!same(to.due, first.due.value)) fields.due = to.due;
  if (to.deadline !== first.deadline.value) fields.deadline = to.deadline;
  if (to.priority !== first.priority.value) fields.priority = to.priority;
  if (!same(to.alerts, first.alerts.value)) fields.alerts = withIds(to.alerts, newId);
  const commands: Command[] = [];
  // First, as only a task that is no reminder takes a date.
  if (draft.reminder !== first.reminder) commands.push({ type: 'task.setReminder', id, reminder: draft.reminder });
  if (Object.keys(fields).length > 0) commands.push({ type: 'task.update', id, fields });
  if (!samePlace(to.place, livePlace(state, first.place.value))) commands.push({ type: 'task.move', id, ...to.place });
  return commands;
}

/**
 * The fields to write when a task gets another date outside the editor. Like Quick Add, a first
 * time brings the usual alert, and without a time there is nothing left to count back from.
 */
export function dueFields(task: Pick<Task, 'due' | 'alerts'>, due: Due | null, newId: () => Id): TaskFields {
  if (isTimed(due) && !isTimed(task.due) && task.alerts.length === 0) return { due, alerts: withIds([DEFAULT_ALERT], newId) };
  if (isTimed(task.due) && !isTimed(due)) return { due, alerts: task.alerts.filter((a) => a.type !== 'relative') };
  return { due };
}

// ---------- The date of a task ----------

/** Whether the date of a task is a deadline. A task from elsewhere may have both, on two days: it goes by its date. */
export const isDeadline = (task: Pick<Task, 'due' | 'deadline'>): boolean => task.deadline !== null && task.due === null;

const dateOn = (date: string): Due => dueOn(dayOf(date), timeOf(date));

/** The one date of a task, of either kind. */
export const dateOf = (task: Pick<Task, 'due' | 'deadline'>): Due | null => (isDeadline(task) ? dateOn(task.deadline!) : task.due);

type Dated = Pick<Task, 'due' | 'deadline' | 'alerts'>;

/** The fields to write when a task gets another date outside the editor. A deadline stays one, unless the new date repeats. */
export function dateFields(task: Dated, date: Due | null, newId: () => Id): TaskFields {
  if (!isDeadline(task)) return dueFields(task, date, newId);
  if (date?.recurring) {
    const plain = { due: null, alerts: [], ...kindFields(task, false) };
    return { ...plain, ...dueFields(plain, date, newId) };
  }
  return deadlineFields(task, date && date.date, newId);
}

/** The fields to write for the Deadline toggle. null when it is so already, or cannot be: without a date, or repeating. */
export function kindFields(task: Dated, on: boolean): TaskFields | null {
  const date = dateOf(task);
  if (!date || date.recurring || on === isDeadline(task)) return null;
  const deadline = on ? task.deadline ?? date.date : null;
  const alerts = on ? fitAlerts(alertsFor('deadline', task.alerts), deadline)
    : alertsFor('relative', task.alerts).filter((a) => a.type !== 'relative' || isTimed(date));
  return { due: on ? null : date, deadline, ...(task.alerts.length > 0 && { alerts }) };
}

/** Alerts before the date or the deadline, all made to count from one of them, each once. */
function alertsFor<A extends Alert | AlertDraft>(type: 'relative' | 'deadline', alerts: readonly A[]): A[] {
  const out: A[] = [];
  for (const alert of alerts) {
    const next = alert.type === 'absolute' ? alert : { ...alert, type };
    if (!out.some((a) => sameAlert(a, next))) out.push(next);
  }
  return out;
}

/** Without a deadline nothing can count back from it, and from one without a time only whole days do. */
function fitAlerts<A extends Alert | AlertDraft>(alerts: readonly A[], deadline: Task['deadline']): A[] {
  return alerts.filter((a) => a.type !== 'deadline' || (deadline !== null && (deadline.length > 10 || a.minutesBefore % 1440 === 0)));
}

/** The same as dueFields for a deadline. */
export function deadlineFields(task: Pick<Task, 'deadline' | 'alerts'>, deadline: Task['deadline'], newId: () => Id): TaskFields {
  const timed = (date: string | null): boolean => date !== null && timeOf(date) !== null;
  if (timed(deadline) && !timed(task.deadline) && task.alerts.length === 0) {
    return { deadline, alerts: withIds(alertsFor('deadline', [DEFAULT_ALERT]), newId) };
  }
  const alerts = fitAlerts(task.alerts, deadline);
  return alerts.length < task.alerts.length ? { deadline, alerts } : { deadline };
}
