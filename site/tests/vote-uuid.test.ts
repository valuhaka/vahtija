import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { voteUuid } from '../src/db/vote-uuid.ts';

describe('voteUuid', () => {
  it('gives the uuid pipeline/votes.py gives', () => {
    assert.equal(voteUuid('eduskunta:55560', 'ignored', null, 1), '7fb0bca1-ebfd-57c4-ab26-57e57a57c18e');
    assert.equal(voteUuid(null, 'https://example.org/meeting/1', '12', 1), 'e2745573-0478-5011-a427-be2081ad9eaa');
    assert.equal(voteUuid('', 'https://example.org/meeting/1', '12', 1), 'e2745573-0478-5011-a427-be2081ad9eaa');
  });
});
