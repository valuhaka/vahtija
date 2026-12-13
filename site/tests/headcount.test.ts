import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { VoteSummary } from '../src/db/index.ts';
import { checkHeadcounts, headcountReport } from '../src/headcount.ts';
import { problemText } from '../src/render/problems.ts';

const vote = (over: Partial<VoteSummary>): VoteSummary =>
  ({
    organisation_slug: 'pirha',
    body_kind: 'council',
    held_on: '2025-10-01',
    counts: { yes: 40, no: 30, blank: 2, absent: 7 },
    stated_absent: 7,
    status: 'valid',
    problems: [],
    ...over,
  }) as VoteSummary;

describe('headcount check', () => {
  it("marks a council vote that does not add up to the council's seats", () => {
    const votes = [vote({}), vote({ counts: { yes: 40, no: 30, blank: 2, absent: null } })];
    assert.equal(checkHeadcounts(votes, new Map([['pirha', { seats: 79, since: '2025-10-01' }]])).length, 1);
    assert.equal(votes[0]!.status, 'valid');
    assert.equal(votes[1]!.status, 'needs_review');
    assert.deepEqual(votes[1]!.problems, ['headcount: sum 72, seats 79']);
    assert.equal(problemText(votes[1]!.problems[0]!, 'fi'), 'äänet yhteensä 72, valtuustossa 79 paikkaa');
  });

  it('leaves boards, earlier terms and councils of unknown size alone', () => {
    const votes = [
      vote({ body_kind: 'board' }),
      vote({ held_on: '2024-05-01' }),
      vote({ held_on: '2025-09-15' }),
      vote({ organisation_slug: 'luvn' }),
    ];
    assert.equal(checkHeadcounts(votes, new Map([['pirha', { seats: 99, since: '2025-10-01' }]])).length, 0);
  });

  it("accepts 199 or 200 in Eduskunta, whose Speaker does not vote", () => {
    const e = (absent: number) => vote({ organisation_slug: 'eduskunta', body_kind: 'plenary', counts: { yes: 100, no: 80, blank: 0, absent } });
    const votes = [e(19), e(20), e(10)];
    assert.equal(checkHeadcounts(votes, new Map()).length, 1);
    assert.equal(votes[2]!.status, 'needs_review');
  });

  it('reports the marked votes by organisation, most first', () => {
    const votes = [
      vote({ counts: { yes: 40, no: 30, blank: 2, absent: null }, stated_absent: null }),
      vote({ counts: { yes: 50, no: 30, blank: 2, absent: 7 } }),
      vote({ organisation_slug: 'sata', counts: { yes: 40, no: 30, blank: 2, absent: 0 } }),
    ];
    const marked = checkHeadcounts(votes, new Map([['pirha', { seats: 79, since: '2025-10-01' }], ['sata', { seats: 79, since: '2025-10-01' }]]));
    assert.deepEqual(headcountReport(marked), ['pirha 2 (no absent 1; over 1)', 'sata 1 (short 7×1)']);
    // Named ballots that list only those present: no absent count either.
    const named = vote({
      counts: { yes: 40, no: 30, blank: 2, absent: 0 },
      stated_absent: null,
      ballots: 72,
      tally: { yes: 40, no: 30, blank: 2, absent: 0 },
    });
    assert.deepEqual(headcountReport(checkHeadcounts([named], new Map([['pirha', { seats: 79, since: '2025-10-01' }]]))), ['pirha 1 (no absent 1)']);
  });
});
