import { useState } from 'react';
import type { ReactNode } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { contactLabel, contactsOf } from '@todoer/core';
import type { Contact, Id, Task } from '@todoer/core';
import { useAppState, useToday } from '../data/index.ts';
import { act } from '../shell/actions.ts';
import { Button, IconButton, InlineMarkdown } from '../ui/index.ts';
import { KindIcon } from './CardLog.tsx';
import { ContactForm } from './ContactForm.tsx';
import { whenText } from './contact-text.ts';
import css from './people.module.css';

/** The times the user was in touch with someone, newest first, and the form for another one. */
export function Timeline({ person }: { person: Task }): ReactNode {
  const contacts = contactsOf(useAppState(), person.id);
  const [open, setOpen] = useState<Id | 'new' | null>(null);
  const close = (): void => setOpen(null);
  return (
    <section className={css.timeline} aria-label="Timeline">
      <header>
        <h3>Timeline</h3>
        {open !== 'new' && <Button variant="quiet" icon={<Plus size={16} />} onClick={() => setOpen('new')}>Log contact</Button>}
      </header>
      {open === 'new' && <ContactForm person={person} onClose={close} />}
      {contacts.length === 0 && open !== 'new' && <p className={css.none}>Nothing yet. Log a meeting, call or message to start the timeline.</p>}
      {contacts.length > 0 && (
        <ol>
          {contacts.map((contact) => (
            <li key={contact.id}>
              {open === contact.id
                ? <ContactForm person={person} contact={contact} onClose={close} />
                : <Entry contact={contact} onEdit={() => setOpen(contact.id)} />}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function Entry({ contact, onEdit }: { contact: Contact; onEdit: () => void }): ReactNode {
  const today = useToday();
  const { id, kind, date, note } = contact;
  const label = contactLabel(kind);
  return (
    <article className={css.entry} aria-label={`${label}, ${whenText(date, today)}`}>
      <KindIcon kind={kind} size={14} />
      <div>
        <div className={css.when}><b>{label}</b> {whenText(date, today)}</div>
        {note !== '' && <p><InlineMarkdown text={note} /></p>}
      </div>
      <div className={css.entryActions}>
        <IconButton label="Edit contact" onClick={onEdit}><Pencil size={15} /></IconButton>
        <IconButton label="Delete contact" onClick={() => act({ type: 'contact.delete', id }, 'Contact deleted')}><Trash2 size={15} /></IconButton>
      </div>
    </article>
  );
}
