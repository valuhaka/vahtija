import { formatDate, formatNumber, getDictionary, localisedName, type Locale } from '../i18n/index.ts';
import { PLATFORM_NAMES, SOURCES_FILE, type CountySource, type SourceStatus } from '../sources.ts';
import type { Manifest } from '../dumps.ts';
import type { Coverage } from '../coverage.ts';
import { coverageFigure } from './coverage.ts';
import type { Inventory } from '../inventory.ts';
import { inventorySection } from './inventory.ts';
import { figureCard } from './figure-card.ts';
import type { SchemaFile } from './schema-figure.ts';
import { html, raw, type SafeHtml } from './html.ts';
import { REPOSITORY, aboutPath, layout, regionPath } from './layout.ts';

export interface AboutData {
  /** The wellbeing-county rows of sources.yaml; null when the file was not found. */
  counties: readonly CountySource[] | null;
  /** Meetings stored per source (sourceKey: organisation slug and body); null when no database was reachable. */
  meetings: ReadonlyMap<string, number> | null;
  /** Organisation slugs that have a region page. */
  regions: ReadonlySet<string>;
  /** The open data files written by this build (src/dumps.ts); null or absent without data. */
  dumps?: Manifest | null;
  /** The coverage timeline (src/coverage.ts); null or absent without data. */
  coverage?: Coverage | null;
  /** The record types, counts and sizes under the timeline (src/inventory.ts); null or absent without data. */
  inventory?: Inventory | null;
  /** The database's tables for the diagram, from data/schema.json (`just site figures`); null or absent without it. */
  schema?: SchemaFile | null;
  /** URL of the author's photo as a local thumbnail; the full photo on the author's site when absent. */
  authorPhoto?: string;
}

/** File size for people: 3.4 MB, 120 kB. */
function fileSize(bytes: number, locale: Locale): string {
  return bytes >= 1024 * 1024
    ? `${formatNumber(Math.round((bytes / 1024 / 1024) * 10) / 10, locale)} MB`
    : `${formatNumber(Math.max(1, Math.round(bytes / 1024)), locale)} kB`;
}

/** The open data files, linked, with their size. */
function dataSection(manifest: Manifest, locale: Locale): SafeHtml {
  const a = getDictionary(locale).about;
  const [before, after] = a.dataFormats.split('{index}');
  const [licBefore, licAfter] = a.dataLicense.split('{license}');
  const files = manifest.files.filter((f) => !f.omitted);
  return html`<section id="open-data" class="prose" aria-labelledby="open-data-heading">
<h2 id="open-data-heading">${a.openDataHeading}</h2>
<p>${a.data}</p>
<ul class="data-files">
${files.map(
  (f) => html`<li><a href="/data/${f.path}" download><code>${f.path}</code></a> <span class="muted">${
    f.rows === null ? '' : `${formatNumber(f.rows, locale)} ${a.dataRows}, `
  }${fileSize(f.bytes, locale)}</span></li>
`,
)}</ul>
<p class="muted">${before}<a href="/data/index.json"><code>index.json</code></a>${after ?? ''}</p>
<p>${a.api}</p>
<p class="muted">${licBefore}<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="license external">CC BY 4.0</a>${licAfter ?? ''}</p>
</section>
`;
}

