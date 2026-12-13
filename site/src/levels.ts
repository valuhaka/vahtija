/**
 * The three levels of government the site covers, in display order:
 * Eduskunta (parliament), hyvinvointialueet (wellbeing services counties) and
 * kunnat (municipalities).
 *
 * A region (one organisation row) belongs to a level through
 * `organisation.kind`, which the pipeline sets from `org_kind` in
 * pipeline/config/sources.yaml. To add a kind, map it here.
 */
export const LEVELS = ['parliament', 'county', 'municipality'] as const;
export type Level = (typeof LEVELS)[number];

/** organisation.kind -> level. Kinds not listed here are not shown under any level. */
const LEVEL_OF_KIND: Record<string, Level> = {
  parliament: 'parliament',
  county: 'county',
  municipality: 'municipality',
};

export function levelOf(kind: string): Level | null {
  return LEVEL_OF_KIND[kind] ?? null;
}

/**
 * URL segment of a level page, in Finnish and the same in every language:
 * /hyvinvointialueet/, /sv/hyvinvointialueet/. Eduskunta is both a level and
 * its only region, with the slug `eduskunta`; the level page at /eduskunta/
 * is then its region page too (regionHasOwnPage).
 */
export const LEVEL_SEGMENT: Record<Level, string> = {
  parliament: 'eduskunta',
  county: 'hyvinvointialueet',
  municipality: 'kunnat',
};

/**
 * Levels with no page of their own: their map and drop-down are a tab of the
 * front page (/#kunnat, landingExplorer in src/render/home.ts), and their old
 * page's address redirects there. Their regions keep their pages.
 */
export const LANDING_LEVELS: readonly Level[] = ['county', 'municipality'];

/**
 * The segments the level pages had before; scripts/build.ts and the Worker
 * redirect them.
 */
export const OLD_LEVEL_SEGMENT: Record<Level, string> = {
  parliament: 'parliament',
  county: 'wellbeing-counties',
  municipality: 'municipalities',
};

/**
 * Whether a region gets a page of its own. Not when its slug is its level's
 * segment (Eduskunta, slug `eduskunta`): the level page is its page.
 */
export function regionHasOwnPage(region: { slug: string; kind: string }): boolean {
  const level = levelOf(region.kind);
  return level === null || LEVEL_SEGMENT[level] !== region.slug;
}
