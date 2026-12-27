import type { ReactNode } from 'react';
import { ChevronRight, Plus, X } from 'lucide-react';
import { IconButton } from '../ui/index.ts';
import type { Anchor } from '../ui/index.ts';
import css from './TaskDialog.module.css';

interface FieldProps {
  label: string;
  icon: ReactNode;
  /** null: not set. */
  value: string | null;
  hint?: string;
  color?: string;
  onOpen: (anchor: Anchor) => void;
  onClear?: () => void;
}

/** A value in the right column of the task dialog that opens a picker. */
export function Field({ label, icon, value, hint, color, onOpen, onClear }: FieldProps): ReactNode {
  if (value === null) {
    return (
      <div className={css.item}>
        <button type="button" className={css.empty} aria-label={`${label}: none`} onClick={(e) => onOpen(e.currentTarget)}>
          {label}<Plus size={16} />
        </button>
      </div>
    );
  }
  return (
    <div className={css.item}>
      <h3>{label}</h3>
      <div className={css.value}>
        <button type="button" aria-label={`${label}: ${value}`} style={{ color }} onClick={(e) => onOpen(e.currentTarget)}>
          {icon}<span>{value}{hint && <small>{hint}</small>}</span>
          {!onClear && <ChevronRight size={16} className={css.arrow} />}
        </button>
        {onClear && <IconButton label={`Remove ${label.toLowerCase()}`} size={24} onClick={onClear}><X size={16} /></IconButton>}
      </div>
    </div>
  );
}

/** One that is worked out and cannot be changed there. */
export function Fact({ label, icon, value }: { label: string; icon: ReactNode; value: string }): ReactNode {
  return (
    <div className={css.item}>
      <h3>{label}</h3>
      <div className={css.fact}>{icon}<span>{value}</span></div>
    </div>
  );
}
