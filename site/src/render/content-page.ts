/**
 * A content page: a vote, a person or a party. Each has its own content,
 * and the same frame around it: no breadcrumbs on top (they go to search
 * engines only), and at the end the share button and "Report an error",
 * the same size and shape, side by side, then any links of the page (a
 * vote's meeting and source) in buttons of the same kind. A page with two columns of tables
 * (a person's votes and positions, a party's votes and members) is 'wide':
 * the main table takes the left two thirds on a wide screen, the other the
 * right third.
 */
import { getDictionary, type Locale } from '../i18n/index.ts';
import { homepageText } from '../homepages.ts';
import { reportHref } from '../report.ts';
import { html, raw, type SafeHtml } from './html.ts';
import { layout, type LayoutProps } from './layout.ts';
import { shareBox, type ShareBox } from './share.ts';

export const FLAG_ICON = raw(
  '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="M5 2.5v15M5 3.5h9.5l-2 3.5 2 3.5H5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
);

/** A meeting: a calendar page. */
export const MEETING_ICON = raw(
  '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><rect x="3" y="4" width="14" height="13" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3 8h14M7 2.5v3M13 2.5v3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
);

/** A document on another site: a page with an arrow out of it. */
export const SOURCE_ICON = raw(
  '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="M10 2.5H5.5a1.5 1.5 0 0 0-1.5 1.5v12a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5V10M12.5 2.5h5v5M17.5 2.5 10 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
);

/** A website: a globe. */
export const GLOBE_ICON = raw(
  '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="10" cy="10" r="7.5"/><path d="M2.5 10h15M10 2.5c-2.2 2.2-3 4.8-3 7.5s.8 5.3 3 7.5c2.2-2.2 3-4.8 3-7.5s-.8-5.3-3-7.5z" stroke-linejoin="round"/></g></svg>',
);

/**
 * The official website of the page's region or party, under its name: a
 * globe and the address (hel.fi), opening in a new tab. Nothing when there
 * is none (src/homepages.ts).
 */
export function homepageLink(locale: Locale, url: string | null): SafeHtml | false {
  return (
    url !== null &&
    html`<p class="homepage"><a href="${url}" target="_blank" rel="external" title="${getDictionary(locale).person.website}">${GLOBE_ICON}<span>${homepageText(url)}</span></a></p>`
  );
}

/** A link at the end of a page, shown as a button with an icon and its label. */
export interface PageLink {
  href: string;
  label: string;
  icon: SafeHtml;
  external?: boolean;
  /** Only the icon, the label on hover (a button whose label is a long name). */
  iconOnly?: boolean;
}

/** The share and report buttons at the end of a content page, then its links. */
export function pageEnd(locale: Locale, share: ShareBox, path: string, links: readonly PageLink[] = []): SafeHtml {
  return html`<div class="page-end-tools">
${shareBox(locale, share)}
<a class="page-end-button report-button" href="${reportHref(locale, path)}" rel="nofollow" title="${getDictionary(locale).report.link}">${FLAG_ICON}<span>${getDictionary(locale).report.link}</span></a>
${links.map(
  (l) =>
    html`<a class="page-end-button${l.iconOnly ? ' icon-only' : ''}" href="${l.href}"${l.external ? html` target="_blank" rel="external"` : ''}${
      l.iconOnly ? html` title="${l.label}" aria-label="${l.label}"` : ''
    }>${l.icon}${!l.iconOnly && html`<span>${l.label}</span>`}</a>
`,
)}</div>`;
}

/** Two columns on a wide screen: `main` on the left two thirds, `side` on the right third. */
export function columns(main: SafeHtml | false, side: SafeHtml | false): SafeHtml {
  return html`<div class="content-columns">
<div class="content-main">
${main}
</div>
<div class="content-side">
${side}
</div>
</div>`;
}

/**
 * A table with its search and filters as one element: the filters are the
 * panel's top bar, the table folds under them and opens whole in a card
 * from the bar at the bottom (src/client/peek.ts).
 */
export function tablePanel(content: SafeHtml): SafeHtml {
  return html`<div class="table-panel">
${content}
</div>`;
}

export interface ContentPageProps extends Omit<LayoutProps, 'content'> {
  share: ShareBox;
  /** Links shown as buttons after share and report. */
  links?: readonly PageLink[];
  wide?: boolean;
  /**
   * Beside the buttons, in the bottom right corner on a wide screen and
   * between the page and the buttons on a phone (a meeting's seats).
   */
  aside?: SafeHtml | false;
}

export function contentPage({ share, links = [], wide = false, aside, ...props }: ContentPageProps): string {
  const path = (props.pathFor ?? (() => '/'))(props.locale);
  const end = pageEnd(props.locale, share, path, links);
  return layout({
    ...props,
    content: wide ? 'wide' : 'narrow',
    body: html`${props.body}
${
  aside
    ? html`<div class="page-end with-aside">
<div class="page-end-aside">
${aside}
</div>
${end}
</div>`
    : end
}`,
  });
}
