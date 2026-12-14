import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apiBallot, apiHeadersRule, apiListFiles, apiRouteOf, API_PREFIX, meetingFiles, meetingJson, personJson } from '../src/api.ts';
import { RESERVED_SEGMENTS } from '../src/render/layout.ts';
import type { MeetingData } from '../src/render/meeting.ts';
import type { PartyBallot } from '../src/parties.ts';
import { forgetShards, handle, type Env } from '../src/worker.ts';
import { ShardWriter } from '../src/pages.ts';
import type { MeetingSummary, Party, Person, VoteSummary } from '../src/db/index.ts';

const meeting = { id: 12, uuid: 'm-12', held_on: '2025-06-01', organisation_slug: 'pirha', body_fi: 'Aluevaltuusto' } as MeetingSummary;
const person = { slug: 'maija-meikalainen', uuid: 'u-1', display_name: 'Maija Meikäläinen', party: null, ballot_count: 3 } as unknown as Person;

/** ASSETS with one meeting shard and one person shard; everything else 404. */
function assets(seen: string[] = []): Env {
  return shardAssets([{ meeting, items: [], votes: [], ballots: [] }], seen);
}

/** ASSETS with the shards and aliases of these meetings and `person`; everything else 404. */
function shardAssets(meetings: MeetingData[], seen: string[] = []): Env {
  const writer = new ShardWriter();
  for (const m of meetings) {
    writer.addMeeting(m);
    writer.addAlias('meeting', String(m.meeting.id), `${m.meeting.uuid}/x`);
  }
  writer.addPerson({ person, ballots: [] });
  writer.addAlias('person', person.slug, `${person.uuid}/${person.slug}`);
  const files: Record<string, unknown> = Object.fromEntries([...writer.files()].map(([f, json]) => [`/${f}`, JSON.parse(json)]));
  forgetShards();
  return {
    ASSETS: {
      fetch: async (input) => {
        const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
        seen.push(path);
        const body = files[path];
        return body ? Response.json(body) : new Response('missing', { status: 404 });
      },
    },
  };
}

test('API routes: meetings by numeric id, people by slug, nothing else', () => {
  assert.deepEqual(apiRouteOf(`${API_PREFIX}/meetings/12.json`), { kind: 'meeting', id: 12 });
  assert.deepEqual(apiRouteOf(`${API_PREFIX}/people/maija-meikalainen.json`), { kind: 'person', slug: 'maija-meikalainen', csv: false });
  assert.deepEqual(apiRouteOf(`${API_PREFIX}/people/maija-meikalainen.csv`), { kind: 'person', slug: 'maija-meikalainen', csv: true });
  assert.equal(apiRouteOf(`${API_PREFIX}/meetings/12.csv`), null);
  assert.deepEqual(apiRouteOf(`${API_PREFIX}/`), { kind: 'index' });
  assert.equal(apiRouteOf(`${API_PREFIX}/meetings/abc.json`), null);
  assert.equal(apiRouteOf(`${API_PREFIX}/meetings/12`), null);
  assert.equal(apiRouteOf('/meetings/12.json'), null);
});

test('a meeting is answered from its shard, as JSON anyone may fetch', async () => {
  const res = await handle(new Request(`https://example.org${API_PREFIX}/meetings/12.json`), assets());
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /application\/json/);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  const body = (await res.json()) as { api: string; page: string; meeting: { id: number }; items: unknown[] };
  assert.equal(body.api, 'v1');
  assert.equal(body.meeting.id, 12);
  assert.deepEqual(body.items, []);
  assert.match(body.page, /\/kokoukset\/m-12\/pirha-aluevaltuusto-2025-06-01\/$/);
});

test('a person is answered from its shard', async () => {
  const res = await handle(new Request(`https://example.org${API_PREFIX}/people/${person.slug}.json`), assets());
  assert.equal(res.status, 200);
  const body = (await res.json()) as { person: { slug: string } };
  assert.equal(body.person.slug, person.slug);
});

test('an unknown record is a JSON 404, not the HTML 404 page', async () => {
  for (const path of ['meetings/13.json', 'people/nobody.json', 'nothing-here']) {
    const res = await handle(new Request(`https://example.org${API_PREFIX}/${path}`), assets());
    assert.equal(res.status, 404, path);
    assert.match(res.headers.get('content-type') ?? '', /application\/json/);
    assert.match(((await res.json()) as { index: string }).index, /index\.json$/);
  }
});

test('/api/v1/ leads to the index file', async () => {
  const res = await handle(new Request(`https://example.org${API_PREFIX}/`), assets());
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), `https://example.org${API_PREFIX}/index.json`);
});

