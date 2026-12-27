/** The desktop app: the local server, a window on it, a tray icon, alerts, the Markdown folder and the link to a remote server. */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, powerMonitor, safeStorage, screen, shell, Tray,
} from 'electron';
import type { IpcMainInvokeEvent, MenuItemConstructorOptions, NativeImage } from 'electron';
import { formatDue } from '@todoer/core';
import { createServer } from '@todoer/server';
import type { TodoerServer } from '@todoer/server';
import { startAlerts } from './alerts.ts';
import type { Alerts, DueAlert } from './alerts.ts';
import { errorCode } from './atomic.ts';
import { CHANNELS } from './desktop-api.ts';
import type { MarkdownStatus, ServerStatus } from './desktop-api.ts';
import { icoFile, iconPixels } from './icon.ts';
import { startMarkdownFolder } from './markdown-folder.ts';
import type { BulkDeleteAnswer, MarkdownFolder } from './markdown-folder.ts';
import { checkRemote, NO_REMOTE_STATUS, RemoteLink } from './remote.ts';
import { parseAddress } from './remote-http.ts';
import { seal, unseal } from './secret.ts';
import { lockDown } from './security.ts';
import { SettingsFile } from './settings.ts';
import { fitWindow, MIN_SIZE } from './window-bounds.ts';

/** Set by scripts/dev.ts: the page comes from there, so changes to it show at once. */
const devUrl = app.isPackaged ? undefined : process.env.TODOER_DEV_URL;
const NAME = devUrl ? 'Todoer Dev' : 'Todoer';
/** Set for tests and portable use; the system is then left untouched. */
const ownDataDir = app.commandLine.hasSwitch('user-data-dir');
app.setName(NAME);
if (!ownDataDir) app.setPath('userData', join(app.getPath('appData'), NAME));
// Windows shows notifications only for a known program: ours once installed, Electron's own while developing.
app.setAppUserModelId(app.isPackaged ? 'todoer.desktop' : process.execPath);

let settings: SettingsFile;
let server: TodoerServer;
let alerts: Alerts;
let tray: Tray;
let window: BrowserWindow | null = null;
let folder: MarkdownFolder | null = null;
let markdown: MarkdownStatus = { folder: null, error: null, problems: [] };
let link: RemoteLink | null = null;
let remote: ServerStatus = { address: null, ...NO_REMOTE_STATUS };
let quitting = false;

/** Given when Windows starts the app: stay in the tray. */
const HIDDEN = '--hidden';

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', (_event, argv) => {
    if (!argv.includes(HIDDEN)) showWindow();
  });
  app.whenReady().then(start).catch((error: unknown) => {
    dialog.showErrorBox(`${NAME} could not start`, error instanceof Error ? error.message : String(error));
    app.exit(1);
  });
} else {
  app.quit();
}

async function start(): Promise<void> {
  const userData = app.getPath('userData');
  settings = new SettingsFile(join(userData, 'desktop.json'));
  server = await openServer(process.env.TODOER_DB ? resolve(process.env.TODOER_DB) : join(userData, 'todoer.sqlite'));
  // Before the window, which may have changes to send: see RemoteLink.start.
  await resumeLink();
  lockDown(new URL(pageUrl()).origin, settings.values.token);
  Menu.setApplicationMenu(Menu.buildFromTemplate(windowMenu()));
  answerWindow();
  tray = new Tray(icon());
  tray.setToolTip(NAME);
  tray.on('click', () => showWindow());
  updateTray();
  if (!process.argv.includes(HIDDEN)) showWindow();

  alerts = await startAlerts({ server, file: join(userData, 'alerts.json'), show: showAlerts });
  powerMonitor.on('resume', () => {
    link?.wake();
    void alerts.check();
  });
  const { markdownFolder } = settings.values;
  if (markdownFolder !== null) await useFolder(markdownFolder);
  if (app.isPackaged && process.platform === 'win32' && !ownDataDir) addToStartMenu();

  app.on('activate', () => showWindow());
  // Stays in the tray, so alerts and the Markdown folder keep working.
  app.on('window-all-closed', () => {});
  app.on('before-quit', (event) => {
    if (quitting) return;
    event.preventDefault();
    void quit();
  });
}

const pageUrl = (): string => devUrl ?? server.url;

async function openServer(dbPath: string): Promise<TodoerServer> {
  const { port, token } = settings.values;
  const options = { dbPath, host: '127.0.0.1', token, staticDir: join(import.meta.dirname, 'app') };
  try {
    return await createServer({ ...options, port });
  } catch (error) {
    if (!['EADDRINUSE', 'EACCES'].includes(errorCode(error))) throw error;
    // Just this once: the data the window keeps belongs to the usual port.
    return createServer({ ...options, port: 0 });
  }
}

