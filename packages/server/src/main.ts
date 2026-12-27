/**
 * Runs the server on its own: node packages/server/src/main.ts
 *   TODOER_DB               database file, default data/todoer.sqlite in the current folder
 *   TODOER_HOST             default 127.0.0.1; any other address needs TODOER_TOKEN
 *   TODOER_PORT             default 8420
 *   TODOER_TOKEN            secret that clients sign in with, at least 16 characters on a public address
 *   TODOER_STATIC_DIR       folder with the built app, default packages/app/dist
 *   TODOER_ALLOWED_ORIGINS  comma-separated, e.g. https://todo.example.com
 *   TODOER_TRUST_PROXY      1 when exactly one reverse proxy is in front and nothing else can reach the server
 * To put back a backup: node packages/server/src/restore.ts
 */
import { fileURLToPath } from 'node:url';
import { createServer } from './server.ts';

const env = (name: string): string | undefined => process.env[`TODOER_${name}`]?.trim() || undefined;
function flag(name: string): boolean {
  const value = env(name) ?? '0';
  if (value !== '0' && value !== '1') throw new Error(`TODOER_${name} must be 0 or 1`);
  return value === '1';
}

// The files hold all tasks; without this, every user of a Linux computer could read them.
process.umask(0o077);
try {
  const port = Number(env('PORT') ?? 8420);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('TODOER_PORT is not a port number');
  const server = await createServer({
    dbPath: env('DB') ?? 'data/todoer.sqlite',
    host: env('HOST') ?? '127.0.0.1',
    port,
    token: env('TOKEN'),
    staticDir: env('STATIC_DIR') ?? fileURLToPath(new URL('../../app/dist', import.meta.url)),
    push: true,
    trustProxy: flag('TRUST_PROXY'),
    allowedOrigins: env('ALLOWED_ORIGINS')?.split(',').map((o) => o.trim()).filter(Boolean),
  });
  console.log(`Todoer is running at ${server.url}`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void server.close());
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