test('pages are still rendered as before', async () => {
  const seen: string[] = [];
  const res = await handle(new Request('https://example.org/en/'), assets(seen));
  assert.equal(res.status, 404);
  assert.deepEqual(seen, ['/en/']);
});

test('list files: votes by year, index naming every file', () => {
  const votes = [
    { id: 1, held_on: '2024-05-01' },
    { id: 2, held_on: '2025-02-01' },
    { id: 3, held_on: '2025-09-01' },
  ] as VoteSummary[];
  const files = new Map(
    apiListFiles({ regions: [], parties: [], people: [person], meetings: [meeting], votes }, 'https://xn--nestykset-u2aa.fi', {
      version: '0.2',
      built: '2026-12-03T00:00:00Z',
    }),
  );
  assert.deepEqual(
    (JSON.parse(files.get('api/v1/votes/2025.json')!) as VoteSummary[]).map((v) => v.id),
    [2, 3],
  );
  const people = JSON.parse(files.get('api/v1/people.json')!) as { slug: string; url: string }[];
  assert.equal(people[0]!.url, `https://xn--nestykset-u2aa.fi${API_PREFIX}/people/${person.slug}.json`);
  const index = JSON.parse(files.get('api/v1/index.json')!) as { lists: { votes: Record<string, string> } };
  assert.deepEqual(Object.keys(index.lists.votes), ['2024', '2025']);
  assert.equal([...files.keys()].at(-1), 'api/v1/index.json');
});

/* Records: the shape of a meeting and a person, and very big meetings in parts. */

const kok = { slug: 'kok', name_fi: 'Kansallinen Kokoomus', name_sv: null, name_en: null, abbreviation_fi: 'Kok.', abbreviation_sv: null } as Party;
const sd = { ...kok, slug: 'sd', name_fi: 'Suomen Sosialidemokraattinen Puolue', abbreviation_fi: 'SDP' } as Party;

/** A session of `votes` votes with `voters` named ballots each. */
function session(id: number, votes: number, voters: number): MeetingData {
  const ballots: PartyBallot[] = [];
  for (let v = 1; v <= votes; v++) {
    for (let p = 1; p <= voters; p++) {
      const party = p % 2 ? kok : sd;
      ballots.push({
        vote_id: v,
        name: `Edustaja ${p}`,
        party: party.slug,
        choice: p % 3 ? 'yes' : 'no',
        person_id: p,
        person_slug: `edustaja-${p}`,
        party_row: party,
        majority: 'yes',
      });
    }
  }
  return {
    meeting: { ...meeting, id },
    items: [],
    votes: Array.from({ length: votes }, (_, i) => ({ id: i + 1 }) as VoteSummary),
    ballots,
  };
}

test('a ballot names its party by slug; the party rows come once per meeting', () => {
  const body = JSON.parse(meetingJson(session(40, 2, 4), 'https://xn--nestykset-u2aa.fi')) as {
    parties: Record<string, Party>;
    ballots: ReturnType<typeof apiBallot>[];
  };
  assert.deepEqual(Object.keys(body.parties).sort(), ['kok', 'sd']);
  assert.equal(body.ballots.length, 8);
  assert.equal(body.ballots[0]!.party_slug, 'kok');
  assert.equal('party_row' in body.ballots[0]!, false);
});

test('a meeting under the size limit is one file', () => {
  const files = meetingFiles(session(41, 3, 10), 'https://xn--nestykset-u2aa.fi');
  assert.deepEqual(files.map(([path]) => path), ['api/v1/meetings/41.json']);
});

test('a meeting over the size limit puts its ballots in parts of whole votes, each under the limit', () => {
  const data = session(42, 20, 199);
  const limit = 64 * 1024;
  const files = meetingFiles(data, 'https://xn--nestykset-u2aa.fi', limit);
  assert.ok(files.length > 2, `${files.length} files`);
  for (const [path, json] of files) assert.ok(new TextEncoder().encode(json).length <= limit, path);

  const [headPath, headJson] = files[0]!;
  assert.equal(headPath, 'api/v1/meetings/42.json');
  const head = JSON.parse(headJson) as { ballots: unknown[]; ballot_parts: string[]; votes: unknown[] };
  assert.deepEqual(head.ballots, []);
  assert.equal(head.votes.length, 20);
  assert.deepEqual(
    head.ballot_parts,
    files.slice(1).map(([path]) => `https://xn--nestykset-u2aa.fi/${path}`),
  );

  const seen = new Map<number, number>();
  const partOf = new Map<number, number>();
  for (const [, json] of files.slice(1)) {
    const part = JSON.parse(json) as { part: number; of: number; meeting_id: number; ballots: { vote_id: number }[] };
    assert.equal(part.meeting_id, 42);
    assert.equal(part.of, files.length - 1);
    for (const b of part.ballots) {
      seen.set(b.vote_id, (seen.get(b.vote_id) ?? 0) + 1);
      // A vote's ballots are never split between parts.
      assert.equal(partOf.get(b.vote_id) ?? part.part, part.part);
      partOf.set(b.vote_id, part.part);
    }
  }
  assert.equal(seen.size, 20);
  for (const n of seen.values()) assert.equal(n, 199);
});

