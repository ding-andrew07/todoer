import {
  applyPatches, clearReminderDates, ClockSource, emptyState, execute, inboxId, localizer, mergeDeadlines, movedAway, nowIn, pinOldTimes, pinPatches, undoPatches,
} from '@todoer/core';
import type { Command, Ctx, Patch, State } from '@todoer/core';
import { compact, MemoryStorage, newId } from './storage.ts';
import type { OutboxEntry, Storage } from './storage.ts';
import { SyncError } from './transport.ts';
import type { SyncProblem, SyncReply, Transport } from './transport.ts';

/** Every device creates the same first Inbox, so two of them never end up with two. */
export const DEFAULT_INBOX_ID = 'inbox';

/** What the Inbox is called. Code and routes keep the short word. */
export const INBOX_NAME = 'Uncategorized';
/** Its name before, which older data and a Todoist import still bring. */
const OLD_INBOX_NAME = 'Inbox';

/** The server takes 2000 fields and 1 MB at a time. */
const BATCH = 1000;
const BATCH_BYTES = 700_000;
const UNDO_LIMIT = 100;

export interface SyncStatus {
  /** False until the stored data is loaded (and, on a new device, fetched from the server). */
  ready: boolean;
  syncing: boolean;
  /** Why the last attempt failed; null when the last one worked. */
  problem: SyncProblem | null;
  /** Changes not yet confirmed by the server. */
  pending: number;
  /** Changes the server cannot accept; they stay on this device and count as pending. */
  rejected: readonly Patch[];
  /** Changes cannot be stored on this device and only live until the window closes, or are synced. */
  storageFailed: boolean;
}

/** One user action, as kept for undo. */
export interface Step {
  id: number;
  patches: Patch[];
  undo: Patch[];
}

/** Messages between tabs of the same browser. */
export interface Channel {
  post(patches: readonly Patch[]): void;
  /** Called with patches another tab has already stored; an empty list means only the outbox changed. */
  onMessage(listener: (patches: Patch[]) => void): () => void;
}

export interface ClientParts {
  storage: Storage;
  transport: Transport;
  channel?: Channel;
  /** Runs work while no other tab holds the same name. Only saves duplicate requests; nothing breaks without it. */
  exclusive?: <T>(name: string, work: () => Promise<T>) => Promise<T>;
  nowMs?: () => number;
  /** This device's time zone, which may change while the app runs. */
  timeZone?: () => string;
  /** Delay before retry number n (from 0). */
  retryDelay?: (attempt: number) => number;
}

export const deviceZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

const defaultRetryDelay = (attempt: number): number =>
  Math.min(60_000, 1000 * 2 ** attempt) * (0.5 + Math.random() / 2);

/**
 * The client's copy of the data. Changes apply at once in memory, are then saved together with an
 * outbox entry, and leave the outbox when the server has confirmed them.
 */
export class Client {
  private storage: Storage;
  private readonly transport: Transport;
  private readonly channel: Channel | undefined;
  private readonly exclusive: NonNullable<ClientParts['exclusive']>;
  private readonly nowMs: () => number;
  private readonly retryDelay: (attempt: number) => number;

  private readonly readZone: () => string;

  /** As stored: times are moments. Everyone outside gets them as local times. */
  private state: State = emptyState();
  private readonly localize = localizer();
  /** The zone all times on screen are in, and so those in commands. */
  private zone: string;
  private status: SyncStatus = { ready: false, syncing: false, problem: null, pending: 0, rejected: [], storageFailed: false };
  private clock = new ClockSource('unset', () => 0);
  private deviceId = '';
  private cursor = 0;

  private steps: Step[] = [];
  private nextStep = 1;

  private readonly listeners = new Set<() => void>();
  private readonly cleanups: (() => void)[] = [];
  private stopped = false;
  private forgotten = false;
  private active: Promise<boolean> | null = null;
  private again = false;
  private failures = 0;
  /** The next request only asks, to find out whether the server still has what it had. */
  private askFirst = true;
  /** Outbox entries the server cannot accept. They stay stored and are tried again after a restart. */
  private readonly rejected = new Map<number, Patch>();
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> = Promise.resolve();

  constructor(parts: ClientParts) {
    this.storage = parts.storage;
    this.transport = parts.transport;
    this.channel = parts.channel;
    this.exclusive = parts.exclusive ?? ((_name, work) => work());
    this.nowMs = parts.nowMs ?? Date.now;
    this.readZone = parts.timeZone ?? deviceZone;
    this.zone = this.readZone();
    this.retryDelay = parts.retryDelay ?? defaultRetryDelay;
  }

