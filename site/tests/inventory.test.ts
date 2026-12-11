import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openDatabase } from '../src/db/index.ts';
import { listInventory } from '../src/db/inventory.ts';
import { computeInventory, fileType } from '../src/inventory.ts';
import { computeCoverage } from '../src/coverage.ts';
import type { SchemaFile } from '../src/render/schema-figure.ts';
import { renderAbout } from '../src/render/about.ts';
import { bytesText } from '../src/render/inventory.ts';

const SCHEMA = `
CREATE TABLE organisation (id INTEGER PRIMARY KEY, slug TEXT, name_fi TEXT, name_sv TEXT, kind TEXT, platform TEXT, base_url TEXT);
CREATE TABLE body (id INTEGER PRIMARY KEY, organisation_id INTEGER, name_fi TEXT, name_sv TEXT, kind TEXT);
CREATE TABLE meeting (id INTEGER PRIMARY KEY, body_id INTEGER, held_on TEXT, source_url TEXT);
CREATE TABLE document (id INTEGER PRIMARY KEY, meeting_id INTEGER, kind TEXT, source_url TEXT, content_type TEXT,
  r2_key TEXT, sha256 TEXT, fetched_at TEXT, bytes INTEGER);
CREATE TABLE agenda_item (id INTEGER PRIMARY KEY, meeting_id INTEGER, section_no TEXT, text TEXT, document_id INTEGER,
  source TEXT, vote_candidate INTEGER);
CREATE TABLE roster (id INTEGER PRIMARY KEY, body_id INTEGER, key TEXT, size INTEGER);
CREATE TABLE vote (id INTEGER PRIMARY KEY, agenda_item_id INTEGER, seq INTEGER, status TEXT, roster_id INTEGER);
CREATE TABLE person (id INTEGER PRIMARY KEY);
CREATE TABLE party (id INTEGER PRIMARY KEY);
INSERT INTO organisation VALUES (1, 'eduskunta', 'Eduskunta', NULL, 'parliament', 'api', ''),
  (2, 'pirha', 'Pirha', NULL, 'county', 'cloudnc', '');
INSERT INTO body VALUES (1, 1, 'Täysistunto', NULL, 'plenary'), (2, 2, 'Aluevaltuusto', NULL, 'council'),
  (3, 2, 'Aluehallitus', NULL, 'board');
INSERT INTO meeting VALUES (1, 1, '2024-02-01', 'a'), (2, 1, '2025-03-01', 'b'), (3, 2, '2025-04-01', 'c'),
  (4, 3, '2025-05-01', 'd'), (5, 3, '2025-06-01', 'e');
-- The same PDF linked from two meetings is one file of 1000 bytes; one file has no size yet.
INSERT INTO document VALUES
  (1, 1, 'vote_data', 'u1', 'application/json', 'k1', 's1', 'x', 300),
  (2, 3, 'minutes', 'u2', 'application/pdf', 'k2', 's2', 'x', 1000),
  (3, 4, 'attachment', 'u3', 'application/pdf', 'k2', 's2', 'x', 1000),
  (4, 4, 'item', 'u4', 'text/html; charset=utf-8', 'k4', 's4', 'x', NULL);
INSERT INTO agenda_item VALUES (1, 1, '1', 't', 1, 'api', 1), (2, 3, '1', 't', 2, 'minutes_pdf', 1),
  (3, 4, '1', 't', 4, 'item_page', 0);
INSERT INTO roster VALUES (1, 1, 'k', 200), (2, 2, 'k', 79);
INSERT INTO vote VALUES (1, 1, 1, 'valid', 1), (2, 1, 2, 'valid', 1), (3, 2, 1, 'valid', 2),
  (4, 2, 2, 'rejected', 2), (5, 3, 1, 'needs_review', NULL);
INSERT INTO person VALUES (1), (2), (3);
INSERT INTO party VALUES (1);
`;

async function inventory() {
  const path = join(mkdtempSync(join(tmpdir(), 'vahti-')), 'vahti.sqlite');
  const raw = new DatabaseSync(path);
  raw.exec(SCHEMA);
  raw.close();
  const db = await openDatabase(path);
  assert.ok(db);
  try {
    return await listInventory(db);
  } finally {
    await db.close();
  }
}

