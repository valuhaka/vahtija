/**
 * The seat figures at the top of the Parties page: Eduskunta's plenary hall
 * seat by seat, and each wellbeing services county council as a block of
 * councillors over its county on a map of Finland. render/seat-figures.ts
 * draws them; this file works out who sits where and in what colour.
 *
 * Both are drawn from data/ (refreshed by scripts/figures-data.ts):
 * data/eduskunta-seating.json is Eduskunta's own seating table, and
 * data/hyvinvointialueet.json the county boundaries of Statistics Finland.
 * Who sits in each county council comes from the people tables, i.e. the
 * 2025 county election results (pipeline/elections.py).
 */
import { existsSync, readFileSync } from 'node:fs';
import type { Party, Person } from './db/index.ts';
import type { PartyBook } from './parties.ts';
import { PARTY_ORDER, partyGroup } from './party-colours.ts';

/** data/eduskunta-seating.json */
export interface SeatingFile {
  source: string;
  fetched_on: string;
  seats: { seat: number; eduskunta_id: string; name: string; party: string | null; minister: boolean }[];
}

/** data/hyvinvointialueet.json: paths and anchors already in figure units; a council's anchor is its seat city. */
export interface CountyMapFile {
  source: string;
  fetched_on: string;
  width: number;
  height: number;
  regions: { code: string; slug: string | null; name_fi: string; name_sv: string | null; seat?: string | null; anchor: [number, number]; path: string }[];
}

/**
 * data/kunnat.json: every municipality on the same scale as the counties,
 * with its wellbeing county (organisation slug; null for Helsinki's and
 * Åland's) and its bounding box, so a municipality's page can zoom in on
 * its county. Åland's municipalities have no slug.
 */
export interface MunicipalityMapFile {
  source: string;
  fetched_on: string;
  width: number;
  height: number;
  regions: {
    code: string;
    slug: string | null;
    county: string | null;
    name_fi: string;
    name_sv: string | null;
    anchor: [number, number];
    box: [number, number, number, number];
    path: string;
  }[];
}

export interface FigureData {
  seating: SeatingFile | null;
  map: CountyMapFile | null;
  municipalities: MunicipalityMapFile | null;
}

export function loadFigureData(dir: string): FigureData {
  const read = <T>(file: string): T | null => {
    const path = `${dir}/${file}`;
    return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null;
  };
  return {
    seating: read<SeatingFile>('eduskunta-seating.json'),
    map: read<CountyMapFile>('hyvinvointialueet.json'),
    municipalities: read<MunicipalityMapFile>('kunnat.json'),
  };
}

export { NO_PARTY, OTHER_COLOUR, PARTY_COLOURS, PARTY_ORDER, partyColour } from './party-colours.ts';

/** One seat in a figure. */
export interface FigureSeat {
  name: string;
  /** The person's page, when there is one. */
  slug: string | null;
  party: Party | null;
  /** Eduskunta's seat number (0 is the Speaker's chair); null in a council. */
  seat: number | null;
  /**
   * Outlined in the figure: a minister in Eduskunta, a member of the board
   * (aluehallitus, kunnanhallitus) on a council.
   */
  board?: boolean;
}

/** Seats ordered party by party, left to right; within a party, by name. */
export function byParty(seats: readonly FigureSeat[]): FigureSeat[] {
  const rank = (p: Party | null) => {
    if (!p) return PARTY_ORDER.length + 1;
    const i = PARTY_ORDER.indexOf(p.slug);
    return i < 0 ? PARTY_ORDER.length : i;
  };
  const collator = new Intl.Collator('fi');
  return [...seats].sort(
    (a, b) =>
      rank(a.party) - rank(b.party) ||
      collator.compare(a.party?.name_fi ?? '', b.party?.name_fi ?? '') ||
      collator.compare(a.name, b.name),
  );
}

