import type { ReactNode } from 'react';
import { BellRing, Clock, Users } from 'lucide-react';
import { lastContact, lastMet, reachOutDate } from '@todoer/core';
import type { Task } from '@todoer/core';
import { useAppState, useToday } from '../data/index.ts';
import { shortDate } from '../screens/calendar/dates.ts';
import { act } from '../shell/actions.ts';
import { Field, Fact } from '../tasks/Field.tsx';
import { openMenu } from '../ui/index.ts';
import { contactText, everyText, whenText } from './contact-text.ts';

const CHOICES = [null, 1, 3, 6] as const;

/** The first fields at the right of a person's page. */
export function PersonFields({ person }: { person: Task }): ReactNode {
  const state = useAppState();
  const today = useToday();
  const last = lastContact(state, person.id);
  const met = lastMet(state, person.id);
  const { keepInTouch } = person;
  const next = reachOutDate(state, person);
  const due = next !== null && next <= today;
  const set = (months: number | null): void => void act({ type: 'task.update', id: person.id, fields: { keepInTouch: months } });
  return (
    <>
      <Fact label="Last contact" icon={<Clock size={16} />} value={last ? contactText(last, today) : 'None yet'} />
      <Fact label="Last met" icon={<Users size={16} />} value={met ? whenText(met.date, today) : 'Not yet'} />
      <Field
        label="Keep in touch" icon={<BellRing size={16} />} value={keepInTouch === null ? null : everyText(keepInTouch)}
        hint={next === null ? undefined : due ? 'Time to reach out' : `Reach out by ${shortDate(next, today)}`} color={due ? 'var(--date-tomorrow)' : undefined}
        onOpen={(anchor) => openMenu({
          anchor, label: 'Keep in touch',
          items: CHOICES.map((months) => ({ label: months === null ? 'Off' : everyText(months), checked: months === keepInTouch, onSelect: () => set(months) })),
        })}
        onClear={() => set(null)}
      />
    </>
  );
}
