/**
 * A figure or table that opens whole in a card over the page
 * (src/client/figure-card.ts). In the page it is shown at the text column's
 * width: a drawing scaled down, a table by its top-left corner, fading out.
 * Without JavaScript it shows whole in the page.
 */
import { getDictionary, type Locale } from '../i18n/index.ts';
import { html, type SafeHtml } from './html.ts';

export function figureCard(content: SafeHtml, locale: Locale, { label, kind }: { label: string; kind: 'drawing' | 'table' }): SafeHtml {
  return html`<figure class="${kind === 'drawing' ? 'inv-figure' : 'card-figure'}" data-figure-card data-label="${label}" data-close="${
    getDictionary(locale).votes.close
  }">${content}</figure>`;
}
