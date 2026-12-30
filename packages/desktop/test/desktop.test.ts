import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { ClockSource, emptyState, execute } from '@todoer/core';
import type { Alert, Command, Due, State } from '@todoer/core';
import { createServer } from '@todoer/server';
import { alertTime, startAlerts } from '../src/alerts.ts';
import type { DueAlert } from '../src/alerts.ts';
import { ICO_SIZES, icoFile, iconPixels } from '../src/icon.ts';
import { seal, unseal } from '../src/secret.ts';
import type { Vault } from '../src/secret.ts';
import { SettingsFile } from '../src/settings.ts';
import { DEFAULT_SIZE, fitWindow } from '../src/window-bounds.ts';
import { NOW, onCleanup, tempFolder } from './helpers.ts';

const MINUTE = 60_000;
const at = (time: string, day = '2026-03-11'): number => new Date(`${day}T${time}:00`).getTime();
const due = (date: string, recurring = false): Due => ({ date, string: recurring ? 'every day at 11am' : date, recurring });
const before = (minutesBefore: number): Alert => ({ id: `r${minutesBefore}`, type: 'relative', minutesBefore });
const fixed = (when: string): Alert => ({ id: `a${when}`, type: 'absolute', at: when });

test('alert times', () => {
  expect(alertTime(before(30), { due: due('2026-03-11T11:00'), deadline: null })).toBe(at('10:30'));
  expect(alertTime(before(1440), { due: due('2026-03-12'), deadline: null })).toBe(at('09:00'));
  expect(alertTime(before(30), { due: null, deadline: null })).toBeNull();
  expect(alertTime(fixed('2026-03-11T09:15'), { due: null, deadline: null })).toBe(at('09:15'));
});

