import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import {
  getMeeting,
  getOverview,
  listAgendaItems,
  listAgendaItemsByMeeting,
  listBallots,
  listBallotsByMeeting,
  listMeetings,
  listParties,
  listPeople,
  listRegions,
  majorityOf,
  listVotes,
  openDatabase,
  parseTarget,
  currentParty,
  type Party,
  type PartySpan,
} from '../src/db/index.ts';
import { withSchemaCache, type SqlClient } from '../src/db/client.ts';
import { PartyBook, personBallots } from '../src/parties.ts';
import { toPostgresPlaceholders } from '../src/db/postgres.ts';

/** The tables the pipeline writes today (pipeline/raw_store.py), trimmed to what the site reads. */
const PIPELINE_SCHEMA = `
CREATE TABLE organisation (id INTEGER PRIMARY KEY, slug TEXT, name_fi TEXT NOT NULL, name_sv TEXT,
  kind TEXT, platform TEXT, base_url TEXT);
CREATE TABLE body (id INTEGER PRIMARY KEY, organisation_id INTEGER, name_fi TEXT NOT NULL,
  name_sv TEXT, kind TEXT);
CREATE TABLE meeting (id INTEGER PRIMARY KEY, body_id INTEGER, held_on TEXT, source_url TEXT,
  listed_status TEXT);
CREATE TABLE document (id INTEGER PRIMARY KEY, meeting_id INTEGER, kind TEXT, source_url TEXT);
INSERT INTO organisation VALUES (1, 'pirha', 'Pirkanmaan hyvinvointialue', NULL, 'county', 'cloudnc', 'https://example.org');
INSERT INTO body VALUES (1, 1, 'Aluevaltuusto', NULL, 'council');
INSERT INTO meeting VALUES (1, 1, '2025-11-03', 'https://example.org/meeting/1', 'minutes');
INSERT INTO document VALUES (1, 1, 'minutes', 'https://example.org/minutes.pdf'),
  (2, 1, 'item', 'https://example.org/item/9');
`;

/** The shared vote tables (pipeline/raw_store.py), as step 3 and Eduskunta write them. */
const VOTE_SCHEMA = `
CREATE TABLE agenda_item (id INTEGER PRIMARY KEY, meeting_id INTEGER, section_no TEXT, title TEXT,
  document_id INTEGER, vote_candidate INTEGER);
CREATE TABLE vote (id INTEGER PRIMARY KEY, agenda_item_id INTEGER, seq INTEGER, question TEXT,
  yes_means TEXT, no_means TEXT, stated_yes INTEGER, stated_no INTEGER, stated_blank INTEGER,
  stated_absent INTEGER, stated_total INTEGER, status TEXT, problems TEXT, extracted_by TEXT,
  source_url TEXT, source_page INTEGER, source_quote TEXT, external_id TEXT);
CREATE TABLE ballot (id INTEGER PRIMARY KEY, vote_id INTEGER, name TEXT, party TEXT,
  person_external_id TEXT, person_id INTEGER, choice TEXT);
INSERT INTO agenda_item VALUES (1, 1, '12', 'Talousarvio 2026', 2, 1), (2, 1, '9', 'Aloite', 1, 0);
INSERT INTO vote VALUES
  (1, 1, 1, 'Talousarvio 2026', 'Esitys', 'Muutosesitys', 45, 30, 2, NULL, NULL, 'valid', '[]',
   'codex', NULL, NULL, 'JAA 45, EI 30', NULL),
  (2, 1, 2, 'Ponsi', 'Esitys', 'Ponsi', NULL, NULL, NULL, NULL, NULL, 'needs_review',
   '["quote_not_found"]', 'codex', NULL, NULL, 'x', NULL),
  (3, 2, 1, 'Hylätty', NULL, NULL, 1, 1, 0, 0, NULL, 'rejected', '[]', 'codex', NULL, NULL, 'y', NULL);
INSERT INTO ballot (vote_id, name, party, choice) VALUES
  (2, 'Virtanen', NULL, 'no'), (2, 'Korhonen', NULL, 'yes'), (2, 'Nieminen', NULL, 'no'),
  (3, 'Virtanen', NULL, 'yes');
`;

