import { contextBridge, ipcRenderer } from 'electron';
import { CHANNELS } from './desktop-api.ts';
import type { DesktopApi } from './desktop-api.ts';

const listen = <T>(channel: string) => (listener: (status: T) => void): (() => void) => {
  const handler = (_event: unknown, status: T): void => listener(status);
  ipcRenderer.on(channel, handler);
  return () => void ipcRenderer.off(channel, handler);
};

const api: DesktopApi = {
  markdown: {
    status: () => ipcRenderer.invoke(CHANNELS.status),
    choose: () => ipcRenderer.invoke(CHANNELS.choose),
    stop: () => ipcRenderer.invoke(CHANNELS.stop),
    open: () => ipcRenderer.invoke(CHANNELS.open),
    onStatus: listen(CHANNELS.changed),
  },
  server: {
    status: () => ipcRenderer.invoke(CHANNELS.serverStatus),
    connect: (address, password) => ipcRenderer.invoke(CHANNELS.serverConnect, address, password),
    disconnect: () => ipcRenderer.invoke(CHANNELS.serverDisconnect),
    sync: () => ipcRenderer.invoke(CHANNELS.serverSync),
    onStatus: listen(CHANNELS.serverChanged),
  },
  startup: {
    get: () => ipcRenderer.invoke(CHANNELS.startupGet),
    set: (on) => ipcRenderer.invoke(CHANNELS.startupSet, on),
  },
};
contextBridge.exposeInMainWorld('todoerDesktop', api);

// The app keeps its screen in the hash, so this opens the task above whatever is shown.
ipcRenderer.on(CHANNELS.openTask, (_event, id: string) => {
  window.location.hash = `#/task/${encodeURIComponent(id)}`;
});
