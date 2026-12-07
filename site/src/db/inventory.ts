/**
 * The counts and sizes behind the About page's inventory charts
 * (src/inventory.ts): every query groups by level (organisation.kind), body
 * kind and year, so the build reads a few hundred rows, not the tables.
 * Kept apart from queries.ts because nothing else reads it.
 */
import type { SqlClient } from './client.ts';

/** Where a row of counts belongs: organisation.kind, body.kind and the meeting's year. */
export interface InventoryKey {
  kind: string;
  body_kind: string;
  year: string;
}

export interface DocumentCount extends InventoryKey {
  /** document.kind: 'minutes', 'agenda', 'item', 'attachment', 'meeting_page', 'vote_data'. */
  doc_kind: string;
  content_type: string | null;
  /** Document rows. */
  n: number;
  /** Distinct files among them: a file linked from two meetings is stored once. */
  files: number;
  /** Bytes of those distinct files whose size is known; null before document.bytes existed. */
  bytes: number | null;
  /** Distinct files whose size is not known yet (pipeline/doc_sizes.py). */
  unsized: number;
}

export interface ItemCount extends InventoryKey {
  /** agenda_item.source: 'item_page' | 'minutes_pdf' | 'api'. */
  source: string;
  n: number;
  /** Items the keyword filter marked as possible votes. */
  candidates: number;
}

export interface VoteCount extends InventoryKey {
  n: number;
  /** Votes with named ballots. */
  named: number;
  ballots: number;
}

export interface MeetingCount extends InventoryKey {
  n: number;
}

export interface TableSize {
  name: string;
  bytes: number;
}

export interface InventoryRows {
  meetings: MeetingCount[];
  documents: DocumentCount[];
  items: ItemCount[];
  votes: VoteCount[];
  /** Files a meeting links to that the publisher no longer serves (missing_file). */
  missing: MeetingCount[];
  organisations: number;
  bodies: number;
  people: number;
  parties: number;
  /** The database's size in bytes, and per table when the engine says; null when it cannot be read. */
  database: { bytes: number; tables: TableSize[] } | null;
}

const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));

const FROM_MEETING = `JOIN meeting m ON m.id = x.meeting_id
       JOIN body b ON b.id = m.body_id
       JOIN organisation o ON o.id = b.organisation_id`;
const KEY = `o.kind AS kind, b.kind AS body_kind, substr(m.held_on, 1, 4) AS year`;
const GROUP = `o.kind, b.kind, substr(m.held_on, 1, 4)`;

async function count(db: SqlClient, table: string): Promise<number> {
  if (!(await db.hasTable(table))) return 0;
  const rows = await db.all<{ n: unknown }>(`SELECT COUNT(*) AS n FROM ${table}`);
  return num(rows[0]?.n);
}

async function databaseSize(db: SqlClient): Promise<InventoryRows['database']> {
  try {
    if (db.engine === 'postgres') {
      const tables = await db.all<{ name: string; bytes: unknown }>(
        `SELECT c.relname AS name, pg_total_relation_size(c.oid) AS bytes
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'm')
          ORDER BY 2 DESC`,
      );
      const total = await db.all<{ bytes: unknown }>('SELECT pg_database_size(current_database()) AS bytes');
      return { bytes: num(total[0]?.bytes), tables: tables.map((t) => ({ name: t.name, bytes: num(t.bytes) })) };
    }
    const total = await db.all<{ bytes: unknown }>(
      'SELECT p.page_count * s.page_size AS bytes FROM pragma_page_count() p, pragma_page_size() s',
    );
    let tables: TableSize[] = [];
    try {
      // dbstat is in most SQLite builds, not all: then only the total.
      const rows = await db.all<{ name: string; bytes: unknown }>(
        `SELECT coalesce(m.tbl_name, d.name) AS name, SUM(d.pgsize) AS bytes
           FROM dbstat d LEFT JOIN sqlite_master m ON m.name = d.name
          GROUP BY 1 ORDER BY 2 DESC`,
      );
      tables = rows.map((t) => ({ name: t.name, bytes: num(t.bytes) }));
    } catch {
      tables = [];
    }
    return { bytes: num(total[0]?.bytes), tables };
  } catch (error) {
    console.warn(`[vahtija] database size not read: ${(error as Error).message}`);
    return null;
  }
}

