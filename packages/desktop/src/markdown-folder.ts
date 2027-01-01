/**
 * A folder with one Markdown file per active project, kept in step with the data. It is one more sync client:
 * edits to the files become commands, changes from elsewhere are written to the files.
 * Format: docs/markdown-format.md. Needs only Node, not Electron.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { join } from 'node:path';
import {
  applyPatches, compareOrder, execute, localizer, locate, parseProject, pinPatches, planFolder, renderPeople, renderProject,
} from '@todoer/core';
import type { Command, FileError, Id, LineError, Now, Patch, State, Task } from '@todoer/core';
import { errorCode, isTempName, writeAtomic } from './atomic.ts';
import { fitsName, freeName, nameKey, safeName } from './file-names.ts';
import { MARKER, peopleText, problemsText, readmeText } from './guide.ts';
import type { FolderProblem } from './guide.ts';
import { nameCopies, rebase, taskIdsIn, withoutRemoved } from './rebase.ts';
import type { Copy } from './rebase.ts';
import { Replica } from './replica.ts';
import type { SyncPeer } from './replica.ts';
import { addRev, splitRev } from './rev.ts';
import type { FileText } from './rev.ts';
import { Versions } from './versions.ts';

export type { FolderProblem } from './guide.ts';
export type { SyncPeer } from './replica.ts';

/** Delete as asked, put the app's version back (dropping every edit in the file), or decide later. */
export type BulkDeleteAnswer = 'delete' | 'restore' | 'later';

export interface FolderStatus {
  folder: string;
  /** Set while the folder cannot be read or written; it is tried again by itself. */
  error: string | null;
  problems: FolderProblem[];
}

export interface MarkdownFolderOptions {
  folder: string;
  /** Where sync state and old versions are kept. One per folder, and outside it. */
  stateDir: string;
  server: SyncPeer;
  /** Text of docs/markdown-format.md, for README.md. */
  guide: string;
  /** Asked once per edit that deletes many tasks. Without it such edits just stay in Problems.md. */
  confirmBulkDelete?: ((request: { file: string; message: string }) => Promise<BulkDeleteAnswer>) | undefined;
  onStatus?: ((status: FolderStatus) => void) | undefined;
  /** How long the files must be unchanged before edits are read. */
  quietMs?: number | undefined;
  /** For changes the system does not report, as on some network drives. */
  pollMs?: number | undefined;
  nowMs?: (() => number) | undefined;
}

export interface MarkdownFolder {
  status(): FolderStatus;
  /** Looks at the folder now and resolves when there is nothing left to do. */
  settle(): Promise<void>;
  /** Writes what is outstanding and stops. Edits not read yet are handled at the next start. */
  stop(): Promise<void>;
}

export const QUIET_MS = 2000;
const POLL_MS = 10_000;
/** Groups changes made in the app in quick succession. */
const WRITE_DELAY_MS = 200;
const RETRY_MS = 1000;
/** How long after a line was removed from one file its task can still be pasted into another. */
const PASTE_WINDOW_MS = 60 * 60_000;

/** What a file is compared with after its lines, or some of them, were applied and before it is rewritten. See rebase.ts. */
interface Applied {
  rev: string | null;
  base: string;
  /** False when the original version was not known, so removed lines mean nothing. */
  known: boolean;
  copies: Copy[];
}

interface FileRecord {
  name: string;
  /** Hash of the content that needs no more attention. A file with another content was edited. */
  hash: string;
  /** Earlier names. An editor that still has the file open saves it under the old one. */
  former: string[];
  applied: Applied | null;
}

interface Saved {
  version: 1;
  deviceId: string;
  files: Record<Id, FileRecord>;
  /** Applied to the records above but not confirmed by the server yet. */
  pending: Patch[];
}

interface DiskFile {
  name: string;
  hash: string;
  /** Null when the bytes are not text we can read. */
  content: FileText | null;
  bytes: Buffer;
}

