import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PersonBallot } from '../src/db/index.ts';
import { personCharts } from '../src/render/person-charts.ts';

const ballot = (choice: string, party_majority: string | null) => ({ choice, party_majority }) as unknown as PersonBallot;

describe('person charts', () => {
  it('draws nothing without recorded votes', () => {
    assert.equal(personCharts([], 'fi'), false);
  });

  it('rings how the person voted and how often with the party', () => {
    const html = (personCharts([ballot('yes', 'yes'), ballot('yes', 'no'), ballot('no', 'no'), ballot('absent', 'yes')], 'fi') || { __html: '' }).__html;
    assert.match(html, /<svg class="ring"[^>]*aria-label="Kirjatut äänestykset: Jaa 2, Ei 1, Tyhjä 0, Poissa 1"/);
    assert.match(html, /class="arc arc-yes"[^>]*stroke-dasharray="50\.000 50\.000"/);
    assert.doesNotMatch(html, /arc-blank/);
    assert.match(html, />4<\/text>/);
    // Present three times, twice with the party's majority.
    assert.match(html, />67 %<\/text>/);
    assert.match(html, /class="recorded-tip"/);
    assert.doesNotMatch(html, /<img/);
  });
});
