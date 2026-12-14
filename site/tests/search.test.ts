import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Region, VoteSummary } from '../src/db/index.ts';
import { LOCALES } from '../src/i18n/index.ts';

const party: Party = {
  slug: 'kesk',
  name_fi: 'Suomen Keskusta',
  name_sv: 'Centern i Finland',
  name_en: 'Centre Party',
  abbreviation_fi: 'KESK',
  abbreviation_sv: 'C',
};
import { RESERVED_SEGMENTS, pausedRedirectOf, redirectOf, regionPath, searchEmbedPath, searchPath } from '../src/render/layout.ts';
import { renderSearchPage } from '../src/render/search-page.ts';
import { renderSearchEmbed } from '../src/render/search-embed.ts';
import { SEARCH_PREVIEW_PATHS, searchPageLocale, withSearchTitle } from '../src/search-preview.ts';
import { WORKER_FIRST_PATHS } from '../src/worker-first.ts';
import { siteIndex } from '../src/site-index.ts';
import type { Party, Person } from '../src/db/index.ts';
import { getDictionary } from '../src/i18n/index.ts';
import { renderLanding } from '../src/render/landing.ts';
import { parseQuery } from '../src/client/search-query.ts';
import { isLight, searchBox, searchHref } from '../src/render/search.ts';
import { encodeSplits, partySide, partySplits, searchRecord, searchRecords } from '../src/search.ts';

/** The site's name as the header shows it, escaped for a regular expression. */
const NAME = getDictionary('fi').site.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const vote: VoteSummary = {
  id: 34,
  uuid: null,
  meeting_uuid: 'm-1',
  meeting_id: 12,
  agenda_item_id: 1,
  held_on: '2025-11-03',
  organisation_slug: 'pirha',
  organisation_fi: 'Pirkanmaan hyvinvointialue',
  organisation_sv: 'Birkalands välfärdsområde',
  body_fi: 'Aluevaltuusto',
  body_sv: 'Välfärdsområdesfullmäktige',
  body_kind: 'council',
  section_no: '104',
  item_title: 'Talousarvio 2026',
  seq: 1,
  question: 'Kouluverkon muutosesitys',
  yes_means: 'pohjaehdotus',
  no_means: 'Virtasen ehdotus',
  stated_yes: 45,
  stated_no: 30,
  stated_blank: 2,
  stated_absent: null,
  ballots: 0,
  tally: { yes: 0, no: 0, blank: 0, absent: 0 },
  counts: { yes: 45, no: 30, blank: 2, absent: null },
  outcome: 'yes',
  status: 'valid',
  problems: [],
  extracted_by: 'codex',
  source_quote: null,
  source_url: 'https://example.org/m/1',
  source_page: null,
};

const pirha: Region = { slug: 'pirha', name_fi: 'Pirkanmaan hyvinvointialue', name_sv: 'Birkalands välfärdsområde', kind: 'county' };
const eduskunta: Region = { slug: 'eduskunta', name_fi: 'Eduskunta', name_sv: 'Riksdagen', kind: 'parliament' };

