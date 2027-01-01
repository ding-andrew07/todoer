/** /api/push/*: which devices get alerts. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AlertSender } from './alert-sender.ts';
import { HttpError, readJson, requireMethod, sendJson } from './http.ts';
import type { Device, PushStore } from './push-store.ts';
import { allowedEndpoint, validTarget } from './webpush.ts';

const BODY_LIMIT = 16 * 1024;
const MAX_DEVICES = 20;

export interface PushParts {
  push: PushStore;
  alerts: AlertSender;
  testOrigins: readonly string[];
  nowMs: () => number;
}

const invalid = (message: string): HttpError => new HttpError(400, 'invalid_request', message);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

export function validZone(timeZone: string): boolean {
  // Intl also takes offsets such as +01:00, which know nothing of daylight saving time.
  if (!/^[A-Za-z][A-Za-z0-9_+/-]{0,63}$/.test(timeZone)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone });
    return true;
  } catch {
    return false;
  }
}

function readDevice(body: unknown, { testOrigins, nowMs }: PushParts): Device {
  if (!isObject(body) || !isObject(body.subscription) || !isObject(body.subscription.keys)) {
    throw invalid('Expected { subscription: { endpoint, keys: { p256dh, auth } }, timeZone, name }');
  }
  const { subscription: { endpoint, keys: { p256dh, auth } }, timeZone, name } = body as
    { subscription: { endpoint: unknown; keys: Record<string, unknown> }; timeZone: unknown; name: unknown };
  if (typeof endpoint !== 'string' || !allowedEndpoint(endpoint, testOrigins)) {
    throw new HttpError(400, 'unknown_push_service', 'The endpoint is not at a push service of Chrome, Firefox, Edge or Safari');
  }
  if (typeof p256dh !== 'string' || typeof auth !== 'string' || !validTarget(p256dh, auth)) throw invalid('Bad subscription keys');
  if (typeof timeZone !== 'string' || !validZone(timeZone)) throw invalid('timeZone must be a name such as Europe/Paris');
  if (typeof name !== 'string' || name.length > 200) throw invalid('name must be a text of at most 200 characters');
  return { endpoint, p256dh, auth, timeZone, name, since: Math.floor(nowMs()) };
}

export async function handlePush(req: IncomingMessage, res: ServerResponse, path: string, parts: PushParts): Promise<void> {
  const { push, alerts } = parts;
  const action = path.slice('/api/push/'.length);
  if (action === 'key') {
    requireMethod(req, 'GET');
    return sendJson(req, res, 200, { publicKey: push.keys.publicKey });
  }
  if (!['subscribe', 'unsubscribe', 'test'].includes(action)) throw new HttpError(404, 'not_found', 'Not found');
  requireMethod(req, 'POST');
  const body = await readJson(req, BODY_LIMIT);

  if (action === 'subscribe') {
    const device = readDevice(body, parts);
    // Devices that are gone leave the list by themselves at the next alert, when their push service says so.
    if (!push.device(device.endpoint) && push.devices().length >= MAX_DEVICES) {
      throw new HttpError(409, 'too_many_devices', `At most ${MAX_DEVICES} devices can get alerts`);
    }
    push.save(device);
    alerts.changed();
    return sendJson(req, res, 200, { ok: true });
  }

  const endpoint = isObject(body) ? body.endpoint : undefined;
  if (typeof endpoint !== 'string') throw invalid('Expected { endpoint }');
  if (action === 'unsubscribe') {
    push.remove(endpoint);
    return sendJson(req, res, 200, { ok: true });
  }

  const unknown = (): HttpError => new HttpError(404, 'unknown_device', 'This device is not subscribed');
  const device = push.device(endpoint);
  if (!device) throw unknown();
  const { status } = await alerts.send(device, { type: 'test', title: 'Todoer', body: 'Alerts work on this device.' });
  if (status === 404 || status === 410) {
    push.remove(endpoint);
    throw unknown();
  }
  if (status < 200 || status >= 300) throw new HttpError(502, 'push_failed', `The push service answered ${status || 'nothing'}`);
  return sendJson(req, res, 200, { ok: true });
}
