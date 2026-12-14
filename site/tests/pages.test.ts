import assert from 'node:assert/strict';
import { DATA_LOCALES, hasData } from '../src/i18n/index.ts';
import { localePath, pausedRedirectOf } from '../src/render/layout.ts';
import { placeRedirects, redirectOf, redirectRules, redirectsFile } from '../src/render/layout.ts';
import { meetingUuid, organisationUuid } from '../src/ids.ts';
import { describe, it } from 'node:test';
import type { MeetingSummary } from '../src/db/index.ts';
import type { MeetingData } from '../src/render/meeting.ts';
import {
  PERSON_SHARDS,
  STATIC_ROWS,
  ShardWriter,
  meetingRows,
  meetingShard,
  meetingShardFile,
  personShard,
  routeOf,
  shardCount,
  shardFileOf,
} from '../src/pages.ts';
import { forgetShards, handle, type Env } from '../src/worker.ts';

const meeting: MeetingSummary = {
  id: 17,
  uuid: meetingUuid('https://example.org/meeting/17'),
  held_on: '2025-11-03',
  organisation_slug: 'pirha',
  organisation_fi: 'Pirkanmaan hyvinvointialue',
  organisation_sv: 'Birkalands välfärdsområde',
  body_fi: 'Aluevaltuusto',
  body_sv: 'Välfärdsområdesfullmäktige',
  body_kind: 'council',
  source_url: 'https://example.org/meeting/17',
  listed_status: 'minutes',
  items: 1,
  vote_candidates: 0,
  votes: 0,
};

const input: MeetingData = {
  meeting,
  items: [
    {
      id: 1,
      section_no: '104',
      title: 'Investoinnit',
      text: 'Merkittiin tiedoksi.',
      source: 'item_page',
      source_url: 'https://example.org/item/104',
      minutes_url: null,
      minutes_page: null,
      vote_candidate: 0,
      vote_terms: [],
    },
  ],
  votes: [],
  ballots: [],
};

/** dist/ as an ASSETS binding: the given files, and a 404 for anything else. */
function assets(files: Record<string, string>): Env['ASSETS'] {
  forgetShards();
  return {
    async fetch(request) {
      const path = new URL(request instanceof Request ? request.url : request).pathname.slice(1);
      const body = files[path];
      return body === undefined ? new Response('missing', { status: 404 }) : new Response(body, { status: 200 });
    },
  };
}

function shardsOf(writer: ShardWriter): Record<string, string> {
  return Object.fromEntries(writer.files());
}

const UUID = meetingUuid(meeting.source_url);
const PATH = `/kokoukset/${UUID}/pirha-aluevaltuusto-2025-11-03/`;