/** The tables build step 2 adds (pipeline/raw_store.py), trimmed to what the site reads. */
const STEP2_SCHEMA = `
CREATE TABLE agenda_item (id INTEGER PRIMARY KEY, meeting_id INTEGER, section_no TEXT, title TEXT,
  text TEXT, document_id INTEGER, source TEXT, minutes_document_id INTEGER, minutes_page INTEGER,
  vote_candidate INTEGER, vote_terms TEXT, vote_attachment_ids TEXT, updated_at TEXT);
INSERT INTO agenda_item VALUES
  (1, 1, '10', 'Kymmenes', 'teksti', 2, 'item_page', 1, 4, 1, '["äänestys","jaa"]', '[]', ''),
  (2, 1, '9', 'Yhdeksäs', 'teksti', 1, 'minutes_pdf', 1, 2, 0, '[]', '[]', ''),
  (3, 1, '9a', 'Lisäasia', 'teksti', 1, 'minutes_pdf', NULL, NULL, NULL, NULL, NULL, '');
`;

/** The people tables (pipeline/raw_store.py), with two people linked to vote 2's ballots. */
const PEOPLE_SCHEMA = `
CREATE TABLE party (id INTEGER PRIMARY KEY, slug TEXT, name_fi TEXT, name_sv TEXT, name_en TEXT,
  abbreviation_fi TEXT, abbreviation_sv TEXT);
CREATE TABLE person (id INTEGER PRIMARY KEY, uuid TEXT, slug TEXT, given_names TEXT, calling_name TEXT,
  family_name TEXT, display_name TEXT, sort_key TEXT, birth_date TEXT, birth_place TEXT,
  home_municipality TEXT, profession TEXT, source TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE person_name (person_id INTEGER, name_key TEXT, name TEXT, kind TEXT);
CREATE TABLE person_identifier (person_id INTEGER, scheme TEXT, value TEXT);
CREATE TABLE party_membership (id INTEGER PRIMARY KEY, person_id INTEGER, party_id INTEGER,
  group_name TEXT, starts_on TEXT, ends_on TEXT, source TEXT);
CREATE TABLE membership (id INTEGER PRIMARY KEY, person_id INTEGER, organisation_id INTEGER,
  organisation_kind TEXT, organisation_fi TEXT, organisation_sv TEXT, body_fi TEXT, body_sv TEXT,
  role TEXT, title TEXT, constituency_fi TEXT, constituency_sv TEXT, party_id INTEGER,
  starts_on TEXT, ends_on TEXT, source TEXT);
CREATE TABLE person_link (id INTEGER PRIMARY KEY, person_id INTEGER, kind TEXT, url TEXT, label TEXT,
  source TEXT, checked_on TEXT);
INSERT INTO party VALUES (1, 'kok', 'Kansallinen Kokoomus', 'Samlingspartiet', NULL, 'KOK', 'SAML'),
  (2, 'sd', 'SDP', NULL, NULL, 'SDP', NULL);
INSERT INTO person VALUES
  (1, 'u-1', 'matti-virtanen', 'Matti', NULL, 'Virtanen', 'Matti Virtanen', 'virtanen matti', NULL, NULL,
   NULL, NULL, 'ballot', '', ''),
  (2, 'u-2', 'liisa-korhonen', 'Liisa', NULL, 'Korhonen', 'Liisa Korhonen', 'korhonen liisa', NULL, NULL,
   NULL, NULL, 'ballot', '', '');
INSERT INTO person_name VALUES (1, 'matti virtanen', 'Matti Virtanen', 'given'),
  (1, 'virtanen', 'Virtanen', 'written'), (2, 'korhonen liisa', 'Korhonen Liisa', 'written');
INSERT INTO person_identifier VALUES (1, 'ballot:pirha', 'virtanen'), (1, 'wikidata', 'Q1');
INSERT INTO party_membership (person_id, party_id, starts_on, ends_on, source) VALUES
  (1, 1, '2024-01-01', '2024-12-31', 'ballots'), (1, 2, '2025-01-01', NULL, 'ballots');
INSERT INTO membership (person_id, organisation_id, organisation_kind, organisation_fi, body_fi, role,
  party_id, starts_on, ends_on, source) VALUES
  (1, 1, 'county', 'Pirkanmaan hyvinvointialue', 'Aluevaltuusto', 'member', 2, '2025-11-03', NULL, 'ballots'),
  (1, NULL, 'other', 'Lautakunta', 'Lautakunta', 'chair', NULL, '2020-01-01', '2021-01-01', 'manual');
INSERT INTO person_link (person_id, kind, url, label, source) VALUES
  (1, 'website', 'https://example.org/', 'example.org', 'manual');
UPDATE ballot SET person_id = 1, party = 'SDP' WHERE name = 'Virtanen';
UPDATE ballot SET person_id = 2, party = 'SDP' WHERE name = 'Korhonen';
UPDATE ballot SET party = 'SDP' WHERE name = 'Nieminen';
`;

