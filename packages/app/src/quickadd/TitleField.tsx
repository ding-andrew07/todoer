import { useLayoutEffect } from 'react';
import type { ClipboardEvent, KeyboardEvent, MouseEvent, ReactNode, RefObject } from 'react';
import type { QuickAddToken } from '@todoer/core';
import { TITLE_LIMIT } from '../data/limits.ts';
import { pastedLines } from './draft.ts';
import css from './TitleField.module.css';

interface Props {
  field: RefObject<HTMLTextAreaElement | null>;
  value: string;
  tokens: readonly QuickAddToken[];
  /** Place in the text that a popup is attached to. */
  marker: number | null;
  onMarker: (element: HTMLElement | null) => void;
  onEdit: (text: string, caret: number) => void;
  /** null while text is selected or the field is left. */
  onCaret: (caret: number | null) => void;
  onToken: (token: QuickAddToken) => void;
  /** Several lines were pasted. `join` puts them into the field as one, which is also what happens without this. */
  onLines?: (lines: string[], join: () => void) => void;
  onSubmit: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  /** What the field is for. Default: the name of a task. */
  label?: string;
  placeholder?: string;
  /** Takes the focus itself; in a dialog the dialog gives it. */
  focus: boolean;
  /** Id of the open popup list and of its current entry. */
  listId?: string;
  activeId?: string;
}

const LINE_BREAKS = /\s*[\r\n\u2028\u2029]+\s*/g;

/**
 * A normal text field over a copy of its text. The copy is invisible except for the background of
 * recognized words, so caret, selection, undo, spelling and input methods are the browser's own.
 */
export function TitleField(props: Props): ReactNode {
  const { field, value, tokens, marker, onMarker, onEdit, onCaret, onToken, onLines, onSubmit, onKeyDown, focus, listId, activeId, label = 'Task name', placeholder = label } = props;

  useFieldValue(field, value);
  useLayoutEffect(() => {
    const element = field.current!;
    element.setSelectionRange(element.value.length, element.value.length);
    if (focus) element.focus();
  }, [field, focus]);

  const report = (element: HTMLTextAreaElement): void =>
    onCaret(element.selectionStart === element.selectionEnd ? element.selectionStart : null);

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    const pasted = event.clipboardData.getData('text/plain');
    if (!/[\r\n]/.test(pasted)) return;
    event.preventDefault();
    const element = event.currentTarget;
    const { selectionStart, selectionEnd } = element;
    const join = (): void => typeText(element, selectionStart, selectionEnd, pasted.trim().replace(LINE_BREAKS, ' '));
    const lines = pastedLines(pasted);
    if (!onLines || lines.length < 2) {
      join();
      return;
    }
    // What stands around the caret belongs to the line next to it.
    lines[0] = value.slice(0, selectionStart) + lines[0]!;
    lines.push(lines.pop()! + value.slice(selectionEnd));
    onLines(lines, join);
  };

  return (
    <div className={css.box}>
      <div className={css.copy} aria-hidden="true">
        {/* Keys by order, not by place in the text: removing elements on every letter would split up the undo steps. */}
        {pieces(value, tokens, marker).map((piece, i) => {
          if (piece.kind === 'marker') return <span key="marker" ref={onMarker} data-marker="" />;
          return piece.token === null ? piece.text : <mark key={i} data-token={piece.token} className={css.mark}>{piece.text}</mark>;
        })}
        {/* Gives an empty field its line. */}
        {'\u200b'}
      </div>
      <textarea
        ref={field} data-autofocus={focus ? undefined : ''} className={css.field} rows={1} defaultValue="" maxLength={TITLE_LIMIT}
        aria-label={label} placeholder={placeholder} autoComplete="off" enterKeyHint="done"
        aria-autocomplete="list" aria-controls={listId} aria-activedescendant={activeId}
        onChange={(event) => {
          const { value: text, selectionEnd } = event.target;
          // Phone keyboards may report Enter only as this.
          const { inputType } = event.nativeEvent as InputEvent;
          if (inputType === 'insertLineBreak' || inputType === 'insertParagraph') {
            event.target.value = value;
            onSubmit();
            return;
          }
          const line = text.replace(LINE_BREAKS, ' ');
          // The clipboard of a phone keyboard types its text instead of pasting it.
          const lines = line === text || !onLines ? [] : pastedLines(text);
          if (lines.length > 1) {
            event.target.value = value;
            onLines!(lines, () => onEdit(line, line.length));
            return;
          }
          if (line !== text) event.target.value = line;
          onEdit(line, line === text ? selectionEnd : line.length);
        }}
        onKeyDown={(event) => {
          // 229 is Enter that ends an input method's composition in Safari.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          onKeyDown(event);
          if (event.defaultPrevented || event.key !== 'Enter') return;
          event.preventDefault();
          if (!event.repeat) onSubmit();
        }}
        onSelect={(event) => report(event.currentTarget)}
        onBlur={() => onCaret(null)}
        onFocus={(event) => report(event.currentTarget)}
        onPaste={onPaste}
        onClick={(event) => {
          const { selectionStart, selectionEnd } = event.currentTarget;
          const token = selectionStart === selectionEnd ? tokenAt(event, tokens) : undefined;
          if (token) onToken(token);
        }}
        onMouseMove={(event) => {
          event.currentTarget.style.cursor = event.buttons === 0 && tokenAt(event, tokens) ? 'pointer' : '';
        }}
      />
    </div>
  );
}

