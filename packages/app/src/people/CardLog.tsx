import { memo } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { MessageSquare, Phone, Users } from 'lucide-react';
import { contactLabel } from '@todoer/core';
import type { Contact, ContactKind, ISODate, Task } from '@todoer/core';
import { InlineMarkdown, plainText } from '../ui/index.ts';
import { whenText } from './contact-text.ts';
import css from './people.module.css';

const ICONS: Record<ContactKind, typeof Users> = { met: Users, call: Phone, message: MessageSquare };

export function KindIcon({ kind, size }: { kind: ContactKind; size: number }): ReactNode {
  const Icon = ICONS[kind];
  return <span className={css.kind} aria-hidden="true"><Icon size={size} /></span>;
}

/** A card or row stays readable; the person's page has them all. */
const SHOWN = 5;

/** The past contacts below a person and their next steps, inside a row of the list. */
export const CardLog = memo(function CardLog({ person, contacts, today }: {
  person: Task; contacts: readonly Contact[]; today: ISODate;
}): ReactNode {
  const more = contacts.length - SHOWN;
  return (
    <ol className={css.log} aria-label={`Contacts with ${plainText(person.title)}`}>
      {contacts.slice(0, SHOWN).map(({ id, kind, date, note }) => (
        <li key={id}>
          <KindIcon kind={kind} size={11} />
          <div>
            <div className={css.when}><b>{contactLabel(kind)}</b> {whenText(date, today)}</div>
            {note !== '' && <p><InlineMarkdown text={note} /></p>}
          </div>
        </li>
      ))}
      {more > 0 && <li className={css.earlier}>{more} earlier</li>}
    </ol>
  );
});

/** Links in a note open themselves, not the person. */
export const onLink = (event: MouseEvent): boolean => (event.target as Element).closest('a') !== null;
