/**
 * The official website of a region (Eduskunta, a wellbeing services county,
 * a municipality) or a party, linked at the top of its page. From
 * data/homepages.json, made by scripts/homepages-data.ts (`just site
 * homepages`); a slug not in it has no link.
 */
import homepages from '../data/homepages.json' with { type: 'json' };

const FILE: { regions: Readonly<Record<string, string>>; parties: Readonly<Record<string, string>> } = homepages;

export function homepageOf(kind: 'region' | 'party', slug: string): string | null {
  const urls = kind === 'region' ? FILE.regions : FILE.parties;
  return Object.hasOwn(urls, slug) ? urls[slug]! : null;
}

/** The address as shown: its host without www., and its path if it has one (hel.fi/fi). */
export function homepageText(url: string): string {
  const u = new URL(url);
  return `${u.host.replace(/^www\./, '')}${u.pathname.replace(/\/$/, '')}`;
}
