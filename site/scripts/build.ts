/**
 * Static site build: read the store once, write one HTML file per language
 * into dist/, and copy static/ to dist/assets/. Browser code in src/client
 * is compiled to dist/assets/ by `tsc -p tsconfig.client.json` afterwards
 * (see the `build` script in package.json).
 *
 *   node scripts/build.ts            # reads VAHTI_DATABASE_URL or ../data/vahti.sqlite
 *
 * With VAHTI_REQUIRE_DATA=1 (set by `just site deploy` and the deploy
 * workflow) the build fails instead of writing the empty state when the
 * database cannot be reached or has no meetings, so a broken connection is
 * never published over the live site.
 */
import { checkHeadcounts, COUNTY_TERM_START, type CouncilSize, headcountReport, MUNICIPAL_TERM_START } from '../src/headcount.ts';
import { robotsTxt, sitemapFiles, type PagePath } from '../src/sitemap.ts';
import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { loadPortraits, portraitOf, publicPortrait } from '../src/portraits.ts';
import { fileURLToPath } from 'node:url';
import type { AgendaItem, CoverageSpan, ElectionResult, Party, Person, Region, VoteBallot, VoteSummary } from '../src/db/index.ts';
import {
  getOverview,
  listAgendaItemsByMeeting,
  listBallotsByMeeting,
  listCoverage,
  listElectionResults,
  listMeetings,
  listParties,
  listPeople,
  listRegions,
  listVotes,
  openDatabase,
} from '../src/db/index.ts';
import { writeDumps, type Manifest } from '../src/dumps.ts';
import {
  apiHeadersRule,
  apiListFiles,
  apiPartyFile,
  apiPersonFile,
  apiRegionFile,
  meetingFiles,
  partyCsv,
  partyJson,
  personCsv,
  personJson,
  regionCsv,
  regionJson,
} from '../src/api.ts';
import { renderCouncilEmbed, renderPartyEmbed, renderPersonEmbed, type CouncilEmbedData } from '../src/render/embed.ts';
import { VERSION } from '../src/version.ts';
import { LOCALES, getDictionary, localisedName } from '../src/i18n/index.ts';
import type { HomeData } from '../src/render/home.ts';
import { REST_FILE, renderHome, renderVoteRest } from '../src/render/home.ts';
import { AUTHOR_THUMBNAIL, renderAbout, sourceKey } from '../src/render/about.ts';
import { renderLanding } from '../src/render/landing.ts';
import { renderSearchPage } from '../src/render/search-page.ts';
import { renderSearchEmbed } from '../src/render/search-embed.ts';
import { siteIndex } from '../src/site-index.ts';
import { loadCountySources } from '../src/sources.ts';
import { computeCoverage } from '../src/coverage.ts';
import { listInventory, type InventoryRows } from '../src/db/inventory.ts';
import { computeInventory } from '../src/inventory.ts';
import type { SchemaFile } from '../src/render/schema-figure.ts';
import { LANDING_LEVELS, LEVELS, LEVEL_SEGMENT, levelOf, regionHasOwnPage } from '../src/levels.ts';
import { interestScores } from '../src/interest.ts';
import { PartyBook, isNationalParty, memberCount, partyPages, personBallots, seatCount, type PartyBallot } from '../src/parties.ts';
import {
  HSTS,
  RESERVED_SEGMENTS,
  SITE_ORIGIN,
  placeRedirects,
  redirectRules,
  redirectsFile,
  aboutFile,
  levelFile,
  localeFile,
  meetingFile,
  embedFileOf,
  partyFile,
  personFile,
  regionFile,
  aboutPath,
  levelPath,
  localePath,
  meetingPath,
  partiesPath,
  partyPath,
  peoplePath,
  personPath,
  regionPath,
  searchEmbedFile,
  searchFile,
  searchPath,
  siteIndexPath,
} from '../src/render/layout.ts';
import { meetingSeats, renderMeeting, type MeetingData, type OrganisationSeats } from '../src/render/meeting.ts';
import { notFoundFile, renderNotFound } from '../src/render/not-found.ts';
import { renderParties, renderParty } from '../src/render/party.ts';
import { boardOutsiders, byParty, councilSeats, loadFigureData, parliamentSeats, type FigureSeat } from '../src/seat-figures.ts';

