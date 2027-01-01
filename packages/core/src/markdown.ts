/** Projects as Markdown files. The format is described in docs/markdown-format.md. */
import { parseDue } from './dates.ts';
import type { Now } from './dates.ts';
import { compareOrder, isBlankName, locate } from './store.ts';
import type { Command, Place, Position, TaskFields } from './store.ts';
import type { Alert, Due, Id, ISODate, ISODateTime, Priority, Section, State, Task } from './types.ts';

export interface LineError {
  /** 1-based line in the edited file; 1 when the problem is not tied to a line. */
  line: number;
  message: string;
  /** Set when the edit is valid but deletes a lot; repeat the call with allowBulkDelete to accept it. */
  needsConfirmation?: true;
}

export interface DocDue {
  /** A date phrase or rule as written; an ISO date or date-time for one-off dates. */
  text: string;
  /** Next occurrence of a repeating task. */
  next: string | null;
}

export type DocAlert = { type: 'relative' | 'deadline'; minutesBefore: number } | { type: 'absolute'; at: ISODateTime };

export interface DocTask {
  line: number;
  id: Id | null;
  title: string;
  description: string;
  done: boolean;
  priority: Priority;
  due: DocDue | null;
  deadline: string | null;
  alerts: DocAlert[];
  reminder: boolean;
  /** Index into ProjectDoc.sections, or null above the first heading. */
  section: number | null;
  /** Index into ProjectDoc.tasks. */
  parent: number | null;
  /** Line of unreadable text below the task. The description is then incomplete and must not be applied. */
  badNote?: number;
}

export interface DocSection {
  line: number;
  id: Id | null;
  name: string;
}

export interface ProjectDoc {
  /** Null when the front matter or its id is missing or unreadable. */
  id: Id | null;
  /** Null when missing or unreadable. Can be blank; planFolder refuses that unless it was blank before. */
  name: string | null;
  nameLine: number;
  sections: DocSection[];
  tasks: DocTask[];
  /** Ids seen on lines that failed to parse. Those tasks are left untouched. */
  brokenIds: Id[];
}

// ---------- Escaping ----------
// Text is written as is, except: text that looks like our own syntax gets one extra backslash in front,
// and characters that would not survive as plain text on a line become &#N;.
// Backslashes anywhere else are ordinary characters, so paths such as C:\new need no care.

const ENTITY = String.raw`&#\d{1,7};`;
const NO_DATE = 'A reminder has no due date. Use (deadline: ...), or take out (reminder)';
const TASK_SYNTAX = String.raw`\(p\d+\)|\(reminder\)|\((?:due|deadline|alert) *:|<!--`;
const UNSAFE = String.raw`[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]`;

const entity = (s: string) => Array.from(s, (c) => `&#${c.codePointAt(0)};`).join('');

function encoder(unsafe: string, syntax: string): (s: string) => string {
  const re = new RegExp(String.raw`(\\*)(?:(${unsafe})|(${syntax}))`, 'giu');
  return (s) =>
    s.replace(re, (_, slashes: string, bad: string | undefined, look: string | undefined) =>
      // A backslash right before a generated entity would escape it, so it is encoded too.
      bad !== undefined ? entity(slashes + bad) : `${slashes}\\${look}`,
    );
}

function decoder(syntax: string): (s: string) => string {
  const re = new RegExp(String.raw`(\\*)(${syntax})`, 'giu');
  return (s) =>
    s.replace(re, (all, slashes: string, look: string) => {
      if (slashes) return slashes.slice(1) + look;
      const code = look.startsWith('&#') ? Number(look.slice(2, -1)) : Infinity;
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    });
}

const encodeTitle = encoder(String.raw`${UNSAFE}|^\s|\s$`, `${ENTITY}|${TASK_SYNTAX}`);
const decodeTitle = decoder(`${ENTITY}|${TASK_SYNTAX}`);
const encodeHeading = encoder(String.raw`${UNSAFE}|^\s|\s$`, `${ENTITY}|<!--`);
const decodeHeading = decoder(`${ENTITY}|<!--`);
const encodeNote = encoder(String.raw`[^\P{Cc}\t]|[\p{Zl}\p{Zp}\p{Cs}]`, ENTITY);
const decodeNote = decoder(ENTITY);
/** Rules sit inside "( | )", so those characters are always encoded and no backslash escapes apply. */
const encodeRule = (s: string) => s.replace(/[()|&<\\\p{Cc}\p{Zl}\p{Zp}\p{Cs}]|^\s|\s$/gu, entity);
const decodeRule = (s: string) =>
  s.replace(/&#(\d{1,7});/g, (all, n: string) => (Number(n) <= 0x10ffff ? String.fromCodePoint(Number(n)) : all));

// ---------- Values ----------

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

function isDate(s: string): boolean {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1] ?? 0;
  return d >= 1 && d <= days;
}

/** Normal form of an ISO date or date-time ("2026-12-31 9:00" is accepted), or null. */
function isoMoment(s: string): string | null {
  const m = /^(\d{4}-\d\d-\d\d)(?:[T ](\d{1,2}):(\d\d))?$/i.exec(s);
  if (!m || !isDate(m[1]!)) return null;
  if (m[2] === undefined) return m[1]!;
  return Number(m[2]) < 24 && Number(m[3]) < 60 ? `${m[1]}T${pad(Number(m[2]))}:${m[3]}` : null;
}

const looksIso = (s: string) => /^\d{4}-\d\d?-\d\d?(?:[T ].*)?$/i.test(s);

function formatMinutes(n: number): string {
  if (n > 0 && n % 1440 === 0) return `${n / 1440}d`;
  if (n > 0 && n % 60 === 0) return `${n / 60}h`;
  return `${n}m`;
}

function parseAlert(s: string): DocAlert | null {
  const at = isoMoment(s);
  if (at) return at.includes('T') ? { type: 'absolute', at } : null;
  const [, time = '', deadline] = /^(.*?)( +before +deadline)?$/i.exec(s) ?? [];
  const m = /^(?:(\d{1,5})d)? *(?:(\d{1,6})h)? *(?:(\d{1,7})m)?$/i.exec(time);
  if (!m || time === '') return null;
  return { type: deadline ? 'deadline' : 'relative', minutesBefore: Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) };
}

const alertText = (a: DocAlert) =>
  (a.type === 'absolute' ? a.at : `${formatMinutes(a.minutesBefore)}${a.type === 'deadline' ? ' before deadline' : ''}`);

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function alertRank(a: DocAlert): string {
  return a.type === 'absolute' ? `2${a.at}` : `${a.type === 'relative' ? 0 : 1}${pad(a.minutesBefore, 12)}`;
}

// ---------- Render ----------

interface Node {
  task: Task;
  children: Node[];
}

type Outline = { section: Section | null; nodes: Node[] }[];

