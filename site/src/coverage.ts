/**
 * The About page's coverage timeline: for each level (and the regional
 * boards, once collected), which stretch of time the database has meetings
 * for, and where only some of the level's regions are in it. Worked out at
 * build time from the first and last meeting of each body (listCoverage).
 */
import type { CoverageSpan } from './db/types.ts';
import { LEVELS, levelOf, type Level } from './levels.ts';

/** Elections in Finland that the timeline marks, by the levels they elect. */
export type ElectionKind = 'parliament' | 'county' | 'municipality' | 'countyMunicipality';

export interface Election {
  date: string;
  kind: ElectionKind;
}

/** Election days (the main day, not advance voting). Add the next ones as they are set. */
export const ELECTIONS: readonly Election[] = [
  { date: '2019-04-14', kind: 'parliament' },
  { date: '2021-06-13', kind: 'municipality' },
  { date: '2022-01-23', kind: 'county' },
  { date: '2023-04-02', kind: 'parliament' },
  { date: '2025-04-13', kind: 'countyMunicipality' },
  { date: '2027-04-18', kind: 'parliament' },
];

/** One stretch of a row: `full` when every region of the level has data for it. */
export interface CoverageSegment {
  from: string;
  to: string;
  /** Regions with data over the whole stretch. */
  regions: number;
  full: boolean;
}

export interface CoverageRow {
  level: Level;
  /** 'board' is a row of its own for the wellbeing counties' regional boards. */
  body: 'main' | 'board';
  /** How many regions the level has (21 wellbeing counties); null when unknown. */
  expected: number | null;
  /** Regions with data up to the row's last meeting. */
  covered: number;
  /** Empty when nothing of the level is collected yet. */
  segments: CoverageSegment[];
  /** The organisations (region slugs) with any data in the row, sorted. */
  organisations: string[];
}

export interface Coverage {
  /** The day the build ran, YYYY-MM-DD. */
  asOf: string;
  /** The x axis, from 1 January of the first year with data to 1 January after asOf. */
  start: string;
  end: string;
  rows: CoverageRow[];
  /** The elections between start and end. */
  elections: Election[];
}

export interface CoverageOptions {
  asOf: string;
  /** How many regions each level has, e.g. the 21 counties of sources.yaml. */
  expected?: Partial<Record<Level, number>>;
  /** Organisations no longer collected: their data ends at their last meeting. */
  stopped?: ReadonlySet<string>;
}

interface OrgSpan {
  first: string;
  end: string;
}

function rowOf(level: Level, body: CoverageRow['body'], spans: readonly CoverageSpan[], options: CoverageOptions): CoverageRow {
  const orgs = new Map<string, { first: string; last: string }>();
  for (const s of spans) {
    const o = orgs.get(s.organisation_slug);
    if (!o) orgs.set(s.organisation_slug, { first: s.first, last: s.last });
    else {
      if (s.first < o.first) o.first = s.first;
      if (s.last > o.last) o.last = s.last;
    }
  }
  const known = options.expected?.[level];
  const expected = known !== undefined || orgs.size > 0 ? Math.max(known ?? 0, orgs.size) : null;
  if (orgs.size === 0) return { level, body, expected, covered: 0, segments: [], organisations: [] };

  // A region still collected counts as covered up to the row's latest meeting:
  // councils meet every month or two, so its own last meeting is only "lately".
  const rowEnd = [...orgs.values()].reduce((m, o) => (o.last > m ? o.last : m), '');
  const spansOf: OrgSpan[] = [...orgs.entries()].map(([slug, o]) => ({
    first: o.first,
    end: options.stopped?.has(slug) ? o.last : rowEnd,
  }));
  const cuts = [...new Set(spansOf.flatMap((o) => [o.first, o.end]))].sort();
  const segments: CoverageSegment[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const from = cuts[i]!;
    const to = cuts[i + 1]!;
    const regions = spansOf.filter((o) => o.first <= from && o.end >= to).length;
    if (regions === 0) continue;
    const full = regions >= (expected ?? 0);
    const prev = segments.at(-1);
    if (prev && prev.to === from && prev.full === full && prev.regions === regions) prev.to = to;
    else segments.push({ from, to, regions, full });
  }
  const covered = spansOf.filter((o) => o.end === rowEnd).length;
  return { level, body, expected, covered, segments, organisations: [...orgs.keys()].sort() };
}

/** The timeline's rows: each level in order, the counties' boards under the counties. */
export function computeCoverage(spans: readonly CoverageSpan[], options: CoverageOptions): Coverage {
  const rows: CoverageRow[] = [];
  for (const level of LEVELS) {
    const own = spans.filter((s) => levelOf(s.kind) === level);
    rows.push(rowOf(level, 'main', own.filter((s) => s.body_kind !== 'board'), options));
    const boards = own.filter((s) => s.body_kind === 'board');
    if (boards.length > 0) rows.push(rowOf(level, 'board', boards, options));
  }
  const firstYear = rows
    .flatMap((r) => r.segments.map((s) => Number(s.from.slice(0, 4))))
    .reduce((m, y) => Math.min(m, y), Number(options.asOf.slice(0, 4)));
  const start = `${firstYear}-01-01`;
  const end = `${Number(options.asOf.slice(0, 4)) + 1}-01-01`;
  const elections = ELECTIONS.filter((e) => e.date >= start && e.date < end);
  return { asOf: options.asOf, start, end, rows, elections };
}

/**
 * What a level's page says about its data in one line (the banner at its
 * top): the year its data starts, and whether only some of its regions have
 * any. Null when the level has no data yet.
 */
export interface LevelCoverage {
  /** The first year with data, e.g. 2019. */
  since: number;
  /** True when some of the level's regions have no data. */
  partial: boolean;
  /** The regions with data (organisation slugs). */
  organisations: string[];
  /** Regions with data up to the last meeting, and how many the level has (null when unknown). */
  covered: number;
  expected: number | null;
}

export function levelCoverage(coverage: Coverage | null | undefined, level: Level): LevelCoverage | null {
  const row = coverage?.rows.find((r) => r.level === level && r.body === 'main');
  const first = row?.segments[0];
  if (!row || !first) return null;
  // Municipalities have no expected count: only the councils collected so far have data.
  const partial = level === 'municipality' || (row.expected !== null && row.covered < row.expected);
  return { since: Number(first.from.slice(0, 4)), partial, organisations: row.organisations, covered: row.covered, expected: row.expected };
}