describe('search records', () => {
  it('index the text a reader would search for, and link to the vote', () => {
    const r = searchRecord(vote, pirha);
    assert.equal(r.url, '/kokoukset/m-1/pirha-aluevaltuusto-2025-11-03/#v34');
    assert.equal(r.language, 'fi');
    for (const text of ['Talousarvio 2026', 'Kouluverkon muutosesitys', 'Virtasen ehdotus', 'Aluevaltuusto', 'Pirkanmaan hyvinvointialue', 'Birkalands']) {
      assert.ok(r.content.includes(text), text);
    }
    assert.deepEqual(r.filters, { level: ['county'], year: ['2025'], place: ['pirha'] });
    assert.deepEqual(r.sort, { date: '2025-11-03', title: '§ 104 kouluverkon muutosesitys', yes: '0.6000' });
  });

  it('carry what a result card shows, in every language', () => {
    const { meta } = searchRecord(vote, pirha);
    assert.equal(meta.title, '§ 104 Kouluverkon muutosesitys');
    // A council vote leads with its question; the item title says what the matter was.
    assert.equal(meta.detail, 'Talousarvio 2026');
    assert.equal(meta.date, '2025-11-03');
    assert.equal(meta.place_fi, 'Aluevaltuusto, Pirkanmaan hyvinvointialue');
    assert.equal(meta.place_sv, 'Välfärdsområdesfullmäktige, Birkalands välfärdsområde');
    assert.equal(meta.place_en, 'Regional council, Pirkanmaan hyvinvointialue');
    // With the organisation's genitive, the Finnish place reads as one name.
    const named = searchRecord({ ...vote, organisation_genitive_fi: 'Pirkanmaan' }, pirha).meta;
    assert.equal(named.place_fi, 'Pirkanmaan aluevaltuusto');
    assert.equal(named.place_sv, 'Välfärdsområdesfullmäktige, Birkalands välfärdsområde');
    // ...and is found by it, as by the old form.
    const found = searchRecord({ ...vote, organisation_genitive_fi: 'Pirkanmaan' }, pirha).content;
    assert.ok(found.includes('Pirkanmaan aluevaltuusto'));
    assert.ok(found.includes('Aluevaltuusto') && found.includes('Pirkanmaan hyvinvointialue'));
    assert.equal(meta.yes, '45');
    assert.equal(meta.no, '30');
    assert.equal(meta.outcome, 'yes');
    assert.equal(meta.review, undefined);
    for (const value of Object.values(meta)) assert.equal(typeof value, 'string');
  });

  it("lead with the item title for Eduskunta, and tell its votes apart by question", () => {
    const plenary: VoteSummary = {
      ...vote,
      organisation_slug: 'eduskunta',
      extracted_by: 'source',
      item_title: 'Hallituksen esitys koulumatkatuesta',
      question: 'Ehdotus 2',
      counts: { yes: null, no: null, blank: null, absent: null },
      outcome: null,
      status: 'needs_review',
    };
    const r = searchRecord(plenary, eduskunta);
    assert.equal(r.meta.title, '§ 104 Hallituksen esitys koulumatkatuesta');
    assert.equal(r.meta.detail, 'Ehdotus 2');
    assert.equal(r.meta.yes, undefined);
    assert.equal(r.meta.review, '1');
    assert.deepEqual(r.filters, { level: ['parliament'], year: ['2025'], place: ['eduskunta'] });
    assert.equal(r.sort.yes, undefined);
  });

  it('come one per vote, with each vote’s own region', () => {
    const records = searchRecords([vote, { ...vote, id: 35, organisation_slug: 'eduskunta' }], [pirha, eduskunta]);
    assert.deepEqual(records.map((r) => r.filters.level), [['county'], ['parliament']]);
  });
});

describe('party splits', () => {
  const ballot = (slug: string | null, choice: string) => ({ choice, party_row: slug ? { slug } : null });
  const ballots = [
    ...Array.from({ length: 8 }, () => ballot('kesk', 'no')),
    ...Array.from({ length: 2 }, () => ballot('kesk', 'yes')),
    ballot('kesk', 'absent'),
    ...Array.from({ length: 5 }, () => ballot('kok', 'yes')),
    ballot('kok', 'blank'),
    ballot(null, 'yes'),
  ];

  it('count each party’s ballots, largest party first, leaving out ballots with no party', () => {
    assert.deepEqual(partySplits(ballots), [
      { slug: 'kesk', yes: 2, no: 8, blank: 0, absent: 1 },
      { slug: 'kok', yes: 5, no: 0, blank: 1, absent: 0 },
    ]);
    assert.equal(encodeSplits(partySplits(ballots)), 'kesk:2:8:0:1;kok:5:0:1:0');
  });

  it('call a party split when a fifth of its yes and no votes went the other way', () => {
    assert.deepEqual(partySide({ yes: 2, no: 8 }), { side: 'no', split: true });
    assert.deepEqual(partySide({ yes: 1, no: 9 }), { side: 'no', split: false });
    assert.deepEqual(partySide({ yes: 5, no: 0 }), { side: 'yes', split: false });
    assert.equal(partySide({ yes: 0, no: 0 }), null);
  });

  it('become filters and sort keys on the vote’s record', () => {
    const r = searchRecord(vote, pirha, partySplits(ballots));
    assert.deepEqual(r.filters.party, ['kesk', 'kesk=no', 'kesk=split', 'kok', 'kok=yes']);
    assert.equal(r.sort.p_kesk, '0.2000');
    assert.equal(r.sort.p_kok, '1.0000');
    assert.equal(r.meta.parties, 'kesk:2:8:0:1;kok:5:0:1:0');
    const records = searchRecords([vote], [pirha], new Map([[vote.id, partySplits(ballots)]]));
    assert.deepEqual(records[0]!.filters.party, r.filters.party);
  });
});