test('the largest Eduskunta session fits: 230 votes of 199 ballots in parts under 25 MiB', () => {
  for (const [path, json] of meetingFiles(session(43, 230, 199), 'https://xn--nestykset-u2aa.fi')) {
    assert.ok(new TextEncoder().encode(json).length <= 25 * 1024 * 1024, path);
  }
});

test('a person record has the person, their ballots and the page address', () => {
  const body = JSON.parse(personJson({ person, ballots: [] }, 'https://xn--nestykset-u2aa.fi')) as {
    api: string;
    page: string;
    person: { slug: string };
    ballots: unknown[];
  };
  assert.equal(body.api, 'v1');
  assert.equal(body.person.slug, person.slug);
  assert.deepEqual(body.ballots, []);
  assert.match(body.page, new RegExp(`/${person.slug}/$`));
});

test('a meeting from a shard has slug parties, as the files do', async () => {
  const data = session(800, 1, 3);
  const env = shardAssets([data]);
  const res = await handle(new Request(`https://example.org${API_PREFIX}/meetings/800.json`), env);
  const body = (await res.json()) as { ballots: { party_slug: string }[]; parties: Record<string, Party> };
  assert.equal(body.ballots[0]!.party_slug, 'kok');
  assert.ok(body.parties.kok);
});

test('HEAD gets the headers without a body; other methods get a JSON 404', async () => {
  const head = await handle(new Request(`https://example.org${API_PREFIX}/meetings/12.json`, { method: 'HEAD' }), assets());
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  const post = await handle(new Request(`https://example.org${API_PREFIX}/meetings/12.json`, { method: 'POST' }), assets());
  assert.equal(post.status, 404);
  assert.match(post.headers.get('content-type') ?? '', /application\/json/);
});

test('static API files get the same CORS header; no region can take the api segment', () => {
  assert.match(apiHeadersRule(), /^\/api\/v1\/\*\n\s+Access-Control-Allow-Origin: \*\n$/);
  assert.ok(RESERVED_SEGMENTS.includes('api'));
});

test('index.json points at exactly the list files written', () => {
  const votes = [{ id: 1, held_on: '2023-01-01' }] as VoteSummary[];
  const files = new Map(
    apiListFiles({ regions: [], parties: [kok], people: [], meetings: [], votes }, 'https://xn--nestykset-u2aa.fi', { version: '0.2', built: 'x' }),
  );
  const index = JSON.parse(files.get('api/v1/index.json')!) as { lists: Record<string, string | Record<string, string>> };
  const urls = Object.values(index.lists).flatMap((v) => (typeof v === 'string' ? [v] : Object.values(v)));
  assert.deepEqual(
    urls.map((u) => u.replace('https://xn--nestykset-u2aa.fi/', '')).sort(),
    [...files.keys()].filter((f) => f !== 'api/v1/index.json').sort(),
  );
});

test('a meeting still too big without its ballots puts its agenda items in parts too', () => {
  const data = session(44, 2, 10);
  data.items = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, section_no: String(i + 1), text: 'x'.repeat(4000) }) as MeetingData['items'][number]);
  const limit = 32 * 1024;
  const files = meetingFiles(data, 'https://xn--nestykset-u2aa.fi', limit);
  for (const [path, json] of files) assert.ok(new TextEncoder().encode(json).length <= limit, path);
  const head = JSON.parse(files[0]![1]) as { items: unknown[]; item_parts: string[] };
  assert.deepEqual(head.items, []);
  assert.ok(head.item_parts.length > 1);
  const items = files
    .filter(([path]) => path.includes('/items-'))
    .flatMap(([, json]) => (JSON.parse(json) as { items: { id: number }[] }).items.map((it) => it.id));
  assert.deepEqual(items, data.items.map((it) => it.id));
});
