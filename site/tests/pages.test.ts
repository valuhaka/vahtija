import assert from 'node:assert/strict';
import { DATA_LOCALES, hasData } from '../src/i18n/index.ts';
import { localePath, pausedRedirectOf } from '../src/render/layout.ts';
import { personRedirects, redirectOf, redirectRules, redirectsFile } from '../src/render/layout.ts';
import { describe, it } from 'node:test';
import type { MeetingSummary } from '../src/db/index.ts';
import type { MeetingData } from '../src/render/meeting.ts';
import {
  MEETINGS_PER_SHARD,
  PERSON_SHARDS,
  STATIC_ROWS,
  ShardWriter,
  meetingRows,
  meetingShardFile,
  personShard,
  routeOf,
  shardFileOf,
} from '../src/pages.ts';
import { handle, type Env } from '../src/worker.ts';

const meeting: MeetingSummary = {
  id: 17,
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

describe('pages rendered on request', () => {
  it('reads meeting and person addresses in every language', () => {
    assert.deepEqual(routeOf('/kokoukset/17/'), { kind: 'meeting', locale: 'fi', id: 17, slash: true });
    assert.deepEqual(routeOf('/sv/kokoukset/17'), { kind: 'meeting', locale: 'sv', id: 17, slash: false });
    assert.deepEqual(routeOf('/en/edustajat/anna-virtanen/'), { kind: 'person', locale: 'en', slug: 'anna-virtanen', slash: true, embed: false });
    assert.deepEqual(routeOf('/upota/edustajat/anna-virtanen/'), { kind: 'person', locale: 'fi', slug: 'anna-virtanen', slash: true, embed: true });
    assert.equal(routeOf('/upota/kokoukset/12/'), null);
    assert.equal(routeOf('/kokoukset/'), null);
    assert.equal(routeOf('/kokoukset/abc/'), null);
    assert.equal(routeOf('/de/kokoukset/17/'), null);
    assert.equal(routeOf('/kokoukset/17/extra'), null);
    assert.equal(routeOf('/pirha/'), null);
  });

  it('finds a shard from the address alone', () => {
    assert.equal(shardFileOf({ kind: 'meeting', locale: 'fi', id: 17, slash: true }), `_pages/meetings/${Math.floor(17 / MEETINGS_PER_SHARD)}.json`);
    // The hash is part of the deployed contract between build and Worker: keep it stable.
    assert.equal(personShard('anna-virtanen'), personShard('anna-virtanen'));
    assert.ok(personShard('anna-virtanen') < PERSON_SHARDS);
    const spread = new Set(Array.from({ length: 2000 }, (_, i) => personShard(`person-${i}`)));
    assert.ok(spread.size > PERSON_SHARDS / 2, 'slugs spread over the shards');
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
    const res = await handle(new Request(`https://xn--nestykset-u2aa.fi${localePath(locale)}kokoukset/17/`), env);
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
    const seat = { name: 'Anna A', slug: 'anna-a', party: null, seat: null };
    writer.addSeats('seats-test', { council: [seat, { ...seat, name: 'Bo B', slug: 'bo-b' }] });
    const files = shardsOf(writer);
    assert.ok(files['_pages/seats/seats-test.json']);
    // The meeting's own input does not carry them.
    assert.doesNotMatch(files[meetingShardFile(Math.floor(33 / MEETINGS_PER_SHARD))]!, /Anna A/);
    const page = await (await handle(new Request('https://xn--nestykset-u2aa.fi/kokoukset/33/'), { ASSETS: assets(files) })).text();
    assert.match(page, /<div class="page-end with-aside">/);
    assert.match(page, /href="\/edustajat\/anna-a\/"/);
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

  it('adds the trailing slash like the static pages', async () => {
    const writer = new ShardWriter();
    writer.addMeeting(input);
    const res = await handle(new Request('https://xn--nestykset-u2aa.fi/kokoukset/17?x=1'), { ASSETS: assets(shardsOf(writer)) });
    assert.equal(res.status, 307);
    assert.equal(res.headers.get('location'), 'https://xn--nestykset-u2aa.fi/kokoukset/17/?x=1');
  });

  it('leaves unknown pages to the static files', async () => {
    const writer = new ShardWriter();
    writer.addMeeting(input);
    const files = { ...shardsOf(writer) };
    assert.ok(files[meetingShardFile(Math.floor(17 / MEETINGS_PER_SHARD))]);
    for (const path of ['/kokoukset/18/', '/edustajat/nobody/', '/nothing/']) {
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

  it('writes static rules before dynamic ones, so hundreds of people fit', () => {
    const people = Array.from({ length: 400 }, (_, n) => ({
      slug: `person-${n}`,
      identifiers: [{ scheme: 'slug', value: `person-${n}-0b716388` }],
    }));
    const lines = redirectsFile([...redirectRules(), ...personRedirects(people)]).trimEnd().split('\n');
    const isDynamic = (l: string) => /[*:]/.test(l.split(' ')[0] ?? '');
    const first = lines.findIndex(isDynamic);
    // Cloudflare counts every line from the first dynamic one as dynamic.
    assert.ok(lines.length - first <= 100, `${lines.length - first} dynamic`);
    assert.ok(lines.length - first > 0 && lines.slice(first).every(isDynamic));
    assert.ok(lines.length <= 2100);
  });

  it('sends a merged person\'s old address to the page that stays', () => {
    const lines = personRedirects([
      {
        slug: 'aarno-jarvinen',
        identifiers: [
          { scheme: 'slug', value: 'aarno-jarvinen-0b716388' },
          { scheme: 'slug', value: 'aarno-jarvinen' },
          { scheme: 'eduskunta', value: '1' },
        ],
      },
    ]);
    assert.ok(lines.includes('/edustajat/aarno-jarvinen-0b716388/ /edustajat/aarno-jarvinen/ 301'));
    assert.ok(lines.every((l) => l.endsWith(' 301') && !l.startsWith('/edustajat/aarno-jarvinen/ ')));
    assert.equal(new Set(lines).size, lines.length);
  });
});