/** The open tasks of a project as they appear in its file. */
function outline(state: State, projectId: Id): Outline {
  const sections = [...state.sections.values()].filter((s) => s.projectId === projectId && !s.deleted).sort(compareOrder);
  const open = new Map<Id, { task: Task; at: Place }>();
  for (const task of [...state.tasks.values()].sort(compareOrder)) {
    if (task.deleted || task.completedAt !== null) continue;
    const at = locate(state, task);
    if (at.projectId === projectId) open.set(task.id, { task, at });
  }

  const nodes = new Map<Id, Node>([...open].map(([id, { task }]) => [id, { task, children: [] }]));
  const top: Node[] = [];
  const bySection = new Map<Id, Node[]>(sections.map((s) => [s.id, []]));
  for (const [id, { at }] of open) {
    // A task whose parent is already done is shown on its own instead of vanishing.
    const parent = at.parentId === null ? undefined : nodes.get(at.parentId);
    const siblings = parent ? parent.children : ((at.sectionId !== null && bySection.get(at.sectionId)) || top);
    siblings.push(nodes.get(id)!);
  }
  return [
    { section: null, nodes: top },
    // Archived sections are hidden together with their tasks.
    ...sections.filter((s) => s.archivedAt === null).map((s) => ({ section: s, nodes: bySection.get(s.id)! })),
  ];
}

const flatten = (nodes: readonly Node[]): Task[] => nodes.flatMap((n) => [n.task, ...flatten(n.children)]);

const dueOf = (task: Task): DocDue | null => task.due && dueText(task.due);

function dueText({ date, string, recurring }: Due): DocDue {
  return recurring && string.trim() !== '' ? { text: string, next: date } : { text: date, next: null };
}

function taskLine(task: Task, depth: number): string[] {
  const indent = '  '.repeat(depth);
  const meta: string[] = [];
  if (task.priority !== 4) meta.push(`(p${task.priority})`);
  const due = dueOf(task);
  if (due) meta.push(due.next === null ? `(due: ${due.text})` : `(due: ${encodeRule(due.text)} | next: ${due.next})`);
  if (task.deadline !== null) meta.push(`(deadline: ${task.deadline})`);
  for (const a of [...task.alerts].sort((x, y) => cmp(alertRank(x), alertRank(y)))) meta.push(`(alert: ${alertText(a)})`);
  if (task.reminder) meta.push('(reminder)');
  meta.push(`<!-- t:${encodeURIComponent(task.id)} -->`);
  const notes = task.description === '' ? [] : task.description.split('\n').map((l) => `${indent}  >${l && ` ${encodeNote(l)}`}`);
  return [`${indent}- [ ] ${encodeTitle(task.title)} ${meta.join(' ')}`, ...notes];
}

export function renderProject(state: State, projectId: Id): string {
  const project = state.projects.get(projectId);
  if (!project || project.deleted) throw new Error(`No such project: ${projectId}`);
  const blocks: string[] = [`---\nid: ${JSON.stringify(project.id)}\nname: ${JSON.stringify(project.name)}\n---`];
  const lines = (nodes: Node[], depth: number): string[] =>
    nodes.flatMap((n) => [...taskLine(n.task, depth), ...lines(n.children, depth + 1)]);
  for (const { section, nodes } of outline(state, projectId)) {
    if (section) blocks.push(`## ${encodeHeading(section.name)} <!-- s:${encodeURIComponent(section.id)} -->`);
    if (nodes.length) blocks.push(lines(nodes, 0).join('\n'));
  }
  return `${blocks.join('\n\n')}\n`;
}

// ---------- Parse ----------

/** Thrown and caught per line, so one bad line never hides the others. */
class BadLine extends Error {}

const TASK_LINE = /^([ \t]*)[-*+][ \t]+\[([ xX])\](?:[ \t]+(.*))?$/s;
const NOTE_LINE = /^([ \t]*)> ?(.*)$/s;
const ANY_TASK_ID = /<!--\s*t:([^\s<>]+?)\s*-->/g;
const LIVE_SYNTAX = new RegExp(String.raw`(\\*)(${TASK_SYNTAX})`, 'giu');

/** A tab counts as one level, the same as two spaces. */
const indentWidth = (s: string) => s.replace(/\t/g, '  ').length;

function decodeId(raw: string): Id {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new BadLine(`"${raw}" is not a valid id`);
  }
}

type Parsed = Omit<DocTask, 'line' | 'description' | 'done' | 'section' | 'parent'>;

function parseTaskText(src: string): Parsed {
  let start = src.length;
  for (const m of src.matchAll(LIVE_SYNTAX)) {
    if (m[1] === '') {
      start = m.index;
      break;
    }
  }
  if (src[start] === '(' && /\S$/.test(src.slice(0, start))) {
    throw new BadLine(`Put a space before "${src.slice(start)}", or a backslash to make it part of the title`);
  }
  const out: Parsed = {
    id: null, title: decodeTitle(src.slice(0, start).trim()), priority: 4, due: null, deadline: null, alerts: [], reminder: false,
  };
  const seen = new Set<string>();
  const once = (key: string) => {
    if (seen.has(key)) throw new BadLine(`${key} is given twice`);
    seen.add(key);
  };

  let rest = src.slice(start).trim();
  while (rest !== '') {
    const m = /^(?:\((p\d+|reminder)\)|\((due|deadline|alert) *:([^()]*)\)|<!--\s*t:([^\s<>]+?)\s*-->)\s*/i.exec(rest);
    if (!m) {
      if (/^\((?:due|deadline|alert) *:/i.test(rest)) throw new BadLine(`Missing ")" after "${rest}"`);
      if (rest.startsWith('<!--')) throw new BadLine('The only comment allowed on a task line is its id, <!-- t:... -->');
      throw new BadLine(`"${rest}" comes after the details. Put the whole title first, or write \\( to keep "(...)" as part of the title`);
    }
    rest = rest.slice(m[0].length);
    const word = m[1]?.toLowerCase();
    const value = m[3]?.trim() ?? '';
    if (word === 'reminder') {
      once('reminder');
      out.reminder = true;
    } else if (word !== undefined) {
      once('priority');
      if (!/^p[1-4]$/.test(word)) throw new BadLine(`(${m[1]}) is not a priority; use p1 to p4`);
      out.priority = Number(word[1]) as Priority;
    } else if (m[4] !== undefined) {
      once('id');
      out.id = decodeId(m[4]);
    } else if (m[2]!.toLowerCase() === 'due') {
      once('due');
      out.due = parseDocDue(value);
    } else if (m[2]!.toLowerCase() === 'deadline') {
      once('deadline');
      out.deadline = isoMoment(value);
      if (out.deadline === null) throw new BadLine(`deadline "${value}" is not a date like 2026-12-31 or 2026-12-31T15:00`);
    } else {
      const alert = parseAlert(value);
      if (!alert) throw new BadLine(`alert "${value}" is not like 30m, 2h, 1d, 1d before deadline or 2026-12-31T09:00`);
      out.alerts.push(alert);
    }
  }
  if (out.title === '' && out.id === null) throw new BadLine('The task has no title');
  return out;
}

function parseDocDue(value: string): DocDue {
  const [first = '', ...more] = value.split('|').map((s) => s.trim());
  const text = decodeRule(first);
  if (text === '') throw new BadLine('due is empty');
  const iso = isoMoment(text);
  if (!iso && looksIso(text)) throw new BadLine(`due "${text}" is not a date like 2026-12-31 or 2026-12-31T15:00`);
  if (more.length === 0) return { text: iso ?? text, next: null };
  const next = /^next *: *(.*)$/i.exec(more[0]!);
  const date = next && isoMoment(next[1]!);
  if (more.length > 1 || !date) throw new BadLine(`"| ${more.join(' | ')}" should be "| next: 2026-12-31" or "| next: 2026-12-31T15:00"`);
  if (iso) throw new BadLine('next: only goes with a repeating rule such as "every friday"');
  return { text, next: date };
}

function parseHeading(raw: string): Omit<DocSection, 'line'> {
  const m = /^##[ \t]+(.*)$/s.exec(raw.trim());
  if (!m) throw new BadLine('Only section headings are allowed: "## Name"');
  const src = m[1]!;
  const comment = [...src.matchAll(/(\\*)<!--/g)].find((c) => c[1] === '');
  const name = decodeHeading(src.slice(0, comment?.index).trim());
  if (!comment) return { id: null, name };
  const id = /^<!--\s*s:([^\s<>]+?)\s*-->$/.exec(src.slice(comment.index));
  if (!id) throw new BadLine('The only comment allowed on a heading is its id at the end, <!-- s:... -->');
  return { id: decodeId(id[1]!), name };
}

function frontMatterValue(raw: string): string {
  if (raw.startsWith('"')) {
    try {
      const value: unknown = JSON.parse(raw);
      if (typeof value === 'string') return value;
    } catch { /* reported below */ }
    throw new BadLine(`${raw} is not a valid quoted text`);
  }
  return raw.length > 1 && raw.startsWith("'") && raw.endsWith("'") ? raw.slice(1, -1).replaceAll("''", "'") : raw;
}

const splitLines = (text: string): string[] => text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);

