/**
 * The seat figures at the top of the Parties page (data and layout in
 * src/seat-figures.ts): Eduskunta's plenary hall coloured by party, and a
 * map of the wellbeing services counties with each council as a block of
 * squares, one per councillor, over its county. Both are inline SVG, so
 * they need no script; every seat and square has a tooltip and links to
 * the person's page, every block to the county's page. The ministers'
 * seats in the hall, and the board members' on a council, are outlined.
 */
import type { Party } from '../db/index.ts';
import { formatNumber, getDictionary, localisedName, type Locale } from '../i18n/index.ts';
import {
  BLOCK,
  byParty,
  councilLayout,
  hallLayout,
  largestParty,
  partyColour,
  partyTally,
  partyTallyLeftToRight,
  placeBlocks,
  type CountyMapFile,
  type FigureSeat,
  type MunicipalityMapFile,
} from '../seat-figures.ts';
import { html, type SafeHtml } from './html.ts';
import { partyPath, personPath, regionPath } from './layout.ts';
import { partyAbbreviation, partyName } from './person.ts';

const fix = (n: number) => Math.round(n * 10) / 10;

function partyLabel(party: Party | null, locale: Locale, noParty?: string): string {
  return party ? partyAbbreviation(party, locale) : (noParty ?? getDictionary(locale).seats.noParty);
}

/** The outlined seats in a colour key: what they are, and a word on it. */
export interface OutlineKey {
  label: string;
  note: string;
}

/**
 * Colour key: each party's swatch, name and number of seats. `noParty`
 * names the seats with no party (on a municipal council, the local lists).
 * With `outline`, a last entry for the outlined seats (ministers, the board):
 * an empty circle, outlined as their seats are.
 */
export function seatLegend(seats: readonly FigureSeat[], locale: Locale, noParty?: string, outline?: OutlineKey): SafeHtml {
  const marked = outline ? outlined(seats) : [];
  return html`<ul class="seat-legend">
${partyTallyLeftToRight(seats).map(
  ({ party, seats: n }) => html`<li><span class="swatch" style="background:${partyColour(party)}"></span>${
    party ? html`<a href="${partyPath(locale, party.slug)}" title="${partyName(party, locale)}">${partyLabel(party, locale)}</a>` : partyLabel(party, locale, noParty)
  } <span class="muted">${formatNumber(n, locale)}</span></li>\n`,
)}${
    outline &&
    marked.length > 0 &&
    html`<li class="board-key" title="${outline.note}"><span class="swatch board"></span>${outline.label} <span class="muted">${formatNumber(marked.length, locale)}</span></li>\n`
  }</ul>`;
}

/** The outlined seats, party by party; never the Speaker's chair. */
function outlined(seats: readonly FigureSeat[]): FigureSeat[] {
  return byParty(seats.filter((s) => s.board && s.seat !== 0));
}

/**
 * A seat's tooltip: 'Petteri Orpo (KOK), paikka 112, ministeri'. `role`
 * says what an outlined seat's holder is.
 */
function seatTitle(s: FigureSeat, locale: Locale, noParty?: string, role?: string): string {
  const t = getDictionary(locale);
  const who = s.seat === 0 ? `${t.person.roles.speaker}: ${s.name}` : s.name;
  const seat = s.seat ? `, ${t.seats.seat} ${s.seat}` : '';
  return `${who} (${partyLabel(s.party, locale, noParty)})${seat}${s.board && role ? `, ${role}` : ''}`;
}

const linked = (s: FigureSeat, locale: Locale, inner: SafeHtml): SafeHtml =>
  s.slug ? html`<a href="${personPath(locale, s.slug)}">${inner}</a>` : inner;

/**
 * Eduskunta's plenary hall, one circle per seat in seat-number order, in
 * Wikipedia's layout of four sectors (src/seat-figures.ts hallLayout); the
 * ministers' seats are outlined. With `href` the whole figure is one link
 * (the Parties page links it to the Eduskunta page); without, each seat
 * links to its member's page. Every seat has its member as a tooltip
 * either way.
 */
