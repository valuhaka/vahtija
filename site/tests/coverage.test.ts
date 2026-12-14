import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeCoverage } from '../src/coverage.ts';
import type { CoverageSpan } from '../src/db/types.ts';
import { renderAbout } from '../src/render/about.ts';
import { coverageBanner, renderHome } from '../src/render/home.ts';

const span = (slug: string, kind: string, body_kind: string, first: string, last: string): CoverageSpan => ({
  organisation_slug: slug,
  kind,
  body_kind,
  first,
  last,
  meetings: 10,
});

const SPANS = [
  span('eduskunta', 'parliament', 'plenary', '2020-02-04', '2026-11-20'),
  span('pirha', 'county', 'council', '2022-03-14', '2026-11-10'),
  span('luvn', 'county', 'council', '2023-01-10', '2026-11-17'),
  span('varha', 'county', 'council', '2022-03-20', '2025-05-01'),
];

test('a level is solid where every region has data and dashed where only some do', () => {
  const c = computeCoverage(SPANS, { asOf: '2026-11-27', expected: { parliament: 1, county: 3 }, stopped: new Set(['varha']) });
  assert.equal(c.start, '2020-01-01');
  assert.equal(c.end, '2027-01-01');
  const [parliament, county, municipality] = c.rows;
  assert.deepEqual(parliament!.segments, [{ from: '2020-02-04', to: '2026-11-20', regions: 1, full: true }]);
  assert.deepEqual(
    county!.segments.map((s) => [s.from, s.to, s.regions, s.full]),
    [
      ['2022-03-14', '2022-03-20', 1, false],
      ['2022-03-20', '2023-01-10', 2, false],
      ['2023-01-10', '2025-05-01', 3, true],
      ['2025-05-01', '2026-11-17', 2, false],
    ],
  );
  // Pirha is still collected, so it counts up to the latest county meeting; Varha stopped.
  assert.equal(county!.covered, 2);
  assert.equal(county!.expected, 3);
  assert.deepEqual(municipality!.segments, []);
  assert.deepEqual(
    c.elections.map((e) => e.date),
    ['2021-06-13', '2022-01-23', '2023-04-02', '2025-04-13'],
  );
});

test('regional boards get a row of their own under the counties', () => {
  const c = computeCoverage([...SPANS, span('pirha', 'county', 'board', '2025-06-02', '2026-11-24')], {
    asOf: '2026-11-27',
    expected: { county: 21 },
  });
  assert.deepEqual(
    c.rows.map((r) => `${r.level}/${r.body}`),
    ['parliament/main', 'county/main', 'county/board', 'municipality/main'],
  );
  assert.equal(c.rows[2]!.covered, 1);
  assert.ok(c.rows[2]!.segments.every((s) => !s.full));
});

test('the About page draws the timeline, dashed where partial', () => {
  const coverage = computeCoverage(SPANS, { asOf: '2026-11-27', expected: { parliament: 1, county: 21 } });
  const page = renderAbout('en', { counties: null, meetings: null, regions: new Set(), coverage });
  assert.match(page, /<h3 id="coverage">Coverage<\/h3>/);
  assert.match(page, /as of 27 Nov 2026/);
  assert.match(page, /class="cov-bar partial"/);
  assert.match(page, /3\/21 counties/);
  assert.match(page, /Municipalities<tspan class="cov-count" dx="8">not yet/);
  assert.match(page, /Parliamentary election/);
  assert.doesNotMatch(renderAbout('en', { counties: null, meetings: null, regions: new Set() }), /id="coverage"/);
});

test('each level page says in one line what data it has', () => {
  const spans = [
    ...SPANS,
    span('helsinki', 'municipality', 'council', '2024-01-17', '2026-11-19'),
    span('tampere', 'municipality', 'council', '2023-08-28', '2026-11-17'),
    span('espoo', 'municipality', 'council', '2025-06-16', '2026-11-24'),
  ];
  const coverage = computeCoverage(spans, { asOf: '2026-11-27', expected: { parliament: 1, county: 21 } });
  const regions = [
    { slug: 'helsinki', name_fi: 'Helsinki', name_sv: 'Helsingfors', kind: 'municipality' },
    { slug: 'tampere', name_fi: 'Tampere', name_sv: 'Tammerfors', kind: 'municipality' },
    { slug: 'espoo', name_fi: 'Espoo', name_sv: 'Esbo', kind: 'municipality' },
  ];
  const data = { overview: null, votes: [], meetings: [], regions, dataCoverage: coverage };
  assert.equal(coverageBanner(data, 'parliament', 'fi'), 'Vain vuoteen 2020 saakka.');
  assert.equal(
    coverageBanner(data, 'county', 'fi'),
    'Tällä hetkellä katamme hyvinvointialueista 3/21.',
  );
  assert.equal(
    coverageBanner(data, 'municipality', 'fi'),
    'Tällä hetkellä katamme vain Helsingin, Tampereen ja Espoon valtuustot, ja nekin vain vuoteen 2023 saakka.',
  );
  assert.equal(coverageBanner(data, 'county', 'en'), 'We currently cover 3/21 of the wellbeing services counties.');
  assert.equal(
    coverageBanner(data, 'municipality', 'en'),
    'We currently cover only the councils of Helsinki, Tampere and Espoo, and those only from 2023 onward.',
  );
  assert.equal(
    coverageBanner(data, 'municipality', 'sv'),
    'För närvarande täcker vi bara fullmäktige i Helsingfors, Tammerfors och Esbo, och även dem bara från och med 2023.',
  );
  // Every county collected: the year only.
  const all = computeCoverage(SPANS, { asOf: '2026-11-27', expected: { county: 2 } });
  assert.equal(coverageBanner({ ...data, dataCoverage: all }, 'county', 'en'), 'Only from 2022 onward.');
  // A municipality the sentence cannot inflect: a count.
  const more = computeCoverage([...spans, span('oulu', 'municipality', 'council', '2025-01-01', '2026-11-01')], {
    asOf: '2026-11-27',
  });
  assert.equal(
    coverageBanner({ ...data, dataCoverage: more }, 'municipality', 'fi'),
    'Tällä hetkellä katamme vain 4 kunnan valtuustot, ja nekin vain vuoteen 2023 saakka.',
  );
  // No data, no banner; and the banner is on the page under the header.
  assert.equal(coverageBanner({ ...data, dataCoverage: null }, 'parliament', 'fi'), null);
  assert.match(
    renderHome('fi', data, { kind: 'level', level: 'parliament' }),
    /<div class="lang-banner data-banner" role="note"><div class="container"><p>Vain vuoteen 2020 saakka\.<\/p>/,
  );
});
