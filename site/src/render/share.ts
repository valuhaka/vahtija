/**
 * The share box of a vote, representative, party or council page: one
 * button ("Jaa" above "Viittaa", the share symbol beside them) that opens a
 * dialog with four tabs:
 *
 *   Jaa      the permanent link to copy, and the services to share it to;
 *            on a phone the system's own share sheet instead
 *   Viittaa  the citation in APA 7, Chicago, MLA 9, Harvard, Vancouver,
 *            BibTeX and RIS, to copy or download: a vote as a decision of
 *            its body, any other page as a page of Vahti's database
 *   Upota    an iframe of the page's embed page (renderVoteEmbed in
 *            src/render/vote-page.ts, src/render/embed.ts), in the views
 *            it offers, with a live preview
 *   Lataa    the page's table as CSV and its record as JSON (src/api.ts),
 *            and the whole open data
 *
 * The search page (src/render/search-page.ts) has the same four tabs for
 * the search as it stands when the box opens: the link with a picture of
 * how it shows when shared, the results cited as a database search, an
 * iframe of the results (src/render/search-embed.ts), and the results as
 * a table (src/client/search-page.ts makes the file).
 *
 * Everything is in the page; src/client/share.ts opens the dialog, swaps
 * the tabs and copies. Without JavaScript the button stays hidden. Every
 * service link is a plain share address of that service: nothing is
 * loaded from them until the reader clicks, and nothing is counted.
 */
import { formatDate, getDictionary, type Locale } from '../i18n/index.ts';
import { html, raw, type SafeHtml } from './html.ts';

/** What a citation names. Strings are plain text. */
export interface CiteParts {
  /** Who decided: "Eduskunta", "Pirkanmaan hyvinvointialue". */
  org: string;
  /** The body that voted: "Täysistunto", "Aluevaltuusto". */
  body: string;
  /** The meeting's date, YYYY-MM-DD. */
  date: string;
  /** The matter, with its § where it has one. */
  title: string;
  seq: number;
  uuid: string;
  /** The vote page's absolute address. */
  url: string;
}

/** What a citation of any other page names: a page of Vahti's database. Strings are plain text. */
export interface PageCiteParts {
  /** The page's subject: "Sanna Marin", "Kansallinen Kokoomus", "Tampere". */
  title: string;
  /** The file names' and the BibTeX key's part: the page's slug. */
  key: string;
  /** The page's absolute address. */
  url: string;
}

/** One view of an embed: its ?v= value, its label and its iframe height in pixels. */
export interface EmbedViewOption {
  id: string;
  label: string;
  height: number;
}

export interface Embed {
  /** The embed page's absolute address, without a view. */
  url: string;
  /** The first is the default. */
  views: readonly EmbedViewOption[];
}

export interface Download {
  label: string;
  /** A link to a file; or, with `action`, a button the page's own script makes the file for (data-download="<action>"). */
  links: readonly { label: string; href?: string; download?: string; action?: string }[];
}

export interface ShareBox {
  /** The page's absolute address and its name, for the share tab. */
  url: string;
  title: string;
  /** The dialog's heading; "Jaa" when left out. */
  heading?: string;
  /** The link preview's picture (og:image): shown in the share tab as the link will show when shared. */
  preview?: string;
  /** Each tab below is left out when its part is. */
  cite?: CiteParts | PageCiteParts;
  /** Citations made elsewhere (searchCitations), in place of `cite`'s; `citeFile` names their .bib and .ris. */
  citations?: Record<CiteStyle, SafeHtml>;
  citeFile?: string;
  embed?: Embed;
  /** An embed that follows the page's address (the search's results): its address and iframe height, in place of `embed`. */
  liveEmbed?: { url: string; height: number };
  downloads?: readonly Download[];
  /**
   * The page's address changes as the reader uses it (the search page's
   * ?q=): the share tab then shares the address as it is when the box opens,
   * and the embed code and citations follow it. `name` is the page's name
   * then: `of` with {q} for the query, `none` without one; the page's script
   * puts the query in the dialog's data-query.
   */
  live?: boolean | { of: string; none: string; suffix: string };
}

export const CITE_STYLES = ['APA 7', 'Chicago', 'MLA 9', 'Harvard', 'Vancouver', 'BibTeX', 'RIS'] as const;
export type CiteStyle = (typeof CITE_STYLES)[number];