export function parliamentFigure(seats: readonly FigureSeat[], locale: Locale, href: string | null = null): SafeHtml {
  const t = getDictionary(locale).seats;
  const width = 600;
  const { seats: places, height, r } = hallLayout(width);
  const bySeat = new Map(seats.map((s) => [s.seat, s]));
  const circles = places.map((p) => {
    const s = bySeat.get(p.seat);
    if (!s) return html`<circle class="seat empty" cx="${fix(p.x)}" cy="${fix(p.y)}" r="${fix(r)}"></circle>`;
    const board = s.board && s.seat !== 0;
    const circle = html`<circle class="seat${board ? ' board' : ''}" cx="${fix(p.x)}" cy="${fix(p.y)}" r="${fix(p.seat === 0 ? r * 1.15 : r)}" fill="${partyColour(s.party)}"><title>${seatTitle(s, locale, undefined, t.minister)}</title></circle>`;
    return href ? circle : linked(s, locale, circle);
  });
  const svg = html`<svg viewBox="0 0 ${width} ${Math.ceil(height)}" role="img" aria-labelledby="hall-title">
<title id="hall-title">${t.parliamentTitle}</title>
${circles}
</svg>`;
  return html`<figure class="seat-figure hall${href ? ' linked' : ''}">
${href ? html`<a href="${href}" aria-label="${t.parliamentTitle}">${svg}</a>` : svg}
</figure>`;
}

/** How the county map is drawn: with each council's block, or the map alone with one county picked out. */
export interface CountyFigureOptions {
  /** Draw each council's block of councillors over its county (the default). */
  blocks?: boolean;
  /** The county to pick out, by organisation slug. */
  selected?: string | null;
  /** Counties with a page of their own; these link to it, the rest do not. */
  pages?: ReadonlySet<string>;
}

/**
 * Finland's wellbeing services counties. With blocks (the Parties page),
 * each council's councillors as a block of squares over its county, the
 * counties in one map colour. Without, as the municipal map is drawn: each
 * county coloured by the largest party on its council. `councils` is keyed
 * by organisation slug; counties with no councillors yet are left white and
 * get no block. A county with a page links to it from anywhere on it: its
 * area, its block and the block's squares.
 */
