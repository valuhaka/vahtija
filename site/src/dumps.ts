/**
 * Open data dumps: everything the site publishes, as files to download.
 *
 * The database keeps named ballots packed (a roster per body and 2 bits per
 * voter, pipeline/rosters.py) to stay small. People who want the data in
 * bulk should not have to unpack that, or page through an API, so every
 * build writes the published data out again, unpacked, to dist/data/:
 *
 *   ballots.csv.gz        one row per voter per vote (the big one)
 *   votes.csv.gz          one row per vote, with counts and the question
 *   meetings.csv.gz, agenda_items.csv.gz, people.csv.gz, parties.csv.gz,
 *   organisations.csv.gz
 *   vahti.sqlite.gz       all of the above as tables of one SQLite database
 *   agenda_item_text-<year>.csv.gz   the text of each agenda item, by the
 *                         year of its meeting: the bulk of the bytes, so
 *                         kept apart and split to stay under the size limit
 *   index.json            what each file holds: columns, rows, size, sha256
 *
 * CSV is UTF-8, comma-separated, RFC 4180 quoting, with a header row, and
 * gzipped. Ids are the site's (meeting 12 is /meetings/12/); people and
 * parties are named by the slug of their page. The files are made from the
 * same rows the pages are, so they always agree with the site.
 *
 * Cloudflare serves files of up to 25 MiB as static assets. A CSV file
 * that would be bigger is split by rows into parts, each a complete CSV
 * with its header (ballots.part1.csv.gz, ballots.part2.csv.gz, ...); the
 * SQLite file is split by bytes (vahti.sqlite.gz.part1, ...), to be joined
 * with `cat` before gunzip. index.json lists every part. With every
 * municipal council since 2020 the item text of one year is about 40 MB
 * and the SQLite file about 40 MB (docs/storage.md).
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { gzip as gzipCallback } from 'node:zlib';
import { SITE_HOST } from './origin.ts';
import type {
  AgendaItem,
  MeetingSummary,
  Party,
  Person,
  Region,
  VoteBallot,
  VoteSummary,
} from './db/index.ts';

const gzipAsync = promisify(gzipCallback);

/**
 * gzip level for the dumps. Level 9 took about 22 s of a 50 s build for
 * files 0.7% smaller than level 6 (the default), which takes about 4 s.
 * The compression runs on libuv's thread pool, several files at once and
 * beside the page rendering (scripts/build.ts).
 */
export const GZIP_LEVEL = 6;

/** Cloudflare Workers static assets: the largest file it serves. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

export interface DumpData {
  regions: readonly Region[];
  meetings: readonly MeetingSummary[];
  items: ReadonlyMap<number, readonly AgendaItem[]>;
  votes: readonly VoteSummary[];
  ballots: ReadonlyMap<number, readonly VoteBallot[]>;
  people: readonly Person[];
  parties: readonly Party[];
}

type Cell = string | number | null;
type ColumnType = 'text' | 'integer';

interface Table {
  name: string;
  /** Left out of vahti.sqlite.gz (the item text, which is most of the bytes). */
  csvOnly?: boolean;
  description: string;
  columns: [name: string, type: ColumnType, description: string][];
  rows: Cell[][];
}

export interface DumpFile {
  path: string;
  format: 'csv.gz' | 'sqlite.gz';
  description: string;
  rows: number | null;
  bytes: number;
  sha256: string;
  columns?: { name: string; type: ColumnType; description: string }[];
  /** Set when a file was too big to split under MAX_FILE_BYTES and was left out. */
  omitted?: string;
  /** For a part of a split file: which part, of how many, and the whole file's name. */
  part?: { index: number; of: number; of_file: string };
}

export interface Manifest {
  generated_at: string;
  description: string;
  /** SPDX id of the license the files are published under. */
  license: string;
  license_url: string;
  files: DumpFile[];
}

