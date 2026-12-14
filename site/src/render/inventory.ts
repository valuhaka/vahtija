/**
 * The About page's inventory (src/inventory.ts), under the coverage
 * timeline: the database's tables and how they link (src/render/schema-figure.ts),
 * a table of how many there are for each body, small bar charts by year, and
 * the sizes of the source files, the database and the open data. Plain SVG
 * and HTML, monochrome like the timeline.
 */
import type { Manifest } from '../dumps.ts';
import {
  DOC_KINDS,
  FILE_TYPES,
  ITEM_SOURCES,
  YEAR_MEASURES,
  groupKey,
  type CountRow,
  type Inventory,
  type SizeRow,
  type YearMeasure,
} from '../inventory.ts';
import { formatNumber, getDictionary, type Locale } from '../i18n/index.ts';
import { html, type SafeHtml } from './html.ts';
import { figureCard } from './figure-card.ts';
import { schemaFigure, type SchemaFile, type TableFacts } from './schema-figure.ts';

type Words = ReturnType<typeof getDictionary>['about']['inventory'];

const fix = (n: number): string => (Math.round(n * 10) / 10).toString();

/** Bytes for people: 4.2 GB, 310 MB, 12 kB. */
export function bytesText(bytes: number, locale: Locale): string {
  const units: [number, string][] = [
    [1024 ** 3, 'GB'],
    [1024 ** 2, 'MB'],
  ];
  for (const [size, unit] of units) {
    if (bytes >= size) {
      const v = bytes / size;
      return `${formatNumber(v >= 100 ? Math.round(v) : Math.round(v * 10) / 10, locale)} ${unit}`;
    }
  }
  return `${formatNumber(Math.max(bytes > 0 ? 1 : 0, Math.round(bytes / 1024)), locale)} kB`;
}