export function parseProject(text: string): { doc: ProjectDoc; errors: LineError[] } {
  return parseLines(splitLines(text), null);
}

/** cutLine is the index of a line that seems only half written. */
function parseLines(lines: readonly string[], cutLine: number | null): { doc: ProjectDoc; errors: LineError[] } {
  const doc: ProjectDoc = { id: null, name: null, nameLine: 1, sections: [], tasks: [], brokenIds: [] };
  const errors: LineError[] = [];
  const fail = (i: number, message: string) => void errors.push({ line: i + 1, message });
  const attempt = (i: number, run: () => void): boolean => {
    try {
      run();
      return true;
    } catch (e) {
      if (!(e instanceof BadLine)) throw e;
      fail(i, e.message);
      return false;
    }
  };

  let i = lines.findIndex((l) => l.trim() !== '');
  if (i < 0 || lines[i]!.trimEnd() !== '---') {
    fail(Math.max(i, 0), 'The file must start with front matter: ---, id, name, ---');
    i = Math.max(i, 0);
  } else {
    const open = i++;
    const found = new Map<string, string>();
    for (; i < lines.length && lines[i]!.trimEnd() !== '---'; i++) {
      const line = lines[i]!.trim();
      if (line === '' || (line.startsWith('#') && !line.startsWith('##'))) continue;
      const m = /^(\w+)\s*:\s*(.*)$/s.exec(line);
      if (!m) break;
      attempt(i, () => {
        const key = m[1]!.toLowerCase();
        if (key !== 'id' && key !== 'name') throw new BadLine(`"${m[1]}" is not a known setting; only id and name are`);
        if (found.has(key)) throw new BadLine(`${key} is given twice`);
        found.set(key, frontMatterValue(m[2]!));
        if (key === 'name') doc.nameLine = i + 1;
      });
    }
    const closed = lines[i]?.trimEnd() === '---';
    if (closed) i++;
    else fail(open, 'The front matter is not closed with ---');
    for (const key of ['id', 'name'] as const) {
      const value = found.get(key);
      if (value === undefined || (key === 'id' && value.trim() === '')) fail(open, `The front matter needs ${key === 'id' ? 'an id' : 'a name'}`);
      else if (closed) doc[key] = value;
    }
  }

  // Open ancestors of the next line. A null task marks a faulty line, whose children must not attach elsewhere.
  let stack: { indent: number; line: number; task: number | null }[] = [];
  let brokenHeading: number | null = null;
  /** What a description line would belong to. */
  let owner: { indent: number; line: number; task: DocTask | null } | null = null;
  const notes = new Map<DocTask, string[]>();
  /** The task that text which is no task or heading may have been meant for. */
  let above: DocTask | null = null;
  const spoilNote = (i: number) => {
    if (above) above.badNote ??= i + 1;
  };

  for (; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === '') continue;
    if (i === cutLine) {
      spoilNote(i);
      fail(i, 'This line looks cut off, so it was not used. If it is complete, end the file with a line break');
      continue;
    }

    if (/^ {0,3}#/.test(line)) {
      stack = [];
      owner = null;
      const ok = attempt(i, () => {
        const heading = parseHeading(line);
        if (isBlankName(heading.name) && heading.id === null) throw new BadLine('The section has no name');
        doc.sections.push({ line: i + 1, ...heading });
      });
      if (!ok) spoilNote(i);
      above = null;
      brokenHeading = ok ? null : i + 1;
      continue;
    }

    const note = NOTE_LINE.exec(line);
    if (note) {
      if (!owner?.task || indentWidth(note[1]!) <= owner.indent) {
        spoilNote(i);
        fail(i, !owner ? 'A description line must come directly after its task'
          : !owner.task ? `Skipped because line ${owner.line} has an error`
          : 'Indent the description 2 spaces more than its task');
      } else {
        const list = notes.get(owner.task);
        if (list) list.push(decodeNote(note[2]!));
        else notes.set(owner.task, [decodeNote(note[2]!)]);
      }
      continue;
    }

    const indent = indentWidth(/^[ \t]*/.exec(line)![0]);
    while (stack.length && stack[stack.length - 1]!.indent >= indent) stack.pop();
    const parent = stack[stack.length - 1];
    let task: DocTask | null = null;
    const m = TASK_LINE.exec(line);
    if (m) above = null;
    else spoilNote(i);
    attempt(i, () => {
      if (!m) {
        throw new BadLine(/^\s*(?:[-*+]|\d+[.)])(?:\s|$)/.test(line)
          ? 'A task line must start with "- [ ] "'
          : 'Not a task ("- [ ] Title"), a section ("## Name") or a description ("  > text")');
      }
      const parsed = parseTaskText(m[3] ?? '');
      if (brokenHeading !== null) throw new BadLine(`Skipped because the heading on line ${brokenHeading} has an error`);
      if (parent?.task === null) throw new BadLine(`Skipped because line ${parent.line} above it has an error`);
      task = {
        line: i + 1, ...parsed, description: '', done: m[2] !== ' ',
        section: doc.sections.length ? doc.sections.length - 1 : null, parent: parent?.task ?? null,
      };
    });
    if (task) doc.tasks.push((above = task));
    else for (const m of line.matchAll(ANY_TASK_ID)) attempt(i, () => void doc.brokenIds.push(decodeId(m[1]!)));
    stack.push({ indent, line: i + 1, task: task ? doc.tasks.length - 1 : null });
    owner = { indent, line: i + 1, task };
  }
  for (const [task, list] of notes) task.description = list.join('\n');
  return { doc, errors };
}