/** The published data as tables, one row per entity. */
export function dumpTables(data: DumpData): Table[] {
  const votesById = new Map(data.votes.map((v) => [v.id, v]));
  const ballots: Cell[][] = [];
  for (const list of data.ballots.values()) {
    for (const b of list) {
      if (!votesById.has(b.vote_id)) continue;
      ballots.push([b.vote_id, b.person_slug, b.name, b.party, b.choice]);
    }
  }
  ballots.sort((a, b) => Number(a[0]) - Number(b[0]));
  const items: Cell[][] = [];
  const textByYear = new Map<string, Cell[][]>();
  const heldOn = new Map(data.meetings.map((m) => [m.id, m.held_on]));
  for (const [meetingId, list] of data.items) {
    const year = (heldOn.get(meetingId) ?? 'unknown').slice(0, 4);
    for (const i of list) {
      items.push([
        i.id, meetingId, i.section_no, i.title, i.source, i.source_url, i.minutes_url,
        i.minutes_page, i.vote_candidate,
      ]); // prettier-ignore
      const rows = textByYear.get(year) ?? [];
      rows.push([i.id, i.text]);
      textByYear.set(year, rows);
    }
  }
  items.sort((a, b) => Number(a[0]) - Number(b[0]));
  const texts: Table[] = [...textByYear.keys()].sort().map((year) => ({
    name: `agenda_item_text-${year}`,
    description: `The text of the agenda items of meetings held in ${year}.`,
    csvOnly: true,
    columns: [
      ['agenda_item_id', 'integer', 'agenda_items.id'],
      ['text', 'text', 'the item text as extracted'],
    ],
    rows: (textByYear.get(year) ?? []).sort((a, b) => Number(a[0]) - Number(b[0])),
  }));
  const identifier = (p: Person, scheme: string) => p.identifiers.find((i) => i.scheme === scheme)?.value ?? null;

  return [
    {
      name: 'ballots',
      description: 'Named ballots: one row per voter per vote.',
      columns: [
        ['vote_id', 'integer', 'votes.id'],
        ['person', 'text', 'people.slug of the voter; empty when not linked to a person'],
        ['name', 'text', 'the name as printed in the source'],
        ['party', 'text', 'the party or group as printed in the source, if any'],
        ['choice', 'text', 'yes, no, blank or absent'],
      ],
      rows: ballots,
    },
    {
      name: 'votes',
      description: 'Votes, newest first. Rejected extractions are left out; needs_review ones failed a check.',
      columns: [
        ['id', 'integer', 'the vote'],
        ['meeting_id', 'integer', 'meetings.id; the page is /meetings/<id>/'],
        ['agenda_item_id', 'integer', 'agenda_items.id'],
        ['held_on', 'text', 'meeting date, YYYY-MM-DD'],
        ['organisation', 'text', 'organisations.slug'],
        ['body_fi', 'text', 'the body that voted, in Finnish'],
        ['body_kind', 'text', 'council (valtuusto), board (hallitus), committee or plenary'],
        ['section_no', 'text', 'agenda item (§) number'],
        ['item_title', 'text', 'agenda item title'],
        ['seq', 'integer', 'order of the vote within its item, from 1'],
        ['question', 'text', 'what was voted on'],
        ['yes_means', 'text', 'the proposal a yes supported, when stated'],
        ['no_means', 'text', 'the proposal a no supported, when stated'],
        ['stated_yes', 'integer', 'count as the source states it; empty when not stated'],
        ['stated_no', 'integer', ''],
        ['stated_blank', 'integer', ''],
        ['stated_absent', 'integer', ''],
        ['ballots', 'integer', 'number of named ballots'],
        ['tally_yes', 'integer', 'named ballots that are yes'],
        ['tally_no', 'integer', ''],
        ['tally_blank', 'integer', ''],
        ['tally_absent', 'integer', ''],
        ['outcome', 'text', 'yes, no or tie, from the stated counts or else the tally'],
        ['status', 'text', 'valid, or needs_review when a check failed'],
        ['problems', 'text', 'the failed checks, separated by "; "'],
        ['extracted_by', 'text', 'source (structured data, e.g. Parliament) or the extraction method'],
        ['source_url', 'text', 'where the vote can be checked'],
        ['source_page', 'integer', 'page of the minutes PDF, when known'],
      ],
      rows: data.votes.map((v) => [
        v.id, v.meeting_id, v.agenda_item_id, v.held_on, v.organisation_slug, v.body_fi,
        v.body_kind, v.section_no, v.item_title, v.seq, v.question, v.yes_means, v.no_means, v.stated_yes,
        v.stated_no, v.stated_blank, v.stated_absent, v.ballots, v.tally.yes, v.tally.no,
        v.tally.blank, v.tally.absent, v.outcome, v.status, v.problems.join('; '), v.extracted_by,
        v.source_url, v.source_page,
      ]), // prettier-ignore
    },
    {
      name: 'meetings',
      description: 'Meetings, newest first.',
      columns: [
        ['id', 'integer', 'the meeting; its page is /meetings/<id>/'],
        ['held_on', 'text', 'YYYY-MM-DD'],
        ['organisation', 'text', 'organisations.slug'],
        ['body_fi', 'text', 'the body, in Finnish'],
        ['body_sv', 'text', 'the body, in Swedish'],
        ['body_kind', 'text', 'council (valtuusto), board (hallitus), committee or plenary'],
        ['listed_status', 'text', 'minutes, minutes_unchecked or agenda, as the publisher lists it'],
        ['source_url', 'text', 'the meeting on the publisher\'s site'],
      ],
      rows: data.meetings.map((m) => [
        m.id, m.held_on, m.organisation_slug, m.body_fi, m.body_sv, m.body_kind, m.listed_status, m.source_url,
      ]), // prettier-ignore
    },
    {
      name: 'agenda_items',
      description: 'Agenda items (§) split from the minutes; their text is in agenda_item_text-<year>.',
      columns: [
        ['id', 'integer', 'the item'],
        ['meeting_id', 'integer', 'meetings.id'],
        ['section_no', 'text', '§ number, e.g. 12 or 12a'],
        ['title', 'text', ''],
        ['source', 'text', 'item_page, minutes_pdf or api: where the text came from'],
        ['source_url', 'text', 'the item page, or the minutes PDF'],
        ['minutes_url', 'text', 'the minutes PDF, when the item was found in it'],
        ['minutes_page', 'integer', 'first page of the item in the minutes PDF'],
        ['vote_candidate', 'integer', '1 when the keyword filter found signs of a vote'],
      ],
      rows: items,
    },
    {
      name: 'people',
      description: 'Representatives: MPs and councillors who have voted, or hold a seat.',
      columns: [
        ['slug', 'text', 'the person; their page is /person/<slug>/'],
        ['uuid', 'text', 'stable id'],
        ['display_name', 'text', ''],
        ['given_names', 'text', ''],
        ['calling_name', 'text', ''],
        ['family_name', 'text', ''],
        ['party', 'text', 'parties.slug of the current party'],
        ['birth_date', 'text', 'YYYY-MM-DD, as Parliament publishes it for MPs'],
        ['birth_place', 'text', ''],
        ['home_municipality', 'text', ''],
        ['profession', 'text', ''],
        ['eduskunta_id', 'text', 'Parliament\'s person number (henkilönumero)'],
        ['wikidata', 'text', 'Wikidata item'],
        ['source', 'text', 'eduskunta (Parliament\'s roster), ballot (names in minutes) or manual'],
        ['ballots', 'integer', 'named ballots in ballots'],
      ],
      rows: data.people.map((p) => [
        p.slug, p.uuid, p.display_name, p.given_names, p.calling_name, p.family_name,
        p.party?.slug ?? null, p.birth_date, p.birth_place, p.home_municipality, p.profession,
        identifier(p, 'eduskunta'), identifier(p, 'wikidata'), p.source, p.ballot_count,
      ]), // prettier-ignore
    },
    {
      name: 'parties',
      description: 'Parties.',
      columns: [
        ['slug', 'text', 'the party; its page is /party/<slug>/'],
        ['name_fi', 'text', ''],
        ['name_sv', 'text', ''],
        ['name_en', 'text', ''],
        ['abbreviation_fi', 'text', ''],
        ['abbreviation_sv', 'text', ''],
      ],
      rows: data.parties.map((p) => [p.slug, p.name_fi, p.name_sv, p.name_en, p.abbreviation_fi, p.abbreviation_sv]),
    },
    {
      name: 'organisations',
      description: 'Parliament, wellbeing services counties and municipalities.',
      columns: [
        ['slug', 'text', 'the organisation; its page is /<slug>/'],
        ['name_fi', 'text', ''],
        ['name_sv', 'text', ''],
        ['kind', 'text', 'parliament, county or municipality'],
      ],
      rows: data.regions.map((r) => [r.slug, r.name_fi, r.name_sv, r.kind]),
    },
    ...texts,
  ];
}

