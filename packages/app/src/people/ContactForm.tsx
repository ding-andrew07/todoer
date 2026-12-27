import { useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { CONTACT_KINDS } from '@todoer/core';
import type { Command, Contact, ContactKind, Task } from '@todoer/core';
import { client, newId, useAppState, useNow } from '../data/index.ts';
import { DESCRIPTION_LIMIT } from '../data/limits.ts';
import { addCommand, editText, ignore, newDraft, resolve } from '../quickadd/draft.ts';
import type { Draft } from '../quickadd/draft.ts';
import { TitleField } from '../quickadd/TitleField.tsx';
import { Segmented } from '../screens/Segmented.tsx';
import { act } from '../shell/actions.ts';
import { confirm, openCustom } from '../shell/dialogs.ts';
import { Button, Dialog, plainText } from '../ui/index.ts';
import css from './people.module.css';

interface ContactFormProps {
  person: Task;
  /** Changes this one. Left out: adds one. */
  contact?: Contact;
  onClose: () => void;
}

const KINDS = CONTACT_KINDS.map(({ kind, label }) => ({ value: kind, label }));

/** Asks before what was typed is thrown away. */
export function useContactForm({ person, contact, onClose }: ContactFormProps): { form: ReactNode; requestClose: () => void } {
  const state = useAppState();
  const now = useNow();
  const dateId = useId();
  const nextField = useRef<HTMLTextAreaElement>(null);
  const [kind, setKind] = useState<ContactKind>(contact?.kind ?? 'met');
  const [date, setDate] = useState(contact?.date ?? now.date);
  const [note, setNote] = useState(contact?.note ?? '');
  const [next, setNext] = useState<Draft>(() => newDraft({ parentId: person.id }, client.getState()));
  const step = resolve(next, state, now);
  const saved = contact?.note ?? '';
  // Browsers give an empty text for a day that does not exist.
  const canSave = date !== '' && date <= now.date;

  const save = (): void => {
    if (!canSave) return;
    const text = note.trimEnd();
    if (contact) {
      act({ type: 'contact.update', id: contact.id, fields: { kind, date, note: text } }, 'Contact changed');
      return onClose();
    }
    const commands: Command[] = [{ type: 'contact.add', personId: person.id, kind, date, note: text }];
    if (step.title !== '') commands.push(addCommand(next, state, now, { id: newId(), newId }));
    act({ type: 'batch', commands }, commands.length > 1 ? 'Contact logged, next step added' : 'Contact logged');
    onClose();
  };

  const asking = useRef(false);
  const requestClose = (): void => {
    if (asking.current) return;
    if (note.trim() === saved.trim() && next.text.trim() === '') return onClose();
    asking.current = true;
    void confirm({ title: 'Discard unsaved changes?', body: 'What you typed will be lost.', confirmLabel: 'Discard', danger: true }).then((yes) => {
      asking.current = false;
      if (yes) onClose();
    });
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) save();
    else if (event.key === 'Escape') requestClose();
    else return;
    event.preventDefault();
  };

  const form = (
    <form
      className={css.form} aria-label={contact ? 'Edit contact' : 'Log contact'} data-editor={`contact ${contact?.id ?? ''}`} onKeyDown={onKeyDown}
      onSubmit={(event) => { event.preventDefault(); save(); }}
    >
      <div className={css.formTop}>
        <Segmented label="Type of contact" value={kind} onChange={setKind} options={KINDS} />
        <label htmlFor={dateId} className="visually-hidden">Date of contact</label>
        <input id={dateId} type="date" required max={now.date} value={date} onChange={(event) => setDate(event.target.value)} />
      </div>
      <textarea
        data-autofocus="" ref={focusOnce} className={css.noteField} aria-label="What happened" placeholder="What happened?" rows={3} maxLength={DESCRIPTION_LIMIT}
        data-saved={saved} value={note} onChange={(event) => setNote(event.target.value)}
      />
      {!contact && (
        <div className={css.nextField}>
          <span>Next time</span>
          <TitleField
            field={nextField} value={next.text} tokens={step.tokens} marker={null} onMarker={() => {}} label="Next time" placeholder="Send the slides friday"
            onEdit={(text, caret) => setNext((d) => editText(d, text, caret))} onCaret={() => {}} onToken={(token) => setNext((d) => ignore(d, token))}
            onSubmit={save} onKeyDown={() => {}} focus={false}
          />
        </div>
      )}
      <div className={css.formButtons}>
        <Button onClick={requestClose}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={!canSave}>{contact ? 'Save' : 'Log contact'}</Button>
      </div>
    </form>
  );
  return { form, requestClose };
}

/** For the form that opens inside a page; a dialog does this itself. */
const focusOnce = (element: HTMLTextAreaElement | null): void => element?.focus();

export function ContactForm(props: ContactFormProps): ReactNode {
  return useContactForm(props).form;
}

function ContactDialog(props: ContactFormProps): ReactNode {
  const { form, requestClose } = useContactForm(props);
  const name = plainText(props.person.title);
  return (
    <Dialog label={`Log contact with ${name}`} width={480} onClose={requestClose} className={css.contactDialog}>
      <h2>{name}</h2>
      {form}
    </Dialog>
  );
}

/** From a card or menu, without opening the person. */
export function logContact(person: Task): void {
  openCustom((close) => <ContactDialog person={person} onClose={close} />);
}