function makeDb(schema: string): string {
  const path = join(mkdtempSync(join(tmpdir(), 'vahti-')), 'vahti.sqlite');
  const db = new DatabaseSync(path);
  db.exec(schema);
  db.close();
  return path;
}

describe('parseTarget', () => {
  it('defaults to the repo data directory', () => {
    const t = parseTarget(undefined);
    assert.equal(t.engine, 'sqlite');
    assert.ok(t.engine === 'sqlite' && t.path.endsWith(join('data', 'vahti.sqlite')));
  });

  it('recognises Postgres URLs and sqlite: paths', () => {
    assert.deepEqual(parseTarget('postgresql://u:p@h/db'), { engine: 'postgres', url: 'postgresql://u:p@h/db' });
    assert.deepEqual(parseTarget('sqlite:./x.sqlite'), { engine: 'sqlite', path: './x.sqlite' });
  });
});

describe('postgres placeholders', () => {
  it('numbers ? in order', () => {
    assert.equal(toPostgresPlaceholders('a = ? AND b = ? LIMIT ?'), 'a = $1 AND b = $2 LIMIT $3');
  });
});

describe('sqlite store', () => {
  it('returns null when the file is missing', async () => {
    assert.equal(await openDatabase('/nonexistent/vahti.sqlite'), null);
  });

  it('counts the pipeline tables and has no votes before step 5', async () => {
    const db = await openDatabase(makeDb(PIPELINE_SCHEMA));
    assert.ok(db);
    assert.deepEqual(await getOverview(db), {
      organisations: 1,
      bodies: 1,
      meetings: 1,
      documents: 2,
      agendaItems: 0,
      voteCandidates: 0,
      votes: 0,
    });
    const [meeting] = await listMeetings(db);
    assert.equal(meeting?.items, 0);
    assert.deepEqual(await listAgendaItems(db, 1), []);
    assert.deepEqual(await listVotes(db), []);
    assert.deepEqual(await listBallots(db, 1), []);
    await db.close();
  });

  it('counts the files a meeting links to that the publisher did not have', async () => {
    const db = await openDatabase(
      makeDb(
        PIPELINE_SCHEMA +
          `CREATE TABLE missing_file (id INTEGER PRIMARY KEY, meeting_id INTEGER, source_url TEXT);
           INSERT INTO missing_file VALUES (1, 1, 'https://example.org/a.pdf'), (2, 1, 'https://example.org/b.pdf');`,
      ),
    );
    assert.ok(db);
    const [meeting] = await listMeetings(db);
    assert.equal(meeting?.missing_files, 2);
    await db.close();
  });

  it('lists meetings and agenda items from step 2', async () => {
    const db = await openDatabase(makeDb(PIPELINE_SCHEMA + STEP2_SCHEMA));
    assert.ok(db);
    const overview = await getOverview(db);
    assert.equal(overview.agendaItems, 3);
    assert.equal(overview.voteCandidates, 1);

    const [meeting] = await listMeetings(db);
    assert.equal(meeting?.items, 3);
    assert.equal(meeting?.vote_candidates, 1);
    assert.equal('missing_files' in meeting!, false);
    assert.equal(meeting?.listed_status, 'minutes');
    assert.equal(meeting?.organisation_slug, 'pirha');
    assert.deepEqual(await listRegions(db), [
      { slug: 'pirha', name_fi: 'Pirkanmaan hyvinvointialue', name_sv: null, kind: 'county', genitive_fi: null },
    ]);
    assert.equal((await getMeeting(db, 1))?.body_fi, 'Aluevaltuusto');
    assert.equal(await getMeeting(db, 99), null);

    const items = await listAgendaItems(db, 1);
    assert.deepEqual(
      items.map((i) => i.section_no),
      ['9', '9a', '10'],
    );
    const [nine, nineA, ten] = items;
    assert.deepEqual(ten?.vote_terms, ['äänestys', 'jaa']);
    assert.equal(ten?.source_url, 'https://example.org/item/9');
    assert.equal(ten?.minutes_url, 'https://example.org/minutes.pdf');
    assert.equal(ten?.minutes_page, 4);
    assert.equal(nine?.source, 'minutes_pdf');
    assert.deepEqual(nineA?.vote_terms, []);
    assert.equal(nineA?.minutes_url, null);
    await db.close();
  });

  it('lists votes per meeting with counts, leaving out rejected ones', async () => {
    const db = await openDatabase(makeDb(PIPELINE_SCHEMA + VOTE_SCHEMA));
    assert.ok(db);
    assert.equal((await getOverview(db)).votes, 2);
    const [meeting] = await listMeetings(db);
    assert.equal(meeting?.votes, 2);

    const votes = await listVotes(db);
    assert.deepEqual(
      votes.map((v) => [v.id, v.section_no, v.seq, v.status]),
      [
        [1, '12', 1, 'valid'],
        [2, '12', 2, 'needs_review'],
      ],
    );
    const [first, second] = votes;
    assert.equal(first?.held_on, '2025-11-03');
    assert.equal(first?.meeting_id, 1);
    assert.equal(first?.body_fi, 'Aluevaltuusto');
    assert.equal(first?.item_title, 'Talousarvio 2026');
    // Stated counts win; a count the source omits stays null when there are no ballots.
    assert.deepEqual(first?.counts, { yes: 45, no: 30, blank: 2, absent: null });
    assert.equal(first?.outcome, 'yes');
    assert.equal(first?.ballots, 0);
    // Falls back to the item page when the vote has no page of its own.
    assert.equal(first?.source_url, 'https://example.org/item/9');
    // Stored without a uuid: the one the pipeline would give it (pipeline/votes.py),
    // so it still has its own page and links to it do not go to the meeting.
    assert.equal(first?.uuid, 'e2745573-0478-5011-a427-be2081ad9eaa');
    // No stated counts: the ballots are tallied.
    assert.deepEqual(second?.counts, { yes: 1, no: 2, blank: 0, absent: 0 });
    assert.equal(second?.outcome, 'no');
    assert.deepEqual(second?.problems, ['quote_not_found']);

    const ballots = await listBallots(db, 1);
    assert.deepEqual(
      ballots.map((b) => [b.vote_id, b.name, b.choice]),
      [
        [2, 'Virtanen', 'no'],
        [2, 'Korhonen', 'yes'],
        [2, 'Nieminen', 'no'],
      ],
    );
    await db.close();
  });

  it('reads vote tables written before the problems column', async () => {
    const schema = VOTE_SCHEMA.replace(' problems TEXT,', '').replace(/'(\[\]|\["quote_not_found"\])',\s*/g, '');
    const db = await openDatabase(makeDb(PIPELINE_SCHEMA + schema));
    assert.ok(db);
    const votes = await listVotes(db);
    assert.equal(votes.length, 2);
    assert.deepEqual(votes[1]?.problems, []);
    await db.close();
  });
});

