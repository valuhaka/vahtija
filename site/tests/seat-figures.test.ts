import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HALL_ROWS, HALL_SECTORS, boardOutsiders, byParty, councilLayout, councilSeats, hallLayout, largestParty, loadFigureData, partyColour, type FigureSeat } from '../src/seat-figures.ts';
import { councilFigure, largestLegend, municipalityFigure, parliamentFigure, seatLegend } from '../src/render/seat-figures.ts';
import { PartyBook } from '../src/parties.ts';
import type { Person, PersonSeat } from '../src/db/index.ts';

const DATA = fileURLToPath(new URL('../data', import.meta.url));

test('the hall has a place for every seat, the Speaker in front', () => {
  const { seats } = hallLayout(600);
  assert.equal(seats.length, 200);
  assert.deepEqual([...new Set(seats.map((s) => s.seat))].sort((a, b) => a - b), [...Array(200).keys()]);
  const speaker = seats.find((s) => s.seat === 0)!;
  assert.ok(Math.abs(speaker.x - 300) < 1e-9);
});

test('the hall is four sectors, mirrored, with an aisle between them', () => {
  // Each row's sectors add up to the row.
  HALL_SECTORS.forEach((sectors, i) => {
    const n = (HALL_ROWS[i + 1] ?? 200) - HALL_ROWS[i]!;
    assert.equal(sectors.reduce((a, b) => a + b, 0), n, `row ${i + 1}`);
  });
  const { seats, r } = hallLayout(600);
  const at = new Map(seats.map((s) => [s.seat, s]));
  // Front row: seats 5 and 6 sit either side of the left aisle, 8 and 9 of the middle one.
  const gap = (a: number, b: number) => Math.hypot(at.get(a)!.x - at.get(b)!.x, at.get(a)!.y - at.get(b)!.y);
  assert.ok(gap(5, 6) > gap(4, 5) * 1.5);
  assert.ok(gap(8, 9) > gap(7, 8) * 1.5);
  assert.ok(at.get(8)!.x < 300 && at.get(9)!.x > 300);
  // No two seats overlap.
  for (const a of seats) for (const b of seats) if (a.seat < b.seat) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > 2 * r, `${a.seat} ${b.seat}`);
});

test('the seating file holds every seat', () => {
  const { seating } = loadFigureData(DATA);
  assert.ok(seating);
  assert.equal(seating.seats.length, 200);
});

test('each county council is anchored on its seat city', () => {
  const { map } = loadFigureData(DATA);
  assert.ok(map);
  const anchor = (city: string) => map.regions.find((r) => r.seat === city)!.anchor;
  for (const r of map.regions) assert.equal(r.slug === null, (r.seat ?? null) === null, r.code);
  // Vaasa lies south-west of Kokkola, Kokkola south-west of Oulu, Oulu south of Rovaniemi.
  const [vaasa, kokkola, oulu, rovaniemi] = ['Vaasa', 'Kokkola', 'Oulu', 'Rovaniemi'].map(anchor);
  assert.ok(vaasa![0] < kokkola![0] && vaasa![1] > kokkola![1]);
  assert.ok(kokkola![0] < oulu![0] && kokkola![1] > oulu![1]);
  assert.ok(oulu![1] > rovaniemi![1]);
});

test('seats sort left to right by party, no party last', () => {
  const p = (slug: string) => ({ slug, name_fi: slug, name_sv: null, name_en: null, abbreviation_fi: null, abbreviation_sv: null });
  const seats: FigureSeat[] = [
    { name: 'A', slug: null, party: null, seat: null },
    { name: 'B', slug: null, party: p('ps'), seat: null },
    { name: 'C', slug: null, party: p('vas'), seat: null },
  ];
  assert.deepEqual(byParty(seats).map((s) => s.name), ['C', 'B', 'A']);
  assert.equal(partyColour(null), '#d6dadd');
});

const party = (slug: string) => ({ slug, name_fi: slug, name_sv: null, name_en: null, abbreviation_fi: slug.toUpperCase(), abbreviation_sv: null });
const seat = (slug: string | null): FigureSeat => ({ name: 'X', slug: null, party: slug ? party(slug) : null, seat: null });

test('the largest party is the one with most seats, a local list being none', () => {
  assert.equal(largestParty([]), null);
  const top = largestParty(['kok', 'sdp', 'kok', null].map(seat));
  assert.equal(top?.party?.slug, 'kok');
  assert.equal(top?.seats, 2);
  assert.equal(largestParty([null, null, 'kok'].map(seat))?.party, null);
});

test('the municipal map holds every municipality, Åland without a page', () => {
  const { municipalities } = loadFigureData(DATA);
  assert.ok(municipalities);
  const slugs = municipalities.regions.map((r) => r.slug).filter((s) => s !== null);
  assert.equal(new Set(slugs).size, slugs.length);
  assert.ok(slugs.length >= 290 && slugs.includes('helsinki') && slugs.includes('inari'));
  // Åland's municipalities are drawn, with no slug and no county.
  const outside = municipalities.regions.filter((r) => r.slug === null);
  assert.ok(outside.length > 10 && outside.every((r) => r.county === null));
});

