/**
 * The search's embed page (src/render/search-embed.ts): runs the query in
 * its address (?q=) as the search page does, and links the heading and the
 * foot to the same search on Vahti. Nothing is kept in the reader's history.
 */
import { readStrings, voteSearch } from './vote-search.ts';

const card = document.querySelector<HTMLElement>('[data-search-embed]');
const root = card?.querySelector<HTMLElement>('[data-search-page]');
const strings = readStrings();

if (card && root && strings) {
  const query = (new URLSearchParams(location.search).get('q') ?? '').trim();
  const heading = card.querySelector<HTMLAnchorElement>('[data-embed-query]')!;
  const link = card.querySelector<HTMLAnchorElement>('[data-embed-link]')!;
  const count = card.querySelector<HTMLElement>('[data-embed-count]')!;
  if (query) {
    heading.textContent = (card.dataset.resultsOf ?? '{q}').replace('{q}', query);
    const page = new URL(heading.href);
    page.searchParams.set('q', query);
    heading.href = link.href = page.href;
  }
  const numbers = new Intl.NumberFormat(strings.tag);
  const search = voteSearch({
    root,
    strings,
    query: () => query,
    onPick: () => undefined,
    historyHref: () => heading.href,
    onResults: (n) => {
      count.textContent = `${count.dataset.hits ?? ""} ${numbers.format(n)}`.trim();
    },
    remember: false,
  });
  void search.run();
}

export {};
