import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { AgendaItem, MeetingSummary, Party, Person, PersonBallot, Region, VoteBallot, VoteSummary } from '../src/db/index.ts';
import { getDictionary, LOCALES } from '../src/i18n/index.ts';
// Every language's data pages, as if all were built (DATA_LOCALES).
import './all-languages.ts';
import { levelOf } from '../src/levels.ts';
import { formerParties, PartyBook, partyKey, partyPages } from '../src/parties.ts';
import { html } from '../src/render/html.ts';
import { MAX_VOTES, renderHome, renderVoteRest } from '../src/render/home.ts';
import { renderLanding } from '../src/render/landing.ts';
import { aboutPath, RESERVED_SEGMENTS, SITE_ORIGIN } from '../src/render/layout.ts';
import { meetingSeats, renderMeeting } from '../src/render/meeting.ts';
import { ballotsSection } from '../src/render/vote.ts';
import { renderVotePage } from '../src/render/vote-page.ts';
import { notFoundFile, renderNotFound } from '../src/render/not-found.ts';
import { orderedParties } from '../src/render/search.ts';
import { INDEPENDENTS_GROUP } from '../src/party-colours.ts';
import { partySection, renderParties, renderParty } from '../src/render/party.ts';
import { renderCouncilEmbed, renderPartyEmbed, renderPersonEmbed } from '../src/render/embed.ts';
import { renderAbout } from '../src/render/about.ts';
import { closeness, interestScores } from '../src/interest.ts';
import { councilName, foldName, personParty, renderPeople, renderPerson } from '../src/render/person.ts';

/** The site's name as the header shows it, escaped for a regular expression. */
const NAME = getDictionary('fi').site.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const vote: VoteSummary = {
  id: 1,
  uuid: null,
  meeting_id: 7,
  meeting_uuid: 'm-7',
  agenda_item_id: 1,
  held_on: '2025-11-03',
  organisation_slug: 'pirha',
  organisation_fi: 'Pirkanmaan hyvinvointialue',
  organisation_sv: 'Birkalands välfärdsområde',
  body_fi: 'Aluevaltuusto',
  body_sv: 'Välfärdsområdesfullmäktige',
  body_kind: 'council',
  section_no: '104',
  item_title: 'Investoinnit',
  seq: 1,
  question: 'Talousarvio <2026>',
  yes_means: 'pohjaehdotus',
  no_means: 'Virtasen ehdotus',
  stated_yes: 45,
  stated_no: 30,
  stated_blank: 2,
  stated_absent: null,
  ballots: 3,
  tally: { yes: 2, no: 1, blank: 0, absent: 0 },
  counts: { yes: 45, no: 30, blank: 2, absent: null },
  outcome: 'yes',
  status: 'valid',
  problems: [],
  extracted_by: 'codex',
  source_quote: 'JAA 45, EI 30, tyhjiä 2.',
  source_url: 'https://example.org/m/1?a=1&b=2',
  source_page: null,
};

const rawBallots: VoteBallot[] = [
  { vote_id: 1, name: 'Virtanen Matti', party: 'KOK', choice: 'yes', person_id: 1, person_slug: 'matti-virtanen' },
  { vote_id: 1, name: 'Korhonen <Liisa>', party: null, choice: 'yes', person_id: null, person_slug: null },
  { vote_id: 1, name: 'Nieminen Pekka', party: 'kok', choice: 'no', person_id: null, person_slug: null },
  { vote_id: 1, name: 'Salo Aino', party: 'sd', choice: 'no', person_id: null, person_slug: null },
];

const kokParty: Party = {
  slug: 'kok',
  name_fi: 'Kansallinen Kokoomus',
  name_sv: 'Samlingspartiet',
  name_en: 'National Coalition Party',
  abbreviation_fi: 'KOK',
  abbreviation_sv: 'SAML',
};

const book = new PartyBook([kokParty]);
const ballots = book.resolve(rawBallots, new Map([[1, vote]]));

const pirha: Region = {
  slug: 'pirha',
  name_fi: 'Pirkanmaan hyvinvointialue',
  name_sv: 'Birkalands välfärdsområde',
  kind: 'county',
};

const overview = { organisations: 1, bodies: 1, meetings: 1, documents: 0, agendaItems: 0, voteCandidates: 0, votes: 0 };

describe('html', () => {
  it('escapes interpolated text but not nested html', () => {
    const inner = html`<b>${'<i>'}</b>`;
    assert.equal(html`<p title="${'"x"'}">${inner}</p>`.__html, '<p title="&quot;x&quot;"><b>&lt;i&gt;</b></p>');
  });

  it('drops null, undefined and false', () => {
    assert.equal(html`${null}${undefined}${false}${0}`.__html, '0');
  });
});

describe('renderHome', () => {
  const county = { kind: 'level', level: 'county' } as const;

  it('sets the language and marks the current locale', () => {
    const page = renderHome('sv', { overview, votes: [], meetings: [], regions: [pirha] }, county);
    assert.match(page, /<html lang="sv-FI">/);
    assert.match(page, /<details class="lang-menu">[\s\S]*href="\/sv\/#hyvinvointialueet"[^>]*aria-current="page"><span class="lang-code" aria-hidden="true">SV<\/span><span class="sr-only">Svenska<\/span>/);
    assert.match(page, /Inga omröstningsresultat har publicerats ännu\./);
  });

  it('shows the no-database message when the store is unreachable', () => {
    const page = renderHome('en', { overview: null, votes: [], meetings: [], regions: [pirha] }, county);
    assert.match(page, /Could not connect to the database/);
    assert.doesNotMatch(page, /stats-heading/);
  });

  it('renders votes as an escaped table with localised names', () => {
    const page = renderHome('sv', { overview, votes: [vote], meetings: [], regions: [pirha] }, county);
    assert.match(page, /Talousarvio &lt;2026&gt;/);
    assert.match(page, /Välfärdsområdesfullmäktige/);
    assert.match(page, /<table class="sortable stack vote-table">/);
    assert.match(page, /href="\/sv\/kokoukset\/[\w-]+\/[\w-]+\/#v1"/);
    assert.doesNotMatch(page, /class="badge"/);
  });

  it('marks votes that failed a check', () => {
    const review: VoteSummary = { ...vote, status: 'needs_review', problems: ['quote_not_found'] };
    const page = renderHome('fi', { overview, votes: [review], meetings: [], regions: [pirha] }, county);
    assert.match(page, /<span class="badge">Tarkistettava<\/span>/);
  });
});

const meeting: MeetingSummary = {
  id: 7,
  uuid: 'm-7',
  held_on: '2025-11-03',
  organisation_slug: 'pirha',
  organisation_fi: 'Pirkanmaan hyvinvointialue',
  organisation_sv: 'Birkalands välfärdsområde',
  body_fi: 'Aluevaltuusto',
  body_sv: 'Välfärdsområdesfullmäktige',
  body_kind: 'council',
  source_url: 'https://example.org/meeting/7',
  listed_status: 'minutes_unchecked',
  items: 2,
  vote_candidates: 1,
  votes: 0,
};

const items: AgendaItem[] = [
  {
    id: 1,
    section_no: '104',
    title: 'Investoinnit <2026>',
    text: 'Rivi 1\nJAA 52, EI 27',
    source: 'item_page',
    source_url: 'https://example.org/item/104',
    minutes_url: 'https://example.org/minutes.pdf',
    minutes_page: 3,
    vote_candidate: 1,
    vote_terms: ['äänestettävä', 'jaa'],
  },
  {
    id: 2,
    section_no: '106',
    title: 'Aloite',
    text: 'Merkittiin tiedoksi.',
    source: 'minutes_pdf',
    source_url: 'https://example.org/minutes.pdf',
    minutes_url: 'https://example.org/minutes.pdf',
    minutes_page: 5,
    vote_candidate: 0,
    vote_terms: [],
  },
];