test('municipalities are coloured by their largest party and link to their pages', () => {
  const { municipalities: map } = loadFigureData(DATA);
  assert.ok(map);
  const councils = new Map([
    ['tampere', ['kok', 'kok', 'sdp'].map(seat)],
    ['inari', ['kesk', null].map(seat)],
  ]);
  const out = municipalityFigure(map, councils, 'fi', { pages: new Set(['tampere']) }).__html;
  assert.match(out, /<a href="[^"]*tampere[^"]*" data-region="tampere"><path class="municipality has-page" d="[^"]+" style="fill:#[0-9a-f]{6}"><title>Tampere: [^<]*KOK 2\/3<\/title>/);
  // Inari has councillors but no page: coloured, not linked.
  assert.doesNotMatch(out, /data-region="inari"/);
  assert.match(out, /class="municipality no-data/);
  assert.match(out, /class="municipality outside/);

  const zoomed = municipalityFigure(map, councils, 'fi', { selected: 'tampere' }).__html;
  assert.match(zoomed, /class="seat-figure municipalities zoomed"/);
  assert.match(zoomed, /class="municipality selected has-page"/);
  // Zoomed on Pirkanmaa: Inari, in Lapland, is out of view.
  assert.doesNotMatch(zoomed, /Inari/);
  const legend = largestLegend(councils, 'fi').__html;
  assert.match(legend, /KOK<\/a> <span class="muted">1</);
});

test('a council is a half circle, its seats apart', () => {
  for (const n of [1, 13, 27, 59, 85]) {
    const L = councilLayout(n);
    assert.equal(L.seats.length, n);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      assert.ok(Math.hypot(L.seats[i]!.x - L.seats[j]!.x, L.seats[i]!.y - L.seats[j]!.y) > 2 * L.r, `${n}: ${i} ${j}`);
    }
  }
});

const seatIn = (org: string, body_kind: string, extra: Partial<PersonSeat> = {}): PersonSeat => ({
  organisation_slug: org,
  organisation_kind: 'county',
  organisation_fi: org,
  organisation_sv: null,
  body_fi: body_kind,
  body_sv: null,
  body_kind,
  role: 'member',
  title: null,
  constituency_fi: null,
  constituency_sv: null,
  party: null,
  starts_on: null,
  ends_on: null,
  source: body_kind === 'council' ? 'election' : 'ballots',
  ...extra,
});
const person = (id: number, partySlug: string, seats: PersonSeat[]) =>
  ({ id, slug: `p${id}`, display_name: `P${id}`, party: party(partySlug), seats, identifiers: [] }) as unknown as Person;

test('councillors on the board are flagged, board members from outside listed apart', () => {
  const people = [
    person(1, 'kok', [seatIn('pirha', 'council'), seatIn('pirha', 'board')]),
    person(2, 'sdp', [seatIn('pirha', 'council')]),
    person(3, 'ps', [seatIn('pirha', 'board')]),
    // A board seat that ended, and a deputy's, are not counted.
    person(4, 'kesk', [seatIn('pirha', 'council'), seatIn('pirha', 'board', { ends_on: '2025-10-01' })]),
    person(5, 'vas', [seatIn('pirha', 'council', { role: 'deputy' }), seatIn('pirha', 'board', { role: 'deputy' })]),
  ];
  const book = new PartyBook([]);
  const council = councilSeats(people, book).get('pirha')!;
  assert.deepEqual(council.map((s) => [s.name, Boolean(s.board)]).sort(), [['P1', true], ['P2', false], ['P4', false]]);
  assert.deepEqual(boardOutsiders(people, book).get('pirha')!.map((s) => s.name), ['P3']);

  const svg = councilFigure(council, 'fi', 'Aluevaltuusto', { board: 'Aluehallitus' }).__html;
  // The board member stays in their party's place, outlined.
  assert.equal(svg.match(/class="seat board"/g)?.length, 1);
  assert.equal(svg.match(/class="seat"/g)?.length, 2);
  assert.match(svg, /<circle class="seat board"[^>]*><title>P1 \(KOK\), aluehallitus</);
  const legend = seatLegend(council, 'fi', undefined, { label: 'Aluehallitus', note: 'n' }).__html;
  assert.match(legend, /<span class="swatch board"><\/span>Aluehallitus <span class="muted">1</);
});

test('the hall outlines the ministers in their own seats', () => {
  const { seating } = loadFigureData(DATA);
  assert.ok(seating);
  const seats: FigureSeat[] = seating.seats.map((s) => ({ name: s.name, slug: null, party: s.party ? party(s.party.toLowerCase()) : null, seat: s.seat, board: s.minister }));
  const ministers = seats.filter((s) => s.board && s.seat !== 0).length;
  const out = parliamentFigure(seats, 'fi').__html;
  assert.ok(ministers > 10);
  assert.equal(out.match(/class="seat board"/g)?.length, ministers);
  assert.equal(out.match(/<circle /g)?.length, 200);
  assert.equal(out.match(/, ministeri<\/title>/g)?.length, ministers);
});
