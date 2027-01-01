import type { Alert, Due, Entities, EntityType, Patch, ViewOptions } from '@todoer/core';
import { validZone } from './push-api.ts';

export interface SyncRequest {
  deviceId: string;
  cursor: number;
  patches: Patch[];
}

export type SyncErrorCode = 'invalid_request' | 'invalid_patch' | 'clock_skew';

/** A request the server refuses. `index` is the position of the offending patch, when there is one. */
export class SyncError extends Error {
  readonly status = 400;
  readonly code: SyncErrorCode;
  readonly index: number | undefined;

  constructor(code: SyncErrorCode, message: string, index?: number) {
    super(message);
    this.name = 'SyncError';
    this.code = code;
    this.index = index;
  }
}

export const MAX_SKEW_MS = 5 * 60_000;

type Check = (value: unknown) => boolean;
type Shape<T> = Record<keyof T, Check>;

const DEVICE = /^[A-Za-z0-9_.:-]{1,64}$/;
const CLOCK = /^(\d{15})-\d{5}-([A-Za-z0-9_.:-]{1,64})$/;
// Printable ASCII without spaces, so ids compare the same in SQLite and JavaScript.
const ID = /^[\x21-\x7e]{1,200}$/;

const bool: Check = (v) => typeof v === 'boolean';
const text = (max: number): Check => (v) => typeof v === 'string' && v.length <= max;
const matching = (pattern: RegExp): Check => (v) => typeof v === 'string' && pattern.test(v);
const oneOf = (...allowed: unknown[]): Check => (v) => allowed.includes(v);
const either = (...checks: Check[]): Check => (v) => checks.some((check) => check(v));
const orNull = (check: Check): Check => (v) => v === null || check(v);
const listOf = (check: Check, max: number): Check => (v) => Array.isArray(v) && v.length <= max && v.every(check);
const shape = <T>(checks: Shape<T>): Check => {
  const entries = Object.entries(checks) as [string, Check][];
  return (v) => isObject(v) && Object.keys(v).length === entries.length
    && entries.every(([key, check]) => Object.hasOwn(v, key) && check(v[key]));
};