export function countyFigure(
  map: CountyMapFile,
  councils: ReadonlyMap<string, readonly FigureSeat[]>,
  locale: Locale,
  options: CountyFigureOptions = {},
): SafeHtml {
  const t = getDictionary(locale).seats;
  const { blocks: drawBlocks = true, selected = null, pages } = options;
  const hasPage = (slug: string | null): slug is string => slug !== null && (pages ? pages.has(slug) : true);
  const withSeats = map.regions.filter((r) => r.slug && (councils.get(r.slug)?.length ?? 0) > 0);
  const placed = drawBlocks
    ? placeBlocks(
        withSeats.map((r) => ({ slug: r.slug!, n: councils.get(r.slug!)!.length, anchor: r.anchor })),
        map.width,
        map.height,
      )
    : [];
  const shapes = map.regions.map((r) => {
    const has = r.slug !== null && withSeats.includes(r);
    const name = localisedName({ name_fi: r.name_fi, name_sv: r.name_sv }, locale);
    const cls = [
      'county',
      has ? '' : r.slug ? 'no-data' : 'outside',
      r.slug !== null && r.slug === selected ? 'selected' : '',
      hasPage(r.slug) ? 'has-page' : '',
    ]
      .filter(Boolean)
      .join(' ');
    const seats = !drawBlocks && r.slug ? (councils.get(r.slug) ?? []) : [];
    const top = largestParty(seats);
    const tip = top
      ? `${name}: ${t.largest} ${partyLabel(top.party, locale)} ${formatNumber(top.seats, locale)}/${formatNumber(seats.length, locale)}`
      : name;
    const fill = top ? html` style="fill:${partyColour(top.party)}"` : html``;
    const shape = html`<path class="${cls}" d="${r.path}"${fill}><title>${tip}</title></path>`;
    return hasPage(r.slug) ? html`<a href="${regionPath(locale, r.slug)}" data-region="${r.slug}">${shape}</a>` : shape;
  });
  const blocks = placed.map((b) => {
    const region = withSeats.find((r) => r.slug === b.slug)!;
    const seats = councils.get(b.slug)!;
    const name = localisedName({ name_fi: region.name_fi, name_sv: region.name_sv }, locale);
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    const moved = Math.hypot(cx - b.anchor[0], cy - b.anchor[1]) > Math.min(b.w, b.h) / 2;
    // A leader from the county to its block, when the block had to move off it.
    const leader =
      moved &&
      html`<line class="leader" x1="${b.anchor[0]}" y1="${b.anchor[1]}" x2="${fix(Math.max(b.x, Math.min(b.x + b.w, b.anchor[0])))}" y2="${fix(Math.max(b.y, Math.min(b.y + b.h, b.anchor[1])))}"></line><circle class="leader-dot" cx="${b.anchor[0]}" cy="${b.anchor[1]}" r="1.6"></circle>`;
    // A block that links to its county shows the county as its tooltip, not each councillor.
    const linksCounty = hasPage(b.slug);
    const squares = seats.map((s, i) => {
      const x = b.x + (i % BLOCK.columns) * (BLOCK.cell + BLOCK.gap);
      const y = b.y + Math.floor(i / BLOCK.columns) * (BLOCK.cell + BLOCK.gap);
      return html`<rect x="${fix(x)}" y="${fix(y)}" width="${BLOCK.cell}" height="${BLOCK.cell}" fill="${partyColour(s.party)}">${
        !linksCounty && html`<title>${seatTitle(s, locale)}</title>`
      }</rect>`;
    });
    const summary = partyTally(seats)
      .map(({ party, seats: n }) => `${partyLabel(party, locale)} ${n}`)
      .join(', ');
    const tip = html`<title>${name}: ${formatNumber(seats.length, locale)} ${t.councillors}. ${summary}</title>`;
    const inner = html`<rect class="block-bg" x="${fix(b.x - 1.5)}" y="${fix(b.y - 1.5)}" width="${fix(b.w + 3)}" height="${fix(b.h + 3)}">${!linksCounty && tip}</rect>
${squares}`;
    return html`<g class="council">
${leader}
${linksCounty ? html`<a href="${regionPath(locale, b.slug)}" class="council-frame" data-region="${b.slug}">${tip}${inner}</a>` : inner}
</g>`;
  });
  return html`<figure class="seat-figure counties${drawBlocks ? '' : ' plain'}">
<svg viewBox="0 0 ${map.width} ${map.height}" role="img" aria-labelledby="county-title">
<title id="county-title">${drawBlocks ? t.countyTitle : t.countyMapTitle}</title>
<g class="map">${shapes}</g>
${blocks}
</svg>
</figure>`;
}

/** How the municipal map is drawn: all of Finland, or zoomed in on one municipality's county. */
export interface MunicipalityFigureOptions {
  /** The municipality to pick out, by organisation slug; the map then zooms in on its county. */
  selected?: string | null;
  /** Municipalities with a page of their own; these link to it. */
  pages?: ReadonlySet<string>;
}

type MunicipalityRegion = MunicipalityMapFile['regions'][number];