async function quit(): Promise<void> {
  rememberWindow();
  quitting = true;
  try {
    alerts?.stop();
    await folder?.stop();
    await link?.stop();
    window?.destroy();
    await server.close();
  } catch (error) {
    console.error(error);
  }
  tray.destroy();
  app.quit();
}

// ---------- Window ----------

function showWindow(): void {
  // A second start can come in before this one is ready.
  if (!server || quitting) return;
  if (!window) window = createWindow();
  else {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }
}

function createWindow(): BrowserWindow {
  const saved = settings.values.window;
  const bounds = fitWindow(saved, screen.getAllDisplays().map((d) => d.workArea));
  const created = new BrowserWindow({
    ...bounds,
    minWidth: MIN_SIZE.width, minHeight: MIN_SIZE.height, show: false, backgroundColor: '#1f1f1f', title: NAME, icon: icon(),
    webPreferences: {
      preload: join(import.meta.dirname, 'preload.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false,
      // Chromium would download dictionaries from another server.
      spellcheck: false,
    },
  });
  created.setMenuBarVisibility(false);
  // With scaling such as 150%, Windows opens it a few pixels larger than asked.
  created.setBounds(bounds);
  if (saved?.maximized) created.maximize();
  created.once('ready-to-show', () => created.show());

  let timer: ReturnType<typeof setTimeout> | undefined;
  const changed = (): void => {
    clearTimeout(timer);
    timer = setTimeout(rememberWindow, 500);
  };
  created.on('resize', changed);
  created.on('move', changed);
  created.on('close', (event) => {
    rememberWindow();
    if (quitting) return;
    event.preventDefault();
    created.hide();
  });
  created.on('closed', () => {
    clearTimeout(timer);
    window = null;
  });
  created.webContents.on('render-process-gone', (_event, { reason }) => {
    if (reason !== 'clean-exit' && !quitting) created.reload();
  });
  if (devUrl) {
    created.on('page-title-updated', (event, title) => {
      event.preventDefault();
      created.setTitle(`${title} Dev`);
    });
  }
  created.loadURL(pageUrl()).catch((error: unknown) => console.error('Could not load the app:', error));
  return created;
}

function rememberWindow(): void {
  if (!window || window.isDestroyed() || window.isMinimized()) return;
  settings.update({ window: { ...window.getNormalBounds(), maximized: window.isMaximized() } });
}

/** Not visible, but its shortcuts work. Few, because the app has shortcuts of its own. */
function windowMenu(): MenuItemConstructorOptions[] {
  return [{
    label: 'View',
    submenu: [
      { role: 'reload', accelerator: 'F5' }, { role: 'togglefullscreen', accelerator: 'F11' }, { role: 'toggleDevTools', accelerator: 'F12' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomIn', accelerator: 'CommandOrControl+=' }, { role: 'zoomOut' },
      { label: 'Quit', accelerator: 'CommandOrControl+Q', click: () => app.quit() },
    ],
  }];
}

// ---------- Tray ----------

function icon(): NativeImage {
  const image = nativeImage.createEmpty();
  for (const scaleFactor of [1, 1.25, 1.5, 2, 3]) {
    const size = Math.round(16 * scaleFactor);
    image.addRepresentation({ scaleFactor, width: size, height: size, buffer: nativeImage.createFromBitmap(iconPixels(size), { width: size, height: size }).toPNG() });
  }
  return image;
}

function updateTray(): void {
  const { folder: path, error, problems } = markdown;
  const inUse: MenuItemConstructorOptions[] = path === null ? [] : [
    { label: 'Open folder', click: () => void shell.openPath(path) },
    ...(error === null ? [] : [{ label: `Not working: ${error}`, enabled: false }]),
    ...(problems.length === 0 ? [] : [{
      label: problems.length === 1 ? '1 edit was not applied...' : `${problems.length} edits were not applied...`,
      click: () => void showProblems(path),
    }]),
    { label: 'Stop using it', click: () => void useFolder(null) },
  ];
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Open ${NAME}`, click: () => showWindow() },
    { type: 'separator' },
    { label: 'Markdown folder', submenu: [{ label: path === null ? 'Choose folder...' : 'Change folder...', click: () => void chooseFolder() }, ...inUse] },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]));
}

async function showProblems(path: string): Promise<void> {
  const list = markdown.problems.slice(0, 15).map((p) => `${p.file}, line ${p.line}: ${p.message}`);
  const more = markdown.problems.length - list.length;
  const { response } = await dialog.showMessageBox({
    type: 'info', title: NAME, message: 'These edits in the Markdown folder were not applied',
    detail: [...list, ...(more > 0 ? [`and ${more} more`] : [])].join('\n\n'), buttons: ['Open folder', 'Close'], defaultId: 1, cancelId: 1,
  });
  if (response === 0) await shell.openPath(path);
}

// ---------- Alerts ----------

/** Notifications that are still visible; without a reference their click handler would be lost. */
const visible = new Set<Notification>();

function notify(title: string, body: string, onClick: () => void): void {
  const notification = new Notification({ title, body, icon: nativeImage.createFromBitmap(iconPixels(64), { width: 64, height: 64 }) });
  const done = (): void => void visible.delete(notification);
  notification.on('click', () => {
    done();
    onClick();
  });
  notification.on('close', done);
  notification.on('failed', (_event, error) => {
    done();
    console.error('Notification failed:', error);
  });
  visible.add(notification);
  notification.show();
}

const MAX_LATE = 3;

function showAlerts(list: DueAlert[], late: boolean): void {
  if (late && list.length > MAX_LATE) {
    const names = list.slice(-4).reverse().map((a) => a.title);
    notify(`${list.length} missed alerts`, `${names.join('\n')}${list.length > names.length ? '\n...' : ''}`, () => showWindow());
    return;
  }
  const pad = (n: number): string => String(n).padStart(2, '0');
  const at = new Date();
  const now = { date: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`, time: `${pad(at.getHours())}:${pad(at.getMinutes())}` };
  for (const { taskId, title, due } of list) {
    const when = due ? formatDue({ ...due, recurring: false }, now) : '';
    notify(title, late ? `Missed alert${when && ` - ${when}`}` : when, () => {
      showWindow();
      openTask(taskId);
    });
  }
}

function openTask(id: string): void {
  const contents = window?.webContents;
  if (!contents) return;
  const send = (): void => contents.send(CHANNELS.openTask, id);
  if (contents.isLoading()) contents.once('did-finish-load', send);
  else send();
}

// ---------- Markdown folder ----------

function setMarkdown(status: MarkdownStatus): void {
  markdown = status;
  updateTray();
  window?.webContents.send(CHANNELS.changed, status);
}

/** Changes run one after the other, so two folders are never in use at once. */
let changing: Promise<void> = Promise.resolve();

function useFolder(path: string | null): Promise<void> {
  const next = changing.then(async () => {
    await folder?.stop();
    folder = null;
    settings.update({ markdownFolder: path });
    setMarkdown({ folder: path, error: null, problems: [] });
    if (path === null) return;
    // Per folder, as each remembers what it last wrote where.
    const id = createHash('sha256').update(resolve(path).toUpperCase()).digest('hex').slice(0, 16);
    try {
      folder = await startMarkdownFolder({
        folder: path, stateDir: join(app.getPath('userData'), 'markdown', id), server,
        guide: readFileSync(join(import.meta.dirname, 'markdown-format.md'), 'utf8'),
        confirmBulkDelete: askBulkDelete, onStatus: setMarkdown,
      });
    } catch (error) {
      setMarkdown({ folder: path, error: error instanceof Error ? error.message : String(error), problems: [] });
    }
  });
  changing = next.catch(() => {});
  return next;
}

async function askBulkDelete({ file, message }: { file: string; message: string }): Promise<BulkDeleteAnswer> {
  const { response } = await dialog.showMessageBox({
    type: 'warning', title: NAME, message: `Delete many tasks through ${file}?`,
    detail: `${message}.\n\n"Restore the file" keeps the tasks and drops all edits in that file.`,
    buttons: ['Delete the tasks', 'Restore the file', 'Decide later'], defaultId: 2, cancelId: 2, noLink: true,
  });
  return (['delete', 'restore', 'later'] as const)[response] ?? 'later';
}

async function chooseFolder(): Promise<void> {
  const options = { title: 'Choose a folder for the Markdown files', properties: ['openDirectory' as const, 'createDirectory' as const] };
  const { canceled, filePaths } = await (window?.isVisible() ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options));
  let path = filePaths[0];
  if (canceled || path === undefined) return;
  const names = readdirSync(path);
  if (names.length > 0 && !names.includes('README.md')) {
    const { response } = await dialog.showMessageBox({
      type: 'question', title: NAME, message: 'This folder already has files in it',
      detail: `${NAME} writes one file per project. Existing files are not changed.`,
      buttons: [`Make a "${NAME}" folder inside it`, 'Use this folder', 'Cancel'], defaultId: 0, cancelId: 2, noLink: true,
    });
    if (response === 2) return;
    if (response === 0) path = join(path, NAME);
  }
  await useFolder(path);
}

