import { agoText } from '@todoer/core';
import type { Contact, ContactKind, ISODate } from '@todoer/core';
import { shortDate } from '../screens/calendar/dates.ts';

const DONE: Record<ContactKind, string> = { met: 'Met', call: 'Called', message: 'Messaged' };

/** "Jun 29 · 6 months ago" */
export const whenText = (date: ISODate, today: ISODate): string => `${shortDate(date, today)} · ${agoText(date, today)}`;

/** "Met Jun 29 · 6 months ago" */
export const contactText = (contact: Contact | null, today: ISODate): string =>
  (contact ? `${DONE[contact.kind]} ${whenText(contact.date, today)}` : 'No contact logged yet');

/** What a card says below the name. As one text, so that rows are drawn again only when it changes. */
export interface PersonLine {
  text: string;
  /** The time to be in touch again has come. */
  due: boolean;
}

export const everyText = (months: number): string => (months === 1 ? 'Every month' : `Every ${months} months`);
