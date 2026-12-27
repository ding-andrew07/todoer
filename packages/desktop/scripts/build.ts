/**
 * node scripts/build.ts            builds everything the desktop app needs into dist/
 * node scripts/build.ts --package  also puts it together with Electron in release/, ready to run without Node
 * node scripts/build.ts --install  also installs that for this Windows user, in %LOCALAPPDATA%\Programs\Todoer (quit the app first)
 */
import { cpSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit';
import { build } from 'vite';
import { icoFile } from '../src/icon.ts';
import { iconPng } from './png.ts';

const root = join(import.meta.dirname, '..');
const outArg = process.argv.indexOf('--out');
const dist = outArg > 0 ? process.argv[outArg + 1]! : join(root, 'dist');
rmSync(dist, { recursive: true, force: true });

const app = join(root, '../app');
await build({ root: app, configFile: join(app, 'vite.config.ts'), logLevel: 'warn', build: { outDir: join(dist, 'app'), emptyOutDir: true } });
for (const name of ['main', 'preload']) {
  await build({
    root, configFile: false, logLevel: 'warn',
    // The app's own packages are bundled, so the result needs no node_modules.
    ssr: { noExternal: true, external: ['electron'] },
    build: {
      ssr: join(root, `src/${name}.ts`), outDir: dist, emptyOutDir: false, target: 'node24', minify: false,
      // A sandboxed preload script cannot be an ES module.
      rollupOptions: { output: name === 'main' ? { format: 'es', entryFileNames: 'main.mjs' } : { format: 'cjs', entryFileNames: 'preload.cjs' } },
    },
  });
}
copyFileSync(join(root, '../../docs/markdown-format.md'), join(dist, 'markdown-format.md'));

const install = process.argv.includes('--install');
if (install && process.platform !== 'win32') throw new Error('Installing is only set up for Windows');
if (install || process.argv.includes('--package')) {
  // Outside of Electron, its package is the path of the program, and downloads it if it is not there yet.
  const electron = dirname(createRequire(import.meta.url)('electron') as string);
  const target = join(root, 'release', 'Todoer');
  rmSync(target, { recursive: true, force: true });
  mkdirSync(dirname(target), { recursive: true });
  const [from, to] = process.platform === 'win32' ? ['electron.exe', 'Todoer.exe'] : ['electron', 'todoer'];
  if (!existsSync(join(electron, from))) throw new Error('Packaging is only set up for Windows and Linux');
  cpSync(electron, target, { recursive: true, filter: (path) => path !== join(electron, from) });
  rmSync(join(target, 'resources', 'default_app.asar'), { force: true });
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
  if (process.platform === 'win32') writeFileSync(join(target, to), branded(join(electron, from), version));
  else copyFileSync(join(electron, from), join(target, to));
  const files = join(target, 'resources', 'app');
  cpSync(dist, join(files, 'dist'), { recursive: true });
  writeFileSync(join(files, 'package.json'), JSON.stringify({ name: 'todoer', productName: 'Todoer', version, type: 'module', main: 'dist/main.mjs' }));
  // For the installer (electron-builder.json).
  if (process.platform === 'win32') writeFileSync(join(root, 'release', 'icon.ico'), icoFile((size) => iconPng(size, 'rounded')));
  console.log(`Ready: ${join(target, to)}`);

  if (install) {
    const installed = join(process.env.LOCALAPPDATA!, 'Programs', 'Todoer');
    const [fresh, old] = [`${installed}.new`, `${installed}.old`];
    // Copied next to it first, so a failed copy leaves the installed app as it was.
    rmSync(fresh, { recursive: true, force: true });
    rmSync(old, { recursive: true, force: true });
    cpSync(target, fresh, { recursive: true });
    // Belongs to the installer, and Windows still lists it.
    const uninstaller = 'Uninstall Todoer.exe';
    if (existsSync(join(installed, uninstaller))) copyFileSync(join(installed, uninstaller), join(fresh, uninstaller));
    if (existsSync(installed)) await whenFree(() => renameSync(installed, old));
    await whenFree(() => renameSync(fresh, installed));
    rmSync(old, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    console.log(`Installed: ${join(installed, to)}`);
  }
}

/** Virus scanners hold on to new files for a moment, so a refused change is tried again for 10 seconds. */
async function whenFree(change: () => void): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      return change();
    } catch (error) {
      if (tries === 20) throw error;
      await new Promise((done) => setTimeout(done, 500));
    }
  }
}

/** Electron's program file with our icon and name, as File Explorer, the taskbar and the Task Manager show them. */
function branded(file: string, version: string): Buffer {
  const exe = NtExecutable.from(readFileSync(file), { ignoreCert: true });
  const resources = NtExecutableResource.from(exe);
  const icons = Data.IconFile.from(icoFile((size) => iconPng(size, 'rounded'))).icons.map((i) => i.data);
  for (const group of Resource.IconGroupEntry.fromEntries(resources.entries)) {
    Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, icons);
  }
  const [info] = Resource.VersionInfo.fromEntries(resources.entries);
  if (!info) throw new Error('Electron has no version details to replace');
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number);
  info.setFileVersion(major, minor, patch);
  info.setProductVersion(major, minor, patch);
  for (const language of info.getAllLanguagesForStringValues()) {
    info.setStringValues(language, {
      FileDescription: 'Todoer', ProductName: 'Todoer', InternalName: 'Todoer', OriginalFilename: 'Todoer.exe', CompanyName: '', LegalCopyright: '',
    });
  }
  info.outputToResourceEntries(resources.entries);
  resources.outputResource(exe);
  return Buffer.from(exe.generate());
}