function answerWindow(): void {
  const handle = (channel: string, run: (...args: unknown[]) => Promise<unknown> | unknown): void => {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      const { senderFrame } = event;
      if (!senderFrame || senderFrame.parent || senderFrame.origin !== new URL(pageUrl()).origin) throw new Error('Not allowed');
      return run(...args);
    });
  };
  handle(CHANNELS.status, () => markdown);
  handle(CHANNELS.choose, async () => {
    await chooseFolder();
    return markdown;
  });
  handle(CHANNELS.stop, async () => {
    await useFolder(null);
    return markdown;
  });
  handle(CHANNELS.open, async () => {
    if (markdown.folder !== null) await shell.openPath(markdown.folder);
  });
  handle(CHANNELS.serverStatus, () => remote);
  handle(CHANNELS.serverConnect, (address, password) => connect(String(address), String(password)));
  handle(CHANNELS.serverDisconnect, () => disconnect());
  handle(CHANNELS.serverSync, () => link?.wake());
  handle(CHANNELS.startupGet, () => startsWithWindows());
  handle(CHANNELS.startupSet, (on) => {
    app.setLoginItemSettings({ openAtLogin: on === true, args: startupArgs() });
    return startsWithWindows();
  });
}

// ---------- Remote server ----------

function setRemote(status: ServerStatus): void {
  remote = status;
  if (window && !window.isDestroyed()) window.webContents.send(CHANNELS.serverChanged, status);
}