// ---------- Plan ----------

export interface FileEdit {
  /** Only used to label errors. */
  file: string;
  /**
   * The text last written by renderProject; empty when unknown. Good for one plan whose commands are applied:
   * after that, pass a base with those changes in it, see planFolder.
   */
  base: string;
  /** The text now, or null when the file was deleted. */
  edited: string | null;
}

export interface FileError extends LineError {
  file: string;
}

export interface PlanOptions {
  /** Ids for new tasks, sections and alerts. */
  newId?: () => Id;
  /** Set after the person confirmed an edit that deletes many tasks. */
  allowBulkDelete?: boolean;
}

/** Refuse edits deleting more than this many tasks and this share of the file. */
const BULK_COUNT = 5;
const BULK_SHARE = 0.3;

type Values = Pick<DocTask, 'title' | 'description' | 'done' | 'priority' | 'due' | 'deadline' | 'alerts' | 'reminder'>;

interface File {
  file: string;
  projectId: Id;
  base: ProjectDoc;
  doc: ProjectDoc;
  errors: LineError[];
  /** Without the original text there is no telling whether a missing line was removed or never there. */
  baseKnown: boolean;
  /** The text does not end with a line break, as when only part of the file was written. */
  unfinished: boolean;
}

/** One heading or task line of an edited file. */
interface Entry<T> {
  file: File;
  item: T;
  /** The id in the comment, or the one adopted for a line that lost its comment. */
  written: Id | null;
  /** The item this line stands for. Null when the line cannot be applied. */
  id: Id | null;
  isNew: boolean;
}

interface BaseItem<T> {
  file: File;
  item: T;
  /** Where it was: 't:parent', 's:section' or 'p:project'. */
  group: string;
  index: number;
}

const randomId = (): Id => crypto.randomUUID().replaceAll('-', '').slice(0, 12);

function valuesOf(task: Task): Values {
  return {
    title: task.title, description: task.description, done: task.completedAt !== null, priority: task.priority,
    due: dueOf(task), deadline: task.deadline, alerts: task.alerts, reminder: task.reminder,
  };
}

const dueKey = (d: DocDue | null) => (d ? `${d.text}\n${d.next}` : '');
const valuesKey = (v: Values) =>
  JSON.stringify([v.title, v.description, v.priority, dueKey(v.due), v.deadline, v.alerts.map(alertText).sort(), v.reminder]);

function resolveDue(due: DocDue, before: DocDue | null, now: Now): Due {
  if (isoMoment(due.text)) {
    const string = due.text.replace('T', ' ');
    const parsed = parseDue(string, now);
    return parsed && !parsed.recurring && parsed.date === due.text ? parsed : { date: due.text, string, recurring: false };
  }
  // With a new rule, a "next" nobody touched belongs to the old rule.
  const sameRule = before !== null && before.next !== null && before.text === due.text;
  const next = !sameRule && before?.next === due.next ? null : due.next;
  const parsed = parseDue(due.text, now);
  if (sameRule && next !== null) {
    const time = before.next!.slice(10);
    if (next.includes('T') && time === '') throw new BadLine('To add a time, put it in the rule, such as "every friday at 3pm"');
    return { date: next.slice(0, 10) + (next.includes('T') ? next.slice(10) : time), string: due.text, recurring: true };
  }
  if (!parsed) throw new BadLine(`due "${due.text}" is not a date I understand; try 2026-12-31 or "every friday at 3pm"`);
  if (next === null) return parsed;
  if (!parsed.recurring) throw new BadLine('next: only goes with a repeating rule such as "every friday"');
  if (next.includes('T') && !parsed.date.includes('T')) throw new BadLine('To add a time, put it in the rule, such as "every friday at 3pm"');
  return { ...parsed, date: next.includes('T') ? next : next + parsed.date.slice(10) };
}

/** Indexes of the longest run of values that is already ascending: those items did not move. */
function longestAscending(values: readonly number[]): Set<number> {
  const tails: number[] = [];
  const previous: number[] = [];
  values.forEach((v, i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (values[tails[mid]!]! < v) lo = mid + 1;
      else hi = mid;
    }
    previous[i] = lo > 0 ? tails[lo - 1]! : -1;
    tails[lo] = i;
  });
  const keep = new Set<number>();
  for (let i = tails.at(-1) ?? -1; i >= 0; i = previous[i]!) keep.add(i);
  return keep;
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const list = out.get(key(item));
    if (list) list.push(item);
    else out.set(key(item), [item]);
  }
  return out;
}

/**
 * Index of the last line when it, or the description it belongs to, stops halfway through what base has: a file
 * read while it was still being written. Null when the line is whole.
 */
function halfLine(base: string, edited: string): number | null {
  const lines = splitLines(edited);
  if (lines.at(-1) === '') return null;
  // A cut inside the indentation of a line leaves only spaces.
  const at = lines.findLastIndex((l) => l.trim() !== '');
  const last = lines[at];
  if (last === undefined) return null;
  const known = splitLines(base);
  const count = (list: readonly string[], line: string) => list.filter((l) => l === line).length;
  const isMissing = (line: string) => count(lines, line) < count(known, line);
  if (known.includes(last)) {
    const stops = known.some((l, i) => {
      if (l !== last) return false;
      for (let next = i + 1; NOTE_LINE.test(known[next] ?? ''); next++) if (isMissing(known[next]!)) return true;
      return false;
    });
    return stops ? at : null;
  }
  const whole = known.find((l) => l.startsWith(last) && isMissing(l));
  if (whole === undefined) return null;
  // Nothing is lost when only the id comment at the very end is missing.
  const isEnd = whole === known.findLast((l) => l.trim() !== '');
  return isEnd && /^\s*<!--.*-->\s*$/.test(whole.slice(last.length)) ? null : at;
}

export interface Plan<E extends LineError = FileError> {
  commands: Command[];
  errors: E[];
  /**
   * Set when files keep lines with errors while other changes were made: once the commands are applied, the base
   * of these files is used up and must be replaced before they are planned again.
   */
  rebaseFiles?: string[];
}

/**
 * What the editor changed relative to base, as commands. Lines that cannot be applied become errors.
 * For a single comparison; whoever plans the same file again has to renew its base, see planFolder.
 */
export function diffProject(
  base: string, edited: string, state: State, now: Now, options: PlanOptions = {},
): Omit<Plan<LineError>, 'rebaseFiles'> {
  const { commands, errors } = planFolder([{ file: '', base, edited }], state, now, options);
  return { commands, errors: errors.map(({ file: _file, ...error }) => error) };
}

/**
 * Like diffProject for several files changed together, so a task cut from one and pasted into another
 * is moved. Pass every file that changed in one call: a file left out counts as unchanged.
 *
 * A base must not be used again after commands planned from it were applied. A file without errors is simply
 * rendered anew. One with errors keeps the person's text, so its next base is the old one with the applied
 * changes in it, as `rebase` in packages/desktop/src/rebase.ts makes. With the old base a new "[x]" line is added
 * twice, a finished repeating task is reported as a conflict, and later changes in the app are undone. That cannot
 * be recognised here: the same base and text can also be a new edit, such as logging the same finished task again.
 */
