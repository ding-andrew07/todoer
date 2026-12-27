/** Changes the server did not accept. They exist on this device only, so the person has to know. */
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import type { Patch, State } from '@todoer/core';
import { X } from 'lucide-react';
import { client, useAppState, useSyncStatus } from '../data/index.ts';
import { Button, Dialog, dismissToast, IconButton, showToast } from '../ui/index.ts';
import { openCustom } from './dialogs.ts';
import css from './refused.module.css';
import { navigate, openTask } from './router.ts';

const KINDS: Record<Patch['type'], string> = { task: 'Task', project: 'Project', section: 'Section', completion: 'Completed task', contact: 'Contact' };
const FIELDS: Record<string, string> = {
  title: 'name', name: 'name', description: 'description', due: 'date', deadline: 'deadline', alerts: 'alerts', priority: 'priority',
  order: 'place', reminderOrder: 'place', homeOrder: 'place', projectId: 'place', sectionId: 'place', parentId: 'place', completedAt: 'completion',
  deleted: 'deletion', reminder: 'reminder', archived: 'archiving', color: 'color', icon: 'icon', people: 'use for people', keepInTouch: 'keep in touch',
  date: 'date', kind: 'type', note: 'note',
};

function describe(state: State, { type, id, fields }: Patch): { name: string; what: string; open: (() => void) | null } {
  const values = fields as Record<string, unknown>;
  const now = type === 'task' ? state.tasks.get(id) : undefined;
  // A contact has no name of its own, so it goes by the person's.
  const person = type === 'contact' ? state.tasks.get(state.contacts.get(id)?.personId ?? '') : undefined;
  const name = String(now?.title ?? person?.title ?? state.projects.get(id)?.name ?? state.sections.get(id)?.name ?? values.title ?? values.name ?? '');
  // A new one comes with every field.
  const what = 'createdAt' in values ? 'all of it' : [...new Set(Object.keys(values).map((f) => FIELDS[f] ?? 'other details'))].join(', ');
  const target = now ?? person;
  const open = target && !target.deleted ? () => openTask(target.id)
    : type === 'project' && state.projects.has(id) ? () => navigate({ name: 'project', id }) : null;
  return { name: name.slice(0, 200) || 'Untitled', what, open };
}

function Refused({ onClose }: { onClose: () => void }): ReactNode {
  const state = useAppState();
  const { rejected } = useSyncStatus();
  return (
    <Dialog label="Changes not accepted" onClose={onClose} width={480} className={css.dialog}>
      <header>
        <h2>Changes not accepted</h2>
        <IconButton label="Close" onClick={onClose}><X size={20} /></IconButton>
      </header>
      {rejected.length === 0 ? <p>Everything was accepted.</p> : (
        <>
          <p>
            The server did not take these, most often because a text is too long. They exist on this device only. Change them, and they are sent again.
          </p>
          <ul>
            {rejected.map((patch) => {
              const { name, what, open } = describe(state, patch);
              return (
                <li key={`${patch.type}:${patch.id}:${patch.clock}`}>
                  <div>
                    <strong>{name}</strong>
                    <span>{KINDS[patch.type]}, {what}</span>
                  </div>
                  {open && <Button onClick={() => { onClose(); open(); }}>Open</Button>}
                </li>
              );
            })}
          </ul>
          <footer><Button onClick={() => client.retryRejected()}>Try again</Button></footer>
        </>
      )}
    </Dialog>
  );
}

export function openRefused(): void {
  dismissToast('refused');
  openCustom((close) => <Refused onClose={close} />);
}

/** Says so once when it happens; after that the sync notice stays until it is solved. */
export function useRefusedNotice(): void {
  const { rejected } = useSyncStatus();
  const before = useRef(0);
  useEffect(() => {
    if (rejected.length > before.current) {
      showToast({
        key: 'refused', message: rejected.length === 1 ? 'The server did not accept a change' : `The server did not accept ${rejected.length} changes`,
        action: { label: 'Show', onSelect: openRefused },
      });
    }
    before.current = rejected.length;
  }, [rejected]);
}
