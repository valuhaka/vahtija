/** Row shapes the site reads. Columns follow docs/stack.md, section 4. */

export interface Overview {
  organisations: number;
  bodies: number;
  meetings: number;
  documents: number;
  /** Agenda items (§) split from the minutes in build step 2. */
  agendaItems: number;
  /** Items the step 2 keyword filter flagged as possibly containing a vote. */
  voteCandidates: number;
  /** Votes found (step 3 or a structured source), rejected ones left out. */
  votes: number;
}

/** 'valid' passed every check; 'needs_review' failed one and is shown marked. */
export type VoteStatus = 'valid' | 'needs_review';

/**
 * One vote (`vote` joined with its item, meeting, body and organisation),
 * with its ballots tallied. Votes with status 'rejected' are left out.
 */
export interface VoteSummary {
  id: number;
  /** The vote's public id and address (/aanestykset/<uuid>/); null in a database from before votes had one. */
  uuid: string | null;
  meeting_id: number;
  /** The meeting's public id (src/ids.ts meetingUuid), for its address. */
  meeting_uuid: string;
  agenda_item_id: number;
  held_on: string;
  /** organisation.slug: which region the row belongs to. */
  organisation_slug: string;
  organisation_fi: string;
  organisation_sv: string | null;
  /** organisation.genitive_fi: "Tampereen", "Pirkanmaan"; null where there is none or the database predates it. */
  organisation_genitive_fi?: string | null;
  body_fi: string;
  body_sv: string | null;
  /** body.kind: 'council' | 'board' | 'committee' | 'plenary'. */
  body_kind: string;
  section_no: string | null;
  item_title: string | null;
  /** Order of the vote within its item, from 1. */
  seq: number;
  question: string;
  yes_means: string | null;
  no_means: string | null;
  /** Counts as the source states them; null = not stated. */
  stated_yes: number | null;
  stated_no: number | null;
  stated_blank: number | null;
  stated_absent: number | null;
  /** Named ballots, and how many of them are each choice. */
  ballots: number;
  tally: Record<Choice, number>;
  /** What the site shows: the stated count, else the ballot tally when there are ballots. */
  counts: Record<Choice, number | null>;
  /** Which side got more votes, from `counts`; null when yes or no is unknown. */
  outcome: 'yes' | 'no' | 'tie' | null;
  status: VoteStatus;
  /** Checks the vote failed (codes from the pipeline); empty when valid. */
  problems: string[];
  /** 'source' for structured imports (Eduskunta), else the extraction backend. */
  extracted_by: string;
  source_quote: string | null;
  /** The vote's own page, else the item page or minutes the item came from. */
  source_url: string;
  source_page: number | null;
}

/** One named ballot of a vote, in the order of the source. */
export interface VoteBallot {
  vote_id: number;
  name: string;
  /** Party as printed on the ballot (Eduskunta: 'kok', 'sd', ...); null when the source gives none. */
  party: string | null;
  choice: Choice;
  /** The person the ballot is linked to (pipeline/people.py), and their page's slug. */
  person_id: number | null;
  person_slug: string | null;
  /** The linked person's uuid, for their page's address; absent or null when unlinked. */
  person_uuid?: string | null;
  /** The linked person's 'Family Given' name, for sorting; absent or null when unlinked. */
  sort_name?: string | null;
}

/** A meeting with its step 2 counts, for the meeting list. */
export interface MeetingSummary {
  id: number;
  /** Public id, uuid5 of the meeting's source_url (src/ids.ts), for its address. */
  uuid: string;
  held_on: string;
  /** organisation.slug: which region the row belongs to. */
  organisation_slug: string;
  organisation_fi: string;
  organisation_sv: string | null;
  /** organisation.genitive_fi: "Tampereen", "Pirkanmaan"; null where there is none or the database predates it. */
  organisation_genitive_fi?: string | null;
  body_fi: string;
  body_sv: string | null;
  /** body.kind: 'council' | 'board' | 'committee' | 'plenary'. */
  body_kind: string;
  source_url: string;
  /** 'minutes' | 'minutes_unchecked' | 'agenda' as listed on the publisher's site. */
  listed_status: string | null;
  items: number;
  vote_candidates: number;
  /** Votes recorded for the meeting, rejected ones left out. */
  votes: number;
  /**
   * Files the meeting links to that the publisher's server did not have
   * (missing_file, 404 or 410); 0 or absent when every file was collected.
   */
  missing_files?: number;
}

/** One agenda item (§) of a meeting, as split in build step 2. */
export interface AgendaItem {
  id: number;
  section_no: string;
  title: string | null;
  text: string;
  /** 'item_page' | 'minutes_pdf' */
  source: string;
  /** The item's own page, or the minutes PDF when the item was split from it. */
  source_url: string;
  minutes_url: string | null;
  minutes_page: number | null;
  /** 1 = the keyword filter matched, 0 = no sign of a vote, null = filter not run. */
  vote_candidate: number | null;
  /** Matched terms, decoded from the JSON column. */
  vote_terms: string[];
}

/** A region in the drop-down: one organisation (municipality or wellbeing county). */
export interface Region {
  /** organisation.slug, also the region page's URL segment, e.g. "pirha". */
  slug: string;
  name_fi: string;
  name_sv: string | null;
  /** 'parliament' | 'county' | 'municipality'; src/levels.ts maps it to a level. */
  kind: string;
  /** organisation.genitive_fi: "Tampereen"; null where there is none or the database predates it. */
  genitive_fi?: string | null;
}

/*
 * Representatives: the people tables (pipeline/people.py, schema in
 * pipeline/raw_store.py). One person is one human across every source.
 */