/** The front page's Edustajat picture, written by the build from data/eduskunta-seating.json. */
import { hasFullName, personParty, renderPeople, renderPerson, type PersonData } from '../src/render/person.ts';
import { SEARCH_DIR, partySplits, searchRecords, writeSearchIndex } from '../src/search.ts';
import {
  MAX_ASSET_BYTES,
  STATIC_ROWS,
  ShardWriter,
  meetingRows,
  personRows,
} from '../src/pages.ts';
import { hasData } from '../src/i18n/index.ts';

const SITE = fileURLToPath(new URL('..', import.meta.url));
export const DIST = join(SITE, 'dist');

interface SiteData extends HomeData {
  /** Agenda items per meeting id. */
  items: Map<number, AgendaItem[]>;
  /** Named ballots per meeting id. */
  ballots: Map<number, VoteBallot[]>;
  /** Representatives (pipeline/people.py), by family name. */
  people: Person[];
  /** Party rows (pipeline/people.py). */
  parties: Party[];
  /** First and last meeting per organisation and body kind, for the About page's timeline. */
  coverage: CoverageSpan[];
  /** Counts and sizes by level, body and year, for the About page's inventory; null without data. */
  inventory: InventoryRows | null;
  /** Seats per party in every election (table election_result). */
  electionResults: ElectionResult[];
}

/** Election results by council (organisation slug). */
function byOrganisation(rows: readonly ElectionResult[]): Map<string, ElectionResult[]> {
  const out = new Map<string, ElectionResult[]>();
  for (const r of rows) {
    const list = out.get(r.organisation);
    if (list) list.push(r);
    else out.set(r.organisation, [r]);
  }
  return out;
}

/** VAHTI_REQUIRE_DATA=1 (or true): a build for publishing, which must have data. */
export function requireData(value: string | undefined = process.env.VAHTI_REQUIRE_DATA): boolean {
  return /^(1|true|yes)$/i.test(value?.trim() ?? '');
}

async function loadData(): Promise<SiteData> {
  const db = await openDatabase();
  if (!db && requireData()) {
    throw new Error('VAHTI_REQUIRE_DATA is set but the database is unavailable (see the warning above)');
  }
  if (!db) {
    return {
      overview: null,
      votes: [],
      meetings: [],
      regions: [],
      items: new Map(),
      ballots: new Map(),
      people: [],
      parties: [],
      coverage: [],
      inventory: null,
      electionResults: [],
    };
  }
  try {
    if ((await db.hasTable('extracted_vote')) && !(await db.hasTable('vote'))) {
      console.warn(
        '[vahti] votes are still in extracted_vote; run `just votes` once to move them into vote/ballot',
      );
    }
    const meetings = await listMeetings(db);
    if (meetings.length === 0 && requireData()) {
      throw new Error('VAHTI_REQUIRE_DATA is set but the database has no meetings');
    }
    // Whole tables in one query each, grouped by meeting here: a query per
    // meeting cost one network round trip each against Supabase.
    const items = await listAgendaItemsByMeeting(db);
    const ballots = await listBallotsByMeeting(db);
    const regions = await listRegions(db);
    for (const r of regions) {
      // A region may share its own level's segment (Eduskunta): the level page is its page.
      const ownLevel = levelOf(r.kind);
      const levelPage = ownLevel !== null && LEVEL_SEGMENT[ownLevel] === r.slug;
      if (!/^[a-z0-9-]+$/.test(r.slug) || (RESERVED_SEGMENTS.includes(r.slug) && !levelPage)) {
        throw new Error(`organisation slug "${r.slug}" cannot be a URL segment for its region page`);
      }
    }
    const votes = await listVotes(db);
    const people = await listPeople(db);
    for (const p of people) {
      if (!/^[a-z0-9-]+$/.test(p.slug)) throw new Error(`person slug "${p.slug}" cannot be a URL segment`);
    }
    const parties = await listParties(db);
    for (const p of parties) {
      if (!/^[a-z0-9-]+$/.test(p.slug)) throw new Error(`party slug "${p.slug}" cannot be a URL segment`);
    }
    const coverage = await listCoverage(db);
    const inventory = await listInventory(db);
    const electionResults = await listElectionResults(db);
    return { overview: await getOverview(db), votes, meetings, regions, items, ballots, people, parties, coverage, inventory, electionResults };
  } finally {
    await db.close();
  }
}