  // Bound, because React hooks take them as plain functions.
  readonly getState = (): State => this.localize(this.state, this.zone);
  readonly getStatus = (): SyncStatus => this.status;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  async start(): Promise<void> {
    // Listening before loading: whatever another tab stores meanwhile is in the snapshot, in a message, or both.
    if (this.channel) this.cleanups.push(this.channel.onMessage((patches) => this.hear(patches)));
    let snapshot;
    try {
      snapshot = await this.storage.load();
    } catch {
      this.storage = new MemoryStorage();
      this.setStatus({ storageFailed: true });
      snapshot = await this.storage.load();
    }
    this.deviceId = snapshot.deviceId;
    this.cursor = snapshot.cursor;
    // Tabs share a device id, but two of them must never produce the same clock.
    this.clock = new ClockSource(`${snapshot.deviceId}-${newId().slice(0, 8)}`, this.nowMs);
    this.merge(snapshot.patches);
    this.observe(this.state.clocks.values());

    if (inboxId(this.state) === null && (await this.transport.reachable())) {
      await this.sync();
    }
    // Without an answer from the server we begin offline. A server that asks for a sign-in has data to wait for.
    if (this.status.problem !== 'signed-out') this.settleInbox();
    this.setStatus({ ready: true });

    if (this.stopped) return;
    void this.exclusive('todoer-events', () => new Promise<void>((release) => {
      if (this.stopped) return release();
      const stop = this.transport.listen((cursor) => {
        // A stream that opens again may lead to a server that was restarted with other data.
        if (cursor === null) this.askFirst = true;
        if (cursor === null || cursor > this.cursor) void this.sync();
      });
      this.cleanups.push(stop, release);
    }));
    void this.sync();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    for (const cleanup of this.cleanups.splice(0)) cleanup();
  }

  /** Runs a command as one undoable step. Null when it changed nothing. */
  run(command: Command, options: { undoable?: boolean } = {}): Step | null {
    const done = execute(this.getState(), command, this.ctx());
    if (done.patches.length === 0) return null;
    const patches = pinPatches(done.patches, this.zone);
    const step: Step = { id: this.nextStep++, patches, undo: pinPatches(done.undo, this.zone) };
    if (options.undoable !== false) this.steps = [...this.steps.slice(1 - UNDO_LIMIT), step];
    this.commit(applyPatches(this.state, patches), patches);
    return step;
  }

  /**
   * Takes back the given step, or the latest one. False when there is none, or when everything it
   * did has been changed again since.
   */
  undo(step?: Step): boolean {
    const target = step ? this.steps.find((s) => s.id === step.id) : this.steps.at(-1);
    if (!target) return false;
    this.steps = this.steps.filter((s) => s !== target);
    const patches = undoPatches(this.state, target, this.clock);
    if (patches.length === 0) return false;
    this.commit(applyPatches(this.state, patches), patches);
    return true;
  }

  /** The step a plain undo() would take back. */
  lastStep(): Step | undefined {
    return this.steps.at(-1);
  }

  /** Talks to the server now. Resolves true when both sides have everything. */
  sync(): Promise<boolean> {
    if (this.stopped) return Promise.resolve(false);
    this.again = true;
    this.active ??= this.drain();
    return this.active;
  }

  /** Signs in and fetches the data. */
  async signIn(token: string): ReturnType<Transport['signIn']> {
    const result = await this.transport.signIn(token);
    if (result === 'ok') {
      this.failures = 0;
      await this.sync();
    }
    return result;
  }

  /**
   * Ends the session and removes everything from this device, also what was never uploaded: ask first.
   * Without an answer from the server nothing happens, as the session would stay open.
   */
  async signOut(): ReturnType<Transport['signOut']> {
    const result = await this.transport.signOut();
    if (result === 'ok') await this.forget();
    return result;
  }

  /** Stops for good and empties the storage. */
  async forget(): Promise<void> {
    this.forgotten = true;
    this.stop();
    await this.saving;
    await this.storage.clear();
  }

  /** The network came back or the window was opened again: do not wait for the next retry. */
  wake(): void {
    this.failures = 0;
    if (this.status.ready) void this.sync();
  }

  /** Shows all times anew after the device moved to another time zone. */
  checkZone(): void {
    const zone = this.readZone();
    if (zone === this.zone) return;
    this.zone = zone;
    this.emit();
  }

