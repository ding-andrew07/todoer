/** Sends due alerts to every subscribed device, each in its own time zone. */
import { createHash } from 'node:crypto';
import { applyPatches, emptyState, formatDue, openAlerts } from '@todoer/core';
import type { Now, OpenAlert, State } from '@todoer/core';
import type { Device, PushStore } from './push-store.ts';
import type { Store } from './store.ts';
import { sendPush } from './webpush.ts';
import type { PushReply } from './webpush.ts';

const MINUTE = 60_000;
/** After downtime, alerts up to this old are still sent. It also limits how long one is retried. */
const LATE_MS = 30 * MINUTE;
const KEEP_SENT_MS = 24 * 60 * MINUTE;
const FIRST_RETRY_MS = 5000;
const MAX_RETRY_MS = 5 * MINUTE;
/** A phone that was off this long is told when it is back; the text says "Today", so not much longer. */
const TTL_SECONDS = 12 * 3600;
/** Leaves room in the 4 KB of a message even when every character takes 6 bytes. */
const TITLE_CHARS = 300;
const CLOSE_WAIT_MS = 5000;

export interface AlertSenderOptions {
  store: Store;
  push: PushStore;
  /** Where a push service can reach the owner of this server: an https or mailto address. */
  contact: string;
  nowMs: () => number;
}

interface Trouble {
  failures: number;
  /** No attempt before this time. */
  until: number;
}

export class AlertSender {
  private readonly options: AlertSenderOptions;
  private state: State = emptyState();
  private cursor = 0;
  /** Alerts per time zone, until the data changes. */
  private readonly alerts = new Map<string, OpenAlert[]>();
  private readonly trouble = new Map<string, Trouble>();
  private readonly running = new Map<string, Promise<void>>();
  private readonly stopping = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private wakeAt = Infinity;
  private stopped = false;

  constructor(options: AlertSenderOptions) {
    this.options = options;
  }

  /** Sends whatever is due and sets the timer for what comes next. Resolves when the sending is done. */
  async check(): Promise<void> {
    if (this.stopped) return;
    const { push, nowMs } = this.options;
    try {
      push.forgetBefore(nowMs() - KEEP_SENT_MS);
      const sending = push.devices().map(({ endpoint }) => {
        let run = this.running.get(endpoint);
        if (!run) {
          run = this.serve(endpoint)
            .catch((error: unknown) => {
              console.error('Alerts could not be sent:', error);
              this.failed(endpoint, 0);
            })
            .finally(() => {
              this.running.delete(endpoint);
              this.schedule();
            });
          this.running.set(endpoint, run);
        }
        return run;
      });
      // Now too, so a push service that is slow to answer holds up nothing else.
      this.schedule();
      await Promise.all(sending);
    } catch (error) {
      console.error('Alerts could not be checked:', error);
      this.wake(MINUTE);
    }
  }

  /** The data or the devices changed. */
  changed(): void {
    this.wake(100);
  }

  /** Sends one message to one device, outside the schedule. */
  send(device: Device, payload: object, topic?: string): Promise<PushReply> {
    const { push, contact, nowMs } = this.options;
    const message = { payload: JSON.stringify(payload), ttlSeconds: TTL_SECONDS, ...(topic ? { topic } : {}) };
    return sendPush(device, message, push.keys, contact, nowMs(), this.stopping.signal);
  }

