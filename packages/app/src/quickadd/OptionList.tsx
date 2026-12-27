import { useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { Check } from 'lucide-react';
import css from './OptionList.module.css';

export interface Option {
  key: string;
  label: string;
  icon?: ReactNode;
  /** Faint text at the right. */
  hint?: string;
  depth?: number;
  checked?: boolean;
}

interface Props {
  id: string;
  label: string;
  options: readonly Option[];
  active: number;
  onActive: (index: number) => void;
  onPick: (index: number) => void;
}

export const optionId = (listId: string, index: number): string => `${listId}-${index}`;

/** A list worked from a text field, which keeps the focus and points here with aria-activedescendant. */
export function OptionList({ id, label, options, active, onActive, onPick }: Props): ReactNode {
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const box = list.current!;
    const item = box.children[active] as HTMLElement | undefined;
    if (!item) return;
    // Not scrollIntoView, which would also scroll the page behind.
    if (item.offsetTop < box.scrollTop) box.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = item.offsetTop + item.offsetHeight - box.clientHeight;
    }
  }, [active, options]);
  return (
    <ul ref={list} id={id} role="listbox" aria-label={label} className={css.list}>
      {options.map((option, i) => (
        <li
          key={option.key} id={optionId(id, i)} role="option" aria-selected={i === active} className={css.option}
          style={{ paddingLeft: 8 + 20 * (option.depth ?? 0) }}
          onPointerMove={() => { if (i !== active) onActive(i); }}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(i)}
        >
          {option.icon && <span className={css.icon}>{option.icon}</span>}
          <span className={css.label}>{option.label}</span>
          {option.hint && <span className={css.hint}>{option.hint}</span>}
          {option.checked && <Check size={16} aria-label="Current" />}
        </li>
      ))}
    </ul>
  );
}

/** Up, Down and Enter in the field above a list. Says whether the key was used. */
export function listKeys(event: KeyboardEvent, count: number, active: number, onActive: (i: number) => void, onPick: (i: number) => void): boolean {
  if (count === 0 || event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return false;
  if (event.key === 'ArrowDown') onActive((active + 1) % count);
  else if (event.key === 'ArrowUp') onActive((active + count - 1) % count);
  else if (event.key === 'Enter' && active < count) onPick(active);
  else return false;
  event.preventDefault();
  return true;
}