/** Everything the inventory charts count, grouped; empty lists for tables not created yet. */
export async function listInventory(db: SqlClient): Promise<InventoryRows> {
  const has = async (t: string) => db.hasTable(t);
  const meetings = (await has('meeting'))
    ? await db.all<MeetingCount>(
        `SELECT ${KEY}, COUNT(*) AS n
           FROM meeting m
           JOIN body b ON b.id = m.body_id
           JOIN organisation o ON o.id = b.organisation_id
          GROUP BY ${GROUP}`,
      )
    : [];

  let documents: DocumentCount[] = [];
  if (await has('document')) {
    const sized = await db.hasColumn('document', 'bytes');
    // A file is counted (and sized) once, at the first document row that has it.
    documents = await db.all<DocumentCount>(
      `SELECT ${KEY}, x.kind AS doc_kind, x.content_type,
              COUNT(*) AS n,
              SUM(CASE WHEN x.id = f.first_id THEN 1 ELSE 0 END) AS files,
              ${sized ? 'SUM(CASE WHEN x.id = f.first_id THEN x.bytes END)' : 'NULL'} AS bytes,
              SUM(CASE WHEN x.id = f.first_id${sized ? ' AND x.bytes IS NULL' : ''} THEN 1 ELSE 0 END) AS unsized
         FROM document x
         JOIN (SELECT sha256, MIN(id) AS first_id FROM document GROUP BY sha256) f ON f.sha256 = x.sha256
         ${FROM_MEETING}
        GROUP BY ${GROUP}, x.kind, x.content_type`,
    );
  }

  const items = (await has('agenda_item'))
    ? await db.all<ItemCount>(
        `SELECT ${KEY}, x.source, COUNT(*) AS n,
                SUM(CASE WHEN x.vote_candidate = 1 THEN 1 ELSE 0 END) AS candidates
           FROM agenda_item x ${FROM_MEETING}
          GROUP BY ${GROUP}, x.source`,
      )
    : [];

  let votes: VoteCount[] = [];
  if (await has('vote')) {
    const packed = (await has('roster')) && (await db.hasColumn('vote', 'roster_id'));
    // Ballots from the roster sizes when packed: the ballot view unpacks every row.
    const ballots = packed
      ? 'LEFT JOIN roster r ON r.id = v.roster_id'
      : (await has('ballot'))
        ? 'LEFT JOIN (SELECT vote_id, COUNT(*) AS size FROM ballot GROUP BY vote_id) r ON r.vote_id = v.id'
        : 'LEFT JOIN (SELECT NULL AS size) r ON 1 = 0';
    votes = await db.all<VoteCount>(
      `SELECT ${KEY}, COUNT(*) AS n,
              SUM(CASE WHEN r.size > 0 THEN 1 ELSE 0 END) AS named,
              SUM(COALESCE(r.size, 0)) AS ballots
         FROM vote v
         JOIN agenda_item x ON x.id = v.agenda_item_id
         ${FROM_MEETING}
         ${ballots}
        WHERE v.status <> 'rejected'
        GROUP BY ${GROUP}`,
    );
  }

  const missing = (await has('missing_file'))
    ? await db.all<MeetingCount>(`SELECT ${KEY}, COUNT(*) AS n FROM missing_file x ${FROM_MEETING} GROUP BY ${GROUP}`)
    : [];

  const fix = <T extends object>(rows: T[], keys: (keyof T)[]): T[] =>
    rows.map((r) => {
      const out = { ...r, year: String((r as unknown as InventoryKey).year) };
      for (const k of keys) {
        const v = out[k];
        (out as Record<keyof T, unknown>)[k] = v === null || v === undefined ? null : Number(v);
      }
      return out;
    });

  return {
    meetings: fix(meetings, ['n']),
    documents: fix(documents, ['n', 'files', 'bytes', 'unsized']),
    items: fix(items, ['n', 'candidates']),
    votes: fix(votes, ['n', 'named', 'ballots']),
    missing: fix(missing, ['n']),
    organisations: await count(db, 'organisation'),
    bodies: await count(db, 'body'),
    people: await count(db, 'person'),
    parties: await count(db, 'party'),
    database: await databaseSize(db),
  };
}