/** The recognized words under the mouse, in a field that lies over a copy with marks. */
export function tokenAt(event: MouseEvent<HTMLElement>, tokens: readonly QuickAddToken[]): QuickAddToken | undefined {
  const marks = event.currentTarget.parentElement!.querySelectorAll<HTMLElement>('[data-token]');
  for (const mark of marks) {
    const hit = [...mark.getClientRects()].some((r) =>
      event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom);
    if (hit) return tokens[Number(mark.dataset.token)];
  }
  return undefined;
}

/** Text with its recognized words marked. */
export const Marked = ({ text, tokens }: { text: string; tokens: readonly QuickAddToken[] }): ReactNode =>
  pieces(text, tokens, null).map((piece, i) => (piece.kind === 'text' && piece.token !== null
    ? <mark key={i} data-token={piece.token} className={css.mark}>{piece.text}</mark> : piece.kind === 'text' && piece.text));

/**
 * For a field with `defaultValue=""`. React's own `value` rewrites the content of a textarea on every
 * key, which makes the browser undo single letters instead of what was typed in one go.
 */
export function useFieldValue(field: RefObject<HTMLTextAreaElement | null>, value: string): void {
  useLayoutEffect(() => {
    if (field.current && field.current.value !== value) field.current.value = value;
  }, [field, value]);
}

type Piece = { kind: 'marker' } | { kind: 'text'; text: string; token: number | null };

function pieces(text: string, tokens: readonly QuickAddToken[], marker: number | null): Piece[] {
  const stops = new Set([0, text.length, ...tokens.flatMap((t) => [t.start, t.end])]);
  if (marker !== null) stops.add(marker);
  const sorted = [...stops].sort((a, b) => a - b);
  return sorted.flatMap((start, i): Piece[] => {
    const token = tokens.findIndex((t) => t.start <= start && start < t.end);
    const part = text.slice(start, sorted[i + 1] ?? start);
    return [
      ...(start === marker ? [{ kind: 'marker' as const }] : []),
      ...(part === '' ? [] : [{ kind: 'text' as const, text: part, token: token < 0 ? null : token }]),
    ];
  });
}

/** Replaces part of the text as if it were typed, so Ctrl+Z in the field takes it back. */
export function typeText(field: HTMLTextAreaElement, start: number, end: number, text: string): void {
  field.focus();
  field.setSelectionRange(start, end);
  if (document.execCommand('insertText', false, text)) return;
  field.setRangeText(text, start, end, 'end');
  field.dispatchEvent(new Event('input', { bubbles: true }));
}
