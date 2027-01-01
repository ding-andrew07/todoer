/**
 * Times are stored as moments, "2027-01-05T13:00Z", so they mean the same everywhere. All other code works with
 * the wall clock of the device: localize() on the way in, pinPatches() on the way out. Whole days have no zone.
 */
import { nextDue } from './dates.ts';
import type { Now } from './dates.ts';
import type { Alert, Clock, Completion, Due, Id, Patch, State, Task } from './types.ts';

const DAY = 24 * 60 * 60_000;

const formats = new Map<string, Intl.DateTimeFormat>();

/** How far local time is ahead of UTC at a moment, in ms. Throws a RangeError for an unknown zone. */
function offsetAt(ms: number, timeZone: string): number {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23',
      year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formats.set(timeZone, format);
  }
  const [mo, d, y, h, mi, s] = format.format(ms).match(/\d+/g)!.map(Number) as [number, number, number, number, number, number];
  return Date.UTC(y, mo - 1, d, h, mi, s) - Math.floor(ms / 1000) * 1000;
}

/** The moment of a wall-clock time, written as if it were UTC. A skipped time moves on by the gap; of a repeated one the first counts. */
export function zonedMs(wall: number, timeZone: string): number {
  if (Number.isNaN(wall)) return NaN;
  const before = offsetAt(wall - DAY, timeZone);
  const after = offsetAt(wall + DAY, timeZone);
  if (before === after) return wall - before;
  const fits = [before, after].filter((offset) => offsetAt(wall - offset, timeZone) === offset);
  return wall - (fits.length > 0 ? Math.max(...fits) : before);
}

export function wallMs(dateTime: string): number {
  const [y, mo, d, h, mi] = dateTime.split(/[-T:]/).map(Number) as [number, number, number, number, number];
  return Date.UTC(y, mo - 1, d, h, mi);
}

const WALL = /^\d{4}-\d\d-\d\dT\d\d:\d\d$/;
const MOMENT = /^\d{4}-\d\d-\d\dT\d\d:\d\dZ$/;

/** Whether a stored date is a moment, rather than a whole day or a local time. */
export const isMoment = (date: string): boolean => MOMENT.test(date);
export const momentMs = (moment: string): number => Date.parse(moment.replace('Z', ':00Z'));

const minuteText = (ms: number): string => new Date(ms).toISOString().slice(0, 16);

/** Local date and time at a moment. */
export function nowIn(ms: number, timeZone: string): Now {
  const [date, time] = minuteText(ms + offsetAt(ms, timeZone)).split('T') as [string, string];
  return { date, time };
}

/** A stored date as the clock in this zone shows it. Whole days and times without a zone stay as they are. */
export function toLocal(date: string, timeZone: string): string {
  if (!isMoment(date)) return date;
  const ms = momentMs(date);
  return Number.isNaN(ms) ? date : minuteText(ms + offsetAt(ms, timeZone));
}

/** The moment to store for a local time. Whole days, moments and what is no date stay as they are. */
export function toMoment(date: string, timeZone: string): string {
  if (!WALL.test(date) || Number.isNaN(wallMs(date)) || minuteText(wallMs(date)) !== date) return date;
  return `${minuteText(zonedMs(wallMs(date), timeZone))}Z`;
}

// ---------- Reading ----------

function localDue(due: Due, timeZone: string): Due {
  if (!isMoment(due.date)) return due;
  const { zone, ...rest } = due;
  // A rule from here needs no mention of its zone.
  return { ...rest, date: toLocal(due.date, timeZone), ...(zone !== undefined && zone !== timeZone && { zone }) };
}

export function localTask<T extends Pick<Task, 'due' | 'deadline' | 'alerts'>>(task: T, timeZone: string): T {
  const { due, deadline, alerts } = task;
  const fixed = alerts.some((a) => a.type === 'absolute' && isMoment(a.at));
  if (!(due && isMoment(due.date)) && !(deadline && isMoment(deadline)) && !fixed) return task;
  return {
    ...task,
    due: due && localDue(due, timeZone),
    deadline: deadline && toLocal(deadline, timeZone),
    alerts: fixed ? alerts.map((a) => (a.type === 'absolute' ? { ...a, at: toLocal(a.at, timeZone) } : a)) : alerts,
  };
}

const localCompletion = (done: Completion, timeZone: string): Completion =>
  (done.dueDate !== null && isMoment(done.dueDate) ? { ...done, dueDate: toLocal(done.dueDate, timeZone) } : done);

/** Makes a function that turns stored data into local times. What did not change keeps its identity between calls. */
export function localizer(): (state: State, timeZone: string) => State {
  let zone = '';
  let from: State | null = null;
  let to: State | null = null;
  let tasks = new WeakMap<Task, Task>();
  let completions = new WeakMap<Completion, Completion>();

  function each<T extends object>(items: Map<Id, T>, known: WeakMap<T, T>, change: (item: T) => T): Map<Id, T> {
    let changed = false;
    const out = new Map<Id, T>();
    for (const [id, item] of items) {
      let local = known.get(item);
      if (!local) known.set(item, (local = change(item)));
      if (local !== item) changed = true;
      out.set(id, local);
    }
    return changed ? out : items;
  }

  return (state, timeZone) => {
    if (timeZone !== zone) {
      zone = timeZone;
      from = to = null;
      tasks = new WeakMap();
      completions = new WeakMap();
    }
    if (state === from) return to!;
    to = {
      ...state,
      tasks: from?.tasks === state.tasks ? to!.tasks : each(state.tasks, tasks, (t) => localTask(t, timeZone)),
      completions: from?.completions === state.completions ? to!.completions
        : each(state.completions, completions, (c) => localCompletion(c, timeZone)),
    };
    from = state;
    return to;
  };
}

