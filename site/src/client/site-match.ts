/**
 * The site's pages, parties and representatives (src/site-index.ts), for
 * the header's search (src/client/site-search.ts) and the search page
 * (src/client/search-page.ts): loaded once, and ranked against a query.
 */
import { fold } from './fold.ts';
import { nameOrder } from './collate.ts';
import { nearWord } from './typo.ts';

export type Kind = 'p' | 'r' | 'y' | 'h';
type Entry = [kind: Kind, name: string, url: string, extra: string, aliases: string, colour?: string];

export interface Hit {
  kind: Kind;
  name: string;
  url: string;
  extra: string;
  colour?: string;
}

interface Prepared {
  hit: Hit;
  name: string;
  rest: string;
}

let loading: Promise<Prepared[]> | null = null;

/** The list for this page's language; empty when it cannot be loaded. */
export function loadSiteIndex(url: string): Promise<Prepared[]> {
  return (loading ??= fetch(url)
    .then((r) => (r.ok ? (r.json() as Promise<{ people: string; entries: Entry[] }>) : { people: '', entries: [] }))
    .then(({ people, entries }) =>
      entries.map(([kind, name, href, extra, aliases, colour]) => ({
        // A representative's entry has only their slug.
        hit: { kind, name, url: kind === 'h' ? `${people}${href}/` : href, extra, colour },
        name: ` ${fold(name)}`,
        rest: ` ${aliases} ${fold(extra)}`,
      })),
    )
    .catch(() => []));
}

/** Pages first, then regions, parties and people. */
const KIND_ORDER: Record<Kind, number> = { p: 0, r: 1, y: 2, h: 3 };

/**
 * The best matches: every word of the query must begin a word of the name,
 * another name or the extra line ("sdp tampere" finds SDP's councillors in
 * Tampere). A name that begins with the query comes first, then one with a
 * word that does, then the rest, and last those that match with one slip in
 * a word (nearWord); pages before parties before people.
 */
export function rank(entries: readonly Prepared[], query: string, limit: number): Hit[] {
  const words = fold(query).split(' ').filter(Boolean);
  if (words.length === 0) return [];
  const whole = ` ${words.join(' ')}`;
  const scored: { e: Prepared; score: number }[] = [];
  for (const e of entries) {
    const all = e.name + e.rest;
    if (words.every((w) => all.includes(` ${w}`))) {
      const score = e.name.startsWith(whole) ? 0 : e.name.includes(whole) ? 1 : words.every((w) => e.name.includes(` ${w}`)) ? 2 : 3;
      scored.push({ e, score });
    } else if (words.every((w) => all.includes(` ${w}`) || nearWord(w, tokensOf(e)))) {
      // One slip in a word: after every match spelled right.
      scored.push({ e, score: 4 });
    }
  }
  scored.sort(
    (a, b) =>
      a.score - b.score ||
      KIND_ORDER[a.e.hit.kind] - KIND_ORDER[b.e.hit.kind] ||
      a.e.name.length - b.e.name.length ||
      nameOrder('fi').compare(a.e.name, b.e.name),
  );
  return scored.slice(0, limit).map((x) => x.e.hit);
}

const tokenCache = new WeakMap<Prepared, string[]>();
function tokensOf(e: Prepared): string[] {
  let t = tokenCache.get(e);
  if (!t) tokenCache.set(e, (t = (e.name + e.rest).split(' ').filter(Boolean)));
  return t;
}

const SVG = 'http://www.w3.org/2000/svg';
/** Lucide's file-text, map-pin, user and search (ISC), as path data on a 24 grid. */
const PATHS: Record<'p' | 'r' | 'h' | 'votes', string> = {
  p: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M16 13H8M16 17H8M10 9H8',
  r: 'M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0ZM12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  h: 'M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z',
  votes: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-3.5-3.5',
};

/** A small line icon. */
export function icon(name: keyof typeof PATHS): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', PATHS[name]);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.75');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

/** Dark text on a light party colour. */
function light(colour: string): boolean {
  const m = colour.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return false;
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => parseInt(h!, 16) / 255);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.6;
}

/** A hit's mark: a party's colour tile with its abbreviation, else a line icon of its kind. */
export function mark(hit: Hit): Element {
  if (hit.kind !== 'y') return icon(hit.kind);
  const chip = document.createElement('span');
  chip.className = `party-chip${hit.colour && light(hit.colour) ? ' light' : ''}`;
  chip.style.backgroundColor = hit.colour ?? 'var(--muted)';
  chip.textContent = hit.extra;
  chip.setAttribute('aria-hidden', 'true');
  return chip;
}

/** A hit as the inside of a link: its mark, name, and its extra line in grey (a person's party and seat). */
export function hitContent(hit: Hit): Node[] {
  const name = document.createElement('span');
  name.className = 'hit-name';
  name.textContent = hit.name;
  const out: Node[] = [mark(hit), name];
  if (hit.extra && hit.kind === 'h') {
    const extra = document.createElement('span');
    extra.className = 'hit-extra';
    extra.textContent = hit.extra;
    out.push(extra);
  }
  return out;
}
