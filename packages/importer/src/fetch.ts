/** Reads a Todoist account. Only two read endpoints are used and no `commands` are ever sent. */
import type { TodoistItem, TodoistSync } from '../../core/src/todoist-import.ts';

const API = 'https://api.todoist.com/api/v1';
const RESOURCES = ['projects', 'sections', 'items', 'reminders', 'reminders_location', 'notes', 'project_notes', 'view_options', 'user'];
const DAY_MS = 86_400_000;
/** The API allows up to 3 months per request; 85 days is always inside that. */
const WINDOW_DAYS = 85;
const PAGE_SIZE = 200;
const MAX_TRIES = 5;
/** Todoist launched in 2007, so this covers everything when the join date is unknown. */
const EARLIEST = Date.UTC(2007, 0, 1);

export interface FetchOptions {
  token: string;
  nowMs: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export interface TodoistData {
  sync: TodoistSync;
  completed: TodoistItem[];
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const stamp = (ms: number): string => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');

export async function fetchTodoist(options: FetchOptions): Promise<TodoistData> {
  const sync = await fetchSync(options);
  const joined = Date.parse(sync.user?.joined_at ?? '');
  const from = Number.isNaN(joined) ? EARLIEST : joined - DAY_MS;
  return { sync, completed: await fetchCompleted(options, from) };
}

async function fetchSync(options: FetchOptions): Promise<TodoistSync> {
  const body = new URLSearchParams({ sync_token: '*', resource_types: JSON.stringify(RESOURCES) });
  const raw = await request(options, '/sync', { method: 'POST', body });
  const list = (key: string): never[] => {
    const value = raw[key];
    if (value === undefined && !['projects', 'sections', 'items'].includes(key)) return [];
    if (!Array.isArray(value)) throw new Error(`Todoist /sync: "${key}" is missing from the response`);
    return value as never[];
  };
  // The user object also holds the API token and email address, so copy only what is needed.
  const user = raw.user as TodoistSync['user'];
  return {
    projects: list('projects'),
    sections: list('sections'),
    items: list('items'),
    reminders: uniqueById([...list('reminders'), ...list('reminders_location')]),
    notes: list('notes'),
    project_notes: list('project_notes'),
    view_options: list('view_options'),
    user: { joined_at: user?.joined_at, tz_info: { timezone: user?.tz_info?.timezone } },
  };
}

function uniqueById<T extends { id: string }>(items: T[]): T[] {
  return [...new Map(items.map((item) => [item.id, item])).values()];
}

async function fetchCompleted(options: FetchOptions, fromMs: number): Promise<TodoistItem[]> {
  const found: TodoistItem[] = [];
  // A day of slack in case this computer's clock is behind the server's.
  const end = options.nowMs + DAY_MS;
  for (let since = fromMs; since < end; since += WINDOW_DAYS * DAY_MS) {
    const until = Math.min(since + WINDOW_DAYS * DAY_MS, end);
    let cursor: string | null = null;
    const seen = new Set<string>();
    do {
      const query = new URLSearchParams({ since: stamp(since), until: stamp(until), limit: String(PAGE_SIZE) });
      if (cursor) query.set('cursor', cursor);
      const page = await request(options, '/tasks/completed/by_completion_date', { method: 'GET' }, query);
      if (!Array.isArray(page.items)) throw new Error('Todoist completed tasks: "items" is missing from the response');
      found.push(...(page.items as TodoistItem[]));
      cursor = typeof page.next_cursor === 'string' && page.next_cursor ? page.next_cursor : null;
      if (cursor && seen.has(cursor)) throw new Error('Todoist completed tasks: the same page was returned twice');
      if (cursor) seen.add(cursor);
    } while (cursor);
  }
  return found;
}

async function request(
  options: FetchOptions,
  path: string,
  init: { method: string; body?: URLSearchParams },
  query?: URLSearchParams,
): Promise<Record<string, unknown>> {
  const doFetch = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? pause;
  for (let attempt = 1; ; attempt++) {
    const backoff = 1000 * 2 ** attempt;
    let response: Response;
    try {
      response = await doFetch(`${API}${path}${query ? `?${query}` : ''}`, {
        ...init,
        headers: { Authorization: `Bearer ${options.token}` },
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      if (attempt >= MAX_TRIES) throw new Error(`Todoist ${path}: no connection after ${attempt} tries`);
      await sleep(backoff);
      continue;
    }
    if (response.ok) {
      try {
        return (await response.json()) as Record<string, unknown>;
      } catch {
        // The parser's own message quotes the response, so it is not passed on.
        throw new Error(`Todoist ${path}: the response was cut off or not JSON`);
      }
    }
    const retryable = response.status === 429 || response.status >= 500;
    // The response body is left out of the message because it may repeat account data.
    if (!retryable || attempt >= MAX_TRIES) {
      const hint = response.status === 401 ? ' (the API key was not accepted)' : '';
      throw new Error(`Todoist ${path}: HTTP ${response.status}${hint}`);
    }
    const wait = Number(response.headers.get('retry-after')) * 1000;
    await sleep(wait > 0 ? wait : backoff);
  }
}
