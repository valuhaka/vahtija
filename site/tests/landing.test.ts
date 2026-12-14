import assert from 'node:assert/strict';
import { hasData } from '../src/i18n/index.ts';
import { html } from '../src/render/html.ts';
import { layout, peoplePath } from '../src/render/layout.ts';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, it } from 'node:test';
import { renderAbout, sourceKey } from '../src/render/about.ts';
import { renderLanding } from '../src/render/landing.ts';
import { RESERVED_SEGMENTS, SITE_ORIGIN } from '../src/render/layout.ts';
import { SITE_HOST, parseSite } from '../src/origin.ts';
import { loadCountySources, parseCountySources } from '../src/sources.ts';
import { VERSION, parseVersion } from '../src/version.ts';

const REPO = new URL('../..', import.meta.url).pathname;

describe('front page', () => {
  it('is the search bar, then text links to the levels, parties, people and data', () => {
    const page = renderLanding('fi');
    const links = page.match(/<p class="home-links">([^]*?)<\/p>/)?.[1] ?? '';
    const hrefs = [...links.matchAll(/<a href="([^"]+)">/g)].map((m) => m[1]);
    assert.deepEqual(hrefs, ['/eduskunta/', '/#hyvinvointialueet', '/#kunnat', '/puolueet/', '/edustajat/', '/tietoa/#open-data']);
    assert.ok(page.indexOf('data-search-bar') < page.indexOf('class="home-links"'));
    assert.match(renderLanding('sv'), /href="\/sv\/tietoa\/#open-data">Ladda ner data</);
    assert.match(renderLanding('en'), /href="\/en\/tietoa\/#open-data">Get the data</);
    // The results' table is there, empty, for src/client/search.ts to fill.
    assert.match(page, /<tbody data-search-rows><\/tbody>/);
    assert.doesNotMatch(page, /landing-card|<td/);
  });

  it('with the level data, has a switch between the levels under the fold, and the other links apart', () => {
    const kok = { id: 1, slug: 'kok', name_fi: 'Kokoomus', name_sv: null, name_en: null, abbreviation_fi: 'KOK', abbreviation_sv: null } as never;
    const seats = [{ name: 'Matti Meikäläinen', slug: 'matti-meikalainen', party: kok, seat: 1 }];
    const page = renderLanding('fi', { home: { overview: null, votes: [], meetings: [], regions: [], parliament: seats } });
    assert.match(page, /<section class="explorer" data-explorer>/);
    assert.match(page, /<div class="explorer-tabs" role="tablist" aria-label="Tasot">\n<button type="button" role="tab" id="tab-eduskunta" aria-selected="true" data-tab="eduskunta">/);
    assert.match(page, /<a class="explorer-go" href="\/eduskunta\/">Eduskunta<svg/);
    const links = page.match(/<nav class="explorer-links">([^]*?)<\/nav>/)?.[1] ?? '';
    assert.deepEqual([...links.matchAll(/<a href="([^"]+)">/g)].map((m) => m[1]), ['/puolueet/', '/edustajat/', '/tietoa/#open-data']);
    // The parties' balls in the site's left-to-right order (src/party-colours.ts PARTY_ORDER).
    assert.match(links, /<span class="party-balls" aria-hidden="true"><i style="background:#f00a64"><\/i><i style="background:#e11931"><\/i>/);
    assert.doesNotMatch(page, /class="home-links"/);
    assert.match(page, /<script type="module" src="\/assets\/landing.js">/);
  });

  it('links within its language, or to the Finnish data pages while it has none', () => {
    const page = renderLanding('sv');
    assert.match(page, hasData('sv') ? /href="\/sv\/puolueet\/"/ : /href="\/puolueet\/"/);
    assert.match(page, /Riksdagen/);
  });

  it('says on a front page without data pages that the data is in Finnish', (t) => {
    if (hasData('en')) return t.skip('English has data pages (DATA_LOCALES)');
    const page = renderLanding('en');
    assert.match(page, /<div class="lang-banner" lang="en"><div class="container"><p>The voting data is not yet translated/);
    assert.doesNotMatch(renderLanding('fi'), /class="lang-banner"/);
  });
});

describe('language menu', () => {
  it('greys out a language that has no data pages on a data page, and links it elsewhere', (t) => {
    if (hasData('sv')) return t.skip('Swedish has data pages (DATA_LOCALES)');
    const data = layout({ locale: 'fi', title: 'Edustajat', body: html``, pathFor: peoplePath });
    assert.match(data, /<summary class="icon-btn" aria-label="Kieli"/);
    assert.match(data, /<a href="\/edustajat\/" lang="fi" hreflang="fi" aria-current="page"><span class="lang-code" aria-hidden="true">FI<\/span>/);
    assert.match(data, /<span class="lang-off" lang="sv" aria-disabled="true">[^\n]*<span class="lang-note">Uppgifterna är ännu inte översatta<\/span>/);
    assert.doesNotMatch(data, /hreflang="sv"/);
    assert.match(data, /<div class="lang-banner" lang="en" data-lang-note="en" data-lang-pages=" tietoa haku virheilmoitus" hidden>/);
    const front = renderLanding('fi');
    assert.match(front, /<a href="\/sv\/" lang="sv" hreflang="sv">[^\n]*<span class="lang-note">Uppgifterna/);
    assert.doesNotMatch(front, /lang-off|data-lang-note/);
  });
});

describe('footer', () => {
  it('links to the About page and the repository in every language', () => {
    assert.match(renderLanding('fi'), /<p>Käytämme avointa dataa\. <a href="\/tietoa\/">Lue lisää\.<\/a><\/p>/);
    assert.match(renderLanding('sv'), /<p>Vi använder öppna data\. <a href="\/sv\/tietoa\/">Läs mer\.<\/a><\/p>/);
    const en = renderLanding('en');
    assert.match(en, /<p>We use open data\. <a href="\/en\/tietoa\/">Read more\.<\/a><\/p>/);
    assert.match(en, /<a class="repo-link" href="https:\/\/github\.com\/valuhaka\/vahti"[^>]*>valuhaka\/vahti <svg class="github-mark"/);
  });
});

describe('sources', () => {
  const yaml = `sources:
  # a comment
  - id: a-aluevaltuusto
    org: a
    org_name_fi: A:n hyvinvointialue
    org_name_sv: A välfärdsområde
    org_kind: county
    platform: cloudnc
    base_url: https://a.cloudnc.fi/
    body_path: /fi-FI/Toimielimet/Aluevaltuusto
    since: 2025-06-01
  - id: b-aluevaltuusto
    org: b
    org_name_fi: B:n hyvinvointialue
    org_kind: county
    platform: tweb
    base_url: https://b.tweb.fi:8443
    since: 2025-06-01
    enabled: false
    note: robots.txt on b.tweb.fi disallows every crawler
  - id: c-aluevaltuusto
    org: c
    org_name_fi: C:n hyvinvointialue
    org_kind: county
    platform: mfiles
    base_url: https://mfiles.c.fi
    enabled: false
    note: M-Files has no adapter yet
  - id: eduskunta-taysistunto
    org: eduskunta
    org_name_fi: Eduskunta
    org_kind: parliament
    platform: eduskunta
    base_url: https://avoindata.eduskunta.fi
`;

  it('keeps the counties in file order with their status', () => {
    const rows = parseCountySources(yaml, (p) => p !== 'mfiles');
    assert.deepEqual(
      rows.map((r) => [r.org, r.status, r.url, r.since]),
      [
        ['a', 'collected', 'https://a.cloudnc.fi/fi-FI/Toimielimet/Aluevaltuusto', '2025-06-01'],
        ['b', 'robots', 'https://b.tweb.fi:8443', '2025-06-01'],
        ['c', 'unsupported', 'https://mfiles.c.fi', null],
      ],
    );
  });

  it('reads all 21 counties, council and board, from the repository', () => {
    const rows = loadCountySources(REPO);
    assert.ok(rows);
    assert.equal(rows.length, 42);
    assert.equal(new Set(rows.map((r) => r.org)).size, 21);
    assert.deepEqual([...new Set(rows.map((r) => r.body_fi))].sort(), ['Aluehallitus', 'Aluevaltuusto']);
    assert.ok(readFileSync(`${REPO}pipeline/config/sources.yaml`, 'utf8').includes(rows[0]!.id));
  });

  it('tabulates them on the About page', () => {
    const board = `  - id: a-aluehallitus
    org: a
    org_name_fi: A:n hyvinvointialue
    org_kind: county
    platform: cloudnc
    base_url: https://a.cloudnc.fi/
    body_name_fi: Aluehallitus
    body_name_sv: Välfärdsområdesstyrelsen
    body_path: /fi-FI/Toimielimet/Aluehallitus
`;
    const counties = parseCountySources(yaml.replace('  - id: b-aluevaltuusto', `${board}  - id: b-aluevaltuusto`), (p) => p !== 'mfiles');
    const meetings = new Map([
      [sourceKey('a', 'Aluevaltuusto'), 7],
      [sourceKey('a', 'Aluehallitus'), 23],
    ]);
    const page = renderAbout('fi', { counties, meetings, regions: new Set(['a']) });
    assert.match(page, /<td><a href="\/alueet\/[\w-]+\/a\/">A:n hyvinvointialue<\/a><\/td>\n<td>Aluevaltuusto<\/td>/);
    assert.match(page, /<td><a href="\/alueet\/[\w-]+\/a\/">A:n hyvinvointialue<\/a><\/td>\n<td>Aluehallitus<\/td>/);
    assert.match(page, /<td class="num" data-sort="23">23<\/td>/);
    assert.match(renderAbout('en', { counties, meetings, regions: new Set(['a']) }), /<td>Regional board<\/td>/);
    assert.match(page, /<a href="https:\/\/b\.tweb\.fi:8443" target="_blank" rel="external">b\.tweb\.fi:8443<\/a>/);
    assert.match(page, /<td class="num" data-sort="7">7<\/td>/);
    assert.match(page, /Sivusto kieltää haun \(robots\.txt\)/);
    assert.match(page, /Järjestelmää ei vielä tueta/);
    assert.match(renderAbout('sv', { counties, meetings: null, regions: new Set() }), /A välfärdsområde/);
  });

  it('builds without the table when the file is missing', () => {
    const page = renderAbout('en', { counties: null, meetings: null, regions: new Set() });
    assert.doesNotMatch(page, /<table class="sortable/);
    assert.match(page, /About äänestykset.fi/);
    assert.match(page, /<section id="images"[\s\S]*<td>Portraits of MPs<\/td><td>Parliament of Finland, eduskunta.fi<\/td>/);
  });

  it('reserves the about segment', () => {
    assert.ok(RESERVED_SEGMENTS.includes('about'));
  });
});

describe('version', () => {
  it('is read from pyproject.toml and shown in the footer', () => {
    const pyproject = readFileSync(new URL('../../pyproject.toml', import.meta.url), 'utf8');
    assert.equal(VERSION, parseVersion(pyproject));
    assert.match(VERSION, /^\d+\.\d+\.\d+/);
    for (const locale of ['fi', 'sv', 'en'] as const) {
      assert.ok(renderLanding(locale).includes(`<a class="site-version" href="https://github.com/valuhaka/vahti/releases/tag/v${VERSION}" target="_blank" rel="external"`), locale);
      assert.ok(renderLanding(locale).includes(`>v${VERSION}</a>`), locale);
    }
  });

  it('takes the [project] version, not another table’s', () => {
    const text = '[tool.x]\nversion = "9"\n\n[project]\nname = "a"\nversion = "1.2.3"\n\n[tool.y]\nversion = "8"\n';
    assert.equal(parseVersion(text), '1.2.3');
    assert.throws(() => parseVersion('[tool.x]\nversion = "9"\n'));
  });
});

describe('site address', () => {
  it('is read from [tool.vahti] site in pyproject.toml', () => {
    const pyproject = readFileSync(new URL('../../pyproject.toml', import.meta.url), 'utf8');
    assert.equal(SITE_ORIGIN, parseSite(pyproject));
    assert.equal(SITE_HOST, new URL(SITE_ORIGIN).host);
  });

  it('must be a bare https origin', () => {
    assert.equal(parseSite('[project]\nversion = "1"\n\n[tool.vahti]\nsite = "https://vahti.fi"\n'), 'https://vahti.fi');
    assert.throws(() => parseSite('[project]\nsite = "https://vahti.fi"\n'));
    assert.throws(() => parseSite('[tool.vahti]\nsite = "https://vahti.fi/"\n'));
    assert.throws(() => parseSite('[tool.vahti]\nsite = "http://vahti.fi"\n'));
    assert.throws(() => parseSite('[tool.vahti]\nsite = "https://vahti.fi/fi"\n'));
    assert.equal(parseSite('[tool.vahti]\nsite = "https://äänestykset.fi"\n'), 'https://xn--nestykset-u2aa.fi');
  });

  it('is not written anywhere else in the site', () => {
    const host = SITE_HOST.replace(/\./g, '\\.');
    for (const dir of ['src', 'scripts']) {
      for (const file of readdirSync(new URL(`../${dir}/`, import.meta.url), { recursive: true, encoding: 'utf8' })) {
        if (!/\.(ts|cjs|js)$/.test(file)) continue;
        const text = readFileSync(new URL(`../${dir}/${file}`, import.meta.url), 'utf8');
        assert.doesNotMatch(text, new RegExp(`https?://${host}`), `${dir}/${file}`);
      }
    }
    const wrangler = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
    assert.doesNotMatch(wrangler, /"routes"\s*:/, 'the custom domain comes from scripts/site.ts --domain');
  });
});