export function planFolder(
  edits: readonly FileEdit[], state: State, now: Now, options: PlanOptions = {},
): Plan {
  const files: File[] = [];
  const rejected: FileError[] = [];
  const claimed = new Set<Id>();
  // Files with a known base first, so a duplicated file cannot take the place of the original.
  for (const edit of [...edits].sort((a, b) => Number(a.base === '') - Number(b.base === ''))) {
    const reject = (message: string) => void rejected.push({ file: edit.file, line: 1, message });
    if (edit.edited === null) {
      reject('The file was deleted. Projects can only be deleted in the app, so nothing was changed');
      continue;
    }
    const base = edit.base === '' ? null : parseProject(edit.base).doc;
    let { doc, errors } = parseProject(edit.edited);
    const projectId = base?.id ?? doc.id;
    const project = projectId === null ? undefined : state.projects.get(projectId);
    if (base?.id && doc.id !== null && doc.id !== base.id) {
      reject(`The project id was changed from "${base.id}" to "${doc.id}". Restore it; nothing was changed`);
    } else if (projectId === null) {
      rejected.push(...errors.map((e) => ({ file: edit.file, ...e })));
    } else if (!project || project.deleted) {
      reject(`There is no project with id "${projectId}". Projects are created in the app`);
    } else if (claimed.has(projectId)) {
      reject(`Another file already holds project "${projectId}"; nothing in this copy was used`);
    } else {
      claimed.add(projectId);
      const baseText = edit.base === '' ? renderProject(state, projectId) : edit.base;
      const cutLine = halfLine(baseText, edit.edited);
      if (cutLine !== null) ({ doc, errors } = parseLines(splitLines(edit.edited), cutLine));
      files.push({
        file: edit.file, projectId, doc, errors, baseKnown: base !== null, unfinished: !/[\r\n]$/.test(edit.edited),
        base: base ?? parseProject(baseText).doc,
      });
    }
  }

  const refused = new Map<File, LineError>();
  for (;;) {
    const plan = planFiles(files, new Set(refused.keys()), rejected.length > 0, state, now, options);
    if (plan.bulk.size === 0) {
      const errors = [...plan.errors, ...[...refused].map(([f, e]) => ({ file: f.file, ...e })), ...rejected];
      const position = new Map(edits.map((e, i) => [e.file, i]));
      errors.sort((a, b) => position.get(a.file)! - position.get(b.file)! || a.line - b.line);
      // Refused files are not among plan.errors: nothing in them was applied, so their base stays good.
      const rebaseFiles = plan.commands.length > 0 ? [...new Set(plan.errors.map((e) => e.file))] : [];
      return { commands: plan.commands, errors, ...(rebaseFiles.length > 0 && { rebaseFiles }) };
    }
    // A refused file changes nothing, which can alter the plan for the others.
    for (const [file, error] of plan.bulk) refused.set(file, error);
  }
}

