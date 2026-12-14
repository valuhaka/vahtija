import { test } from 'node:test';
import assert from 'node:assert/strict';
import { meetingSlug, slugify, uuid5, voteSlug } from '../src/ids.ts';
import { uuid5 as nodeUuid5 } from '../src/db/vote-uuid.ts';
import { renderNotFound } from '../src/render/not-found.ts';

test('uuid5 in plain TypeScript is the same as node:crypto\'s and the pipeline\'s', () => {
  for (const name of ['', 'kok', 'https://example.org/ä?ö=1#§3', 'x'.repeat(300)]) {
    assert.equal(uuid5('8a1855d9-3ed2-522d-9944-48cc5af24f3d', name), nodeUuid5('8a1855d9-3ed2-522d-9944-48cc5af24f3d', name));
  }
  // uuid5(NAMESPACE_URL, '.../vote'), as in pipeline/votes.py.
  assert.equal(uuid5('6ba7b811-9dad-11d1-80b4-00c04fd430c8', 'https://github.com/valuhaka/vahti/vote'), '8a1855d9-3ed2-522d-9944-48cc5af24f3d');
});

test('slugs are folded, short and readable', () => {
  assert.equal(slugify('Talousarvio 2027 (päätös)'), 'talousarvio-2027-paatos');
  assert.ok(slugify('sana '.repeat(40)).length <= 60);
  assert.equal(meetingSlug({ organisation_slug: 'tampere', body_fi: 'Kaupunginvaltuusto', held_on: '2026-03-02' }), 'tampere-kaupunginvaltuusto-2026-03-02');
  assert.equal(voteSlug({ item_title: 'Hallituksen esitys eduskunnalle laiksi sairausvakuutuslain 2 ja 3 luvun muuttamisesta', question: 'q' }), 'sairausvakuutuslain-2-ja-3-luvun-muutos');
  assert.equal(voteSlug({ item_title: null, question: '???' }), 'aanestys');
});

test('the 404 page has two icon buttons: home and a search', () => {
  const page = renderNotFound('sv');
  assert.match(page, /<a class="not-found-button" href="\/sv\/" aria-label="[^"]+" title="[^"]+"><svg/);
  assert.match(page, /<a class="not-found-button" href="\/sv\/haku\/" data-search="\/sv\/haku\/" data-prefix="\/sv\/"/);
  assert.match(page, /not-found\.js/);
});