describe('people', () => {
  it('has no one before the people tables exist', async () => {
    const db = await openDatabase(makeDb(PIPELINE_SCHEMA + VOTE_SCHEMA));
    assert.ok(db);
    assert.deepEqual(await listPeople(db), []);
    await db.close();
  });

  it('lists people with their party, names, ids, seats, party history and links', async () => {
    const db = await openDatabase(makeDb(PIPELINE_SCHEMA + VOTE_SCHEMA + PEOPLE_SCHEMA));
    assert.ok(db);
    const people = await listPeople(db);
    assert.deepEqual(people.map((p) => p.slug), ['liisa-korhonen', 'matti-virtanen']);
    const matti = people[1]!;
    assert.equal(matti.party?.slug, 'sd');
    assert.deepEqual(matti.names, ['Matti Virtanen', 'Virtanen']);
    assert.deepEqual(matti.identifiers, [{ scheme: 'wikidata', value: 'Q1' }]);
    assert.deepEqual(matti.seats.map((s) => [s.organisation_slug, s.body_fi, s.role, s.party?.slug ?? null]), [
      ['pirha', 'Aluevaltuusto', 'member', 'sd'],
      [null, 'Lautakunta', 'chair', null],
    ]);
    assert.deepEqual(matti.parties.map((s) => [s.party.slug, s.ends_on]), [['sd', null], ['kok', '2024-12-31']]);
    assert.equal(matti.links[0]?.url, 'https://example.org/');
    // Vote 3 is rejected, so only vote 2 counts.
    assert.equal(matti.ballot_count, 1);
    await db.close();
  });

  it('gives each person their ballots with the party majority of the meeting pages', async () => {
    const db = await openDatabase(makeDb(PIPELINE_SCHEMA + VOTE_SCHEMA + PEOPLE_SCHEMA));
    assert.ok(db);
    const votes = await listVotes(db);
    const book = new PartyBook(await listParties(db), await listPeople(db));
    const resolved = [...(await listBallotsByMeeting(db)).values()].flatMap((list) =>
      book.resolve(list, new Map(votes.map((v) => [v.id, v]))),
    );
    const ballots = personBallots(resolved, new Map(votes.map((v) => [v.id, v])));
    const [mattis] = [ballots.get(1)!];
    assert.equal(mattis.length, 1);
    assert.deepEqual(
      { vote: mattis[0]!.vote_id, choice: mattis[0]!.choice, majority: mattis[0]!.party_majority, status: mattis[0]!.status },
      { vote: 2, choice: 'no', majority: 'no', status: 'needs_review' },
    );
    assert.equal(ballots.get(2)?.[0]?.choice, 'yes');
    await db.close();
  });

  it('links ballots to their people, and lists the parties', async () => {
    const db = await openDatabase(makeDb(PIPELINE_SCHEMA + VOTE_SCHEMA + PEOPLE_SCHEMA));
    assert.ok(db);
    const ballots = await listBallots(db, 1);
    assert.deepEqual(
      ballots.map((b) => [b.name, b.party, b.person_id, b.person_slug]),
      [
        ['Virtanen', 'SDP', 1, 'matti-virtanen'],
        ['Korhonen', 'SDP', 2, 'liisa-korhonen'],
        ['Nieminen', 'SDP', null, null],
      ],
    );
    assert.deepEqual((await listParties(db)).map((p) => p.slug), ['kok', 'sd']);
    await db.close();
  });

  it('finds a majority only when one choice leads', () => {
    assert.equal(majorityOf(['yes', 'no', 'no', 'absent']), 'no');
    assert.equal(majorityOf(['yes', 'no']), null);
    assert.equal(majorityOf(['absent']), null);
  });
});

