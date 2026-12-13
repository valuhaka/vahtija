/**
 * One slip in a typed word, for the header's search (src/client/site-match.ts):
 * a letter added, a letter left out, or two neighbours swapped.
 */

/** Shorter words are left exact: one slip in two letters matches too much. */
const MIN_FUZZY = 3;

/**
 * Whether `w` begins one of `tokens` but for one slip: a letter added, a
 * letter left out, or two letters next to each other swapped ("lvun",
 * "lun" and "lluvn" all find "luvn").
 */
export function nearWord(w: string, tokens: readonly string[]): boolean {
  if (w.length < MIN_FUZZY) return false;
  for (const t of tokens) {
    for (const n of [w.length - 1, w.length, w.length + 1]) {
      if (n < 1 || n > t.length) continue;
      const start = t.slice(0, n);
      // "lun" is not "lu" with a slip: a letter past the end only means the word goes on otherwise.
      if (n < w.length && w.startsWith(start)) continue;
      if (oneSlip(w, start)) return true;
    }
  }
  return false;
}

/** One letter added or left out, or one pair of neighbours swapped; not equal. */
export function oneSlip(a: string, b: string): boolean {
  if (a === b) return false;
  if (a.length === b.length) {
    let i = 0;
    while (a[i] === b[i]) i++;
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  if (long.length - short.length !== 1) return false;
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  return short.slice(i) === long.slice(i + 1);
}
