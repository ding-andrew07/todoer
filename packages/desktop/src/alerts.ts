import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { alertTime as coreAlertTime, openAlerts } from '@todoer/core';
import type { Alert, DueAlert, Task } from '@todoer/core';
import { writeAtomic } from './atomic.ts';
import { Replica } from './replica.ts';
import type { SyncPeer } from './replica.ts';

export type { DueAlert } from '@todoer/core';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Alerts missed longer ago than this are not shown any more. */
const MISSED_DAYS = 30;
const LOG_DAYS = 60;
const systemZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The core rule in this computer's time zone, which may change while the app runs. */
export const alertTime = (alert: Alert, task: Pick<Task, 'due' | 'deadline'>): number | null => coreAlertTime(alert, task, systemZone());

interface Log {
  /** First start: nothing from before is shown. */
  since: number;
  deviceId: string;
  /** Alerts shown, as `${taskId}@${ms}`, with their time. */
  shown: Record<string, number>;
}

const keyOf = (alert: DueAlert): string => `${alert.taskId}@${alert.at}`;

export interface AlertsOptions {
  server: SyncPeer;
  /** Remembers what was shown. */
  file: string;
  /** Shows alerts, oldest first. `late` when their time was over a minute ago, as after a start. */
  show: (alerts: DueAlert[], late: boolean) => void;
  nowMs?: (() => number) | undefined;
}

export interface Alerts {
  /** Looks now, for example after the computer woke up. */
  check(): Promise<void>;
  stop(): void;
}

export async function startAlerts(options: AlertsOptions): Promise<Alerts> {
  const nowMs = options.nowMs ?? Date.now;
  const log = readLog(options.file, nowMs());
  const replica = new Replica(options.server, log.deviceId, nowMs);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  async function check(): Promise<void> {
    await replica.sync();
    if (stopped) return;
    const now = nowMs();
    const alerts = openAlerts(replica.state, systemZone());
    const ready = alerts
      .filter((a) => a.at <= now && a.at > Math.max(a.setAt, log.since, now - MISSED_DAYS * DAY) && !Object.hasOwn(log.shown, keyOf(a)))
      .sort((a, b) => a.at - b.at);
    if (ready.length > 0) {
      for (const alert of ready) log.shown[keyOf(alert)] = alert.at;
      for (const [key, at] of Object.entries(log.shown)) if (at < now - LOG_DAYS * DAY) delete log.shown[key];
      // Noted before showing: after a crash in between, an alert is missed rather than shown again.
      writeAtomic(options.file, JSON.stringify(log));
      const late = ready.filter((a) => a.at <= now - MINUTE);
      const onTime = ready.filter((a) => a.at > now - MINUTE);
      if (late.length > 0) options.show(late, true);
      if (onTime.length > 0) options.show(onTime, false);
    }
    schedule(Math.min(MINUTE, ...alerts.filter((a) => a.at > now).map((a) => a.at - now)));
  }

  function run(): Promise<void> {
    return check().catch((error: unknown) => {
      console.error('Alerts:', error);
      schedule(MINUTE);
    });
  }

  function schedule(delayMs: number): void {
    clearTimeout(timer);
    // A little late rather than a millisecond early, which would only mean another round.
    if (!stopped) timer = setTimeout(() => void run(), delayMs + 5);
  }

  const unsubscribe = options.server.onChange(() => schedule(300));
  await run();
  return {
    check: run,
    stop() {
      stopped = true;
      clearTimeout(timer);
      unsubscribe();
    },
  };
}

function readLog(file: string, now: number): Log {
  try {
    const log = JSON.parse(readFileSync(file, 'utf8')) as Log;
    if (typeof log.since === 'number' && log.deviceId && log.shown) return log;
  } catch { /* the first start */ }
  const log: Log = { since: now, deviceId: `alerts-${randomBytes(6).toString('hex')}`, shown: {} };
  writeAtomic(file, JSON.stringify(log));
  return log;
}