/** The host (and port) of a URL, for a short link text. */
function host(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function statusText(status: SourceStatus, locale: Locale): string {
  const t = getDictionary(locale).about;
  return { collected: t.collected, robots: t.robots, unsupported: t.unsupported, disabled: t.disabled }[status];
}

/** The key of AboutData.meetings: a county's slug and the body's Finnish name. */
export function sourceKey(org: string, body_fi: string): string {
  return `${org}\u0000${body_fi}`;
}

function sourcesTable(data: AboutData, counties: readonly CountySource[], locale: Locale): SafeHtml {
  const t = getDictionary(locale).about;
  return html`<div class="scroll">
<table class="sortable sources-table">
<thead>
<tr>
<th scope="col" data-type="text">${t.county}</th>
<th scope="col" data-type="text">${t.body}</th>
<th scope="col" data-type="text">${t.platform}</th>
<th scope="col" data-type="text">${t.source}</th>
<th scope="col" data-type="text">${t.since}</th>
${data.meetings && html`<th scope="col" class="num" data-type="number">${t.meetings}</th>\n`}<th scope="col" data-type="text">${t.status}</th>
</tr>
</thead>
<tbody>
${counties.map((c) => {
  const name = localisedName({ name_fi: c.name_fi, name_sv: c.name_sv }, locale);
  const count = data.meetings?.get(sourceKey(c.org, c.body_fi)) ?? 0;
  return html`<tr${c.status === 'collected' ? '' : raw(' class="off"')}>
<td>${data.regions.has(c.org) ? html`<a href="${regionPath(locale, c.org)}">${name}</a>` : name}</td>
<td>${localisedName({ name_fi: c.body_fi, name_sv: c.body_sv }, locale)}</td>
<td>${PLATFORM_NAMES[c.platform] ?? c.platform}</td>
<td><a href="${c.url}" target="_blank" rel="external">${host(c.url)}</a></td>
<td data-sort="${c.since ?? ''}">${c.since ? formatDate(c.since, locale) : ''}</td>
${data.meetings && html`<td class="num" data-sort="${count}">${formatNumber(count, locale)}</td>\n`}<td>${statusText(c.status, locale)}</td>
</tr>
`;
})}</tbody>
</table>
</div>`;
}

/** The author's site and photo (hosted there). */
export const AUTHOR_SITE = 'https://luka.ainias.net';
export const AUTHOR_PHOTO = 'https://luka.ainias.net/luka534.jpeg';
/** The thumbnail `just site images` makes of it, in static/about/ (scripts/images.ts). */
export const AUTHOR_THUMBNAIL = 'author-240.jpg';

interface TocEntry {
  id: string;
  label: string;
  children?: readonly TocEntry[];
}

/** The contents box: top left beside the text on a wide screen, above it on a narrow one. */
function toc(entries: readonly TocEntry[], label: string): SafeHtml {
  const list = (items: readonly TocEntry[]): SafeHtml =>
    html`<ol>
${items.map((e) => html`<li><a href="#${e.id}">${e.label}</a>${e.children && list(e.children)}</li>\n`)}</ol>`;
  return html`<nav class="toc" aria-labelledby="toc-heading">
<p id="toc-heading" class="toc-title">${label}</p>
${list(entries)}
</nav>`;
}

/**
 * The About page in three parts, with a contents box like Wikipedia's or
 * gwern.net's: the author, the data (where it comes from, how votes are
 * extracted, the county sources table, the source code) and the ranking
 * (how interestingness is worked out; src/interest.ts).
 */
export function renderAbout(locale: Locale, data: AboutData): string {
  const t = getDictionary(locale);
  const a = t.about;
  const fileLink = html`<a href="${REPOSITORY}/blob/master/${SOURCES_FILE}" target="_blank" rel="external"><code>${SOURCES_FILE}</code></a>`;
  const [before, after] = a.tableNote.split('{file}');
  const [introBefore, introAfter] = a.intro.split('{link}');
  const entries: TocEntry[] = [
    { id: 'author', label: a.authorHeading },
    {
      id: 'data',
      label: a.dataHeading,
      children: [
        ...(data.coverage
          ? [
              {
                id: 'coverage',
                label: a.coverageHeading,
                children: data.inventory
                  ? [
                      { id: 'coverage-structure', label: a.inventory.structureHeading },
                      { id: 'coverage-amounts', label: a.inventory.amountsHeading },
                      { id: 'coverage-sizes', label: a.inventory.sizesHeading },
                    ]
                  : undefined,
              },
            ]
          : []),
        { id: 'data-sources', label: a.sourcesHeading },
        { id: 'data-extraction', label: a.extractionHeading },
        { id: 'data-collection', label: a.politeHeading },
        ...(data.counties ? [{ id: 'sources', label: a.countiesHeading }] : []),
        { id: 'code', label: a.codeHeading },
      ],
    },
    ...(data.dumps ? [{ id: 'open-data', label: a.openDataHeading }] : []),
    { id: 'ranking', label: a.rankingHeading },
    { id: 'images', label: a.imagesHeading },
  ];
  const body = html`<div class="about-layout">
${toc(entries, a.contents)}
<article class="about-body">
<h1>${a.title}</h1>
<p class="lead">${introBefore}<a href="https://howtheyvote.eu" target="_blank" rel="external">HowTheyVote.eu</a>${introAfter ?? ''}</p>
<section id="author" class="prose" aria-labelledby="author-heading">
<h2 id="author-heading">${a.authorHeading}</h2>
<div class="author">
<a href="${AUTHOR_SITE}" target="_blank" rel="external"><img class="author-photo" src="${data.authorPhoto ?? AUTHOR_PHOTO}" alt="Luka Ainias" width="120" height="120" loading="lazy"></a>
<div>
<p><a href="${AUTHOR_SITE}" target="_blank" rel="external">${a.author}</a></p>
<p>${a.contact}</p>
</div>
</div>
</section>
<section id="data" aria-labelledby="data-heading">
<h2 id="data-heading">${a.dataHeading}</h2>
${
  data.coverage &&
  html`<div class="prose">
<h3 id="coverage">${a.coverageHeading}</h3>
<p>${a.coverageIntro.replace('{date}', formatDate(data.coverage.asOf, locale))}</p>
</div>
${coverageFigure(data.coverage, locale)}
${data.inventory && inventorySection(data.inventory, data.dumps, locale, data.schema)}
`
}<div class="prose">
<h3 id="data-sources">${a.sourcesHeading}</h3>
<p>${a.parliament}</p>
<p>${a.councils}</p>
<p>${a.elections}</p>
<h3 id="data-extraction">${a.extractionHeading}</h3>
<p>${a.extraction}</p>
<p>${a.checks}</p>
<h3 id="data-collection">${a.politeHeading}</h3>
<p>${a.polite}</p>
</div>
${
  data.counties &&
  html`<h3 id="sources">${a.countiesHeading}</h3>
${figureCard(sourcesTable(data, data.counties, locale), locale, { label: a.countiesHeading, kind: 'table' })}
<p class="muted table-note">${before}${fileLink}${after ?? ''}</p>
`
}<div class="prose">
<h3 id="code">${a.codeHeading}</h3>
<p>${a.code} <a href="${REPOSITORY}" target="_blank" rel="external">github.com/valuhaka/vahti</a></p>
</div>
</section>
${data.dumps && dataSection(data.dumps, locale)}
<section id="ranking" class="prose" aria-labelledby="ranking-heading">
<h2 id="ranking-heading">${a.rankingHeading}</h2>
<p>${a.rankingIntro}</p>
<ul class="ranking-parts">
<li>${a.rankingClose}</li>
<li>${a.rankingSplit}</li>
<li>${a.rankingNew}</li>
</ul>
<p class="formula">${a.rankingFormula}</p>
<p>${a.rankingNote}</p>
</section>
<section id="images" aria-labelledby="images-heading">
<h2 id="images-heading">${a.imagesHeading}</h2>
${figureCard(
  html`<div class="scroll">
<table class="image-sources">
<thead><tr>${a.images.columns.map((c) => html`<th scope="col">${c}</th>`)}</tr></thead>
<tbody>
${a.images.rows.map(([what, source]) => html`<tr><td>${what}</td><td>${source}</td></tr>\n`)}</tbody>
</table>
</div>`,
  locale,
  { label: a.imagesHeading, kind: 'table' },
)}
</section>
</article>
</div>`;
  return layout({
    locale,
    title: a.title,
    body,
    description: getDictionary(locale).seo.about,
    scripts: [...(data.counties ? ['table-sort'] : []), 'figure-card'],
    pathFor: aboutPath,
  });
}