function startLink(address: string, password: string): void {
  link = new RemoteLink({
    local: server, address, password, stateFile: join(app.getPath('userData'), 'remote.json'),
    onStatus: (status) => setRemote({ address, ...status }),
  });
  setRemote({ address, ...link.status() });
  link.start();
}

async function resumeLink(): Promise<void> {
  const saved = settings.values.server;
  if (!saved) return;
  const { address, secret } = saved;
  try {
    const password = await unseal(safeStorage, address, secret);
    if (password === null) setRemote({ ...NO_REMOTE_STATUS, address, error: 'The saved password cannot be read. Enter it again.', needsPassword: true });
    else startLink(address, password);
  } catch (error) {
    // The app itself works without it.
    console.error('Server link:', error);
    setRemote({ ...NO_REMOTE_STATUS, address, error: 'Syncing could not start. Restart the app to try again.' });
  }
}

/** One after the other, so there is never more than one link. */
let connecting: Promise<unknown> = Promise.resolve();

function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const next = connecting.then(work);
  connecting = next.catch(() => {});
  return next;
}

function connect(typed: string, password: string): Promise<string | null> {
  return inTurn(async () => {
    try {
      const address = parseAddress(typed, server.port);
      if (password === '') return 'Enter the password';
      await checkRemote(address, password);
      const secret = await seal(safeStorage, address, password);
      if (quitting) return null;
      await link?.stop();
      settings.update({ server: { address, secret } });
      startLink(address, password);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  });
}

function disconnect(): Promise<void> {
  return inTurn(async () => {
    if (quitting) return;
    await link?.stop();
    link = null;
    settings.update({ server: null });
    setRemote({ address: null, ...NO_REMOTE_STATUS });
  });
}

// ---------- Start with Windows ----------

/** Windows compares the whole command, so asking needs the same arguments as setting. */
function startupArgs(): string[] {
  return [
    ...(app.isPackaged ? [] : [`"${app.getAppPath()}"`]),
    ...(ownDataDir ? [`--user-data-dir="${app.getPath('userData')}"`] : []),
    HIDDEN,
  ];
}

function startsWithWindows(): boolean {
  const { openAtLogin, executableWillLaunchAtLogin } = app.getLoginItemSettings({ args: startupArgs() });
  // The second one is off after switching it off in the Task Manager.
  return openAtLogin && executableWillLaunchAtLogin;
}

// ---------- Start menu ----------

/** Windows shows our notifications only when a Start menu entry carries the same id. */
function addToStartMenu(): void {
  const link = join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${NAME}.lnk`);
  // Windows remembers the picture by file name, so a new picture needs a new name.
  const iconPath = join(app.getPath('userData'), 'seal.ico');
  try {
    if (existsSync(link) && existsSync(iconPath)) {
      const { target, icon: shown } = shell.readShortcutLink(link);
      if (target === process.execPath && shown === iconPath) return;
    }
    writeFileSync(iconPath, icoFile((size) => nativeImage.createFromBitmap(iconPixels(size), { width: size, height: size }).toPNG()));
    shell.writeShortcutLink(link, existsSync(link) ? 'replace' : 'create', {
      target: process.execPath, appUserModelId: 'todoer.desktop', icon: iconPath, iconIndex: 0, description: 'To-do list',
    });
  } catch (error) {
    console.error('Could not add the Start menu entry:', error);
  }
}
