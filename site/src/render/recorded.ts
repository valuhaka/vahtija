import { getDictionary, type Locale } from '../i18n/index.ts';
import { html, type SafeHtml } from './html.ts';
import { aboutPath } from './layout.ts';

/**
 * A small raised "?" after a count of votes: our data has gaps, so a count
 * is what we could read, not everything that was voted on. Hover or focus
 * shows one line; the link goes to the coverage section of the about page.
 */
export function recordedTip(locale: Locale, where: 'text' | 'table' = 'text'): SafeHtml {
  const tip = getDictionary(locale).recorded.tip;
  // A table scrolls sideways and would clip the drawn tip: there it is the browser's own.
  return where === 'table'
    ? html`<sup class="recorded-tip"><a href="${aboutPath(locale)}#coverage" aria-label="${tip}" title="${tip}">?</a></sup>`
    : html`<sup class="recorded-tip"><a href="${aboutPath(locale)}#coverage" aria-label="${tip}" data-tip="${tip}">?</a></sup>`;
}