  /** Reads what other tabs stored while this one was frozen and heard nothing. */
  async reload(): Promise<void> {
    const { patches, cursor } = await this.storage.load();
    this.cursor = Math.max(this.cursor, cursor);
    this.receive(patches);
    this.wake();
  }

  /** Resolves when all changes made so far are stored. */
  saved(): Promise<void> {
    return this.saving;
  }

  private ctx(): Ctx {
    const ms = this.nowMs();
    return { now: nowIn(ms, this.zone), nowIso: new Date(ms).toISOString(), clock: this.clock, newId, timeZone: this.zone };
  }

  private setStatus(change: Partial<SyncStatus>): void {
    const next = { ...this.status, ...change };
    if ((Object.keys(next) as (keyof SyncStatus)[]).every((k) => next[k] === this.status[k])) return;
    this.status = next;
    this.emit();
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }

  private merge(patches: readonly Patch[]): void {
    const next = applyPatches(this.state, patches);
    if (next === this.state) return;
    this.state = next;
    this.emit();
  }

  private observe(clocks: Iterable<string>): void {
    let latest = '';
    for (const clock of clocks) if (clock > latest) latest = clock;
    this.clock.observe(latest);
  }

  private receive(patches: readonly Patch[]): void {
    this.observe(patches.map((p) => p.clock));
    this.merge(patches);
  }

  private hear(patches: Patch[]): void {
    this.receive(patches);
    void this.countPending();
  }

  private commit(state: State, patches: Patch[]): void {
    this.state = state;
    this.status = { ...this.status, pending: this.status.pending + patches.length };
    this.emit();
    this.saving = Promise.all([this.saving, this.save(patches)]).then(() => undefined);
  }

  private async save(patches: Patch[]): Promise<void> {
    if (this.forgotten) return;
    try {
      await this.storage.save(patches, true);
    } catch {
      try {
        // The browser may just have closed the database; it is opened again on the next use.
        await this.storage.save(patches, true);
      } catch {
        // Keep working from memory, so changes at least reach the server.
        if (!this.status.storageFailed) {
          this.storage = new MemoryStorage(this.deviceId);
          await this.storage.save(compact(this.state), false);
          this.setStatus({ storageFailed: true });
        }
        await this.storage.save(patches, true);
      }
    }
    this.channel?.post(patches);
    if (this.status.ready) void this.sync();
  }

  private async countPending(): Promise<void> {
    try {
      this.setStatus({ pending: (await this.storage.pending(0)).total });
    } catch { /* only a number on screen */ }
  }

  private async drain(): Promise<boolean> {
    clearTimeout(this.retryTimer);
    this.setStatus({ syncing: true });
    let problem: SyncProblem | null = null;
    try {
      while (this.again && !this.stopped) {
        this.again = false;
        await this.exclusive('todoer-sync', () => this.exchange());
      }
      this.failures = 0;
    } catch (error) {
      problem = error instanceof SyncError ? error.problem : 'refused';
      if (!this.stopped) {
        this.retryTimer = setTimeout(() => void this.sync(), this.retryDelay(this.failures++));
      }
    }
    // No await from here on, or a change made meanwhile could miss both this run and the next.
    this.active = null;
    this.setStatus({ syncing: false, problem });
    if (problem === null && !this.stopped) {
      const mended = [
        ...movedAway(this.state, this.clock), ...clearReminderDates(this.state, this.clock), ...pinOldTimes(this.state, this.zone),
        ...mergeDeadlines(this.state, this.zone),
      ];
      if (mended.length > 0) this.commit(applyPatches(this.state, mended), mended);
      this.settleInbox();
    }
    return problem === null;
  }

