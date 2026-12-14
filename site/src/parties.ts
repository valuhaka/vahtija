/**
 * Parties at build time: which party each named ballot belongs to, how each
 * party voted in each vote, and who sits for it where.
 *
 * Ballots print the party in many ways ('kok', 'KOK', 'Kok.', 'SAML', 'kok01');
 * `partyKey` folds them the way pipeline/people.py `party_alias` does, and
 * `PartyBook` matches the folded text against each party's slug,
 * abbreviations and names. A ballot with no party printed (most council
 * minutes) takes the party of the person it is linked to, as of the vote.
 */
import type { Choice, Party, Person, PersonBallot, PersonSeat, Region, VoteBallot, VoteSummary } from './db/index.ts';
import { nameOrder } from './client/collate.ts';
import { majorityOf } from './db/majority.ts';
import { levelOf, type Level } from './levels.ts';
import { INDEPENDENTS_GROUP, partyGroup } from './party-colours.ts';

/** 'Kok.' -> 'kok', 'kok01' -> 'kok', 'Gröna ' -> 'grona'. */
export function partyKey(text: string | null | undefined): string {
  if (!text) return '';
  return text
    .replace(/\([^)]*\)/g, ' ')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s*\d+$/, '')
    .trim();
}

/**
 * Eduskunta parliamentary groups that are not parties: one MP's own group
 * (Timo Vornanen's 'tv', and the earlier ones of Ano Turtiainen 'at' and
 * Wille Rydman 'wr') or an MP outside every group ('erk', Pihla
 * Keto-Huovinen while suspended from Kokoomus's). Eduskunta records each
 * ballot under the MP's group that day, so votes are tallied under the
 * group, but the parties list shows these apart from the parties and a
 * member's own party stays as the roster gives it.
 */
export const PARLIAMENTARY_GROUPS: ReadonlySet<string> = new Set(['tv', 'at', 'wr', 'erk']);

export function isParliamentaryGroup(party: Pick<Party, 'slug'>): boolean {
  return PARLIAMENTARY_GROUPS.has(party.slug);
}

/** Is this a party, rather than one municipality's local list (valitsijayhdistys)? */
export function isNationalParty(party: Pick<Party, 'kind'>): boolean {
  return party.kind !== 'local';
}

/** Is `day` (YYYY-MM-DD...) inside the span? Open ends count as covering. */
function covers(span: { starts_on: string | null; ends_on: string | null }, day: string): boolean {
  const d = day.slice(0, 10);
  return (span.starts_on === null || span.starts_on <= d) && (span.ends_on === null || span.ends_on >= d);
}

/** A ballot with its party worked out and the party's majority in that vote. */
const FI_COLLATOR = nameOrder('fi');

/** 'Anna Maria Virtanen' as 'Virtanen Anna Maria', for sorting by family name. */
export function familyFirst(name: string): string {
  const words = name.trim().split(/\s+/);
  return `${words.at(-1) ?? ''} ${words.slice(0, -1).join(' ')}`;
}

/** Compares two 'Given Family' names by family name, then given names, in Finnish order. */
export function byFamilyName(a: string, b: string): number {
  return FI_COLLATOR.compare(familyFirst(a), familyFirst(b));
}

/** Compares two ballots by the voter's family name: the linked person's, else the printed name's last word. */
export function byVoterName(a: VoteBallot, b: VoteBallot): number {
  return FI_COLLATOR.compare(a.sort_name ?? familyFirst(a.name), b.sort_name ?? familyFirst(b.name));
}

export interface PartyBallot extends VoteBallot {
  /** The party, when the printed text or the linked person names a known one. */
  party_row: Party | null;
  /** Most common non-absent choice of the same party in this vote; null on a tie or with no party. */
  majority: Choice | null;
}

export class PartyBook {
  readonly bySlug = new Map<string, Party>();
  private readonly byKey = new Map<string, Party>();
  private readonly people: Map<number, Person>;

  constructor(parties: readonly Party[], people: readonly Person[] = []) {
    for (const p of parties) this.bySlug.set(p.slug, p);
    // Slugs first, so a slug always wins over another party's abbreviation or name.
    const forms = (p: Party) => [p.slug, p.abbreviation_fi, p.abbreviation_sv, p.name_fi, p.name_sv, p.name_en];
    // A local list is never read from printed text: two towns' lists can
    // share an abbreviation, and one can look like a party's.
    for (let i = 0; i < 6; i++) {
      for (const p of parties) {
        if (!isNationalParty(p)) continue;
        const key = partyKey(forms(p)[i]);
        if (key && !this.byKey.has(key)) this.byKey.set(key, p);
      }
    }
    // Independents and local lists are one group, under the independents' slug.
    if (parties.some((p) => p.kind === 'local' || p.slug === INDEPENDENTS_GROUP.slug)) {
      this.bySlug.set(INDEPENDENTS_GROUP.slug, INDEPENDENTS_GROUP);
    }
    for (const p of parties) if (p.kind === 'local') this.bySlug.delete(p.slug);
    this.people = new Map(people.map((p) => [p.id, p]));
  }

