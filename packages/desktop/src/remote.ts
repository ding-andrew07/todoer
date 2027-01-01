/**
 * Keeps the local server and a remote Todoer server the same. Each side numbers its changes, and this link
 * remembers how far it has carried the changes of either one across. Everything it does can be repeated, as
 * both sides merge by clock, so after a crash it simply continues from the numbers last written down.
 * Runs without Electron.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { applyPatches, ClockSource, emptyState } from '@todoer/core';
import type { Clock, Patch, State } from '@todoer/core';
import { SyncError } from '@todoer/server';
import type { TodoerServer } from '@todoer/server';
import { writeAtomic } from './atomic.ts';
import { inboxPatches } from './inbox.ts';
import { RemoteError, RemoteServer } from './remote-http.ts';
import type { Fetch } from './remote-http.ts';

export interface RemoteStatus {
  /** A round of sending and fetching is under way. */
  busy: boolean;
  /** When both sides last had everything, in ms. */
  lastSync: number | null;
  /** Changes made here that the remote server does not have yet. */
  waiting: number;
  /** Why it is not working, in plain words. */
  error: string | null;
  needsPassword: boolean;
  /** The first of the changes that one side would not take. */
  refused: { what: string; reason: string }[];
  refusedCount: number;
}

export const NO_REMOTE_STATUS: RemoteStatus = {
  busy: false, lastSync: null, waiting: 0, error: null, needsPassword: false, refused: [], refusedCount: 0,
};

export interface RemoteLinkOptions {
  local: Pick<TodoerServer, 'sync' | 'onChange'>;
  /** As returned by parseAddress. */
  address: string;
  password: string;
  /** Remembers how far both sides have come. */
  stateFile: string;
  onStatus?: ((status: RemoteStatus) => void) | undefined;
  nowMs?: (() => number) | undefined;
  fetch?: Fetch | undefined;
  /** Delay before retry number n (from 0). */
  retryDelay?: ((attempt: number) => number) | undefined;
  /** How long changes with a clock that is ahead wait before they are offered again. */
  clockRetryMs?: number | undefined;
}

type Side = 'here' | 'server';

/** A change one side did not take. It is kept here, as the cursors have moved past it. */
interface Held {
  /** The side that did not take it. */
  to: Side;
  patch: Patch;
  /** Only its clock was ahead, so it will be taken later. */
  clock: boolean;
  reason: string;
}

interface LinkState {
  address: string;
  deviceId: string;
  localDb: string | null;
  remoteDb: string | null;
  /** Everything up to here in the local database is on the remote server, or held. */
  localCursor: number;
  /** Everything up to here on the remote server is in the local database, or held. */
  remoteCursor: number;
  lastSync: number | null;
  held: Held[];
}

interface Entry {
  patch: Patch;
  /** Set on the last change of a page read from the local database: how far that page went. */
  cursor?: number | undefined;
  /** This is another try for a held one. */
  held?: Held | undefined;
}

/** The server takes 1 MiB at a time. */
const BATCH_BYTES = 700_000;
const BATCH = 1000;
const CLOCK_RETRY_MS = 60_000;
/** Rare, as wrong passwords count against everyone at this address. */
const PASSWORD_RETRY_MS = 15 * 60_000;
const BUSY_RETRY_MS = 60_000;
/** A safety net; news comes through the event stream. */
const IDLE_MS = 10 * 60_000;
const LASTING_MS = 30_000;
const SHOWN = 20;

const defaultRetryDelay = (attempt: number): number => Math.min(30_000, 1000 * 2 ** attempt) * (0.5 + Math.random() / 2);

const sizeOf = ({ patch }: Entry): number => Buffer.byteLength(JSON.stringify(patch)) + 1;
const clockMs = (clock: Clock): number => Number(clock.slice(0, 15));
const fieldKey = (patch: Patch, field: string): string => `${patch.type}:${patch.id}:${field}`;
const withFields = (patch: Patch, fields: [string, unknown][]): Patch => ({ ...patch, fields: Object.fromEntries(fields) }) as Patch;