  /** Sends and fetches until neither side has more. */
  private async exchange(): Promise<void> {
    for (let more = true; more && !this.stopped;) {
      await this.mendRejected();
      const { entries, total, cursor, db } = await this.storage.pending(BATCH + this.rejected.size);
      const waiting = entries.filter((e) => !this.rejected.has(e.key));
      const sent = this.askFirst ? [] : fitting(waiting.slice(0, BATCH));
      let reply: SyncReply;
      try {
        reply = await this.transport.sync({ deviceId: this.deviceId, cursor, patches: sent.map((e) => e.patch) });
      } catch (error) {
        const bad = error instanceof SyncError && error.badPatch !== undefined ? sent[error.badPatch] : undefined;
        if (!bad) throw error;
        // One change the server cannot take must not hold up all the others.
        this.rejected.set(bad.key, bad.patch);
        this.reportRejected();
        continue;
      }
      if (this.stopped) return;
      if (reply.cursor < cursor || (db !== undefined && reply.db !== undefined && reply.db !== db)) {
        // A backup was put back, or the server lost its data. Give it everything again.
        await this.storage.restart(reply.db);
        this.cursor = 0;
        continue;
      }
      this.askFirst = false;
      await this.storage.finishSync({ cursor: reply.cursor, db: reply.db, patches: reply.patches, sent });
      this.cursor = Math.max(this.cursor, reply.cursor);
      this.receive(reply.patches);
      this.channel?.post(reply.patches);
      this.setStatus({ pending: total - sent.length });
      // With more than a full batch waiting, only another look tells what is behind it.
      more = reply.more || waiting.length > sent.length || (total > entries.length && sent.length > 0);
    }
    await this.countPending();
  }

  /** Sends refused changes once more, as after an update of the server. */
  retryRejected(): void {
    this.rejected.clear();
    this.reportRejected();
    this.wake();
  }

  private reportRejected(): void {
    // The same change can wait twice, once as made and once from the full copy.
    const different = new Map([...this.rejected.values()].map((p) => [`${p.type}:${p.id}:${p.clock}`, p]));
    this.setStatus({ rejected: [...different.values()] });
  }

  /** Once a refused value was corrected, what is left of its patch can be sent after all. */
  private async mendRejected(): Promise<void> {
    const { clocks } = this.state;
    for (const [key, patch] of [...this.rejected]) {
      const fields = Object.entries(patch.fields);
      const rest = fields.filter(([field]) => (clocks.get(`${patch.type}:${patch.id}:${field}`) ?? '') <= patch.clock);
      if (rest.length === fields.length) continue;
      // In this order nothing is lost when the window closes in between.
      if (rest.length > 0) await this.storage.save([{ ...patch, fields: Object.fromEntries(rest) } as Patch], true);
      await this.storage.finishSync({ cursor: 0, patches: [], sent: [{ key, patch }] });
      this.rejected.delete(key);
      this.reportRejected();
    }
  }

  /**
   * Makes sure there is exactly one Inbox. The default one is written with the lowest possible
   * clock, so it never overrides a renamed or imported Inbox. When another Inbox exists (an import
   * brings its own), the default is removed and core shows its tasks in the other one.
   * One that still has the old name gets the new one; any other name was chosen and stays.
   */
  private settleInbox(): void {
    const { state } = this;
    const inbox = inboxId(state);
    if (inbox === null) {
      // 1, not 0: older versions made theirs at 0 under the old name, and equal clocks could not be told apart.
      const lowest = new ClockSource('default', () => 1);
      const result = execute(
        state,
        { type: 'project.add', id: DEFAULT_INBOX_ID, name: INBOX_NAME, isInbox: true },
        { ...this.ctx(), clock: lowest },
      );
      if (result.patches.length > 0) this.commit(result.state, result.patches);
      else this.write({ type: 'project', id: DEFAULT_INBOX_ID, fields: { deleted: false }, clock: this.clock.next() });
      return;
    }
    if (state.projects.get(inbox)!.name === OLD_INBOX_NAME) {
      this.write({ type: 'project', id: inbox, fields: { name: INBOX_NAME }, clock: this.clock.next() });
    }
    const fallback = state.projects.get(DEFAULT_INBOX_ID);
    if (!fallback || fallback.deleted) return;
    const others = [...state.projects.values()].some((p) => p.isInbox && !p.deleted && p.id !== DEFAULT_INBOX_ID);
    const hasSections = [...state.sections.values()].some((s) => !s.deleted && s.projectId === DEFAULT_INBOX_ID);
    if (others && !hasSections) {
      this.write({ type: 'project', id: DEFAULT_INBOX_ID, fields: { deleted: true }, clock: this.clock.next() });
    }
  }

  private write(patch: Patch): void {
    this.commit(applyPatches(this.state, [patch]), [patch]);
  }
}

function fitting(entries: readonly OutboxEntry[]): OutboxEntry[] {
  const encoder = new TextEncoder();
  let bytes = 0;
  const end = entries.findIndex((e, i) => {
    bytes += encoder.encode(JSON.stringify(e.patch)).length;
    return i > 0 && bytes > BATCH_BYTES;
  });
  return end < 0 ? [...entries] : entries.slice(0, end);
}
