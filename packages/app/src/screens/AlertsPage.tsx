import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { useSettings } from '../data/settings.ts';
import { AlertError, alertSupport, sendTestAlert, turnOffAlerts, turnOnAlerts } from '../pwa/alerts.ts';
import type { AlertProblem } from '../pwa/alerts.ts';
import { Button } from '../ui/index.ts';
import css from './Settings.module.css';

const PROBLEMS: Record<AlertProblem, string> = {
  blocked: 'The browser does not allow messages from Todoer.',
  dismissed: 'Alerts stay off, because the browser\'s question was not answered with "Allow".',
  'no-worker': 'The part of Todoer that shows alerts could not be started. Reload the page and try again.',
  'push-service': 'The browser\'s message service does not answer. Check the connection and try again.',
  'no-push': 'This server does not send alerts.',
  offline: 'The server does not answer. Try again when you are online.',
  'signed-out': 'You are signed out. Sign in on the Sync page first.',
  'too-many': 'Too many devices get alerts already. Turn them off on one you no longer use.',
  refused: 'The server did not accept this. Try again later.',
  'unknown-device': 'The server does not know this device any more. Turn alerts off and on again.',
};

/** The permission can change in the browser's own settings while this page is open. */
function subscribeSupport(listener: () => void): () => void {
  document.addEventListener('visibilitychange', listener);
  window.addEventListener('focus', listener);
  return () => {
    document.removeEventListener('visibilitychange', listener);
    window.removeEventListener('focus', listener);
  };
}

/** Settings page: whether this device shows alerts. */
export function AlertsPage(): ReactNode {
  switch (useSyncExternalStore(subscribeSupport, alertSupport)) {
    case 'desktop':
      return (
        <>
          <p>Todoer for Windows shows alerts by itself. There is nothing to turn on.</p>
          <p className={css.note}>
            It also does so while the window is closed, as long as Todoer is in the tray next to the clock. If none appear, look in
            the Windows settings under System, Notifications.
          </p>
        </>
      );
    case 'insecure':
      return (
        <>
          <p role="alert">Alerts need a secure address that begins with https.</p>
          <p className={css.note}>This page was opened from <code className={css.address}>{window.location.origin}</code>, where browsers do not allow them.</p>
        </>
      );
    case 'unsupported':
      return (
        <>
          <p role="alert">This browser cannot show alerts from Todoer.</p>
          <p className={css.note}>On a phone, open Todoer in Chrome and install it from there. Private windows never get alerts.</p>
        </>
      );
    case 'blocked': return <Blocked />;
    case 'possible': return <Switch />;
  }
}

function Blocked(): ReactNode {
  return (
    <>
      <p role="alert">{PROBLEMS.blocked}</p>
      <div className={css.field}>
        <h4>How to allow them</h4>
        <ul className={css.steps}>
          <li>In the installed app: hold its icon on the home screen, then App info, Notifications.</li>
          <li>In Chrome: press the button left of the address, then Permissions, Notifications.</li>
        </ul>
        <p className={css.note}>Then come back to this page.</p>
      </div>
    </>
  );
}

function Switch(): ReactNode {
  const { alerts } = useSettings();
  // Without the permission nothing arrives, whatever was chosen earlier.
  const on = alerts && Notification.permission === 'granted';
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const [asked, setAsked] = useState(false);
  useEffect(() => setAsked(false), [on]);

  const run = async (work: () => Promise<void>, done: string | null): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      await work();
      setMessage(done === null ? null : { text: done, bad: false });
    } catch (error) {
      setMessage({ text: PROBLEMS[error instanceof AlertError ? error.problem : 'refused'], bad: true });
    }
    setBusy(false);
  };
  return (
    <>
      <div className={css.field}>
        <h4>Alerts on this device</h4>
        <p className={css.note}>
          {on ? 'On. Alerts of your tasks appear here, also while Todoer is closed.' : 'Off. Turn them on to be told about tasks here, also while Todoer is closed.'}
        </p>
        <div className={css.line}>
          {on ? (
            <>
              <Button disabled={busy} onClick={() => void run(sendTestAlert, 'Sent. It should appear in a moment.')}>Send a test</Button>
              <Button disabled={busy} onClick={() => void run(turnOffAlerts, null)}>Turn off</Button>
            </>
          ) : (
            <Button variant="primary" disabled={busy} onClick={() => { setAsked(true); void run(turnOnAlerts, null); }}>Turn on alerts</Button>
          )}
        </div>
        {busy && asked && Notification.permission === 'default' && <p role="status">Choose "Allow" in the browser's question.</p>}
        {message && <p role={message.bad ? 'alert' : 'status'} className={message.bad ? css.bad : undefined}>{message.text}</p>}
      </div>
      {/Windows/.test(navigator.userAgent) && (
        <p className={css.note}>If Todoer for Windows runs on this computer, it shows alerts already. With both, each one appears twice.</p>
      )}
    </>
  );
}
