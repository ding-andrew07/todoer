import type { FolderProblem } from './guide.ts';
import type { RemoteStatus } from './remote.ts';

export interface MarkdownStatus {
  /** Null when no folder is in use. */
  folder: string | null;
  error: string | null;
  problems: FolderProblem[];
}

/** The remote server this computer stays in sync with. */
export interface ServerStatus extends RemoteStatus {
  /** Null when none is set up. */
  address: string | null;
}

/** What the window can ask of the desktop app: `window.todoerDesktop`. Missing in a browser. */
export interface DesktopApi {
  markdown: {
    status(): Promise<MarkdownStatus>;
    /** Opens the system's folder dialog. Resolves with the status after the choice, or unchanged when cancelled. */
    choose(): Promise<MarkdownStatus>;
    /** Stops using the folder. Its files stay. */
    stop(): Promise<MarkdownStatus>;
    /** Shows the folder in Explorer. */
    open(): Promise<void>;
    /** Returns a function that ends the subscription. */
    onStatus(listener: (status: MarkdownStatus) => void): () => void;
  };
  server: {
    status(): Promise<ServerStatus>;
    /** Tries the server and, when that works, saves it and starts syncing. Resolves with what is wrong, or null. */
    connect(address: string, password: string): Promise<string | null>;
    /** Forgets address and password. The tasks stay on both sides. */
    disconnect(): Promise<void>;
    sync(): Promise<void>;
    onStatus(listener: (status: ServerStatus) => void): () => void;
  };
  /** Start with Windows, without a window. */
  startup: {
    get(): Promise<boolean>;
    /** Resolves with what is set now. */
    set(on: boolean): Promise<boolean>;
  };
}

export const CHANNELS = {
  status: 'markdown:status', choose: 'markdown:choose', stop: 'markdown:stop', open: 'markdown:open', changed: 'markdown:changed',
  serverStatus: 'server:status', serverConnect: 'server:connect', serverDisconnect: 'server:disconnect', serverSync: 'server:sync', serverChanged: 'server:changed',
  startupGet: 'startup:get', startupSet: 'startup:set',
  openTask: 'task:open',
} as const;
