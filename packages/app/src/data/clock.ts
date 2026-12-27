import { useSyncExternalStore } from 'react';
import type { ISODate, Now } from '@todoer/core';

const pad = (n: number): string => String(n).padStart(2, '0');

/** The device's local date and time in the form core expects. */
export function readNow(at: Date = new Date()): Now {
  return {
    date: `${String(at.getFullYear()).padStart(4, '0')}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`,
    time: `${pad(at.getHours())}:${pad(at.getMinutes())}`,
  };
}

let current = readNow();
/** The same object until the minute changes, so it is safe as a hook dependency. */
export function currentNow(): Now {
  const next = readNow();
  if (next.date !== current.date || next.time !== current.time) current = next;
  return current;
}

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function schedule(): void {
  clearTimeout(timer);
  timer = setTimeout(() => {
    notify();
    schedule();
  }, 60_000 - (Date.now() % 60_000) + 20);
}

/** Timers stop while a laptop sleeps, so waking up has to check the time as well. */
function wake(): void {
  if (document.visibilityState !== 'visible') return;
  notify();
  schedule();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    schedule();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', wake);
    window.removeEventListener('focus', wake);
  };
}

/** Local date and time; the component updates every minute and at midnight. */
export function useNow(): Now {
  return useSyncExternalStore(subscribe, currentNow);
}

/** Only today's date, for components that need not update every minute. */
export function useToday(): ISODate {
  return useSyncExternalStore(subscribe, () => currentNow().date);
}
