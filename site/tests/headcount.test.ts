import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { VoteSummary } from '../src/db/index.ts';
import { checkHeadcounts } from '../src/headcount.ts';
import { problemText } from '../src/render/problems.ts';

const vote = (over: Partial<VoteSummary>): VoteSummary =>
  ({
    organisation_slug: 'pirha',
    body_kind: 'council',
    held_on: '2025-10-01',
    counts: { yes: 40, no: 30, blank: 2, absent: 7 },
    status: 'valid',
    problems: [],
    ...over,
  }) as VoteSummary;

describe('headcount check', () => {
  it("marks a council vote that does not add up to the council's seats", () => {
    const votes = [vote({}), vote({ counts: { yes: 40, no: 30, blank: 2, absent: null } })];
    assert.equal(checkHeadcounts(votes, new Map([['pirha', 79]])), 1);
    assert.equal(votes[0]!.status, 'valid');
    assert.equal(votes[1]!.status, 'needs_review');
    assert.deepEqual(votes[1]!.problems, ['headcount: sum 72, seats 79']);
    assert.equal(problemText(votes[1]!.problems[0]!, 'fi'), 'äänet yhteensä 72, valtuustossa 79 paikkaa');
  });

  it('leaves boards, earlier terms and councils of unknown size alone', () => {
    const votes = [vote({ body_kind: 'board' }), vote({ held_on: '2024-05-01' }), vote({ organisation_slug: 'luvn' })];
    assert.equal(checkHeadcounts(votes, new Map([['pirha', 99]])), 0);
  });

  it("accepts 199 or 200 in Eduskunta, whose Speaker does not vote", () => {
    const e = (absent: number) => vote({ organisation_slug: 'eduskunta', body_kind: 'plenary', counts: { yes: 100, no: 80, blank: 0, absent } });
    const votes = [e(19), e(20), e(10)];
    assert.equal(checkHeadcounts(votes, new Map()), 1);
    assert.equal(votes[2]!.status, 'needs_review');
  });
});