describe('describeError', () => {
  it('lists the inner errors of an empty AggregateError and hides the password', async () => {
    const { describeError, parseTarget } = await import('../src/db/client.ts');
    const inner = Object.assign(new Error('connect ENETUNREACH'), {
      code: 'ENETUNREACH',
      address: '2a05:d016::1',
      port: 5432,
    });
    const target = parseTarget('postgresql://postgres:s3cret@db.abcd.supabase.co:5432/postgres');
    const text = describeError(new AggregateError([inner], ''), target);
    assert.match(text, /ENETUNREACH 2a05:d016::1:5432/);
    assert.match(text, /postgres@db\.abcd\.supabase\.co:5432/);
    assert.match(text, /Session pooler/);
    assert.doesNotMatch(text, /s3cret/);
  });

  it('hints at the pooler user name', async () => {
    const { describeError, parseTarget } = await import('../src/db/client.ts');
    const target = parseTarget('postgresql://vahti_site:x@aws-0-eu-north-1.pooler.supabase.com:5432/postgres');
    assert.match(describeError(new Error('Tenant or user not found'), target), /vahti_site\.abcd/);
  });
});

describe('batched reads', () => {
  /** A second meeting with its own item, vote and ballots, so grouping has something to tell apart. */
  const SECOND_MEETING = `
ALTER TABLE agenda_item ADD COLUMN text TEXT;
ALTER TABLE agenda_item ADD COLUMN source TEXT;
ALTER TABLE agenda_item ADD COLUMN minutes_document_id INTEGER;
ALTER TABLE agenda_item ADD COLUMN minutes_page INTEGER;
ALTER TABLE agenda_item ADD COLUMN vote_terms TEXT;
INSERT INTO meeting VALUES (2, 1, '2025-12-01', 'https://example.org/meeting/2', 'minutes');
INSERT INTO document VALUES (3, 2, 'minutes', 'https://example.org/minutes-2.pdf');
INSERT INTO agenda_item (id, meeting_id, section_no, title, document_id, vote_candidate)
  VALUES (3, 2, '4', 'Tilinpäätös', 3, 1), (4, 2, '2', 'Avaus', 3, 0);
INSERT INTO vote (id, agenda_item_id, seq, question, status) VALUES (4, 3, 1, 'Tilinpäätös', 'valid');
INSERT INTO ballot (vote_id, name, party, choice) VALUES (4, 'Virtanen', NULL, 'yes'), (4, 'Korhonen', NULL, 'absent');
`;

  it('groups every meeting the same way as the per-meeting queries', async () => {
    const db = await openDatabase(makeDb(PIPELINE_SCHEMA + VOTE_SCHEMA + SECOND_MEETING));
    assert.ok(db);
    const items = await listAgendaItemsByMeeting(db);
    const ballots = await listBallotsByMeeting(db);
    assert.deepEqual([...items.keys()].sort(), [1, 2]);
    for (const id of [1, 2]) {
      assert.deepEqual(items.get(id), await listAgendaItems(db, id));
      assert.deepEqual(ballots.get(id), await listBallots(db, id));
    }
    assert.deepEqual(
      items.get(2)?.map((i) => i.section_no),
      ['2', '4'],
    );
    // Counts come from grouped joins now; a meeting's rejected votes still do not count.
    const meetings = await listMeetings(db);
    assert.deepEqual(
      meetings.map((m) => [m.id, m.items, m.vote_candidates, m.votes]),
      [
        [2, 2, 1, 1],
        [1, 2, 1, 2],
      ],
    );
    const tallied = (await listVotes(db)).find((v) => v.id === 4);
    assert.deepEqual(tallied?.tally, { yes: 1, no: 0, blank: 0, absent: 1 });
    assert.equal(tallied?.ballots, 2);
    await db.close();
  });

  it('returns empty maps before the tables exist', async () => {
    const db = await openDatabase(makeDb(PIPELINE_SCHEMA));
    assert.ok(db);
    assert.equal((await listAgendaItemsByMeeting(db)).size, 0);
    assert.equal((await listBallotsByMeeting(db)).size, 0);
    await db.close();
  });

  it('asks the database about each table and column once', async () => {
    const asked: string[] = [];
    const inner: SqlClient = {
      engine: 'sqlite',
      all: async () => [],
      hasTable: async (name) => (asked.push(name), name === 'vote'),
      hasColumn: async (table, column) => (asked.push(`${table}.${column}`), true),
      close: async () => {},
    };
    const db = withSchemaCache(inner);
    assert.equal(await db.hasTable('vote'), true);
    assert.equal(await db.hasTable('vote'), true);
    assert.equal(await db.hasTable('ballot'), false);
    assert.equal(await db.hasColumn('vote', 'problems'), true);
    assert.equal(await db.hasColumn('vote', 'problems'), true);
    assert.deepEqual(asked, ['vote', 'ballot', 'vote.problems']);
  });
});