/** How many seats each party has, most first. */
export function partyTally(seats: readonly FigureSeat[]): { party: Party | null; seats: number }[] {
  const counts = new Map<string, { party: Party | null; seats: number }>();
  for (const s of byParty(seats)) {
    const key = s.party?.slug ?? '';
    const c = counts.get(key);
    if (c) c.seats += 1;
    else counts.set(key, { party: s.party, seats: 1 });
  }
  return [...counts.values()].sort((a, b) => b.seats - a.seats || (a.party ? 0 : 1) - (b.party ? 0 : 1));
}

/**
 * How many seats each party has, in the order the figure shows them from
 * left to right: in Eduskunta's hall by where the party's seats are on
 * average, on a council in the figure's own party order (byParty).
 */
export function partyTallyLeftToRight(seats: readonly FigureSeat[]): { party: Party | null; seats: number }[] {
  const tally = partyTally(seats);
  const key = (p: Party | null) => p?.slug ?? '';
  if (seats.some((s) => s.seat !== null && s.seat > 0)) {
    const xs = new Map(hallLayout(1000).seats.map((p) => [p.seat, p.x]));
    const sum = new Map<string, { x: number; n: number }>();
    for (const s of seats) {
      const x = s.seat !== null ? xs.get(s.seat) : undefined;
      if (x === undefined || s.seat === 0) continue;
      const c = sum.get(key(s.party)) ?? { x: 0, n: 0 };
      c.x += x;
      c.n += 1;
      sum.set(key(s.party), c);
    }
    const mean = (p: Party | null) => {
      const c = sum.get(key(p));
      return c ? c.x / c.n : Infinity;
    };
    return tally.sort((a, b) => mean(a.party) - mean(b.party));
  }
  const order = [...new Set(byParty(seats).map((s) => key(s.party)))];
  return tally.sort((a, b) => order.indexOf(key(a.party)) - order.indexOf(key(b.party)));
}

/**
 * Eduskunta's seats in seat-number order: the party is the one Eduskunta's
 * seating table gives (the MP's parliamentary group now), the name and page
 * those of the person with that Eduskunta id in the people tables.
 */
export function parliamentSeats(seating: SeatingFile, people: readonly Person[], book: PartyBook): FigureSeat[] {
  const byId = new Map<string, Person>();
  for (const p of people) {
    for (const id of p.identifiers) if (id.scheme === 'eduskunta') byId.set(id.value, p);
  }
  return seating.seats.map((s) => {
    const person = byId.get(s.eduskunta_id);
    return {
      name: person?.display_name ?? s.name,
      slug: person?.slug ?? null,
      party: partyGroup(book.find(s.party) ?? person?.party ?? null),
      seat: s.seat,
      board: s.minister,
    };
  });
}

/**
 * Each county council's councillors (current seats, deputies left out), by
 * organisation slug; with `kind` 'municipality', each municipal council's.
 * Where the election results are imported for a council its elected
 * members are used, otherwise the people seen voting in it. Councillors who
 * also sit on the board are flagged `board`.
 */
export function councilSeats(
  people: readonly Person[],
  book: PartyBook,
  kind: 'county' | 'municipality' = 'county',
): Map<string, FigureSeat[]> {
  const boards = currentSeats(people, book, kind, 'board');
  const out = new Map<string, FigureSeat[]>();
  for (const [slug, council] of currentSeats(people, book, kind, 'council')) {
    const board = boards.get(slug);
    for (const [id, s] of council) if (board?.has(id)) s.board = true;
    out.set(slug, byParty([...council.values()]));
  }
  return out;
}

/**
 * Board members (aluehallitus, kunnanhallitus) who hold no seat on their
 * council, by organisation slug: a board is elected by the council and may
 * take members from outside it. They are listed beside the council figure.
 */
export function boardOutsiders(
  people: readonly Person[],
  book: PartyBook,
  kind: 'county' | 'municipality' = 'county',
): Map<string, FigureSeat[]> {
  const councils = currentSeats(people, book, kind, 'council');
  const out = new Map<string, FigureSeat[]>();
  for (const [slug, board] of currentSeats(people, book, kind, 'board')) {
    const council = councils.get(slug);
    const outside = [...board].filter(([id]) => !council?.has(id)).map(([, s]) => ({ ...s, board: true }));
    if (outside.length > 0) out.set(slug, byParty(outside));
  }
  return out;
}

