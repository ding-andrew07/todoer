import { join } from 'node:path';
import { _electron } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';

declare global {
  var shown: { title: string; body: string }[];
  var opened: string[];
  var startup: { openAtLogin?: boolean; args?: string[] }[];
}

/** Starts the real app with this data folder. Nothing reaches the real desktop: no notifications, no browser, no start with Windows. */
export async function launchApp(userData: string, ...more: string[]): Promise<ElectronApplication> {
  const app = await _electron.launch({ args: [join(process.env.TODOER_DESKTOP_OUT!, 'dist/main.mjs'), `--user-data-dir=${userData}`, ...more] });
  await app.evaluate(({ app: electron, Notification, shell }) => {
    globalThis.startup = [];
    electron.setLoginItemSettings = (settings) => void globalThis.startup.push(settings);
    electron.getLoginItemSettings = (options) => {
      const last = globalThis.startup.at(-1);
      const on = last?.openAtLogin === true && JSON.stringify(last.args) === JSON.stringify(options?.args);
      return { openAtLogin: on, executableWillLaunchAtLogin: on } as Electron.LoginItemSettings;
    };
    globalThis.shown = [];
    globalThis.opened = [];
    Notification.prototype.show = function show(this: { title: string; body: string }) {
      globalThis.shown.push({ title: this.title, body: this.body });
    };
    shell.openExternal = async (url: string) => void globalThis.opened.push(url);
  });
  return app;
}
