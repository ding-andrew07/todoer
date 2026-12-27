/**
 * What to compare a file with after only some of its lines could be applied. The file keeps the person's text, so
 * comparing the next save with the original version again would repeat what was already done: finish a repeating
 * task twice, add copies again, or undo changes made in the app since. The new base is the old one with the
 * applied changes made to it.
 */
import { applyPatches, ClockSource, emptyState, execute, parseProject, renderProject } from '@todoer/core';
import type { Command, Id, LineError, Patch, ProjectDoc, State } from '@todoer/core';

/** A line with a copied id that became a new task. The file still shows the old id. */
export interface Copy {
  line: string;
  id: Id;
}

export interface Rebased {
  base: string;
  copies: Copy[];
}

interface Model {
  state: State;
  /** Tasks shown as "[x]". */
  done: Set<Id>;
}

const TASK_ID = /<!--\s*t:([^\s<>]+?)\s*-->/g;
const SECTION_ID = /<!--\s*s:([^\s<>]+?)\s*-->/g;
const CLOCK = '000000000000000-00000-base';

function decodeId(raw: string): Id {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

const idsIn = (text: string, pattern: RegExp): Id[] => [...text.matchAll(pattern)].map((m) => decodeId(m[1]!));

export const taskIdsIn = (text: string): Id[] => idsIn(text, TASK_ID);

function modelOf(texts: readonly string[]): Model {
  const patches: Patch[] = [];
  const done = new Set<Id>();
  let n = 0;
  const order = (): string => `${String(++n).padStart(8, '0')}V`;
  for (const text of texts) {
    const { doc } = parseProject(text);
    if (doc.id === null) continue;
    const projectId = doc.id;
    patches.push({ type: 'project', id: projectId, fields: { name: doc.name ?? '' }, clock: CLOCK });
    for (const { id, name } of doc.sections) {
      if (id !== null) patches.push({ type: 'section', id, fields: { projectId, name, order: order() }, clock: CLOCK });
    }
    for (const task of doc.tasks) {
      if (task.id === null) continue;
      if (task.done) done.add(task.id);
      const { title, description, priority, deadline, reminder, due } = task;
      patches.push({
        type: 'task', id: task.id, clock: CLOCK,
        fields: {
          title, description, priority, deadline, reminder, projectId, order: order(),
          sectionId: task.section === null ? null : doc.sections[task.section]!.id,
          parentId: task.parent === null ? null : doc.tasks[task.parent]!.id,
          due: due && { date: due.next ?? due.text, string: due.text, recurring: due.next !== null },
          alerts: task.alerts.map((a, i) => ({ id: `${i}`, ...a })),
        },
      });
    }
  }
  return { state: applyPatches(emptyState(), patches), done };
}

function render({ state, done }: Model, projectId: Id, phrases: ReadonlyMap<Id, string> = new Map()): string {
  return renderProject(state, projectId).split('\n').map((line) => {
    const m = /^( *- \[) (\] .*<!-- t:(\S+) -->)$/.exec(line);
    if (!m) return line;
    const id = decodeId(m[3]!);
    const phrase = phrases.get(id);
    const rest = phrase === undefined ? m[2]! : m[2]!.replace(/(?<!\\)\(due: [^()]*\)/, () => `(due: ${phrase})`);
    return `${m[1]}${done.has(id) ? 'x' : ' '}${rest}`;
  }).join('\n');
}

export interface PlannedFile {
  projectId: Id;
  /** The text the edit was compared with. */
  base: string;
  edited: string;
  errors: readonly LineError[];
}

/** New bases for the files, given the commands that were applied for all of them together. */
export function rebase(files: readonly PlannedFile[], commands: readonly Command[]): Map<Id, Rebased> {
  const model = modelOf(files.map((f) => f.base));
  const others: Command[] = [];
  for (const command of commands) {
    // Finished tasks leave a rendered file, but here their line has to stay.
    if (command.type === 'task.complete') model.done.add(command.id);
    else if (command.type === 'task.reopen') model.done.delete(command.id);
    else others.push(command);
  }
  const clock = new ClockSource('base', () => 1);
  let n = 0;
  model.state = execute(model.state, { type: 'batch', commands: others }, {
    now: { date: '2000-01-01', time: '00:00' }, nowIso: '2000-01-01T00:00:00Z', clock, newId: () => `base-${++n}`,
  }).state;

  const docs = files.map((f) => parseProject(f.edited).doc);
  const count = new Map<Id, number>();
  for (const { id } of docs.flatMap((d) => d.tasks)) if (id !== null) count.set(id, (count.get(id) ?? 0) + 1);

  return new Map(files.map((file, i) => {
    const phrases = new Map<Id, string>();
    const copies: Copy[] = [];
    const lines = file.edited.split(/\r\n|\r|\n/);
    for (const { task, id, isCopy } of identified(docs[i]!, file, commands, count)) {
      // The app stores the date; the file still says "tomorrow", which must not mean another day later.
      const due = model.state.tasks.get(id)?.due;
      if (task.due && task.due.next === null && due && !due.recurring && !/[()|&<\\]/.test(task.due.text)) phrases.set(id, task.due.text);
      if (isCopy) copies.push({ line: lines[task.line - 1]!, id });
    }
    return [file.projectId, { base: render(model, file.projectId, phrases), copies }];
  }));
}

/** Lines whose task is known: those with an id of their own, and those that were added, which core does in file order. */
function* identified(doc: ProjectDoc, file: PlannedFile, commands: readonly Command[], count: ReadonlyMap<Id, number>) {
  const failed = new Set(file.errors.map((e) => e.line));
  const adds = commands.filter((c) => c.type === 'task.add').filter((c) => c.projectId === file.projectId);
  for (const task of doc.tasks) {
    if (failed.has(task.line)) continue;
    if (task.id !== null && count.get(task.id) === 1) {
      yield { task, id: task.id, isCopy: false };
      continue;
    }
    const add = adds[0];
    if (!add || add.title !== task.title || (add.description ?? '') !== task.description) continue;
    adds.shift();
    yield { task, id: add.id!, isCopy: task.id !== null };
  }
}

/** Gives lines that were copied, and already added as new tasks, the id of their task. */
export function nameCopies(edited: string, copies: readonly Copy[]): string {
  if (copies.length === 0) return edited;
  const parts = edited.split(/(\r\n|\r|\n)/);
  for (const { line, id } of copies) {
    const original = taskIdsIn(line)[0];
    if (original === undefined || taskIdsIn(parts.join('')).filter((x) => x === original).length < 2) continue;
    const at = parts.lastIndexOf(line);
    if (at >= 0) parts[at] = line.replace(TASK_ID, () => `<!-- t:${encodeURIComponent(id)} -->`);
  }
  return parts.join('');
}

/** The base without everything the edited text does not have, so that comparing the two deletes nothing. */
export function withoutRemoved(base: string, edited: string): string {
  const { doc } = parseProject(edited);
  const model = modelOf([base]);
  const tasks = new Set(taskIdsIn(edited));
  const titles = new Set(doc.tasks.filter((t) => t.id === null).map((t) => t.title));
  const sections = new Set(idsIn(edited, SECTION_ID));
  const names = new Set(doc.sections.filter((s) => s.id === null).map((s) => s.name));
  const gone: Patch[] = [];
  const clock = '000000000000001-00000-base';
  for (const t of model.state.tasks.values()) {
    if (!tasks.has(t.id) && !titles.has(t.title)) gone.push({ type: 'task', id: t.id, fields: { deleted: true }, clock });
  }
  for (const s of model.state.sections.values()) {
    if (!sections.has(s.id) && !names.has(s.name)) gone.push({ type: 'section', id: s.id, fields: { deleted: true }, clock });
  }
  const projectId = [...model.state.projects.keys()][0]!;
  return render({ ...model, state: applyPatches(model.state, gone) }, projectId);
}