/**
 * A party's logo, when static/party-logos/ has one named by its slug
 * (kok.svg, sd.png, ...). Copied to /assets/ with the rest of static/.
 */
function partyLogo(slug: string): string | null {
  for (const ext of ['svg', 'png', 'webp']) {
    if (existsSync(join(SITE, 'static', 'party-logos', `${slug}.${ext}`))) return `/assets/party-logos/${slug}.${ext}`;
  }
  return null;
}

/** Next to a level or region page, the votes it leaves out, for its table's card (src/client/peek.ts). */
async function writeRest(pageFile: string, rows: string | null): Promise<void> {
  if (rows !== null) await write(join(dirname(pageFile), REST_FILE), rows);
}

/**
 * Files being written. The build renders the next page while the last ones
 * are written, up to WRITES_IN_FLIGHT at a time; flushWrites() waits for
 * them all and raises the first error.
 */
const writing = new Set<Promise<void>>();
const WRITES_IN_FLIGHT = 64;
let writeError: unknown = null;

async function write(relative: string, content: string): Promise<void> {
  if (writeError !== null) throw writeError;
  // Fail here, with the page named, rather than at the deploy's upload.
  const bytes = Buffer.byteLength(content);
  if (bytes > MAX_ASSET_BYTES) {
    throw new Error(
      `${relative} is ${(bytes / 2 ** 20).toFixed(1)} MiB; Cloudflare takes files of up to ${MAX_ASSET_BYTES / 2 ** 20} MiB`,
    );
  }
  const file = join(DIST, relative);
  const done: Promise<void> = mkdir(dirname(file), { recursive: true })
    .then(() => writeFile(file, content))
    .catch((error: unknown) => {
      writeError ??= error;
    })
    .finally(() => writing.delete(done));
  writing.add(done);
  if (writing.size >= WRITES_IN_FLIGHT) await Promise.race(writing);
}

async function flushWrites(): Promise<void> {
  await Promise.all(writing);
  if (writeError !== null) throw writeError;
}

/** Cloudflare Workers static assets: files per deploy on the free plan (100,000 on Workers Paid). */
export const FREE_PLAN_FILES = 20_000;

async function countFiles(dir: string): Promise<number> {
  let n = 0;
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) if (entry.isFile()) n += 1;
  return n;
}

