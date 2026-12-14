import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MeetingSummary, Party, VoteSummary } from '../src/db/index.ts';
import { withTerms } from '../src/glossary.ts';
import { VOTE_SHARDS, ShardWriter, routeOf, shardFileOf, voteShard } from '../src/pages.ts';
import { PartyBook } from '../src/parties.ts';
import { votePath } from '../src/render/layout.ts';
import { CITE_STYLES, citations } from '../src/render/share.ts';
import { blockRows, renderVoteEmbed, renderVotePage, sidesOf, type VoteData } from '../src/render/vote-page.ts';
import { forgetShards, handle, type Env } from '../src/worker.ts';
import { renderMeeting } from '../src/render/meeting.ts';

const UUID = '7fb0bca1-ebfd-57c4-ab26-57e57a57c18e';

const meeting: MeetingSummary = {
  id: 5,
  uuid: 'm-5',
  held_on: '2025-11-04',
  organisation_slug: 'eduskunta',
  organisation_fi: 'Eduskunta',
  organisation_sv: 'Riksdagen',
  body_fi: 'Täysistunto',
  body_sv: 'Plenum',
  body_kind: 'plenary',
  source_url: 'https://example.org/ptk/5',
  listed_status: 'minutes',
  items: 1,
  vote_candidates: 1,
  votes: 1,
};

const vote: VoteSummary = {
  id: 2,
  uuid: UUID,
  meeting_id: 5,
  meeting_uuid: 'm-5',
  agenda_item_id: 9,
  held_on: '2025-11-04',
  organisation_slug: 'eduskunta',
  organisation_fi: 'Eduskunta',
  organisation_sv: 'Riksdagen',
  body_fi: 'Täysistunto',
  body_sv: 'Plenum',
  body_kind: 'plenary',
  section_no: null,
  item_title: 'Hallituksen esitys laiksi sosiaalihuoltolain muuttamisesta',
  seq: 1,
  question: '1. lakiehdotus, 56 c §: Mietintö JAA / Hanna-Leena Mattilan ehdotus (vl) EI',
  yes_means: null,
  no_means: null,
  stated_yes: 2,
  stated_no: 1,
  stated_blank: 0,
  stated_absent: 0,
  ballots: 3,
  tally: { yes: 2, no: 1, blank: 0, absent: 0 },
  counts: { yes: 2, no: 1, blank: 0, absent: 0 },
  outcome: 'yes',
  status: 'valid',
  problems: [],
  extracted_by: 'source',
  source_quote: null,
  source_url: 'https://example.org/vote/55560',
  source_page: null,
};

const kok: Party = { slug: 'kokoomus', name_fi: 'Kansallinen Kokoomus', name_sv: 'Samlingspartiet', name_en: 'National Coalition Party', abbreviation_fi: 'kok', abbreviation_sv: 'saml' };

function data(): VoteData {
  const book = new PartyBook([kok], []);
  const ballots = book.resolve(
    [
      { vote_id: 2, name: 'Virtanen Matti', party: 'kok', choice: 'yes', person_id: null, person_slug: null },
      { vote_id: 2, name: 'Korhonen Liisa', party: 'kok', choice: 'yes', person_id: null, person_slug: null },
      { vote_id: 2, name: 'Nieminen Pekka', party: 'kok', choice: 'no', person_id: null, person_slug: null },
    ],
    new Map([[vote.id, vote]]),
  );
  return { vote, meeting, ballots, siblings: [] };
}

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

