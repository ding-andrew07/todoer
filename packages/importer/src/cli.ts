/** One-time Todoist import. Usage: node packages/importer/src/cli.ts check | export [file] | load <database> */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import type { Now } from '../../core/src/dates.ts';
import { ClockSource } from '../../core/src/store.ts';
import { mapTodoist, type ImportReport } from '../../core/src/todoist-import.ts';
import { createServer } from '../../server/src/index.ts';
import { fetchTodoist } from './fetch.ts';

const USAGE = 'Usage: node packages/importer/src/cli.ts check | export [file] | load <database>';
const DEFAULT_FILE = 'data/todoist-import.json';

export interface CliDeps {
  root: string;
  /** Folder that a relative export path is resolved from. */
  cwd: string;
  nowMs: () => number;
  print: (line: string) => void;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export function localNow(ms: number): Now {
  const d = new Date(ms);
  const two = (n: number): string => String(n).padStart(2, '0');
  return {
    date: `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`,
    time: `${two(d.getHours())}:${two(d.getMinutes())}`,
  };
}

/** Counts only: this output may end up in logs, so it never holds task text. */
export function formatReport(report: ImportReport): string[] {
  const lines: string[] = [];
  for (const [name, c] of Object.entries(report.counts)) {
    lines.push(`${name}: ${c.source} in Todoist, ${c.imported} imported`);
    for (const [reason, n] of Object.entries(c.skipped)) lines.push(`  skipped ${n}: ${reason}`);
  }
  lines.push(`overdue tasks kept as reminders: ${report.keptAsReminders}`);
  if (report.warnings.length) lines.push('Warnings:');
  for (const w of report.warnings) lines.push(`  ${w.count}: ${w.message}`);
  return lines;
}

async function readToken(root: string): Promise<string> {
  let text: string;
  try {
    text = await readFile(resolve(root, '.env'), 'utf8');
  } catch {
    throw new Error('No .env file in the repo root');
  }
  const token = parseEnv(text.replace(/^\uFEFF/, '')).TODOIST_API_KEY?.trim();
  if (!token) throw new Error('TODOIST_API_KEY is not set in .env');
  return token;
}

/** Returns the process exit code. */
export async function run(args: string[], deps: CliDeps): Promise<number> {
  const [command, file, ...extra] = args;
  if (extra.length || !(command === 'export' || (command === 'check' && !file) || (command === 'load' && file))) {
    deps.print(USAGE);
    return 1;
  }
  const database = command === 'load' ? resolve(deps.cwd, file!) : null;
  // SQLite keeps this file next to a database only while it is open, or after a crash.
  if (database && existsSync(`${database}-wal`)) {
    deps.print('Todoer is using this database. Quit it from its tray icon first. After a crash, start it once and quit it.');
    return 1;
  }
  try {
    const token = await readToken(deps.root);
    const nowMs = deps.nowMs();
    const { sync, completed } = await fetchTodoist({ token, nowMs, fetchImpl: deps.fetchImpl, sleep: deps.sleep });
    const { patches, report } = mapTodoist(sync, completed, {
      // Seconds instead of milliseconds: these clocks sort before every change made in Todoer, so importing
      // again never undoes one, but after those of an earlier import, so newer Todoist data still arrives.
      clock: new ClockSource('todoist-import', () => deps.nowMs() / 1000),
      now: localNow(nowMs),
      skipProjects: ['Clone Lab'],
    });
    formatReport(report).forEach(deps.print);
    if (command === 'export') {
      const target = file ? resolve(deps.cwd, file) : resolve(deps.root, DEFAULT_FILE);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, JSON.stringify(patches));
      deps.print(`Wrote ${patches.length} patches to ${target}`);
    }
    if (database) {
      const server = await createServer({ dbPath: database, host: '127.0.0.1', port: 0 });
      try {
        server.sync({ deviceId: 'todoist-import', cursor: 0, patches });
      } finally {
        await server.close();
      }
      deps.print(`Loaded ${patches.length} patches into ${database}`);
    }
    return 0;
  } catch (error) {
    deps.print(`Import failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await run(process.argv.slice(2), {
    root: resolve(import.meta.dirname, '../../..'),
    cwd: process.cwd(),
    nowMs: Date.now,
    print: (line) => console.log(line),
  });
}
