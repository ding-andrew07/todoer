import { useState } from 'react';
import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { agoText, lastContact, peopleToReach } from '@todoer/core';
import { useSelect } from '../data/index.ts';
import { updateSettings, useSettings } from '../data/settings.ts';
import { Avatar } from '../people/Avatar.tsx';
import { openTask } from '../shell/router.ts';
import { IconButton, plainText, showToast } from '../ui/index.ts';
import css from './screens.module.css';

const SHOWN = 5;

/** A line on Home with the people it is time to be in touch with again. */
export function ReachOut(): ReactNode {
  const { homePeople } = useSettings();
  const [all, setAll] = useState(false);
  const people = useSelect((state, now) => (homePeople ? peopleToReach(state, now.date) : []).map((person) => {
    const last = lastContact(state, person.id);
    return { person, ago: last ? agoText(last.date, now.date) : 'no contact yet' };
  }), [homePeople]);
  if (people.length === 0) return null;
  const hide = (): void => {
    updateSettings({ homePeople: false });
    showToast({
      message: 'People are no longer shown on Home', key: 'home-people',
      action: { label: 'Undo', onSelect: () => updateSettings({ homePeople: true }) },
    });
  };
  const shown = all ? people : people.slice(0, SHOWN);
  return (
    <section aria-label="Time to reach out">
      <header className={css.reachHeading}>
        <h2>Time to reach out <span className={css.count}>{people.length}</span></h2>
        <IconButton label="Hide people on Home" size={24} onClick={hide}><X size={16} /></IconButton>
      </header>
      <div className={css.people}>
        {shown.map(({ person, ago }) => (
          <button key={person.id} type="button" className={css.person} onClick={() => openTask(person.id)}>
            <Avatar name={person.title} priority={person.priority} size={22} />
            <span className={css.personName}>{plainText(person.title)}</span>
            <span className={css.ago}>{ago}</span>
          </button>
        ))}
        {people.length > shown.length && (
          <button type="button" className={css.person} onClick={() => setAll(true)}>{people.length - shown.length} more</button>
        )}
      </div>
    </section>
  );
}
