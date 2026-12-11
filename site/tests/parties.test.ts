import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Party, Person, VoteBallot, VoteSummary } from '../src/db/index.ts';
import { PartyBook, isNationalParty, partyPages, personBallots, seatCount } from '../src/parties.ts';
import { councilSeats } from '../src/seat-figures.ts';
import { councilName } from '../src/render/person.ts';

const party = (slug: string): Party =>
  ({ slug, name_fi: slug, name_sv: null, name_en: null, abbreviation_fi: slug.toUpperCase(), abbreviation_sv: null }) as Party;
const KOK = party('kok');
const SD = party('sd');

/** A councillor whose seat in pirha is for `p` since 2025. */
const person = (id: number, p: Party): Person =>
  ({
    id,
    party: p,
    parties: [],
    seats: [{ organisation_slug: 'pirha', party: p, starts_on: '2025-01-01', ends_on: null }],
  }) as unknown as Person;

const vote = { id: 1, meeting_id: 1, held_on: '2025-11-03', organisation_slug: 'pirha' } as VoteSummary;
const ballot = (person_id: number, choice: VoteBallot['choice']): VoteBallot => ({
  vote_id: 1,
  name: `P${person_id}`,
  party: null,
  choice,
  person_id,
  person_slug: `p${person_id}`,
});

describe('person ballots', () => {
  it('take the party majority from the seat when the minutes print no party', () => {
    const book = new PartyBook([KOK, SD], [person(1, KOK), person(2, KOK), person(3, KOK), person(4, SD)]);
    const votes = new Map([[1, vote]]);
    const resolved = book.resolve(
      [ballot(1, 'yes'), ballot(2, 'yes'), ballot(3, 'no'), ballot(4, 'no')],
      votes,
    );
    const byPerson = personBallots(resolved, votes);
    assert.equal(byPerson.get(1)?.[0]?.party_majority, 'yes');
    // Person 3 voted against the other Kokoomus councillors.
    assert.equal(byPerson.get(3)?.[0]?.party_majority, 'yes');
    assert.equal(byPerson.get(3)?.[0]?.choice, 'no');
    assert.equal(byPerson.get(4)?.[0]?.party_majority, 'no');
  });
});

