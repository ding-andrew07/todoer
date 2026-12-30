import { useState } from 'react';
import type { ReactNode } from 'react';
import { Bell, Copy, FileText, Goal, RefreshCw, Server, SlidersHorizontal, X } from 'lucide-react';
import { client, useAppState, useSelect, useSyncStatus } from '../data/index.ts';
import { updateSettings, useSettings } from '../data/settings.ts';
import type { Settings as Values } from '../data/settings.ts';
import { openRefused } from '../shell/refused.tsx';
import { signOut } from '../shell/sign-out.ts';
import { openSignIn } from '../shell/SignIn.tsx';
import { describeSync } from '../shell/SyncBadge.tsx';
import { Button, cx, Dialog, IconButton, showToast } from '../ui/index.ts';
import { AlertsPage } from './AlertsPage.tsx';
import { Choice } from './Choice.tsx';
import { desktop, MarkdownFolder } from './MarkdownFolder.tsx';
import { ServerPage, StartWithWindows } from './settings-server.tsx';
import css from './Settings.module.css';
import form from './settings-server.module.css';

export interface SettingsProps {
  tab?: 'general' | 'theme' | 'goals' | 'alerts' | 'sync' | 'server' | 'markdown';
  onClose: () => void;
}

type TabId = 'general' | 'goals' | 'alerts' | 'sync' | 'server' | 'markdown';

/** To add a page: give it an id here and in SettingsProps. */
const TABS: { id: TabId; label: string; icon: ReactNode; page: (props: { onClose: () => void }) => ReactNode }[] = [
  { id: 'general', label: 'General', icon: <SlidersHorizontal size={18} />, page: General },
  { id: 'goals', label: 'Goals', icon: <Goal size={18} />, page: Goals },
  { id: 'alerts', label: 'Alerts', icon: <Bell size={18} />, page: AlertsPage },
  { id: 'sync', label: 'Sync', icon: <RefreshCw size={18} />, page: Sync },
  ...(desktop ? [{ id: 'server' as const, label: 'Server', icon: <Server size={18} />, page: ServerPage }] : []),
  ...(desktop ? [{ id: 'markdown' as const, label: 'Markdown folder', icon: <FileText size={18} />, page: MarkdownFolder }] : []),
];

export function Settings({ tab, onClose }: SettingsProps): ReactNode {
  const [open, setOpen] = useState<TabId>(TABS.find((t) => t.id === tab)?.id ?? 'general');
  const { label, page: Page } = TABS.find((t) => t.id === open)!;
  return (
    <Dialog label="Settings" onClose={onClose} width={720} height={520} className={css.dialog}>
      <nav className={css.tabs} aria-label="Settings pages">
        <h2>Settings</h2>
        {TABS.map((t) => (
          <button
            key={t.id} type="button" className={cx(css.tab, t.id === open && css.current)}
            aria-current={t.id === open ? 'page' : undefined} onClick={() => setOpen(t.id)}
          >
            {t.icon}{t.label}
          </button>
        ))}
      </nav>
      <section className={css.page} aria-label={label}>
        <header className={css.head}>
          <h3>{label}</h3>
          <IconButton label="Close" onClick={onClose}><X size={20} /></IconButton>
        </header>
        <Page onClose={onClose} />
      </section>
    </Dialog>
  );
}

const THEMES: { value: Values['theme']; label: string }[] = [
  { value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'system', label: 'Same as system' },
];
const WEEK_STARTS: { value: Values['weekStart']; label: string }[] = [
  { value: 0, label: 'Sunday' }, { value: 1, label: 'Monday' }, { value: 6, label: 'Saturday' },
];

