import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { nearWord, oneSlip } from '../src/client/typo.ts';

const entry = (name: string, aliases = '') => ({
  hit: { kind: 'r' as const, name, url: `/${name}/`, extra: '' },
  name: ` ${name.toLowerCase()}`,
  rest: ` ${aliases} `,
});

describe('typos in the header search', () => {
  it('takes one letter added, left out or two neighbours swapped', () => {
    assert.ok(oneSlip('lvun', 'luvn'));
    assert.ok(oneSlip('lun', 'luvn'));
    assert.ok(oneSlip('lluvn', 'luvn'));
    assert.ok(!oneSlip('luvn', 'luvn'));
    assert.ok(!oneSlip('lxvn', 'luvn'));
  });

  it('finds LUVN for lvun, lun and lluvn', () => {
    for (const q of ['lvun', 'lun', 'lluvn']) assert.ok(nearWord(q, ['länsi-uudenmaan', 'luvn']), q);
  });

  it('leaves short words exact and does not count a word that just goes on', () => {
    assert.ok(!nearWord('lu', ['lvu']));
    assert.ok(!nearWord('lun', ['lu']));
    assert.ok(!nearWord('lux', ['luvn']));
  });
});
