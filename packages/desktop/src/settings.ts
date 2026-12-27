import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { errorCode, writeAtomic } from './atomic.ts';
import type { SavedWindow } from './window-bounds.ts';

export interface DesktopSettings {
  /** What the window signs in to the local server with. */
  token: string;
  /** Kept the same, because the browser part stores its data per address, port included. */
  port: number;
  window: SavedWindow | null;
  markdownFolder: string | null;
  /** The remote server to stay in sync with. `secret` is encrypted, see secret.ts. */
  server: { address: string; secret: string } | null;
}

/** Away from the range systems hand out for short-lived connections. */
const randomPort = (): number => 20_000 + (randomBytes(2).readUInt16BE() % 20_000);

export class SettingsFile {
  readonly values: DesktopSettings;
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
    mkdirSync(dirname(path), { recursive: true });
    const read = this.read();
    this.values = {
      token: typeof read.token === 'string' && /^[\w-]{32,}$/.test(read.token) ? read.token : randomBytes(32).toString('base64url'),
      port: Number.isInteger(read.port) && read.port! > 1023 && read.port! < 65_536 ? read.port! : randomPort(),
      window: read.window ?? null,
      markdownFolder: typeof read.markdownFolder === 'string' ? read.markdownFolder : null,
      server: typeof read.server?.address === 'string' && typeof read.server.secret === 'string'
        ? { address: read.server.address, secret: read.server.secret } : null,
    };
    this.save();
  }

  private read(): Partial<DesktopSettings> {
    try {
      const value: unknown = JSON.parse(readFileSync(this.path, 'utf8'));
      return typeof value === 'object' && value !== null ? value : {};
    } catch (error) {
      // Keep a damaged file for a look instead of writing over it.
      if (errorCode(error) !== 'ENOENT') renameSync(this.path, `${this.path}.damaged`);
      return {};
    }
  }

  update(values: Partial<DesktopSettings>): void {
    Object.assign(this.values, values);
    this.save();
  }

  private save(): void {
    // Only for this user: it holds the token.
    writeAtomic(this.path, `${JSON.stringify(this.values, null, 2)}\n`, undefined, 0o600);
  }
}