/** One patch per field, so that a single bad field does not hold back the rest. Null when it is only one. */
function split(patch: Patch): Patch[] | null {
  const fields = Object.entries(patch.fields);
  return fields.length > 1 ? fields.map((field) => withFields(patch, [field])) : null;
}

/** Asks the remote server for nothing in particular. Throws a RemoteError when it cannot be used. */
export async function checkRemote(address: string, password: string, fetchIt?: Fetch): Promise<void> {
  await new RemoteServer(address, password, fetchIt).sync({ deviceId: 'desktop-check', cursor: 0, patches: [] });
}

export class RemoteLink {
  private readonly options: RemoteLinkOptions;
  private readonly local: RemoteLinkOptions['local'];
  private readonly remote: RemoteServer;
  private readonly nowMs: () => number;
  private readonly retryDelay: (attempt: number) => number;
  private readonly clockRetryMs: number;

  private readonly state: LinkState;
  private written = '';
  /** Local changes on their way to the remote server, oldest first. */
  private queue: Entry[] = [];
  /** How far the local database has been read into the queue. */
  private readCursor = 0;
  /** What is being stored locally right now, by field; reading it back must not send it out again. */
  private arriving: Map<string, Patch> | null = null;
  /** The newest cursor the remote server told us about. */
  private remoteSeen = 0;
  private batchBytes = BATCH_BYTES;
  /** The next request only asks, to find out whether the server still has what it had. */
  private askFirst = true;
  private projectsChanged = true;
  private clockTriedAt = -Infinity;

  private readonly stopping = new AbortController();
  private finished: Promise<void> = Promise.resolve();
  private unsubscribe: () => void = () => {};
  private stream: AbortController | null = null;
  private streamFailures = 0;
  private streamTimer: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;
  private problem: RemoteError | null = null;
  /** Everything is done and we wait for news, as opposed to waiting before another try. */
  private idle = false;
  private forced = false;
  private rouse: () => void = () => {};
  private current: RemoteStatus;

  constructor(options: RemoteLinkOptions) {
    this.options = options;
    this.local = options.local;
    this.remote = new RemoteServer(options.address, options.password, options.fetch);
    this.nowMs = options.nowMs ?? Date.now;
    this.retryDelay = options.retryDelay ?? defaultRetryDelay;
    this.clockRetryMs = options.clockRetryMs ?? CLOCK_RETRY_MS;
    this.state = readState(options.stateFile, options.address);
    this.current = { ...NO_REMOTE_STATUS, lastSync: this.state.lastSync };
  }

  /** Call before anything else changes the local data, so that a database put back from a backup is noticed. */
  start(): void {
    const { state } = this;
    const { db = null, cursor } = this.readLocal(state.localCursor);
    if (db !== state.localDb || cursor < state.localCursor) {
      // Other data than last time: what came from the server may be missing here, and the other way round.
      Object.assign(state, { localDb: db, localCursor: 0, remoteCursor: 0 });
      this.save();
    }
    this.readCursor = state.localCursor;
    this.takeLocal();
    this.offerAgain((held) => !held.clock);
    this.unsubscribe = this.local.onChange(() => {
      if (this.arriving) return;
      this.takeLocal();
      if (this.idle && this.queue.length > 0) this.rouse();
      this.tell();
    });
    this.finished = this.run();
  }

  status(): RemoteStatus {
    return this.current;
  }

  /** Tries now, for example after the computer woke up. */
  wake(): void {
    this.failures = 0;
    this.askFirst = true;
    this.forced = true;
    // After sleep a connection can look open for a long time although nothing comes through.
    this.stream?.abort();
    this.rouse();
  }

  /** The local server must stay open until this resolves. */
  async stop(): Promise<void> {
    this.unsubscribe();
    clearTimeout(this.streamTimer);
    this.stopping.abort();
    this.rouse();
    await this.finished;
  }

  // ---------- Rounds ----------