describe('currentParty', () => {
  const p = (slug: string) => ({ slug, name_fi: slug, name_sv: null, name_en: null, abbreviation_fi: null, abbreviation_sv: null }) as unknown as Party;
  const span = (slug: string, source: string, starts_on: string | null, ends_on: string | null): PartySpan => ({
    party: p(slug),
    group_name: null,
    group_name_sv: null,
    group_name_en: null,
    starts_on,
    ends_on,
    source,
  });

  it('takes an open span, by source, before one that ended', () => {
    assert.equal(currentParty([span('kok', 'ballots', '2024-01-01', '2025-01-01'), span('sd', 'ballots', '2025-01-01', null)])?.slug, 'sd');
    assert.equal(currentParty([span('pirha-uskuy', 'election', '2025-04-13', null), span('kok', 'ballots', '2025-06-01', null)])?.slug, 'kok');
    assert.equal(currentParty([span('kok', 'candidacy:av2025', '2025-04-13', null), span('sd', 'election', '2022-01-23', null)])?.slug, 'sd');
    assert.equal(currentParty([span('kesk', 'eduskunta', '2019-04-17', null), span('kok', 'ballots', '2025-01-01', null)])?.slug, 'kesk');
  });

  it('falls back to the span that ended last, and to nothing', () => {
    assert.equal(currentParty([span('kok', 'eduskunta', '2015-01-01', '2019-04-16'), span('sd', 'eduskunta', '2011-01-01', '2015-01-01')])?.slug, 'kok');
    assert.equal(currentParty([]), null);
  });
});
