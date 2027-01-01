import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { ClockSource, execute, localizer, pinPatches, renderProject } from '@todoer/core';
import type { Command, State, Task } from '@todoer/core';
import { createServer } from '@todoer/server';
import type { TodoerServer } from '@todoer/server';
import { startMarkdownFolder } from '../src/markdown-folder.ts';
import type { MarkdownFolder, MarkdownFolderOptions } from '../src/markdown-folder.ts';
import { Replica } from '../src/replica.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

export const onCleanup = (run: () => unknown): void => void cleanups.push(run);

export function tempFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), 'todoer-desktop-'));
  cleanups.push(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return folder;
}

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
export const NOW = { date: '2026-03-11', time: '10:00' };

/** Another device, such as the app window. */
export class Device {
  private readonly replica: Replica;
  private readonly name: string;
  /** Shared, so a device made anew does not use an id twice. */
  private static n = 0;

  constructor(server: TodoerServer, name = 'app', nowMs: () => number = Date.now) {
    this.name = name;
    this.replica = new Replica(server, name, nowMs);
  }

  /** With local times, as the app sees them. */
  async state(): Promise<State> {
    await this.replica.sync();
    return localizer()(this.replica.state, ZONE);
  }

  async run(...commands: Command[]): Promise<void> {
    const result = execute(await this.state(), { type: 'batch', commands }, {
      now: NOW, nowIso: new Date().toISOString(), clock: this.replica.clock as ClockSource, newId: () => `${this.name}${++Device.n}`, timeZone: ZONE,
    });
    await this.replica.sync(pinPatches(result.patches, ZONE));
  }

  /** Open tasks by title; the last one when several have the same title. */
  async task(title: string): Promise<Task | undefined> {
    return [...(await this.state()).tasks.values()].filter((t) => !t.deleted && t.title === title).at(-1);
  }

  async titles(projectId?: string): Promise<string[]> {
    const state = await this.state();
    return [...state.tasks.values()]
      .filter((t) => !t.deleted && t.completedAt === null && (projectId === undefined || t.projectId === projectId))
      .map((t) => t.title).sort();
  }

  async rendered(projectId: string): Promise<string> {
    return renderProject(await this.state(), projectId);
  }
}

export const QUIET = 40;

export class Setup {
  readonly root = tempFolder();
  readonly dir = join(this.root, 'folder');
  server!: TodoerServer;
  app!: Device;
  folder!: MarkdownFolder;
  options: Partial<MarkdownFolderOptions> = {};

  async start(options: Partial<MarkdownFolderOptions> = {}): Promise<this> {
    this.server = await createServer({ dbPath: ':memory:', port: 0, host: '127.0.0.1' });
    cleanups.push(() => this.server.close());
    this.app = new Device(this.server);
    await this.app.run(
      { type: 'project.add', id: 'inbox', name: 'Inbox', isInbox: true },
      { type: 'project.add', id: 'home', name: 'Home' },
      { type: 'project.add', id: 'work', name: 'Work' },
      { type: 'task.add', id: 'rent', title: 'Pay rent', projectId: 'home', priority: 1, due: { date: '2026-04-01', string: 'every month on the 1st', recurring: true } },
      { type: 'task.add', id: 'trip', title: 'Plan trip', projectId: 'home', description: 'Compare trains\nBudget: 400' },
      { type: 'task.add', id: 'hotel', title: 'Book hotel', parentId: 'trip' },
      { type: 'section.add', id: 'garden', projectId: 'home', name: 'Garden' },
      { type: 'task.add', id: 'seeds', title: 'Order seeds', sectionId: 'garden' },
      { type: 'task.add', id: 'report', title: 'Write report', projectId: 'work' },
    );
    await this.open(options);
    await this.folder.settle();
    return this;
  }

  async open(options: Partial<MarkdownFolderOptions> = {}): Promise<void> {
    this.options = { ...this.options, ...options };
    const folder = await startMarkdownFolder({
      folder: this.dir, stateDir: join(this.root, 'state'), server: this.server, guide: '# Guide', quietMs: QUIET, pollMs: 60_000, ...this.options,
    });
    this.folder = folder;
    cleanups.push(() => folder.stop());
  }

  files(): string[] {
    return readdirSync(this.dir).sort();
  }

  read(name: string): string {
    return readFileSync(join(this.dir, name), 'utf8');
  }

  write(name: string, text: string): void {
    writeFileSync(join(this.dir, name), text);
  }

  /** Changes a file and fails when the text to replace is not there. */
  edit(name: string, ...changes: [string | RegExp, string][]): void {
    let text = this.read(name);
    for (const [from, to] of changes) {
      const next = text.replace(from, () => to);
      if (next === text) throw new Error(`${from} is not in ${name}:\n${text}`);
      text = next;
    }
    this.write(name, text);
  }

  async save(name: string, ...changes: [string | RegExp, string][]): Promise<void> {
    this.edit(name, ...changes);
    await this.folder.settle();
  }

  messages(): string[] {
    return this.folder.status().problems.map((p) => `${p.file}:${p.line} ${p.message}`);
  }
}

export const setup = (options?: Partial<MarkdownFolderOptions>): Promise<Setup> => new Setup().start(options);