describe('alerts', () => {
  async function start(file = join(tempFolder(), 'alerts.json'), from = at('10:00')) {
    const clock = { ms: from };
    const nowMs = (): number => clock.ms;
    const server = await createServer({ dbPath: ':memory:', port: 0, host: '127.0.0.1', nowMs });
    onCleanup(() => server.close());
    let state: State = emptyState();
    let n = 0;
    const source = new ClockSource('app', nowMs);
    const run = (...commands: Command[]): void => {
      const result = execute(state, { type: 'batch', commands }, { now: NOW, nowIso: new Date(clock.ms).toISOString(), clock: source, newId: () => `n${++n}` });
      state = result.state;
      if (result.patches.length > 0) server.sync({ deviceId: 'app', cursor: 0, patches: result.patches });
    };
    run({ type: 'project.add', id: 'inbox', name: 'Inbox', isInbox: true });
    const shown: string[] = [];
    const show = (alerts: DueAlert[], late: boolean): void => void shown.push(`${late ? 'late: ' : ''}${alerts.map((a) => a.title).join(', ')}`);
    const open = async () => {
      const alerts = await startAlerts({ server, file, show, nowMs });
      onCleanup(() => alerts.stop());
      return alerts;
    };
    const alerts = await open();
    return { clock, run, shown, alerts, open, file };
  }

  test('are shown at their time, once', async () => {
    const t = await start();
    t.run(
      { type: 'task.add', title: 'Relative', due: due('2026-03-11T11:00'), alerts: [before(30), before(0)] },
      { type: 'task.add', title: 'Fixed', alerts: [fixed('2026-03-11T10:30')] },
      { type: 'task.add', title: 'Twice the same', due: due('2026-03-11T11:00'), alerts: [before(30), fixed('2026-03-11T10:30')] },
      { type: 'task.add', id: 'done', title: 'Done', alerts: [fixed('2026-03-11T10:30')] },
      { type: 'task.complete', id: 'done' },
    );
    t.clock.ms = at('10:30') - 1;
    await t.alerts.check();
    expect(t.shown).toEqual([]);
    t.clock.ms = at('10:30');
    await t.alerts.check();
    await t.alerts.check();
    expect(t.shown).toEqual(['Relative, Fixed, Twice the same']);
    t.clock.ms = at('11:00');
    await t.alerts.check();
    expect(t.shown.slice(1)).toEqual(['Relative']);
  });

  test('one that was already past when it was set is not shown', async () => {
    const t = await start();
    t.run({ type: 'task.add', id: 'a', title: 'A', due: due('2026-03-11T10:15'), alerts: [before(30)] });
    t.clock.ms = at('10:16');
    await t.alerts.check();
    expect(t.shown).toEqual([]);
    // Rescheduled: the new time counts.
    t.run({ type: 'task.update', id: 'a', fields: { due: due('2026-03-11T11:00') } });
    t.clock.ms = at('10:30');
    await t.alerts.check();
    expect(t.shown).toEqual(['A']);
  });

  test('a repeating task alerts for each occurrence, and undoing a completion does not alert again', async () => {
    const t = await start();
    t.run({ type: 'task.add', id: 'a', title: 'A', due: due('2026-03-11T11:00', true), alerts: [before(0)] });
    t.clock.ms = at('11:00');
    await t.alerts.check();
    t.clock.ms = at('11:05');
    t.run({ type: 'task.complete', id: 'a' });
    await t.alerts.check();
    t.run({ type: 'task.update', id: 'a', fields: { due: due('2026-03-11T11:00', true) } });
    await t.alerts.check();
    expect(t.shown).toEqual(['A']);
    t.run({ type: 'task.complete', id: 'a' });
    t.clock.ms = at('11:00', '2026-03-12');
    await t.alerts.check();
    expect(t.shown).toEqual(['A', 'A']);
  });

  test('missed ones are shown once at the next start, shown ones never again', async () => {
    const t = await start();
    t.run(
      { type: 'task.add', title: 'Shown', alerts: [fixed('2026-03-11T10:10')] },
      { type: 'task.add', title: 'Missed', alerts: [fixed('2026-03-11T10:20')] },
    );
    t.clock.ms = at('10:10');
    await t.alerts.check();
    t.alerts.stop();
    t.clock.ms = at('12:00');
    (await t.open()).stop();
    (await t.open()).stop();
    expect(t.shown).toEqual(['Shown', 'late: Missed']);
  });

  test('nothing from before the first start is shown, nor from long ago', async () => {
    const t = await start();
    t.run({ type: 'task.add', title: 'Old', alerts: [fixed('2026-03-11T10:20')] });
    t.alerts.stop();
    t.clock.ms = at('10:20', '2026-05-01');
    (await t.open()).stop();
    expect(t.shown).toEqual([]);
    writeFileSync(t.file, 'damaged');
    t.clock.ms += MINUTE;
    (await t.open()).stop();
    expect(t.shown).toEqual([]);
  });

  test('react to changes by themselves', async () => {
    const folder = tempFolder();
    const server = await createServer({ dbPath: ':memory:', port: 0, host: '127.0.0.1' });
    onCleanup(() => server.close());
    let ahead = 0;
    const nowMs = (): number => Date.now() + ahead;
    const show = vi.fn();
    const alerts = await startAlerts({ server, file: join(folder, 'a.json'), show, nowMs });
    onCleanup(() => alerts.stop());
    const soon = new Date(Date.now() + 2 * MINUTE);
    const local = new Date(soon.getTime() - soon.getTimezoneOffset() * MINUTE).toISOString().slice(0, 16);
    const { patches } = execute(emptyState(), { type: 'task.add', title: 'Soon', projectId: 'p', alerts: [fixed(local)] },
      { now: NOW, nowIso: new Date().toISOString(), clock: new ClockSource('app', Date.now), newId: () => 'x' });
    server.sync({ deviceId: 'app', cursor: 0, patches });
    ahead = 3 * MINUTE;
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(1), { timeout: 2000 });
  });
});