/** The part of the map a municipality's page shows: its county's municipalities, with a margin. */
function zoomBox(map: MunicipalityMapFile, selected: MunicipalityRegion): [number, number, number, number] {
  const own = map.regions.filter((r) => r.county !== null && r.county === selected.county);
  const boxes = (own.length > 0 ? own : [selected]).map((r) => r.box);
  let [x0, y0, x1, y1] = [
    Math.min(...boxes.map((b) => b[0])),
    Math.min(...boxes.map((b) => b[1])),
    Math.max(...boxes.map((b) => b[2])),
    Math.max(...boxes.map((b) => b[3])),
  ];
  // Never closer than a box of MIN_ZOOM units, so Helsinki shows its neighbours.
  const MIN_ZOOM = 80;
  const grow = (lo: number, hi: number): [number, number] => {
    const pad = Math.max((hi - lo) * 0.06, (MIN_ZOOM - (hi - lo)) / 2, 4);
    return [lo - pad, hi + pad];
  };
  [x0, x1] = grow(x0, x1);
  [y0, y1] = grow(y0, y1);
  return [fix(x0), fix(y0), fix(x1 - x0), fix(y1 - y0)];
}

const overlaps = (b: readonly number[], v: readonly number[]) =>
  b[0]! < v[0]! + v[2]! && b[2]! > v[0]! && b[1]! < v[1]! + v[3]! && b[3]! > v[1]!;

/**
 * Finland's municipalities, each coloured by the largest party on its
 * council (`councils` by organisation slug); a municipality with no
 * councillors yet is left white, Åland's are drawn dashed. Each with a page links
 * to it. With `selected`, the map shows that municipality's county, the
 * municipality outlined, and the neighbouring counties' municipalities
 * faded.
 */
export function municipalityFigure(
  map: MunicipalityMapFile,
  councils: ReadonlyMap<string, readonly FigureSeat[]>,
  locale: Locale,
  options: MunicipalityFigureOptions = {},
): SafeHtml {
  const t = getDictionary(locale).seats;
  const { selected = null, pages } = options;
  const hasPage = (slug: string | null): slug is string => slug !== null && (pages ? pages.has(slug) : true);
  const current = selected ? map.regions.find((r) => r.slug === selected) : undefined;
  const view = current ? zoomBox(map, current) : [0, 0, map.width, map.height];
  const shown = current ? map.regions.filter((r) => overlaps(r.box, view)) : map.regions;
  // The selected municipality last, so its outline is drawn over its neighbours'.
  shown.sort((a, b) => Number(a.slug === selected) - Number(b.slug === selected));
  const shapes = shown.map((r) => {
    const name = localisedName({ name_fi: r.name_fi, name_sv: r.name_sv }, locale);
    const seats = r.slug ? (councils.get(r.slug) ?? []) : [];
    const top = largestParty(seats);
    const cls = [
      'municipality',
      r.slug === null ? 'outside' : top ? '' : 'no-data',
      current && r.county !== current.county ? 'context' : '',
      r.slug !== null && r.slug === selected ? 'selected' : '',
      hasPage(r.slug) ? 'has-page' : '',
    ]
      .filter(Boolean)
      .join(' ');
    const tip = top
      ? `${name}: ${t.largest} ${partyLabel(top.party, locale, t.localLists)} ${formatNumber(top.seats, locale)}/${formatNumber(seats.length, locale)}`
      : name;
    const fill = top ? html` style="fill:${partyColour(top.party)}"` : html``;
    const shape = html`<path class="${cls}" d="${r.path}"${fill}><title>${tip}</title></path>`;
    return hasPage(r.slug) ? html`<a href="${regionPath(locale, r.slug)}" data-region="${r.slug}">${shape}</a>` : shape;
  });
  return html`<figure class="seat-figure municipalities${current ? ' zoomed' : ''}">
<svg viewBox="${view.join(' ')}" role="img" aria-labelledby="municipality-title">
<title id="municipality-title">${t.municipalityTitle}</title>
<g class="map">${shapes}</g>
</svg>
</figure>`;
}

/**
 * The map's colour key: each party that is the largest on some council,
 * with on how many councils; `label` says what they are (municipalities by default).
 */