describe('meetings', () => {
  it('lists meetings on a level page with links to their pages', () => {
    const page = renderHome('sv', { overview, votes: [], meetings: [{ ...meeting, votes: 2 }], regions: [pirha] }, { kind: 'level', level: 'county' });
    assert.match(page, /href="\/sv\/kokoukset\/[\w-]+\/[\w-]+\/"/);
    assert.match(page, /Ojusterat protokoll/);
    assert.match(page, /<td class="num" data-sort="2">2<\/td>/);
    // Only the votes column: items and keyword candidates are for the meeting page.
    assert.doesNotMatch(page, /Möjliga omröstningar/);
    assert.match(page, /table-sort\.js/);
  });

  it('lists every meeting on a level page', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ ...meeting, id: 100 + i, uuid: `m-${100 + i}` }));
    const data = { overview, votes: [], meetings: many, regions: [pirha] };
    const level = renderHome('fi', data, { kind: 'level', level: 'county' });
    assert.equal(level.match(/href="\/kokoukset\/m-1\d\d\/[\w-]+\/"/g)?.length, 12);
  });

  it('renders agenda items with flags, page links and escaped text', () => {
    const page = renderMeeting('fi', { meeting, items, region: pirha });
    assert.match(page, /<h1 id="meeting-heading">Aluevaltuusto 3\.11\.2025<\/h1>/);
    // In place of visible breadcrumbs, the line of the vote page: region, body, date; the trail goes to search engines.
    assert.doesNotMatch(page, /<nav class="breadcrumbs"/);
    assert.match(page, /"@type":"BreadcrumbList"/);
    assert.match(
      page,
      /<div class="crumb-bar with-context"><p class="page-context"><a href="\/alueet\/[\w-]+\/pirha\/">Pirkanmaan hyvinvointialue<\/a> · Aluevaltuusto · <time datetime="2025-11-03">3\.11\.2025<\/time><\/p>/,
    );
    // One table, folding into a card, sorted by § first; each item a subtitle row.
    assert.match(page, /<div class="table-panel">\n<div class="peek" data-peek/);
    assert.match(page, /<table class="sortable grouped stack vote-table meeting-table">/);
    assert.match(page, /<th scope="col" class="num idx" data-type="number" aria-sort="ascending">§<\/th>/);
    assert.match(page, /<tr class="group-head item-row" id="s104" data-group="i1" data-candidate="1">\n<td class="num idx" data-sort="104">104<\/td>\n<th scope="rowgroup" colspan="5" class="item-title" data-sort="Investoinnit &lt;2026&gt;">Investoinnit &lt;2026&gt;/);
    assert.match(page, /Mahdollinen äänestys/);
    assert.match(page, /href="https:\/\/example.org\/item\/104"/);
    assert.match(page, /href="https:\/\/example.org\/minutes.pdf#page=3"[^>]*>Pöytäkirja, sivu 3</);
    assert.match(page, /<tr class="group-head item-row" id="s106" data-group="i2" data-candidate="0">/);
    assert.match(page, /item-filter\.js/);
    assert.match(page, /peek\.js/);
    // At the end, as on a vote page: share, report, the authority (an icon) and the source.
    assert.match(page, /<div class="page-end-tools">/);
    assert.match(page, /<a class="page-end-button icon-only" href="\/alueet\/[\w-]+\/pirha\/" title="Pirkanmaan hyvinvointialue" aria-label="Pirkanmaan hyvinvointialue">/);
    assert.match(page, /<a class="page-end-button" href="https:\/\/example.org\/meeting\/7" target="_blank" rel="external">/);
    assert.match(page, /share\.js/);
    // The language switcher points at the same meeting in each language.
    assert.match(page, /href="\/en\/kokoukset\/[\w-]+\/[\w-]+\/" lang="en"/);
  });

  it('notes the files the publisher did not have, only when there are some', () => {
    assert.doesNotMatch(renderMeeting('fi', { meeting, items }), /kokouksen tiedosto/);
    const one = renderMeeting('fi', { meeting: { ...meeting, missing_files: 1 }, items });
    assert.match(one, /<p class="muted">Yhtä kokouksen tiedostoa ei saatu ladattua julkaisijan sivulta\.<\/p>/);
    const three = renderMeeting('sv', { meeting: { ...meeting, missing_files: 3 }, items });
    assert.match(three, /3 filer från sammanträdet kunde inte hämtas/);
  });

  it('puts each vote under its item, numbered, with its counts', () => {
    const first = { ...vote, extracted_by: 'source', question: 'Mietintö JAA / ehdotus 1 EI' };
    const second = { ...first, id: 2, seq: 2, question: 'Mietintö JAA / ehdotus 2 EI' };
    const page = renderMeeting('fi', { meeting: { ...meeting, votes: 2 }, items, votes: [second, first], ballots: [] });
    const at = (s: string) => page.indexOf(s);
    assert.ok(at('id="s104"') < at('id="v1"') && at('id="v1"') < at('id="v2"') && at('id="v2"') < at('id="s106"'));
    assert.match(page, /<tr class="group-member vote-row" data-group="i1" data-candidate="1">\n<td class="num idx" data-sort="2"><span class="sr-only">Äänestys <\/span>104\.2<\/td>/);
    // What a vote was between, from its question or its sides.
    assert.match(page, /<span class="vote-org">Pohjaehdotus \/ Virtasen ehdotus<\/span>/);
    // A found vote replaces the keyword flag.
    assert.doesNotMatch(page.slice(at('<tr class="group-head item-row" id="s104"'), at('id="s106"')), /Mahdollinen äänestys/);
  });

  it('links each item to its votes, without the ballots', () => {
    const page = renderMeeting('fi', { meeting: { ...meeting, votes: 1 }, items, votes: [vote], ballots });
    assert.match(page, /<td class="num count" data-label="Jaa" data-sort="45"><strong>45<\/strong><\/td>/);
    assert.match(page, /<a id="v1" href="\/kokoukset\/[\w-]+\/[\w-]+\/#v1">Äänestys 1<\/a>/);
    assert.doesNotMatch(page, /ballot-table|ballot-groups|Virtanen Matti/);
    const withPage = renderMeeting('fi', { meeting: { ...meeting, votes: 1 }, items, votes: [{ ...vote, uuid: '7fb0bca1-ebfd-57c4-ab26-57e57a57c18e' }], ballots });
    assert.match(withPage, /<a id="v1" href="\/aanestykset\/7fb0bca1-ebfd-57c4-ab26-57e57a57c18e\/[\w-]+\/">Äänestys 1<\/a>/);
    assert.match(page, /table-sort\.js/);
    // The table to download, and the meeting's JSON.
    assert.match(page, /download="vahti-kokous-7\.csv"/);
    assert.match(page, /href="https:\/\/[^"]+\/api\/v1\/meetings\/7\.json"/);
  });

  it('shows the seats of the body that met beside the buttons, none for a committee', () => {
    const seat = (name: string, board = false) => ({ name, slug: name.toLowerCase(), party: kokParty, seat: null, board });
    const org = { council: [seat('A', true), seat('B'), seat('C')], board: [seat('A', true), seat('D', true)] };
    const page = renderMeeting('fi', { meeting, items, region: pirha, seats: meetingSeats(meeting, org) });
    assert.match(page, /<div class="page-end with-aside">\n<div class="page-end-aside">\n<div class="meeting-seats">\n<figure class="seat-figure council-seats">/);
    assert.ok(page.indexOf('page-end-aside') < page.indexOf('page-end-tools'));
    assert.equal(page.match(/<circle class="seat/g)?.length, 3);
    assert.equal(meetingSeats({ body_kind: 'board' }, org)?.seats.length, 2);
    assert.equal(meetingSeats({ body_kind: 'committee' }, org), undefined);
    assert.equal(meetingSeats({ body_kind: 'plenary' }, { hall: [seat('E')] })?.kind, 'hall');
    assert.doesNotMatch(renderMeeting('fi', { meeting, items }), /with-aside/);
  });

  it('shows the ballots by party and as a list, on the vote page', () => {
    const item = ballotsSection(ballots, 'fi', 'Äänestys 1: Nimetyt äänet').__html;
    // Named ballots: a sortable table, open, with member and party links.
    assert.doesNotMatch(item, /<summary>Nimetyt äänet/);
    assert.match(item, /<table class="sortable compact ballot-table">\n<caption>Nimettyjä ääniä 4<\/caption>/);
    assert.match(item, /<td><a href="\/edustajat\/[\w-]+\/matti-virtanen\/">Virtanen Matti<\/a><\/td>\n<td><a href="\/puolueet\/[\w-]+\/kok\/"><abbr title="Kansallinen Kokoomus">KOK<\/abbr><\/a><\/td>/);
    assert.match(item, /<td>Korhonen &lt;Liisa&gt;<\/td>\n<td><\/td>/);
    // Kokoomus split 1–1, so no majority and no dissent; an unknown party is shown as printed.
    assert.match(item, /<td>Salo Aino<\/td>\n<td>sd<\/td>/);
    assert.doesNotMatch(item, /class="dissent"/);
    // Built in choice order: yes before no.
    assert.ok(item.indexOf('Virtanen Matti</a>') < item.indexOf('Nieminen Pekka'));
    // How each party voted, in the same block: parties largest first, each
    // followed by its members, the ballots with no party last; a switch in
    // the header swaps in the list.
    assert.match(item, /<div class="ballots" data-ballots>/);
    assert.match(item, /<span class="view-switch" role="group" aria-label="Näkymä" hidden><button type="button" data-view-to="parties" aria-pressed="true" title="Näytä puolueittain"><svg[^>]*>.*?<\/svg>Puolue<\/button><button type="button" data-view-to="members" aria-pressed="false" title="Näytä kaikki edustajat"><svg[^>]*>.*?<\/svg>Edustaja<\/button><\/span>/);
    assert.match(item, /<table class="sortable grouped compact ballot-groups">/);
    assert.match(item, /<a href="\/puolueet\/[\w-]+\/kok\/"><span class="party-full">Kansallinen Kokoomus<\/span><abbr class="party-short" title="Kansallinen Kokoomus">KOK<\/abbr><\/a> <span class="group-size">\(2\)<\/span><\/th>\n<td class="num" data-sort="1">1<\/td><td class="num" data-sort="1">1<\/td>/);
    const grouped = item.slice(item.indexOf('ballot-groups'), item.indexOf('data-view="members"'));
    const order = ['Kansallinen Kokoomus', 'Virtanen Matti', 'Nieminen Pekka', '>sd <span class="group-size">', 'Salo Aino', 'Ei puoluetta', 'Korhonen &lt;Liisa&gt;'];
    const at = order.map((s) => grouped.indexOf(s));
    assert.ok(at.every((n, i) => n > 0 && (i === 0 || n > at[i - 1]!)), `grouped order: ${at.join(', ')}`);
    // A member's row marks their vote's column.
    assert.match(grouped, /<tr class="group-member" data-group="g1-0">\n<td data-sort="Nieminen Pekka">Nieminen Pekka<\/td>\n<td class="num" data-sort="0"><\/td><td class="num mark" data-sort="1"><span aria-hidden="true">●<\/span><span class="sr-only">Ei<\/span><\/td>/);
  });

  it('shows why a vote needs review, and says when there are no named ballots', () => {
    const review: VoteSummary = { ...vote, status: 'needs_review', problems: ['count_mismatch: yes stated 45, ballots tally 2'] };
    assert.match(renderMeeting('en', { meeting, items, votes: [review], ballots: [] }), /<span class="badge">To check<\/span>/);
    const page = renderVotePage('en', { vote: { ...review, uuid: '7fb0bca1-ebfd-57c4-ab26-57e57a57c18e' }, meeting, ballots: [], siblings: [] });
    assert.match(page, /Check: Yes: 45 stated, 2 named ballots\./);
    assert.match(page, /The minutes list no named ballots\./);
  });

  it('says when a meeting has not been split yet', () => {
    const page = renderMeeting('en', { meeting: { ...meeting, items: 0, vote_candidates: 0 }, items: [] });
    assert.match(page, /have not been split into agenda items yet/);
    assert.doesNotMatch(page, /item-filter/);
  });
});

