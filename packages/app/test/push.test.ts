import { expect, test } from 'vitest';
import { messageOf, taskAddress } from '../src/pwa/push-message.ts';

test('the same alert twice is one message; another time of the task is a second', () => {
  const alert = { type: 'alert', taskId: 't1', title: 'Call Sam', body: 'Today 9:00', at: 1_773_237_600_000 };
  const { title, options } = messageOf(alert);
  expect(title).toBe('Call Sam');
  expect(options).toMatchObject({ body: 'Today 9:00', tag: 't1@1773237600000', renotify: false, timestamp: alert.at, data: { taskId: 't1' } });
  expect(messageOf(alert).options.tag).toBe(options.tag);
  expect(messageOf({ ...alert, at: alert.at + 60_000 }).options.tag).not.toBe(options.tag);
});

test('there is something to show for every push', () => {
  for (const payload of [null, undefined, 5, 'text', {}, { type: 'alert' }, { type: 'alert', taskId: 7, title: 3 }, { type: 'later', body: 'x' }]) {
    const { title, options } = messageOf(payload);
    expect(title).not.toBe('');
    expect(options.body).not.toBe('');
    expect(options.data.taskId).toBeNull();
  }
  expect(messageOf({ type: 'test', title: 'Todoer', body: 'Works' })).toMatchObject({ title: 'Todoer', options: { body: 'Works', tag: 'test', renotify: true } });
  // Without a time that can be read, the browser takes the present.
  expect(messageOf({ type: 'alert', taskId: 't1', title: 'A', body: 'B' }).options).not.toHaveProperty('timestamp');
});

test('addresses of tasks', () => {
  expect(taskAddress('a/b c')).toBe('/#/task/a%2Fb%20c');
  expect(taskAddress(null)).toBe('/');
});