export function largestLegend(councils: ReadonlyMap<string, readonly FigureSeat[]>, locale: Locale, label?: string): SafeHtml {
  const t = getDictionary(locale).seats;
  const counts = new Map<string, { party: Party | null; n: number }>();
  for (const seats of councils.values()) {
    const top = largestParty(seats);
    if (!top) continue;
    const key = top.party?.slug ?? '';
    const c = counts.get(key);
    if (c) c.n += 1;
    else counts.set(key, { party: top.party, n: 1 });
  }
  const rows = [...counts.values()].sort((a, b) => b.n - a.n);
  return html`<ul class="seat-legend" aria-label="${label ?? t.largestKey}">
${rows.map(
  ({ party, n }) => html`<li><span class="swatch" style="background:${partyColour(party)}"></span>${
    party ? html`<a href="${partyPath(locale, party.slug)}" title="${partyName(party, locale)}">${partyLabel(party, locale)}</a>` : partyLabel(party, locale, t.localLists)
  } <span class="muted">${formatNumber(n, locale)}</span></li>\n`,
)}</ul>`;
}

/** How a council figure names its seats and its board. */
export interface CouncilFigureOptions {
  /** What the seats with no party are (on a municipal council, the local lists). */
  noParty?: string;
  /** The board's name (aluehallitus, kunnanhallitus), for the outlined seats' tooltips. */
  board?: string;
}

/**
 * One council, larger: a half circle of seats in party order, left to
 * right, each seat linking to the councillor's page. Councillors on the
 * board are outlined.
 */
export function councilFigure(
  seats: readonly FigureSeat[],
  locale: Locale,
  title: string,
  options: CouncilFigureOptions = {},
): SafeHtml {
  const { noParty, board: boardName } = options;
  const layout = councilLayout(seats.length);
  const circles = byParty(seats).map((s, i) => {
    const p = layout.seats[i]!;
    return linked(
      s,
      locale,
      html`<circle class="seat${s.board ? ' board' : ''}" cx="${fix(p.x)}" cy="${fix(p.y)}" r="${fix(layout.r)}" fill="${partyColour(s.party)}"><title>${seatTitle(s, locale, noParty, boardName?.toLowerCase())}</title></circle>`,
    );
  });
  return html`<figure class="seat-figure council-seats">
<svg viewBox="0 0 ${fix(layout.width)} ${Math.ceil(layout.height)}" style="max-width:${Math.round(Math.min(420, layout.width * 1.5))}px" role="img" aria-label="${title}">
${circles}
</svg>
</figure>`;
}

/** Board members who are not councillors, as a line under a council figure. */
export function boardAlso(outsiders: readonly FigureSeat[], locale: Locale, noParty?: string): SafeHtml {
  if (outsiders.length === 0) return html``;
  const t = getDictionary(locale).seats;
  return html`<p class="board-also small">${t.boardAlso}: ${outsiders.map(
    (s, i) => html`${i > 0 && ', '}${s.slug ? html`<a href="${personPath(locale, s.slug)}">${s.name}</a>` : s.name} (${partyLabel(s.party, locale, noParty)})`,
  )}</p>`;
}

/**
 * Eduskunta's hall as a standalone SVG file, for the front page's
 * Edustajat card: the same layout and colours as parliamentFigure, without
 * links or tooltips, so it works as an <img>.
 */
export function parliamentImage(seats: readonly FigureSeat[]): string {
  const width = 600;
  const { seats: places, height, r } = hallLayout(width);
  const bySeat = new Map(seats.map((s) => [s.seat, s]));
  const circles = places
    .map((p) => {
      const s = bySeat.get(p.seat);
      const ring = s?.board && p.seat !== 0 ? ' stroke="#1d2125" stroke-width="2"' : '';
      return `<circle cx="${fix(p.x)}" cy="${fix(p.y)}" r="${fix(p.seat === 0 ? r * 1.15 : r)}" fill="${partyColour(s?.party ?? null)}"${ring}/>`;
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${Math.ceil(height)}">${circles}</svg>\n`;
}