describe('layout', () => {
  it('has the theme toggle, hidden until the script shows it, with labels in the page language', () => {
    const page = renderLanding('sv');
    assert.match(page, /<button type="button" id="theme-toggle" class="icon-btn" hidden aria-label="Mörkt läge" title="Mörkt läge" data-to-dark="Mörkt läge" data-to-light="Ljust läge"><svg class="icon-moon"[^]*<svg class="icon-sun"/);
    // No words on the toggle itself: a moon by day and a sun by night.
    assert.doesNotMatch(page, /data-to-light="Ljust läge">Mörkt läge</);
    assert.match(page, /<script type="module" src="\/assets\/theme.js">/);
    assert.match(page, /classList.add\('night-mode'\)/);
  });

  it('has link preview tags with absolute URLs and the levels image', () => {
    const page = renderLanding('sv');
    assert.match(page, new RegExp(String.raw`<meta property="og:title" content="Hur röstar dina representanter\? · ${NAME}">`));
    assert.ok(page.includes(`<meta property="og:url" content="${SITE_ORIGIN}/sv/">`));
    assert.ok(page.includes(`<meta property="og:image" content="${SITE_ORIGIN}/assets/og/levels.png">`));
    assert.match(page, /<meta property="og:image:width" content="1200">\n<meta property="og:image:height" content="630">/);
    assert.match(page, /<meta property="og:locale" content="sv_FI">/);
    assert.match(page, /<meta name="twitter:card" content="summary_large_image">/);
    assert.ok(page.includes(`<meta name="twitter:image" content="${SITE_ORIGIN}/assets/og/levels.png">`));
    const about = renderAbout('en', { counties: null, meetings: null, regions: new Set() });
    assert.ok(about.includes(`<meta property="og:url" content="${SITE_ORIGIN}/en/tietoa/">`));
  });

  it('has a link preview image under WhatsApp’s size limit', () => {
    const png = readFileSync(new URL('../static/og/levels.png', import.meta.url));
    assert.ok(png.length < 300_000, `${png.length} bytes`);
    assert.equal(png.readUInt32BE(16), 1200, 'width');
    assert.equal(png.readUInt32BE(20), 630, 'height');
  });
});