  /** The party a text names, or null. */
  find(text: string | null | undefined): Party | null {
    return this.byKey.get(partyKey(text)) ?? null;
  }

  /**
   * The party of a ballot: the printed party when it is a known one, else
   * the linked person's party in that organisation on the day, else their
   * party membership on the day, else their current party.
   */
  ofBallot(ballot: VoteBallot, vote: Pick<VoteSummary, 'organisation_slug' | 'held_on'>): Party | null {
    const printed = this.find(ballot.party);
    if (printed || ballot.party) return printed;
    const person = ballot.person_id === null ? undefined : this.people.get(ballot.person_id);
    if (!person) return null;
    const seat = person.seats.find((s) => s.organisation_slug === vote.organisation_slug && s.party && covers(s, vote.held_on));
    if (seat?.party) return seat.party;
    const span = person.parties.find((s) => covers(s, vote.held_on));
    return span?.party ?? person.party;
  }

  /** Each ballot with its party and that party's majority in the vote. */
  resolve(ballots: readonly VoteBallot[], votes: ReadonlyMap<number, VoteSummary>): PartyBallot[] {
    const withParty = ballots.map((b) => {
      const vote = votes.get(b.vote_id);
      return { ...b, party_row: vote ? this.ofBallot(b, vote) : this.find(b.party) };
    });
    const groupOf = (b: (typeof withParty)[number]) =>
      b.party_row ? `${b.vote_id}\u0000${b.party_row.slug}` : b.party ? `${b.vote_id}\u0001${partyKey(b.party)}` : null;
    const choices = new Map<string, Choice[]>();
    for (const b of withParty) {
      const key = groupOf(b);
      if (key === null) continue;
      const list = choices.get(key);
      if (list) list.push(b.choice);
      else choices.set(key, [b.choice]);
    }
    return withParty.map((b) => {
      const key = groupOf(b);
      return { ...b, majority: key === null ? null : majorityOf(choices.get(key) ?? []) };
    });
  }
}

/** A present ballot that differs from its party's majority. */
export function dissents(b: Pick<PartyBallot, 'choice' | 'majority'>): boolean {
  return b.majority !== null && b.choice !== 'absent' && b.choice !== b.majority;
}

/**
 * Voted the other way from the party's majority: Jaa against Ei or Ei
 * against Jaa. An abstention (a blank vote) is not marked on a vote's page.
 */
export function breaksRanks(b: Pick<PartyBallot, 'choice' | 'majority'>): boolean {
  return dissents(b) && b.choice !== 'blank';
}

/**
 * Each linked person's ballots, newest first, from the resolved ballots, so
 * a person page counts the party majority the same way as the meeting and
 * party pages: by the ballot's resolved party (printed, else the person's
 * seat or party on the day), not only by the party as printed.
 */
export function personBallots(
  resolved: Iterable<PartyBallot>,
  votes: ReadonlyMap<number, VoteSummary>,
): Map<number, PersonBallot[]> {
  const out = new Map<number, PersonBallot[]>();
  for (const b of resolved) {
    if (b.person_id === null) continue;
    const v = votes.get(b.vote_id);
    if (!v) continue;
    const ballot: PersonBallot = {
      vote_id: v.id,
      meeting_id: v.meeting_id,
      meeting_uuid: v.meeting_uuid,
      held_on: v.held_on,
      organisation_slug: v.organisation_slug,
      body_fi: v.body_fi,
      body_sv: v.body_sv,
      body_kind: v.body_kind,
      section_no: v.section_no,
      question: v.question,
      yes_means: v.yes_means,
      no_means: v.no_means,
      choice: b.choice,
      outcome: v.outcome,
      party_majority: b.majority,
      party: b.party,
      status: v.status,
      source_url: v.source_url,
      source_page: v.source_page,
    };
    const list = out.get(b.person_id);
    if (list) list.push(ballot);
    else out.set(b.person_id, [ballot]);
  }
  for (const list of out.values()) list.sort((a, b) => b.held_on.localeCompare(a.held_on) || b.vote_id - a.vote_id);
  return out;
}

