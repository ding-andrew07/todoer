import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { ServerStatus } from '../../../desktop/src/desktop-api.ts';
import { Button, showToast } from '../ui/index.ts';
import { desktop } from './MarkdownFolder.tsx';
import css from './Settings.module.css';
import form from './settings-server.module.css';

const failed = (): void => void showToast({ message: 'That did not work', duration: 4000 });
const when = (ms: number): string => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(ms);
const changes = (n: number): string => `${n.toLocaleString()} ${n === 1 ? 'change' : 'changes'}`;

function describe({ busy, lastSync, waiting, error }: ServerStatus): string {
  if (error === null && waiting === 0 && lastSync !== null) return 'Everything is synced.';
  if (error !== null) return waiting === 0 ? 'Not syncing.' : `Not syncing. ${changes(waiting)} waiting.`;
  return busy || waiting > 0 ? `Syncing... ${waiting === 0 ? '' : `${changes(waiting)} to go.`}` : 'Connecting...';
}

/** Settings page for the server that keeps this computer in sync with other devices. Only in the desktop app. */
export function ServerPage(): ReactNode {
  const [status, setStatus] = useState<ServerStatus | null>(null);
  useEffect(() => {
    desktop?.server.status().then(setStatus, failed);
    return desktop?.server.onStatus(setStatus);
  }, []);
  if (!desktop || !status) return null;
  const { server } = desktop;
  const { address, busy, lastSync, error, needsPassword, refused, refusedCount } = status;
  if (address === null) {
    return (
      <>
        <p className={css.note}>
          Connect to your own Todoer server to have the same tasks on your phone. Tasks from both sides are kept, and
          this computer keeps working offline.
        </p>
        <ConnectForm />
      </>
    );
  }
  return (
    <>
      <div className={css.field}>
        <h4>Address</h4>
        <code className={css.address}>{address}</code>
        <div className={css.line}>
          <Button disabled={busy} onClick={() => void server.sync().catch(failed)}>Sync now</Button>
          <Button onClick={() => void server.disconnect().catch(failed)}>Disconnect</Button>
        </div>
        <p className={css.note}>After disconnecting, the tasks stay on this computer and on the server.</p>
      </div>
      <div className={css.field}>
        <h4>Status</h4>
        <p role="status">{describe(status)}</p>
        {error !== null && <p role="alert" className={form.error}>{error}</p>}
        {lastSync !== null && <p className={css.note}>Last sync: {when(lastSync)}</p>}
      </div>
      {needsPassword && <ConnectForm address={address} />}
      {refusedCount > 0 && (
        <div className={css.field}>
          <h4>Changes that could not be synced</h4>
          <p className={css.note}>They are kept and tried again when the app starts.</p>
          <ul>{refused.map((r, i) => <li key={i}>{r.what}: {r.reason}</li>)}</ul>
          {refusedCount > refused.length && <p className={css.note}>and {refusedCount - refused.length} more</p>}
        </div>
      )}
    </>
  );
}

/** With an address, only the password is asked for. */
function ConnectForm({ address: fixed }: { address?: string }): ReactNode {
  const [address, setAddress] = useState(fixed ?? '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      const result = await desktop!.server.connect(address, password);
      setProblem(result);
      if (result === null) setPassword('');
    } catch {
      setProblem('That did not work. Try again.');
    }
    setBusy(false);
  };
  return (
    <form className={form.form} onSubmit={(event) => void submit(event)}>
      {fixed === undefined && (
        <label>
          Address
          <input
            type="text" inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://todo.example.com"
            value={address} onChange={(event) => setAddress(event.target.value)}
          />
        </label>
      )}
      <label>
        Password
        <input type="password" autoComplete="off" value={password} onChange={(event) => setPassword(event.target.value)} />
      </label>
      {problem !== null && <p role="alert" className={form.error}>{problem}</p>}
      <Button type="submit" variant="primary" disabled={busy || address.trim() === '' || password === ''}>
        {busy ? 'Connecting...' : 'Connect'}
      </Button>
    </form>
  );
}

/** For the General page; nothing in a browser. */
export function StartWithWindows(): ReactNode {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => void desktop?.startup.get().then(setOn, failed), []);
  if (!desktop || on === null) return null;
  const change = (wanted: boolean): void => {
    setOn(wanted);
    desktop!.startup.set(wanted).then(setOn, () => {
      setOn(on);
      failed();
    });
  };
  return (
    <div className={css.field}>
      <label className={form.check}>
        <input type="checkbox" checked={on} onChange={(event) => change(event.target.checked)} />
        Start with Windows
      </label>
      <p className={css.note}>Starts in the tray, so alerts and syncing work without opening the window.</p>
    </div>
  );
}