/**
 * Who holds a current seat (not a deputy's) on each organisation's council
 * or board, by person id. A seat from the election results outranks the
 * seats derived from ballots, so where an organisation has election seats
 * only those count. A board's seats come from ballots alone: whoever voted
 * in its latest named vote (pipeline/people.py).
 */
function currentSeats(
  people: readonly Person[],
  book: PartyBook,
  kind: 'county' | 'municipality',
  body: 'council' | 'board',
): Map<string, Map<number, FigureSeat>> {
  const found = new Map<string, { election: Map<number, FigureSeat>; other: Map<number, FigureSeat> }>();
  for (const person of people) {
    for (const seat of person.seats) {
      if (seat.organisation_kind !== kind || !seat.organisation_slug || seat.ends_on !== null || seat.role === 'deputy') continue;
      // A seat with no known body is counted as a council seat.
      if ((seat.body_kind ?? 'council') !== body) continue;
      let org = found.get(seat.organisation_slug);
      if (!org) found.set(seat.organisation_slug, (org = { election: new Map(), other: new Map() }));
      const party = partyGroup(seat.party ?? person.party);
      const entry: FigureSeat = {
        name: person.display_name,
        slug: person.slug,
        party: party ? (book.bySlug.get(party.slug) ?? party) : null,
        seat: null,
      };
      (seat.source === 'election' ? org.election : org.other).set(person.id, entry);
    }
  }
  const out = new Map<string, Map<number, FigureSeat>>();
  for (const [slug, org] of found) out.set(slug, org.election.size > 0 ? org.election : org.other);
  return out;
}

/**
 * The party with the most seats on a council, which colours its
 * municipality on the map; null when the council is empty or its largest
 * group has no party (a local list). A tie goes to the party first in
 * partyTally's order.
 */
export function largestParty(seats: readonly FigureSeat[]): { party: Party | null; seats: number } | null {
  const [first] = partyTally(seats);
  return first ?? null;
}

// --- Layout ---------------------------------------------------------------------

/**
 * Eduskunta's plenary hall, seat by seat, drawn as Wikipedia's seating
 * diagram draws it (Commons, Eduskunta_istumajärjestys_2023.svg): eight
 * curved rows facing the Speaker, cut by three aisles into four sectors.
 * Seats are numbered from the front row, each row from the left of the
 * figure to the right. HALL_ROWS are the first seat numbers of each row and
 * HALL_SECTORS how many of the row's seats sit in each sector, left to
 * right; both read off Eduskunta's seating table and the Commons diagram.
 * The back row has no outer sectors.
 */
export const HALL_ROWS = [1, 17, 39, 65, 97, 127, 156, 182] as const;
export const HALL_SECTORS: readonly (readonly [number, number, number, number])[] = [
  [5, 3, 3, 5],
  [7, 4, 4, 7],
  [8, 5, 5, 8],
  [10, 6, 6, 10],
  [8, 7, 7, 8],
  [7, 8, 8, 6],
  [4, 9, 9, 4],
  [0, 9, 9, 0],
];
const SEATS_IN_HALL = 199;

/**
 * The hall's shape, in units of the distance between rows. The rows are arcs
 * around a centre well below the Speaker, so the hall is a fan of about 130
 * degrees rather than a half circle. Seats along a row are SEAT_STEP apart;
 * each sector starts at its aisle and runs outwards from it: the two middle
 * sectors from the middle aisle, the outer two from the side aisles.
 */
const FRONT_RADIUS = 5;
const SEAT_STEP = 0.53;
/** Angle of the side aisles from the middle one, and each aisle's half width. */
const SIDE_AISLE = (28 * Math.PI) / 180;
const AISLE_HALF = 0.5;

export interface PlacedSeat {
  seat: number;
  x: number;
  y: number;
}

