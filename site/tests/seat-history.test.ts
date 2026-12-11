import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ElectionResult, Party } from '../src/db/index.ts';
import { seatHistory, seatSeries } from '../src/render/seat-history.ts';

const row = (held_on: string, party: string, party_slug: string | null, seats: number): ElectionResult => ({
  organisation: 'helsinki',
  held_on,
  party,
  party_slug,
  name_fi: party_slug ? null : `${party} puolue`,
  name_sv: null,
  name_en: null,
  seats,
  votes: null,
  source: 'https://stat.fi/x',
});
const parties = new Map<string, Party>([
  ['kok', { slug: 'kok', name_fi: 'Kansallinen Kokoomus', abbreviation_fi: 'KOK', abbreviation_sv: 'SAML' } as Party],
]);
const results = [
  row('2017-04-09', 'KOK', 'kok', 25),
  row('2017-04-09', 'SKP', null, 1),
  row('2021-06-13', 'KOK', 'kok', 23),
  row('2025-04-13', 'KOK', 'kok', 21),
  row('2025-04-13', 'LIIK', 'liik', 1),
];

describe('seat history', () => {
  it('needs two elections', () => {
    assert.equal(seatHistory({ results: results.filter((r) => r.held_on === '2025-04-13'), parties }, 'fi'), false);
  });

  it('puts the parties of the latest election first and the rest after, as former', () => {
    const { days, series } = seatSeries({ results, parties }, 'sv');
    assert.deepEqual(days, ['2017-04-09', '2021-06-13', '2025-04-13']);
    assert.deepEqual(
      series.map((s) => [s.label, s.current]),
      [['SAML', true], ['LIIK', true], ['SKP', false]],
    );
  });

  it('draws a sparkline per party and hides the former ones behind a box', () => {
    const html = (seatHistory({ results, parties }, 'fi') || { __html: '' }).__html;
    assert.match(html, /<li class="spark-row"[^>]*title="Kansallinen Kokoomus: 2017–2025, enintään 25">/);
    assert.match(html, /KOK<\/span>\n<svg class="spark"[^]*?<span class="spark-now">21<\/span>/);
    assert.match(html, /<li class="spark-row past"[^>]*title="SKP puolue: 2017, enintään 1">/);
    assert.doesNotMatch(html, /2017–2025<\/span><\/h2>/);
    assert.match(html, /class="past-toggle"/);
    assert.match(html, /<a href="https:\/\/stat.fi\/x">stat.fi<\/a>/);
  });
});
