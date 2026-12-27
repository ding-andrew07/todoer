/** File names for projects that work on Windows, macOS and Linux. */

const MAX_BYTES = 180;
const RESERVED = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?=\s*(?:\.|$))/i;

/** Names with the same key are the same file on Windows and macOS. */
export const nameKey = (name: string): string => name.normalize('NFC').toUpperCase().normalize('NFC');

export function safeName(projectName: string): string {
  // Noncharacters too: U+10FFFF in a path makes Node itself crash on Windows.
  let name = projectName.normalize('NFC').replace(/[<>:"/\\|?*\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Noncharacter_Code_Point}]+/gu, '-').replace(/\s+/g, ' ');
  while (Buffer.byteLength(name) > MAX_BYTES) name = Array.from(name).slice(0, -1).join('');
  // Windows drops dots and spaces at the end; a dot in front hides the file elsewhere.
  name = name.replace(/[. ]+$/, '').replace(/^[. ]+/, '');
  if (name === '' || /^-+$/.test(name)) name = 'Project';
  return RESERVED.test(name) ? `_${name}` : name;
}

/** The first of "Name.md", "Name (2).md", ... for which `isFree` is true. */
export function freeName(base: string, isFree: (key: string, name: string) => boolean): string {
  for (let n = 1; ; n++) {
    const name = n === 1 ? `${base}.md` : `${base} (${n}).md`;
    if (isFree(nameKey(name), name)) return name;
  }
}

/** Whether a file already has the name it should have, apart from a number that sets it apart from others. */
export function fitsName(name: string, base: string): boolean {
  return name.startsWith(base) && /^(?: \(\d+\))?\.md$/.test(name.slice(base.length));
}
