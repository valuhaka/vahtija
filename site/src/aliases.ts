import { authorityName } from './i18n/index.ts';

/**
 * Every name a municipality or a wellbeing services county goes by, so that
 * each search box finds a place by any of them: "Helsingfors" finds Helsinki
 * on the Finnish pages and "Helsinki" finds Helsingfors on the Swedish ones,
 * and "Soađegilli" (or "soadegilli", folded by src/client/fold.ts) finds
 * Sodankylä.
 *
 * The Finnish and Swedish names come with the region (organisation.name_fi,
 * name_sv). The Sami names are listed here: the official names of the four
 * municipalities of the Sami homeland in North, Inari and Skolt Sami, as
 * the municipalities themselves use them.
 */
export const SAMI_NAMES: Readonly<Record<string, readonly string[]>> = {
  enontekio: ['Eanodat'],
  inari: ['Anár', 'Aanaar', 'Âʹvvel'],
  sodankyla: ['Soađegilli', 'Suáđigil', 'Suäʹđjel'],
  utsjoki: ['Ohcejohka', 'Uccjuuhâ', 'Uʹccjuuʹǩ'],
};

/**
 * The short names the wellbeing services counties go by, so that "LUVN"
 * finds Länsi-Uudenmaan hyvinvointialue and "Siun sote" finds Pohjois-Karjala.
 * Their own short names first, then earlier ones people still use.
 */
export const ABBREVIATIONS: Readonly<Record<string, readonly string[]>> = {
  itauusimaa: [],
  keusote: ['Keusote'],
  luvn: ['LUVN'],
  vakehyva: ['Vakehyva'],
  varha: ['Varha'],
  satasote: ['Satasote'],
  omahame: ['Oma Häme'],
  pirha: ['Pirha'],
  paijatha: ['Paijatha', 'Päijät-Sote'],
  kymenhva: ['Kymenhva', 'Kymsote'],
  eksote: ['Eksote'],
  eloisa: ['Eloisa'],
  pshva: ['PSHVA'],
  siunsote: ['Siun sote', 'Siunsote'],
  hyvaks: ['Hyvaks'],
  hyvaep: ['Hyvaep'],
  pohjanmaa: [],
  soite: ['Soite'],
  pohde: ['Pohde'],
  kainuu: [],
  lapha: ['Lapha'],
};

/** What regionNames reads of a region. */
export interface NamedRegion {
  slug: string | null;
  name_fi: string;
  name_sv?: string | null;
  /** "Tampereen": a name of its own, and the start of its authorities' names. */
  genitive_fi?: string | null;
}

/**
 * A region's names: Finnish, Swedish, the Finnish genitive, then any Sami
 * ones and abbreviations, each once. With `bodies` (Finnish body names),
 * also each authority's name in one piece ("Tampereen kaupunginvaltuusto"),
 * so that a search by the name the site now shows finds the same place as
 * one by "Tampere" or "Tampere, Kaupunginvaltuusto".
 */
export function regionNames(region: NamedRegion, bodies: readonly string[] = []): string[] {
  const extra = region.slug ? [...(SAMI_NAMES[region.slug] ?? []), ...(ABBREVIATIONS[region.slug] ?? [])] : [];
  const genitive = region.genitive_fi ?? '';
  const authorities = genitive ? bodies.map((b) => authorityName({ organisation_genitive_fi: genitive, body_fi: b }, 'fi') ?? '') : [];
  const names = [region.name_fi, region.name_sv ?? '', genitive, ...extra, ...authorities];
  return [...new Set(names.map((n) => n.trim()).filter(Boolean))];
}

/**
 * The names a region is not shown by on a page, for a search box to match
 * as well: all of them except `shown`.
 */
export function otherNames(region: NamedRegion, shown: string, bodies: readonly string[] = []): string[] {
  return regionNames(region, bodies).filter((n) => n !== shown);
}
