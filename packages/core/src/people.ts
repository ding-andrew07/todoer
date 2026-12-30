import { addMonths, diffDays } from './dates.ts';
import { deviceLocalDate, isActive } from './select.ts';
import type { ToLocalDate } from './select.ts';
import { compareOrder, isPerson, locate } from './store.ts';
import type { Contact, ContactKind, Id, ISODate, State, Task } from './types.ts';

export const CONTACT_KINDS: readonly { kind: ContactKind; label: string }[] = [
  { kind: 'met', label: 'Met' }, { kind: 'call', label: 'Call' }, { kind: 'message', label: 'Message' },
];
export const contactLabel = (kind: ContactKind): string => CONTACT_KINDS.find((k) => k.kind === kind)!.label;

/** Newest first; of the same day, the one written down last comes first. */
const newestFirst = (a: Contact, b: Contact): number => {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return a.id < b.id ? 1 : -1;
};

/** Every list of people asks for this per row, so it is worked out once per state. */
const cache = new WeakMap<State['contacts'], Map<Id, Contact[]>>();

/** The times the user was in touch with a person, newest first. */
export function contactsOf(state: State, personId: Id): readonly Contact[] {
  let all = cache.get(state.contacts);
  if (!all) {
    all = new Map();
    for (const contact of state.contacts.values()) {
      if (contact.deleted || contact.date === '') continue;
      const list = all.get(contact.personId);
      if (list) list.push(contact);
      else all.set(contact.personId, [contact]);
    }
    for (const list of all.values()) list.sort(newestFirst);
    cache.set(state.contacts, all);
  }
  return all.get(personId) ?? [];
}

export const lastContact = (state: State, personId: Id): Contact | null => contactsOf(state, personId)[0] ?? null;
export const lastMet = (state: State, personId: Id): Contact | null =>
  contactsOf(state, personId).find((c) => c.kind === 'met') ?? null;

/** The day from which it is time to be in touch again, or null without such a wish. Without any contact it counts from when the person was added. */
export function reachOutDate(state: State, person: Task, toLocalDate: ToLocalDate = deviceLocalDate): ISODate | null {
  if (person.keepInTouch === null) return null;
  const from = lastContact(state, person.id)?.date ?? (person.createdAt === '' ? null : toLocalDate(person.createdAt));
  return from === null ? null : addMonths(from, person.keepInTouch);
}

export function reachOutDue(state: State, person: Task, today: ISODate, toLocalDate: ToLocalDate = deviceLocalDate): boolean {
  const date = reachOutDate(state, person, toLocalDate);
  return date !== null && date <= today;
}

/** The people it is time to be in touch with again, those waiting longest first. */
export function peopleToReach(state: State, today: ISODate, toLocalDate: ToLocalDate = deviceLocalDate): Task[] {
  return [...state.tasks.values()]
    .filter((t) => t.keepInTouch !== null && isPerson(state, t) && isActive(state, t))
    .map((person) => ({ person, since: reachOutDate(state, person, toLocalDate) }))
    .filter((p): p is { person: Task; since: ISODate } => p.since !== null && p.since <= today)
    .sort((a, b) => (a.since === b.since ? compareOrder(a.person, b.person) : a.since < b.since ? -1 : 1))
    .map(({ person }) => person);
}

/** The person a task is a next step for, at any depth, or null. */
export function personOf(state: State, task: Task): Task | null {
  let at = task;
  for (let parentId = locate(state, at).parentId; parentId !== null; parentId = locate(state, at).parentId) {
    at = state.tasks.get(parentId)!;
  }
  return at !== task && isPerson(state, at) ? at : null;
}

/** How long ago a day was, in whole units: "today", "3 days ago", "6 months ago". */
export function agoText(date: ISODate, today: ISODate): string {
  const days = diffDays(today, date);
  if (days < 0) return days === -1 ? 'tomorrow' : `in ${-days} days`;
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  const ago = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  if (days < 14) return ago(days, 'day');
  let months = 0;
  while (addMonths(date, months + 1) <= today) months++;
  if (months < 2) return ago(Math.floor(days / 7), 'week');
  return months < 12 ? ago(months, 'month') : ago(Math.floor(months / 12), 'year');
}

const oneLine = (text: string): string => text.replace(/\s*[\r\n]+\s*/g, ' ').trim();
const indented = (text: string): string => text.trim().replace(/\r\n?|\n/g, '\n  ');

/**
 * Everything about the people of all projects, to read. Null when there are none. It names no
 * "days ago", so the text changes only when the data does.
 */
export function renderPeople(state: State): string | null {
  const groups = new Map<Id, Task[]>();
  const steps = new Map<Id, Task[]>();
  for (const task of [...state.tasks.values()].sort(compareOrder)) {
    if (task.deleted || task.completedAt !== null) continue;
    const { sectionId } = locate(state, task);
    if (isPerson(state, task)) groups.set(sectionId!, [...groups.get(sectionId!) ?? [], task]);
    else {
      const person = personOf(state, task);
      if (person) steps.set(person.id, [...steps.get(person.id) ?? [], task]);
    }
  }
  const blocks: string[] = [];
  const sections = [...state.sections.values()].filter((s) => groups.has(s.id) && s.archivedAt === null).sort(compareOrder);
  const byProject = sections.map((section) => ({ section, project: state.projects.get(section.projectId)! }))
    .filter(({ project }) => project.archivedAt === null)
    .sort((a, b) => compareOrder(a.project, b.project) || compareOrder(a.section, b.section));
  for (const { section, project } of byProject) {
    blocks.push(`## ${oneLine(project.name)} / ${oneLine(section.name)}`);
    for (const person of groups.get(section.id)!) {
      const contacts = contactsOf(state, person.id);
      const facts = [
        `- Last contact: ${contacts[0]?.date ?? 'none'}`,
        `- Last met: ${lastMet(state, person.id)?.date ?? 'never'}`,
        ...(person.keepInTouch === null ? [] : [`- Keep in touch: every ${person.keepInTouch === 1 ? 'month' : `${person.keepInTouch} months`}`]),
      ];
      blocks.push(`### ${oneLine(person.title)}`);
      if (person.description.trim() !== '') blocks.push(person.description.trim());
      blocks.push(facts.join('\n'));
      const next = steps.get(person.id) ?? [];
      if (next.length > 0) {
        blocks.push(`Next time:\n\n${next.map((t) => `- ${oneLine(t.title)}${t.due ? ` (${t.due.date})` : ''}`).join('\n')}`);
      }
      if (contacts.length > 0) {
        blocks.push(`Timeline:\n\n${contacts.map((c) => `- ${c.date}, ${contactLabel(c.kind)}${c.note.trim() === '' ? '' : `: ${indented(c.note)}`}`).join('\n')}`);
      }
    }
  }
  return blocks.length === 0 ? null : `${blocks.join('\n\n')}\n`;
}
