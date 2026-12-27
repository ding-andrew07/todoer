/**
 * The desktop app for working on it: changes to the screens show at once, next to the installed app.
 * It has its own data in %APPDATA%\Todoer Dev, copied from the installed app at the first start.
 *
 * node scripts/dev.ts            starts it
 * node scripts/dev.ts --fresh    copies the installed app's tasks again first; changes made in the dev version are lost
 * Other arguments go to Electron. TODOER_DEV_DATA picks another data folder.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { createServer } from 'vite';

const root = join(import.meta.dirname, '..');
const appData = process.env.APPDATA;
if (!appData) throw new Error('Only set up for Windows');
const data = process.env.TODOER_DEV_DATA ?? join(appData, 'Todoer Dev');
const PAGE_PORT = 5199;
const API_PORT = 4599;

const args = process.argv.slice(2);
const database = join(data, 'todoer.sqlite');
const installed = join(appData, 'Todoer', 'todoer.sqlite');
if (args.includes('--fresh')) rmSync(data, { recursive: true, force: true });
if (!existsSync(database)) {
  mkdirSync(data, { recursive: true });
  // The page passes its calls on to this port, so it has to be known.
  writeFileSync(join(data, 'desktop.json'), JSON.stringify({ port: API_PORT }));
  if (existsSync(installed)) {
    // Works while the installed app is open, and only reads from it.
    const source = new DatabaseSync(installed, { readOnly: true });
    await backup(source, database);
    source.close();
  }
}

const out = join(root, 'out', 'dev');
execFileSync(process.execPath, [join(root, 'scripts/build.ts'), '--out', out], { stdio: 'inherit' });

process.env.PORT = String(PAGE_PORT);
process.env.TODOER_API = `http://127.0.0.1:${API_PORT}`;
const vite = await createServer({ configFile: join(root, '../app/vite.config.ts') });
await vite.listen();

const env: NodeJS.ProcessEnv = { ...process.env, TODOER_DEV_URL: `http://127.0.0.1:${PAGE_PORT}/` };
delete env.ELECTRON_RUN_AS_NODE;
const electron = createRequire(import.meta.url)('electron') as unknown as string;
const child = spawn(electron, [join(out, 'main.mjs'), `--user-data-dir=${data}`, ...args.filter((a) => a !== '--fresh')], { env, stdio: 'inherit' });
child.on('exit', async (code) => {
  await vite.close();
  process.exit(code ?? 1);
});