/** Seat positions in a box of `width`; seat 0 is the Speaker's chair. */
export function hallLayout(width: number): { seats: PlacedSeat[]; height: number; r: number } {
  // In hall units first, with the centre at the origin and y pointing up.
  const raw: { seat: number; x: number; y: number }[] = [];
  HALL_ROWS.forEach((start, i) => {
    const radius = FRONT_RADIUS + i;
    const step = SEAT_STEP / radius;
    const off = Math.asin(AISLE_HALF / radius);
    const [left, midLeft, midRight, right] = HALL_SECTORS[i]!;
    // Angles from straight ahead (the middle aisle), positive to the left.
    const angles: number[] = [];
    for (let k = left - 1; k >= 0; k--) angles.push(SIDE_AISLE + off + k * step);
    for (let k = midLeft - 1; k >= 0; k--) angles.push(off + k * step);
    for (let k = 0; k < midRight; k++) angles.push(-(off + k * step));
    for (let k = 0; k < right; k++) angles.push(-(SIDE_AISLE + off + k * step));
    const end = HALL_ROWS[i + 1] ?? SEATS_IN_HALL + 1;
    if (angles.length !== end - start) throw new Error(`hall row ${i + 1}: ${angles.length} seats, expected ${end - start}`);
    angles.forEach((a, k) => raw.push({ seat: start + k, x: -radius * Math.sin(a), y: radius * Math.cos(a) }));
  });
  raw.push({ seat: 0, x: 0, y: FRONT_RADIUS * 0.55 });
  // Fit to the width: a seat's circle is a little under the seat step.
  const rUnits = SEAT_STEP * 0.42;
  const minX = Math.min(...raw.map((s) => s.x)) - rUnits;
  const maxX = Math.max(...raw.map((s) => s.x)) + rUnits;
  const minY = Math.min(...raw.map((s) => s.y)) - rUnits;
  const maxY = Math.max(...raw.map((s) => s.y)) + rUnits;
  const pad = 4;
  const scale = (width - 2 * pad) / Math.max(maxX - minX, 2 * Math.max(maxX, -minX));
  const cx = width / 2;
  const seats = raw.map((s) => ({ seat: s.seat, x: cx + s.x * scale, y: pad + (maxY - s.y) * scale }));
  return { seats, height: (maxY - minY) * scale + 2 * pad, r: rUnits * scale };
}

/** A seat on an arc, in layout units: angle from straight ahead, positive to the left. */
interface ArcSeat {
  x: number;
  y: number;
  angle: number;
  radius: number;
}

/**
 * Rows of seats, `counts[i]` of them spread evenly over an arc of `span`
 * radians at `radii[i]`, centred straight ahead. Ordered left to right
 * across the rows, the front row first where two seats line up, the way a
 * parliament chart hands out seats party by party.
 */
function arcRows(counts: readonly number[], radii: readonly number[], span: number): ArcSeat[] {
  const out: ArcSeat[] = [];
  counts.forEach((n, i) => {
    const radius = radii[i]!;
    for (let j = 0; j < n; j++) {
      const angle = span / 2 - ((j + 0.5) * span) / n;
      out.push({ x: -radius * Math.sin(angle), y: radius * Math.cos(angle), angle, radius });
    }
  });
  return out.sort((a, b) => b.angle - a.angle || a.radius - b.radius);
}

/** `n` split in proportion to `weights`, by largest remainder. */
function share(n: number, weights: readonly number[]): number[] {
  const total = weights.reduce((a, b) => a + b, 0);
  const raw = weights.map((w) => (n * w) / total);
  const parts = raw.map(Math.floor);
  let left = n - parts.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (left <= 0) break;
    parts[i]! += 1;
    left -= 1;
  }
  return parts;
}

/** Seats along a council's rows, in row spacings; councils are drawn as half circles. */
const COUNCIL_STEP = 1.1;

/** The radii of a council chart's rows: the empty middle grows with the chart, about two fifths of its radius. */
function councilRadii(rows: number): number[] {
  const front = Math.max(1.6, (2 * (rows - 1)) / 3 + 1);
  return Array.from({ length: rows }, (_, i) => front + i);
}

