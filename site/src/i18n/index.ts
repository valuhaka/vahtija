import { en } from './en.ts';
import { fi, type Dictionary } from './fi.ts';
import { DEFAULT_LOCALE, LOCALE_TAGS, isLocale, type Locale } from './locales.ts';
import { sv } from './sv.ts';
import { nameOrder, type NameOrder } from '../client/collate.ts';

export * from './locales.ts';
export type { Dictionary } from './fi.ts';

export const dictionaries: Record<Locale, Dictionary> = { fi, sv, en };

/** The dictionary for a locale; unknown values fall back to Finnish. */
export function getDictionary(locale: string | undefined): Dictionary {
  return dictionaries[isLocale(locale) ? locale : DEFAULT_LOCALE];
}

/**
 * English names of the bodies Vahti collects, by their Finnish name. The
 * schema has no English column; organisations and parties keep their
 * Finnish proper names in English (parties have `name_en`), but a body name
 * such as "Täysistunto" is a common noun and reads as untranslated.
 */
const BODY_NAMES_EN: Record<string, string> = {
  Täysistunto: 'Plenary session',
  Aluevaltuusto: 'Regional council',
  Aluehallitus: 'Regional board',
  Kunnanvaltuusto: 'Municipal council',
  Kaupunginvaltuusto: 'City council',
};

/**
 * Pick the right language from a row with `name_fi` / `name_sv` columns
 * (organisation, body, party). English has no column in the schema, so it
 * uses Finnish, except for the body names above. Swedish falls back to
 * Finnish when the Swedish name is missing.
 */
export function localisedName(
  row: { name_fi: string; name_sv?: string | null },
  locale: Locale,
): string {
  if (locale === 'sv' && row.name_sv) return row.name_sv;
  if (locale === 'en') return BODY_NAMES_EN[row.name_fi] ?? row.name_fi;
  return row.name_fi;
}

/**
 * An authority's name in one piece, without a comma: in Finnish the
 * organisation's genitive and the body ("Tampereen kaupunginvaltuusto",
 * "Pirkanmaan aluevaltuusto"). Null in Swedish and English, and where the
 * organisation has no genitive (Eduskunta, a database from before
 * organisation.genitive_fi): callers then name the two apart as before.
 */
export function authorityName(
  row: { organisation_genitive_fi?: string | null; body_fi: string },
  locale: Locale,
): string | null {
  const genitive = row.organisation_genitive_fi;
  if (locale !== 'fi' || !genitive) return null;
  const body = row.body_fi.trim();
  if (body.startsWith(`${genitive} `)) return body;
  // "Kaupunginvaltuusto" in running text is lower case; an acronym such as "HSY" stays.
  const lower = /^\p{Lu}\p{Ll}/u.test(body) ? body[0]!.toLocaleLowerCase('fi') + body.slice(1) : body;
  return `${genitive} ${lower}`;
}

/*
 * One formatter per locale, made once. An Intl formatter holds ICU memory
 * outside the JavaScript heap, and making a new one per call left the
 * garbage collector unaware of it: a build of every person page (tens of
 * thousands of dates) grew past the deploy runner's memory and was killed.
 */
const dateFormats = new Map<Locale, Intl.DateTimeFormat>();
const numberFormats = new Map<Locale, Intl.NumberFormat>();
const formattedDates = new Map<string, string>();

export function formatDate(isoDate: string, locale: Locale): string {
  let format = dateFormats.get(locale);
  if (!format) {
    format = new Intl.DateTimeFormat(LOCALE_TAGS[locale], { dateStyle: 'medium', timeZone: 'UTC' });
    dateFormats.set(locale, format);
  }
  // A build formats the same few thousand days hundreds of thousands of times.
  const day = isoDate.slice(0, 10);
  const key = `${locale}${day}`;
  let text = formattedDates.get(key);
  if (text === undefined) {
    text = format.format(new Date(`${day}T00:00:00Z`));
    formattedDates.set(key, text);
  }
  return text;
}

/** Name order for a locale (src/client/collate.ts): Å, Ä, Ö after Z, W as V. */
export function nameCollator(locale: Locale): NameOrder {
  return nameOrder(locale);
}

export function formatNumber(value: number, locale: Locale): string {
  let format = numberFormats.get(locale);
  if (!format) {
    format = new Intl.NumberFormat(LOCALE_TAGS[locale]);
    numberFormats.set(locale, format);
  }
  return format.format(value);
}
