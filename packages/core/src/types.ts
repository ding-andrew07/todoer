/** Shared data contract. Every client (app, server, Markdown folder, importer) uses these types. */

export type Id = string;
/** Local calendar date, YYYY-MM-DD. */
export type ISODate = string;
/**
 * Local wall-clock date-time without zone, YYYY-MM-DDTHH:mm. Stored and synced as a moment in UTC instead,
 * YYYY-MM-DDTHH:mmZ: see zones.ts.
 */
export type ISODateTime = string;
export type Priority = 1 | 2 | 3 | 4; // 1 is the highest, as shown in the UI

export interface Due {
  /** ISODate for all-day, ISODateTime when a time is set. */
  date: string;
  /** Canonical text the rule is re-read from, e.g. "every friday at 3pm". */
  string: string;
  recurring: boolean;
  /** Where the times in a repeating rule are meant, as an IANA name. In local data only when that is another zone. */
  zone?: string;
}

export type Alert =
  /** Counts back from the due date. */
  | { id: Id; type: 'relative'; minutesBefore: number }
  /** Counts back from the deadline. */
  | { id: Id; type: 'deadline'; minutesBefore: number }
  | { id: Id; type: 'absolute'; at: ISODateTime };

export interface Task {
  id: Id;
  title: string;
  description: string;
  projectId: Id;
  sectionId: Id | null;
  parentId: Id | null;
  /** Fractional index: compare as plain strings among siblings. */
  order: string;
  priority: Priority;
  due: Due | null;
  /** ISODate for the whole day, ISODateTime when a time is set. Never repeats. */
  deadline: ISODate | ISODateTime | null;
  alerts: Alert[];
  /** Kept on Home under Reminders until done; never counts as missed. Has no due date, but can have a deadline. */
  reminder: boolean;
  reminderOrder: string | null;
  /** Place on Home among tasks of the same priority. Null until the user arranges them there. */
  homeOrder: string | null;
  /** For people: months after which it is time to be in touch again. Null: no such wish. */
  keepInTouch: number | null;
  collapsed: boolean;
  /** UTC ISO timestamp, or null while open. Repeating tasks stay open and log a Completion instead. */
  completedAt: string | null;
  createdAt: string;
  deleted: boolean;
}

export type Layout = 'list' | 'board' | 'calendar';

export interface ViewOptions {
  layout: Layout;
  showCompleted: boolean;
  groupBy: 'none' | 'date' | 'deadline' | 'priority' | 'created';
  sortBy: 'manual' | 'date' | 'deadline' | 'priority' | 'title' | 'created';
  sortDir: 'asc' | 'desc';
  filterPriority: Priority[];
  filterDue: 'all' | 'today' | 'week' | 'overdue' | 'none';
  /** Added later: applyPatches fills it in for views stored without it. */
  filterDeadline: 'all' | 'today' | 'week' | 'overdue' | 'none';
}

export interface Project {
  id: Id;
  name: string;
  description: string;
  color: string;
  icon: string;
  parentId: Id | null;
  order: string;
  favorite: boolean;
  isInbox: boolean;
  view: ViewOptions;
  archivedAt: string | null;
  deleted: boolean;
}

export interface Section {
  id: Id;
  projectId: Id;
  name: string;
  order: string;
  collapsed: boolean;
  /** Its open top-level tasks are people, see isPerson. */
  people: boolean;
  archivedAt: string | null;
  deleted: boolean;
}

/** One finished occurrence. Titles are copied so history survives edits and deletes. */
export interface Completion {
  id: Id;
  taskId: Id;
  title: string;
  projectId: Id;
  /** Due date of the occurrence that was completed. */
  dueDate: string | null;
  completedAt: string;
  deleted: boolean;
}

export type ContactKind = 'met' | 'call' | 'message';

/** One time the user was in touch with a person. */
export interface Contact {
  id: Id;
  /** The task that stands for the person. */
  personId: Id;
  date: ISODate;
  kind: ContactKind;
  note: string;
  createdAt: string;
  deleted: boolean;
}

export interface Entities {
  task: Task;
  project: Project;
  section: Section;
  completion: Completion;
  contact: Contact;
}
export type EntityType = keyof Entities;

/** Hybrid logical clock, sortable as a plain string: `<ms padded to 15>-<counter padded to 5>-<deviceId>`. */
export type Clock = string;

/**
 * The only unit of change. Merging is per field and the higher clock wins, so patches can arrive
 * in any order, more than once, from any device, and every copy ends up identical.
 */
export type Patch = {
  [T in EntityType]: { type: T; id: Id; fields: Partial<Omit<Entities[T], 'id'>>; clock: Clock };
}[EntityType];

export interface State {
  tasks: Map<Id, Task>;
  projects: Map<Id, Project>;
  sections: Map<Id, Section>;
  completions: Map<Id, Completion>;
  contacts: Map<Id, Contact>;
  /** Clock of each field's current value, keyed `${type}:${id}:${field}`. */
  clocks: Map<string, Clock>;
}