// ---------- Writing ----------

function pinnedDue(due: Due, timeZone: string): Due {
  const { zone, ...rest } = due;
  const date = toMoment(due.date, timeZone);
  // Only a rule has to know later on where its "at 3pm" is.
  return { ...rest, date, ...(due.recurring && isMoment(date) && { zone: zone ?? timeZone }) };
}

const pinnedAlerts = (alerts: Alert[], timeZone: string): Alert[] =>
  alerts.map((a) => (a.type === 'absolute' ? { ...a, at: toMoment(a.at, timeZone) } : a));

/** Changes made in local time, as they are to be stored. */
export function pinPatches(patches: readonly Patch[], timeZone: string): Patch[] {
  return patches.map((patch): Patch => {
    if (patch.type === 'completion') {
      const { dueDate } = patch.fields;
      return dueDate ? { ...patch, fields: { ...patch.fields, dueDate: toMoment(dueDate, timeZone) } } : patch;
    }
    if (patch.type !== 'task') return patch;
    const { due, deadline, alerts } = patch.fields;
    if (!due && !deadline && !alerts) return patch;
    return {
      ...patch,
      fields: {
        ...patch.fields,
        ...(due && { due: pinnedDue(due, timeZone) }),
        ...(deadline && { deadline: toMoment(deadline, timeZone) }),
        ...(alerts && { alerts: pinnedAlerts(alerts, timeZone) }),
      },
    };
  });
}

/** Just after a clock: wins over that value only, not over an edit made since on a device that is offline. */
const justAfter = (clock: Clock): Clock => `${clock.slice(0, 16)}${String(Number(clock.slice(16, 21)) + 1).padStart(5, '0')}-pin`;

/**
 * Turns times stored without a zone, by an older version or an import, into moments. They were meant for the zone
 * the user is in. Several devices doing so write the very same patches.
 */
export function pinOldTimes(state: State, timeZone: string): Patch[] {
  const out: Patch[] = [];
  for (const { id, due, deadline, alerts } of state.tasks.values()) {
    const old: Partial<Task>[] = [];
    if (due && WALL.test(due.date)) old.push({ due });
    if (deadline && WALL.test(deadline)) old.push({ deadline });
    if (alerts.some((a) => a.type === 'absolute' && WALL.test(a.at))) old.push({ alerts });
    for (const fields of old) {
      const clock = state.clocks.get(`task:${id}:${Object.keys(fields)[0]!}`);
      if (clock === undefined || Number(clock.slice(16, 21)) >= 99_999) continue;
      const [patch] = pinPatches([{ type: 'task', id, fields, clock: justAfter(clock) }], timeZone);
      // A time that does not exist cannot be read, and trying again would not help.
      if (JSON.stringify(patch!.fields) !== JSON.stringify(fields)) out.push(patch!);
    }
  }
  return out;
}

/**
 * A task has one date, which is either when to do it or a deadline. Where an older version, an import or a Markdown file
 * gave it both on the same day, it is a deadline, with the time if only the date has one. Two different days are left
 * alone, as neither can be told from the other. Like pinOldTimes, several devices write the very same patches.
 */
export function mergeDeadlines(state: State, timeZone: string): Patch[] {
  const out: Patch[] = [];
  for (const task of state.tasks.values()) {
    const { id, due, deadline, alerts } = task;
    if (!due || !deadline || due.recurring || task.reminder || task.deleted || task.completedAt !== null) continue;
    // Those get their zone first.
    if (WALL.test(due.date) || WALL.test(deadline)) continue;
    if (toLocal(due.date, timeZone).slice(0, 10) !== toLocal(deadline, timeZone).slice(0, 10)) continue;
    const fields: Partial<Task> = { due: null };
    if (deadline.length === 10 && due.date.length > 10) fields.deadline = due.date;
    if (alerts.some((a) => a.type === 'relative')) fields.alerts = countFromDeadline(alerts);
    const clocks = Object.keys(fields).map((name) => state.clocks.get(`task:${id}:${name}`));
    if (clocks.some((clock) => clock === undefined || Number(clock.slice(16, 21)) >= 99_999)) continue;
    Object.entries(fields).forEach(([name, value], i) =>
      out.push({ type: 'task', id, fields: { [name]: value }, clock: justAfter(clocks[i]!) }));
  }
  return out;
}

/** Alerts before the date become alerts before the deadline, each once. */
function countFromDeadline(alerts: readonly Alert[]): Alert[] {
  const out: Alert[] = [];
  for (const alert of alerts) {
    const next: Alert = alert.type === 'relative' ? { ...alert, type: 'deadline' } : alert;
    if (next.type !== 'deadline' || !out.some((a) => a.type === 'deadline' && a.minutesBefore === next.minutesBefore)) out.push(next);
  }
  return out;
}

// ---------- Repeating ----------

/** nextDue for a local date whose rule may come from another zone: "every day at 8am" goes by the clock there. */
export function nextDueIn(due: Due, now: Now, timeZone: string): Due | null {
  const { zone } = due;
  if (zone === undefined || zone === timeZone || due.date.length === 10) return nextDue(due, now);
  const there = (date: string): string => toLocal(toMoment(date, timeZone), zone);
  const [date, time] = there(`${now.date}T${now.time}`).split('T') as [string, string];
  const next = nextDue({ ...due, date: there(due.date) }, { date, time });
  return next && { ...next, date: toLocal(toMoment(next.date, zone), timeZone), zone };
}
