/**
 * A council vote whose counts do not add up to the council's seats is marked
 * to be checked ("Tarkistettava"), like a vote that failed the pipeline's own
 * checks. Substitutes vote in an absent member's place, so a full council's
 * yes, no, blank and absent always come to its seats. Where the minutes leave
 * a count out (no blank or absent total, or a named list of only those
 * present), the known counts can only be checked to lie between the quorum,
 * two thirds of the seats (kuntalaki 103 §, hyvinvointialuelaki 102 §), and
 * the seats: that still catches a board's vote quoted in a council item.
 * Eduskunta has 200 seats and its Speaker does not vote, so 199 or 200, or
 * 198 while a seat stands empty (Ilkka Kanerva's in April 2022). Only councils with a known
 * size are checked, and only in the current term, since the sizes are those
 * of the people tables now: municipal councils from 1 June 2025, county
 * councils from 1 October 2025 (the old county councils sat until then).
 */
import type { VoteSummary } from './db/index.ts';

export const MUNICIPAL_TERM_START = '2025-06-01';
export const COUNTY_TERM_START = '2025-10-01';
const PARLIAMENT = [198, 199, 200];

/** A council's size and the day its current term began. */
export interface CouncilSize {
  seats: number;
  since: string;
}

/** The problem code a mismatch adds (src/render/problems.ts). */
export function headcountProblem(sum: number, seats: number): string {
  return `headcount: sum ${sum}, seats ${seats}`;
}

/** Whether the minutes leave a count out: none stated and, for absent, none named either. */
function partial(v: VoteSummary): boolean {
  return v.counts.yes === null || v.counts.no === null || v.counts.blank === null || v.counts.absent === null || (v.stated_absent === null && !v.tally?.absent);
}

/** Marks the votes in place and returns the ones it marked. `sizes` is keyed by organisation_slug. */
export function checkHeadcounts(votes: readonly VoteSummary[], sizes: ReadonlyMap<string, CouncilSize>): VoteSummary[] {
  const marked: VoteSummary[] = [];
  for (const v of votes) {
    let allowed: readonly number[] | null = null;
    if (v.body_kind === 'plenary' && v.organisation_slug === 'eduskunta') allowed = PARLIAMENT;
    else if (v.body_kind === 'council') {
      const size = sizes.get(v.organisation_slug);
      if (size && v.held_on.slice(0, 10) >= size.since) allowed = [size.seats];
    }
    if (!allowed) continue;
    const sum = (['yes', 'no', 'blank', 'absent'] as const).reduce((s, c) => s + (v.counts[c] ?? 0), 0);
    const seats = allowed[allowed.length - 1]!;
    if (partial(v) && v.body_kind === 'council') {
      if (sum <= seats && sum >= Math.ceil((2 * seats) / 3)) continue;
    } else if (allowed.includes(sum)) continue;
    v.problems = [...v.problems, headcountProblem(sum, seats)];
    v.status = 'needs_review';
    marked.push(v);
  }
  return marked;
}

/**
 * One line per organisation for the build log, most first: how many votes
 * were marked, how many give no absent count (none stated, none named), how
 * many come to more than the seats, and how far short the rest fall.
 * "pirha 10 (no absent 1; short 1×6, 2×3)". Each vote:
 * `just votes debug headcount-votes`.
 */
export function headcountReport(marked: readonly VoteSummary[]): string[] {
  const by = new Map<string, { n: number; noAbsent: number; over: number; short: Map<number, number> }>();
  for (const v of marked) {
    const r = by.get(v.organisation_slug) ?? { n: 0, noAbsent: 0, over: 0, short: new Map<number, number>() };
    r.n += 1;
    const m = /sum (\d+), seats (\d+)/.exec(v.problems.find((p) => p.startsWith('headcount:')) ?? '');
    const gap = m ? Number(m[1]) - Number(m[2]) : 0;
    if (v.stated_absent === null && !v.tally?.absent) r.noAbsent += 1;
    else if (gap > 0) r.over += 1;
    else if (gap < 0) r.short.set(-gap, (r.short.get(-gap) ?? 0) + 1);
    by.set(v.organisation_slug, r);
  }
  return [...by]
    .sort((a, b) => b[1].n - a[1].n)
    .map(([slug, r]) => {
      const short = [...r.short].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([g, n]) => `${g}×${n}`);
      const notes = [r.noAbsent && `no absent ${r.noAbsent}`, r.over && `over ${r.over}`, short.length && `short ${short.join(', ')}`].filter(Boolean);
      return `${slug} ${r.n}${notes.length ? ` (${notes.join('; ')})` : ''}`;
    });
}
