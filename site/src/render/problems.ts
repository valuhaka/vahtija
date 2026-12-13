/**
 * The pipeline records why a vote failed its automatic check as short
 * English codes (pipeline/votes.py `check`, pipeline/vote_schema.py
 * `check_vote`), e.g. "yes: stated 93, ballots 96" or "quote_not_found".
 * Pages show them in the page's language; a code not known here is shown as
 * stored.
 */
import { formatNumber, getDictionary, type Locale } from '../i18n/index.ts';
import type { Choice } from '../db/index.ts';

const CHOICE = '(yes|no|blank|absent|total)';
const COUNT = [
  new RegExp(`^${CHOICE}: stated (\\d+), ballots (\\d+)$`),
  new RegExp(`^count_mismatch: ${CHOICE} stated (\\d+), ballots tally (\\d+)$`),
];

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '');
}

export function problemText(problem: string, locale: Locale): string {
  const t = getDictionary(locale).votes;
  const c = t.checks;
  const choiceWord = (choice: string) => {
    const word = choice === 'total' ? c.total : t[choice as Choice];
    return word.charAt(0).toUpperCase() + word.slice(1);
  };
  for (const re of COUNT) {
    const m = re.exec(problem);
    if (m) {
      const [, choice = '', stated = '0', tally = '0'] = m;
      return fill(c.count, {
        choice: choiceWord(choice),
        stated: formatNumber(Number(stated), locale),
        tally: formatNumber(Number(tally), locale),
      });
    }
  }
  if (problem === 'duplicate names in ballots') return c.duplicate;
  if (problem.startsWith('duplicate_name: ')) return `${c.duplicate}: ${problem.slice('duplicate_name: '.length)}`;
  if (problem.startsWith('duplicate_person: ')) return `${c.duplicatePerson}: ${problem.slice('duplicate_person: '.length)}`;
  if (problem.startsWith('unknown_person: ')) return `${c.unknownPerson}: ${problem.slice('unknown_person: '.length)}`;
  if (problem.startsWith('unknown choice for ')) return `${c.unknownChoice}: ${problem.slice('unknown choice for '.length)}`;
  if (problem.startsWith('no_result')) return c.noResult;
  if (problem === 'quote_missing') return c.quoteMissing;
  if (problem === 'quote_not_found') return c.quoteNotFound;
  if (problem === 'empty_name') return c.emptyName;
  const headcount = /^headcount: sum (\d+), seats (\d+)$/.exec(problem);
  if (headcount) return fill(c.headcount, { sum: formatNumber(Number(headcount[1]), locale), seats: formatNumber(Number(headcount[2]), locale) });
  const negative = /^negative_count: (yes|no|blank|absent)$/.exec(problem);
  if (negative) return fill(c.negative, { choice: choiceWord(negative[1] ?? '') });
  return problem;
}
