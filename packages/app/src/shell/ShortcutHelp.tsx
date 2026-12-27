import { useState } from 'react';
import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { Dialog, IconButton, Keys } from '../ui/index.ts';
import { formatKeys, SHORTCUT_IDS, shortcutEntry } from './shortcut-catalog.ts';
import css from './ShortcutHelp.module.css';

interface Line {
  group: string;
  label: string;
  /** Every way to press it, for display. */
  keys: string[];
}

/** Keys that dialogs, menus and fields handle themselves, so they are not in the catalog. */
const BUILT_IN: Line[] = [
  { group: 'Dialogs and menus', label: 'Close', keys: ['Esc'] },
  { group: 'Dialogs and menus', label: 'Move in a menu', keys: ['↑', '↓'] },
  { group: 'Dialogs and menus', label: 'Pick', keys: ['Enter'] },
];

const LINES: Line[] = [
  ...SHORTCUT_IDS.map((id) => {
    const { group, label, keys } = shortcutEntry(id);
    return { group, label, keys: keys.map(formatKeys) };
  }),
  ...BUILT_IN,
];

export function ShortcutHelp({ onClose }: { onClose: () => void }): ReactNode {
  const [filter, setFilter] = useState('');
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const lines = LINES.filter((line) => {
    const text = `${line.group} ${line.label} ${line.keys.join(' ')}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  const groups = [...new Set(lines.map((l) => l.group))];
  return (
    <Dialog label="Keyboard shortcuts" onClose={onClose} width={720} height={640} className={css.dialog}>
      <header className={css.head}>
        <h2>Keyboard shortcuts</h2>
        <IconButton label="Close" onClick={onClose}><X size={20} /></IconButton>
      </header>
      <input
        type="search" data-autofocus="" className={css.filter} aria-label="Find a shortcut" placeholder="Find a shortcut"
        value={filter} onChange={(e) => setFilter(e.target.value)}
      />
      <div className={css.columns} role="region" aria-label="Shortcuts" tabIndex={0}>
        {groups.map((group) => (
          <section key={group} aria-label={group}>
            <h3>{group}</h3>
            <dl>
              {lines.filter((l) => l.group === group).map((l) => (
                <div key={l.label}>
                  <dt>{l.label}</dt>
                  <dd><Keys keys={l.keys.join(' or ')} /></dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        {lines.length === 0 && <p>No shortcut matches.</p>}
      </div>
    </Dialog>
  );
}
