/** Turning alerts on and off for this device. The server sends them; service-worker.ts shows them. */
import { getSettings, updateSettings } from '../data/settings.ts';
import { deviceName } from './device-name.ts';
import { hasServiceWorker } from './updates.ts';

/** What this browser can do, before asking it for anything. */
export type AlertSupport = 'desktop' | 'insecure' | 'unsupported' | 'blocked' | 'possible';

export function alertSupport(): AlertSupport {
  if ('todoerDesktop' in globalThis) return 'desktop';
  if (!window.isSecureContext) return 'insecure';
  if (!hasServiceWorker() || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  return Notification.permission === 'denied' ? 'blocked' : 'possible';
}

export type AlertProblem =
  | 'blocked' | 'dismissed' | 'no-worker' | 'push-service' | 'no-push' | 'offline' | 'signed-out' | 'too-many' | 'refused' | 'unknown-device';

export class AlertError extends Error {
  readonly problem: AlertProblem;
  constructor(problem: AlertProblem) {
    super(problem);
    this.problem = problem;
  }
}

async function call(path: string, body?: object): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(`/api/push/${path}`, {
      ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new AlertError('offline');
  }
  const answer = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (response.ok) return answer;
  switch (answer.error) {
    case 'not_found': throw new AlertError('no-push');
    case 'unauthorized': throw new AlertError('signed-out');
    case 'too_many_devices': throw new AlertError('too-many');
    case 'unknown_device': throw new AlertError('unknown-device');
    case 'push_failed': case 'unknown_push_service': throw new AlertError('push-service');
  }
  // Without a word from our server: a proxy in front of one that is stopped.
  throw new AlertError(response.status >= 502 && response.status <= 504 ? 'offline' : 'refused');
}

const timeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The worker once it runs. It never does when its file could not be loaded, so do not wait for ever. */
async function worker(): Promise<ServiceWorkerRegistration> {
  const late = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new AlertError('no-worker')), 15_000);
  });
  return Promise.race([navigator.serviceWorker.ready, late]);
}

const sameKey = (a: ArrayBuffer | null, b: Uint8Array): boolean =>
  a !== null && a.byteLength === b.length && new Uint8Array(a).every((byte, i) => byte === b[i]);

function bytes(base64url: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64url.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
}

/** Makes sure the browser and the server agree on where alerts for this device go. */
async function subscribe(): Promise<void> {
  const { pushManager } = await worker();
  const key = bytes(String((await call('key')).publicKey));
  let subscription = await pushManager.getSubscription();
  if (subscription && !sameKey(subscription.options.applicationServerKey, key)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  try {
    subscription ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  } catch (error) {
    throw new AlertError((error as Error).name === 'NotAllowedError' ? 'blocked' : 'push-service');
  }
  const { endpoint, keys } = subscription.toJSON();
  await call('subscribe', { subscription: { endpoint, keys }, timeZone: timeZone(), name: await deviceName() });
  sentZone = timeZone();
}

let sentZone: string | null = null;

/** Asks the person if needed, so call it from a press. Throws AlertError. */
export async function turnOnAlerts(): Promise<void> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new AlertError(permission === 'denied' ? 'blocked' : 'dismissed');
  await subscribe();
  updateSettings({ alerts: true });
}

/** Also works offline: the push service then tells the server that this device is gone. */
export async function turnOffAlerts(): Promise<void> {
  updateSettings({ alerts: false });
  if (!hasServiceWorker()) return;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager?.getSubscription();
  if (!subscription) return;
  await call('unsubscribe', { endpoint: subscription.endpoint }).catch(() => { /* see above */ });
  await subscription.unsubscribe();
}

/** Before signing out, while the server still listens to this device. If that then fails, `keepAlertsGoing` puts it back. */
export async function stopServerAlerts(): Promise<void> {
  if (!hasServiceWorker()) return;
  const subscription = await (await navigator.serviceWorker.getRegistration())?.pushManager?.getSubscription();
  if (subscription) await call('unsubscribe', { endpoint: subscription.endpoint });
  sentZone = null;
}

/** After signing out: alerts tell what the tasks are. */
export async function forgetAlerts(): Promise<void> {
  if (!hasServiceWorker()) return;
  const registration = await navigator.serviceWorker.getRegistration();
  for (const shown of (await registration?.getNotifications()) ?? []) shown.close();
  await (await registration?.pushManager?.getSubscription())?.unsubscribe();
}

/** Has the server send a message to this device only. */
export async function sendTestAlert(): Promise<void> {
  const test = async (): Promise<unknown> => {
    const subscription = await (await worker()).pushManager.getSubscription();
    if (!subscription) throw new AlertError('unknown-device');
    return call('test', { endpoint: subscription.endpoint });
  };
  try {
    await test();
  } catch (error) {
    if (!(error instanceof AlertError) || error.problem !== 'unknown-device') throw error;
    // The server forgot this device, as after a backup was put back.
    await subscribe();
    await test();
  }
}

function refresh(): void {
  if (!getSettings().alerts || alertSupport() !== 'possible' || Notification.permission !== 'granted') return;
  if (document.visibilityState !== 'visible' || sentZone === timeZone()) return;
  // Tried again the next time the app is opened; the settings page tells what is wrong.
  subscribe().catch(() => {});
}

/** After signing in: a server with a new password has forgotten every device. */
export function resumeAlerts(): void {
  sentZone = null;
  refresh();
}

/** Tells the server again at every start and in every new time zone: subscriptions can change by themselves. */
export function keepAlertsGoing(): void {
  refresh();
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('online', refresh);
}
