/** What the server pushes, and what the phone shows for it. Pure, and part of the service worker. */

export interface Message {
  title: string;
  options: {
    body: string;
    tag: string;
    /** Buzzes again although a message with the same tag is still there. */
    renotify: boolean;
    timestamp?: number;
    icon: string;
    badge: string;
    data: { taskId: string | null };
  };
}

const LOOK = { icon: '/icon-192.png', badge: '/badge-96.png' };
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Never null: the browser wants something shown for every push, whatever was in it. */
export function messageOf(payload: unknown): Message {
  const { type, taskId, title, body, at } = (payload ?? {}) as Record<string, unknown>;
  if (type === 'alert' && typeof taskId === 'string') {
    const when = typeof at === 'number' ? at : Date.parse(text(at));
    return {
      title: text(title) || 'Todoer',
      // The same alert sent twice takes the place of the first and stays quiet.
      options: {
        ...LOOK, body: text(body), tag: `${taskId}@${String(at)}`, renotify: false, data: { taskId },
        ...(Number.isNaN(when) ? {} : { timestamp: when }),
      },
    };
  }
  return {
    title: text(title) || 'Todoer',
    options: { ...LOOK, body: text(body) || (type === 'test' ? 'Alerts work on this device.' : 'Something is due.'), tag: text(type) || 'todoer', renotify: true, data: { taskId: null } },
  };
}

export const taskAddress = (taskId: string | null): string => (taskId === null ? '/' : `/#/task/${encodeURIComponent(taskId)}`);