  /** Lets messages under way finish, because one that is cut off would be sent again after the restart. */
  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    const impatient = setTimeout(() => this.stopping.abort(), CLOSE_WAIT_MS);
    await Promise.all(this.running.values());
    clearTimeout(impatient);
  }

  private async serve(endpoint: string): Promise<void> {
    const { push, nowMs } = this.options;
    while (!this.stopped) {
      // Read again for every message: a task may have been completed while the one before was on its way.
      const device = push.device(endpoint);
      if (!device) return void this.trouble.delete(endpoint);
      if ((this.trouble.get(endpoint)?.until ?? 0) > nowMs()) return;
      const alert = this.ready(device)[0];
      if (!alert) return;

      const { status, retryAfterMs } = await this.send(device, alertPayload(alert, device.timeZone, nowMs()), topicOf(alert));
      if (status === 404 || status === 410) {
        push.remove(endpoint);
      } else if (status === 0 || status === 429 || status >= 500) {
        this.failed(endpoint, retryAfterMs);
      } else {
        // Any other refusal would be repeated for ever, so it counts as sent.
        if (status >= 300) console.error(`Push service ${new URL(endpoint).hostname} refused an alert with status ${status}`);
        push.noteSent(endpoint, alert.taskId, alert.at);
        this.trouble.delete(endpoint);
      }
    }
  }

  private failed(endpoint: string, retryAfterMs: number): void {
    const failures = (this.trouble.get(endpoint)?.failures ?? 0) + 1;
    const wait = Math.max(retryAfterMs, Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** (failures - 1)));
    this.trouble.set(endpoint, { failures, until: this.options.nowMs() + wait });
  }

  private openAlerts(timeZone: string): OpenAlert[] {
    const { store } = this.options;
    for (let more = store.cursor() > this.cursor; more;) {
      const page = store.read(this.cursor);
      this.state = applyPatches(this.state, page.patches);
      ({ cursor: this.cursor, more } = page);
      this.alerts.clear();
    }
    let alerts = this.alerts.get(timeZone);
    if (!alerts) this.alerts.set(timeZone, (alerts = openAlerts(this.state, timeZone).sort((a, b) => a.at - b.at)));
    return alerts;
  }

  /** What this device should have got by now, oldest first. */
  private ready(device: Device): OpenAlert[] {
    const now = this.options.nowMs();
    return this.openAlerts(device.timeZone).filter((a) =>
      a.at <= now && a.at > Math.max(a.setAt, device.since, now - LATE_MS)
      && !this.options.push.wasSent(device.endpoint, a.taskId, a.at));
  }

  private schedule(): void {
    if (this.stopped) return;
    const now = this.options.nowMs();
    const devices = this.options.push.devices();
    for (const endpoint of this.trouble.keys()) if (!devices.some((d) => d.endpoint === endpoint)) this.trouble.delete(endpoint);
    if (devices.length === 0) return;
    const times = devices.flatMap((device) => {
      const next = this.openAlerts(device.timeZone).find((a) => a.at > now);
      const retry = !this.running.has(device.endpoint) && this.ready(device).length > 0
        ? [Math.max(now, this.trouble.get(device.endpoint)?.until ?? 0)] : [];
      return next ? [next.at, ...retry] : retry;
    });
    // At least every minute, because the clock can be set and the computer can sleep.
    this.wake(Math.min(MINUTE, ...times.map((at) => at - now)));
  }

  /** Runs a check after this delay, unless one is planned sooner. */
  private wake(delayMs: number): void {
    const at = performance.now() + delayMs;
    if (this.stopped || at >= this.wakeAt) return;
    clearTimeout(this.timer);
    this.wakeAt = at;
    // A little late rather than a millisecond early, which would only mean another round.
    this.timer = setTimeout(() => {
      this.wakeAt = Infinity;
      void this.check();
    }, delayMs + 5);
  }
}

function localNow(ms: number, timeZone: string): Now {
  // Swedish writes dates as 2026-12-25 15:04.
  const [date, time] = new Date(ms).toLocaleString('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'short' }).split(' ') as [string, string];
  return { date, time };
}

export function alertPayload(alert: OpenAlert, timeZone: string, nowMs: number): object {
  const { taskId, due, at } = alert;
  const title = [...alert.title].slice(0, TITLE_CHARS).join('');
  return { type: 'alert', taskId, title, body: due ? formatDue({ ...due, recurring: false }, localNow(nowMs, timeZone)) : '', at };
}

const topicOf = (alert: OpenAlert): string =>
  createHash('sha256').update(`${alert.taskId}@${alert.at}`).digest('base64url').slice(0, 32);
