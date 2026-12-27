import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { writeAtomic } from './atomic.ts';
import { revOf } from './rev.ts';

const KEEP = 50;

/** The last versions written of each file, by rev. Lets an edit be compared with the text it started from. */
export class Versions {
  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  /** Hashed, because ids can differ only in case and hold characters Windows refuses. */
  private folder(projectId: string): string {
    return join(this.root, createHash('sha256').update(projectId).digest('hex').slice(0, 24));
  }

  save(projectId: string, rendered: string): void {
    const folder = this.folder(projectId);
    const file = join(folder, `${revOf(rendered)}.md`);
    if (existsSync(file)) {
      // The project is back to an earlier text; count that version as new again.
      utimesSync(file, new Date(), new Date());
      return;
    }
    mkdirSync(folder, { recursive: true });
    writeAtomic(file, rendered);
    const files = readdirSync(folder).filter((name) => name.endsWith('.md'));
    if (files.length <= KEEP) return;
    const newestFirst = files.map((name) => ({ name, at: statSync(join(folder, name)).mtimeMs })).sort((a, b) => b.at - a.at);
    for (const { name } of newestFirst.slice(KEEP)) rmSync(join(folder, name), { force: true });
  }

  read(projectId: string, rev: string): string | null {
    try {
      const text = readFileSync(join(this.folder(projectId), `${rev}.md`), 'utf8');
      return revOf(text) === rev ? text : null;
    } catch {
      return null;
    }
  }

  drop(projectId: string): void {
    rmSync(this.folder(projectId), { recursive: true, force: true });
  }
}