/** One CSV field, quoted when it has to be (RFC 4180). */
export function csvField(value: Cell): string {
  if (value === null || value === undefined) return '';
  const s = String(value);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function toCsv(table: Table): string {
  const lines = [table.columns.map(([name]) => name).join(',')];
  for (const row of table.rows) lines.push(row.map(csvField).join(','));
  return lines.join('\r\n') + '\r\n';
}

/** All tables in one SQLite file, returned as bytes. */
export async function toSqlite(tables: Table[], scratch: string): Promise<Buffer> {
  const file = join(scratch, 'vahti.sqlite');
  await rm(file, { force: true });
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;');
    db.exec('BEGIN');
    for (const t of tables) {
      if (t.csvOnly) continue;
      const cols = t.columns.map(([name, type]) => `"${name}" ${type.toUpperCase()}`).join(', ');
      db.exec(`CREATE TABLE "${t.name}" (${cols})`);
      const insert = db.prepare(`INSERT INTO "${t.name}" VALUES (${t.columns.map(() => '?').join(', ')})`);
      for (const row of t.rows) insert.run(...row.map((v) => v ?? null));
    }
    db.exec('CREATE INDEX ballots_vote ON ballots(vote_id); CREATE INDEX ballots_person ON ballots(person);');
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  const bytes = await readFile(file);
  await rm(file, { force: true });
  return bytes;
}

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Parts of a file split to stay under the size limit: `ballots.part2.csv.gz`, `vahti.sqlite.gz.part2`. */
export function partPath(path: string, index: number): string {
  return path.endsWith('.csv.gz') ? path.replace(/\.csv\.gz$/, `.part${index}.csv.gz`) : `${path}.part${index}`;
}

/** Write every dump into `dir` (dist/data) and return what was written. */
export async function writeDumps(
  dir: string,
  data: DumpData,
  now: Date = new Date(),
  maxBytes: number = MAX_FILE_BYTES,
): Promise<Manifest> {
  await mkdir(dir, { recursive: true });
  const tables = dumpTables(data);
  const entry = (path: string, format: DumpFile['format'], description: string, gz: Buffer, rows: number | null, table?: Table): DumpFile => {
    const e: DumpFile = { path, format, description, rows, bytes: gz.length, sha256: sha256(gz) };
    if (table) e.columns = table.columns.map(([name, type, desc]) => ({ name, type, description: desc }));
    return e;
  };
  /** A file to write, or (gz null) one left out for its size. */
  type Out = [DumpFile, Buffer | null];
  const omit = (e: DumpFile): Out => {
    e.omitted = `over ${maxBytes / 1024 / 1024} MiB, the largest file Cloudflare serves`;
    console.warn(`[vahti] data dump ${e.path} is ${(e.bytes / 1024 / 1024).toFixed(1)} MiB; left out (see docs/storage.md)`);
    return [e, null];
  };
  const gzip = (text: string) => gzipAsync(Buffer.from(text, 'utf8'), { level: GZIP_LEVEL });

  // A table as one CSV file, or split by rows into as many parts as it takes.
  const addCsv = async (t: Table): Promise<Out[]> => {
    const path = `${t.name}.csv.gz`;
    const whole = await gzip(toCsv(t));
    if (whole.length <= maxBytes) return [[entry(path, 'csv.gz', t.description, whole, t.rows.length, t), whole]];
    for (let n = Math.ceil(whole.length / (maxBytes * 0.9)); n <= t.rows.length; n += 1) {
      const size = Math.ceil(t.rows.length / n);
      const parts = Array.from({ length: Math.ceil(t.rows.length / size) }, (_, i) => t.rows.slice(i * size, (i + 1) * size));
      const gzs = await Promise.all(parts.map((rows) => gzip(toCsv({ ...t, rows }))));
      if (gzs.some((g) => g.length > maxBytes)) continue;
      return gzs.map((gz, i): Out => {
        const e = entry(partPath(path, i + 1), 'csv.gz', `${t.description} Part ${i + 1} of ${gzs.length}, by row order.`, gz, parts[i]!.length, t);
        e.part = { index: i + 1, of: gzs.length, of_file: path };
        return [e, gz];
      });
    }
    return [omit(entry(path, 'csv.gz', t.description, whole, t.rows.length, t))];
  };

  // The SQLite file is one database: split by bytes, joined again with cat.
  const addSqlite = async (): Promise<Out[]> => {
    const sqlitePath = 'vahti.sqlite.gz';
    const sqliteText = 'The tables above in one SQLite database (gunzip, then open with sqlite3, DuckDB, Datasette, ...).';
    const db = await gzipAsync(await toSqlite(tables, dir), { level: GZIP_LEVEL });
    if (db.length <= maxBytes) return [[entry(sqlitePath, 'sqlite.gz', sqliteText, db, null), db]];
    const of = Math.ceil(db.length / maxBytes);
    return Array.from({ length: of }, (_, i): Out => {
      const gz = db.subarray(i * maxBytes, (i + 1) * maxBytes);
      const e = entry(partPath(sqlitePath, i + 1), 'sqlite.gz', `${sqliteText} Part ${i + 1} of ${of}: join the parts in order (cat ${sqlitePath}.part* > ${sqlitePath}).`, gz, null);
      e.part = { index: i + 1, of, of_file: sqlitePath };
      return [e, gz];
    });
  };

  // Every file is compressed at once, on the thread pool; index.json keeps this order.
  const outs = (
    await Promise.all([
      ...tables.filter((t) => !t.csvOnly).map(addCsv),
      addSqlite(),
      ...tables.filter((t) => t.csvOnly).map(addCsv),
    ])
  ).flat();
  await Promise.all(outs.map(([e, gz]) => (gz ? writeFile(join(dir, e.path), gz) : undefined)));
  const files = outs.map(([e]) => e);
  const manifest: Manifest = {
    generated_at: now.toISOString(),
    description:
      'äänestykset.fi open data: votes, named ballots, meetings, agenda items and representatives as published on äänestykset.fi. Regenerated on every publish. Files over 25 MiB are split into parts (the part field). Credit "äänestykset.fi" and, for Parliament\'s votes, Eduskunta.',
    license: 'CC-BY-4.0',
    license_url: 'https://creativecommons.org/licenses/by/4.0/',
    files,
  };
  await writeFile(join(dir, 'index.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}
