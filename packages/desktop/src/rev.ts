import { createHash } from 'node:crypto';

/** Short hash of a file as core renders it, that is without the rev line. */
export const revOf = (rendered: string): string => createHash('sha256').update(rendered).digest('hex').slice(0, 12);

/** Core's front matter is always "---", id, name, "---". */
export function addRev(rendered: string): string {
  const at = rendered.indexOf('\n---\n') + 1;
  return `${rendered.slice(0, at)}rev: ${revOf(rendered)}\n${rendered.slice(at)}`;
}

export interface FileText {
  rev: string | null;
  /** The text for core. The rev line is left empty, so line numbers stay those of the file. */
  text: string;
  /** The file is exactly as some version of the app wrote it, apart from the kind of line breaks. */
  untouched: boolean;
}

export function splitRev(raw: string): FileText {
  // Odd entries are the line breaks.
  const parts = raw.replace(/^\uFEFF/, '').split(/(\r\n|\r|\n)/);
  let rev: string | null = null;
  const revLines = new Set<number>();
  let i = 0;
  while (i < parts.length && parts[i]!.trim() === '') i += 2;
  if (parts[i]?.trimEnd() === '---') {
    for (i += 2; i < parts.length && parts[i]!.trimEnd() !== '---'; i += 2) {
      const line = parts[i]!.trim();
      if (line !== '' && !/^(?:#(?!#)|\w+\s*:)/.test(line)) break;
      const m = /^rev\s*:\s*(.*)$/i.exec(line);
      if (!m) continue;
      revLines.add(i);
      const value = m[1]!.replace(/^(["'])(.*)\1$/, '$2');
      if (rev === null && /^[0-9a-f]{12}$/.test(value)) rev = value;
    }
  }
  const text = parts.map((part, at) => (revLines.has(at) ? '' : part)).join('');
  const rendered = parts.filter((_, at) => at % 2 === 0 && !revLines.has(at)).join('\n');
  return { rev, text, untouched: rev !== null && revLines.size === 1 && revOf(rendered) === rev };
}