const id = matching(ID);
// Core uses '' for a reference that is not known yet.
const ref = either(id, oneOf(''));
const order = matching(/^[0-9A-Za-z]{1,2000}$/);
const localTime = (v: unknown, pattern: RegExp): boolean => {
  if (typeof v !== 'string' || !pattern.test(v)) return false;
  // Rolls over for days like Feb 30, which then no longer match the input.
  const ms = Date.parse(`${v.length === 10 ? `${v}T00:00` : v}:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(v);
};
const date: Check = (v) => localTime(v, /^\d{4}-\d\d-\d\d$/);
const dateTime: Check = (v) => localTime(v, /^\d{4}-\d\d-\d\dT\d\d:\d\d$/);
const moment: Check = (v) => typeof v === 'string' && v.endsWith('Z') && dateTime(v.slice(0, -1));
// Without a zone from clients and data from before times were moments.
const anyDate = either(date, dateTime, moment);
const timestamp: Check = (v) => matching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,9})?Z$/)(v)
  && !Number.isNaN(Date.parse(v as string));

const title = text(20_000);
const description = text(200_000);
const label = text(100);

const dueShape = { date: anyDate, string: text(1000), recurring: bool };
const due = either(
  shape<Omit<Due, 'zone'>>(dueShape),
  shape<Required<Due>>({ ...dueShape, zone: (v) => typeof v === 'string' && validZone(v) }),
);
const minutes: Check = (v) => Number.isSafeInteger(v) && Math.abs(v as number) <= 1e9;
const alert = either(
  shape<Extract<Alert, { type: 'relative' }>>({ id, type: oneOf('relative'), minutesBefore: minutes }),
  shape<Extract<Alert, { type: 'deadline' }>>({ id, type: oneOf('deadline'), minutesBefore: minutes }),
  shape<Extract<Alert, { type: 'absolute' }>>({ id, type: oneOf('absolute'), at: either(dateTime, moment) }),
);
const months: Check = (v) => Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= 120;
const DAYS = oneOf('all', 'today', 'week', 'overdue', 'none');
const fullView = shape<ViewOptions>({
  layout: oneOf('list', 'board', 'calendar'),
  showCompleted: bool,
  groupBy: oneOf('none', 'date', 'deadline', 'priority', 'created'),
  sortBy: oneOf('manual', 'date', 'deadline', 'priority', 'title', 'created'),
  sortDir: oneOf('asc', 'desc'),
  filterPriority: listOf(oneOf(1, 2, 3, 4), 10),
  filterDue: DAYS,
  filterDeadline: DAYS,
});
// Clients and data from before the deadline filter do not have it.
const view: Check = (v) => fullView(isObject(v) ? { filterDeadline: 'all', ...v } : v);

/** The compiler keeps this complete: a field added to core's types fails to build until it is listed here. */
const FIELDS: { [T in EntityType]: Shape<Omit<Entities[T], 'id'>> } = {
  task: {
    title, description, projectId: ref, sectionId: orNull(ref), parentId: orNull(ref), order,
    priority: oneOf(1, 2, 3, 4), due: orNull(due), deadline: orNull(anyDate), alerts: listOf(alert, 100),
    reminder: bool, reminderOrder: orNull(order), homeOrder: orNull(order), keepInTouch: orNull(months), collapsed: bool,
    completedAt: orNull(timestamp), createdAt: either(timestamp, oneOf('')), deleted: bool,
  },
  project: {
    name: title, description, color: label, icon: label, parentId: orNull(ref), order, favorite: bool,
    isInbox: bool, view, archivedAt: orNull(timestamp), deleted: bool,
  },
  section: {
    projectId: ref, name: title, order, collapsed: bool, people: bool, archivedAt: orNull(timestamp), deleted: bool,
  },
  completion: {
    taskId: ref, title, projectId: ref, dueDate: orNull(anyDate),
    completedAt: either(timestamp, oneOf('')), deleted: bool,
  },
  contact: {
    personId: ref, date, kind: oneOf('met', 'call', 'message'), note: description,
    createdAt: either(timestamp, oneOf('')), deleted: bool,
  },
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function checkPatch(patch: unknown, index: number, nowMs: number): void {
  const fail = (what: string): never => {
    throw new SyncError('invalid_patch', `Patch ${index}: ${what}`, index);
  };
  if (!isObject(patch)) return fail('not an object');
  if (typeof patch.type !== 'string' || !Object.hasOwn(FIELDS, patch.type)) return fail('unknown type');
  if (!id(patch.id)) return fail('bad id');
  const clock = typeof patch.clock === 'string' ? CLOCK.exec(patch.clock) : null;
  if (!clock) return fail('bad clock');
  if (Number(clock[1]) > nowMs + MAX_SKEW_MS) {
    throw new SyncError('clock_skew', `Patch ${index}: clock is more than 5 minutes ahead of the server`, index);
  }
  if (!isObject(patch.fields)) return fail('bad fields');
  const known = FIELDS[patch.type as EntityType] as Record<string, Check>;
  for (const [field, value] of Object.entries(patch.fields)) {
    if (!Object.hasOwn(known, field)) return fail(`unknown field in ${patch.type}`);
    // In-process callers can pass undefined, which JSON would have dropped.
    if (value !== undefined && !known[field]!(value)) return fail(`bad value for ${patch.type}.${field}`);
  }
}

/** Throws SyncError unless the whole request is well formed. Messages never quote the user's data. */
export function checkRequest(request: unknown, nowMs: number): asserts request is SyncRequest {
  if (!isObject(request)) throw new SyncError('invalid_request', 'Expected an object');
  const { deviceId, cursor, patches } = request;
  if (typeof deviceId !== 'string' || !DEVICE.test(deviceId)) throw new SyncError('invalid_request', 'Bad deviceId');
  if (!Number.isSafeInteger(cursor) || (cursor as number) < 0) throw new SyncError('invalid_request', 'Bad cursor');
  if (!Array.isArray(patches)) throw new SyncError('invalid_request', 'Bad patches');
  patches.forEach((patch, index) => checkPatch(patch, index, nowMs));
}