describe('pages rendered on request', () => {
  it('reads page addresses in every language', () => {
    assert.deepEqual(routeOf(PATH), { kind: 'meeting', locale: 'fi', embed: false, key: UUID, slug: 'pirha-aluevaltuusto-2025-11-03' });
    assert.deepEqual(routeOf('/sv/kokoukset/17'), { kind: 'meeting', locale: 'sv', embed: false, key: '17', slug: null });
    assert.deepEqual(routeOf('/en/edustajat/anna-virtanen/'), { kind: 'person', locale: 'en', embed: false, key: 'anna-virtanen', slug: null });
    assert.deepEqual(routeOf('/upota/edustajat/anna-virtanen/'), { kind: 'person', locale: 'fi', embed: true, key: 'anna-virtanen', slug: null });
    assert.deepEqual(routeOf('/puolueet/kok/'), { kind: 'party', locale: 'fi', embed: false, key: 'kok', slug: null });
    assert.deepEqual(routeOf('/alueet/x/pirha/'), { kind: 'place', locale: 'fi', embed: false, key: 'x', slug: 'pirha' });
    // A place's old embed, from before places had a segment.
    assert.deepEqual(routeOf('/upota/pirha/'), { kind: 'place', locale: 'fi', embed: true, key: 'pirha', slug: null });
    assert.equal(routeOf('/upota/haku/'), null);
    assert.equal(routeOf('/kokoukset/'), null);
    assert.equal(routeOf('/de/kokoukset/17/'), null);
    assert.equal(routeOf('/kokoukset/17/a/b/'), null);
    assert.equal(routeOf('/pirha/'), null);
  });

  it('finds a shard from the uuid alone', () => {
    const manifest = { meetings: 4, aliases: { meeting: 1, person: 1, party: 1, place: 1 } };
    assert.equal(shardFileOf(routeOf(PATH)!, manifest), meetingShardFile(meetingShard(UUID, 4)));
    assert.equal(shardFileOf(routeOf('/kokoukset/17/')!, manifest), null);
    // The hash is part of the deployed contract between build and Worker: keep it stable.
    assert.ok(personShard(UUID) < PERSON_SHARDS);
    const spread = new Set(Array.from({ length: 2000 }, (_, i) => personShard(meetingUuid(`person-${i}`))));
    assert.ok(spread.size > PERSON_SHARDS / 2, 'uuids spread over the shards');
    assert.equal(shardCount(0, 8), 1);
    assert.equal(shardCount(17, 8), 4);
  });

  it('keeps big pages static', () => {
    assert.ok(meetingRows(input) <= STATIC_ROWS);
    const ballots = Array.from({ length: STATIC_ROWS }, () => ({}) as never);
    assert.ok(meetingRows({ ...input, ballots }) > STATIC_ROWS);
  });

  it('renders a sharded meeting page in the asked language', async () => {
    const writer = new ShardWriter();
    writer.addMeeting(input);
    assert.equal(writer.pageCount, 1);
    const env = { ASSETS: assets(shardsOf(writer)) };
    const locale = DATA_LOCALES.at(-1)!;
    const res = await handle(new Request(`https://xn--nestykset-u2aa.fi${localePath(locale)}${PATH.slice(1)}`), env);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/html/);
    assert.match(res.headers.get('strict-transport-security') ?? '', /max-age=\d+/);
    const page = await res.text();
    assert.match(page, new RegExp(`<html lang="${locale}`));
    assert.match(page, /Investoinnit/);
    assert.equal(page, (await import('../src/render/meeting.ts')).renderMeeting(locale, JSON.parse(JSON.stringify(input))));
  });

  it('adds the seats of the body that met from the organisation file', async () => {
    const writer = new ShardWriter();
    const own = { ...input, meeting: { ...meeting, id: 33, organisation_slug: 'seats-test' } };
    writer.addMeeting(own);
    const seat = { name: 'Anna A', slug: 'anna-a', uuid: 'u-a', party: null, seat: null };
    writer.addSeats('seats-test', { council: [seat, { ...seat, name: 'Bo B', slug: 'bo-b' }] });
    const files = shardsOf(writer);
    assert.ok(files['_pages/seats/seats-test.json']);
    // The meeting's own input does not carry them.
    assert.doesNotMatch(files[meetingShardFile(meetingShard(UUID, 1))]!, /Anna A/);
    const page = await (await handle(new Request(`https://xn--nestykset-u2aa.fi/kokoukset/${UUID}/seats-test-aluevaltuusto-2025-11-03/`), { ASSETS: assets(files) })).text();
    assert.match(page, /<div class="page-end with-aside">/);
    assert.match(page, /href="\/edustajat\/u-a\/anna-a\/"/);
  });

  it('sends every other name of a page to its address', async () => {
    const writer = new ShardWriter();
    writer.addMeeting(input);
    const target = `${UUID}/pirha-aluevaltuusto-2025-11-03`;
    writer.addAlias('meeting', '17', target);
    writer.addAlias('meeting', 'pirha-aluevaltuusto-2025-11-03', target);
    writer.addAlias('party', 'kok', 'p-uuid/kok');
    writer.addAlias('party', 'p-uuid', 'p-uuid/kok');
    writer.addAlias('place', 'pirha', 'o-uuid/pirha');
    const files = shardsOf(writer);
    const cases: [string, string][] = [
      ['/kokoukset/17/?x=1', `${PATH}?x=1`],
      ['/kokoukset/17', PATH],
      [`/kokoukset/${UUID}/`, PATH],
      [`/kokoukset/${UUID.toUpperCase()}`, PATH],
      [`/kokoukset/${UUID}/old-name/`, PATH],
      [PATH.slice(0, -1), PATH],
      ['/kokoukset/pirha-aluevaltuusto-2025-11-03/', PATH],
      ['/puolueet/kok/', '/puolueet/p-uuid/kok/'],
      ['/puolueet/p-uuid', '/puolueet/p-uuid/kok/'],
      ['/upota/puolueet/kok/', '/upota/puolueet/p-uuid/kok/'],
      ['/alueet/pirha/', '/alueet/o-uuid/pirha/'],
      ['/upota/pirha/', '/upota/alueet/o-uuid/pirha/'],
    ];
    for (const [from, to] of cases) {
      const res = await handle(new Request(`https://xn--nestykset-u2aa.fi${from}`), { ASSETS: assets(files) });
      assert.equal(res.status, 301, from);
      assert.equal(res.headers.get('location'), `https://xn--nestykset-u2aa.fi${to}`, from);
    }
    // A party's own address is its file.
    const own = await handle(new Request('https://xn--nestykset-u2aa.fi/puolueet/p-uuid/kok/'), { ASSETS: assets({ ...files, 'puolueet/p-uuid/kok/': 'party' }) });
    assert.equal(await own.text(), 'party');
  });

  it('sends a merged person\'s old slug to the page that stays', async () => {
    const writer = new ShardWriter();
    writer.addAlias('person', 'aarno-jarvinen-0b716388', 'u-1/aarno-jarvinen');
    const res = await handle(new Request('https://xn--nestykset-u2aa.fi/edustajat/aarno-jarvinen-0b716388/'), { ASSETS: assets(shardsOf(writer)) });
    assert.equal(res.headers.get('location'), 'https://xn--nestykset-u2aa.fi/edustajat/u-1/aarno-jarvinen/');
  });

  it('sends a data page of a language without data pages to the Finnish one', async (t) => {
    if (hasData('sv')) return t.skip('Swedish has data pages (DATA_LOCALES)');
    const env = { ASSETS: assets({}) };
    const res = await handle(new Request('https://xn--nestykset-u2aa.fi/sv/kokoukset/17/?x=1'), env);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), 'https://xn--nestykset-u2aa.fi/kokoukset/17/?lang=sv&x=1');
    const region = await handle(new Request('https://xn--nestykset-u2aa.fi/en/pirha/'), env);
    assert.equal(region.headers.get('location'), 'https://xn--nestykset-u2aa.fi/pirha/?lang=en');
    for (const path of ['/sv/', '/en/tietoa/', '/sv/404.html', '/sv/kunnat/']) {
      assert.equal(pausedRedirectOf(path), null, path);
    }
    // The counties and municipalities are tabs of the language's own front page.
    const tab = await handle(new Request('https://xn--nestykset-u2aa.fi/en/kunnat/'), env);
    assert.equal(tab.headers.get('location'), 'https://xn--nestykset-u2aa.fi/en/#kunnat');
  });

  it('leaves unknown pages to the static files', async () => {
    const writer = new ShardWriter();
    writer.addMeeting(input);
    const files = { ...shardsOf(writer) };
    for (const path of ['/kokoukset/18/', `/kokoukset/${meetingUuid('x')}/x/`, '/edustajat/nobody/', '/puolueet/x/', '/nothing/']) {
      const res = await handle(new Request(`https://xn--nestykset-u2aa.fi${path}`), { ASSETS: assets(files) });
      assert.equal(res.status, 404, path);
    }
  });

  it('sends the old English addresses to the Finnish ones, keeping the rest of the path', async () => {
    const res = await handle(new Request('https://xn--nestykset-u2aa.fi/meetings/2869/?x=1'), { ASSETS: assets({}) });
    assert.equal(res.status, 301);
    assert.equal(res.headers.get('location'), 'https://xn--nestykset-u2aa.fi/kokoukset/2869/?x=1');
    assert.equal(redirectOf('/sv/person/anna-virtanen/'), '/sv/edustajat/anna-virtanen/');
    assert.equal(redirectOf('/en/party/kok/'), '/en/puolueet/kok/');
    assert.equal(redirectOf('/about/'), '/tietoa/');
    assert.equal(redirectOf('/parliament/'), '/eduskunta/');
    assert.equal(redirectOf('/sv/wellbeing-counties/'), '/sv/#hyvinvointialueet');
    // The counties' and municipalities' pages are tabs of the front page.
    assert.equal(redirectOf('/kunnat/'), '/#kunnat');
    assert.equal(redirectOf('/hyvinvointialueet'), '/#hyvinvointialueet');
    assert.equal(redirectOf('/en/kunnat/'), '/en/#kunnat');
    assert.equal(redirectOf('/meetings'), '/kokoukset/');
    for (const path of ['/kokoukset/12/', '/pirha/', '/eduskunta/', '/', '/sv/']) assert.equal(redirectOf(path), null, path);
    const rules = redirectRules();
    assert.ok(rules.includes('/meetings/* /kokoukset/:splat 301'));
    assert.ok(rules.includes('/sv/party/* /sv/puolueet/:splat 301'));
    assert.ok(rules.includes('/en/parliament/* /eduskunta/ 301'));
    assert.ok(rules.includes('/kunnat/* /#kunnat 301'));
    assert.ok(rules.includes('/sv/hyvinvointialueet /sv/#hyvinvointialueet 301'));
    // Cloudflare takes at most 100 rules with a splat.
    assert.ok(rules.filter((r) => r.includes('*')).length <= 100);
  });

  it('writes static rules before dynamic ones, so hundreds of places fit', () => {
    const places = Array.from({ length: 400 }, (_, n) => `place-${n}`);
    const lines = redirectsFile([...redirectRules(), ...placeRedirects(places)]).trimEnd().split('\n');
    const isDynamic = (l: string) => /[*:]/.test(l.split(' ')[0] ?? '');
    const first = lines.findIndex(isDynamic);
    // Cloudflare counts every line from the first dynamic one as dynamic.
    assert.ok(lines.length - first <= 100, `${lines.length - first} dynamic`);
    assert.ok(lines.length - first > 0 && lines.slice(first).every(isDynamic));
    assert.ok(lines.length <= 2100);
  });

  it('sends the places\' old addresses to their pages', () => {
    const lines = placeRedirects(['pirha', 'eduskunta']);
    const page = `/alueet/${organisationUuid('pirha')}/pirha/`;
    assert.deepEqual(lines, [`/pirha ${page} 301`, `/pirha/ ${page} 301`]);
  });
});
