/**
 * The search card's query language (src/client/search.ts), kept apart from
 * the page so the tests can run it:
 *
 *   eutanasi*                words match from their start; the * may be left out
 *   sote rahoitus            every word (AND is the default)
 *   "hyvän kuoleman"         an exact phrase
 *   eutanasia OR saattohoito either word
 *   NOT lisätalousarvio      without the word; also -lisätalousarvio
 *   puolue:kesk              votes the party took part in; its counts get a column
 *   puolue:kesk=ei           …where most of the party voted no (=jaa, =hajaantui)
 *   vuosi:2025, vuosi:2023..2025, ennen:2025, jälkeen:2023
 *   taso:eduskunta, paikka:pirha
 *
 * Operators are AND, OR and NOT in capitals, as on PubMed (TAI is OR too),
 * so the Finnish word "ei" is still a word. Field names work in Finnish,
 * Swedish and English. Pagefind has no OR and no NOT for words, so the
 * query becomes one Pagefind search per combination of OR alternatives, and
 * the NOT words are searches whose results are taken away.
 */
import { fold } from './fold.ts';

export type Side = 'yes' | 'no' | 'split';

export interface ParsedQuery {
  /** Pagefind search strings, one per OR combination; null searches by filters alone. */
  searches: (string | null)[];
  /** Words or phrases whose matches are left out. */
  not: string[];
  /** Pagefind filters. */
  filters: Record<string, unknown>;
  /** The first party named, for its own column. */
  party: string | null;
}

export interface QueryContext {
  /** Folded party names, abbreviations and slugs -> slug. */
  parties: ReadonlyMap<string, string>;
  /** Folded place names and slugs -> slug. */
  places: ReadonlyMap<string, string>;
  /** Years that have votes, for ranges. */
  years: readonly string[];
}

const FIELDS: Record<string, string> = {
  puolue: 'party', parti: 'party', party: 'party',
  vuosi: 'year', år: 'year', ar: 'year', year: 'year',
  ennen: 'before', före: 'before', fore: 'before', before: 'before',
  jälkeen: 'after', jalkeen: 'after', efter: 'after', after: 'after',
  taso: 'level', nivå: 'level', niva: 'level', level: 'level',
  paikka: 'place', plats: 'place', place: 'place',
  asia: 'title', ärende: 'title', arende: 'title', title: 'title', otsikko: 'title',
};

const SIDES: Record<string, Side> = {
  jaa: 'yes', yes: 'yes', ja: 'yes',
  ei: 'no', no: 'no', nej: 'no',
  hajaantui: 'split', split: 'split', splittrat: 'split', splittrades: 'split',
};

const LEVELS: Record<string, string> = {
  eduskunta: 'parliament', riksdagen: 'parliament', parliament: 'parliament',
  hyvinvointialueet: 'county', hyvinvointialue: 'county', valfardsomraden: 'county', valfardsomrade: 'county', county: 'county', counties: 'county',
  kunnat: 'municipality', kunta: 'municipality', kommuner: 'municipality', kommun: 'municipality', municipality: 'municipality', municipalities: 'municipality',
};

/** At most this many Pagefind searches for one query's OR combinations. */
export const MAX_SEARCHES = 16;

type Term = { text: string };

export function parseQuery(query: string, ctx: QueryContext): ParsedQuery {
  const tokens = query.match(/"[^"]*"?|\S+/g) ?? [];
  const groups: Term[][] = [];
  const not: string[] = [];
  const all: unknown[] = [];
  const none: unknown[] = [];
  let party: string | null = null;
  let from: number | null = null;
  let to: number | null = null;
  let mode: 'and' | 'not' = 'and';
  let orNext = false;

  for (const token of tokens) {
    if (token === 'AND' || token === 'JA') {
      mode = 'and';
      continue;
    }
    if (token === 'OR' || token === 'TAI' || token === 'ELLER') {
      orNext = groups.length > 0;
      continue;
    }
    if (token === 'NOT') {
      mode = 'not';
      continue;
    }
    const negated = mode === 'not' || (token.startsWith('-') && token.length > 1);
    const raw = token.startsWith('-') && token.length > 1 ? token.slice(1) : token;
    const or = orNext;
    mode = 'and';
    orNext = false;

    const field = raw.match(/^([\p{L}]+):(.+)$/u);
    const kind = field ? FIELDS[fold(field[1]!)] : undefined;
    if (field && kind && kind !== 'title') {
      const value = field[2]!;
      const push = (filter: unknown) => (negated ? none : all).push(filter);
      if (kind === 'party') {
        const [name, how] = value.split('=');
        const slug = ctx.parties.get(fold(name ?? '')) ?? fold(name ?? '');
        const side = how ? SIDES[fold(how)] : undefined;
        push({ party: side ? `${slug}=${side}` : slug });
        if (!negated) party ??= slug;
      } else if (kind === 'level') {
        const level = LEVELS[fold(value)];
        if (level) push({ level });
      } else if (kind === 'place') {
        push({ place: ctx.places.get(fold(value)) ?? fold(value) });
      } else {
        const range = value.match(/^(\d{4})(?:\.\.(\d{4}))?$/);
        if (range) {
          const a = Number(range[1]);
          const b = range[2] ? Number(range[2]) : a;
          if (kind === 'year') [from, to] = [Math.min(a, b), Math.max(a, b)];
          else if (kind === 'before') to = a - 1;
          else from = a + 1;
        }
      }
      continue;
    }

    // A word or a phrase (asia: only says so).
    const word = (field && kind === 'title' ? field[2]! : raw).replace(/\*+$/, '');
    const text = word.startsWith('"') ? `"${word.replace(/"/g, '')}"` : word;
    if (!text.replace(/"/g, '').trim()) continue;
    if (negated) not.push(text);
    else if (or) groups[groups.length - 1]!.push({ text });
    else groups.push([{ text }]);
  }

  return finish(groups, not, all, none, party, from, to, ctx);
}

function finish(
  groups: Term[][],
  not: string[],
  all: unknown[],
  none: unknown[],
  party: string | null,
  from: number | null,
  to: number | null,
  ctx: QueryContext,
): ParsedQuery {
  if (from !== null || to !== null) {
    const years = ctx.years.filter((y) => (from === null || Number(y) >= from) && (to === null || Number(y) <= to));
    all.push({ year: { any: years.length > 0 ? years : ['none'] } });
  }
  const filters: Record<string, unknown> = {};
  if (all.length > 0) filters.all = all;
  if (none.length > 0) filters.none = none;

  // Every combination of one alternative per group: (a OR b) c -> "a c", "b c".
  let searches: string[] = [''];
  for (const group of groups) {
    const next: string[] = [];
    for (const s of searches) for (const t of group) next.push(s ? `${s} ${t.text}` : t.text);
    searches = next.slice(0, MAX_SEARCHES);
  }
  return { searches: groups.length > 0 ? searches : [null], not, filters, party };
}
