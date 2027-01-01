/** The app's one client and the hooks around it. Everything outside src/data imports from here. */
import { useMemo, useSyncExternalStore } from 'react';
import type { Now, State } from '@todoer/core';
import { useNow } from './clock.ts';
import { Client } from './client.ts';
import type { Channel, SyncStatus } from './client.ts';
import { IdbStorage } from './idb-storage.ts';
import { httpTransport } from './transport.ts';
import type { Patch } from '@todoer/core';

export { currentNow, readNow, useNow, useToday } from './clock.ts';
export { deviceZone, INBOX_NAME } from './client.ts';
export { newId } from './storage.ts';
export type { Step, SyncStatus } from './client.ts';

function tabChannel(): Channel | undefined {
  if (typeof BroadcastChannel === 'undefined') return undefined;
  const channel = new BroadcastChannel('todoer');
  return {
    post: (patches) => channel.postMessage(patches),
    onMessage(listener) {
      const handle = (event: MessageEvent<Patch[]>): void => listener(event.data);
      channel.addEventListener('message', handle);
      return () => channel.removeEventListener('message', handle);
    },
  };
}

async function exclusive<T>(name: string, work: () => Promise<T>): Promise<T> {
  // Web Locks need https or localhost.
  if (!navigator.locks) return work();
  return navigator.locks.request(name, work) as Promise<T>;
}

export const client = new Client({
  storage: new IdbStorage(), transport: httpTransport(), channel: tabChannel(), exclusive,
});

export function startClient(): void {
  void client.start();
  window.addEventListener('online', () => client.wake());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    client.checkZone();
    client.wake();
  });
  window.addEventListener('focus', () => client.checkZone());
  setInterval(() => client.checkZone(), 60_000);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) void client.reload();
  });
  document.addEventListener('resume', () => void client.reload());
}

/** The whole data set. A new object after every change; unchanged collections keep their identity. */
export function useAppState(): State {
  return useSyncExternalStore(client.subscribe, client.getState);
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(client.subscribe, client.getStatus);
}

/** Computes something from the data and the time, again only when either or `deps` changes. */
export function useSelect<T>(select: (state: State, now: Now) => T, deps: readonly unknown[] = []): T {
  const state = useAppState();
  const now = useNow();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => select(state, now), [state, now, ...deps]);
}