describe('vote pages', () => {
  it('reads vote addresses in every language, with or without a readable name', () => {
    assert.deepEqual(routeOf(`/aanestykset/${UUID}/`), { kind: 'vote', locale: 'fi', key: UUID, slug: null, embed: false });
    assert.deepEqual(routeOf(`/sv/aanestykset/${UUID}`), { kind: 'vote', locale: 'sv', key: UUID, slug: null, embed: false });
    assert.deepEqual(routeOf(`/en/aanestykset/${UUID}/sote-laki`), { kind: 'vote', locale: 'en', key: UUID, slug: 'sote-laki', embed: false });
    assert.deepEqual(routeOf(`/upota/aanestykset/${UUID}/`), { kind: 'vote', locale: 'fi', key: UUID, slug: null, embed: true });
    assert.equal(votePath('fi', { uuid: UUID, item_title: 'Talousarvio 2027', question: 'q' }), `/aanestykset/${UUID}/talousarvio-2027/`);
    assert.equal(votePath('en', { uuid: UUID, item_title: null, question: 'Hyväksytäänkö?' }), `/en/aanestykset/${UUID}/hyvaksytaanko/`);
  });

  it('keeps the shard of a uuid fixed, as built and deployed', () => {
    const shard = voteShard(UUID);
    assert.ok(shard >= 0 && shard < VOTE_SHARDS);
    const manifest = { meetings: 1, aliases: { meeting: 1, person: 1, party: 1, place: 1 } };
    assert.equal(shardFileOf({ kind: 'vote', locale: 'fi', key: UUID, slug: null, embed: false }, manifest), `_pages/votes/${shard}.json`);
    const spread = new Set(Array.from({ length: 4000 }, (_, i) => voteShard(`${i}-${UUID.slice(4)}`)));
    assert.ok(spread.size > VOTE_SHARDS / 2, 'uuids spread over the shards');
  });

  it('names the two sides of an Eduskunta vote from its question', () => {
    const sides = sidesOf(vote);
    assert.equal(sides.yes, 'Mietintö');
    assert.equal(sides.no, 'Hanna-Leena Mattilan ehdotus (vl)');
    assert.equal(sides.context, '1. lakiehdotus, 56 c §');
    const old = sidesOf({ ...vote, question: '1. lakiehdotus, 12 luvun 6 §, mietintö / Arto Satonen' });
    assert.equal(old.no, 'Arto Satonen');
    const council = sidesOf({ ...vote, extracted_by: 'codex', yes_means: 'pohjaehdotus', no_means: 'Virtasen ehdotus' });
    assert.deepEqual([council.yes, council.no], ['Pohjaehdotus', 'Virtasen ehdotus']);
  });

  it('explains each procedure word once, in the page language', () => {
    const seen = new Set<string>();
    const first = withTerms('Mietintö ja vastalause, mietinnön mukaan', 'en', seen).__html;
    assert.equal((first.match(/<dfn/g) ?? []).length, 2);
    assert.match(first, /<dfn class="term" tabindex="0" data-tip="The committee&#39;s report[^"]*">Mietintö<\/dfn>/);
    assert.doesNotMatch(withTerms('mietintö taas', 'en', seen).__html, /<dfn/);
    assert.doesNotMatch(withTerms('Ehdotus <b>', 'fi', new Set()).__html, /<b>/);
  });

  it('renders the sides, the winner, the rebel and a citation', () => {
    const page = renderVotePage('fi', data());
    assert.match(page, /class="vote-side won"/);
    assert.match(page, /<dfn class="term"[^>]*>Mietintö<\/dfn>/);
    assert.match(page, /class="rebel"/);
    assert.doesNotMatch(page, /voitti äänin|vote-story|vote-facts|vote-more/);
    assert.doesNotMatch(page, /side-parties|side-badge/);
    assert.match(page, /<div class="vote-side won">[\s\S]*?<div class="seat-squares" aria-hidden="true"><span class="seat-block" style="--cols:\d+"><i[^>]* style="background:#[0-9a-f]{6}"/);
    assert.match(page, /<\/figure>\n[\s\S]*?class="sortable compact ballot-table">/);
    assert.match(page, /<div class="page-end-tools">\n<button type="button" class="share-open" hidden data-share-open>[\s\S]*<\/dialog>\n<a class="page-end-button report-button"[^>]*>[\s\S]*?<\/a>\n<a class="page-end-button" href="\/kokoukset\/[\w-]+\/[\w-]+\/#v2"><svg[\s\S]*?<\/svg><span>Koko kokous äänestykset\.fi:ssä<\/span><\/a>\n<a class="page-end-button" href="https:\/\/example\.org\/vote\/55560" target="_blank" rel="external"><svg[\s\S]*?<\/svg><span>Äänestys eduskunnan sivuilla<\/span>/);
    assert.match(page, new RegExp(`https://xn--nestykset-u2aa.fi/aanestykset/${UUID}/`));
    assert.match(page, /data:text\/csv/);
  });

  it('marks only those who voted the other way, not those who abstained', () => {
    const book = new PartyBook([kok], []);
    const ballots = book.resolve(
      [
        { vote_id: 2, name: 'Virtanen Matti', party: 'kok', choice: 'yes', person_id: null, person_slug: null },
        { vote_id: 2, name: 'Korhonen Liisa', party: 'kok', choice: 'yes', person_id: null, person_slug: null },
        { vote_id: 2, name: 'Nieminen Pekka', party: 'kok', choice: 'blank', person_id: null, person_slug: null },
      ],
      new Map([[vote.id, vote]]),
    );
    const page = renderVotePage('fi', { ...data(), ballots });
    assert.doesNotMatch(page, /class="rebel"|class="dissent"|group-member dissent/);
  });

  it('orders each party by family name, the linked person\'s before the printed name\'s', () => {
    const book = new PartyBook([kok], []);
    const ballot = (name: string, sort_name?: string) => ({ vote_id: 2, name, party: 'kok', choice: 'yes' as const, person_id: null, person_slug: null, sort_name });
    const ballots = book.resolve(
      [ballot('Anna Österberg'), ballot('Jussi Halla-aho'), ballot('Virtanen Matti', 'Virtanen Matti'), ballot('Anna Kontula'), ballot('Zara Aho')],
      new Map([[vote.id, vote]]),
    );
    const page = renderVotePage('fi', { ...data(), ballots });
    const figure = page.slice(page.indexOf('<figure'), page.indexOf('</figure>'));
    const order = ['Zara Aho', 'Jussi Halla-aho', 'Anna Kontula', 'Virtanen Matti', 'Anna Österberg'].map((n) => figure.indexOf(n));
    assert.ok(order.every((i) => i >= 0), `names missing from the figure: ${order}`);
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
  });

  it('stacks each party in a block of the fewest rows that fit the width', () => {
    // 43 + 33 + 8 + 4 squares at 14px a column, 8px between blocks.
    assert.equal(blockRows([43, 33, 8, 4], 472), 3);
    assert.equal(blockRows([43, 33, 8, 4], 160), 11);
    assert.equal(blockRows([5], 1000), 1);
    assert.equal(blockRows([5, 5], 10), 5);
    const page = renderVotePage('fi', data());
    assert.match(page, /<span class="seat-block" style="--cols:\d+">/);
    assert.match(page, /<p class="side-n"><strong>/);
  });

  it('puts sharing, citing, embedding and downloads in one box', () => {
    const page = renderVotePage('fi', data());
    for (const tab of ['Jaa', 'Viittaa', 'Upota', 'Lataa']) assert.match(page, new RegExp(`role="tab"[^>]*>${tab}</button>`));
    for (const style of CITE_STYLES) assert.match(page, new RegExp(`data-style="\\d">${style}</button>`));
    assert.match(page, /https:\/\/bsky\.app\/intent\/compose\?text=/);
    assert.match(page, new RegExp(`/upota/aanestykset/${UUID}/sosiaalihuoltolain-muutos/\\?v=parties`));
    assert.match(page, new RegExp(`/api/v1/votes/${UUID}\\.json`));
    assert.match(page, /download="vahti-[^"]+\.bib"/);
    const cites = citations(
      { org: 'Eduskunta', body: 'Täysistunto', date: '2025-11-04', title: 'HE 1/2025 vp', seq: 2, uuid: UUID, url: `https://xn--nestykset-u2aa.fi/aanestykset/${UUID}/` },
      'fi',
      '2026-12-07',
    );
    assert.equal(
      cites['APA 7'].__html.replace(/<[^>]+>/g, ''),
      `Eduskunta. (2025). HE 1/2025 vp, äänestys 2 [Äänestys, täysistunto 4.11.2025]. äänestykset.fi. Haettu 7.12.2026 osoitteesta https://xn--nestykset-u2aa.fi/aanestykset/${UUID}/`,
    );
    assert.match(cites.BibTeX.__html, /urldate {6}= \{<span data-today-iso="2026-12-07">2026-12-07<\/span>\}/);
  });

  it('renders the embed page in three views, and the vote as JSON', async () => {
    const parties = renderVoteEmbed('fi', data(), null);
    assert.match(parties, /<body class="embed">/);
    assert.match(parties, /<ul class="side-parties">/);
    assert.match(parties, /<base target="_blank">/);
    assert.doesNotMatch(renderVoteEmbed('fi', data(), 'result'), /side-parties|seat-squares/);
    assert.match(renderVoteEmbed('fi', data(), 'ballots'), /seat-squares/);
    const writer = new ShardWriter();
    writer.addVote(data());
    const env = { ASSETS: assets(Object.fromEntries(writer.files())) };
    const res = await handle(new Request(`https://xn--nestykset-u2aa.fi/upota/aanestykset/${UUID}/sosiaalihuoltolain-muutos/?v=result`), env);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /class="embed-card"/);
    const api = await handle(new Request(`https://xn--nestykset-u2aa.fi/api/v1/votes/${UUID}.json`), env);
    assert.equal(api.status, 200);
    const body = (await api.json()) as { vote: { uuid: string }; ballots: unknown[] };
    assert.equal(body.vote.uuid, UUID);
    assert.ok(body.ballots.length > 0);
  });

  it('links its meeting from the line above the title, with no visible breadcrumbs', () => {
    const page = renderVotePage('fi', data());
    assert.doesNotMatch(page, /<nav class="breadcrumbs"/);
    assert.match(page, /"@type":"BreadcrumbList"/);
    assert.match(page, /<div class="crumb-bar with-context"><p class="page-context">.*<a href="\/kokoukset\/[\w-]+\/[\w-]+\/">[^<]+ · <time datetime="[^"]+">[^<]+<\/time><\/a>/);
  });

  it('links each vote from its item on the meeting page, keeping its old anchor', () => {
    const d = data();
    const item = { id: 9, section_no: '3', title: vote.item_title, text: '', source: 'item_page' as const, source_url: 'https://example.org', minutes_url: null, minutes_page: null, vote_candidate: 1, vote_terms: [] };
    const page = renderMeeting('fi', { meeting, items: [item], votes: [vote], ballots: d.ballots });
    assert.match(page, new RegExp(`<a id="v2" href="/aanestykset/${UUID}/sosiaalihuoltolain-muutos/">Äänestys 1</a>`));
    assert.doesNotMatch(page, /ballot-table|ballot-groups/);
  });

  it('serves the page from its shard and sends other forms to the canonical address', async () => {
    const writer = new ShardWriter();
    writer.addVote(data());
    const env = { ASSETS: assets(Object.fromEntries(writer.files())) };
    const PAGE = `/aanestykset/${UUID}/sosiaalihuoltolain-muutos/`;
    const res = await handle(new Request(`https://xn--nestykset-u2aa.fi${PAGE}`), env);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /lang="fi"/);
    for (const path of [`/aanestykset/${UUID}`, `/aanestykset/${UUID}/`, `/aanestykset/${UUID}/sote-laki`, PAGE.slice(0, -1)]) {
      const moved = await handle(new Request(`https://xn--nestykset-u2aa.fi${path}`), env);
      assert.equal(moved.status, 301, path);
      assert.equal(new URL(moved.headers.get('location')!, 'https://xn--nestykset-u2aa.fi').pathname, PAGE);
    }
    const missing = await handle(new Request(`https://xn--nestykset-u2aa.fi/aanestykset/${UUID.replace('7', '8')}/`), env);
    assert.equal(missing.status, 404);
  });
});
