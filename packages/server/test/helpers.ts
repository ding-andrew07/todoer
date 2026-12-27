import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import type { Patch } from '@todoer/core';
import { createServer } from '../src/index.ts';
import type { ServerOptions, TodoerServer } from '../src/index.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

/** Runs after the test, latest first. */
export const atEnd = (cleanup: () => unknown): void => void cleanups.push(cleanup);

export function tempFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), 'todoer-server-'));
  cleanups.push(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
  return folder;
}

export async function start(options: Partial<ServerOptions> = {}): Promise<TodoerServer> {
  const server = await createServer({ dbPath: ':memory:', port: 0, host: '127.0.0.1', ...options });
  cleanups.push(() => server.close());
  return server;
}

export const clockAt = (ms: number, counter = 0, device = 'dev'): string =>
  `${String(ms).padStart(15, '0')}-${String(counter).padStart(5, '0')}-${device}`;

export const titlePatch = (id: string, title: string, clock = clockAt(1000)): Patch =>
  ({ type: 'task', id, fields: { title }, clock });

export const push = (...patches: unknown[]): { deviceId: string; cursor: number; patches: Patch[] } =>
  ({ deviceId: 'dev', cursor: 0, patches: patches as Patch[] });

export const postJson = (url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
