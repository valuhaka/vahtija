/**
 * The header's site search (src/client/site-search.ts) looks through a
 * small list of the site's pages, parties and representatives, written by
 * the build per language at siteIndexPath (src/render/layout.ts) and loaded the
 * first time the search opens. Votes are not in it: they have their own
 * index (src/search.ts), which the search's first row and the search page
 * open.
 *
 * Each entry is an array, to keep the file small with thousands of people:
 *
 *   [kind, name, url, extra, aliases]
 *
 * A representative's url is only their slug: the file is
 * { people: '/edustajat/', entries: [...] }, and the address is the two
 * together.
 *
 *   kind     'p' a page, 'r' a region, 'y' a party, 'h' a representative
 *   extra    a party's abbreviation, a person's party and seat ("SDP · Tampere"); '' when none
 *   aliases  other names to match, folded (src/client/fold.ts), space-separated; '' when none
 *
 * A party's entry carries its colour as a sixth element.
 */
import { regionNames } from './aliases.ts';
import { fold } from './client/fold.ts';
import type { Party, Person, Region } from './db/index.ts';
import { getDictionary, localisedName, type Locale } from './i18n/index.ts';
import { LEVELS, regionHasOwnPage } from './levels.ts';
import { partyColour } from './party-colours.ts';
import {
  aboutPath,
  levelPath,
  localePath,
  partiesPath,
  partyPath,
  peoplePath,
  regionPath,
  searchPath,
} from './render/layout.ts';
import { partyAbbreviation, partyName, personParty, personPlace } from './render/person.ts';
import { reportFormPath } from './report.ts';

export type SiteEntry = [kind: 'p' | 'r' | 'y' | 'h', name: string, url: string, extra: string, aliases: string, colour?: string];

const aliasesOf = (names: readonly (string | null | undefined)[], shown: string): string =>
  [...new Set(names.filter((n): n is string => Boolean(n)).map(fold))].filter((n) => n !== fold(shown)).join(' ');

export interface SiteIndexData {
  regions: readonly Region[];
  /** The parties with a page. */
  parties: readonly Party[];
  people: readonly Person[];
  /** Finnish body names by region slug, for the authorities' names ("Tampereen kaupunginvaltuusto"). */
  bodies?: ReadonlyMap<string, readonly string[]>;
}

export interface SiteIndex {
  /** The representatives' address before their "<uuid>/<slug>". */
  people: string;
  entries: SiteEntry[];
}

export function siteIndex(locale: Locale, data: SiteIndexData): SiteIndex {
  const t = getDictionary(locale);
  const pages: SiteEntry[] = [
    ['p', t.nav.home, localePath(locale), '', ''],
    ...LEVELS.map((l): SiteEntry => ['p', t.levels[l].name, levelPath(locale, l), '', aliasesOf([t.levels[l].one], t.levels[l].name)]),
    ['p', t.nav.people, peoplePath(locale), '', ''],
    ['p', t.nav.parties, partiesPath(locale), '', ''],
    ['p', t.nav.about, aboutPath(locale), '', ''],
    ['p', t.report.title, reportFormPath(locale), '', ''],
    ['p', t.searchPage.title, searchPath(locale), '', ''],
  ];
  const regions = data.regions.filter(regionHasOwnPage).map((r): SiteEntry => {
    const name = localisedName(r, locale);
    return ['r', name, regionPath(locale, r.slug), '', aliasesOf(regionNames(r, data.bodies?.get(r.slug)), name)];
  });
  const parties = data.parties.map((p): SiteEntry => {
    const name = partyName(p, locale);
    const abbr = partyAbbreviation(p, locale);
    return ['y', name, partyPath(locale, p.slug), abbr, aliasesOf([p.name_fi, p.name_sv, p.name_en, p.abbreviation_fi, p.abbreviation_sv, p.slug], name), partyColour(p)];
  });
  const people = data.people.map((p): SiteEntry => {
    const party = personParty(p);
    const extra = [party && partyAbbreviation(party, locale), personPlace(p, locale)].filter(Boolean).join(' · ');
    return ['h', p.display_name, `${p.uuid}/${p.slug}`, extra, aliasesOf(p.names, p.display_name)];
  });
  return { people: peoplePath(locale), entries: [...pages, ...regions, ...parties, ...people] };
}