/** How one party voted in one vote. */
export interface PartyVote {
  vote: VoteSummary;
  counts: Record<Choice, number>;
  majority: Choice | null;
  /** Present ballots, and how many of them differed from the majority. */
  present: number;
  dissent: number;
}

/** One person sitting for the party in one organisation. */
export interface PartyMember {
  name: string;
  /** Set when the person has a page. */
  slug: string | null;
  /** The person's uuid, with slug, for their page's address. */
  uuid?: string | null;
  /** Seats in this organisation, e.g. chair; empty for a plain member or one known only from ballots. */
  roles: string[];
  constituency_fi: string | null;
  constituency_sv: string | null;
  /** Their ballots for the party in this organisation's council (or Eduskunta): all, present, and present where the party had a majority, with it. */
  ballots?: MemberBallots;
  /** The other bodies they sit on in this organisation, e.g. the regional board (aluehallitus). */
  bodies?: { name_fi: string; name_sv: string | null }[];
  /** Their own local list when the page is the independents' group, e.g. USKUY. */
  list?: Party;
}

/** A member's ballots for the party in one organisation. */
export interface MemberBallots {
  votes: number;
  present: number;
  /** Present ballots in votes where the party had a majority, and how many went with it. */
  withMajorityOf: number;
  withMajority: number;
}

/** The party's people in one organisation (Eduskunta, a county council, ...). */
export interface PartyGroup {
  organisation_slug: string | null;
  organisation_fi: string;
  organisation_sv: string | null;
  /** 'parliament' | 'county' | 'municipality' */
  kind: string;
  members: PartyMember[];
}

/** Someone who belonged to the party and later moved to another. */
export interface FormerMember {
  name: string;
  slug: string;
  uuid: string;
  /** When they left (the end of their last span in the party), if known. */
  until: string | null;
  /** Their party now, if any. */
  now: Party | null;
}

export interface PartyData {
  party: Party;
  /** Newest first. */
  votes: PartyVote[];
  groups: PartyGroup[];
  /** People who left the party for another, latest leaver first. */
  former: FormerMember[];
}

/** A party a person has left, and when. */
export interface FormerParty {
  party: Party;
  until: string | null;
}

/**
 * Parties a person belonged to and left for another: a span of the party
 * that has ended, no span of it still open, and a later span of some other
 * party (or a current party that is another one). An MP whose last group
 * span ended with their term has not left the party, so needs that later
 * evidence. Latest left first.
 */
export function formerParties(person: Pick<Person, 'party' | 'parties'>): FormerParty[] {
  const out = new Map<string, FormerParty>();
  for (const span of person.parties) {
    const slug = span.party.slug;
    if (span.ends_on === null || person.party?.slug === slug) continue;
    if (person.parties.some((s) => s.party.slug === slug && s.ends_on === null)) continue;
    const ended = span.ends_on;
    const movedOn =
      (person.party !== null && person.party.slug !== slug) ||
      person.parties.some((s) => s.party.slug !== slug && (s.starts_on ?? '') >= ended.slice(0, 10) && s !== span);
    if (!movedOn) continue;
    const held = out.get(slug);
    if (!held || (held.until ?? '') < ended) out.set(slug, { party: span.party, until: ended });
  }
  return [...out.values()].sort((a, b) => (b.until ?? '').localeCompare(a.until ?? ''));
}

const MAIN_BODIES = new Set(['Eduskunta', 'Täysistunto']);

/**
 * Whether a body is the organisation's main one: Eduskunta's plenary or a
 * council (valtuusto), not a board (hallitus) or committee. A body Vahti does
 * not collect (kind unknown) counts as main outside Eduskunta.
 */
export function isMainBody(row: { body_fi: string; body_kind?: string | null }, organisationKind?: string): boolean {
  if (organisationKind === 'parliament') return MAIN_BODIES.has(row.body_fi);
  return !row.body_kind || row.body_kind === 'council' || row.body_kind === 'plenary';
}

/** A seat that makes someone part of a party's group: a current seat in Eduskunta or a council. */
function groupSeat(seat: PersonSeat): boolean {
  if (seat.ends_on !== null || levelOf(seat.organisation_kind) === null) return false;
  return isMainBody(seat, seat.organisation_kind);
}