/**
 * A council as a half circle of `n` seats in rows, Wikipedia's parliament
 * charts' way: the fewest rows that hold everyone, each row as full as the
 * others. Ordered left to right, so seats handed out party by party give
 * each party a wedge. In a box `scale` units per row spacing.
 */
export function councilLayout(n: number, scale = 20): { seats: { x: number; y: number }[]; width: number; height: number; r: number } {
  const capacity = (r: number) => Math.max(1, Math.floor((Math.PI * r) / COUNCIL_STEP));
  let rows = 1;
  while (councilRadii(rows).map(capacity).reduce((a, b) => a + b, 0) < n) rows += 1;
  const radii = councilRadii(rows);
  const outer = radii.at(-1)! + 0.5;
  const toBox = (x: number, y: number) => ({ x: (x + outer) * scale, y: (outer - y) * scale });
  const seats = arcRows(share(n, radii.map(capacity)), radii, Math.PI).map((p) => toBox(p.x, p.y));
  const r = 0.36;
  return { seats, width: 2 * outer * scale, height: (outer + r) * scale + 2, r: r * scale };
}

/** A council's block: `n` squares in rows of `columns`, in figure units. */
export const BLOCK = { cell: 5.4, gap: 1, columns: 10 } as const;

export function blockSize(n: number): { w: number; h: number } {
  const rows = Math.ceil(n / BLOCK.columns);
  const cols = Math.min(n, BLOCK.columns);
  return { w: cols * BLOCK.cell + (cols - 1) * BLOCK.gap, h: rows * BLOCK.cell + (rows - 1) * BLOCK.gap };
}

export interface PlacedBlock {
  slug: string;
  /** Top left corner. */
  x: number;
  y: number;
  w: number;
  h: number;
  anchor: [number, number];
}

/**
 * Places each council's block over its county: centred on the county's
 * anchor (the city its council sits in), then pushed apart where blocks overlap (the small counties of the
 * south), staying inside the box. Deterministic, so builds do not differ.
 */
export function placeBlocks(
  blocks: { slug: string; n: number; anchor: [number, number] }[],
  width: number,
  height: number,
): PlacedBlock[] {
  const pad = 3;
  const placed = blocks.map((b) => {
    const { w, h } = blockSize(b.n);
    return { slug: b.slug, w, h, anchor: b.anchor, x: b.anchor[0] - w / 2, y: b.anchor[1] - h / 2 };
  });
  for (let iter = 0; iter < 400; iter++) {
    let moved = false;
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i]!;
        const b = placed[j]!;
        const ox = Math.min(a.x + a.w, b.x + b.w) + pad - Math.max(a.x, b.x);
        const oy = Math.min(a.y + a.h, b.y + b.h) + pad - Math.max(a.y, b.y);
        if (ox <= 0 || oy <= 0) continue;
        moved = true;
        // Push apart along the axis of least overlap, half each.
        if (ox < oy) {
          const d = (ox / 2) * (a.x + a.w / 2 <= b.x + b.w / 2 ? 1 : -1);
          a.x -= d;
          b.x += d;
        } else {
          const d = (oy / 2) * (a.y + a.h / 2 <= b.y + b.h / 2 ? 1 : -1);
          a.y -= d;
          b.y += d;
        }
      }
    }
    // A weak pull back towards the anchor keeps blocks near their county;
    // it fades out so that the last rounds only separate.
    const pull = Math.max(0, 0.03 * (1 - iter / 250));
    for (const p of placed) {
      p.x += (p.anchor[0] - p.w / 2 - p.x) * pull;
      p.y += (p.anchor[1] - p.h / 2 - p.y) * pull;
      p.x = Math.max(2, Math.min(width - p.w - 2, p.x));
      p.y = Math.max(2, Math.min(height - p.h - 2, p.y));
    }
    if (!moved && iter > 250) break;
  }
  return placed;
}
