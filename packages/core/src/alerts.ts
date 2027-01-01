/** Which alerts exist and when they are due. Pure: the time zone is always passed in, as an IANA name. */
import { formatDue } from './dates.ts';
import type { Now } from './dates.ts';
import { locate } from './store.ts';
import type { Alert, Clock, Due, Id, State, Task } from './types.ts';
import { isMoment, localTask, momentMs, toLocal, wallMs, zonedMs } from './zones.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const DAY_MINUTES = 24 * 60;
/** Alerts "before" a date or deadline without a time count back from this hour of its day. */
const ALL_DAY_TIME = '09:00';

export interface DueAlert {
  taskId: Id;
  title: string;
  due: Due | null;
  deadline: Task['deadline'];
  /** Whether it counts from the deadline, and so tells of that. */
  forDeadline: boolean;
  /** When it should be shown, in ms since 1970. */
  at: number;
}

/** An alert together with the moment, in ms, it got its present time. If that is later than `at`, it is not news. */
export type OpenAlert = DueAlert & { setAt: number };

/**
 * When an alert is due, in ms since 1970; null when it counts from a due date or deadline the task does not have.
 * Whole days go back on the calendar, so "1 day before" 09:00 is 09:00 also when the clocks change in
 * between; the hours and minutes left over are real time.
 */
export function alertTime(alert: Alert, { due, deadline }: Pick<Task, 'due' | 'deadline'>, timeZone: string): number | null {
  if (alert.type === 'absolute') return isMoment(alert.at) ? momentMs(alert.at) : zonedMs(wallMs(alert.at), timeZone);
  const from = alert.type === 'deadline' ? deadline : due?.date ?? null;
  if (from === null) return null;
  const days = Math.trunc(alert.minutesBefore / DAY_MINUTES);
  const wall = wallMs(from.includes('T') ? toLocal(from, timeZone) : `${from}T${ALL_DAY_TIME}`);
  const start = days === 0 && isMoment(from) ? momentMs(from) : zonedMs(wall - days * DAY, timeZone);
  return start - (alert.minutesBefore - days * DAY_MINUTES) * MINUTE;
}

const clockMs = (clock: Clock | undefined): number => Number(clock?.slice(0, 15) ?? 0);

function setAt(state: State, task: Task, alert: Alert): number {
  const fields = ['alerts', 'completedAt', 'deleted', ...(alert.type === 'relative' ? ['due'] : alert.type === 'deadline' ? ['deadline'] : [])];
  return Math.max(...fields.map((field) => clockMs(state.clocks.get(`task:${task.id}:${field}`))));
}

/** All alerts of open tasks, past and future, one per task and moment. Their dates are local to the zone. */
export function openAlerts(state: State, timeZone: string): OpenAlert[] {
  const out: OpenAlert[] = [];
  for (const task of state.tasks.values()) {
    if (task.deleted || task.completedAt !== null || task.alerts.length === 0) continue;
    // Where it is shown: a task of a deleted project is in the Inbox and still counts.
    const { projectId, sectionId } = locate(state, task);
    if (state.projects.get(projectId)?.archivedAt || state.sections.get(sectionId ?? '')?.archivedAt) continue;
    const seen = new Set<number>();
    for (const alert of task.alerts) {
      const at = alertTime(alert, task, timeZone);
      if (at === null || Number.isNaN(at) || seen.has(at)) continue;
      seen.add(at);
      const { id: taskId, title, due, deadline } = localTask(task, timeZone);
      out.push({ taskId, title, due, deadline, forDeadline: alert.type === 'deadline', at, setAt: setAt(state, task, alert) });
    }
  }
  return out;
}

/** What an alert says below the title: when the task is due, or its deadline. */
export function alertBody({ due, deadline, forDeadline }: Pick<DueAlert, 'due' | 'deadline' | 'forDeadline'>, now: Now): string {
  if (deadline !== null && (forDeadline || !due)) return `Deadline: ${formatDue({ date: deadline, string: '', recurring: false }, now)}`;
  return due ? formatDue({ ...due, recurring: false }, now) : '';
}
