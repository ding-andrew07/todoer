import type { ReactNode } from 'react';
import { CloudOff, TriangleAlert } from 'lucide-react';
import { client, useSyncStatus } from '../data/index.ts';
import type { SyncStatus } from '../data/index.ts';
import { openRefused } from './refused.tsx';
import { openSignIn } from './SignIn.tsx';
import css from './SyncBadge.module.css';

/** What needs attention, or null when all is well. */
export function describeSync({ problem, pending, rejected, storageFailed }: SyncStatus): string | null {
  const waiting = pending === 0 ? '' : ` ${pending} ${pending === 1 ? 'change' : 'changes'} waiting.`;
  // Told also next to another problem, because it does not go away with that.
  const refused = rejected.length === 0 ? ''
    : `${rejected.length} ${rejected.length === 1 ? 'change was' : 'changes were'} not accepted by the server and only ${rejected.length === 1 ? 'exists' : 'exist'} here.`;
  const and = refused && ` ${refused}`;
  if (storageFailed) return `This device cannot store changes.${problem ? ' Keep the window open until it is online.' : ''}${and}`;
  switch (problem) {
    case null: return refused || null;
    case 'offline': return `Offline.${waiting}${and}`;
    case 'signed-out': return `Signed out.${waiting}${and}`;
    case 'clock-skew': return `This device's clock is ahead. Set the right time to sync.${waiting}${and}`;
    case 'refused': return `Syncing failed.${waiting}${and}`;
  }
}

/** Only there when something needs attention. A click does what helps. `quiet` leaves out being offline, which solves itself. */
export function SyncBadge({ quiet = false }: { quiet?: boolean }): ReactNode {
  const status = useSyncStatus();
  const { problem, rejected } = status;
  const text = describeSync(status);
  if (text === null || (quiet && problem === 'offline' && rejected.length === 0 && !status.storageFailed)) return null;
  const [label, act] = problem === 'signed-out' ? ['Sign in', openSignIn] as const
    : rejected.length > 0 ? ['Show them', openRefused] as const
      : ['Try again', () => client.wake()] as const;
  return (
    <button type="button" className={css.badge} onClick={act} aria-label={`${text} ${label}`}>
      {status.problem === 'offline' ? <CloudOff size={16} /> : <TriangleAlert size={16} />}
      <span>{text}</span>
    </button>
  );
}
