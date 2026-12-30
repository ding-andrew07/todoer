/**
 * What the editor holds while someone types, and what a task made from it would be. Pure.
 *
 * Every value has three sources. The text beats the starting values (from the list the editor was
 * opened in, or from the task being edited), and a value picked with a chip beats the text. Text
 * that lost to a chip is ordinary text again: it is neither highlighted nor taken out of the title.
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

const KINDS: Record<Part, readonly QuickAddTokenKind[]> = {
  due: ['due'], deadline: ['deadline'], priority: ['priority'], place: ['project', 'section'], alerts: ['alert'],
};

export interface Resolved {
  title: string;
  tokens: QuickAddToken[];
  due: Due | null;
  deadline: Task['deadline'];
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
    due: { value: due, chosen: false }, deadline: { value: null, chosen: false },
    priority: { value: start.priority ?? 4, chosen: false }, place: { value: livePlace(state, place), chosen: false },
    alerts: { value: [], chosen: false }, autoAlert: true, wasTimed: false, reminder: start.reminder ?? false,
  };
}

/** The title is shown as it is stored: only what is typed from now on is recognized. */
export function draftOf(task: Task, state: State, now: Now): Draft {
  const draft: Draft = {
    text: task.title, ignored: [], description: task.description,
    due: { value: task.due, chosen: false }, deadline: { value: task.deadline, chosen: false },
    priority: { value: task.priority, chosen: false }, place: { value: locate(state, task), chosen: false },
    alerts: { value: task.alerts, chosen: false }, autoAlert: !isTimed(task.due), wasTimed: isTimed(task.due),
    reminder: isReminder(task),
  };
  return { ...draft, ignored: read(draft, state, now, () => true).ignored };
}

const MAX_ROUNDS = 50;

/** Reads the text, treating what `plain` names as ordinary text. */
function read(
  draft: Draft, state: State, now: Now, plain: (kind: QuickAddTokenKind) => boolean,
): { result: QuickAddResult; ignored: readonly TextRange[] } {
  const ctx = {
    now, projects: [...state.projects.values()], sections: [...state.sections.values()],
    projectId: livePlace(state, draft.place.value).projectId,
  };
  let { ignored } = draft;
  // Another date in the text may take the place of the one ignored, so look again until none is left.
  for (let round = 0; ; round++) {
    const result = parseQuickAdd(draft.text, { ...ctx, ignored });
    const lost = result.tokens.filter((t) => plain(t.kind));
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

function overruled(draft: Draft, kind: QuickAddTokenKind, person: boolean): boolean {
  if (person && FOR_TASKS.includes(kind)) return true;
  // Reminders have no date, so words like "tomorrow" are part of the title.
  if (kind === 'due' && draft.reminder) return true;
  // A project picked without a section can still be narrowed down by typing "/Section".
  if (kind === 'section') return draft.place.chosen && draft.place.value.sectionId !== null;
  const part = (Object.keys(KINDS) as Part[]).find((p) => KINDS[p].includes(kind))!;
  return draft[part].chosen;
}

export function resolve(draft: Draft, state: State, now: Now): Resolved {
  const person = isForPerson(draft, state);
  const { result } = read(draft, state, now, (kind) => overruled(draft, kind, person));
  const due = draft.reminder ? null : result.due ? onBaseDay(result.due, draft.due.value, now) : draft.due.value;

  let deadline = draft.deadline.value;
  const braces = result.tokens.find((t) => t.kind === 'deadline');
  if (braces) {
    // "{5pm}" belongs to the day that is already set.
    const base = deadline === null ? null : dueOn(dayOf(deadline), timeOf(deadline));
    deadline = readDate(braces.text.slice(1, -1), base, now)?.date ?? result.deadline;
  }

  const base = livePlace(state, draft.place.value);
  let place = base;
  if (result.sectionId) place = { projectId: result.projectId ?? base.projectId, sectionId: result.sectionId, parentId: null };
  else if (result.projectId && result.projectId !== base.projectId) {
    place = { projectId: result.projectId, sectionId: null, parentId: null };
  }

  let alerts = fitAlerts(draft.alerts.value, deadline);
  if (!draft.alerts.chosen) {
    if (draft.wasTimed && !isTimed(due)) alerts = alerts.filter((a) => a.type !== 'relative');
    alerts.push(...result.alerts.filter((a) => !alerts.some((b) => sameAlert(a, b))));
    if (alerts.length === 0 && draft.autoAlert && isTimed(due)) alerts = [DEFAULT_ALERT];
  }
  return {
    title: result.title, tokens: result.tokens, due, deadline,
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
  const words = resolve(draft, state, now).tokens.filter((t) => KINDS[part].includes(t.kind));
  return { ...cut(draft, words), [part]: { value, chosen: true } };
}

const EMPTY: { [P in Part]: (state: State) => Draft[P]['value'] } = {
  due: () => null, deadline: () => null, priority: () => 4, alerts: () => [],
  place: (state) => ({ projectId: inboxId(state) ?? 'inbox', sectionId: null, parentId: null }),
};

/** Removing a chip. Words that set it stay in the title as plain text; new ones may set it again. */
export function clear(draft: Draft, part: Part, state: State, now: Now): Draft {
  const { ignored } = read(draft, state, now, (kind) => KINDS[part].includes(kind));
  return {
    ...draft, ignored, [part]: { value: EMPTY[part](state), chosen: false },
    autoAlert: draft.autoAlert && part !== 'alerts',
  };
}

export function removeAlert(draft: Draft, alert: Alert | AlertDraft, state: State, now: Now): Draft {
  const { tokens } = resolve(draft, state, now);
  const from = tokens.filter((t) =>
    t.kind === 'alert' && parseQuickAdd(t.text, { now, projects: [], sections: [] }).alerts.some((a) => sameAlert(a, alert)));
  return {
    ...draft, autoAlert: false, ignored: [...draft.ignored, ...from.map(({ start, end }) => ({ start, end }))],
    alerts: { ...draft.alerts, value: draft.alerts.value.filter((a) => !sameAlert(a, alert)) },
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
export function editCommands(draft: Draft, first: Draft, id: Id, state: State, now: Now, newId: () => Id): Command[] {
  const to = resolve(draft, state, now);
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

/** Without a deadline nothing can count back from it, and from one without a time only whole days do. */
function fitAlerts<A extends Alert | AlertDraft>(alerts: readonly A[], deadline: Task['deadline']): A[] {
  return alerts.filter((a) => a.type !== 'deadline' || (deadline !== null && (deadline.length > 10 || a.minutesBefore % 1440 === 0)));
}

/** The fields to write when a task gets another deadline outside the editor. */
export function deadlineFields(task: Pick<Task, 'alerts'>, deadline: Task['deadline']): TaskFields {
  const alerts = fitAlerts(task.alerts, deadline);
  return alerts.length < task.alerts.length ? { deadline, alerts } : { deadline };
}
