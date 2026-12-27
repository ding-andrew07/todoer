/** Inline Markdown as data. Never HTML: whatever is not recognized stays text. */
export type Inline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong' | 'em' | 'del'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] };

const PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** The address when it is safe to open, else null. */
export function safeHref(url: string): string | null {
  // Browsers drop control characters inside addresses, so "java\nscript:" must not get through.
  if (/[\u0000-\u0020\u007f]/.test(url)) return null;
  try {
    const parsed = new URL(url);
    return PROTOCOLS.has(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}

const CODE = /^(`+)([^`]|[^`][^]*?[^`])\1(?!`)/;
const LINK = /^\[((?:\\.|[^\\[\]]|\[[^[\]]*\])+)\]\(\s*<?([^\s()<>]*(?:\([^\s()<>]*\)[^\s()<>]*)*)>?(?:\s+"[^"]*")?\s*\)/;
const BARE_URL = /^(?:https?:\/\/|mailto:)[^\s<>`]+/i;
const ESCAPE = /^\\([!-/:-@[-`{-~])/;
const MARKERS = [
  { mark: '**', type: 'strong' }, { mark: '__', type: 'strong' }, { mark: '~~', type: 'del' },
  { mark: '*', type: 'em' }, { mark: '_', type: 'em' },
] as const;
const MAX_DEPTH = 6;

const isWord = (ch: string | undefined): boolean => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);
const isSpace = (ch: string | undefined): boolean => ch === undefined || /\s/.test(ch);

/** Punctuation after an address belongs to the sentence, and so does a bracket it did not open. */
function trimUrl(url: string): string {
  let end = url.length;
  for (; end > 0; end--) {
    const ch = url[end - 1]!;
    if (/[.,;:!?'"*_~\]]/.test(ch)) continue;
    const text = url.slice(0, end);
    if (ch === ')' && text.split(')').length > text.split('(').length) continue;
    break;
  }
  return url.slice(0, end);
}

/** Index of the closing marker, or -1. Skips code, and longer runs of the same character. */
function closing(text: string, from: number, mark: string): number {
  const ch = mark[0]!;
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
    } else if (text[i] === '`') {
      const code = CODE.exec(text.slice(i));
      if (code) i += code[0].length - 1;
    } else if (text[i] === ch) {
      let run = 1;
      while (text[i + run] === ch) run++;
      const fits = run === mark.length || run > 2;
      if (fits && i > from && !isSpace(text[i - 1]) && !(ch === '_' && isWord(text[i + run]))) {
        return i + run - mark.length;
      }
      i += run - 1;
    }
  }
  return -1;
}

export function parseInline(text: string): Inline[] {
  return parse(text, 0, false);
}

function parse(text: string, depth: number, inLink: boolean): Inline[] {
  const out: Inline[] = [];
  let plain = '';
  const push = (node: Inline): void => {
    if (plain !== '') out.push({ type: 'text', text: plain });
    plain = '';
    out.push(node);
  };
  // A marker without an end stays without one, however often it comes up again.
  const unclosed = new Set<string>();

  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (!'\\`[*_~hHmM'.includes(ch)) {
      plain += ch;
      i++;
      continue;
    }
    const rest = text.slice(i);
    const escaped = ch === '\\' ? ESCAPE.exec(rest) : null;
    if (escaped) {
      plain += escaped[1]!;
      i += 2;
      continue;
    }
    const code = ch === '`' ? CODE.exec(rest) : null;
    if (code) {
      push({ type: 'code', text: code[2]!.replace(/^ (.*\S.*) $/s, '$1') });
      i += code[0].length;
      continue;
    }
    if (ch === '`') {
      const run = /^`+/.exec(rest)![0];
      plain += run;
      i += run.length;
      continue;
    }
    const link = ch === '[' && !inLink && depth < MAX_DEPTH ? LINK.exec(rest) : null;
    const target = link ? safeHref(link[2]!) : null;
    if (link && target !== null) {
      push({ type: 'link', href: target, children: parse(link[1]!, depth + 1, true) });
      i += link[0].length;
      continue;
    }
    const bare = !inLink && 'hHmM'.includes(ch) && !isWord(text[i - 1]) ? BARE_URL.exec(rest) : null;
    const url = bare ? trimUrl(bare[0]) : '';
    const href = url === '' ? null : safeHref(url);
    if (href !== null && !/^(?:https?:\/\/|mailto:)$/i.test(url)) {
      push({ type: 'link', href, children: [{ type: 'text', text: url }] });
      i += url.length;
      continue;
    }
    const marker = depth < MAX_DEPTH ? MARKERS.find(({ mark }) => rest.startsWith(mark)) : undefined;
    if (marker && !unclosed.has(marker.mark)) {
      const { mark, type } = marker;
      const start = i + mark.length;
      const opens = !isSpace(text[start]) && !(ch === '_' && isWord(text[i - 1]));
      const end = opens ? closing(text, start, mark) : -1;
      if (end > start) {
        push({ type, children: parse(text.slice(start, end), depth + 1, inLink) });
        i = end + mark.length;
        continue;
      }
      if (opens) unclosed.add(mark);
      plain += mark;
      i = start;
      continue;
    }
    plain += ch;
    i++;
  }
  if (plain !== '') out.push({ type: 'text', text: plain });
  return out;
}

/** The text without its formatting, for labels and window titles. */
export function plainText(text: string): string {
  const flat = (nodes: Inline[]): string =>
    nodes.map((n) => ('children' in n ? flat(n.children) : n.text)).join('');
  return flat(parseInline(text));
}