  private async run(): Promise<void> {
    const { signal } = this.stopping;
    while (!signal.aborted) {
      let delay: number;
      this.forced = false;
      this.tell({ busy: true });
      try {
        await this.exchange(signal);
        this.failures = 0;
        this.problem = null;
        this.idle = true;
        this.openStream();
        delay = this.state.held.some((h) => h.clock) ? this.clockRetryMs : IDLE_MS;
      } catch (error) {
        if (signal.aborted) return;
        if (!(error instanceof RemoteError)) console.error('Server link:', error);
        this.problem = error instanceof RemoteError ? error : new RemoteError('other', 'The changes could not be saved on this computer.');
        this.askFirst = true;
        delay = this.retryDelay(this.failures++);
        if (this.problem.problem === 'password') delay = PASSWORD_RETRY_MS;
        if (this.problem.problem === 'busy') delay = Math.max(BUSY_RETRY_MS, this.problem.retryAfterMs);
      }
      this.tell({ busy: false });
      await this.sleep(delay);
      this.idle = false;
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.forced || this.stopping.signal.aborted || (this.idle && this.hasNews())) return resolve();
      const timer = setTimeout(() => this.rouse(), ms);
      this.rouse = () => {
        clearTimeout(timer);
        this.rouse = () => {};
        resolve();
      };
    });
  }

  private hasNews(): boolean {
    return this.queue.length > 0 || this.remoteSeen > this.state.remoteCursor;
  }

  /** Sends and fetches until neither side has more. */
  private async exchange(signal: AbortSignal): Promise<void> {
    // Not by the clock of the computer, which may be what is being put right.
    if (performance.now() - this.clockTriedAt >= this.clockRetryMs) {
      this.clockTriedAt = performance.now();
      this.offerAgain((held) => held.clock);
    }
    const { state } = this;
    for (let more = true; more || this.hasNews();) {
      const batch = this.askFirst ? [] : this.nextBatch();
      const request = { deviceId: state.deviceId, cursor: state.remoteCursor, patches: batch.map((e) => e.patch) };
      const seen = this.remoteSeen;
      let reply;
      try {
        reply = await this.remote.sync(request, signal);
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof RemoteError) || !this.workAround(error, batch)) throw error;
        this.save();
        this.tell();
        continue;
      }
      signal.throwIfAborted();
      const db = reply.db ?? null;
      if ((state.remoteDb !== null && db !== state.remoteDb) || reply.cursor < state.remoteCursor) {
        this.startOver(db);
        more = true;
        continue;
      }
      this.askFirst = false;
      this.storeHere(reply.patches);
      this.sent(batch);
      // The news was read from a history that is gone; without this we would keep asking for it.
      if (batch.length === 0 && reply.cursor === state.remoteCursor && this.remoteSeen === seen) this.remoteSeen = 0;
      ({ more } = reply);
      Object.assign(state, { remoteDb: db, remoteCursor: reply.cursor });
      if (!more && !this.hasNews()) {
        if (this.projectsChanged) this.settleInbox();
        state.lastSync = this.nowMs();
      }
      this.save();
      this.tell();
    }
  }

  /** The remote server has other data than before, as after a restored backup. Both sides get everything again. */
  private startOver(db: string | null): void {
    Object.assign(this.state, { remoteDb: db, remoteCursor: 0, localCursor: 0 });
    this.queue = [];
    this.readCursor = 0;
    this.remoteSeen = 0;
    this.takeLocal();
    this.save();
  }

  private settleInbox(): void {
    let state = emptyState();
    for (const patches of this.allLocal()) state = applyPatches(state, patches);
    const clock = new ClockSource(this.state.deviceId, this.nowMs);
    for (const c of state.clocks.values()) clock.observe(c);
    const patches = inboxPatches(state, clock);
    if (patches.length > 0) this.local.sync({ deviceId: this.state.deviceId, cursor: this.readCursor, patches });
    this.projectsChanged = false;
  }

  // ---------- From here to the server ----------

  private readLocal(cursor: number): ReturnType<TodoerServer['sync']> {
    return this.local.sync({ deviceId: this.state.deviceId, cursor, patches: [] });
  }

  private* allLocal(): Generator<Patch[]> {
    for (let cursor = 0, more = true; more;) {
      const page = this.readLocal(cursor);
      yield page.patches;
      ({ cursor, more } = page);
    }
  }

  /** Puts what is new in the local database at the end of the queue. */
  private takeLocal(): void {
    for (let more = true; more;) {
      const page = this.readLocal(this.readCursor);
      const fresh = page.patches.flatMap((patch) => this.withoutArriving(patch) ?? []);
      this.forget('server', fresh);
      for (const patch of fresh) this.queue.push({ patch });
      this.readCursor = page.cursor;
      this.passed(this.queue.length, page.cursor);
      ({ more } = page);
    }
  }

  private withoutArriving(patch: Patch): Patch | null {
    if (!this.arriving) return patch;
    const fields = Object.entries(patch.fields).filter(([field, value]) => {
      const from = this.arriving!.get(fieldKey(patch, field));
      return from?.clock !== patch.clock || JSON.stringify((from.fields as Record<string, unknown>)[field]) !== JSON.stringify(value);
    });
    if (patch.type === 'project' || patch.type === 'section') this.projectsChanged = true;
    return fields.length > 0 ? withFields(patch, fields) : null;
  }

  /** Notes that local changes up to `cursor` are done once the first `count` entries of the queue are. */
  private passed(count: number, cursor: number | undefined): void {
    if (cursor === undefined) return;
    const entry = this.queue[count - 1];
    if (entry) entry.cursor = cursor;
    else this.state.localCursor = cursor;
  }

  private nextBatch(): Entry[] {
    let bytes = 0;
    const end = this.queue.findIndex((entry, i) => {
      bytes += sizeOf(entry);
      return i > 0 && (i === BATCH || bytes > this.batchBytes);
    });
    return end < 0 ? [...this.queue] : this.queue.slice(0, end);
  }

  private sent(batch: readonly Entry[]): void {
    const done = new Set(batch.map((e) => e.held));
    if (this.state.held.length > 0) this.state.held = this.state.held.filter((h) => !done.has(h));
    this.queue.splice(0, batch.length);
    this.passed(0, batch.findLast((e) => e.cursor !== undefined)?.cursor);
  }

  /** Changes what is sent next so that the refusal does not come again. False when that is not possible. */
  private workAround(error: RemoteError, batch: readonly Entry[]): boolean {
    const { problem, index, message } = error;
    if (problem === 'too-large' && batch.length > 1) {
      this.batchBytes = Math.floor(Math.min(this.batchBytes, batch.reduce((sum, e) => sum + sizeOf(e), 0)) / 2);
      return true;
    }
    const at = problem === 'too-large' ? 0 : index;
    const entry = at === undefined ? undefined : batch[at];
    if (at === undefined || !entry) return false;
    if (problem === 'clock') {
      // All that are at least as far ahead would be refused as well.
      const limit = Math.min(clockMs(entry.patch.clock), (error.serverMs ?? Infinity) + 5 * 60_000);
      this.holdBack((e) => e === entry || clockMs(e.patch.clock) >= limit, true, message);
      return true;
    }
    if (problem !== 'patch' && problem !== 'too-large') return false;
    const pieces = split(entry.patch);
    if (!pieces) {
      this.holdBack((e) => e === entry, false, message);
      return true;
    }
    const entries = pieces.map((patch): Entry => ({ patch, held: entry.held && { ...entry.held, patch } }));
    entries.at(-1)!.cursor = entry.cursor;
    this.queue.splice(at, 1, ...entries);
    if (entry.held) this.state.held = this.state.held.flatMap((h) => (h === entry.held ? entries.map((e) => e.held!) : h));
    return true;
  }

  private holdBack(which: (entry: Entry) => boolean, clock: boolean, reason: string): void {
    const all = this.queue;
    this.queue = [];
    for (const entry of all) {
      if (which(entry)) {
        this.hold({ to: 'server', patch: entry.patch, clock, reason }, entry.held);
        this.passed(this.queue.length, entry.cursor);
      } else this.queue.push(entry);
    }
    // A newer value may already be waiting behind it.
    this.forget('server', this.queue.filter((e) => !e.held).map((e) => e.patch));
  }

  // ---------- From the server to here ----------

  /** Stores patches in the local database and holds those it does not take. */
  private storeHere(patches: readonly Patch[]): void {
    if (patches.length === 0) return;
    this.forget('here', patches);
    this.arriving = new Map(patches.flatMap((p) => Object.keys(p.fields).map((field) => [fieldKey(p, field), p])));
    try {
      const store = (some: Patch[]): void => {
        if (some.length > 0) this.local.sync({ deviceId: this.state.deviceId, cursor: this.readCursor, patches: some });
      };
      for (let rest = [...patches]; rest.length > 0;) {
        try {
          store(rest);
          break;
        } catch (error) {
          if (!(error instanceof SyncError) || error.index === undefined) throw error;
          // Nothing of a refused request is stored. The ones before the bad one are known to be good.
          store(rest.slice(0, error.index));
          const bad = rest[error.index]!;
          rest = rest.slice(error.index + 1);
          const clock = error.code === 'clock_skew';
          const pieces = clock ? null : split(bad);
          if (pieces) rest.unshift(...pieces);
          else this.hold({ to: 'here', patch: bad, clock, reason: clock ? 'The clocks of this computer and the server differ.' : 'This app does not know this value. It may need an update.' });
        }
      }
      this.takeLocal();
    } finally {
      this.arriving = null;
    }
  }

  // ---------- Held changes ----------

  private hold(held: Held, before?: Held): void {
    this.forget(held.to, [held.patch]);
    this.state.held = [...this.state.held.filter((h) => h !== before), held];
  }

  /** Drops held values that newer ones replace. */
  private forget(to: Side, patches: readonly Patch[]): void {
    if (!this.state.held.some((h) => h.to === to)) return;
    const newer = new Map(patches.flatMap((p) => Object.keys(p.fields).map((field) => [fieldKey(p, field), p.clock])));
    this.state.held = this.state.held.filter((h) => {
      if (h.to !== to) return true;
      const fields = Object.entries(h.patch.fields).filter(([field]) => (newer.get(fieldKey(h.patch, field)) ?? '') < h.patch.clock);
      if (fields.length === 0 && Object.keys(h.patch.fields).length > 0) return false;
      h.patch = withFields(h.patch, fields);
      return true;
    });
  }

  private offerAgain(which: (held: Held) => boolean): void {
    const { held } = this.state;
    const queued = new Set(this.queue.map((e) => e.held));
    for (const h of held) if (h.to === 'server' && which(h) && !queued.has(h)) this.queue.push({ patch: h.patch, held: h });
    const here = held.filter((h) => h.to === 'here' && which(h));
    if (here.length === 0) return;
    this.state.held = held.filter((h) => !here.includes(h));
    try {
      this.storeHere(here.map((h) => h.patch));
    } catch (error) {
      this.state.held = held;
      throw error;
    }
  }

  // ---------- News from the server ----------

  private openStream(): void {
    if (this.stream) return;
    clearTimeout(this.streamTimer);
    const stream = new AbortController();
    this.stream = stream;
    const openedAt = performance.now();
    const signal = AbortSignal.any([stream.signal, this.stopping.signal]);
    const ended = (): void => {
      this.stream = null;
      if (this.stopping.signal.aborted) return;
      this.streamFailures = performance.now() - openedAt > LASTING_MS ? 0 : this.streamFailures + 1;
      // The next round finds out what is wrong, and opens a new stream when all is well.
      this.streamTimer = setTimeout(() => {
        if (!this.idle) return;
        this.askFirst = true;
        this.forced = true;
        this.rouse();
      }, this.retryDelay(this.streamFailures));
    };
    let first = true;
    this.remote.listen((cursor) => {
      if (stream.signal.aborted) return;
      this.remoteSeen = cursor;
      const began = first;
      first = false;
      if (!this.idle) return;
      if (cursor > this.state.remoteCursor) this.rouse();
      // A stream begins with where the server is. Less than it had means another database, put there just before.
      else if (began && cursor < this.state.remoteCursor) {
        this.askFirst = true;
        this.forced = true;
        this.rouse();
      }
    }, signal).then(ended, ended);
  }

  // ---------- Status and file ----------

  private tell(change: Partial<RemoteStatus> = {}): void {
    if (this.stopping.signal.aborted) return;
    const { held, lastSync } = this.state;
    const ahead = held.filter((h) => h.clock);
    const queued = new Set(this.queue.map((e) => e.held));
    const refused = held.filter((h) => !h.clock);
    const next: RemoteStatus = {
      ...this.current, ...change, lastSync,
      waiting: this.queue.length + ahead.filter((h) => h.to === 'server' && !queued.has(h)).length,
      error: this.problem?.message ?? (ahead.length === 0 ? null
        : `${ahead.length === 1 ? '1 change waits' : `${ahead.length} changes wait`}, because the clocks of this computer and the server differ. Check the date and time of this computer.`),
      needsPassword: this.problem?.problem === 'password',
      refused: refused.length === 0 ? [] : this.describe(refused.slice(0, SHOWN)),
      refusedCount: refused.length,
    };
    if (JSON.stringify(next) === JSON.stringify(this.current)) return;
    this.current = next;
    this.options.onStatus?.(next);
  }

  private names: { of: string; list: RemoteStatus['refused'] } = { of: '', list: [] };

  private describe(held: readonly Held[]): RemoteStatus['refused'] {
    const of = JSON.stringify(held);
    if (this.names.of === of) return this.names.list;
    let state: State | null = null;
    const list = held.map(({ patch, reason }) => {
      const { type, id, fields } = patch;
      let name = 'title' in fields ? fields.title : 'name' in fields ? fields.name : undefined;
      if (typeof name !== 'string') {
        if (!state) for (const patches of this.allLocal()) state = applyPatches(state ?? emptyState(), patches);
        const item = type === 'project' ? state?.projects.get(id) : type === 'section' ? state?.sections.get(id)
          : type === 'task' ? state?.tasks.get(id) : type === 'contact' ? state?.tasks.get(state.contacts.get(id)?.personId ?? '')
            : state?.completions.get(id);
        name = item && ('title' in item ? item.title : item.name);
      }
      const kind = { task: 'Task', project: 'Project', section: 'Section', completion: 'Completed task', contact: 'Contact with' }[type] ?? 'Item';
      const field = Object.keys(fields).join(', ');
      return { what: `${kind}${name ? ` "${name.slice(0, 80)}"` : ''}${field ? `, ${field}` : ''}`, reason };
    });
    this.names = { of, list };
    return list;
  }

  private save(): void {
    const text = JSON.stringify(this.state);
    if (text === this.written) return;
    // Task texts can be in it.
    writeAtomic(this.options.stateFile, text, undefined, 0o600);
    this.written = text;
  }
}

function readState(file: string, address: string): LinkState {
  let read: Partial<LinkState> = {};
  try {
    read = (JSON.parse(readFileSync(file, 'utf8')) ?? {}) as Partial<LinkState>;
  } catch { /* the first start; without the file everything is compared once more */ }
  const cursor = (value: unknown): number => (Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : 0);
  const id = (value: unknown): string | null => (typeof value === 'string' ? value : null);
  const deviceId = /^desktop-[0-9a-f]{12}$/.test(read.deviceId ?? '') ? read.deviceId! : `desktop-${randomBytes(6).toString('hex')}`;
  if (read.address !== address) return { address, deviceId, localDb: null, remoteDb: null, localCursor: 0, remoteCursor: 0, lastSync: null, held: [] };
  return {
    address, deviceId, localDb: id(read.localDb), remoteDb: id(read.remoteDb),
    localCursor: cursor(read.localCursor), remoteCursor: cursor(read.remoteCursor), lastSync: read.lastSync ?? null,
    held: Array.isArray(read.held) ? read.held : [],
  };
}