/**
 * Every party that has a member or a ballot, with how it voted and who sits
 * for it. `ballots` are all named ballots, already resolved. Members come
 * from the people tables (current seats); where a vote's ballots name
 * people not linked to anyone, the organisation's latest vote fills in the
 * names, so a group shows even before people are imported.
 */
export function partyPages(
  book: PartyBook,
  votes: readonly VoteSummary[],
  ballots: readonly PartyBallot[],
  people: readonly Person[],
  regions: readonly Region[] = [],
): PartyData[] {
  const kindOf = new Map(regions.map((r) => [r.slug, r.kind]));
  const voteById = new Map(votes.map((v) => [v.id, v]));
  const pages = new Map<string, PartyData>();
  const page = (party: Party) => {
    let p = pages.get(party.slug);
    if (!p) pages.set(party.slug, (p = { party, votes: [], groups: [], former: [] }));
    return p;
  };
  const groupIn = (p: PartyData, org: Omit<PartyGroup, 'members'>) => {
    const key = org.organisation_slug ?? org.organisation_fi;
    let g = p.groups.find((x) => (x.organisation_slug ?? x.organisation_fi) === key);
    if (!g) p.groups.push((g = { ...org, members: [] }));
    return g;
  };

  // Every known party gets a page, so links from profiles never break.
  for (const party of book.bySlug.values()) page(party);

  // Votes: tally each party's ballots per vote.
  const perVote = new Map<string, PartyVote>();
  // Local lists and independents count as one group; its majority is the
  // group's, each ballot's dissent is from its own list.
  const choicesOf = new Map<PartyVote, Choice[]>();
  for (const b of ballots) {
    if (!b.party_row) continue;
    const vote = voteById.get(b.vote_id);
    if (!vote) continue;
    const party = partyGroup(b.party_row);
    const key = `${b.vote_id}\u0000${party.slug}`;
    let pv = perVote.get(key);
    if (!pv) {
      pv = { vote, counts: { yes: 0, no: 0, blank: 0, absent: 0 }, majority: b.majority, present: 0, dissent: 0 };
      perVote.set(key, pv);
      choicesOf.set(pv, []);
      page(party).votes.push(pv);
    }
    pv.counts[b.choice] += 1;
    choicesOf.get(pv)?.push(b.choice);
    if (b.choice !== 'absent') pv.present += 1;
    if (dissents(b)) pv.dissent += 1;
  }
  for (const [pv, choices] of choicesOf) pv.majority = majorityOf(choices);

  // Members with a page: current seats in Eduskunta and the councils.
  const linked = new Set<string>();
  for (const person of people) {
    for (const seat of person.seats.filter(groupSeat)) {
      const own = seat.party ?? person.party;
      const party = partyGroup(own);
      if (!party) continue;
      const g = groupIn(page(book.bySlug.get(party.slug) ?? party), {
        organisation_slug: seat.organisation_slug,
        organisation_fi: seat.organisation_fi,
        organisation_sv: seat.organisation_sv,
        kind: seat.organisation_kind,
      });
      let m = g.members.find((x) => x.slug === person.slug);
      if (!m) {
        g.members.push(
          (m = {
            name: person.display_name,
            slug: person.slug,
            uuid: person.uuid,
            roles: [],
            constituency_fi: seat.constituency_fi,
            constituency_sv: seat.constituency_sv,
            ...(own?.kind === 'local' ? { list: own } : {}),
          }),
        );
      }
      if (seat.role !== 'member' && !m.roles.includes(seat.role)) m.roles.push(seat.role);
      linked.add(`${seat.organisation_slug ?? ''}\u0000${person.id}`);
      // Other current seats in the same organisation: the regional board and the like.
      for (const other of person.seats) {
        if (other.ends_on !== null || other.organisation_slug !== seat.organisation_slug || isMainBody(other, other.organisation_kind)) continue;
        if (seat.organisation_kind === 'parliament') continue;
        m.bodies ??= [];
        if (!m.bodies.some((b) => b.name_fi === other.body_fi)) m.bodies.push({ name_fi: other.body_fi, name_sv: other.body_sv });
      }
    }
  }

  // Former members: people who left the party for another.
  for (const person of people) {
    for (const f of formerParties(person)) {
      const was = partyGroup(f.party);
      if (person.party && partyGroup(person.party).slug === was.slug) continue;
      page(book.bySlug.get(was.slug) ?? was).former.push({
        name: person.display_name,
        slug: person.slug,
        uuid: person.uuid,
        until: f.until,
        now: person.party,
      });
    }
  }

  // Members known only from ballots: the latest council vote of each
  // organisation (a board's voters are a few of the council's).
  const latest = new Map<string, VoteSummary>();
  for (const v of votes) {
    if (!isMainBody(v)) continue;
    const cur = latest.get(v.organisation_slug);
    if (!cur || v.held_on > cur.held_on || (v.held_on === cur.held_on && v.id > cur.id)) latest.set(v.organisation_slug, v);
  }
  const latestIds = new Set([...latest.values()].map((v) => v.id));
  for (const b of ballots) {
    if (!b.party_row || !latestIds.has(b.vote_id)) continue;
    const vote = voteById.get(b.vote_id);
    if (!vote) continue;
    if (b.person_id !== null && linked.has(`${vote.organisation_slug}\u0000${b.person_id}`)) continue;
    const g = groupIn(page(partyGroup(b.party_row)), {
      organisation_slug: vote.organisation_slug,
      organisation_fi: vote.organisation_fi,
      organisation_sv: vote.organisation_sv,
      kind: kindOf.get(vote.organisation_slug) ?? 'county',
    });
    if (g.members.some((m) => (b.person_slug !== null && m.slug === b.person_slug) || m.name === b.name)) continue;
    g.members.push({
      name: b.name,
      slug: b.person_slug,
      uuid: b.person_uuid ?? null,
      roles: [],
      constituency_fi: null,
      constituency_sv: null,
      ...(b.party_row.kind === 'local' ? { list: b.party_row } : {}),
    });
  }

  // Each member's ballots for the party in the organisation's council: by
  // person when linked, else by name as printed. Board votes are left out, so
  // the figures compare like with like across the council's members.
  const tally = new Map<string, MemberBallots>();
  const memberKey = (org: string, party: string, who: string) => `${org}\u0000${party}\u0000${who}`;
  for (const b of ballots) {
    if (!b.party_row) continue;
    const vote = voteById.get(b.vote_id);
    if (!vote || !isMainBody(vote)) continue;
    const key = memberKey(vote.organisation_slug, partyGroup(b.party_row).slug, b.person_slug ?? b.name);
    let t = tally.get(key);
    if (!t) tally.set(key, (t = { votes: 0, present: 0, withMajorityOf: 0, withMajority: 0 }));
    t.votes += 1;
    if (b.choice === 'absent') continue;
    t.present += 1;
    if (b.majority === null) continue;
    t.withMajorityOf += 1;
    if (b.choice === b.majority) t.withMajority += 1;
  }
  for (const p of pages.values()) {
    for (const g of p.groups) {
      if (!g.organisation_slug) continue;
      for (const m of g.members) {
        const t = tally.get(memberKey(g.organisation_slug, p.party.slug, m.slug ?? m.name)) ?? tally.get(memberKey(g.organisation_slug, p.party.slug, m.name));
        if (t) m.ballots = t;
      }
    }
  }

  const levelRank = (kind: string) => ['parliament', 'county', 'municipality'].indexOf(kind);
  for (const p of pages.values()) {
    p.votes.sort((a, b) => b.vote.held_on.localeCompare(a.vote.held_on) || b.vote.id - a.vote.id);
    p.groups.sort((a, b) => levelRank(a.kind) - levelRank(b.kind) || FI_COLLATOR.compare(a.organisation_fi, b.organisation_fi));
    for (const g of p.groups) g.members.sort((a, b) => byFamilyName(a.name, b.name));
    p.former.sort((a, b) => (b.until ?? '').localeCompare(a.until ?? '') || byFamilyName(a.name, b.name));
  }
  return [...pages.values()].sort(
    (a, b) => memberCount(b) - memberCount(a) || b.votes.length - a.votes.length || FI_COLLATOR.compare(a.party.name_fi, b.party.name_fi),
  );
}

/** People in the party's groups, each counted once per organisation. */
export function memberCount(p: PartyData): number {
  return p.groups.reduce((n, g) => n + g.members.length, 0);
}

/** People in the party's groups at one level (Eduskunta, hyvinvointialueet or kunnat). */
export function seatCount(p: PartyData, level: Level): number {
  return p.groups.reduce((n, g) => n + (levelOf(g.kind) === level ? g.members.length : 0), 0);
}

/** Share of present ballots that went with the party majority, as 0..1; null with none. */
export function cohesion(p: PartyData): number | null {
  const present = p.votes.reduce((n, v) => n + (v.majority === null ? 0 : v.present), 0);
  const dissent = p.votes.reduce((n, v) => n + (v.majority === null ? 0 : v.dissent), 0);
  return present === 0 ? null : (present - dissent) / present;
}
