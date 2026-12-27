import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { DesktopApi, MarkdownStatus } from '../../../desktop/src/desktop-api.ts';
import { Button, showToast } from '../ui/index.ts';
import css from './Settings.module.css';

/** Only there in the desktop app. */
export const desktop = (globalThis as { todoerDesktop?: DesktopApi }).todoerDesktop;

const SHOWN = 20;

/** Settings page for the folder that holds each project as a Markdown file. */
export function MarkdownFolder(): ReactNode {
  const [status, setStatus] = useState<MarkdownStatus | null>(null);
  useEffect(() => {
    const failed = (): void => void showToast({ message: 'Could not read the folder settings', duration: 4000 });
    desktop?.markdown.status().then(setStatus, failed);
    return desktop?.markdown.onStatus(setStatus);
  }, []);
  if (!desktop || !status) return null;
  const { markdown } = desktop;
  const { folder, error, problems } = status;
  const run = (action: () => Promise<MarkdownStatus>): void => {
    action().then(setStatus, () => showToast({ message: 'Could not change the folder', duration: 4000 }));
  };
  return (
    <>
      <p className={css.note}>
        Keeps every project as a Markdown file in a folder, for you, a text editor or an AI agent to read and edit.
        Changes go both ways.
      </p>
      <div className={css.field}>
        <h4>Folder</h4>
        {folder !== null && <code className={css.address}>{folder}</code>}
        <div className={css.line}>
          <Button onClick={() => run(() => markdown.choose())}>{folder === null ? 'Choose folder' : 'Change'}</Button>
          {folder !== null && <Button onClick={() => void markdown.open()}>Open</Button>}
          {folder !== null && <Button onClick={() => run(() => markdown.stop())}>Stop using it</Button>}
        </div>
        {error !== null && <p role="alert">The folder cannot be used right now: {error}</p>}
      </div>
      {problems.length > 0 && (
        <div className={css.field}>
          <h4>Edits that were not applied</h4>
          <ul>
            {problems.slice(0, SHOWN).map((p, i) => <li key={i}>{p.file}, line {p.line}: {p.message}</li>)}
          </ul>
          {problems.length > SHOWN && <p className={css.note}>and {problems.length - SHOWN} more, see Problems.md</p>}
        </div>
      )}
    </>
  );
}
