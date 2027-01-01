import { test as base, expect } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';
import { applyPatches, ClockSource, emptyState, execute, localizer, pinPatches } from '@todoer/core';
import type { Command, State } from '@todoer/core';
import { createServer } from '../../../server/src/index.ts';
import type { ServerOptions, TodoerServer } from '../../../server/src/index.ts';
import { sampleSeed, TEST_ISO, TEST_NOW } from './seed.ts';
import type { Seed } from './seed.ts';

export { expect };
export { emptySeed, sampleSeed, SeedBuilder, seedOf, TEST_ISO, TEST_NOW } from './seed.ts';

/** As in playwright.config.ts. */
const ZONE = 'America/New_York';

/** The real server on a free port, with its data in memory and the app built by global-setup.ts. */
export class TestServer {
  readonly url: string;
  private readonly server: TodoerServer;
  private readonly clock = new ClockSource('elsewhere', () => Date.parse(TEST_ISO));

  private constructor(server: TodoerServer) {
    this.server = server;
    this.url = server.url;
  }

  static async start(seed: Seed | null = sampleSeed(), token?: string, options: Partial<ServerOptions> = {}): Promise<TestServer> {
    const staticDir = process.env.TODOER_E2E_DIST;
    if (!staticDir) throw new Error('Run through playwright.config.ts, which builds the app first');
    const server = await createServer({ dbPath: ':memory:', host: '127.0.0.1', port: 0, staticDir, token, ...options });
    if (seed) server.sync({ deviceId: 'seed', cursor: 0, patches: seed.patches });
    return new TestServer(server);
  }

  /** What the server holds now, with local times, for checking that a change was synced. */
  state(): State {
    let state = emptyState();
    for (let cursor = 0, more = true; more;) {
      const reply = this.server.sync({ deviceId: 'check', cursor, patches: [] });
      state = applyPatches(state, reply.patches);
      ({ cursor, more } = reply);
    }
    return localizer()(state, ZONE);
  }

  /** Changes something as another device would; open pages get it at once. */
  run(command: Command): void {
    const state = this.state();
    const ids = `other-${this.clock.next().replaceAll(/\D/g, '').slice(-9)}`;
    let n = 0;
    const { patches } = execute(state, command, {
      now: TEST_NOW, nowIso: TEST_ISO, clock: this.clock, newId: () => `${ids}-${++n}`, timeZone: ZONE,
    });
    if (patches.length === 0) throw new Error(`Command did nothing: ${JSON.stringify(command)}`);
    this.server.sync({ deviceId: 'elsewhere', cursor: 0, patches: pinPatches(patches, ZONE) });
  }

  private closed: Promise<void> | undefined;

  /** Also for tests that go on without a server. */
  close(): Promise<void> {
    return (this.closed ??= this.server.close());
  }
}

/** Opens the app at a hash such as "#/project/work" and waits until the data is there. */
export async function openApp(page: Page, server: Pick<TestServer, 'url'>, hash = '#/home'): Promise<void> {
  await freezeTime(page);
  await page.goto(`${server.url}/${hash}`);
  await expect(page.getByRole('main')).toBeVisible();
}

/** Dates are read from the test clock; timers still run normally. */
export async function freezeTime(target: Page | BrowserContext, iso: string = TEST_ISO): Promise<void> {
  await target.clock.setFixedTime(new Date(iso));
}

interface Options {
  /** Data on the server before the app opens. Change with test.use({ seed: ... }); null for a brand new server. */
  seed: Seed | null;
  serverOptions: Partial<ServerOptions>;
}

interface Fixtures {
  server: TestServer;
  /** Opens the app: await open('#/project/work'). */
  open: (hash?: string) => Promise<void>;
  /** Fails the test when the page logs an error, throws, or contacts another site. */
  cleanPage: void;
}

export const test = base.extend<Options & Fixtures>({
  seed: [sampleSeed(), { option: true }],
  serverOptions: [{}, { option: true }],
  // Its requests cannot be intercepted, and it is slow to have in every test. pwa.e2e.ts turns it on.
  serviceWorkers: 'block',

  server: async ({ seed, serverOptions }, use) => {
    const server = await TestServer.start(seed, undefined, serverOptions);
    await use(server);
    await server.close();
  },

  open: async ({ page, server }, use) => {
    await use((hash) => openApp(page, server, hash));
  },

  cleanPage: [async ({ page, server }, use) => {
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(String(error)));
    page.on('console', (message) => {
      // Failed requests are part of offline tests.
      if (message.type() === 'error' && !/Failed to load resource|ERR_/.test(message.text())) problems.push(message.text());
    });
    page.on('request', (request) => {
      const { protocol, origin } = new URL(request.url());
      if (/^(http|ws)/.test(protocol) && origin !== server.url) problems.push(`Request to ${origin}`);
    });
    await use();
    expect(problems).toEqual([]);
  }, { auto: true }],
});
