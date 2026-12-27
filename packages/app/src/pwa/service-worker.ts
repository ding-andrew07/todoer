/**
 * Runs beside the app, also while it is closed: opens it without a connection and shows alerts.
 * scripts/service-worker-plugin.ts builds it to /sw.js and fills in the names in capitals.
 *
 * Every build has a cache of its own that is filled completely or not at all, and a page gets all its
 * files from one of them. A new version waits until the page says it is a good moment (updates.ts).
 */
import { messageOf, taskAddress } from './push-message.ts';

declare const __FILES__: readonly string[];
declare const __VERSION__: string;

// The compiler's types are those of a page; these are the few of a service worker used here.
interface Waiting extends Event { waitUntil(work: Promise<unknown>): void }
interface Fetching extends Waiting { request: Request; respondWith(response: Promise<Response>): void }
interface Pushed extends Waiting { data: { json(): unknown } | null }
interface Clicked extends Waiting { notification: Notification }
interface Page { url: string; visibilityState: string; focus(): Promise<unknown>; postMessage(message: unknown): void }
interface Scope {
  skipWaiting(): Promise<void>;
  clients: { claim(): Promise<void>; matchAll(filter: object): Promise<Page[]>; openWindow(url: string): Promise<unknown> };
  registration: ServiceWorkerRegistration;
  addEventListener(type: 'install' | 'activate', listener: (event: Waiting) => void): void;
  addEventListener(type: 'fetch', listener: (event: Fetching) => void): void;
  addEventListener(type: 'push', listener: (event: Pushed) => void): void;
  addEventListener(type: 'notificationclick', listener: (event: Clicked) => void): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
}
const worker = self as unknown as Scope;

const PREFIX = 'todoer-app-';
const CACHE = PREFIX + __VERSION__;
const PAGE = '/index.html';
const FILES = new Set(__FILES__);

// ---------- Versions ----------

async function install(): Promise<void> {
  const cache = await caches.open(CACHE);
  try {
    await Promise.all([...FILES].map(async (path) => {
      // Names under assets/ change with their content, so for those the browser's own copy will do.
      const response = await fetch(path, { cache: path.startsWith('/assets/') ? 'default' : 'reload' });
      if (!response.ok) throw new Error(`${path}: ${response.status}`);
      if (path === PAGE) await checkPage(response.clone());
      await cache.put(path, response);
    }));
  } catch (error) {
    // The version in use goes on; the browser tries this one again later.
    await caches.delete(CACHE);
    throw error;
  }
}

/** While the server is being updated, it may already hand out the page of yet another version. */
async function checkPage(response: Response): Promise<void> {
  const wanted = (await response.text()).match(/\/assets\/[\w.-]+/g) ?? [];
  if (!wanted.every((path) => FILES.has(path))) throw new Error('The page belongs to another version');
}

async function activate(): Promise<void> {
  const others = (await caches.keys()).filter((name) => name.startsWith(PREFIX) && name !== CACHE);
  // The latest one stays for a page that began loading just before.
  await Promise.all(others.slice(0, -1).map((name) => caches.delete(name)));
  await worker.clients.claim();
}

worker.addEventListener('install', (event) => event.waitUntil(install()));
worker.addEventListener('activate', (event) => event.waitUntil(activate()));
worker.addEventListener('message', (event) => {
  if (event.data === 'take-over') void worker.skipWaiting();
});

// ---------- Files ----------

worker.addEventListener('fetch', (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  // The data never goes through here: the app keeps its own copy, and nobody else may.
  if (request.method !== 'GET' || origin !== location.origin || pathname === '/api' || pathname.startsWith('/api/')) return;
  if (FILES.has(pathname)) event.respondWith(answer(pathname, request));
  else if (pathname.startsWith('/assets/')) event.respondWith(answer(pathname, request, true));
  else if (request.mode === 'navigate') event.respondWith(answer(PAGE, request));
});

async function answer(path: string, request: Request, anyVersion = false): Promise<Response> {
  const options = { ignoreVary: true };
  const found = anyVersion ? await caches.match(path, options) : await (await caches.open(CACHE)).match(path, options);
  return found ?? fetch(request);
}

// ---------- Alerts ----------

worker.addEventListener('push', (event) => {
  let payload: unknown = null;
  try {
    payload = event.data?.json();
  } catch { /* shown without its text */ }
  const { title, options } = messageOf(payload);
  event.waitUntil(worker.registration.showNotification(title, options));
});

worker.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(show((event.notification.data as { taskId?: string | null } | null)?.taskId ?? null));
});

/** In the window that is open already, which keeps the screen and any text in it, or else in a new one. */
async function show(taskId: string | null): Promise<void> {
  const pages = await worker.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const page = pages.find((p) => p.visibilityState === 'visible') ?? pages[0];
  if (!page) {
    await worker.clients.openWindow(taskAddress(taskId));
    return;
  }
  if (taskId !== null) page.postMessage({ type: 'open-task', taskId });
  // Refused when the click counts as used up already; the task then waits in the window.
  await page.focus().catch(() => {});
}