test('the inventory counts every record type by body and year, from the database', async () => {
  const rows = await inventory();
  const inv = computeInventory(rows);
  assert.deepEqual(
    inv.groups.map((g) => `${g.level}:${g.body}`),
    ['parliament:main', 'county:main', 'county:board'],
  );
  assert.deepEqual(inv.meetings.by, { 'parliament:main': 2, 'county:main': 1, 'county:board': 2 });
  assert.deepEqual(inv.years['parliament:main'], { first: 2024, last: 2025 });
  assert.deepEqual(inv.byYear.years, [2024, 2025]);
  assert.equal(inv.files.total, 4);
  assert.equal(inv.documents.attachment.total, 1);
  assert.equal(inv.items.total, 3);
  assert.equal(inv.itemsBySource.api.total, 1);
  assert.equal(inv.candidates.total, 2);
  // Rejected votes are left out; ballots come from the roster sizes.
  assert.equal(inv.votes.total, 4);
  assert.equal(inv.namedVotes.total, 3);
  assert.equal(inv.ballots.total, 479);
  assert.deepEqual(inv.byYear.measures.votes[2024], { 'parliament:main': 2 });
  // The shared PDF is one file, sized once; the HTML page is not sized yet.
  assert.deepEqual(inv.sizes.types.pdf, { files: 1, bytes: 1000 });
  assert.deepEqual(inv.sizes.total, { files: 3, bytes: 1300 });
  assert.equal(inv.sizes.unsized, 1);
  assert.deepEqual([inv.organisations, inv.bodies, inv.people, inv.parties], [2, 3, 3, 1]);
  assert.ok(inv.sizes.database && inv.sizes.database.bytes > 0);
});

test('file types come from the content type', () => {
  assert.equal(fileType('application/pdf'), 'pdf');
  assert.equal(fileType('text/html; charset=utf-8'), 'html');
  assert.equal(fileType('application/json'), 'json');
  assert.equal(fileType('application/msword'), 'other');
  assert.equal(fileType(null), 'other');
});

test('sizes are written for people', () => {
  assert.equal(bytesText(1300, 'en'), '1 kB');
  assert.equal(bytesText(5.5 * 1024 ** 2, 'en'), '5.5 MB');
  assert.equal(bytesText(3.25 * 1024 ** 3, 'fi'), '3,3 GB');
});

const schema = JSON.parse(readFileSync(new URL('../data/schema.json', import.meta.url), 'utf8')) as SchemaFile;

test('the About page shows the inventory under the timeline, in every language', async () => {
  const inv = computeInventory(await inventory());
  const coverage = computeCoverage([], { asOf: '2026-12-03' });
  for (const [locale, heading] of [
    ['fi', 'Paljonko kutakin on'],
    ['sv', 'Hur mycket det finns av varje'],
    ['en', 'How much of each'],
  ] as const) {
    const page = renderAbout(locale, { counties: null, meetings: null, regions: new Set(), coverage, inventory: inv, schema });
    assert.ok(page.includes(heading), locale);
    assert.ok(page.includes('href="#coverage-sizes"'), locale);
    assert.ok(page.includes('class="schema-figure"'), locale);
  }
  const en = renderAbout('en', { counties: null, meetings: null, regions: new Set(), coverage, inventory: inv, schema });
  // Every table is drawn, the counted ones with their count.
  for (const table of Object.keys(schema.tables)) assert.ok(en.includes(`id="schema-${table}"`), table);
  assert.match(en, /<title>Named votes: [^<]*<\/title>[\s\S]*?class="schema-name"[^>]*>ballot<\/text>\s*<text class="schema-n"[^>]*>479</);
  // A foreign key is a solid line, a join without one dashed.
  assert.ok(en.includes('class="schema-link"') && en.includes('class="schema-link schema-loose"'));
  assert.ok(en.includes('Regional boards'));
  assert.ok(en.includes('The size of 1 files is not recorded yet'));
  // Without data there is no inventory.
  assert.ok(!renderAbout('en', { counties: null, meetings: null, regions: new Set(), coverage, inventory: null }).includes('inv-table'));
});
