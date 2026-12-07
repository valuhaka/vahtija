/**
 * A content page: a vote, a person or a party. Each has its own content,
 * and the same frame around it: no breadcrumbs on top (they go to search
 * engines only), and at the end the share button and "Report an error",
 * the same size and shape, side by side. A page with two columns of tables
 * (a person's votes and positions, a party's votes and members) is 'wide':
 * the main table takes the left two thirds on a wide screen, the other the
 * right third.
 */
import { getDictionary, type Locale } from '../i18n/index.ts';
import { reportHref } from '../report.ts';
import { html, raw, type SafeHtml } from './html.ts';
import { layout, type LayoutProps } from './layout.ts';
import { shareBox, type ShareBox } from './share.ts';

export const FLAG_ICON = raw(
  '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="M5 2.5v15M5 3.5h9.5l-2 3.5 2 3.5H5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
);

/** The share and report buttons at the end of a content page. */
export function pageEnd(locale: Locale, share: ShareBox, path: string): SafeHtml {
  return html`<div class="page-end-tools">
${shareBox(locale, share)}
<a class="page-end-button report-button" href="${reportHref(locale, path)}" rel="nofollow">${FLAG_ICON}<span>${getDictionary(locale).report.link}</span></a>
</div>`;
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
  wide?: boolean;
}

export function contentPage({ share, wide = false, ...props }: ContentPageProps): string {
  const path = (props.pathFor ?? (() => '/'))(props.locale);
  return layout({
    ...props,
    content: wide ? 'wide' : 'narrow',
    body: html`${props.body}
${pageEnd(props.locale, share, path)}`,
  });
}