/** The view an embed shows, as its ?v= value. */
export const EMBED_VIEWS = ['parties', 'result', 'ballots'] as const;
export type EmbedView = (typeof EMBED_VIEWS)[number];
/** Each view's iframe height, in pixels: what it needs at 600px wide, with room to spare. */
export const EMBED_HEIGHTS: Record<EmbedView, number> = { parties: 290, result: 230, ballots: 360 };

/** A vote's embed views, labelled in the page's language. */
export function voteEmbedViews(locale: Locale): EmbedViewOption[] {
  const t = getDictionary(locale).share;
  const labels: Record<EmbedView, string> = { parties: t.viewParties, result: t.viewResult, ballots: t.viewBallots };
  return EMBED_VIEWS.map((id) => ({ id, label: labels[id], height: EMBED_HEIGHTS[id] }));
}

const capital = (s: string) => s.charAt(0).toLocaleUpperCase() + s.slice(1);
const lower = (s: string, locale: Locale) => s.toLocaleLowerCase(locale);
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const bibEscape = (s: string) => s.replace(/[{}\\]/g, '').replace(/([&%$#_])/g, '\\$1');

/**
 * A citation in each style, as HTML (italics where the style has them). The
 * access date is `accessed` (YYYY-MM-DD) inside `<span data-today>`, which
 * the reader's browser sets to their own day.
 */
export function citations(parts: CiteParts, locale: Locale, accessed: string): Record<CiteStyle, SafeHtml> {
  const t = getDictionary(locale).share;
  const date = formatDate(parts.date, locale);
  const year = parts.date.slice(0, 4);
  const day = raw(`<span data-today="${accessed}">${esc(formatDate(accessed, locale))}</span>`);
  const iso = raw(`<span data-today-iso="${accessed}">${accessed}</span>`);
  const name = `${parts.title}, ${t.vote} ${parts.seq}`;
  const where = `${parts.body} ${date}`;
  const { org, url } = parts;
  const bare = url.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const retrieved = t.retrieved.split(/(\{date\}|\{url\})/).map((p) => (p === '{date}' ? day : p === '{url}' ? url : p));
  const key = `vahti-${parts.uuid.slice(0, 8)}`;
  return {
    'APA 7': html`${org}. (${year}). <i>${name}</i> [${t.kind.replace('{body}', lower(parts.body, locale))} ${date}]. äänestykset.fi. ${retrieved}`,
    Chicago: html`${org}. “${name}.” ${where}. äänestykset.fi. ${t.accessed} ${day}. ${url}.`,
    'MLA 9': html`${org}. “${name}.” <i>äänestykset.fi</i>, ${date}, ${bare}. ${t.accessed} ${day}.`,
    Harvard: html`${org} (${year}) <i>${name}</i>. ${where}. äänestykset.fi. ${t.available}: ${url} (${t.accessed}: ${day}).`,
    Vancouver: html`${org}. ${name} [${t.online}]. ${where}. äänestykset.fi; ${year} [${lower(t.accessed, locale)} ${day}]. ${t.available}: ${url}`,
    BibTeX: html`<pre>@misc{${key},
  author       = {{${bibEscape(org)}}},
  title        = {${bibEscape(name)}},
  howpublished = {äänestykset.fi},
  note         = {${bibEscape(where)}},
  year         = {${year}},
  url          = {${url}},
  urldate      = {${iso}}
}</pre>`,
    RIS: html`<pre>TY  - DATA
AU  - ${org}
TI  - ${name}
DA  - ${parts.date.replaceAll('-', '/')}
PB  - äänestykset.fi
N1  - ${where}
UR  - ${url}
Y2  - ${iso}
ID  - ${parts.uuid}
ER  - </pre>`,
  };
}

/**
 * A citation of a representative's, party's or council's page in each
 * style: the page as a record of Vahti's database, dated by the reader's
 * own access day (the page changes as new minutes come in), the year by
 * the build's.
 */
export function pageCitations(parts: PageCiteParts, locale: Locale, accessed: string): Record<CiteStyle, SafeHtml> {
  const t = getDictionary(locale).share;
  const site = getDictionary(locale).site.name;
  const year = accessed.slice(0, 4);
  const day = raw(`<span data-today="${accessed}">${esc(formatDate(accessed, locale))}</span>`);
  const iso = raw(`<span data-today-iso="${accessed}">${accessed}</span>`);
  const { title, url } = parts;
  const bare = url.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const retrieved = t.retrieved.split(/(\{date\}|\{url\})/).map((p) => (p === '{date}' ? day : p === '{url}' ? url : p));
  const key = `vahti-${parts.key}`;
  return {
    'APA 7': html`${site}. (${year}). <i>${title}</i> [${t.database}]. ${retrieved}`,
    Chicago: html`${site}. “${title}.” ${t.database}. ${t.accessed} ${day}. ${url}.`,
    'MLA 9': html`“${title}.” <i>${site}</i>, ${year}, ${bare}. ${t.accessed} ${day}.`,
    Harvard: html`${site} (${year}) <i>${title}</i>. ${t.available}: ${url} (${t.accessed}: ${day}).`,
    Vancouver: html`${site}. ${title} [${t.online}]. ${site}; ${year} [${lower(t.accessed, locale)} ${day}]. ${t.available}: ${url}`,
    BibTeX: html`<pre>@misc{${key},
  author       = {{${bibEscape(site)}}},
  title        = {${bibEscape(title)}},
  howpublished = {${bibEscape(t.database)}},
  year         = {${year}},
  url          = {${url}},
  urldate      = {${iso}}
}</pre>`,
    RIS: html`<pre>TY  - DBASE
AU  - ${site}
TI  - ${title}
PY  - ${year}
UR  - ${url}
Y2  - ${iso}
ID  - ${parts.key}
ER  - </pre>`,
  };
}

/**
 * A search's results cited as a database search: the site is the author and
 * the publisher, the name says what was searched, and the year and date are
 * the reader's day. The name (`<span data-live-name>`) and the address
 * (`<span data-live-url>`) follow the search when the box opens
 * (src/client/share.ts).
 */
export function searchCitations(locale: Locale, url: string, accessed: string): Record<CiteStyle, SafeHtml> {
  const t = getDictionary(locale);
  const s = t.share;
  const site = t.site.name;
  const kind = t.searchPage.citeKind;
  const year = raw(`<span data-today-year="${accessed.slice(0, 4)}">${accessed.slice(0, 4)}</span>`);
  const day = raw(`<span data-today="${accessed}">${esc(formatDate(accessed, locale))}</span>`);
  const iso = raw(`<span data-today-iso="${accessed}">${accessed}</span>`);
  const name = raw(`<span data-live-name>${esc(t.searchPage.results)}</span>`);
  const link = raw(`<span data-live-url>${esc(url)}</span>`);
  const bare = raw(`<span data-live-url data-bare>${esc(url.replace(/^https?:\/\//, ''))}</span>`);
  const retrieved = s.retrieved.split(/(\{date\}|\{url\})/).map((p) => (p === '{date}' ? day : p === '{url}' ? link : p));
  return {
    'APA 7': html`${site}. (${year}). <i>${name}</i> [${kind}]. ${retrieved}`,
    Chicago: html`${site}. “${name}.” ${kind}. ${s.accessed} ${day}. ${link}.`,
    'MLA 9': html`“${name}.” <i>${site}</i>, ${day}, ${bare}.`,
    Harvard: html`${site} (${year}) <i>${name}</i>. ${kind}. ${s.available}: ${link} (${s.accessed}: ${day}).`,
    Vancouver: html`${site}. ${name} [${s.online}]. ${site}; ${year} [${lower(s.accessed, locale)} ${day}]. ${s.available}: ${link}`,
    BibTeX: html`<pre>@misc{vahti-search,
  author       = {{${site}}},
  title        = {${name}},
  howpublished = {${kind}},
  year         = {${year}},
  url          = {${link}},
  urldate      = {${iso}}
}</pre>`,
    RIS: html`<pre>TY  - DBASE
AU  - ${site}
TI  - ${name}
PY  - ${year}
PB  - ${site}
UR  - ${link}
Y2  - ${iso}
ER  - </pre>`,
  };
}

const isVote = (cite: CiteParts | PageCiteParts): cite is CiteParts => 'seq' in cite;

const ICON_PATHS: Record<string, string> = {
  share:
    '<circle cx="15" cy="4.5" r="2.5"/><circle cx="5" cy="10" r="2.5"/><circle cx="15" cy="15.5" r="2.5"/><path d="M7.2 8.8l5.6-3.1M7.2 11.2l5.6 3.1" stroke="currentColor" stroke-width="1.6" fill="none"/>',
  x: '<path d="M3 3h4.2l3.3 4.6L14.6 3H17l-5.4 6.2L17.5 17h-4.2l-3.6-5-4.4 5H3l5.8-6.6z"/>',
  linkedin:
    '<path fill-rule="evenodd" d="M3 3h14v14H3zM5.5 8v6.5h2V8zm1-3.2a1.1 1.1 0 100 2.2 1.1 1.1 0 000-2.2zM9 8v6.5h2v-3.4c0-1 .5-1.5 1.2-1.5s1.1.5 1.1 1.5v3.4h2v-3.9c0-1.9-1-2.7-2.3-2.7-1 0-1.6.5-2 1V8z"/>',
  mastodon:
    '<path d="M16.6 6.4c0-3-2-3.9-2-3.9-1-.5-2.8-.7-4.6-.7S6.4 2 5.4 2.5c0 0-2 .9-2 3.9 0 3.5-.2 7.7 3.3 8.6 1.3.3 2.4.4 3.3.4 1.6-.1 2.5-.6 2.5-.6v-1.2s-1.2.4-2.5.3c-1.3 0-2.6-.1-2.8-1.7v-.4s1.2.3 2.8.4c.9 0 1.8 0 2.7-.1 1.8-.2 3.3-1.3 3.5-2.2.4-1.4.4-3.5.4-3.5zM14 10.6h-1.6V6.8c0-.8-.3-1.2-1-1.2-.8 0-1.1.5-1.1 1.4v2h-1.6V7c0-.9-.4-1.4-1.1-1.4s-1 .4-1 1.2v3.8H5V6.7c0-.8.2-1.4.6-1.9.4-.4 1-.7 1.6-.7.8 0 1.4.3 1.8.9l.4.7.4-.7c.4-.6 1-.9 1.8-.9.6 0 1.2.2 1.6.7.4.5.6 1.1.6 1.9z"/>',
  bluesky:
    '<path d="M5.4 3.6C7.3 5 9.3 7.9 10 9.4c.7-1.5 2.7-4.4 4.6-5.8 1.4-1 3.6-1.8 3.6.7 0 .5-.3 4.2-.5 4.8-.6 2.1-2.8 2.7-4.8 2.3 3.5.6 4.3 2.6 2.4 4.5-3.7 3.7-5.3-.9-5.7-2.1L10 13l-.1.4c-.4 1.2-2 5.8-5.7 2.1-1.9-1.9-1-3.9 2.4-4.5-2 .4-4.2-.2-4.8-2.3-.2-.6-.5-4.3-.5-4.8 0-2.5 2.2-1.7 3.6-.7z"/>',
  facebook:
    '<path d="M11.2 18v-7h2.3l.4-2.8h-2.7V6.5c0-.8.2-1.3 1.4-1.3H14V2.7c-.3 0-1.1-.1-2.1-.1-2.1 0-3.5 1.3-3.5 3.6v2H6.1V11h2.3v7z"/>',
  whatsapp:
    '<path d="M10 2a8 8 0 00-6.9 12L2 18l4.1-1.1A8 8 0 1010 2zm0 14.5a6.5 6.5 0 01-3.4-1l-.2-.1-2.4.6.6-2.4-.2-.2A6.5 6.5 0 1110 16.5zm3.6-4.9c-.2-.1-1.2-.6-1.4-.6s-.3-.1-.4.1l-.6.8c-.1.1-.2.2-.4.1a5.3 5.3 0 01-2.6-2.3c-.2-.3.2-.3.6-1 .1-.1 0-.2 0-.3l-.6-1.5c-.2-.4-.3-.3-.4-.3h-.4a.8.8 0 00-.6.3 2.4 2.4 0 00-.7 1.8 4.2 4.2 0 00.9 2.2 9.5 9.5 0 003.7 3.2c1.4.6 1.9.6 2.6.5a2.2 2.2 0 001.4-1c.2-.5.2-.9.1-1z"/>',
  telegram:
    '<path d="M17.7 3.3L2.6 9.1c-1 .4-1 1 0 1.3l3.8 1.2 1.5 4.5c.2.5.4.6.8.6.3 0 .5-.1.7-.3l1.9-1.8 3.9 2.9c.7.4 1.2.2 1.4-.7l2.6-12.1c.3-1.1-.4-1.6-1.5-1.4zM7.1 11.3l8.3-5.2c.4-.2.7-.1.4.2l-6.9 6.2-.3 3z"/>',
  email: '<path fill-rule="evenodd" d="M2 4h16v12H2zm1.5 1.5v.3L10 10.4l6.5-4.6v-.3zm13 2.1L10 12.2 3.5 7.6v6.9h13z"/>',
};

export function icon(name: keyof typeof ICON_PATHS | string, size = 16): SafeHtml {
  return raw(`<svg viewBox="0 0 20 20" width="${size}" height="${size}" fill="currentColor" aria-hidden="true">${ICON_PATHS[name]}</svg>`);
}

/** The services to share to, in the order the dialog shows them, with each one's share address. */
export function shareTargets(url: string, title: string, locale: Locale): { id: string; label: string; href: string }[] {
  const u = encodeURIComponent(url);
  const both = encodeURIComponent(`${title} ${url}`);
  const text = encodeURIComponent(title);
  return [
    { id: 'x', label: 'X', href: `https://x.com/intent/post?text=${text}&url=${u}` },
    { id: 'linkedin', label: 'LinkedIn', href: `https://www.linkedin.com/sharing/share-offsite/?url=${u}` },
    // Mastodon has no one address; Share₂Fedi asks for the reader's server.
    { id: 'mastodon', label: 'Mastodon', href: `https://s2f.kytta.dev/?text=${both}` },
    { id: 'bluesky', label: 'Bluesky', href: `https://bsky.app/intent/compose?text=${both}` },
    { id: 'facebook', label: 'Facebook', href: `https://www.facebook.com/sharer/sharer.php?u=${u}` },
    { id: 'whatsapp', label: 'WhatsApp', href: `https://wa.me/?text=${both}` },
    { id: 'telegram', label: 'Telegram', href: `https://t.me/share/url?url=${u}&text=${text}` },
    { id: 'email', label: getDictionary(locale).share.email, href: `mailto:?subject=${text}&body=${both}` },
  ];
}

export function embedCode(embedUrl: string, title: string, view: EmbedViewOption): string {
  return iframeCode(`${embedUrl}?v=${view.id}`, title, view.height);
}

/** The iframe to paste; src/client/share.ts writes the same when the view or the search changes. */
export function iframeCode(src: string, title: string, height: number): string {
  return `<iframe src="${esc(src)}" title="${esc(title)}" width="100%" height="${height}" loading="lazy" style="border:0;max-width:640px"></iframe>`;
}

const dataUri = (type: string, text: string) => `data:${type};charset=utf-8,${encodeURIComponent(text)}`;

/** The button that opens the box, and the box. */
export function shareBox(locale: Locale, box: ShareBox, accessed = new Date().toISOString().slice(0, 10)): SafeHtml {
  const t = getDictionary(locale).share;
  const { cite, embed, liveEmbed, downloads, url, title } = box;
  const cites = box.citations ?? (cite && (isVote(cite) ? citations(cite, locale, accessed) : pageCitations(cite, locale, accessed)));
  const citeFile = box.citeFile ?? (cite && `vahti-${isVote(cite) ? cite.uuid : cite.key}`);
  const live = typeof box.live === 'object' ? box.live : undefined;
  const first = embed?.views[0];
  const shown = [true, !!cites, !!first || !!liveEmbed, !!downloads?.length];
  const tabs = shown.filter(Boolean).length;
  const plain = (h: SafeHtml) =>
    h.__html
      .replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&');
  const tab = (i: number, label: string) =>
    html`<button type="button" role="tab" id="share-tab-${i}" aria-controls="share-panel-${i}" aria-selected="${i === 0 ? 'true' : 'false'}"${
      i === 0 ? '' : raw(' tabindex="-1"')
    } data-tab="${i}">${label}</button>`;
  const panel = (i: number, body: SafeHtml) =>
    html`<div class="share-panel" role="tabpanel" id="share-panel-${i}" aria-labelledby="share-tab-${i}"${i === 0 ? '' : raw(' hidden')}>
${body}
</div>`;
  const labels = [t.share, t.cite, t.embed, t.download];
  const host = url.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  return html`<button type="button" class="share-open${cites ? '' : ' share-open-one'}" hidden data-share-open>${icon('share', 26)}<span class="share-open-labels"><span data-open-tab="0">${t.share}</span>${cites && html`<span data-open-tab="1">${t.cite}</span>`}</span></button>
<dialog class="share-dialog" aria-labelledby="share-heading" data-share-box data-done="${t.copied}"${box.live ? html` data-live-url="${url}" data-live-title="${title}"` : ''}${
    live ? html` data-live-of="${live.of}" data-live-none="${live.none}" data-live-suffix="${live.suffix}"` : ''
  }>
<div class="share-head"><h2 id="share-heading">${box.heading ?? t.share}</h2><button type="button" class="share-close" aria-label="${t.close}" data-share-close>×</button></div>
${tabs > 1 && html`<div class="share-tabs" role="tablist">${labels.map((label, i) => shown[i] && tab(i, label))}</div>`}
${panel(
  0,
  html`${box.preview && html`<a class="share-preview" href="${url}" data-live-href aria-hidden="true" tabindex="-1"><img src="${box.preview}" alt="" width="1200" height="630" loading="lazy"><span class="share-preview-text"><span class="share-preview-host">${host}</span><b data-live-title-text>${title}</b></span></a>
`}<button type="button" class="button share-native" hidden data-native-share data-url="${url}" data-title="${title}">${icon('share')}${t.native}</button>
<div class="share-field"><input readonly aria-label="${t.link}" value="${url}" data-copy-source="link"><button type="button" class="button" data-copy="link">${t.copyLink}</button></div>
<ul class="share-services">${shareTargets(url, title, locale).map(
    (s) => html`<li><a class="button" href="${s.href}" target="_blank" rel="noopener external">${icon(s.id)}${s.label}</a></li>`,
  )}</ul>`,
)}
${cites && panel(
  1,
  html`<div class="cite-styles" role="group" aria-label="${t.cite}">${CITE_STYLES.map(
    (s, i) => html`<button type="button" aria-pressed="${i === 0 ? 'true' : 'false'}" data-style="${i}">${s}</button>`,
  )}</div>
${CITE_STYLES.map(
  (s, i) => html`<div class="cite-box" data-style-text="${i}" data-copy-source="cite-${i}"${i === 0 ? '' : raw(' hidden')}>${cites[s]}</div>`,
)}
<div class="share-row"><button type="button" class="button" data-copy="cite">${t.copy}</button><a class="button" href="${dataUri('application/x-bibtex', plain(cites.BibTeX))}" download="${citeFile}.bib" data-cite-file="${CITE_STYLES.indexOf('BibTeX')}">.bib</a><a class="button" href="${dataUri('application/x-research-info-systems', plain(cites.RIS))}" download="${citeFile}.ris" data-cite-file="${CITE_STYLES.indexOf('RIS')}">.ris</a></div>`,
)}
${liveEmbed && panel(
  2,
  html`<textarea class="embed-code" readonly rows="4" aria-label="${t.embedCode}" data-copy-source="embed" data-embed-url="${liveEmbed.url}" data-embed-title="${title}" data-embed-height="${liveEmbed.height}">${iframeCode(
    liveEmbed.url,
    title,
    liveEmbed.height,
  )}</textarea>
<div class="share-row"><button type="button" class="button" data-copy="embed">${t.copyEmbed}</button></div>
<iframe class="embed-preview" title="${title}" data-embed-preview data-src="${liveEmbed.url}" height="${liveEmbed.height}" loading="lazy"></iframe>`,
)}
${!liveEmbed && embed && first && panel(
  2,
  html`${embed.views.length > 1 && html`<div class="embed-views" role="radiogroup">${embed.views.map(
    (v, i) =>
      html`<label><input type="radio" name="embed-view" value="${v.id}" data-height="${v.height}"${i === 0 ? raw(' checked') : ''}> ${v.label}</label>`,
  )}</div>
`}<textarea class="embed-code" readonly rows="5" aria-label="${t.embedCode}" data-copy-source="embed" data-embed-url="${embed.url}" data-embed-title="${title}">${embedCode(
    embed.url,
    title,
    first,
  )}</textarea>
<div class="share-row"><button type="button" class="button" data-copy="embed">${t.copyEmbed}</button></div>
<iframe class="embed-preview" title="${title}" data-embed-preview data-src="${embed.url}?v=${first.id}" height="${first.height}" loading="lazy"></iframe>`,
)}
${downloads && downloads.length > 0 && panel(
  3,
  html`<ul class="share-downloads">${downloads.map(
    (d) =>
      html`<li><span>${d.label}</span><span class="share-row">${d.links.map(
        (l) =>
          l.action
            ? html`<button type="button" class="button" data-download="${l.action}">${l.label}</button>`
            : html`<a class="button" href="${l.href ?? ''}"${l.download ? html` download="${l.download}"` : ''}>${l.label}</a>`,
      )}</span></li>`,
  )}</ul>`,
)}
</dialog>`;
}