export async function build(): Promise<void> {
  const started = performance.now();
  const data = await loadData();
  // Reading and rendering are logged apart, so a slow build shows which one grew.
  const loaded = Math.round(performance.now() - started);

  await rm(DIST, { recursive: true, force: true });
  await cp(join(SITE, 'static'), join(DIST, 'assets'), { recursive: true });

  // Parties: each ballot's party, how each party voted, and who sits for it.
  const book = new PartyBook(data.parties, data.people);
  const voteById = new Map(data.votes.map((v) => [v.id, v]));
  const resolved = new Map<number, PartyBallot[]>();
  for (const [meetingId, list] of data.ballots) resolved.set(meetingId, book.resolve(list, voteById));
  const parties = partyPages(book, data.votes, [...resolved.values()].flat(), data.people, data.regions);
  // Person pages: the same resolved ballots, so their party majority matches the meeting pages.
  const ballotsOf = personBallots([...resolved.values()].flat(), voteById);
  // The parties index, search and filters list parties; a local list has its
  // own page, reached from its councillors' pages.
  const listed = parties.filter((p) => isNationalParty(p.party) && (memberCount(p) > 0 || p.votes.length > 0));
  const interest = interestScores(data.votes, [...resolved.values()].flat());

  // Seat figures on the level and region pages: the files in data/
  // (scripts/figures-data.ts) and the people tables.
  const figureData = loadFigureData(join(SITE, 'data'));
  const figures = {
    parliament: figureData.seating && parliamentSeats(figureData.seating, data.people, book),
    councils: councilSeats(data.people, book),
    map: figureData.map,
  };
  // Council votes whose counts do not add up to the council's seats are marked to be checked.
  const municipalCouncils = councilSeats(data.people, book, 'municipality');
  const councilSize = new Map<string, CouncilSize>();
  for (const [slug, seats] of figures.councils) councilSize.set(slug, { seats: seats.length, since: COUNTY_TERM_START });
  for (const [slug, seats] of municipalCouncils) councilSize.set(slug, { seats: seats.length, since: MUNICIPAL_TERM_START });
  const headcountMarked = checkHeadcounts(data.votes, councilSize);
  if (headcountMarked.length > 0) {
    console.log(`[vahti] ${headcountMarked.length} council votes do not add up to the council's seats: marked to check`);
    console.log(`[vahti]   ${headcountReport(headcountMarked).join('; ')}`);
  }
  const home: HomeData = {
    ...data,
    interest,
    counties: figures.map
      ? { map: figures.map, councils: figures.councils, outsiders: boardOutsiders(data.people, book) }
      : undefined,
    municipalities: figureData.municipalities
      ? {
          map: figureData.municipalities,
          councils: municipalCouncils,
          outsiders: boardOutsiders(data.people, book, 'municipality'),
        }
      : undefined,
    parliament: figures.parliament,
    elections: {
      results: byOrganisation(data.electionResults),
      parties: new Map(data.parties.map((p) => [p.slug, p])),
    },
  };

  // Front page: the search card's lists of parties, places and years that have votes.
  const votedSlugs = new Set(data.votes.map((v) => v.organisation_slug));
  const landing = {
    parties: [...book.bySlug.values()].filter(isNationalParty),
    mps: new Map(parties.map((p) => [p.party.slug, seatCount(p, 'parliament')])),
    regions: data.regions.filter((r) => votedSlugs.has(r.slug)),
    years: [...new Set(data.votes.map((v) => v.held_on.slice(0, 4)))].sort(),
  };

  const votesByMeeting = new Map<number, VoteSummary[]>();
  for (const v of data.votes) {
    const list = votesByMeeting.get(v.meeting_id);
    if (list) list.push(v);
    else votesByMeeting.set(v.meeting_id, [v]);
  }
  const regionBySlug = new Map(data.regions.map((r) => [r.slug, r]));

  // Open data: the same rows, unpacked, as files to download (src/dumps.ts).
  // Only with a database: the empty state has nothing to publish. Compressed
  // on the thread pool while the pages render; the About page, which lists
  // the files, is rendered once they are done.
  const dumpsDone: Promise<Manifest | null> = data.overview ? writeDumps(join(DIST, 'data'), data) : Promise.resolve(null);

  // The About page's sources table: the registry as it is in this checkout.
  const meetingCounts = new Map<string, number>();
  for (const m of data.meetings) meetingCounts.set(m.organisation_slug, (meetingCounts.get(m.organisation_slug) ?? 0) + 1);
  const counties = loadCountySources(join(SITE, '..'));
  // The coverage timeline: 21 wellbeing counties as listed in the registry, and
  // a county whose every source is off has data only up to its last meeting.
  const countyOrgs = new Set(counties?.map((c) => c.org) ?? []);
  const collectedOrgs = new Set(counties?.filter((c) => c.status === 'collected').map((c) => c.org) ?? []);
  const coverage = data.overview
    ? computeCoverage(data.coverage, {
        asOf: process.env.VAHTI_AS_OF ?? new Date().toISOString().slice(0, 10),
        expected: { parliament: 1, ...(countyOrgs.size > 0 ? { county: countyOrgs.size } : {}) },
        stopped: new Set([...countyOrgs].filter((org) => !collectedOrgs.has(org))),
      })
    : null;
  // Each level page's banner says what of it the database has (src/render/home.ts coverageBanner).
  home.dataCoverage = coverage;
  const about = {
    counties,
    coverage,
    inventory: coverage && data.inventory ? computeInventory(data.inventory) : null,
    // The database diagram, written by `just site figures` (pipeline/schema_doc.py).
    schema: existsSync(join(SITE, 'data', 'schema.json')) ? (JSON.parse(readFileSync(join(SITE, 'data', 'schema.json'), 'utf8')) as SchemaFile) : null,
    meetings: data.overview ? meetingCounts : null,
    regions: new Set(regionBySlug.keys()),
    dumps: null as Manifest | null,
    // The author's photo as a small local thumbnail once `just site images` has made it.
    authorPhoto: existsSync(join(SITE, 'static', 'about', AUTHOR_THUMBNAIL)) ? `/assets/about/${AUTHOR_THUMBNAIL}` : undefined,
  };

  // Councils with a page of their own (Eduskunta's is its level page): their
  // seats, meetings and votes, for their embeds and API files.
  const seatsOf = (region: Region): readonly FigureSeat[] =>
    (region.slug === LEVEL_SEGMENT.parliament
      ? home.parliament
      : (levelOf(region.kind) === 'municipality' ? home.municipalities?.councils : home.counties?.councils)?.get(region.slug)) ?? [];
  const councils = data.regions
    .filter((r) => regionHasOwnPage(r) || r.slug === LEVEL_SEGMENT.parliament)
    .map((region) => ({
      region,
      seats: seatsOf(region),
      meetings: data.meetings.filter((m) => m.organisation_slug === region.slug),
      votes: data.votes.filter((v) => v.organisation_slug === region.slug),
    }));

  // Meeting and person pages: small ones go into shards for the Worker to
  // render on request, big ones are written as files (src/pages.ts).
  const shards = new ShardWriter();
  // The seats in a meeting page's corner: each organisation's bodies once, in their own file.
  const orgSeats = new Map<string, OrganisationSeats>();
  for (const region of data.regions) {
    if (levelOf(region.kind) === 'parliament') {
      if (figures.parliament) orgSeats.set(region.slug, { hall: figures.parliament });
      continue;
    }
    const kind = region.kind === 'municipality' ? 'municipality' : 'county';
    const figure = kind === 'municipality' ? home.municipalities : home.counties;
    const council = (kind === 'county' ? figures.councils : (figure?.councils ?? councilSeats(data.people, book, kind))).get(region.slug) ?? [];
    const outsiders = (figure?.outsiders ?? boardOutsiders(data.people, book, kind)).get(region.slug) ?? [];
    const board = [...council.filter((s) => s.board), ...outsiders];
    if (council.length > 0 || board.length > 0) orgSeats.set(region.slug, { council, board: byParty(board) });
  }
  for (const [org, seats] of orgSeats) shards.addSeats(org, seats);
  const staticMeetings: MeetingData[] = [];
  for (const meeting of data.meetings) {
    const input: MeetingData = {
      meeting,
      items: data.items.get(meeting.id) ?? [],
      votes: votesByMeeting.get(meeting.id) ?? [],
      ballots: resolved.get(meeting.id) ?? [],
      region: regionBySlug.get(meeting.organisation_slug),
    };
    // Other names of the page, redirected to its address (src/pages.ts): its old id and its slug.
    const target = meetingPath('fi', meeting).split('/').slice(-3, -1).join('/');
    shards.addAlias('meeting', String(meeting.id), target);
    shards.addAlias('meeting', target.split('/')[1]!, target);
    if (meetingRows(input) > STATIC_ROWS) {
      staticMeetings.push({ ...input, seats: meetingSeats(meeting, orgSeats.get(meeting.organisation_slug)) });
      shards.addAlias('meeting', meeting.uuid, target);
    } else shards.addMeeting(input);
  }
  // Portraits (src/portraits.ts): only the people with one get a frame, and only their files are copied.
  const portraits = loadPortraits(process.env.VAHTI_PORTRAITS_DIR ?? join(SITE, '..', 'data', 'portraits'));
  let portraitCount = 0;
  const staticPeople: PersonData[] = [];
  for (const person of data.people) {
    const found = portraitOf(person.identifiers, portraits);
    if (found) {
      await mkdir(dirname(join(DIST, found.out)), { recursive: true });
      // The page shows it 132 px wide: serve a small JPEG, not the ~360 KB original.
      await sharp(found.file).resize({ width: found.width }).jpeg({ quality: 82, mozjpeg: true }).toFile(join(DIST, found.out));
      portraitCount++;
    }
    const party = personParty(person);
    const input: PersonData = {
      person,
      ballots: ballotsOf.get(person.id) ?? [],
      portrait: found && publicPortrait(found),
      logo: party && partyLogo(party.slug),
    };
    // Other names of the page: its slug, and those of people merged into it (pipeline/people.py merge_people).
    const target = `${person.uuid}/${person.slug}`;
    shards.addAlias('person', person.slug, target);
    for (const id of person.identifiers) if (id.scheme === 'slug') shards.addAlias('person', id.value, target);
    if (personRows(input) > STATIC_ROWS) {
      staticPeople.push(input);
      shards.addAlias('person', person.uuid, target);
    } else shards.addPerson(input);
  }
  // Parties and places are files; their uuid alone and their slug lead to them.
  for (const party of parties) {
    const target = partyPath('fi', party.party.slug).split('/').slice(-3, -1).join('/');
    for (const key of target.split('/')) shards.addAlias('party', key, target);
  }
  for (const region of data.regions.filter(regionHasOwnPage)) {
    const target = regionPath('fi', region.slug).split('/').slice(-3, -1).join('/');
    for (const key of target.split('/')) shards.addAlias('place', key, target);
  }
  // Vote pages, /aanestykset/<uuid>/: every vote with a stored uuid, rendered by the Worker.
  const meetingById = new Map(data.meetings.map((m) => [m.id, m]));
  const votesByItem = new Map<number, VoteSummary[]>();
  for (const v of data.votes) {
    const list = votesByItem.get(v.agenda_item_id);
    if (list) list.push(v);
    else votesByItem.set(v.agenda_item_id, [v]);
  }
  const ballotsByVote = new Map<number, PartyBallot[]>();
  for (const list of resolved.values()) {
    for (const b of list) {
      const got = ballotsByVote.get(b.vote_id);
      if (got) got.push(b);
      else ballotsByVote.set(b.vote_id, [b]);
    }
  }
  for (const vote of data.votes) {
    const meeting = meetingById.get(vote.meeting_id);
    if (!vote.uuid || !meeting) continue;
    const siblings = (votesByItem.get(vote.agenda_item_id) ?? [])
      .map(({ id, uuid, seq, question, item_title, meeting_id }) => ({ id, uuid, seq, question, item_title, meeting_id }))
      .sort((a, b) => a.seq - b.seq);
    shards.addVote({
      vote,
      meeting,
      ballots: ballotsByVote.get(vote.id) ?? [],
      siblings: siblings.length > 1 ? siblings : [],
      region: regionBySlug.get(meeting.organisation_slug),
    });
  }

  let shardFiles = 0;
  for (const [file, json] of shards.files()) {
    await write(file, json);
    shardFiles += 1;
  }

  // The JSON API (src/api.ts): lists as files; meetings and people from the
  // shards above, and the big ones, which have no shard, as files too.
  // Only with a database, like the dumps.
  let apiFiles = 0;
  if (data.overview) {
    const lists = { regions: data.regions, parties: data.parties, people: data.people, meetings: data.meetings, votes: data.votes };
    for (const [file, json] of apiListFiles(lists, SITE_ORIGIN, { version: VERSION, built: new Date().toISOString() })) {
      await write(file, json);
      apiFiles += 1;
    }
    for (const input of staticMeetings) {
      for (const [file, json] of meetingFiles(input, SITE_ORIGIN)) {
        await write(file, json);
        apiFiles += 1;
      }
    }
    for (const input of staticPeople) {
      await write(apiPersonFile(input.person.slug), personJson(input, SITE_ORIGIN));
      await write(apiPersonFile(input.person.slug, 'csv'), personCsv(input, SITE_ORIGIN));
    }
    apiFiles += 2 * staticPeople.length;
    // Each party's and council's record and votes, for their share boxes (src/render/page-share.ts).
    for (const party of parties) {
      await write(apiPartyFile(party.party.slug), partyJson(party, SITE_ORIGIN));
      await write(apiPartyFile(party.party.slug, 'csv'), partyCsv(party, SITE_ORIGIN));
    }
    apiFiles += 2 * parties.length;
    for (const council of councils) {
      await write(apiRegionFile(council.region.slug), regionJson(council, SITE_ORIGIN));
      await write(apiRegionFile(council.region.slug, 'csv'), regionCsv(council.votes, SITE_ORIGIN));
    }
    apiFiles += 2 * councils.length;
  }

  // Keyword search: a Pagefind index of every vote (src/search.ts), searched from the front page.
  // Only with a database, like the dumps; the search box then says search is unavailable.
  // Pagefind indexes in its own process, beside the rendering below.
  const searchDone: Promise<number> = data.overview
    ? writeSearchIndex(
        join(DIST, SEARCH_DIR),
        searchRecords(data.votes, data.regions, new Map([...ballotsByVote].map(([id, list]) => [id, partySplits(list)]))),
      ).then(() =>
        countFiles(join(DIST, SEARCH_DIR)),
      )
    : Promise.resolve(0);
  // Each region's bodies, for its authorities' names in the header search.
  const bodiesBySlug = new Map<string, string[]>();
  for (const m of data.meetings) {
    const list = bodiesBySlug.get(m.organisation_slug) ?? [];
    if (!list.includes(m.body_fi)) list.push(m.body_fi);
    bodiesBySlug.set(m.organisation_slug, list);
  }
  let pages = 0;
  for (const locale of LOCALES) {
    // The search page and the header search's list, in every language (src/render/search-page.ts, src/site-index.ts).
    await write(searchFile(locale), renderSearchPage(locale, landing));
    await write(searchEmbedFile(locale), renderSearchEmbed(locale, landing));
    await write(
      siteIndexPath(locale).slice(1),
      JSON.stringify(siteIndex(locale, { regions: data.regions, parties: listed.map((p) => p.party), people: data.people, bodies: bodiesBySlug })),
    );
    pages += 1;
    // A language without data pages (DATA_LOCALES) has the front page, About and the 404 page only.
    // Its front page is the Finnish one in its language: the level figures link to the Finnish data pages.
    if (!hasData(locale)) {
      await write(localeFile(locale), renderLanding(locale, { ...landing, home }));
      await write(aboutFile(locale), renderAbout(locale, about));
      await write(notFoundFile(locale), renderNotFound(locale));
      pages += 2;
      continue;
    }
    await write(localeFile(locale), renderLanding(locale, { ...landing, home }));
    await write(notFoundFile(locale), renderNotFound(locale));
    pages += 1;
    // The counties and municipalities are tabs of the front page (/#kunnat).
    for (const level of LEVELS.filter((l) => !LANDING_LEVELS.includes(l))) {
      await write(levelFile(locale, level), renderHome(locale, home, { kind: 'level', level }));
      await writeRest(levelFile(locale, level), renderVoteRest(locale, home, { kind: 'level', level }));
      pages += 1;
    }
    for (const region of data.regions.filter(regionHasOwnPage)) {
      await write(regionFile(locale, region.slug), renderHome(locale, home, { kind: 'region', region }));
      await writeRest(regionFile(locale, region.slug), renderVoteRest(locale, home, { kind: 'region', region }));
      pages += 1;
    }
    // Each council's embed (src/render/embed.ts).
    for (const council of councils) {
      const embed: CouncilEmbedData = {
        region: council.region,
        title: council.region.slug === LEVEL_SEGMENT.parliament ? getDictionary(locale).levels.parliament.name : localisedName(council.region, locale),
        seats: council.seats,
        parliament: council.region.slug === LEVEL_SEGMENT.parliament,
        votes: council.votes,
        meetings: council.meetings.length,
      };
      await write(embedFileOf(regionPath(locale, council.region.slug)), renderCouncilEmbed(locale, embed));
    }
    // Representatives: the browser, and one page per person.
    await write(personFile(locale, null), renderPeople(locale, data.people, ballotsOf));
    pages += 1;
    for (const input of staticPeople) {
      const path = personPath(locale, input.person);
      await write(personFile(locale, input.person), renderPerson(locale, input));
      // The small ones' embeds are rendered on request with their pages (src/worker.ts).
      await write(embedFileOf(path), renderPersonEmbed(locale, input));
      pages += 1;
    }
    // Parties: the index, and one page per party.
    await write(partyFile(locale, null), renderParties(locale, listed, partyLogo));
    pages += 1;
    for (const party of parties) {
      await write(partyFile(locale, party.party.slug), renderParty(locale, party, partyLogo(party.party.slug)));
      await write(embedFileOf(partyPath(locale, party.party.slug)), renderPartyEmbed(locale, party, partyLogo(party.party.slug)));
      pages += 1;
    }
    for (const input of staticMeetings) {
      await write(meetingFile(locale, input.meeting), renderMeeting(locale, input));
      pages += 1;
    }
  }

  about.dumps = await dumpsDone;
  for (const locale of LOCALES) {
    await write(aboutFile(locale), renderAbout(locale, about));
    pages += 1;
  }
  const searchFiles = await searchDone;

  // For search engines: every page in each language (src/sitemap.ts), and robots.txt pointing to it.
  const sitemapPages: PagePath[] = [
    localePath,
    aboutPath,
    (l) => searchPath(l),
    ...LEVELS.filter((l) => !LANDING_LEVELS.includes(l)).map((level): PagePath => (l) => levelPath(l, level)),
    ...data.regions.filter(regionHasOwnPage).map((r): PagePath => (l) => regionPath(l, r.slug)),
    peoplePath,
    ...data.people.filter(hasFullName).map((p): PagePath => (l) => personPath(l, p)),
    partiesPath,
    ...parties.map((p): PagePath => (l) => partyPath(l, p.party.slug)),
    ...data.meetings.map((m): PagePath => (l) => meetingPath(l, m)),
  ];
  for (const [file, xml] of sitemapFiles(sitemapPages, new Date().toISOString().slice(0, 10))) await write(file, xml);
  await write('robots.txt', robotsTxt());

  // The old addresses (/meetings/12/, /party/, /parliament/, /wellbeing-counties/, ...) redirect to the new ones,
  // and the places' old ones (/tampere/) to their pages. Other names of a page are the Worker's (src/pages.ts aliases).
  await write('_redirects', redirectsFile([...redirectRules(), ...placeRedirects(data.regions.filter(regionHasOwnPage).map((r) => r.slug))]));

  // HSTS: once a browser has had a page over https, it asks for https on the site's
  // domain itself and never tries plain http again. Browsers ignore it on http, so the
  // first visit's http -> https redirect is Cloudflare's "Always Use HTTPS"
  // (docs/deploy.md). The Worker sends the same header on its pages.
  // The API may be called from any site (src/api.ts).
  await write('_headers', `/*\n  Strict-Transport-Security: ${HSTS}\n${apiHeadersRule()}`);

  await flushWrites();
  const ms = Math.round(performance.now() - started);
  const itemCount = [...data.items.values()].reduce((n, list) => n + list.length, 0);
  const source = data.overview
    ? `${data.regions.length} regions, ${data.meetings.length} meetings, ${itemCount} agenda items, ${data.votes.length} votes, ${data.people.length} people, ${listed.length} parties`
    : 'no database';
  // Peak memory, so a build that grows towards the deploy runner's limit shows in the log.
  const peak = Math.round(process.resourceUsage().maxRSS / 1024);
  const files = await countFiles(DIST);
  console.log(
    `[vahti] ${pages} static pages, ${shards.pageCount * LOCALES.length} rendered on request from ${shardFiles} shard files, search index of ${data.votes.length} votes in ${searchFiles} files, ${apiFiles} API files, ${portraitCount} portraits; ${files} files in all`,
  );
  if (files > FREE_PLAN_FILES) {
    console.warn(
      `::warning::dist/ has ${files} files; Cloudflare's free plan deploys at most ${FREE_PLAN_FILES} (docs/storage.md)`,
    );
  }
  console.log(
    `[vahti] built (${source}) in ${ms} ms (database ${loaded} ms, pages ${ms - loaded} ms), peak ${peak} MB -> ${DIST}`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await build();
}
