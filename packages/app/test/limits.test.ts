/** The fields must stop where the server does: what it refuses would stay on one device. */
import { expect, test } from 'vitest';
import type { Alert, Patch } from '@todoer/core';
import { createServer } from '../../server/src/index.ts';
import { ALERTS_LIMIT, DATE_TEXT_LIMIT, DESCRIPTION_LIMIT, TITLE_LIMIT } from '../src/data/limits.ts';

const alerts = (n: number): Alert[] => Array.from({ length: n }, (_, i) => ({ id: `a${i}`, type: 'relative', minutesBefore: i }));
const due = (n: number) => ({ date: '2026-03-11', string: 'x'.repeat(n), recurring: false });

test('the longest values of the fields are the longest the server takes', async () => {
  const server = await createServer({ dbPath: ':memory:', host: '127.0.0.1', port: 0 });
  const taken = (fields: object): boolean => {
    const patch = { type: 'task', id: 't1', fields, clock: '000001700000000-00000-test' } as Patch;
    try {
      server.sync({ deviceId: 'test', cursor: 0, patches: [patch] });
      return true;
    } catch {
      return false;
    }
  };
  const cases: [number, (n: number) => object][] = [
    [TITLE_LIMIT, (n) => ({ title: 'x'.repeat(n) })],
    [DESCRIPTION_LIMIT, (n) => ({ description: 'x'.repeat(n) })],
    [DATE_TEXT_LIMIT, (n) => ({ due: due(n) })],
    [ALERTS_LIMIT, (n) => ({ alerts: alerts(n) })],
  ];
  expect(cases.map(([limit, fields]) => [taken(fields(limit)), taken(fields(limit + 1))])).toEqual(cases.map(() => [true, false]));
  await server.close();
});