describe('county boards', () => {
  const seat = (body_fi: string, body_kind: string, p: Party | null) => ({
    organisation_slug: 'pirha',
    organisation_kind: 'county',
    organisation_fi: 'Pirkanmaan hyvinvointialue',
    organisation_sv: null,
    body_fi,
    body_sv: null,
    body_kind,
    role: 'member',
    party: p,
    starts_on: '2025-10-01',
    ends_on: null,
    source: body_kind === 'council' ? 'election' : 'ballots',
  });
  const member = (id: number, seats: ReturnType<typeof seat>[]): Person =>
    ({ id, slug: `p${id}`, display_name: `P${id}`, party: KOK, parties: [], seats }) as unknown as Person;
  // 1 sits on the council and the board, 2 on the council, 3 only on the board (a deputy councillor).
  const people = [
    member(1, [seat('Aluevaltuusto', 'council', KOK), seat('Aluehallitus', 'board', null)]),
    member(2, [seat('Aluevaltuusto', 'council', KOK)]),
    member(3, [seat('Aluehallitus', 'board', null)]),
  ];
  const where = { organisation_slug: 'pirha', organisation_fi: 'Pirkanmaan hyvinvointialue', organisation_sv: null, body_sv: null };
  const council = { ...where, id: 1, meeting_id: 1, agenda_item_id: 1, held_on: '2025-11-03', body_fi: 'Aluevaltuusto', body_kind: 'council' } as VoteSummary;
  const board = { ...where, id: 2, meeting_id: 2, agenda_item_id: 2, held_on: '2025-11-10', body_fi: 'Aluehallitus', body_kind: 'board' } as VoteSummary;
  const cast = (vote_id: number, person_id: number, choice: VoteBallot['choice']): VoteBallot => ({
    vote_id,
    name: `P${person_id}`,
    party: null,
    choice,
    person_id,
    person_slug: `p${person_id}`,
  });

  it('count council seats and council votes in the party, and note the board', () => {
    const book = new PartyBook([KOK], people);
    const votes = new Map([
      [1, council],
      [2, board],
    ]);
    const resolved = book.resolve([cast(1, 1, 'yes'), cast(1, 2, 'yes'), cast(2, 1, 'no'), cast(2, 3, 'no')], votes);
    const [kok] = partyPages(book, [board, council], resolved, people, [{ slug: 'pirha', name_fi: 'P', name_sv: null, kind: 'county' }]);
    assert.ok(kok);
    // The party's votes table has both, each with its body.
    assert.deepEqual(kok.votes.map((v) => v.vote.body_fi).sort(), ['Aluehallitus', 'Aluevaltuusto']);
    // Its members are the councillors; the board-only deputy is not one.
    const members = kok.groups.flatMap((g) => g.members);
    assert.deepEqual(members.map((m) => m.slug).sort(), ['p1', 'p2']);
    const one = members.find((m) => m.slug === 'p1')!;
    assert.deepEqual(one.bodies, [{ name_fi: 'Aluehallitus', name_sv: null }]);
    // Their figures are council votes only.
    assert.equal(one.ballots?.votes, 1);
    assert.equal(seatCount(kok, 'county'), 2);
  });

  it('leave the board out of the council figure', () => {
    const book = new PartyBook([KOK], people);
    const seats = councilSeats(people, book).get('pirha') ?? [];
    assert.deepEqual(seats.map((s) => s.slug).sort(), ['p1', 'p2']);
  });

  it('name a board seat like a council seat', () => {
    const s = { organisation_kind: 'county', organisation_slug: 'pirha', organisation_fi: 'Pirkanmaan hyvinvointialue', organisation_sv: 'Birkalands välfärdsområde', body_fi: 'Aluehallitus' };
    assert.equal(councilName(s, 'fi'), 'Pirkanmaan aluehallitus');
    assert.equal(councilName(s, 'sv'), 'Birkalands välfärdsområdesstyrelse');
    assert.equal(councilName(s, 'en'), 'Pirkanmaa County Board');
    assert.equal(councilName({ ...s, body_fi: 'Aluevaltuusto' }, 'en'), 'Pirkanmaa County Council');
  });
});

describe('local lists', () => {
  const local = { ...party('kemijarvi-kempar'), abbreviation_fi: 'KOK', kind: 'local' } as Party;
  const other = { ...party('kemijarvi-tupu'), kind: 'local' } as Party;

  it('are never read from printed text', () => {
    const book = new PartyBook([local, KOK]);
    assert.equal(book.find('KOK')?.slug, 'kok');
    assert.equal(book.find('kemijarvi-kempar'), null);
    assert.equal(isNationalParty(local), false);
    assert.equal(isNationalParty(KOK), true);
  });

  it('count with the independents as one group with one page', () => {
    const book = new PartyBook([local, other, KOK], [person(1, local), person(2, other), person(3, KOK)]);
    const votes = new Map([[1, vote]]);
    const resolved = book.resolve([ballot(1, 'yes'), ballot(2, 'yes'), ballot(3, 'no')], votes);
    const pages = partyPages(book, [vote], resolved, [person(1, local), person(2, other), person(3, KOK)]);
    const slugs = pages.map((p) => p.party.slug).sort();
    assert.deepEqual(slugs, ['kok', 'sit']);
    const sit = pages.find((p) => p.party.slug === 'sit');
    assert.equal(sit?.party.name_fi, 'Sitoutumattomat ja paikalliset listat');
    assert.equal(sit?.votes[0]?.counts.yes, 2);
    assert.equal(sit?.votes[0]?.majority, 'yes');
    assert.equal(sit?.groups[0]?.members.length, 2);
    // Each member keeps their own list on the group page.
    assert.deepEqual(sit?.groups[0]?.members.map((m) => m.list?.slug).sort(), ['kemijarvi-kempar', 'kemijarvi-tupu']);
    // A councillor's own ballot still names their list.
    assert.equal(resolved[0]?.party_row?.slug, 'kemijarvi-kempar');
  });
});
