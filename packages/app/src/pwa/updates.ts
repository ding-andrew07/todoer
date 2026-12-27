/**
 * Registers the service worker and brings in new versions. A new one is loaded in the background and
 * taken over, with a reload, only when nothing would be lost or disturbed by it.
 */
import { client } from '../data/index.ts';
import { openTask } from '../shell/router.ts';
import { isTyping } from '../shell/shortcuts.ts';
import { isDragging } from '../tasks/drag-state.ts';
import { getSelection } from '../tasks/lists.ts';
import { hasToast } from '../ui/index.ts';
import { topLayerId } from '../ui/layers.tsx';

/** Without a touch or key for this long, nobody is in the middle of something. */
const IDLE_MS = 30_000;
const CHECK_MS = 60 * 60_000;

/** The desktop app has its own server and updates; the dev server has no worker. */
export const hasServiceWorker = (): boolean =>
  import.meta.env.PROD && !('todoerDesktop' in globalThis) && 'serviceWorker' in navigator;

export function startServiceWorker(): void {
  if (!hasServiceWorker()) return;
  const { serviceWorker } = navigator;
  serviceWorker.addEventListener('message', (event: MessageEvent<{ type?: string; taskId?: string } | null>) => {
    if (event.data?.type === 'open-task' && event.data.taskId) openTask(event.data.taskId);
  });
  let controlled = serviceWorker.controller !== null;
  serviceWorker.addEventListener('controllerchange', () => {
    // The very first worker brings nothing new.
    if (controlled) whenQuiet(() => void client.saved().then(() => window.location.reload()));
    controlled = true;
  });
  const register = (): void => {
    serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then(watch, (error: unknown) => console.warn('No service worker:', error));
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

function watch(registration: ServiceWorkerRegistration | undefined): void {
  if (!registration) return;
  const offer = (): void => {
    if (!registration.waiting || !navigator.serviceWorker.controller) return;
    whenQuiet(() => registration.waiting?.postMessage('take-over'));
  };
  registration.addEventListener('updatefound', () => {
    registration.installing?.addEventListener('statechange', offer);
  });
  offer();

  // An installed app can stay open for weeks, and the browser itself only looks when a page is loaded.
  let checked = performance.now();
  const check = (): void => {
    if (document.visibilityState !== 'visible' || performance.now() - checked < CHECK_MS) return;
    checked = performance.now();
    registration.update().catch(() => { /* offline */ });
  };
  setInterval(check, CHECK_MS);
  document.addEventListener('visibilitychange', check);
}

function isQuiet(): boolean {
  if (topLayerId() !== 0 || hasToast() || isDragging() || getSelection().size > 0 || isTyping(document.activeElement)) return false;
  return ![...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')].some((f) => isTyping(f) && f.value !== '');
}

const ACTIVITY = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchmove'] as const;
let waiting: (() => void) | null = null;

/** Runs once: when the app is put away, or after a while without any touch or key. The latest call counts. */
function whenQuiet(run: () => void): void {
  if (waiting) {
    waiting = run;
    return;
  }
  waiting = run;
  let timer: ReturnType<typeof setTimeout>;
  const passive = { capture: true, passive: true };
  const attempt = (): void => {
    if (!isQuiet()) return restart();
    clearTimeout(timer);
    for (const type of ACTIVITY) window.removeEventListener(type, restart, true);
    document.removeEventListener('visibilitychange', onHide);
    const work = waiting;
    waiting = null;
    work?.();
  };
  const restart = (): void => {
    clearTimeout(timer);
    timer = setTimeout(attempt, IDLE_MS);
  };
  const onHide = (): void => {
    if (document.visibilityState === 'hidden') attempt();
  };
  for (const type of ACTIVITY) window.addEventListener(type, restart, passive);
  document.addEventListener('visibilitychange', onHide);
  if (document.visibilityState === 'hidden') attempt();
  else restart();
}
