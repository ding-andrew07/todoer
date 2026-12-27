/** Leaves this device as if Todoer had never been used on it. */
import { client } from '../data/index.ts';
import { updateSettings } from '../data/settings.ts';
import { forgetAlerts, stopServerAlerts } from '../pwa/alerts.ts';
import { showToast } from '../ui/index.ts';
import { confirm } from './dialogs.ts';

/** Every tab has a copy in memory and would store it again. */
const otherTabs = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('todoer-session');

export async function signOut(): Promise<void> {
  await client.saved();
  await client.sync();
  const { pending } = client.getStatus();
  const lost = pending === 1 ? '1 change has' : `${pending} changes have`;
  const yes = await confirm(pending === 0
    ? { title: 'Sign out?', body: 'Your tasks are removed from this device. They stay on the server and on your other devices.', confirmLabel: 'Sign out' }
    : {
      title: 'Sign out and lose changes?', confirmLabel: 'Sign out and lose them', danger: true,
      body: `${lost} not been uploaded and only ${pending === 1 ? 'exists' : 'exist'} on this device. Signing out deletes ${pending === 1 ? 'it' : 'them'} for good.`,
    });
  if (!yes) return;
  await stopServerAlerts().catch(() => {});
  const result = await client.signOut();
  if (result !== 'ok') {
    // Going on would leave the session open for whoever uses this browser next.
    const message = result === 'offline' ? 'Signing out needs a connection to the server' : 'The server did not sign this device out';
    showToast({ message, key: 'sign-out' });
    return;
  }
  otherTabs?.postMessage('signed-out');
  await forgetAlerts().catch(() => {});
  startOver();
}

export function watchSignOut(): void {
  otherTabs?.addEventListener('message', () => void client.forget().finally(startOver));
}

function startOver(): void {
  updateSettings({ alerts: false, recent: [], foldedProjects: [], boardWidths: {}, boardStacks: {} });
  // Holds text that was not finished.
  sessionStorage.clear();
  history.replaceState(null, '', '#/home');
  window.location.reload();
}