describe('settings', () => {
  test('token and port are made once and kept', () => {
    const path = join(tempFolder(), 'sub', 'desktop.json');
    const { token, port } = new SettingsFile(path).values;
    expect(token.length).toBeGreaterThanOrEqual(43);
    expect(port).toBeGreaterThanOrEqual(20_000);
    new SettingsFile(path).update({ markdownFolder: 'C:\\Tasks' });
    expect(new SettingsFile(path).values).toEqual({ token, port, window: null, markdownFolder: 'C:\\Tasks', server: null });
  });

  test('the server is kept, and its password only opens for its own address', async () => {
    const path = join(tempFolder(), 'desktop.json');
    // Stands in for Electron's: scrambles, and refuses what it did not make.
    const vault: Vault = {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (text) => Buffer.from(`v1${Buffer.from(text).toString('hex')}`),
      decryptStringAsync: async (data) => {
        if (!data.toString().startsWith('v1')) throw new Error('Cannot decrypt');
        return { result: Buffer.from(data.toString().slice(2), 'hex').toString() };
      },
    };
    const address = 'https://todo.example.com';
    const secret = await seal(vault, address, 'pässword one');
    new SettingsFile(path).update({ server: { address, secret } });
    expect(readFileSync(path, 'utf8')).not.toContain('pässword');
    expect(new SettingsFile(path).values.server).toEqual({ address, secret });
    expect(await unseal(vault, address, secret)).toBe('pässword one');
    expect(await unseal(vault, 'https://other.example.com', secret)).toBeNull();
    expect(await unseal(vault, address, 'damaged')).toBeNull();
    await expect(seal({ ...vault, isAsyncEncryptionAvailable: async () => false }, address, 'x')).rejects.toThrow('not saved');
    writeFileSync(path, '{"server": {"address": 5}}');
    expect(new SettingsFile(path).values.server).toBeNull();
  });

  test('a damaged file is set aside', () => {
    const path = join(tempFolder(), 'desktop.json');
    writeFileSync(path, '{"token": ');
    const { token } = new SettingsFile(path).values;
    expect(readFileSync(`${path}.damaged`, 'utf8')).toBe('{"token": ');
    expect(new SettingsFile(path).values.token).toBe(token);
    writeFileSync(path, '{"token": "short", "port": 80, "markdownFolder": 5}');
    const { values } = new SettingsFile(path);
    expect(values.token).not.toBe('short');
    expect(values.port).not.toBe(80);
    expect(values.markdownFolder).toBeNull();
    expect(existsSync(path)).toBe(true);
  });
});

test('the window opens where it was, if that is still on a screen', () => {
  const screens = [{ x: 0, y: 0, width: 1920, height: 1040 }, { x: 1920, y: 0, width: 1280, height: 1000 }];
  const saved = { x: 2000, y: 50, width: 900, height: 700, maximized: false };
  expect(fitWindow(null, screens)).toEqual(DEFAULT_SIZE);
  expect(fitWindow(saved, screens)).toEqual({ x: 2000, y: 50, width: 900, height: 700 });
  expect(fitWindow(saved, screens.slice(0, 1))).toEqual({ width: 900, height: 700 });
  expect(fitWindow({ ...saved, y: -200 }, screens)).toEqual({ width: 900, height: 700 });
  expect(fitWindow({ ...saved, width: 5000 }, screens).width).toBe(1280);
  expect(fitWindow({ ...saved, x: NaN }, screens)).toEqual(DEFAULT_SIZE);
});

test('icon', () => {
  const pixels = iconPixels(32);
  expect([...pixels.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
  // The corner of the tick, in blue, green, red, alpha.
  const tick = (19 * 32 + 14) * 4;
  expect([...pixels.subarray(tick, tick + 4)]).toEqual([0xec, 0xf1, 0xff, 0xff]);
  const ico = icoFile((size) => Buffer.from(`png${size}`));
  const last = 6 + 16 * (ICO_SIZES.length - 1);
  expect([ico.readUInt16LE(4), ico[6], ico[last]]).toEqual([ICO_SIZES.length, 16, 0]);
  expect(ico.subarray(ico.readUInt32LE(last + 12)).toString()).toBe('png256');
});