interface Edit {
  file: DiskFile;
  projectId: Id;
  /** False for a file saved under a former name next to the current one. */
  own: boolean;
}

interface Scan {
  disk: Map<string, DiskFile>;
  /** Some file could not be opened just now. */
  busy: boolean;
  edits: Edit[];
  /** Files that are no project file, or a second one, with the reason. */
  strays: (FolderProblem & { mayHoldTasks: boolean })[];
  /** Files that now stand for a project whose own file is gone. */
  adopted: { projectId: Id; file: DiskFile }[];
  missing: string[];
}

const hashOf = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

/** UTF-8, or UTF-16 with a byte order mark, which Windows PowerShell writes. */
function decode(bytes: Buffer): string | null {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

const systemZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

function localNow(ms: number): Now {
  const at = new Date(ms);
  const pad = (n: number, width = 2): string => String(n).padStart(width, '0');
  return {
    date: `${pad(at.getFullYear(), 4)}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`,
    time: `${pad(at.getHours())}:${pad(at.getMinutes())}`,
  };
}

const newId = (): Id => randomBytes(9).toString('base64url').replace(/[-_]/g, 'x');

/** The server refuses longer texts, and one refused text would hold up the whole batch. */
function tooLong({ doc }: ReturnType<typeof parseProject>): LineError[] {
  const errors: LineError[] = [];
  const check = (line: number, what: string, length: number, limit: number): void => {
    if (length > limit) errors.push({ line, message: `The ${what} is longer than ${limit} characters` });
  };
  check(1, 'project name', doc.name?.length ?? 0, 20_000);
  for (const s of doc.sections) check(s.line, 'section name', s.name.length, 20_000);
  for (const t of doc.tasks) {
    check(t.line, 'title', t.title.length, 20_000);
    check(t.line, 'description', t.description.length, 200_000);
    check(t.line, 'due text', t.due?.text.length ?? 0, 1000);
    if (t.alerts.length > 100) errors.push({ line: t.line, message: 'A task can have at most 100 alerts' });
  }
  return errors;
}

/** Renders many projects without going through all tasks for each of them. */
export function projectRenderer(state: State): (projectId: Id) => string {
  const byProject = new Map<Id, Map<Id, Task>>();
  for (const task of state.tasks.values()) {
    if (task.deleted) continue;
    const { projectId } = locate(state, task);
    const tasks = byProject.get(projectId);
    if (tasks) tasks.set(task.id, task);
    else byProject.set(projectId, new Map([[task.id, task]]));
  }
  return (projectId) => renderProject({ ...state, tasks: byProject.get(projectId) ?? new Map() }, projectId);
}

class Folder implements MarkdownFolder {
  private readonly options: MarkdownFolderOptions;
  private readonly nowMs: () => number;
  private readonly quietMs: number;
  private readonly versions: Versions;
  private readonly readme: string;
  private readonly statePath: string;
  private saved: Saved;
  private savedText = '';
  private readonly replica: Replica;
  private readonly localize = localizer();

  private timer: ReturnType<typeof setTimeout> | undefined;
  private timerAt = Infinity;
  private poll: ReturnType<typeof setInterval> | undefined;
  private watcher: FSWatcher | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;
  private readonly unsubscribe: () => void;

  /** The edited and missing files as last seen, and since when they look like that. */
  private seen = '';
  private seenSince = 0;
  /** What `seen` was when edits were last applied. Files with problems stay as they are until something changes. */
  private appliedSeen = '';
  private readonly problems = new Map<string, FolderProblem[]>();
  private strays: FolderProblem[] = [];
  private readonly answers = new Map<string, BulkDeleteAnswer | 'asking'>();
  private asking: Promise<void> = Promise.resolve();
  private error: string | null = null;
  private reported = '';

  constructor(options: MarkdownFolderOptions) {
    this.options = options;
    this.nowMs = options.nowMs ?? Date.now;
    this.quietMs = options.quietMs ?? QUIET_MS;
    this.versions = new Versions(join(options.stateDir, 'versions'));
    this.readme = readmeText(options.guide);
    this.statePath = join(options.stateDir, 'state.json');
    mkdirSync(options.stateDir, { recursive: true });
    this.saved = this.load();
    this.replica = new Replica(options.server, this.saved.deviceId, this.nowMs);
    this.unsubscribe = options.server.onChange(() => this.request(WRITE_DELAY_MS));
    this.poll = setInterval(() => this.request(0), options.pollMs ?? POLL_MS);
  }

  /** The data with times as this computer's clock shows them, which is also how they stand in the files. */
  private localState(): State {
    return this.localize(this.replica.state, systemZone());
  }

  // ---------- State between runs ----------

  private load(): Saved {
    try {
      const saved = JSON.parse(readFileSync(this.statePath, 'utf8')) as Saved;
      if (saved.version === 1 && saved.deviceId && saved.files && Array.isArray(saved.pending)) return saved;
    } catch { /* The first run, or a damaged file: files on disk are then recognised by their id and rev. */ }
    return { version: 1, deviceId: `md-${randomBytes(6).toString('hex')}`, files: {}, pending: [] };
  }

  private save(): void {
    const text = JSON.stringify(this.saved);
    if (text === this.savedText) return;
    writeAtomic(this.statePath, text);
    this.savedText = text;
  }

  // ---------- When to look ----------

  request(delayMs: number): void {
    if (this.stopped) return;
    const at = Date.now() + delayMs;
    if (at >= this.timerAt) return;
    clearTimeout(this.timer);
    this.timerAt = at;
    this.timer = setTimeout(() => {
      this.timerAt = Infinity;
      this.timer = undefined;
      void this.run();
    }, delayMs);
  }

  private run(): Promise<void> {
    const next = (this.running ?? Promise.resolve()).then(async () => {
      try {
        await this.cycle();
        this.error = null;
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error);
        this.request(5 * RETRY_MS);
      }
      this.report();
    });
    this.running = next;
    void next.then(() => {
      if (this.running === next) this.running = null;
    });
    return next;
  }

  async settle(): Promise<void> {
    await this.run();
    while (this.running || this.timer) {
      if (this.error !== null) throw new Error(this.error);
      await (this.running ?? new Promise((resolve) => setTimeout(resolve, 5)));
    }
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.timer);
    clearInterval(this.poll);
    this.timer = undefined;
    this.unsubscribe();
    // Once more, so the files show the latest changes while the app is closed.
    await this.run();
    this.watcher?.close();
    this.watcher = null;
  }

  private watchFolder(): void {
    const { folder } = this.options;
    // Returns a path when the folder was missing; an old watcher then looks at a folder that is gone.
    if (mkdirSync(folder, { recursive: true }) !== undefined) {
      this.watcher?.close();
      this.watcher = null;
    }
    if (this.watcher || this.stopped) return;
    try {
      const watcher = watch(folder, (_event, name) => {
        if (name === null || !isTempName(name)) this.request(20);
      });
      this.watcher = watcher;
      watcher.on('error', () => {
        watcher.close();
        if (this.watcher === watcher) this.watcher = null;
        this.request(RETRY_MS);
      });
    } catch { /* Not every drive can be watched; the poll still finds changes. */ }
  }

  status(): FolderStatus {
    const problems = [...[...this.problems.values()].flat(), ...this.strays]
      .sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1));
    return { folder: this.options.folder, error: this.error, problems };
  }

  private report(): void {
    const status = this.status();
    const text = JSON.stringify(status);
    if (text === this.reported) return;
    this.reported = text;
    this.options.onStatus?.(status);
  }

  // ---------- One look at the folder ----------

  private async cycle(): Promise<void> {
    this.watchFolder();
    await this.confirmPending();
    await this.replica.sync();
    let scan = this.scan();
    // The changes to handle, not the moment of the last save: our own writes and unchanged saves do not count.
    const seen = JSON.stringify([
      scan.edits.map((e) => [e.file.name, e.file.hash]), scan.adopted.map((a) => [a.file.name, a.file.hash]), scan.missing,
      scan.strays.map((s) => [s.file, scan.disk.get(nameKey(s.file))!.hash]),
    ]);
    if (seen !== this.seen) {
      this.seen = seen;
      this.seenSince = performance.now();
    }
    const wait = Math.ceil(this.seenSince + this.quietMs - performance.now());
    const quiet = wait <= 0 && !scan.busy;
    if (quiet) {
      if (scan.adopted.length > 0) {
        for (const { projectId, file } of scan.adopted) {
          const { hash = '', former = [], applied = null } = this.saved.files[projectId] ?? {};
          this.saved.files[projectId] = { name: file.name, hash, former, applied };
        }
        scan = this.scan();
      }
      this.strays = scan.strays.map(({ mayHoldTasks: _, ...problem }) => problem);
      this.forgetSolved(scan);
      if (seen !== this.appliedSeen && scan.edits.length > 0) await this.applyEdits(scan);
      this.appliedSeen = seen;
    } else if (scan.busy) this.request(RETRY_MS);
    else if (seen !== this.appliedSeen) this.request(wait);

    this.write(scan, quiet);
    this.save();
  }

  private forgetSolved({ edits }: Scan): void {
    for (const name of [...this.problems.keys()]) {
      if (!edits.some((e) => e.file.name === name)) this.problems.delete(name);
    }
  }

  /** Hands over changes from before a crash. They are the same patches, so nothing happens twice. */
  private async confirmPending(): Promise<void> {
    if (this.saved.pending.length === 0) return;
    try {
      await this.replica.sync(this.saved.pending);
    } catch (error) {
      if (!isRefusal(error)) throw error;
      // Take the files as edited again; unedited ones are recognised by their rev.
      for (const record of Object.values(this.saved.files)) Object.assign(record, { hash: '', applied: null });
    }
    this.saved.pending = [];
    this.save();
  }

  private readDisk(): Pick<Scan, 'disk' | 'busy'> {
    const { folder } = this.options;
    const disk = new Map<string, DiskFile>();
    let busy = false;
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const { name } = entry;
      if (!entry.isFile()) continue;
      if (isTempName(name)) {
        // Left behind by a crash. Nothing else writes at the same time.
        rmSync(join(folder, name), { force: true });
        continue;
      }
      if (!/\.md$/i.test(name)) continue;
      try {
        const bytes = readFileSync(join(folder, name));
        const text = decode(bytes);
        if (text?.startsWith(MARKER)) continue;
        disk.set(nameKey(name), { name, hash: hashOf(bytes), bytes, content: text === null ? null : splitRev(text) });
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') busy = true;
      }
    }
    return { disk, busy };
  }

  private scan(): Scan {
    const { disk, busy } = this.readDisk();
    const state = this.localState();
    const scan: Scan = { disk, busy, edits: [], strays: [], adopted: [], missing: [] };
    const owned = new Map<string, Id>();
    const edited = new Set<Id>();

    /** Whether the file holds edits. An unchanged old version counts as none, so it cannot undo anything. */
    const isEdited = (file: DiskFile, record: FileRecord): boolean => {
      if (file.hash === record.hash) return false;
      if (!file.content?.untouched) return true;
      record.hash = file.hash;
      record.applied = null;
      return false;
    };

    for (const [projectId, record] of Object.entries(this.saved.files)) {
      const file = disk.get(nameKey(record.name));
      if (!file) {
        scan.missing.push(record.name);
        continue;
      }
      owned.set(nameKey(record.name), projectId);
      if (isEdited(file, record)) {
        edited.add(projectId);
        scan.edits.push({ file, projectId, own: true });
      }
    }

    const others = [...disk].filter(([key]) => !owned.has(key)).map(([, file]) => file);
    const adopted = new Set<Id>();
    // The file with the expected name first, in case there are several for one project.
    const idOf = (file: DiskFile): Id | null => (file.content ? parseProject(file.content.text).doc.id : null);
    const ids = new Map(others.map((file) => [file, idOf(file)]));
    const fits = (file: DiskFile): boolean => {
      const project = state.projects.get(ids.get(file) ?? '');
      return project !== undefined && fitsName(file.name, safeName(project.name));
    };
    for (const file of others.sort((a, b) => Number(fits(b)) - Number(fits(a)) || (a.name < b.name ? -1 : 1))) {
      const stray = (message: string, mayHoldTasks = true): void => void scan.strays.push({ file: file.name, line: 1, message, mayHoldTasks });
      const id = ids.get(file)!;
      const project = id === null ? undefined : state.projects.get(id);
      const raw = file.content?.text ?? file.bytes.toString('latin1');
      const hasTaskIds = /<!--\s*t:/.test(raw);
      if (!file.content) {
        if (hasTaskIds) stray('The file is not saved as UTF-8, so it was not read');
      } else if (id === null || !project) {
        if (hasTaskIds || /^\s*[-*+] \[[ xX]\] /m.test(raw)) {
          stray(id === null ? 'This file belongs to no project, so it is ignored. New projects are created in the app'
            : `There is no project with id "${id}", so this file is ignored. New projects are created in the app`, hasTaskIds);
        }
      } else if (project.deleted || project.archivedAt !== null) {
        stray(`The project is ${project.deleted ? 'deleted' : 'archived'} in the app, so this file is ignored`, hasTaskIds);
      } else {
        const record = this.saved.files[id];
        if ((!record || !owned.has(nameKey(record.name))) && !adopted.has(id)) {
          adopted.add(id);
          scan.adopted.push({ projectId: id, file });
        } else if (record?.former.some((name) => nameKey(name) === nameKey(file.name)) && !edited.has(id)
          && file.content.rev !== null && (file.content.untouched || this.versions.read(id, file.content.rev) !== null)) {
          edited.add(id);
          scan.edits.push({ file, projectId: id, own: false });
        } else {
          stray(`Another file already holds the project "${project.name}", so this copy is ignored`, hasTaskIds);
        }
      }
    }
    return scan;
  }

  // ---------- Files to data ----------

  private baseOf({ projectId, own }: Edit, { rev, text }: FileText): string {
    const applied = own ? this.saved.files[projectId]!.applied : null;
    if (applied && applied.rev === rev) return applied.known ? applied.base : withoutRemoved(applied.base, text);
    return (rev !== null && this.versions.read(projectId, rev)) || '';
  }

  private async applyEdits(scan: Scan): Promise<void> {
    const before = structuredClone(this.saved.files);
    const edits = scan.edits.filter((edit) => {
      if (this.answers.get(answerKey(edit.file)) !== 'restore') return true;
      this.finish(edit);
      return false;
    });

    const blocked = new Map<string, LineError[]>();
    const texts = new Map<Edit, { text: string; base: string }>();
    for (const edit of edits) {
      const { content, name } = edit.file;
      const errors = content ? tooLong(parseProject(content.text)) : [{ line: 1, message: 'The file is not saved as UTF-8, so it was not read' }];
      if (errors.length > 0) {
        blocked.set(name, errors);
        continue;
      }
      const applied = edit.own ? this.saved.files[edit.projectId]!.applied : null;
      const text = applied?.rev === content!.rev ? nameCopies(content!.text, applied.copies) : content!.text;
      texts.set(edit, { text, base: this.baseOf(edit, { ...content!, text }) });
    }

    const ctx = {
      now: localNow(this.nowMs()), nowIso: new Date(this.nowMs()).toISOString(), clock: this.replica.clock, newId,
      timeZone: systemZone(),
    };
    const restored = this.restorePasted(texts, ctx);
    const input = [
      ...edits.map((edit) => ({ file: edit.file.name, ...(texts.get(edit) ?? { base: '', text: '' }) })),
      // A task removed from a project file may have been pasted into one we cannot use, so these count as errors,
      // which keeps core from deleting anything.
      ...scan.strays.filter((s) => s.mayHoldTasks).map((s) => ({ file: s.file, base: '', text: '' })),
    ].map(({ file, base, text }) => ({ file, base, edited: text }));
    let plan = planFolder(input, restored.state, ctx.now, { newId });
    const large = plan.errors.filter((e) => e.needsConfirmation);
    if (large.length > 0) {
      const fileOf = (e: FileError): DiskFile => edits.find((edit) => edit.file.name === e.file)!.file;
      if (large.every((e) => this.answers.get(answerKey(fileOf(e))) === 'delete')) {
        plan = planFolder(input, restored.state, ctx.now, { newId, allowBulkDelete: true });
      } else for (const e of large) this.ask(fileOf(e), e.message);
    }

    // Everything that decides over the files' fate is written down before the changes are sent.
    const result = execute(restored.state, { type: 'batch', commands: plan.commands }, ctx);
    const patches = pinPatches([...restored.patches, ...result.patches], ctx.timeZone);
    const errorsOf = (name: string): LineError[] => blocked.get(name) ?? plan.errors.filter((e) => e.file === name);
    const planned = [...texts].filter(([edit]) => edit.own).map(([edit, { base, text }]) => ({
      edit, projectId: edit.projectId, edited: text, errors: errorsOf(edit.file.name),
      base: base || renderIfAny(restored.state, edit.projectId),
    })).filter((f) => f.base !== '');
    const rebased = rebase(planned, plan.commands);
    const finished: Edit[] = [];
    for (const edit of edits) {
      const { name, content } = edit.file;
      const errors = errorsOf(name);
      this.problems.delete(name);
      if (errors.length === 0) {
        finished.push(edit);
        this.finish(edit);
      } else {
        this.problems.set(name, errors.map(({ line, message, needsConfirmation }) =>
          ({ file: name, line, message, ...(needsConfirmation && { needsConfirmation }) })));
      }
      // Also for files without errors: they may be saved again before the app gets to rewrite them.
      const next = rebased.get(edit.projectId);
      const used = texts.get(edit);
      if (!edit.own || !used || !next || errors.some((e) => e.needsConfirmation)) continue;
      const record = this.saved.files[edit.projectId]!;
      const old = record.applied?.rev === content!.rev ? record.applied : null;
      record.applied = {
        rev: content!.rev, base: next.base, known: old ? old.known : used.base !== '',
        copies: [...(old?.copies ?? []), ...next.copies],
      };
    }
    if (patches.length > 0) {
      this.saved.pending = patches;
      this.save();
      try {
        await this.replica.sync(patches);
      } catch (error) {
        if (!isRefusal(error)) throw error;
        this.saved.files = before;
        for (const { file: { name } } of edits) {
          this.problems.set(name, [{ file: name, line: 1, message: `Nothing was applied: ${(error as Error).message}` }]);
        }
        finished.length = 0;
      }
      this.saved.pending = [];
    }
    for (const edit of finished) if (!edit.own) this.removeIfUnchanged(edit.file);
    this.save();
  }

  /** The file needs no more attention: from here on it may be overwritten. */
  private finish({ file, projectId, own }: Edit): void {
    this.problems.delete(file.name);
    if (own) Object.assign(this.saved.files[projectId]!, { hash: file.hash });
  }

  /**
   * A line cut from one file and pasted into another a while later: the task was deleted when the first file was
   * saved. Bring it back into the project of the second file, so it is moved instead of refused.
   */
  private restorePasted(
    texts: ReadonlyMap<Edit, { text: string; base: string }>, ctx: Parameters<typeof execute>[2],
  ): { state: State; patches: Patch[] } {
    let state = this.localState();
    const patches: Patch[] = [];
    const isOurs = (task: Task | undefined): task is Task => {
      const clock = task?.deleted ? (state.clocks.get(`task:${task.id}:deleted`) ?? '') : '';
      return clock.endsWith(`-${this.saved.deviceId}`) && Number(clock.slice(0, 15)) > this.nowMs() - PASTE_WINDOW_MS;
    };
    for (const [{ projectId }, { text, base }] of texts) {
      const project = state.projects.get(projectId);
      if (!project || project.deleted) continue;
      const had = new Set(taskIdsIn(base));
      const ids = new Set(taskIdsIn(text).filter((id) => !had.has(id) && isOurs(state.tasks.get(id))));
      if (ids.size === 0) continue;
      const roots = [...ids].filter((id) => !ids.has(state.tasks.get(id)!.parentId ?? ''));
      // Finished subtasks are not in the file, but were deleted along with their parent.
      for (let size = 0; size !== ids.size;) {
        size = ids.size;
        for (const t of state.tasks.values()) {
          if (t.completedAt !== null && t.parentId !== null && ids.has(t.parentId) && isOurs(t)) ids.add(t.id);
        }
      }
      const undelete = [...ids].map((id): Patch => ({ type: 'task', id, fields: { deleted: false }, clock: ctx.clock.next() }));
      const moved = execute(applyPatches(state, undelete), {
        type: 'batch', commands: roots.map((id): Command => ({ type: 'task.move', id, projectId, sectionId: null, parentId: null })),
      }, ctx);
      state = moved.state;
      patches.push(...undelete, ...moved.patches);
    }
    return { state, patches };
  }

  private ask(file: DiskFile, message: string): void {
    const { confirmBulkDelete } = this.options;
    const key = answerKey(file);
    if (!confirmBulkDelete || this.answers.has(key)) return;
    this.answers.set(key, 'asking');
    // One question at a time.
    this.asking = this.asking.then(async () => {
      if (this.stopped) return;
      const answer = await confirmBulkDelete({ file: file.name, message }).catch(() => 'later' as const);
      this.answers.set(key, answer);
      if (answer === 'later') return;
      this.appliedSeen = '';
      this.request(0);
    });
  }

  // ---------- Data to files ----------

  private write({ disk, edits, adopted }: Scan, quiet: boolean): void {
    const state = this.localState();
    const { files } = this.saved;
    const render = projectRenderer(state);
    const untouchable = new Set(edits.filter((e) => e.own && files[e.projectId]!.hash !== e.file.hash).map((e) => e.projectId));
    for (const { projectId } of adopted) untouchable.add(projectId);

    for (const [id, record] of Object.entries(files)) {
      const project = state.projects.get(id);
      // A project that is not known at all was not deleted: the database is another one. Leave its file alone.
      if (!project || (!project.deleted && project.archivedAt === null) || untouchable.has(id)) continue;
      const file = disk.get(nameKey(record.name));
      if (file ? !this.removeIfUnchanged(file) : !quiet) continue;
      disk.delete(nameKey(record.name));
      delete files[id];
      if (project.deleted) this.versions.drop(id);
    }

    const active = [...state.projects.values()].filter((p) => !p.deleted && p.archivedAt === null).sort(compareOrder);
    for (const project of active) {
      let record = files[project.id];
      const file = record && disk.get(nameKey(record.name));
      if (untouchable.has(project.id) || (record && !file && !quiet)) continue;
      const taken = new Set([...disk.keys(), ...Object.values(files).map((f) => nameKey(f.name)), 'README.MD', 'PROBLEMS.MD', 'PEOPLE.MD']);
      const base = safeName(project.name);
      if (!record || !fitsName(record.name, base)) {
        const own = record && nameKey(record.name);
        const name = freeName(base, (key, n) => key === own || (!taken.has(key) && !existsSync(join(this.options.folder, n))));
        if (!record) record = files[project.id] = { name, hash: '', former: [], applied: null };
        else if (file && !this.rename(file, name)) continue;
        else {
          if (file) {
            disk.delete(own!);
            disk.set(nameKey(name), file);
          }
          record.former = [record.name, ...record.former.filter((f) => nameKey(f) !== own && nameKey(f) !== nameKey(name))].slice(0, 5);
          record.name = name;
        }
      }
      const rendered = render(project.id);
      const text = addRev(rendered);
      const hash = hashOf(text);
      if (file && file.hash === hash) continue;
      this.versions.save(project.id, rendered);
      if (this.replace(record.name, text, file?.hash ?? null)) Object.assign(record, { hash, applied: null });
    }

    this.writeSpecial('README', this.readme);
    const { problems } = this.status();
    this.writeSpecial('Problems', problems.length > 0 ? problemsText(problems) : null);
    const people = renderPeople(state);
    this.writeSpecial('People', people === null ? null : peopleText(people));
  }

  private hashOnDisk(name: string): string | null {
    try {
      return hashOf(readFileSync(join(this.options.folder, name)));
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return null;
      throw error;
    }
  }

  /** Runs a change to a file. When another program has the file open it is tried again later. */
  private attempt(change: () => boolean): boolean {
    try {
      if (change()) return true;
    } catch (error) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(errorCode(error))) throw error;
    }
    this.request(RETRY_MS);
    return false;
  }

  /** Writes the file unless it changed since it was read. */
  private replace(name: string, text: string, expected: string | null): boolean {
    return this.attempt(() => writeAtomic(join(this.options.folder, name), text, () => this.hashOnDisk(name) === expected));
  }

  private rename(file: DiskFile, name: string): boolean {
    const { folder } = this.options;
    return this.attempt(() => {
      if (this.hashOnDisk(file.name) !== file.hash) return false;
      renameSync(join(folder, file.name), join(folder, name));
      return true;
    });
  }

  private removeIfUnchanged(file: DiskFile): boolean {
    return this.attempt(() => {
      const hash = this.hashOnDisk(file.name);
      if (hash !== null && hash !== file.hash) return false;
      rmSync(join(this.options.folder, file.name), { force: true });
      return true;
    });
  }

  /** README.md, Problems.md and People.md. A file of that name that is not ours stays, and ours gets a number. Null removes it. */
  private writeSpecial(base: string, text: string | null): void {
    const { folder } = this.options;
    const contentOf = (name: string): string | null => {
      try {
        return readFileSync(join(folder, name), 'utf8');
      } catch (error) {
        if (errorCode(error) === 'ENOENT') return null;
        throw error;
      }
    };
    this.attempt(() => {
      const name = freeName(base, (_key, n) => contentOf(n)?.startsWith(MARKER) ?? true);
      const current = contentOf(name);
      if (current === text) return true;
      if (text === null) rmSync(join(folder, name), { force: true });
      else writeAtomic(join(folder, name), text);
      return true;
    });
  }
}

const answerKey = (file: DiskFile): string => `${file.name}\n${file.hash}`;

/** The server will not take these changes, now or later. */
const isRefusal = (error: unknown): boolean => (error as { status?: unknown } | null)?.status === 400;

const renderIfAny = (state: State, projectId: Id): string => {
  const project = state.projects.get(projectId);
  return project && !project.deleted ? renderProject(state, projectId) : '';
};

/** Starts keeping the folder in step. It is created when missing. */
export async function startMarkdownFolder(options: MarkdownFolderOptions): Promise<MarkdownFolder> {
  const folder = new Folder(options);
  folder.request(0);
  return folder;
}
