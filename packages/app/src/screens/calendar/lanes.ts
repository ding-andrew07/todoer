/** Which tasks of a day are drawn beside each other because their times are too close. */
export interface Lane {
  lane: number;
  /** How many share the width. */
  of: number;
}

/** `starts` are minutes in ascending order; each takes up `length` minutes. */
export function lanes(starts: readonly number[], length: number): Lane[] {
  const out: Lane[] = [];
  /** Where each lane of the present bunch is free again. */
  let free: number[] = [];
  let first = 0;
  const close = (): void => {
    for (let i = first; i < out.length; i++) out[i]!.of = free.length;
  };
  for (const start of starts) {
    if (free.every((end) => end <= start)) {
      close();
      first = out.length;
      free = [];
    }
    const open = free.findIndex((end) => end <= start);
    const lane = open < 0 ? free.length : open;
    free[lane] = start + length;
    out.push({ lane, of: 1 });
  }
  close();
  return out;
}