/** A seat or role code (membership.role); the site translates it. */
export type SeatRole = 'member' | 'chair' | 'vice_chair' | 'deputy' | 'prime_minister' | 'minister' | 'speaker';

export type Choice = 'yes' | 'no' | 'blank' | 'absent';

/** A party row. */
export interface Party {
  slug: string;
  name_fi: string;
  name_sv: string | null;
  name_en: string | null;
  abbreviation_fi: string | null;
  abbreviation_sv: string | null;
  /**
   * 'local': a municipal local list (valitsijayhdistys, yhteislista), a group
   * in one council only, kept out of the party lists. Absent or 'party' otherwise.
   */
  kind?: 'party' | 'local';
}

/** A link on a profile (person_link). */
export interface PersonLink {
  kind: 'email' | 'phone' | 'website' | 'official' | 'social' | 'wikipedia';
  url: string;
  label: string | null;
  /** 'eduskunta' (from the roster) | 'manual' (pipeline/config/people.yaml). */
  source: string;
  checked_on: string | null;
}

/** One seat or role (membership), with its party. */
export interface PersonSeat {
  /** organisation.slug when Vahti collects the organisation, so the seat links to its region. */
  organisation_slug: string | null;
  /** 'parliament' | 'county' | 'municipality' | 'government' | 'other'. */
  organisation_kind: string;
  organisation_fi: string;
  organisation_sv: string | null;
  /** organisation.genitive_fi: "Tampereen", "Pirkanmaan"; null where there is none or the database predates it. */
  organisation_genitive_fi?: string | null;
  body_fi: string;
  body_sv: string | null;
  /** body.kind when Vahti collects the body ('council', 'board', ...), else null. */
  body_kind: string | null;
  role: string;
  /** The role as the source names it, e.g. a minister's portfolio or a government's name. */
  title: string | null;
  /** Electoral district for Eduskunta seats, else null. */
  constituency_fi: string | null;
  constituency_sv: string | null;
  party: Party | null;
  /** YYYY-MM-DD; for source 'ballots', the first and last vote seen. ends_on null = current. */
  starts_on: string | null;
  ends_on: string | null;
  /** 'eduskunta' | 'ballots' | 'election' | 'manual'. */
  source: string;
}

/** One stretch of party membership (party_membership). */
export interface PartySpan {
  party: Party;
  /** Parliamentary group as named in Finnish, for Eduskunta; Swedish and English when known. */
  group_name: string | null;
  group_name_sv: string | null;
  group_name_en: string | null;
  starts_on: string | null;
  ends_on: string | null;
  source: string;
}

export interface Person {
  id: number;
  /** Stable public id (uuid5 of the identity the person was first created from). */
  uuid: string;
  /** URL segment of /person/{slug}/. */
  slug: string;
  /** Calling name and family name: 'Petteri Orpo'. */
  display_name: string;
  /** Every given name in official order, when known: 'Antti Petteri'. */
  given_names: string | null;
  calling_name: string | null;
  family_name: string;
  /** Folded 'family given', for ordering. */
  sort_key: string;
  birth_date: string | null;
  birth_place: string | null;
  home_municipality: string | null;
  profession: string | null;
  /** Current party. */
  party: Party | null;
  /** 'eduskunta' (official roster) | 'ballot' (names in minutes only) | 'manual'. */
  source: string;
  /** Every spelling of the name seen in a source or listed by hand, for search and for "also written as". */
  names: string[];
  /** Other ids: { scheme: 'eduskunta', value: '1093' }; 'ballot:*' schemes are left out. */
  identifiers: { scheme: string; value: string }[];
  links: PersonLink[];
  /** Seats and roles, current first, then newest first. */
  seats: PersonSeat[];
  /** Party history, newest first. */
  parties: PartySpan[];
  /** Ballots linked to the person, rejected votes left out. */
  ballot_count: number;
}

/** One ballot of the person, joined with its vote, item and meeting. */
export interface PersonBallot {
  vote_id: number;
  meeting_id: number;
  meeting_uuid: string;
  held_on: string;
  organisation_slug: string;
  body_fi: string;
  body_sv: string | null;
  body_kind: string;
  section_no: string | null;
  question: string;
  yes_means: string | null;
  no_means: string | null;
  choice: Choice;
  /** Which side won: from stated counts, or the ballots when counts are missing. */
  outcome: 'yes' | 'no' | 'tie' | null;
  /** Most common choice among the person's party in this vote, ignoring absent; null if no party or a tie. */
  party_majority: Choice | null;
  /** Party as printed on the ballot. */
  party: string | null;
  status: VoteStatus;
  source_url: string;
  source_page: number | null;
}

/** How far back one body's meetings go: one row per organisation and body kind. */
export interface CoverageSpan {
  organisation_slug: string;
  /** organisation.kind: 'parliament' | 'county' | 'municipality'. */
  kind: string;
  /** body.kind: 'council', 'plenary', 'board' (regional boards), ... */
  body_kind: string;
  /** First and last meeting, YYYY-MM-DD. */
  first: string;
  last: string;
  meetings: number;
}

/** One party's result in one election of a council (table election_result, pipeline/election_history.py). */
export interface ElectionResult {
  /** The council's organisation slug. */
  organisation: string;
  /** Election day, YYYY-MM-DD. */
  held_on: string;
  /** The source's abbreviation ('SDP', 'IKL'). */
  party: string;
  /** Vahti's party, when there is one. */
  party_slug: string | null;
  name_fi: string | null;
  name_sv: string | null;
  name_en: string | null;
  seats: number;
  votes: number | null;
  /** Where the numbers are from (URL). */
  source: string;
}