/** Short numbers for bar labels: 950, 12k, 1.4M (12 t., 1,4 milj. are not shorter). */
function compact(n: number, locale: Locale): string {
  return new Intl.NumberFormat(locale === 'en' ? 'en' : locale === 'sv' ? 'sv-FI' : 'fi-FI', {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(n);
}

const fill = (template: string, values: Record<string, string>): string =>
  template.replace(/\{(\w+)\}/g, (m, k: string) => values[k] ?? m);

// --- The database diagram -----------------------------------------------------

// The inventory's counts by the table they count.
const TABLE_OF: Record<keyof Words['nodes'], string> = {
  regions: 'organisation',
  bodies: 'body',
  meetings: 'meeting',
  files: 'document',
  items: 'agenda_item',
  votes: 'vote',
  ballots: 'ballot',
  people: 'person',
  parties: 'party',
};

function tableFacts(inv: Inventory, w: Words): TableFacts {
  const n: Record<keyof Words['nodes'], number> = {
    regions: inv.organisations,
    bodies: inv.bodies,
    meetings: inv.meetings.total,
    files: inv.files.total,
    items: inv.items.total,
    votes: inv.votes.total,
    ballots: inv.ballots.total,
    people: inv.people,
    parties: inv.parties,
  };
  const out: TableFacts = {};
  for (const [id, table] of Object.entries(TABLE_OF) as [keyof Words['nodes'], string][]) {
    out[table] = { n: n[id], tip: `${w.nodes[id].name}: ${w.nodes[id].tip}` };
  }
  return out;
}

// --- The amounts table -----------------------------------------------------------

function countCells(row: CountRow, keys: string[], locale: Locale): SafeHtml {
  const max = Math.max(1, ...keys.map((k) => row.by[k] ?? 0));
  return html`${keys.map((k) => {
    const v = row.by[k] ?? 0;
    return html`<td class="num inv-cell" data-sort="${v}"><span class="inv-bar" style="width:${fix((v / max) * 100)}%"></span><span class="inv-v">${v === 0 ? '–' : formatNumber(v, locale)}</span></td>`;
  })}<td class="num inv-total">${formatNumber(row.total, locale)}</td>`;
}

function amountsTable(inv: Inventory, locale: Locale, words: Words): SafeHtml {
  const keys = inv.groups.map(groupKey);
  const groupName = (k: string): string => (words.groups as Record<string, string>)[k] ?? k;
  const row = (label: string, r: CountRow, sub = false): SafeHtml | null =>
    r.total === 0 && sub ? null : html`<tr${sub ? html` class="inv-sub"` : ''}><th scope="row">${label}</th>${countCells(r, keys, locale)}</tr>\n`;
  const years = html`<tr class="inv-years"><th scope="row">${words.rows.years}</th>${keys.map((k) => {
    const s = inv.years[k];
    return html`<td class="num">${s ? (s.first === s.last ? String(s.first) : `${s.first}–${s.last}`) : '–'}</td>`;
  })}<td class="num">${inv.byYear.years.length > 0 ? `${inv.byYear.years[0]}–${inv.byYear.years.at(-1)}` : '–'}</td></tr>\n`;
  const sourcesUsed = ITEM_SOURCES.filter((s) => inv.itemsBySource[s].total > 0);
  return html`<div class="scroll">
<table class="inv-table">
<thead>
<tr><th scope="col">${words.record}</th>${keys.map((k) => html`<th scope="col" class="num">${groupName(k)}</th>`)}<th scope="col" class="num">${words.total}</th></tr>
</thead>
<tbody>
${years}${row(words.rows.meetings, inv.meetings)}${row(words.rows.files, inv.files)}${DOC_KINDS.map((d) => row(words.docKinds[d], inv.documents[d], true))}${
    inv.missing.total > 0 ? row(words.rows.missing, inv.missing, true) : null
  }${row(words.rows.items, inv.items)}${
    sourcesUsed.length > 1 ? sourcesUsed.map((s) => row(words.itemSources[s], inv.itemsBySource[s], true)) : null
  }${row(words.rows.candidates, inv.candidates, true)}${row(words.rows.votes, inv.votes)}${row(words.rows.namedVotes, inv.namedVotes, true)}${row(words.rows.ballots, inv.ballots)}</tbody>
</table>
</div>`;
}

// --- By year -------------------------------------------------------------------------

function yearChart(inv: Inventory, measure: YearMeasure, locale: Locale, words: Words): SafeHtml {
  const years = inv.byYear.years;
  const per = inv.byYear.measures[measure];
  const totals = years.map((y) => Object.values(per[y] ?? {}).reduce((a, b) => a + b, 0));
  const max = Math.max(1, ...totals);
  const W = 320;
  const TOP = 16;
  const PLOT = 96;
  const AXIS = 18;
  const step = W / Math.max(1, years.length);
  const barW = Math.min(36, step * 0.62);
  const keys = inv.groups.map(groupKey);
  const groupName = (k: string): string => (words.groups as Record<string, string>)[k] ?? k;
  const bars = years.map((y, i) => {
    const total = totals[i]!;
    const h = total === 0 ? 0 : Math.max(2, (total / max) * PLOT);
    const cx = step * i + step / 2;
    const split = keys
      .filter((k) => (per[y]?.[k] ?? 0) > 0)
      .map((k) => `\n${groupName(k)}: ${formatNumber(per[y]![k]!, locale)}`)
      .join('');
    const tip = `${y}: ${formatNumber(total, locale)}${keys.length > 1 ? split : ''}`;
    return html`<g class="inv-year"><title>${tip}</title>
<rect class="inv-hit" x="${fix(step * i)}" y="0" width="${fix(step)}" height="${TOP + PLOT}"></rect>
${h > 0 && html`<path class="inv-col" d="M${fix(cx - barW / 2)} ${TOP + PLOT} V${fix(TOP + PLOT - h + 3)} q0 -3 3 -3 H${fix(cx + barW / 2 - 3)} q3 0 3 3 V${TOP + PLOT} z"></path>`}
${total > 0 && html`<text class="inv-col-label" x="${fix(cx)}" y="${fix(TOP + PLOT - h - 4)}" text-anchor="middle">${compact(total, locale)}</text>`}
<text class="cov-axis" x="${fix(cx)}" y="${TOP + PLOT + 14}" text-anchor="middle">${years.length > 8 ? `’${String(y).slice(2)}` : String(y)}</text></g>`;
  });
  const height = TOP + PLOT + AXIS;
  const title = words.measures[measure];
  return html`<figure class="inv-small">
<figcaption>${title}</figcaption>
<svg viewBox="0 0 ${W} ${height}" width="${W}" height="${height}" role="img" aria-label="${title}">
<line class="cov-axis-line" x1="0" x2="${W}" y1="${TOP + PLOT}" y2="${TOP + PLOT}"></line>
${bars}
</svg>
</figure>`;
}

// --- Sizes -------------------------------------------------------------------------------

interface SizeBar {
  label: string;
  bytes: number;
  files: number | null;
}

function sizeBars(groups: { heading: string; bars: SizeBar[] }[], locale: Locale, words: Words): SafeHtml {
  const max = Math.max(1, ...groups.flatMap((g) => g.bars.map((b) => b.bytes)));
  return html`${groups
    .filter((g) => g.bars.length > 0)
    .map(
      (g) => html`<p class="inv-size-heading">${g.heading}</p>
<ul class="inv-sizes">
${g.bars.map(
  (b) => html`<li><span class="inv-size-label">${b.label}</span><span class="inv-size-track"><span class="inv-bar" style="width:${fix(Math.max(0.4, (b.bytes / max) * 100))}%"></span></span><span class="inv-size-value">${bytesText(b.bytes, locale)}${
    b.files !== null ? html`<span class="muted"> · ${fill(words.filesCount, { n: formatNumber(b.files, locale) })}</span>` : ''
  }</span></li>\n`,
)}</ul>
`,
    )}`;
}

function sizesSection(inv: Inventory, dumps: Manifest | null | undefined, locale: Locale, words: Words): SafeHtml {
  const s = inv.sizes;
  const known = (r: SizeRow): boolean => r.files > 0;
  const types: SizeBar[] = FILE_TYPES.filter((t) => known(s.types[t])).map((t) => ({
    label: words.types[t],
    bytes: s.types[t].bytes,
    files: s.types[t].files,
  }));
  const bodies: SizeBar[] = inv.groups
    .map(groupKey)
    .filter((k) => s.groups[k] && known(s.groups[k]))
    .map((k) => ({ label: (words.groups as Record<string, string>)[k] ?? k, bytes: s.groups[k]!.bytes, files: s.groups[k]!.files }));
  const published: SizeBar[] = [];
  if (s.database) published.push({ label: words.database, bytes: s.database.bytes, files: null });
  const dumpFiles = dumps?.files.filter((f) => !f.omitted) ?? [];
  if (dumpFiles.length > 0) {
    published.push({ label: words.openData, bytes: dumpFiles.reduce((a, f) => a + f.bytes, 0), files: dumpFiles.length });
  }
  const tables = s.database?.tables.filter((t) => t.bytes > 0).slice(0, 5) ?? [];
  const [tablesBefore, tablesAfter] = words.tables.split('{list}');
  return html`<div class="inv-sizes-block">
${sizeBars(
  [
    { heading: words.byType, bars: types },
    { heading: words.byGroup, bars: bodies.length > 1 ? bodies : [] },
    { heading: words.published, bars: published },
  ],
  locale,
  words,
)}${s.unsized > 0 && html`<p class="muted">${fill(words.unsized, { n: formatNumber(s.unsized, locale) })}</p>\n`}${
    tables.length > 0 &&
    html`<p class="muted">${tablesBefore}${tables.map(
      (t, i) => html`${i > 0 ? ', ' : ''}<code>${t.name}</code> ${bytesText(t.bytes, locale)}`,
    )}${tablesAfter ?? ''}</p>\n`
  }</div>`;
}

/** Everything under the coverage timeline: headings h4, as parts of the Coverage section. */
export function inventorySection(inv: Inventory, dumps: Manifest | null | undefined, locale: Locale, schema?: SchemaFile | null): SafeHtml {
  const words = getDictionary(locale).about.inventory;
  const measures = YEAR_MEASURES.filter((m) => inv.byYear.years.some((y) => Object.keys(inv.byYear.measures[m][y] ?? {}).length > 0));
  return html`<div class="prose">
<h4 id="coverage-structure">${words.structureHeading}</h4>
<p>${words.structureIntro}</p>
</div>
${schema && figureCard(schemaFigure(schema, tableFacts(inv, words), locale, words.structureHeading), locale, { label: words.structureHeading, kind: 'drawing' })}
<div class="prose">
<h4 id="coverage-amounts">${words.amountsHeading}</h4>
<p>${words.amountsIntro}</p>
</div>
${figureCard(amountsTable(inv, locale, words), locale, { label: words.amountsHeading, kind: 'table' })}
${
  measures.length > 0 &&
  html`<div class="prose">
<h4 id="coverage-years">${words.yearsHeading}</h4>
<p>${words.yearsIntro}</p>
</div>
${figureCard(html`<div class="inv-years-grid">
${measures.map((m) => yearChart(inv, m, locale, words))}
</div>`, locale, { label: words.yearsHeading, kind: 'table' })}
`
}<div class="prose">
<h4 id="coverage-sizes">${words.sizesHeading}</h4>
<p>${words.sizesIntro}</p>
</div>
${sizesSection(inv, dumps, locale, words)}`;
}