function planFiles(
  files: readonly File[], refused: ReadonlySet<File>, someRejected: boolean, state: State, now: Now, options: PlanOptions,
): { commands: Command[]; errors: FileError[]; bulk: Map<File, LineError> } {
  const commands: Command[] = [];
  const active = files.filter((f) => !refused.has(f));
  const errors: FileError[] = active.flatMap((f) => f.errors.map((e) => ({ file: f.file, ...e })));
  const fail = (entry: Entry<{ line: number }>, message: string) =>
    void errors.push({ file: entry.file.file, line: entry.item.line, message });

  const used = new Set<Id>();
  const newId = (): Id => {
    for (;;) {
      const id = (options.newId ?? randomId)();
      if (used.has(id) || state.tasks.has(id) || state.sections.has(id)) continue;
      used.add(id);
      return id;
    }
  };

  // --- Which line stands for which item ---

  const baseTasks = new Map<Id, BaseItem<DocTask>>();
  const baseSections = new Map<Id, BaseItem<DocSection>>();
  const groupOf = (projectId: Id, sectionId: Id | null | undefined, parentId: Id | null | undefined) =>
    parentId != null ? `t:${parentId}` : sectionId != null ? `s:${sectionId}` : `p:${projectId}`;
  for (const file of files) {
    file.base.sections.forEach((item, index) => {
      if (item.id !== null) baseSections.set(item.id, { file, item, index, group: `p:${file.projectId}` });
    });
    file.base.tasks.forEach((item, index) => {
      if (item.id === null) return;
      const section = item.section === null ? null : file.base.sections[item.section]!.id;
      const parent = item.parent === null ? null : file.base.tasks[item.parent]!.id;
      baseTasks.set(item.id, { file, item, index, group: groupOf(file.projectId, section, parent) });
    });
  }

  const entriesOf = <T extends { id: Id | null }>(items: (f: File) => readonly T[]): Map<File, Entry<T>[]> =>
    new Map(files.map((file) => [file, items(file).map((item) => ({ file, item, written: item.id, id: null, isNew: false }))]));
  const sections = entriesOf((f) => f.doc.sections);
  const tasks = entriesOf((f) => f.doc.tasks);
  const sectionEntry = (e: Entry<DocTask>) => (e.item.section === null ? null : sections.get(e.file)![e.item.section]!);
  const parentEntry = (e: Entry<DocTask>) => (e.item.parent === null ? null : tasks.get(e.file)![e.item.parent]!);

  const broken = new Set(files.flatMap((f) => f.doc.brokenIds));

  /**
   * A line that lost its id comment but kept its text is still the same item. Among several with the same
   * text, `same` picks the best match, strictest key first; the rest pair up in order.
   */
  const adopt = <T>(entries: Map<File, Entry<T>[]>, base: Map<Id, BaseItem<T>>, text: (item: T) => string,
    same: ((item: T, doc: ProjectDoc) => string)[],
  ) => {
    const present = new Set([...entries.values()].flat().map((e) => e.written));
    for (const [file, list] of entries) {
      const missing = groupBy(
        [...base].filter(([id, b]) => b.file === file && !present.has(id) && !broken.has(id)), ([, b]) => text(b.item));
      for (const [name, lines] of groupBy(list.filter((e) => e.written === null), (e) => text(e.item))) {
        const lost = missing.get(name);
        if (name === '' || !lost) continue;
        for (const key of [...same, () => '']) {
          const byKey = groupBy(lost.filter(([id]) => !present.has(id)), ([, b]) => key(b.item, file.base));
          for (const e of lines) {
            if (e.written !== null) continue;
            const match = byKey.get(key(e.item, file.doc))?.shift();
            if (match) present.add((e.written = match[0]));
          }
        }
      }
    }
  };
  const sectionName = (t: DocTask, doc: ProjectDoc) => (t.section === null ? '' : `#${doc.sections[t.section]!.name}`);
  adopt(sections, baseSections, (s) => s.name, []);
  adopt(tasks, baseTasks, (t) => t.title, [(t, doc) => `${valuesKey(t)}${sectionName(t, doc)}`, valuesKey]);

  /**
   * A file with errors keeps its text and base, so its new lines come back on the next save although they were
   * already added. They are recognised by an identical item in the app that the base does not have yet.
   */
  const adoptAdded = <T>(
    entries: Map<File, Entry<T>[]>, inApp: (file: File) => { id: Id; key: string }[], keyOf: (item: T) => string | null,
  ) => {
    const present = new Set([...entries.values()].flat().map((e) => e.written));
    for (const [file, list] of entries) {
      const fresh = list.filter((e) => e.written === null);
      if (fresh.length === 0) continue;
      const added = groupBy(inApp(file).filter(({ id }) => !present.has(id)), ({ key }) => key);
      for (const e of fresh) {
        const key = keyOf(e.item);
        const match = key === null ? undefined : added.get(key)?.shift();
        if (match) e.written = match.id;
      }
    }
  };
  adoptAdded(sections, (file) => [...state.sections.values()].sort(compareOrder)
    .filter((s) => s.projectId === file.projectId && !s.deleted && s.archivedAt === null && !baseSections.has(s.id))
    .map((s) => ({ id: s.id, key: s.name })), (s) => s.name);
  adoptAdded(tasks, (file) => outline(state, file.projectId).flatMap(({ nodes }) => flatten(nodes))
    .filter((t) => !baseTasks.has(t.id)).map((t) => ({ id: t.id, key: valuesKey(valuesOf(t)) })), (t) => {
    // Finished tasks are not looked up: an equal line may well be about another time.
    if (t.done) return null;
    try {
      return valuesKey({ ...t, due: t.due && dueText(resolveDue(t.due, null, now)) });
    } catch (error) {
      if (!(error instanceof BadLine)) throw error;
      return null;
    }
  });

  /** Of several lines with one id, the one closest to the base is the original; the rest are copies. */
  const originals = <T extends { line: number }>(
    entries: Map<File, Entry<T>[]>, score: (e: Entry<T>, isOriginal: (x: Entry<T>) => boolean) => number,
  ) => {
    const byId = groupBy([...entries.values()].flat().filter((e) => e.written !== null), (e) => e.written!);
    const picked = new Map<Id, Entry<T>>();
    const busy = new Set<Id>();
    const pick = (id: Id): Entry<T> | undefined => {
      const done = picked.get(id);
      const list = byId.get(id)!;
      if (done || busy.has(id)) return done;
      busy.add(id);
      let best = list[0]!;
      if (list.length > 1) {
        const scores = list.map((e) => score(e, (x) => x.written !== null && pick(x.written) === x));
        best = list[scores.indexOf(Math.max(...scores))]!;
      }
      picked.set(id, best);
      return best;
    };
    for (const id of byId.keys()) pick(id);
    return picked;
  };
  const originalSections = originals(sections, (e) => {
    const base = baseSections.get(e.written!);
    return base ? (base.file === e.file ? 2 : 0) + (base.item.name === e.item.name ? 1 : 0) : 0;
  });
  const originalTasks = originals(tasks, (e, isOriginal) => {
    const base = baseTasks.get(e.written!);
    if (!base) return 0;
    const parent = parentEntry(e);
    const section = sectionEntry(e);
    const samePlace = base.group === groupOf(e.file.projectId, section?.written, parent?.written);
    const inOriginal = parent ? isOriginal(parent) : !section?.written || originalSections.get(section.written) === section;
    return (samePlace ? 4 : 0) + (inOriginal ? 2 : 0) + (valuesKey(base.item) === valuesKey(e.item) ? 1 : 0);
  });

  const identify = <T extends { line: number }, S extends { projectId: Id; deleted: boolean }>(
    entry: Entry<T>, kind: string, picked: Map<Id, Entry<T>>, base: Map<Id, BaseItem<T>>, live: ReadonlyMap<Id, S>,
    projectOf: (item: S) => Id,
  ) => {
    const id = entry.written;
    const item = id === null ? undefined : live.get(id);
    if (id !== null && broken.has(id) && kind === 'task') {
      fail(entry, `Skipped because another line with id "${id}" has an error`);
    } else if (id !== null && !base.has(id) && (!item || item.deleted)) {
      fail(entry, `There is no ${kind} with id "${id}". To add this line as a new ${kind}, remove the <!-- --> comment`);
    } else if (id === null || picked.get(id) !== entry || (!base.has(id) && projectOf(item!) !== entry.file.projectId)) {
      // The last case is a line copied from a file that did not change, so the original is still there.
      entry.isNew = true;
      entry.id = newId();
    } else {
      entry.id = id;
    }
  };

  // --- Where everything is now, kept up to date as commands are added ---

  const places = new Map<Id, string>();
  for (const t of state.tasks.values()) {
    if (t.deleted) continue;
    const at = locate(state, t);
    places.set(t.id, groupOf(at.projectId, at.sectionId, at.parentId));
  }
  const sectionProject = new Map<Id, Id>();
  for (const s of state.sections.values()) if (!s.deleted) sectionProject.set(s.id, s.projectId);
  const projectOfTask = (id: Id): Id | null => {
    const group = rootGroup(id);
    return group.startsWith('s:') ? (sectionProject.get(group.slice(2)) ?? null) : group.slice(2);
  };
  const rootGroup = (id: Id): string => {
    let group = places.get(id) ?? 'p:';
    for (let steps = 0; group.startsWith('t:') && steps <= places.size; steps++) group = places.get(group.slice(2)) ?? 'p:';
    return group;
  };
  const isInside = (id: Id, ancestor: Id): boolean => {
    for (let at: string | undefined = `t:${id}`, steps = 0; at?.startsWith('t:') && steps <= places.size; steps++) {
      if (at.slice(2) === ancestor) return true;
      at = places.get(at.slice(2));
    }
    return false;
  };

  for (const file of active) {
    for (const e of sections.get(file)!) {
      identify(e, 'section', originalSections, baseSections, state.sections, (s) => s.projectId);
      if (e.isNew && isBlankName(e.item.name)) {
        fail(e, 'The section has no name');
        e.id = null;
      }
    }
    for (const e of tasks.get(file)!) {
      const parent = parentEntry(e);
      const section = sectionEntry(e);
      if ((parent && parent.id === null) || (section && section.id === null)) {
        fail(e, `Skipped because line ${(parent ?? section)!.item.line} above it has an error`);
      } else {
        identify(e, 'task', originalTasks, baseTasks, state.tasks, (t) => projectOfTask(t.id)!);
      }
    }
  }

  /** Calls place for every item that is new or changed position, with the neighbour to put it next to. */
  const arrange = <T>(
    siblings: readonly Entry<T>[], group: string, base: ReadonlyMap<Id, BaseItem<T>>,
    isThere: (id: Id) => boolean, place: (e: Entry<T>, position: Position) => boolean,
  ) => {
    const had = siblings.map((e) => (e.isNew ? undefined : base.get(e.id!)));
    const candidates = siblings.flatMap((e, i) => {
      const b = had[i];
      return b?.group === group ? [{ i, index: b.index }] : [];
    });
    const kept = longestAscending(candidates.map((c) => c.index));
    const still = new Set(candidates.filter((_, n) => kept.has(n)).map((c) => c.i));
    let previous: Id | null = null;
    siblings.forEach((e, i) => {
      let ok = true;
      if (!still.has(i)) {
        const following = siblings.find((s, j) => j > i && still.has(j) && isThere(s.id!));
        ok = place(e, previous !== null ? { after: previous } : following ? { before: following.id! } : 'bottom');
      }
      if (ok && isThere(e.id!)) previous = e.id;
    });
  };

  // --- Project and sections ---

  for (const file of active) {
    const { name } = file.doc;
    if (name !== null && isBlankName(name)) {
      // Older data can have a blank name. That must not get in the way of other edits, so only a new one is an error.
      if (file.base.name === null || !isBlankName(file.base.name)) {
        errors.push({ file: file.file, line: file.doc.nameLine, message: 'The project needs a name, so it was not renamed' });
      }
    } else if (name !== null && file.base.name !== null && name !== file.base.name && name !== state.projects.get(file.projectId)!.name) {
      commands.push({ type: 'project.update', id: file.projectId, fields: { name } });
    }
    const list = sections.get(file)!.filter((e) => e.id !== null);
    arrange(list, `p:${file.projectId}`, baseSections, (id) => sectionProject.get(id) === file.projectId, (e, position) => {
      const id = e.id!;
      if (e.isNew) {
        commands.push({ type: 'section.add', id, projectId: file.projectId, name: e.item.name, position });
      } else if (!sectionProject.has(id)) {
        fail(e, 'This section was deleted in the app, so it was not moved');
        return false;
      } else {
        commands.push({ type: 'section.move', id, projectId: file.projectId, position });
      }
      sectionProject.set(id, file.projectId);
      return true;
    });
    for (const e of list) {
      const before = baseSections.get(e.id!)?.item.name ?? state.sections.get(e.id!)?.name;
      if (e.isNew || e.item.name === before) continue;
      if (!sectionProject.has(e.id!)) fail(e, 'This section was deleted in the app, so it was not renamed');
      else if (isBlankName(e.item.name)) {
        if (!isBlankName(before ?? '')) fail(e, 'The section has no name');
      }
      else if (e.item.name !== state.sections.get(e.id!)!.name) {
        commands.push({ type: 'section.update', id: e.id!, fields: { name: e.item.name } });
      }
    }
  }

  // --- Tasks: positions and values, parents before children ---

  const completions: Command[] = [];
  const newAlerts = (alerts: readonly DocAlert[]): Alert[] =>
    alerts.map((a) => (a.type === 'absolute'
      ? { id: newId(), type: a.type, at: a.at }
      : { id: newId(), type: a.type, minutesBefore: a.minutesBefore }));

  const add = (e: Entry<DocTask>, group: string, position: Position): boolean => {
    const { title, description, priority, deadline, reminder, done } = e.item;
    if (title === '') {
      fail(e, 'The task has no title');
      e.id = null;
      return false;
    }
    if (e.item.badNote !== undefined) {
      fail(e, `Not added yet because line ${e.item.badNote} below it has an error`);
      e.id = null;
      return false;
    }
    if (reminder && e.item.due) {
      fail(e, NO_DATE);
      e.id = null;
      return false;
    }
    let due: Due | null = null;
    try {
      due = e.item.due && resolveDue(e.item.due, null, now);
    } catch (error) {
      if (!(error instanceof BadLine)) throw error;
      fail(e, error.message);
      e.id = null;
      return false;
    }
    // When its section or parent is gone from the app, a new task still lands in the project.
    const exists = group.startsWith('t:') ? places.has(group.slice(2)) : !group.startsWith('s:') || sectionProject.has(group.slice(2));
    const at = exists ? group : `p:${e.file.projectId}`;
    commands.push({
      type: 'task.add', id: e.id!, title, ...target(e.file.projectId, at), position,
      ...(description !== '' && { description }),
      ...(priority !== 4 && { priority }),
      ...(due && { due }),
      ...(deadline !== null && { deadline }),
      ...(e.item.alerts.length > 0 && { alerts: newAlerts(e.item.alerts) }),
      ...(reminder && { reminder }),
    });
    places.set(e.id!, at);
    if (done) completions.push({ type: 'task.complete', id: e.id! });
    return true;
  };

  const move = (e: Entry<DocTask>, group: string, position: Position): boolean => {
    const id = e.id!;
    const container = group.slice(2);
    if (!places.has(id)) fail(e, 'This task was deleted in the app, so it was not moved');
    else if (group.startsWith('t:') && !places.has(container)) fail(e, 'Not moved: the task above it was deleted in the app');
    else if (group.startsWith('s:') && !sectionProject.has(container)) fail(e, 'Not moved: the section was deleted in the app');
    else if (group.startsWith('t:') && isInside(container, id)) fail(e, 'Not moved: in the app, the task above it is now one of its subtasks');
    else {
      commands.push({ type: 'task.move', id, ...target(e.file.projectId, group), position });
      places.set(id, group);
      return true;
    }
    return false;
  };

  const update = (e: Entry<DocTask>) => {
    const id = e.id!;
    const task = state.tasks.get(id);
    const want = e.item;
    const base: Values = baseTasks.get(id)?.item ?? valuesOf(task!);
    if (valuesKey(want) === valuesKey(base) && want.done === base.done) return;
    if (!task || task.deleted) return void fail(e, 'This task was deleted in the app, so the edit was not applied');

    const fields: TaskFields = {};
    if (want.title !== base.title && want.title !== task.title) {
      if (want.title === '') return void fail(e, 'The task has no title. To delete a task, remove its whole line');
      fields.title = want.title;
    }
    if (want.badNote === undefined && want.description !== base.description && want.description !== task.description) fields.description = want.description;
    if (want.priority !== base.priority && want.priority !== task.priority) fields.priority = want.priority;
    if (want.deadline !== base.deadline && want.deadline !== task.deadline) fields.deadline = want.deadline;
    const ruleKept = want.due && base.due?.next && want.due.text === base.due.text && want.due.next === null;
    if (dueKey(want.due) !== dueKey(base.due) && !ruleKept) {
      if (want.due && want.reminder) return void fail(e, NO_DATE);
      try {
        let due = want.due && resolveDue(want.due, base.due, now);
        // Only the next date was changed, so the rule still goes by the clock it was made for.
        if (due?.recurring && task.due?.zone && due.string === task.due.string) due = { ...due, zone: task.due.zone };
        if (due?.date !== task.due?.date || (due?.recurring && due.string !== task.due?.string) || due?.recurring !== task.due?.recurring) {
          fields.due = due;
        }
      } catch (error) {
        if (!(error instanceof BadLine)) throw error;
        return void fail(e, error.message);
      }
    }
    const alerts = mergeAlerts(base.alerts, want.alerts, task.alerts);
    if (alerts) fields.alerts = alerts;

    // First, as only a task that is no reminder takes a date.
    if (want.reminder !== base.reminder && want.reminder !== task.reminder) {
      commands.push({ type: 'task.setReminder', id, reminder: want.reminder });
    }
    if (Object.keys(fields).length > 0) commands.push({ type: 'task.update', id, fields });
    if (want.done && !base.done && task.completedAt === null) {
      // The same occurrence may have been finished in the app already; do not skip a second one.
      if (task.due?.recurring && fields.due === undefined && base.due?.next && base.due.next !== task.due.date) {
        fail(e, `Not completed: in the app this repeating task has already moved from ${base.due.next} to ${task.due.date}`);
      } else completions.push({ type: 'task.complete', id });
    } else if (!want.done && base.done && task.completedAt !== null) {
      completions.push({ type: 'task.reopen', id });
    }
  };

  /** Applies the alerts added and removed in the file to those in the app. Null when nothing changes. */
  const mergeAlerts = (base: readonly DocAlert[], want: readonly DocAlert[], current: readonly Alert[]): Alert[] | null => {
    const without = <A extends DocAlert>(list: readonly A[], remove: readonly DocAlert[]) => {
      const left = remove.map(alertText);
      return list.filter((a) => {
        const at = left.indexOf(alertText(a));
        if (at >= 0) left.splice(at, 1);
        return at < 0;
      });
    };
    const removed = without(base, want);
    const kept = without(current, removed);
    const added = without(without(want, base), without(current, base));
    return added.length === 0 && kept.length === current.length ? null : [...kept, ...newAlerts(added)];
  };

  for (const file of active) {
    const children = groupBy(tasks.get(file)!.filter((e) => e.id !== null), (e) =>
      groupOf(file.projectId, sectionEntry(e)?.id, parentEntry(e)?.id));
    const visit = (group: string) => {
      const siblings = children.get(group) ?? [];
      // add() clears the id of a line it cannot use.
      const ids = siblings.map((e) => e.id);
      arrange(siblings, group, baseTasks, (id) => places.get(id) === group, (e, position) =>
        (e.isNew ? add(e, group, position) : move(e, group, position)));
      siblings.forEach((e, i) => {
        if (e.id === null) return skipBelow(ids[i]!, e.item.line);
        if (!e.isNew) update(e);
        visit(`t:${e.id}`);
      });
    };
    const skipBelow = (id: Id, line: number) => {
      for (const e of children.get(`t:${id}`) ?? []) {
        fail(e, `Skipped because line ${line} above it has an error`);
        skipBelow(e.id!, line);
      }
    };
    visit(`p:${file.projectId}`);
    for (const e of sections.get(file)!) if (e.id !== null) visit(`s:${e.id}`);
  }
  // Children first: completing a repeating parent afterwards reopens them for its next occurrence.
  commands.push(...completions.reverse());

  // --- Removed lines ---

  const bulk = new Map<File, LineError>();
  const presentTasks = new Set([...tasks.values()].flat().map((e) => e.written));
  const presentSections = new Set([...sections.values()].flat().map((e) => e.written));
  // A removed line may have been pasted into a file or line that could not be read.
  const clean = errors.length === 0 && !someRejected;
  for (const file of active) {
    if (!file.baseKnown) continue;
    const at = (message: string) => void errors.push({ file: file.file, line: 1, message });
    const gone = file.base.tasks.filter((t) => {
      if (t.id === null || presentTasks.has(t.id) || broken.has(t.id)) return false;
      const task = state.tasks.get(t.id);
      // Already deleted, finished or moved elsewhere in the app: nothing left to do. Its place in the app counts,
      // because commands above may have moved its section or parent to another project.
      return task && !task.deleted && task.completedAt === null && locate(state, task).projectId === file.projectId;
    });
    const goneSections = file.base.sections.filter((s) =>
      s.id !== null && !presentSections.has(s.id) && sectionProject.get(s.id) === file.projectId
      && state.sections.get(s.id)!.archivedAt === null);
    if (gone.length === 0 && goneSections.length === 0) continue;

    const end = [...file.base.tasks, ...file.base.sections].reduce((a, b) => (b.line > a.line ? b : a));
    const cutOff = file.unfinished && ([...gone, ...goneSections] as (DocTask | DocSection)[]).includes(end);
    if (!clean || cutOff) {
      const names = [...gone.map((t) => `"${t.title}"`), ...goneSections.map((s) => `section "${s.name}"`)];
      const shown = names.slice(0, 5).join(', ') + (names.length > 5 ? ` and ${names.length - 5} more` : '');
      at(`Removed lines were not deleted because ${clean
        ? 'the file may be cut off. If it is complete, end it with a line break' : 'of other errors'}: ${shown}`);
      continue;
    }

    const doomed = new Map(gone.map((t) => [t.id!, t]));
    for (const t of gone) {
      if (valuesKey(t) === valuesKey(valuesOf(state.tasks.get(t.id!)!))) continue;
      doomed.delete(t.id!);
      at(`"${t.title}" was not deleted because it was changed in the app after this file was written`);
    }
    // Deleting a task deletes its subtasks, so one with a surviving subtask has to stay.
    const doomedAbove = (id: Id): DocTask | undefined => {
      // Not only the direct parent: a finished subtask in between is not in the file.
      let group = places.get(id) ?? '';
      for (let steps = 0; group.startsWith('t:') && steps <= places.size; steps++) {
        const t = doomed.get(group.slice(2));
        if (t) return t;
        group = places.get(group.slice(2)) ?? '';
      }
      return undefined;
    };
    const openTasks = [...state.tasks.values()].filter((t) => !t.deleted && t.completedAt === null).map((t) => t.id);
    openTasks.push(...[...places.keys()].filter((id) => !state.tasks.has(id)));
    for (let changed = true; changed;) {
      changed = false;
      for (const id of openTasks) {
        if (doomed.has(id)) continue;
        const t = doomedAbove(id);
        if (!t) continue;
        doomed.delete(t.id!);
        at(`"${t.title}" was not deleted because it has a subtask that is not in this file or was kept`);
        changed = true;
      }
    }

    if (!options.allowBulkDelete && doomed.size > BULK_COUNT && doomed.size > BULK_SHARE * file.base.tasks.length) {
      bulk.set(file, {
        line: 1, needsConfirmation: true,
        message: `This edit would delete ${doomed.size} of ${file.base.tasks.length} tasks. Nothing in this file was applied; confirm to go ahead`,
      });
      continue;
    }
    for (const id of doomed.keys()) {
      if (!doomedAbove(id)) commands.push({ type: 'task.delete', id });
    }
    for (const s of goneSections) {
      if (state.sections.get(s.id!)!.name !== s.name) {
        at(`Section "${s.name}" was not deleted because it was renamed in the app`);
      } else if (openTasks.some((id) => !doomed.has(id) && rootGroup(id) === `s:${s.id}`)) {
        at(`Section "${s.name}" was not deleted because it still has tasks`);
      } else commands.push({ type: 'section.delete', id: s.id! });
    }
  }
  return { commands, errors, bulk };
}

function target(projectId: Id, group: string): { projectId: Id; sectionId?: Id | null; parentId: Id | null } {
  const id = group.slice(2);
  if (group.startsWith('t:')) return { projectId, parentId: id };
  return { projectId, sectionId: group.startsWith('s:') ? id : null, parentId: null };
}
