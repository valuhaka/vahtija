/**
 * A council vote whose counts do not add up to the council's seats is marked
 * to be checked ("Tarkistettava"), like a vote that failed the pipeline's own
 * checks. Substitutes vote in an absent member's place, so a full council's
 * yes, no, blank and absent always come to its seats. Eduskunta has 200 seats
 * and its Speaker does not vote, so 199 or 200. Only councils with a known
 * size are checked, and only in the current term (from 1 June 2025), since the
 * sizes are those of the people tables now.
 */
import type { VoteSummary } from './db/index.ts';

export const TERM_START = '2025-06-01';
const PARLIAMENT = [199, 200];

/** The problem code a mismatch adds (src/render/problems.ts). */
export function headcountProblem(sum: number, seats: number): string {
  return `headcount: sum ${sum}, seats ${seats}`;
}

/**
 * Marks the votes in place. `seats` gives each region's council size by
 * its slug (organisation_slug).
 */
export function checkHeadcounts(votes: readonly VoteSummary[], seats: ReadonlyMap<string, number>): number {
  let marked = 0;
  for (const v of votes) {
    let allowed: readonly number[] | null = null;
    if (v.body_kind === 'plenary' && v.organisation_slug === 'eduskunta') allowed = PARLIAMENT;
    else if (v.body_kind === 'council' && v.held_on.slice(0, 10) >= TERM_START) {
      const n = seats.get(v.organisation_slug);
      if (n) allowed = [n];
    }
    if (!allowed) continue;
    const sum = (['yes', 'no', 'blank', 'absent'] as const).reduce((s, c) => s + (v.counts[c] ?? 0), 0);
    if (allowed.includes(sum)) continue;
    v.problems = [...v.problems, headcountProblem(sum, allowed[allowed.length - 1]!)];
    v.status = 'needs_review';
    marked += 1;
  }
  return marked;
}
