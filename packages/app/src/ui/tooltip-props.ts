/**
 * Attributes that give any element a tooltip, with an optional shortcut: `<button {...tip('Edit', 'Ctrl E')}>`.
 * One host in the shell shows them all, so long lists stay cheap.
 */
export function tip(label: string, shortcut?: string): { 'data-tip': string; 'data-tip-keys'?: string } {
  return shortcut === undefined || shortcut === ''
    ? { 'data-tip': label }
    : { 'data-tip': label, 'data-tip-keys': shortcut };
}