describe('hero and regions', () => {
  const other: MeetingSummary = { ...meeting, id: 8, uuid: 'm-8', organisation_slug: 'tampere', items: 5, vote_candidates: 4 };
  const tampere: Region = { slug: 'tampere', name_fi: 'Tampere', name_sv: 'Tammerfors', kind: 'municipality' };

  it('has no breadcrumbs on the front page, where the name links home', () => {
    const page = renderLanding('fi');
    assert.match(page, /<h1 id="hero-heading" class="home-bubble">Miten edustajasi äänestävät\?<\/h1>/);
    // The name links home; the menu has no separate front page entry.
    assert.match(page, new RegExp(String.raw`<a class="brand" href="\/"><img class="brand-logo" src="\/assets\/logo\.svg" alt="" width="40" height="40"><span class="brand-name">${NAME}<\/span><\/a>`));
    assert.doesNotMatch(page, />Etusivu</);
    assert.doesNotMatch(page, /class="breadcrumbs"/);
  });

  it('has no drop-down on a level with one region', () => {
    const page = renderHome('sv', { overview, votes: [], meetings: [meeting], regions: [pirha] }, { kind: 'level', level: 'county' });
    assert.doesNotMatch(page, /<select/);
    assert.doesNotMatch(page, /region-select\.js/);
  });

  it('filters a region page', () => {
    const data = { overview, votes: [], meetings: [meeting, other], regions: [pirha, tampere] };
    const page = renderHome('fi', data, { kind: 'region', region: tampere });
    assert.match(page, /<h1 id="hero-heading">Tampere<\/h1>/);
    // No subtitles and no breadcrumbs.
    assert.doesNotMatch(page, /class="eyebrow"|class="lead"|class="breadcrumbs"/);
    assert.match(page, /<dt>Kokoukset<\/dt><dd>1<\/dd>/);
    assert.match(page, new RegExp(String.raw`<title>Tampere · ${NAME}<\/title>`));
    assert.match(page, /href="\/kokoukset\/m-8\/tampere-aluevaltuusto-2025-11-03\/"/);
    assert.doesNotMatch(page, /href="\/kokoukset\/m-7\//);
    // A council's share box at the end: cite, embed and its record; no CSV without votes.
    assert.match(page, /<div class="page-end-tools">\n<button type="button" class="share-open" hidden data-share-open>/);
    assert.match(page, /<h2 id="share-heading">Jaa valtuusto<\/h2>/);
    assert.match(page, /data-embed-url="https:\/\/xn--nestykset-u2aa.fi\/upota\/alueet\/[\w-]+\/tampere\/"/);
    assert.match(page, /href="https:\/\/xn--nestykset-u2aa.fi\/api\/v1\/regions\/tampere.json"/);
    assert.doesNotMatch(page, /tampere\.csv/);
    assert.match(page, /\/assets\/share\.js/);
    // The language switcher stays on the region.
    assert.match(page, /href="\/sv\/alueet\/[\w-]+\/tampere\/" lang="sv"/);
    // "Report an error" at the end beside the share box, not on top; the city's website under its name.
    assert.match(page, /class="page-end-button report-button" href="\/virheilmoitus\/\?sivu=%2Falueet%2F[\w-]+%2Ftampere%2F"/);
    assert.doesNotMatch(page, /class="report-flag"/);
    assert.match(page, /<h1 id="hero-heading">Tampere<\/h1>\n<p class="homepage"><a href="https:\/\/www\.tampere\.fi\/" target="_blank" rel="external" title="Kotisivu">.*<span>tampere\.fi<\/span><\/a><\/p>/);
  });

  it('links Eduskunta’s website and report form on its level page', () => {
    const page = renderHome('en', { overview, votes: [], meetings: [], regions: [] }, { kind: 'level', level: 'parliament' });
    assert.match(page, /<span>eduskunta\.fi<\/span>/);
    assert.match(page, /href="\/en\/virheilmoitus\/\?sivu=%2Fen%2Feduskunta%2F"/);
  });
});

describe('levels', () => {
  const eduskunta: Region = { slug: 'eduskunta', name_fi: 'Eduskunta', name_sv: 'Riksdagen', kind: 'parliament' };
  const luvn: Region = {
    slug: 'luvn',
    name_fi: 'Länsi-Uudenmaan hyvinvointialue',
    name_sv: 'Västra Nylands välfärdsområde',
    kind: 'county',
  };
  const luvnMeeting: MeetingSummary = { ...meeting, id: 9, uuid: 'm-9', organisation_slug: 'luvn', items: 2, vote_candidates: 0 };
  const eduskuntaMeeting: MeetingSummary = { ...meeting, id: 10, uuid: 'm-10', organisation_slug: 'eduskunta', items: 6, vote_candidates: 3 };
  const data = {
    overview,
    votes: [],
    meetings: [meeting, luvnMeeting, eduskuntaMeeting],
    regions: [eduskunta, luvn, pirha],
  };

  it('maps organisation kinds to levels', () => {
    assert.equal(levelOf('parliament'), 'parliament');
    assert.equal(levelOf('county'), 'county');
    assert.equal(levelOf('municipality'), 'municipality');
    assert.equal(levelOf('joint_authority'), null);
  });

  it('has About, the search, the language menu and the theme toggle, folded behind a menu button on a phone', () => {
    for (const locale of ['fi', 'sv', 'en'] as const) {
      const page = renderLanding(locale);
      const nav = page.slice(page.indexOf('class="main-nav"'), page.indexOf('</nav>', page.indexOf('class="main-nav"')));
      assert.equal(nav.match(/<li>/g)?.length, 1);
      assert.match(nav, new RegExp(`<a href="${aboutPath(locale)}">`));
      assert.match(page, /<details class="lang-menu">/);
      assert.match(page, /id="theme-toggle"/);
      assert.match(page, new RegExp(`<button type="button" class="icon-btn menu-toggle" hidden aria-expanded="false" aria-controls="site-menu" aria-label="${getDictionary(locale).nav.menu}"`));
      const menu = page.slice(page.indexOf('<div class="site-menu" id="site-menu">'), page.indexOf('site-search-open'));
      assert.match(menu, /class="main-nav"[\s\S]*class="lang-menu"[\s\S]*id="theme-toggle"/);
    }
    assert.match(renderAbout('fi', { counties: null, meetings: null, regions: new Set() }), /<a href="\/tietoa\/" aria-current="page">Tietoa<\/a>/);
    // The front page cards lead to the levels.
    const fi = renderLanding('fi');
    assert.match(fi, /href="\/eduskunta\/"/);
    assert.match(fi, /href="\/#hyvinvointialueet"/);
    assert.match(fi, /href="\/#kunnat"/);
    assert.doesNotMatch(fi, /level-card/);
  });

  it('filters a level page and its drop-down to that level', () => {
    const page = renderHome('fi', data, { kind: 'level', level: 'county' });
    assert.match(page, new RegExp(String.raw`<title>Hyvinvointialueet · ${NAME}<\/title>`));
    assert.match(page, /<option value="\/#hyvinvointialueet" selected data-placeholder>Kaikki hyvinvointialueet<\/option>/);
    assert.match(page, /<option value="\/alueet\/[\w-]+\/luvn\/" data-aliases="Västra Nylands välfärdsområde\|LUVN">Länsi-Uudenmaan hyvinvointialue<\/option>/);
    assert.doesNotMatch(page, /<option value="\/eduskunta\/"/);
    // Its drop-down can be typed into.
    assert.match(page, /<script type="module" src="\/assets\/combo-select.js"><\/script>\n<\/head>/);
    assert.doesNotMatch(page, /<optgroup/);
    assert.match(page, /<dt>Kokoukset<\/dt><dd>2<\/dd>/);
    assert.match(page, /href="\/kokoukset\/m-9\//);
    assert.doesNotMatch(page, /href="\/kokoukset\/m-10\//);
    assert.match(page, /href="\/sv\/#hyvinvointialueet" lang="sv"/);
  });

  it('presents parliament votes from open data, without keyword candidates', () => {
    const plenary: VoteSummary = {
      ...vote,
      id: 20,
      meeting_id: 10,
      organisation_slug: 'eduskunta',
      organisation_fi: 'Eduskunta',
      organisation_sv: 'Riksdagen',
      body_fi: 'Täysistunto',
      body_sv: 'Plenum',
      body_kind: 'plenary',
      section_no: '3.2',
      item_title: 'Pääluokka 26 Sisäministeriön hallinnonala',
      question: '26.01.50, mietintö / 5',
      extracted_by: 'source',
      source_quote: null,
    };
    const page = renderHome('fi', { ...data, votes: [plenary] }, { kind: 'level', level: 'parliament' });
    // No exposition under the list.
    assert.doesNotMatch(page, /eduskunnan avoimesta datasta/);
    assert.doesNotMatch(page, /Mahdolliset äänestykset/);
    // The terse question is no longer shown as a subtitle under the item title.
    assert.doesNotMatch(page, /26\.01\.50, mietintö/);
    assert.match(page, /<dt>Kirjatut äänestykset<sup class="recorded-tip">.*?<\/sup><\/dt><dd>1<\/dd>/);
    // A full table: name (no "§ N"), Jaa, Ei, Poissa, Tyhjä, date, context, interest last.
    assert.match(page, /<table class="sortable stack vote-table">/);
    assert.match(page, /<th scope="col" data-type="text">Asia<\/th>\n<th[^>]*>Jaa<\/th><th[^>]*>Ei<\/th><th[^>]*>Poissa<\/th><th[^>]*>Tyhjä<\/th>\n<th[^>]*>Päivämäärä<\/th>\n<th[^>]*>Toimielin<\/th>\n<th scope="col" class="num interest" data-type="number" aria-sort="descending">Kiinnostavuus<sup class="th-help"><a href="\/tietoa\/#ranking" aria-label="Lue lisää kiinnostavuusindeksistä" data-tip="Lue lisää kiinnostavuusindeksistä">\?<\/a><\/sup><\/th>/);
    assert.match(page, /#v20">Pääluokka 26 Sisäministeriön hallinnonala<\/a>/);
    // The winning side in bold; one organisation, so only the body as context.
    assert.match(page, /<td class="num count" data-label="Jaa" data-sort="45"><strong>45<\/strong><\/td><td class="num count" data-label="Ei" data-sort="30">30<\/td>/);
    assert.match(page, /<time datetime="2025-11-03">3\.11\.2025<\/time><\/td>\n<td class="meta">Täysistunto<\/td>/);
    assert.doesNotMatch(page, /vote-org/);
    assert.match(page, /src="\/assets\/table-sort\.js"/);
    // The Eduskunta region page reads the same.
    const region = renderHome('fi', { ...data, votes: [plenary] }, { kind: 'region', region: eduskunta });
    assert.match(region, /#v20">Pääluokka 26/);
  });

  it('lists only the level of a region page', () => {
    const page = renderHome('sv', data, { kind: 'region', region: luvn });
    assert.match(page, /<option value="\/sv\/#hyvinvointialueet" data-placeholder>Alla välfärdsområden<\/option>/);
    assert.match(page, /<option value="\/sv\/alueet\/[\w-]+\/luvn\/" data-aliases="Länsi-Uudenmaan hyvinvointialue\|LUVN" selected>Västra Nylands välfärdsområde<\/option>/);
    assert.doesNotMatch(page, /<option value="\/sv\/eduskunta\/"/);
  });

  it('makes the Hyvinvointialueet page the map and the drop-down, and a county page its map and council', () => {
    const square = (x: number, y: number) => `M${x} ${y}h10v10h-10Z`;
    const map = {
      source: 'test',
      fetched_on: '2026-11-26',
      width: 100,
      height: 100,
      regions: [
        { code: '1', slug: 'luvn', name_fi: 'Länsi-Uudenmaan hyvinvointialue', name_sv: null, anchor: [10, 10] as [number, number], path: square(5, 5) },
        { code: '2', slug: 'pirha', name_fi: 'Pirkanmaan hyvinvointialue', name_sv: null, anchor: [40, 40] as [number, number], path: square(35, 35) },
        { code: '3', slug: 'kainuu', name_fi: 'Kainuun hyvinvointialue', name_sv: null, anchor: [70, 70] as [number, number], path: square(65, 65) },
      ],
    };
    const councils = new Map([['luvn', [{ name: 'Aino Esimerkki', slug: 'aino-esimerkki', party: kokParty, seat: null }]]]);
    const counties = { ...data, counties: { map, councils } };
    const level = renderHome('fi', counties, { kind: 'level', level: 'county' });
    // The counties as buttons, by name, instead of a drop-down.
    assert.doesNotMatch(level, /data-region-select/);
    assert.match(level, /<nav class="region-buttons" aria-label="Valitse hyvinvointialue">/);
    assert.match(level, /<li><a class="region-button" href="\/alueet\/[\w-]+\/luvn\/" data-region="luvn" title="Länsi-Uudenmaan hyvinvointialue">Länsi-Uudenmaan<\/a><\/li>\n<li><a class="region-button" href="\/alueet\/[\w-]+\/pirha\/"/);
    assert.match(level, /src="\/assets\/county-map\.js"/);
    // As the municipal map: each county in its largest party's colour, no council blocks over it.
    assert.match(level, /<a href="\/alueet\/[\w-]+\/luvn\/" data-region="luvn"><path class="county has-page" d="[^"]+" style="fill:#006288"><title>Länsi-Uudenmaan hyvinvointialue: suurin KOK 1\/1<\/title>/);
    assert.match(level, /<path class="county no-data has-page"/);
    assert.match(level, /<ul class="seat-legend" aria-label="Suurin puolue valtuustossa, alueiden määrä">/);
    assert.doesNotMatch(level, /council-frame|<title>Aino Esimerkki/);
    // A county with no page is drawn but not linked.
    assert.doesNotMatch(level, /href="\/kainuu\/"/);
    assert.doesNotMatch(level, /<table|id="votes"|id="meetings"/);
    assert.equal(renderVoteRest('fi', counties, { kind: 'level', level: 'county' }), null);

    const region = renderHome('fi', counties, { kind: 'region', region: luvn });
    assert.match(region, /<option value="\/alueet\/[\w-]+\/luvn\/"[^>]* selected>/);
    assert.match(region, /<path class="county selected has-page"/);
    assert.match(region, /<h2 id="council-heading">Aluevaltuusto <span class="muted count">1<\/span><\/h2>/);
    assert.match(region, /<a href="\/edustajat\/[\w-]+\/aino-esimerkki\/"><circle class="seat"/);
    assert.match(region, /id="meetings"/);
    assert.match(renderHome('fi', counties, { kind: 'region', region: pirha }), /Tämän alueen valtuutettuja ei ole vielä tuotu\./);
    const embed = renderCouncilEmbed('fi', { region: luvn, title: 'Länsi-Uusimaa', seats: counties.counties!.councils.get('luvn') ?? [], parliament: false, votes: [], meetings: 2 });
    assert.match(embed, /<div data-embed-view="seats">[\s\S]*<figure class="seat-figure council-seats">[\s\S]*<div data-embed-view="votes" hidden>/);
    assert.match(embed, /<link rel="canonical" href="https:\/\/xn--nestykset-u2aa.fi\/alueet\/[\w-]+\/luvn\/">/);
    assert.match(embed, /<dt>Kokoukset<\/dt><dd>2<\/dd>/);
  });

  it('shows Eduskunta\'s hall beside its heading, each seat linking to its member', () => {
    const seats = [{ name: 'Aino Esimerkki', slug: 'aino-esimerkki', party: kokParty, seat: 1 }];
    const page = renderHome('fi', { ...data, parliament: seats }, { kind: 'level', level: 'parliament' });
    assert.match(page, /<section class="page-head parliament-head"/);
    assert.match(page, /<a href="\/edustajat\/[\w-]+\/aino-esimerkki\/"><circle class="seat"/);
    assert.match(page, /class="seat-legend"/);
    assert.doesNotMatch(renderHome('fi', data, { kind: 'level', level: 'parliament' }), /hall-figure/);
  });

  it('has no drop-down on a level with only one region', () => {
    const page = renderHome('fi', data, { kind: 'level', level: 'parliament' });
    assert.doesNotMatch(page, /data-region-select/);
    assert.doesNotMatch(page, /region-select\.js/);
  });

  it('shows Kunnat as coming soon, without a drop-down or tables', () => {
    const page = renderHome('fi', data, { kind: 'level', level: 'municipality' });
    assert.match(page, /<h1 id="hero-heading">Kunnat<\/h1>/);
    assert.match(page, /Tämän tason tietoja ei ole vielä kerätty/);
    assert.doesNotMatch(page, /data-region-select/);
    assert.doesNotMatch(page, /<table/);
    assert.doesNotMatch(page, /class="figures"/);
    assert.doesNotMatch(page, /region-select\.js/);
    assert.match(renderHome('en', data, { kind: 'level', level: 'municipality' }), /Data for this level has not been collected yet/);
  });

  it('reserves the level segments so no region slug can take them', () => {
    for (const segment of ['parliament', 'hyvinvointialueet', 'kunnat', 'wellbeing-counties', 'municipalities']) {
      assert.ok(RESERVED_SEGMENTS.includes(segment), segment);
    }
  });
});


describe('representative page', () => {
  const kok: Party = {
    slug: 'kok',
    name_fi: 'Kansallinen Kokoomus',
    name_sv: 'Samlingspartiet',
    name_en: 'National Coalition Party',
    abbreviation_fi: 'KOK',
    abbreviation_sv: 'SAML',
  };
  const sin: Party = { ...kok, slug: 'sin', name_fi: 'Sininen tulevaisuus', name_sv: 'Blå framtid', name_en: 'Blue Reform', abbreviation_fi: 'SIN', abbreviation_sv: 'SIN' };
  // Made up; the shape pipeline/people.py writes for an MP from the roster.
  const aino: Person = {
    id: 7,
    uuid: '6f1c1a52-0000-5000-8000-000000000007',
    slug: 'aino-esimerkki',
    display_name: 'Aino Esimerkki',
    given_names: 'Maria Aino',
    calling_name: 'Aino',
    family_name: 'Esimerkki',
    sort_key: 'esimerkki aino',
    birth_date: '1975-11-03',
    birth_place: 'Tampere',
    home_municipality: 'Tampere',
    profession: 'diplomi-insinööri',
    party: kok,
    source: 'eduskunta',
    names: ['Aino Esimerkki', 'Maria Aino Esimerkki', 'Maria Esimerkki', 'Esimerkki Aino'],
    identifiers: [{ scheme: 'eduskunta', value: '9001' }],
    links: [
      { kind: 'email', url: 'mailto:aino@example.org', label: 'aino@example.org', source: 'eduskunta', checked_on: '2026-11-22' },
      { kind: 'official', url: 'https://www.eduskunta.fi/FI/kansanedustajat/Sivut/9001.aspx', label: 'eduskunta.fi', source: 'eduskunta', checked_on: null },
    ],
    seats: [
      {
        organisation_slug: 'eduskunta', organisation_kind: 'parliament', organisation_fi: 'Eduskunta', organisation_sv: 'Riksdagen',
        body_fi: 'Eduskunta', body_sv: 'Riksdagen', body_kind: null, role: 'member', title: null,
        constituency_fi: 'Pirkanmaan vaalipiiri', constituency_sv: 'Birkalands valkrets', party: kok,
        starts_on: '2019-04-17', ends_on: null, source: 'eduskunta',
      },
      {
        organisation_slug: 'eduskunta', organisation_kind: 'parliament', organisation_fi: 'Eduskunta', organisation_sv: 'Riksdagen',
        body_fi: 'Valtiovarainvaliokunta', body_sv: null, body_kind: null, role: 'vice_chair', title: 'varapuheenjohtaja',
        constituency_fi: null, constituency_sv: null, party: kok, starts_on: '2023-05-05', ends_on: null, source: 'eduskunta',
      },
      {
        organisation_slug: null, organisation_kind: 'government', organisation_fi: 'Valtioneuvosto', organisation_sv: 'Statsrådet',
        body_fi: 'Liikenne- ja viestintäministeri', body_sv: null, body_kind: null, role: 'minister', title: 'Esimerkin hallitus',
        constituency_fi: null, constituency_sv: null, party: kok, starts_on: '2020-01-01', ends_on: '2020-12-31', source: 'eduskunta',
      },
      {
        organisation_slug: 'pirha', organisation_kind: 'county', organisation_fi: 'Pirkanmaan hyvinvointialue', organisation_sv: null,
        body_fi: 'Aluevaltuusto', body_sv: null, body_kind: 'council', role: 'member', title: null,
        constituency_fi: null, constituency_sv: null, party: kok, starts_on: '2025-06-10', ends_on: null, source: 'ballots',
      },
    ],
    parties: [
      { party: kok, group_name: 'Kansallisen kokoomuksen eduskuntaryhmä', group_name_sv: 'Samlingspartiets riksdagsgrupp', group_name_en: 'Parliamentary Group of the National Coalition Party', starts_on: '2017-06-01', ends_on: null, source: 'eduskunta' },
      { party: sin, group_name: 'Sinisten eduskuntaryhmä', group_name_sv: null, group_name_en: null, starts_on: '2015-04-20', ends_on: '2017-05-31', source: 'eduskunta' },
    ],
    ballot_count: 2,
  };
  const councillor: Person = {
    ...aino,
    id: 8,
    uuid: '6f1c1a52-0000-5000-8000-000000000008',
    slug: 'pekka-hakkinen',
    display_name: 'Pekka Häkkinen',
    given_names: 'Pekka',
    calling_name: null,
    family_name: 'Häkkinen',
    sort_key: 'hakkinen pekka',
    birth_date: null,
    birth_place: null,
    home_municipality: null,
    profession: null,
    party: null,
    source: 'ballot',
    names: ['Pekka Häkkinen', 'Häkkinen Pekka'],
    identifiers: [],
    links: [],
    seats: [{ ...aino.seats[3]!, party: null, ends_on: '2025-09-01' }],
    parties: [],
    ballot_count: 0,
  };
  const ballot: PersonBallot = {
    vote_id: 1,
    meeting_id: 5,
    meeting_uuid: 'm-5',
    held_on: '2025-11-03',
    organisation_slug: 'eduskunta',
    body_fi: 'Täysistunto',
    body_sv: 'Plenum',
    body_kind: 'plenary',
    section_no: '4',
    question: 'Talousarvio <2026>',
    yes_means: 'Valiokunnan mietintö',
    no_means: 'Vastalause',
    choice: 'no',
    outcome: 'yes',
    party_majority: 'yes',
    party: 'kok',
    status: 'valid',
    source_url: 'https://example.org/ptk',
    source_page: 3,
  };

  it('shows the portrait, or a placeholder in its frame, and a share box', () => {
    const without = renderPerson('fi', { person: aino, ballots: [] });
    assert.match(without, /<figure class="portrait portrait-none"><svg [^>]*aria-hidden="true">/);
    assert.doesNotMatch(without, /<img src="\/assets\/portraits/);
    const portrait = { src: '/assets/portraits/eduskunta/9001.jpg', width: 400, height: 520, credit: 'Kuva: Eduskunta' };
    const page = renderPerson('fi', { person: aino, ballots: [], portrait });
    assert.match(page, /<figure class="portrait"><img src="\/assets\/portraits\/eduskunta\/9001.jpg" width="400" height="520" alt="Aino Esimerkki" decoding="async"><\/figure>/);
    assert.doesNotMatch(page, /<figcaption>/);
    assert.match(page, /data-share-open/);
    assert.match(page, /value="https:\/\/xn--nestykset-u2aa.fi\/edustajat\/[\w-]+\/aino-esimerkki\/" data-copy-source="link"/);
    // Cite, embed and download beside share; no ballots, no CSV.
    assert.match(page, /<h2 id="share-heading">Jaa edustaja<\/h2>/);
    assert.match(page, /data-open-tab="1"/);
    assert.match(page, new RegExp(String.raw`${NAME}\. \(\d{4}\)\. <i>Aino Esimerkki<\/i> \[Tietokanta\]`));
    assert.match(page, /data-embed-url="https:\/\/xn--nestykset-u2aa.fi\/upota\/edustajat\/[\w-]+\/aino-esimerkki\/"/);
    assert.match(page, /value="card" data-height="\d+" checked> Kortti/);
    assert.match(page, /href="https:\/\/xn--nestykset-u2aa.fi\/api\/v1\/people\/aino-esimerkki.json"/);
    assert.doesNotMatch(page, /aino-esimerkki\.csv/);
  });

  it('embeds a representative: the card, or the card and their latest votes', () => {
    const data = { person: aino, ballots: [ballot], portrait: { src: '/assets/portraits/eduskunta/9001.jpg', width: 400, height: 520, credit: '' } };
    const page = renderPerson('fi', data);
    assert.match(page, /href="https:\/\/xn--nestykset-u2aa.fi\/api\/v1\/people\/aino-esimerkki.csv"/);
    // Rendered on request: only the view asked for, the card by default.
    const card = renderPersonEmbed('fi', data, 'nonsense');
    assert.match(card, /<p class="embed-title"><a href="https:\/\/xn--nestykset-u2aa.fi\/edustajat\/[\w-]+\/aino-esimerkki\/">Aino Esimerkki<\/a><\/p>/);
    assert.match(card, /<img class="embed-portrait" src="\/assets\/portraits\/eduskunta\/9001.jpg" width="48" height="62" alt="">/);
    assert.match(card, /class="ring"/);
    assert.doesNotMatch(card, /embed-votes|data-embed-view/);
    const votes = renderPersonEmbed('fi', data, 'votes');
    assert.match(votes, /<ol class="embed-votes">\n<li><span class="embed-date">[^<]+<\/span><a href="https:\/\/xn--nestykset-u2aa.fi\/kokoukset\/[\w-]+\/[\w-]+\/#v1">§ 4 Talousarvio &lt;2026&gt;<\/a><b class="choice-no">Ei<\/b><\/li>/);
    // A file (a big page): every view, the script picks one.
    assert.match(renderPersonEmbed('fi', data), /<div data-embed-view="card">[\s\S]*<div data-embed-view="votes" hidden>[\s\S]*<script>/);
  });

  it("shows the current party's logo top right, linked to the party, and none without one", () => {
    const page = renderPerson('fi', { person: aino, ballots: [], logo: '/assets/party-logos/kok.svg' });
    assert.match(page, /<div class="hero-side">\n<a class="person-party-logo" href="\/puolueet\/[\w-]+\/kok\/"><img src="\/assets\/party-logos\/kok.svg" alt="Puolueen logo: Kansallinen Kokoomus"><\/a>\n<dl class="contact"/);
    assert.doesNotMatch(renderPerson('fi', { person: aino, ballots: [] }), /person-party-logo/);
  });

  it('keeps a page with a one-word name out of search engines', () => {
    assert.doesNotMatch(renderPerson('fi', { person: aino, ballots: [] }), /noindex/);
    const short = { ...aino, display_name: 'Uusitalo', given_names: null, calling_name: null, family_name: 'Uusitalo' };
    assert.match(renderPerson('fi', { person: short, ballots: [] }), /<meta name="robots" content="noindex">/);
  });

  it('shows the profile: names, party, seats, party history, links and ids', () => {
    const page = renderPerson('fi', { person: aino, ballots: [] });
    assert.match(page, /<h1 id="person-heading">Aino Esimerkki<\/h1>/);
    assert.match(page, /<p><a href="\/puolueet\/[\w-]+\/kok\/">Kansallinen Kokoomus<\/a> \(KOK\)<\/p>/);
    assert.match(page, /<p>Eduskunta, Pirkanmaan vaalipiiri<\/p>/);
    assert.match(page, /<dt>Koko nimi<\/dt><dd>Maria Aino Esimerkki<\/dd>/);
    assert.match(page, /<dt>Sähköposti<\/dt><dd><a href="mailto:aino@example.org">aino@example.org<\/a>/);
    assert.match(page, /<dt>Profiili<\/dt><dd><a href="https:\/\/www.eduskunta.fi\/kansanedustajat-ja-toimielimet\/kansanedustajat\/9001" target="_blank" rel="external">https:\/\/www\.eduskunta\.fi\/kansanedustajat-ja-toimielimet\/kansanedustajat\/9001<\/a>/);
    assert.match(page, /<td><a href="\/eduskunta\/">Eduskunta: Valtiovarainvaliokunta<\/a><\/td>\n<td>Varapuheenjohtaja<\/td>/);
    assert.match(page, /<td>Valtioneuvosto<\/td>\n<td>Liikenne- ja viestintäministeri \(Esimerkin hallitus\)<\/td>/);
    assert.match(page, /<td>Sinisten eduskuntaryhmä<\/td>/);
    assert.match(page, /<td>Kansallisen kokoomuksen eduskuntaryhmä<\/td>/);
    assert.doesNotMatch(page, /Parliamentary Group/);
    assert.match(page, /<dt>Kirjoitettu myös<\/dt><dd>Maria Esimerkki<\/dd>/);
    // The ids sit under the contact details, folded under "Tunnisteet".
    assert.match(page, /<details class="person-ids">\n<summary><svg[\s\S]*?<\/svg>Tunnisteet<\/summary>\n<dl class="contact">\n<div><dt>Eduskunnan henkilönumero<\/dt><dd>9001<\/dd>[\s\S]*<\/dl>\n<\/details>\n<\/div>\n<\/section>/);
    assert.doesNotMatch(page, /<details class="person-ids" open/);
    assert.doesNotMatch(page, /identity-heading/);
    assert.match(page, /<dt>äänestykset\.fi-ID<\/dt><dd class="vahtija-id">6f1c1a52-0000-5000-8000-000000000007<\/dd>/);
    assert.doesNotMatch(page, /<details class="more">/);
    assert.match(page, /ensimmäinen ja viimeinen havaittu äänestys/);
    assert.doesNotMatch(page, /class="mock-note"/);
    assert.doesNotMatch(page, /hero-figures/);
    assert.match(page, /<th scope="col" class="num">Kirjatut äänestykset<sup class="recorded-tip"><a href="\/tietoa\/#coverage" aria-label="[^"]+" title="[^"]+">\?<\/a><\/sup><\/th><th scope="col" class="num">Läsnäolo<\/th>/);
    assert.match(page, /17\.4\.2019–<\/td>\n<td class="num"[^>]*>0<\/td><td class="num"[^>]*><\/td><td class="num"[^>]*><\/td>/);
    assert.match(page, /<h2 id="votes-heading">Kirjatut äänestykset<sup class="recorded-tip">/);
    // No votes: a plain empty table with the note in its middle, no filters and no fold.
    assert.doesNotMatch(page, /data-person-filter/);
    assert.doesNotMatch(page, /<section id="votes"[^]*?data-peek[^]*?<\/section>/);
    assert.match(page, /<table class="stack person-votes votes-empty">\n<thead>[^]*<tr class="empty"><td colspan="6">Äänestyksiä ei ole vielä kerätty\.<\/td><\/tr>/);
    assert.match(page, /href="\/sv\/edustajat\/[\w-]+\/aino-esimerkki\/" lang="sv"/);
  });

  it('marks a profile built from the minutes', () => {
    const page = renderPerson('fi', { person: councillor, ballots: [] });
    assert.match(page, /class="mock-note">Tämä profiili on koottu pöytäkirjoihin/);
    assert.doesNotMatch(page, /Koko nimi/);
  });

  it('names a municipal seat without a comma in Finnish', () => {
    const seat = {
      ...aino.seats[3]!,
      organisation_slug: 'tampere', organisation_kind: 'municipality', organisation_fi: 'Tampere', organisation_sv: 'Tammerfors',
      organisation_genitive_fi: 'Tampereen', body_fi: 'Kaupunginvaltuusto', body_sv: 'Stadsfullmäktige',
    };
    const person = { ...councillor, seats: [seat] };
    const fi = renderPerson('fi', { person, ballots: [] });
    assert.match(fi, /<a href="\/alueet\/[\w-]+\/tampere\/">Tampereen kaupunginvaltuusto<\/a>/);
    assert.doesNotMatch(fi, /Tampere, Kaupunginvaltuusto|Tampere: Kaupunginvaltuusto/);
    assert.match(renderPerson('sv', { person, ballots: [] }), /Tammerfors: Stadsfullmäktige/);
  });

  it('translates the profile', () => {
    const sv = renderPerson('sv', { person: aino, ballots: [] });
    assert.match(sv, /<p><a href="\/sv\/puolueet\/[\w-]+\/kok\/">Samlingspartiet<\/a> \(SAML\)<\/p>/);
    assert.match(sv, /<p>Riksdagen, Birkalands valkrets<\/p>/);
    assert.match(sv, /<td>Vice ordförande<\/td>/);
    assert.match(sv, /<td>Samlingspartiets riksdagsgrupp<\/td>/);
    // Without a Swedish name the Finnish one is shown.
    assert.match(sv, /<td>Sinisten eduskuntaryhmä<\/td>/);
    const en = renderPerson('en', { person: aino, ballots: [] });
    assert.match(en, /<p><a href="\/en\/puolueet\/[\w-]+\/kok\/">National Coalition Party<\/a> \(KOK\)<\/p>/);
    assert.match(en, /No votes have been collected yet\./);
    assert.match(en, /<td>Parliamentary Group of the National Coalition Party<\/td>/);
    assert.match(renderPerson('en', { person: aino, ballots: [ballot] }), /<option value="">Bodies<\/option>/);
  });

  it('lists ballots with the data the filters need, and computes the figures', () => {
    const absent: PersonBallot = { ...ballot, vote_id: 2, choice: 'absent', question: 'Toinen', status: 'needs_review' };
    const page = renderPerson('fi', { person: aino, ballots: [ballot, absent] });
    assert.match(page, /<tr data-body="Täysistunto" data-choice="no" data-against="1" data-text="talousarvio &lt;2026&gt;">/);
    assert.match(page, /<a href="\/kokoukset\/[\w-]+\/[\w-]+\/">§ 4 Talousarvio &lt;2026&gt;<\/a>/);
    assert.match(page, /Toinen<\/a> <span class="muted">\(tarkistettava\)<\/span>/);
    assert.match(page, /data-choice="absent" data-against="0"/);
    assert.match(page, /<td data-label="Ääni"><strong>Ei<\/strong><\/td>/);
    // The Eduskunta seat takes both plenary votes; the committee seat shows nothing, the county seat none recorded.
    assert.match(page, /17\.4\.2019–<\/td>\n<td class="num"[^>]*>2<\/td><td class="num"[^>]*>50 %<\/td><td class="num"[^>]*>0 %<\/td>/);
    assert.match(page, /5\.5\.2023–<\/td>\n<td class="num"[^>]*><\/td><td class="num"[^>]*><\/td><td class="num"[^>]*><\/td>/);
    assert.match(page, /10\.6\.2025–<\/td>\n<td class="num"[^>]*>0<\/td>/);
    assert.doesNotMatch(page, /ei ole vielä kerätty/);
  });

  it('lists everyone in the browser, with the data the filters need', () => {
    const page = renderPeople('fi', [aino, councillor]);
    assert.match(page, /<th scope="col" data-type="number">Läsnäolo<\/th>\n<th scope="col" data-type="number">Puolueen linjassa<\/th>/);
    assert.match(page, /<form class="vote-filters people-filters" role="search"[^>]* hidden data-people-filter>/);
    assert.match(page, /<tr data-search="aino esimerkki maria aino[^"]*esimerkki aino" data-party="kok" data-areas="eduskunta pirha" data-levels="parliament county" data-districts="pirkanmaan vaalipiiri" data-current="1">/);
    assert.match(page, /<a href="\/edustajat\/[\w-]+\/aino-esimerkki\/">Aino Esimerkki<\/a>/);
    assert.match(page, /<abbr title="Kansallinen Kokoomus">KOK<\/abbr>/);
    assert.match(page, /Eduskunta, Pirkanmaan vaalipiiri<br>Pirkanmaan aluevaltuusto/);
    // Folded, so "hakkinen" finds Häkkinen; former members are marked.
    assert.match(page, /<tr data-search="pekka hakkinen[^"]*" data-party="" data-areas="pirha" data-levels="county" data-districts="" data-current="0">/);
    assert.match(page, /<span class="muted">Entinen<\/span>/);
    assert.match(page, /<option value="kok">Kansallinen Kokoomus \(KOK\)<\/option>/);
    assert.match(page, /<optgroup label="Eduskunta">\n<option value="level-parliament" data-group-head>Koko eduskunta<\/option>\n<option value="eduskunta"[^>]*>Eduskunta<\/option>/);
    assert.match(page, /<optgroup label="Hyvinvointialueet">\n<option value="level-county" data-group-head>Kaikki hyvinvointialueet<\/option>\n<option value="pirha"[^>]*>Pirkanmaan hyvinvointialue<\/option>/);
    assert.match(page, /<option value="pirkanmaan vaalipiiri">Pirkanmaan vaalipiiri<\/option>/);
    assert.match(page, /people-filter\.js/);
    assert.match(page, /table-sort\.js/);
    // Folded to its top, with a button that opens the whole list in a card.
    assert.match(page, /<div class="peek" data-peek data-title="Edustajat"[^>]*>\n<form class="vote-filters people-filters"/);
    assert.match(page, /peek\.js/);
  });

  it('orders the party menu by seats in Eduskunta, then by name', () => {
    const ahven: Party = { ...kok, slug: 'ahven', name_fi: 'Ahvenpuolue', name_sv: null, name_en: null, abbreviation_fi: 'AHV', abbreviation_sv: null };
    const local: Person = { ...councillor, id: 8, slug: 'outi-ahven', party: ahven };
    const page = renderPeople('fi', [local, aino]);
    assert.match(page, /<option value="kok">[^\n]*\n<option value="ahven">/);
  });

  it('names county councils briefly and takes a councillor\'s party from the seat', () => {
    const seat = aino.seats[3]!;
    assert.equal(councilName(seat, 'fi'), 'Pirkanmaan aluevaltuusto');
    assert.equal(councilName({ ...seat, organisation_sv: 'Birkalands välfärdsområde' }, 'sv'), 'Birkalands välfärdsområdesfullmäktige');
    assert.equal(councilName(seat, 'en'), 'Pirkanmaa County Council');
    assert.equal(councilName(aino.seats[0]!, 'fi'), null);
    // Elected in 2025: the party is on the council seat only.
    const elected: Person = { ...councillor, id: 9, slug: 'liisa-laine', seats: [{ ...seat, party: kok, ends_on: null }] };
    assert.equal(personParty(elected)?.slug, 'kok');
    const page = renderPeople('fi', [elected]);
    assert.match(page, /data-party="kok"/);
    assert.match(page, /<abbr title="Kansallinen Kokoomus">KOK<\/abbr>/);
  });

  it('says so when no one has been loaded', () => {
    const page = renderPeople('en', []);
    assert.match(page, /No representatives have been loaded yet\./);
    assert.doesNotMatch(page, /data-people-filter/);
    assert.ok(RESERVED_SEGMENTS.includes('person'));
  });

  it('folds names the way the pipeline does', () => {
    assert.equal(foldName('Häkkinen-Ström, Åsa'), 'hakkinen strom asa');
  });

  describe('party pages', () => {
    const sd: Party = { ...kok, slug: 'sd', name_fi: 'Suomen Sosialidemokraattinen Puolue', name_sv: 'Finlands Socialdemokratiska Parti', name_en: 'Social Democratic Party', abbreviation_fi: 'SDP', abbreviation_sv: 'SDP' };
    const eduskuntaVote: VoteSummary = { ...vote, id: 2, meeting_id: 5, organisation_slug: 'eduskunta', organisation_fi: 'Eduskunta', organisation_sv: 'Riksdagen', body_fi: 'Täysistunto', body_sv: 'Plenum', body_kind: 'plenary', held_on: '2025-11-04' };
    const councilVote: VoteSummary = { ...vote, id: 3, agenda_item_id: 2, held_on: '2025-11-03' };
    const votes = [eduskuntaVote, councilVote];
    const raw: VoteBallot[] = [
      { vote_id: 2, name: 'Aino Esimerkki', party: 'kok', choice: 'no', person_id: 7, person_slug: 'aino-esimerkki' },
      { vote_id: 2, name: 'Ville Vaara', party: 'Kok.', choice: 'yes', person_id: null, person_slug: null },
      { vote_id: 2, name: 'Olli Oja', party: 'kok01', choice: 'yes', person_id: null, person_slug: null },
      { vote_id: 2, name: 'Sari Salo', party: 'sd', choice: 'absent', person_id: null, person_slug: null },
      // No party printed: the person's council seat says Kokoomus.
      { vote_id: 3, name: 'Esimerkki Aino', party: null, choice: 'yes', person_id: 7, person_slug: 'aino-esimerkki' },
      { vote_id: 3, name: 'Tuntematon Tiina', party: null, choice: 'no', person_id: null, person_slug: null },
    ];
    const regions: Region[] = [pirha, { slug: 'eduskunta', name_fi: 'Eduskunta', name_sv: 'Riksdagen', kind: 'parliament' }];
    const partyBook = new PartyBook([kok, sd], [aino]);
    const resolved = partyBook.resolve(raw, new Map(votes.map((v) => [v.id, v])));
    const pages = partyPages(partyBook, votes, resolved, [aino], regions);
    const kokPage = pages.find((p) => p.party.slug === 'kok')!;

    it('folds printed parties the way the pipeline does', () => {
      assert.equal(partyKey('Kok.'), 'kok');
      assert.equal(partyKey('kok01'), 'kok');
      assert.equal(partyKey('Gröna '), 'grona');
      assert.equal(partyBook.find('SAML')?.slug, 'kok');
      assert.equal(partyBook.find('SDP')?.slug, 'sd');
      assert.equal(partyBook.find('erk'), null);
    });

    it('takes the party from the ballot, else from the person, and marks dissent', () => {
      assert.deepEqual(resolved.map((b) => b.party_row?.slug ?? null), ['kok', 'kok', 'kok', 'sd', 'kok', null]);
      assert.equal(resolved[0]!.majority, 'yes');
      const page = ballotsSection(resolved.filter((b) => b.vote_id === 2), 'fi', 'Äänestys 1').__html;
      assert.match(page, /<tr class="dissent">\n<td><a href="\/edustajat\/[\w-]+\/aino-esimerkki\/">Aino Esimerkki<\/a><\/td>/);
      assert.match(page, /<td class="against" data-sort="0">poikkeaa<\/td>/);
    });

    it('collects how the party voted and who sits for it', () => {
      assert.deepEqual(kokPage.votes.map((v) => [v.vote.id, v.counts.yes, v.counts.no, v.majority, v.dissent]), [
        [2, 2, 1, 'yes', 1],
        [3, 1, 0, 'yes', 0],
      ]);
      // Eduskunta first: Aino from her seat, the others from the latest vote's ballots.
      assert.deepEqual(kokPage.groups.map((g) => [g.organisation_fi, g.members.map((m) => m.name)]), [
        ['Eduskunta', ['Aino Esimerkki', 'Olli Oja', 'Ville Vaara']],
        ['Pirkanmaan hyvinvointialue', ['Aino Esimerkki']],
      ]);
      // A party with no page data still gets a page, so profile links never break.
      assert.ok(pages.some((p) => p.party.slug === 'sd'));
    });

    it('renders a party page with figures, votes and groups', () => {
      const page = renderParty('fi', kokPage);
      assert.match(page, /<h1 id="party-heading">Kansallinen Kokoomus<\/h1>/);
      assert.match(page, /<dt>Eduskunta<\/dt><dd>\d+<\/dd>/);
    assert.match(page, /<dt>Hyvinvointialueet<\/dt><dd>\d+<\/dd>/);
    assert.match(page, /<dt>Kunnat<\/dt><dd>0<\/dd>/);
      assert.match(page, /<dt>Kirjatut äänestykset<sup class="recorded-tip">.*?<\/sup><\/dt><dd>2<\/dd>/);
      assert.match(page, /<dt>Yhtenäisyys<\/dt><dd>75 %<\/dd>/);
      assert.match(page, /<tr data-body="Täysistunto" data-choice="yes" data-against="1"/);
      assert.match(page, /<a href="\/kokoukset\/[\w-]+\/[\w-]+\/#v2">§ 104 Talousarvio &lt;2026&gt;<\/a>/);
      // Members in one table: name, level, body, votes, attendance, with the party majority.
      assert.equal(page.match(/<table class="sortable party-members">/g)?.length, 1);
      assert.match(page, /<th scope="col" data-type="text">Nimi<\/th>\n<th scope="col" data-type="number">Taso<\/th>\n<th scope="col" data-type="text">Alue<\/th>\n<th scope="col" class="num" data-type="number">Kirjatut äänestykset<sup class="recorded-tip">.*?<\/sup><\/th>\n<th scope="col" class="num" data-type="number">Läsnäolo<\/th>\n<th scope="col" class="num" data-type="number">Puolueen enemmistön kanssa<\/th>/);
      // Descending puts Eduskunta first, then counties, then municipalities.
      assert.match(page, /<td data-sort="3">Eduskunta<\/td>\n<td><a href="\/eduskunta\/">Eduskunta<\/a><\/td>/);
      assert.match(page, /<td data-sort="Oja Olli">Olli Oja<\/td>\n<td data-sort="3">Eduskunta<\/td>/);
      assert.match(page, /<td data-sort="2">Hyvinvointialue<\/td>\n<td><a href="\/alueet\/[\w-]+\/pirha\/">Pirkanmaan hyvinvointialue<\/a><\/td>/);
      assert.match(page, /<td class="num" data-label="[^"]+" data-sort="\d+">\d+<\/td>\n<td class="num" data-label="[^"]+" data-sort="[\d.]+">\d+ %<\/td>/);
      assert.doesNotMatch(page, /id="group-0"/);
      // A content page: breadcrumbs only for search engines, share and report at the end.
      assert.doesNotMatch(page, /<nav class="breadcrumbs"/);
      assert.match(page, /"@type":"BreadcrumbList"/);
      assert.match(page, /<body class="wide">/);
      assert.match(page, /<main id="main" class="content-page">/);
      assert.match(page, /<div class="content-columns">\n<div class="content-main">\n<section id="votes"[\s\S]*<div class="content-side">\n<section id="members"/);
      assert.match(page, /<div class="page-end-tools">\n<button type="button" class="share-open" hidden data-share-open>[\s\S]*<a class="page-end-button report-button" href="\/virheilmoitus\/\?sivu=%2Fpuolueet%2F[\w-]+%2Fkok%2F" rel="nofollow" title="[^"]+">/);
      assert.match(page, /<div class="table-panel">\n<div class="peek"[^>]*>\n<form class="vote-filters"/);
      assert.match(page, /<h2 id="share-heading">Jaa puolue<\/h2>/);
      assert.match(page, /href="https:\/\/xn--nestykset-u2aa.fi\/api\/v1\/parties\/kok.csv"/);
      assert.match(page, /data-embed-url="https:\/\/xn--nestykset-u2aa.fi\/upota\/puolueet\/[\w-]+\/kok\/"/);
      const embed = renderPartyEmbed('fi', kokPage, '/assets/party-logos/kok.svg');
      assert.match(embed, /<meta name="robots" content="noindex">/);
      assert.match(embed, /<link rel="canonical" href="https:\/\/xn--nestykset-u2aa.fi\/puolueet\/[\w-]+\/kok\/">/);
      // Both views in the file, the card shown first; a line of script picks ?v=.
      assert.match(embed, /<div data-embed-view="card">[\s\S]*<div data-embed-view="votes" hidden>[\s\S]*<ol class="embed-votes">/);
      assert.match(embed, /<dt>Yhtenäisyys<\/dt><dd>75 %<\/dd>/);
      const sv = renderParty('sv', kokPage);
      assert.match(sv, /<h1 id="party-heading">Samlingspartiet<\/h1>/);
      assert.match(sv, /<div class="party-ident"><span class="party-chip" style="background-color:#[0-9a-f]{6}">SAML<\/span><p class="homepage">/i);
      assert.match(sv, /<td data-sort="3">Riksdagen<\/td>\n<td><a href="\/sv\/eduskunta\/">Riksdagen<\/a><\/td>/);
    });

    it('lists the parties in sortable tables', () => {
      const page = renderParties('en', pages);
      assert.match(page, /<a href="\/en\/puolueet\/[\w-]+\/kok\/">National Coalition Party<\/a>/);
      // Representatives at each level, not vote tallies: Eduskunta 3, county councils 1, municipalities none.
      assert.match(page, /<th scope="col" class="num" data-type="number">Parliament<\/th>/);
      assert.match(page, /puolueet\/[\w-]+\/kok\/">National Coalition Party<\/a><\/td>\n<td class="num" data-sort="3">3<\/td>\n<td class="num" data-sort="1">1<\/td>\n<td class="num" data-sort="0">0<\/td>/);
      assert.doesNotMatch(page, /Cohesion|>Votes<|seat-figure/);
      assert.match(page, /table-sort\.js/);
      assert.match(renderParties('fi', []), /Puolueita ei ole vielä tuotu\./);
    });

    it('orders lists and menus by kansanedustajat, not by seating', () => {
      const p = (slug: string): Party => ({ slug, name_fi: slug, name_sv: null, name_en: null, abbreviation_fi: null, abbreviation_sv: null });
      const all = ['vas', 'sd', 'kok', 'ps', 'zzz'].map(p);
      assert.deepEqual(orderedParties(all).map((x) => x.slug), ['kok', 'ps', 'sd', 'vas', 'zzz']);
      const mps = new Map([['sd', 50], ['kok', 40], ['ps', 45], ['vas', 11]]);
      assert.deepEqual(orderedParties(all, mps).map((x) => x.slug), ['sd', 'ps', 'kok', 'vas', 'zzz']);
    });

    it('splits the parties into Eduskunta parties, minor parties and independents', () => {
      const tv: Party = { slug: 'tv', name_fi: 'Eduskuntaryhmä Timo Vornanen', name_sv: null, name_en: null, abbreviation_fi: 'TV', abbreviation_sv: null };
      const raw: Party = { slug: 'liike', name_fi: 'liike', name_sv: null, name_en: null, abbreviation_fi: 'LIIKE', abbreviation_sv: null };
      const tvPage = { party: tv, votes: kokPage.votes, groups: [], former: [] };
      const rawPage = { party: raw, votes: kokPage.votes, groups: [], former: [] };
      const sit = { party: INDEPENDENTS_GROUP, votes: [], groups: [], former: [] };
      const all = [...pages, tvPage, rawPage, sit];
      assert.equal(partySection(kokPage), 'parliament');
      assert.equal(partySection(rawPage), 'minor');
      assert.equal(partySection(tvPage), 'independent');
      assert.equal(partySection(sit), 'independent');
      const page = renderParties('fi', all);
      assert.match(page, /<h2 id="parties-parliament">Eduskuntapuolueet<\/h2>[\s\S]*<h2 id="parties-minor">Pienpuolueet<\/h2>[\s\S]*<h2 id="parties-independent">Sitoutumattomat ja paikallislistat<\/h2>/);
      assert.equal(page.match(/<table/g)?.length, 3);
      const independent = page.slice(page.indexOf('id="parties-independent"'));
      assert.match(independent, /Eduskuntaryhmä Timo Vornanen<\/a><\/td>/);
      // Logo and name in columns of their own; no abbreviations.
      assert.match(page, /<td class="party-logo-cell" data-nosort><\/td>\n<th scope="col" data-type="text">Puolue<\/th>/);
      assert.doesNotMatch(page, /<span class="muted">(KOK|TV)<\/span>/);
      assert.doesNotMatch(independent, /Kokoomus/);
      assert.match(page, /puolueet\/[\w-]+\/liike\/">liike<\/a><\/td>/);
      const one = renderParty('fi', tvPage, '/assets/party-logos/tv.svg');
      assert.match(one, /Eduskuntaryhmä, ei puolue\./);
      assert.match(one, /<img class="party-logo" src="\/assets\/party-logos\/tv.svg" alt="Puolueen logo: Eduskuntaryhmä Timo Vornanen">/);
      assert.doesNotMatch(renderParty('fi', kokPage), /party-logo/);
    });

    it('lists people who left the party for another, and shows a person their former parties', () => {
      assert.deepEqual(formerParties(aino).map((f) => [f.party.slug, f.until]), [['sin', '2017-05-31']]);
      // A group span that ended with the term, with nothing after it, is not leaving.
      assert.deepEqual(formerParties({ party: null, parties: [{ ...aino.parties[1]!, party: kok }] }), []);
      assert.deepEqual(kokPage.former, []);
      const sinPage = pages.find((p) => p.party.slug === 'sin')!;
      assert.deepEqual(sinPage.former.map((m) => [m.slug, m.until, m.now?.slug]), [['aino-esimerkki', '2017-05-31', 'kok']]);
      const page = renderParty('fi', sinPage);
      assert.match(page, /<h2 id="former-heading">Entiset jäsenet/);
      assert.match(page, /<td><a href="\/edustajat\/[\w-]+\/aino-esimerkki\/">Aino Esimerkki<\/a><\/td>/);
      assert.match(page, /<a href="\/puolueet\/[\w-]+\/kok\/">Kansallinen Kokoomus<\/a>/);
      assert.doesNotMatch(renderParty('fi', kokPage), /former-heading/);
      const person = renderPerson('en', { person: aino, ballots: [] });
      assert.match(person, /<p class="muted">Formerly: <a href="\/en\/puolueet\/[\w-]+\/sin\/">Blue Reform<\/a> \(/);
    });
  });
});

describe('not found page', () => {
  it('is written where Cloudflare looks for it, per locale', () => {
    assert.equal(notFoundFile('fi'), '404.html');
    assert.equal(notFoundFile('sv'), 'sv/404.html');
    assert.equal(notFoundFile('en'), 'en/404.html');
  });

  it('links back to the locale front page', () => {
    const page = renderNotFound('sv');
    assert.match(page, /<html lang="sv/);
    assert.match(page, /Sidan hittades inte/);
    assert.match(page, /<a class="not-found-button" href="\/sv\/" aria-label="Till startsidan"/);
  });
});

describe('interest', () => {
  const base = { ...vote, counts: { yes: 50, no: 50, blank: 0, absent: 0 } };
  const close: VoteSummary = { ...base, id: 101, agenda_item_id: 101, held_on: '2025-11-03' };
  const lopsided: VoteSummary = { ...base, id: 102, agenda_item_id: 102, held_on: '2025-11-03', counts: { yes: 99, no: 1, blank: 0, absent: 0 } };
  const old: VoteSummary = { ...base, id: 103, agenda_item_id: 103, held_on: '2025-08-05' };
  const repeatA: VoteSummary = { ...base, id: 104, agenda_item_id: 104, held_on: '2025-11-03' };
  const repeatB: VoteSummary = { ...repeatA, id: 105, seq: 2 };
  const all = [close, lopsided, old, repeatA, repeatB];

  it('scores close, new votes above lopsided, old and repeated ones', () => {
    const scores = interestScores(all, []);
    assert.equal(closeness(close), 1);
    assert.ok(Math.abs(closeness(lopsided) - 0.02) < 1e-9);
    // close: 100 × (0.45 × 1 + 0.30 × 1)
    assert.equal(scores.get(101)!.score, 75);
    assert.ok(scores.get(102)!.score < scores.get(101)!.score);
    // 90 days older: the novelty part halves.
    assert.equal(scores.get(103)!.novelty, 0.5);
    // Two votes on one item: novelty ÷ √2.
    assert.ok(Math.abs(scores.get(104)!.novelty - 1 / Math.SQRT2) < 1e-9);
  });

  it('adds members breaking from their party', () => {
    const book = new PartyBook([kokParty], []);
    const ballots = book.resolve(
      [
        { vote_id: 102, name: 'A', party: 'kok', choice: 'yes', person_id: null, person_slug: null },
        { vote_id: 102, name: 'B', party: 'kok', choice: 'yes', person_id: null, person_slug: null },
        { vote_id: 102, name: 'C', party: 'kok', choice: 'no', person_id: null, person_slug: null },
      ],
      new Map(all.map((v) => [v.id, v])),
    );
    const scores = interestScores(all, ballots);
    // A third of those present broke ranks: over the 20 % that counts in full.
    assert.equal(scores.get(102)!.split, 1);
    assert.equal(scores.get(101)!.split, 0);
  });

  it('writes the votes past the page limit to a file the card fetches', () => {
    const many = Array.from({ length: MAX_VOTES + 3 }, (_, i) => ({ ...all[0]!, id: 1000 + i, agenda_item_id: 5000 + i }));
    const data = { overview, votes: many, meetings: [meeting], regions: [pirha], interest: new Map() };
    const page = renderHome('fi', data, { kind: 'region', region: pirha });
    assert.match(page, /data-rest="\/alueet\/[\w-]+\/pirha\/votes-rest\.html" data-total="203"/);
    assert.equal(page.match(/<td class="vote-name"/g)?.length, MAX_VOTES);
    const rest = renderVoteRest('fi', data, { kind: 'region', region: pirha });
    assert.equal(rest?.match(/<tr>/g)?.length, 3);
    assert.equal(renderVoteRest('fi', { ...data, votes: all }, { kind: 'level', level: 'county' }), null);
  });

  it('orders the level page by it, folded shut, and explains it on the About page', () => {
    const scores = interestScores(all, []);
    const page = renderHome('fi', { overview, votes: all, meetings: [meeting], regions: [pirha], interest: scores }, { kind: 'level', level: 'county' });
    const order = [...page.matchAll(/#v(\d+)"/g)].map((m) => Number(m[1]));
    assert.equal(order[0], 101);
    assert.equal(order.at(-1), 102);
    // Each table shows its top and fades out (src/client/peek.ts).
    assert.match(page, /<h2 id="votes-heading">Kirjatut äänestykset<sup class="recorded-tip">.*?<\/sup> <span class="muted count">5<\/span><\/h2>\n<div class="peek" data-peek data-title="Hyvinvointialueet: Kirjatut äänestykset" data-more="Näytä kaikki" data-close="Sulje"[^>]*>/);
    assert.match(page, /<section id="meetings"[^]*<div class="peek" data-peek/);
    assert.match(page, /src="\/assets\/peek\.js"/);
    assert.doesNotMatch(page, /class="breadcrumbs"/);
    const about = renderAbout('fi', { counties: null, meetings: null, regions: new Set() });
    assert.match(about, /<section id="ranking"/);
    assert.match(about, /Kiinnostavuus = 100 × \(0,45 × tiukkuus/);
  });
});

describe('About contents', () => {
  it('puts About in the header', () => {
    assert.match(renderLanding('sv'), /<li><a href="\/sv\/tietoa\/">[^<]+<\/a><\/li>/);
    const about = renderAbout('en', { counties: null, meetings: null, regions: new Set() });
    assert.match(about, /<a href="\/en\/tietoa\/" aria-current="page">About<\/a>/);
  });

  it('has a contents box with the author, data and ranking', () => {
    const page = renderAbout('fi', { counties: null, meetings: null, regions: new Set() });
    const nav = page.slice(page.indexOf('<nav class="toc"'), page.indexOf('</nav>', page.indexOf('<nav class="toc"')));
    assert.deepEqual([...nav.matchAll(/<li><a href="#([a-z-]+)">/g)].map((m) => m[1]), [
      'author',
      'data',
      'data-sources',
      'data-extraction',
      'data-collection',
      'code',
      'ranking',
      'images',
    ]);
    assert.match(page, /<section id="author"/);
    assert.match(page, /luka \[at\] havain \[dot\] org/);
    assert.match(page, /<a href="https:\/\/luka\.ainias\.net" target="_blank" rel="external">äänestykset\.fi:n tekee Luka Ainias\.<\/a>/);
    assert.doesNotMatch(page, /class="breadcrumbs"/);
  });
});