describe('search queries', () => {
  const ctx = {
    parties: new Map([
      ['kesk', 'kesk'],
      ['keskusta', 'kesk'],
      ['centern', 'kesk'],
    ]),
    places: new Map([['pirha', 'pirha']]),
    years: ['2023', '2024', '2025', '2026'],
  };

  it('read a party by any of its names, and a trailing * as a prefix', () => {
    assert.deepEqual(parseQuery('puolue:keskusta AND eutanasi*', ctx), {
      searches: ['eutanasi'],
      not: [],
      filters: { all: [{ party: 'kesk' }] },
      party: 'kesk',
    });
    assert.deepEqual(parseQuery('parti:centern', ctx).filters, { all: [{ party: 'kesk' }] });
  });

  it('run one search per OR alternative and take away the NOT words', () => {
    const q = parseQuery('eutanasia OR saattohoito NOT lisätalousarvio', ctx);
    assert.deepEqual(q.searches, ['eutanasia', 'saattohoito']);
    assert.deepEqual(q.not, ['lisätalousarvio']);
    assert.deepEqual(parseQuery('taso:eduskunta -sote', ctx).not, ['sote']);
  });

  it('keep phrases and the Finnish word "ei" as words', () => {
    assert.deepEqual(parseQuery('"hyvän kuoleman"', ctx).searches, ['"hyvän kuoleman"']);
    assert.deepEqual(parseQuery('ei kiitos', ctx).not, []);
  });

  it('turn sides and years into filters, and search by filters alone', () => {
    assert.deepEqual(parseQuery('puolue:kesk=ei vuosi:2024..2025', ctx), {
      searches: [null],
      not: [],
      filters: { all: [{ party: 'kesk=no' }, { year: { any: ['2024', '2025'] } }] },
      party: 'kesk',
    });
    assert.deepEqual(parseQuery('jälkeen:2025', ctx).filters, { all: [{ year: { any: ['2026'] } }] });
    assert.deepEqual(parseQuery('ennen:2023', ctx).filters, { all: [{ year: { any: ['none'] } }] });
    assert.deepEqual(parseQuery('puolue:kesk=hajaantui', ctx).filters, { all: [{ party: 'kesk=split' }] });
  });
});

describe('search box on the front page', () => {
  for (const locale of LOCALES) {
    it(`is the bar and its card, with the script and its strings (${locale})`, () => {
      const page = renderLanding(locale, { parties: [], regions: [pirha], years: ['2025'] });
      // The mascot asks the page's question in a speech bubble.
      assert.match(page, /<h1 id="hero-heading" class="home-bubble">/);
      assert.match(page, /<form class="search-bar" role="search"[^>]*data-search-bar data-examples="[^"]+">/);
      assert.match(page, /<dialog class="search-card"[^>]*data-search-card>/);
      assert.match(page, /<input class="search-query" type="search" name="q"/);
      // The card's box is a form to the search page, where Enter goes on a phone.
      const searchPage = locale === 'fi' ? '/haku/' : `/${locale}/haku/`;
      assert.match(page, new RegExp(`<form class="search-row" role="search" action="${searchPage}" method="get" data-search-form>\n<input class="search-query"`));
      // The helper bar: field, term, operator.
      assert.match(page, /<form class="search-row search-builder" data-search-builder>\n<select name="field"[^]*<input type="text" name="term"[^]*<select name="op"/);
      for (const key of ['title', 'party', 'yes', 'date']) assert.match(page, new RegExp(`data-sort-key="${key}"`));
      assert.match(page, /<button type="button" class="search-dice"[^>]*data-search-dice>/);
      assert.match(page, /<script type="module" src="\/assets\/search.js">/);
      const json = page.match(/<script type="application\/json" id="search-strings">(.*?)<\/script>/s);
      assert.ok(json);
      const strings = JSON.parse(json[1]!);
      assert.equal(strings.locale, locale);
      assert.equal(strings.bundle, '/pagefind/');
      assert.equal(strings.prefix, locale === 'fi' ? '/' : `/${locale}/`);
      assert.deepEqual(strings.places.map((p: { slug: string }) => p.slug), ['pirha']);
      assert.deepEqual(strings.years, ['2025']);
    });
  }

  it('has no example in the bar or under it', () => {
    const page = renderLanding('fi');
    assert.doesNotMatch(page, /esimerkiksi/i);
    assert.doesNotMatch(page, /placeholder="[^"]*(alijäämä|ukraina)/);
  });

  it('links a search to the front page of the same language', () => {
    assert.equal(searchHref('fi', 'alijäämä'), '/?q=alij%C3%A4%C3%A4m%C3%A4');
    assert.equal(searchHref('sv', 'ukraina'), '/sv/?q=ukraina');
  });

  it('writes dark text on light party colours', () => {
    assert.equal(isLight('#ffdd00'), true);
    assert.equal(isLight('#006288'), false);
  });

  it('stays a card on the front page; the search page is /haku/', () => {
    assert.ok(searchBox('fi').__html.includes('data-search-card'));
    assert.ok(RESERVED_SEGMENTS.includes('pagefind'));
    assert.ok(RESERVED_SEGMENTS.includes('haku'));
    assert.equal(redirectOf('/search/'), '/haku/');
    assert.equal(redirectOf('/en/search'), '/en/haku/');
  });
});

