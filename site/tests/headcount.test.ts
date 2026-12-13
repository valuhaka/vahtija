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
    const votes = [vote({}), vote({ counts: { yes: 40, no: 30, blank: 2, absent: 0 }, stated_absent: 0 })];
    assert.equal(checkHeadcounts(votes, new Map([['pirha', { seats: 79, since: '2025-10-01' }]])).length, 1);
    assert.equal(votes[0]!.status, 'valid');
    assert.equal(votes[1]!.status, 'needs_review');
    assert.deepEqual(votes[1]!.problems, ['headcount: sum 72, seats 79']);
    assert.equal(problemText(votes[1]!.problems[0]!, 'fi'), 'äänet yhteensä 72, valtuustossa 79 paikkaa');
  });

  it('checks a vote with a count left out against the quorum and the seats', () => {
    const seats = new Map([['pirha', { seats: 79, since: '2025-10-01' }]]);
    const named = { stated_absent: null, ballots: 78, tally: { yes: 63, no: 11, blank: 4, absent: 0 } };
    const votes = [
      vote({ counts: { yes: 40, no: 30, blank: 2, absent: null }, stated_absent: null }),
      vote({ counts: { yes: 63, no: 11, blank: 4, absent: 0 }, ...named }),
      vote({ counts: { yes: 46, no: 18, blank: null, absent: 2 } }),
      vote({ counts: { yes: 12, no: 5, blank: 0, absent: 0 }, stated_absent: null, ballots: 17, tally: { yes: 12, no: 5, blank: 0, absent: 0 } }),
      vote({ counts: { yes: null, no: null, blank: null, absent: null }, stated_absent: null }),
      vote({ counts: { yes: 60, no: 30, blank: null, absent: null }, stated_absent: null }),
    ];
    const marked = checkHeadcounts(votes, seats);
    assert.deepEqual(marked.map((v) => v.problems), [['headcount: sum 17, seats 79'], ['headcount: sum 0, seats 79'], ['headcount: sum 90, seats 79']]);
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

  it("accepts 199 or 200 in Eduskunta, whose Speaker does not vote, or 198 with a seat empty", () => {
    const e = (absent: number) => vote({ organisation_slug: 'eduskunta', body_kind: 'plenary', counts: { yes: 100, no: 80, blank: 0, absent } });
    const votes = [e(19), e(20), e(18), e(10)];
    assert.equal(checkHeadcounts(votes, new Map()).length, 1);
    assert.equal(votes[3]!.status, 'needs_review');
  });

  it('reports the marked votes by organisation, most first', () => {
    const votes = [
      vote({ counts: { yes: 12, no: 5, blank: 0, absent: null }, stated_absent: null }),
      vote({ counts: { yes: 50, no: 30, blank: 2, absent: 7 } }),
      vote({ organisation_slug: 'sata', counts: { yes: 40, no: 30, blank: 2, absent: 0 } }),
    ];
    const marked = checkHeadcounts(votes, new Map([['pirha', { seats: 79, since: '2025-10-01' }], ['sata', { seats: 79, since: '2025-10-01' }]]));
    assert.deepEqual(headcountReport(marked), ['pirha 2 (no absent 1; over 1)', 'sata 1 (short 7×1)']);
    // Named ballots that list only those present: no absent count either.
    const named = vote({
      counts: { yes: 12, no: 5, blank: 0, absent: 0 },
      stated_absent: null,
      ballots: 17,
      tally: { yes: 12, no: 5, blank: 0, absent: 0 },
    });
    assert.deepEqual(headcountReport(checkHeadcounts([named], new Map([['pirha', { seats: 79, since: '2025-10-01' }]]))), ['pirha 1 (no absent 1)']);
  });
});