function General(): ReactNode {
  const { theme, weekStart, homePeople } = useSettings();
  return (
    <>
      <div className={css.field}>
        <h4>Theme</h4>
        <Choice label="Theme" options={THEMES} value={theme} onChange={(value) => updateSettings({ theme: value })} />
      </div>
      <div className={css.field}>
        <h4>Week starts on</h4>
        <Choice label="Week starts on" options={WEEK_STARTS} value={weekStart} onChange={(value) => updateSettings({ weekStart: value })} />
      </div>
      <div className={css.field}>
        <h4>Home</h4>
        <label className={form.check}>
          <input type="checkbox" checked={homePeople} onChange={(event) => updateSettings({ homePeople: event.target.checked })} />
          Show people it is time to be in touch with
        </label>
      </div>
      <StartWithWindows />
      <p className={css.note}>Settings apply to this device only.</p>
    </>
  );
}

function Goals(): ReactNode {
  const { dailyGoal, weeklyGoal } = useSettings();
  return (
    <>
      <GoalField label="Tasks per day" value={dailyGoal} onChange={(value) => updateSettings({ dailyGoal: value })} />
      <GoalField label="Tasks per week" value={weeklyGoal} onChange={(value) => updateSettings({ weeklyGoal: value })} />
      <p className={css.note}>0 turns a goal off. Your progress and streaks are on the Completed page.</p>
    </>
  );
}

const GOAL_LIMIT = 999;

function GoalField({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }): ReactNode {
  // The text is separate, so the field can be empty while typing.
  const [text, setText] = useState(String(value));
  return (
    <label className={css.goal}>
      {label}
      <input
        type="number" inputMode="numeric" min={0} max={GOAL_LIMIT} step={1} value={text}
        onChange={(event) => {
          setText(event.target.value);
          const next = Number(event.target.value);
          if (event.target.value !== '' && Number.isInteger(next) && next >= 0 && next <= GOAL_LIMIT) onChange(next);
        }}
        onBlur={() => setText(String(value))}
      />
    </label>
  );
}

const isLocal = (host: string): boolean => host === 'localhost' || host === '127.0.0.1';

function SignOut(): ReactNode {
  const [busy, setBusy] = useState(false);
  return (
    <div className={css.field}>
      <h4>Sign out</h4>
      <div className={css.line}>
        <p className={cx(css.note, css.status)}>Removes your tasks from this device. They stay on the server.</p>
        <Button disabled={busy} onClick={() => { setBusy(true); void signOut().finally(() => setBusy(false)); }}>Sign out</Button>
      </div>
    </div>
  );
}

function Sync(): ReactNode {
  const status = useSyncStatus();
  const { origin, hostname } = window.location;
  const text = describeSync(status)
    ?? (status.syncing || status.pending > 0 ? 'Syncing...' : 'Everything is synced.');
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(origin);
      showToast({ message: 'Address copied', duration: 3000 });
    } catch {
      showToast({ message: 'Could not copy the address', duration: 4000 });
    }
  };
  return (
    <>
      <div className={css.field}>
        <h4>Status</h4>
        <div className={css.line}>
          <p role="status" className={css.status}>{text}</p>
          {status.problem === 'signed-out'
            ? <Button onClick={openSignIn}>Sign in</Button>
            : <Button disabled={status.syncing} onClick={() => client.wake()}>Sync now</Button>}
        </div>
        {status.rejected.length > 0 && <div className={css.line}><Button onClick={openRefused}>Show what was not accepted</Button></div>}
      </div>
      <div className={css.field}>
        <h4>Server address</h4>
        <div className={css.line}>
          <code className={css.address}>{origin}</code>
          <IconButton label="Copy address" onClick={() => void copy()}><Copy size={16} /></IconButton>
        </div>
        <p className={css.note}>
          {desktop ? 'This is only between this window and the app on this computer. Your phone and other devices are connected on the Server page.'
            : isLocal(hostname) ? 'The server runs on this computer. Other devices cannot reach this address.' : 'Your tasks are kept on this server and on each of your devices.'}
        </p>
      </div>
      {!desktop && <SignOut />}
    </>
  );
}