describe('search page', () => {
  for (const locale of LOCALES) {
    it(`has the box, the filters, the corner buttons and the results (${locale})`, () => {
      const page = renderSearchPage(locale, { parties: [party], regions: [pirha, { slug: 'luvn', name_fi: 'Länsi-Uudenmaan hyvinvointialue', name_sv: 'Västra Nylands välfärdsområde', kind: 'county' }], years: ['2024', '2025'] });
      const t = getDictionary(locale);
      assert.match(page, /<form class="search-page-form" id="search-form" role="search" action="[^"]*haku\/" method="get">/);
      // The filters' default choices are the ghost text of their drop-downs (src/client/combo-select.ts).
      for (const name of ['party', 'side', 'level', 'place', 'from', 'to']) {
        assert.match(page, new RegExp(`<select name="${name}" form="search-form" aria-label="[^"]+">\n<option value="">`));
      }
      assert.ok(page.includes(`<option value="">${t.searchPage.allParties}</option>`));
      assert.match(page, /<option value="kesk" data-aliases="[^"]+">(KESK|C)<\/option>/);
      assert.match(page, /<div class="search-party">\n<select name="party"[\s\S]*?<div class="search-side" data-search-side>/);
      assert.match(page, /<optgroup label="[^"]+">\n<option value="pirha"[^>]*>/);
      assert.match(page, /<option value="luvn" data-aliases="[^"]*LUVN[^"]*">/);
      // Newest year first.
      assert.match(page, /<option>2025<\/option>\n<option>2024<\/option>/);
      // Share and report in the top right corner, before the results.
      assert.ok(page.indexOf('data-share-open') < page.indexOf('data-search-page'));
      assert.match(page, /data-share-box[^>]*data-live-url="https:\/\/[^"]*haku\/"/);
      assert.match(page, /class="icon-btn report-icon" href="[^"]*\/virheilmoitus\/"/);
      assert.match(page, /data-search-rows/);
      assert.match(page, /<script type="module" src="\/assets\/search-page.js">/);
      assert.match(page, /<script type="application\/json" id="search-strings">/);
    });
  }

  it('shares, cites, embeds and downloads the search', () => {
    const page = renderSearchPage('fi', {});
    for (const tab of ['Jaa', 'Viittaa', 'Upota', 'Lataa']) assert.match(page, new RegExp(`role="tab"[^>]*>${tab}</button>`));
    assert.match(page, /<h2 id="share-heading">Jaa haku<\/h2>/);
    assert.match(page, /data-live-of="Hakutulokset: \{q\}" data-live-none="Hakutulokset"/);
    // The link's preview picture, from the site itself.
    assert.match(page, /<a class="share-preview"[^>]*><img src="\/assets\/og\/levels.png"/);
    // Citations name the search and follow it; the files are named for it.
    assert.match(page, new RegExp(String.raw`${NAME}\. \(<span data-today-year="\d{4}">\d{4}<\/span>\)\. <i><span data-live-name>Hakutulokset<\/span><\/i> \[Tietokantahaku\]`));
    assert.match(page, /download="vahti-search.bib" data-cite-file="5"/);
    // One embed view, the search's results.
    assert.match(page, /data-embed-url="https:\/\/[^"]*\/upota\/haku\/"[^>]*data-embed-height="480"/);
    assert.ok(!page.includes('name="embed-view"'));
    assert.match(page, /<button type="button" class="button" data-download="csv">CSV<\/button><button type="button" class="button" data-download="json">JSON<\/button>/);
    assert.match(page, /data-search-page data-csv-header="päivämäärä,asia,/);
  });

  for (const locale of LOCALES) {
    it(`has an embed page that runs the search in its address (${locale})`, () => {
      const page = renderSearchEmbed(locale, { parties: [party] });
      assert.match(page, /<meta name="robots" content="noindex">/);
      assert.match(page, new RegExp(`<link rel="canonical" href="${searchPath(locale)}">`));
      assert.match(page, /<base target="_blank">/);
      assert.match(page, /<script type="module" src="\/assets\/search-embed.js">/);
      assert.match(page, /data-search-embed/);
      assert.match(page, /data-search-rows/);
      assert.match(page, /id="search-strings"/);
      assert.equal(searchEmbedPath(locale, 'sote'), `${locale === 'fi' ? '/' : `/${locale}/`}upota/haku/?q=sote`);
    });
  }

  it('names a shared search in its link preview', () => {
    const page = renderSearchPage('fi', {});
    const named = withSearchTitle(page, 'fi', 'sote "uudistus"', 'https://xn--nestykset-u2aa.fi/haku/?q=sote');
    assert.match(named, new RegExp(String.raw`<title>Hakutulokset: sote &quot;uudistus&quot; · ${NAME}<\/title>`));
    assert.match(named, new RegExp(String.raw`<meta property="og:title" content="Hakutulokset: sote &quot;uudistus&quot; · ${NAME}">`));
    assert.match(named, new RegExp(String.raw`<meta name="twitter:title" content="Hakutulokset: sote &quot;uudistus&quot; · ${NAME}">`));
    assert.match(named, /<meta property="og:url" content="https:\/\/xn--nestykset-u2aa.fi\/haku\/\?q=sote">/);
    assert.equal(withSearchTitle(page, 'fi', '  ', 'x'), page);
    assert.equal(searchPageLocale('/sv/haku/'), 'sv');
    assert.equal(searchPageLocale('/haku/x'), null);
    // The Worker runs first for the search page (wrangler.jsonc, src/worker-first.ts).
    for (const p of SEARCH_PREVIEW_PATHS) assert.ok(WORKER_FIRST_PATHS.includes(p), p);
  });

  it('is not sent to Finnish in a language without data pages', () => {
    assert.equal(pausedRedirectOf('/sv/haku/'), null);
    assert.equal(pausedRedirectOf('/en/haku/'), null);
    assert.equal(searchPath('sv', 'sote ja'), '/sv/haku/?q=sote%20ja');
  });
});

describe('header search', () => {
  it('is a magnifying glass on every page, linked to the search page', () => {
    for (const locale of LOCALES) {
      const page = renderLanding(locale);
      assert.match(page, new RegExp(`<a class="icon-btn site-search-open" href="${searchPath(locale).replace(/\//g, '\\/')}"[^>]*data-site-search="\\/assets\\/site-index\\/${locale}\\.json"`));
      assert.match(page, /data-all-votes="[^"]*\{q\}[^"]*"/);
      assert.match(page, /<script type="module" src="\/assets\/site-search.js">/);
    }
  });

  it('lists pages, regions, parties and people, people by uuid and slug', () => {
    const person = {
      slug: 'aino-esimerkki',
      uuid: 'u-1',
      display_name: 'Aino Esimerkki',
      names: ['Aino Esimerkki', 'Aino Maria Esimerkki'],
      party,
      seats: [],
    } as unknown as Person;
    const index = siteIndex('sv', { regions: [pirha], parties: [party], people: [person] });
    assert.equal(index.people, '/edustajat/');
    const kinds = index.entries.map((e) => e[0]);
    assert.deepEqual([...new Set(kinds)], ['p', 'r', 'y', 'h']);
    const region = index.entries.find((e) => e[0] === 'r')!;
    assert.equal(region[2], regionPath('sv', 'pirha'));
    assert.match(region[2], /^\/alueet\/[0-9a-f-]{36}\/pirha\/$/);
    const p = index.entries.find((e) => e[0] === 'y')!;
    assert.equal(p[1], 'Centern i Finland');
    assert.equal(p[3], 'C');
    assert.match(p[4], /keskusta/);
    const h = index.entries.find((e) => e[0] === 'h')!;
    assert.deepEqual(h.slice(0, 4), ['h', 'Aino Esimerkki', 'u-1/aino-esimerkki', 'C']);
    assert.equal(h[4], 'aino maria esimerkki');
    assert.ok(index.entries.some((e) => e[0] === 'p' && e[2] === '/sv/haku/'));
  });

  it('find a region by its authorities\' names', () => {
    const named = { ...pirha, genitive_fi: 'Pirkanmaan' };
    const index = siteIndex('fi', { regions: [named], parties: [], people: [], bodies: new Map([['pirha', ['Aluevaltuusto']]]) });
    const region = index.entries.find((e) => e[0] === 'r')!;
    assert.match(region[4], /(^| )pirkanmaan aluevaltuusto( |$)/);
  });
});
