import { contactsOf, inboxId, locate, searchTasks } from '@todoer/core';
import type { Project, Section, State, Task } from '@todoer/core';
import { archivedRows, projectRows } from '../shell/project-tree.ts';

/** Ignores case and accents, as core's task search does. */
export const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const wordsOf = (query: string): string[] => fold(query).split(/\s+/).filter(Boolean);

/** Those whose text has every word of the query, the ones starting with the query first. */
function matching<T>(items: readonly T[], query: string, textOf: (item: T) => string): T[] {
  const words = wordsOf(query);
  const phrase = words.join(' ');
  const starts: T[] = [];
  const others: T[] = [];
  for (const item of items) {
    const text = fold(textOf(item));
    if (text.startsWith(phrase)) starts.push(item);
    else if (words.every((w) => text.includes(w))) others.push(item);
  }
  return [...starts, ...others];
}

/** Commands match only from the start of a word, so that ordinary searches are not full of them. */
export function commandMatches(text: string, query: string): boolean {
  const words = wordsOf(query);
  const parts = wordsOf(text);
  return words.length > 0 && words.every((w) => parts.some((p) => p.startsWith(w)));
}

/** All projects for an empty query: the Inbox, then as in the sidebar, then archived ones. */
export function findProjects(state: State, query: string): Project[] {
  const inbox = state.projects.get(inboxId(state) ?? '');
  const rows = [...projectRows(state), ...archivedRows(state)].map((r) => r.project);
  return matching(inbox ? [inbox, ...rows] : rows, query, (p) => p.name);
}

export function findSections(state: State, query: string): { section: Section; project: Project }[] {
  if (wordsOf(query).length === 0) return [];
  const all: { section: Section; project: Project }[] = [];
  for (const section of state.sections.values()) {
    const project = state.projects.get(section.projectId);
    if (section.deleted || section.archivedAt !== null || !project || project.deleted || project.archivedAt !== null) continue;
    all.push({ section, project });
  }
  return matching(all, query, (s) => s.section.name);
}

export function findTasks(state: State, query: string): { open: Task[]; completed: Task[] } {
  const all = searchTasks(state, query);
  const firstCompleted = all.findIndex((t) => t.completedAt !== null);
  return firstCompleted < 0 ? { open: all, completed: [] } : { open: all.slice(0, firstCompleted), completed: all.slice(firstCompleted) };
}

/** The first line of the description, or of a note about a contact, with a word that the title lacks, to show why a task was found. */
export function matchingLine(state: State, task: Task, query: string): string | null {
  const title = fold(task.title);
  const missing = wordsOf(query).filter((w) => !title.includes(w));
  if (missing.length === 0) return null;
  return [task.description, ...contactsOf(state, task.id).map((c) => c.note)].join('\n').split('\n').find((line) => missing.some((w) => fold(line).includes(w)))?.trim() ?? null;
}

export function projectOf(state: State, task: Task): Project | undefined {
  return state.projects.get(locate(state, task).projectId);
}
