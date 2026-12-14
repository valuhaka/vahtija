import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { nameOrder } from '../src/client/collate.ts';

describe('name order', () => {
  it('puts Å, Ä and Ö after Z and sorts W as V', () => {
    for (const locale of ['fi', 'sv', 'en']) {
      const names = ['Äänekoski', 'Zeta', 'Åland', 'Vapaala', 'Wallenberg', 'Vaala', 'Akaa', 'Öljy'];
      assert.deepEqual(names.sort(nameOrder(locale).compare), ['Akaa', 'Vaala', 'Wallenberg', 'Vapaala', 'Zeta', 'Åland', 'Äänekoski', 'Öljy']);
    }
  });
  it('keeps V before W in otherwise equal names, and numbers by value', () => {
    assert.deepEqual(['Wuori', 'Vuori'].sort(nameOrder('fi').compare), ['Vuori', 'Wuori']);
    assert.deepEqual(['§ 10', '§ 9'].sort(nameOrder('fi').compare), ['§ 9', '§ 10']);
  });
});
