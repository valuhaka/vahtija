/**
 * The search page (src/render/search-page.ts): the query box and the
 * sidebar's filters make one query, searched as on the front page's card
 * (src/client/vote-search.ts); the pages, parties and representatives that
 * match the words come first (src/client/site-match.ts). The address keeps
 * the query and the filters, so a search can be shared and reloaded.
 */
import { hitContent, loadSiteIndex, rank } from './site-match.ts';
import { DEBOUNCE_MS, readStrings, voteSearch } from './vote-search.ts';

/** Pages, parties and representatives shown above the votes at most. */
const HITS = 6;
const FILTERS = ['party', 'side', 'level', 'place', 'from', 'to'] as const;
type Filter = (typeof FILTERS)[number];

const root = document.querySelector<HTMLElement>('[data-search-page]');
const form = document.querySelector<HTMLFormElement>('#search-form');
const strings = readStrings();

if (root && form && strings) {
  const input = form.querySelector<HTMLInputElement>('[data-search-input]')!;
  const sidebar = document.getElementById('search-filters')!;
  const field = (name: Filter) => document.querySelector<HTMLSelectElement>(`select[name="${name}"][form="search-form"]`);
  const value = (name: Filter) => field(name)?.value ?? '';
  const sideBox = sidebar.querySelector<HTMLElement>('[data-search-side]');
  const reset = sidebar.querySelector<HTMLButtonElement>('[data-search-reset]');
  const toggle = form.querySelector<HTMLButtonElement>('[data-filters-toggle]');
  const count = form.querySelector<HTMLElement>('[data-filter-count]');
  const hitsEl = root.querySelector<HTMLUListElement>('[data-site-hits]')!;
  const indexUrl = document.querySelector<HTMLAnchorElement>('a[data-site-search]')?.dataset.siteSearch ?? '';

  // The address first: the drop-downs take their values before src/client/combo-select.ts dresses them.
  const params = new URLSearchParams(location.search);
  input.value = params.get('q') ?? '';
  for (const name of FILTERS) {
    const select = field(name);
    const v = params.get(name);
    if (select && v && [...select.options].some((o) => o.value === v)) select.value = v;
  }

  /** The filters as query terms, as the card's helper bar writes them (src/client/search-query.ts). */
  const terms = (): string[] => {
    const out: string[] = [];
    const party = value('party');
    if (party) out.push(`puolue:${party}${value('side') ? `=${value('side')}` : ''}`);
    if (value('level')) out.push(`taso:${value('level')}`);
    if (value('place')) out.push(`paikka:${value('place')}`);
    const from = value('from');
    const to = value('to');
    if (from && to) out.push(`vuosi:${from}..${to}`);
    else if (from) out.push(`jälkeen:${Number(from) - 1}`);
    else if (to) out.push(`ennen:${Number(to) + 1}`);
    return out;
  };
  const active = () => FILTERS.filter((n) => value(n) !== '' && (n !== 'side' || value('party') !== ''));

  const syncUrl = () => {
    const next = new URLSearchParams();
    const q = input.value.trim();
    if (q) next.set('q', q);
    for (const n of active()) next.set(n, value(n));
    const qs = next.toString();
    history.replaceState(null, '', qs ? `?${qs}` : location.pathname);
    // The side only means something for a party.
    if (sideBox) sideBox.hidden = value('party') === '';
    const n = active().length;
    if (reset) reset.hidden = n === 0;
    if (count) {
      count.hidden = n === 0;
      count.textContent = String(n);
    }
  };

  let hitsGeneration = 0;
  const drawHits = async () => {
    const mine = ++hitsGeneration;
    const q = input.value.trim();
    const entries = q ? await loadSiteIndex(indexUrl) : [];
    if (mine !== hitsGeneration) return;
    const hits = rank(entries, q, HITS);
    hitsEl.replaceChildren(
      ...hits.map((hit) => {
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.href = hit.url;
        a.className = `site-hit kind-${hit.kind}`;
        a.append(...hitContent(hit));
        li.append(a);
        return li;
      }),
    );
    hitsEl.hidden = hits.length === 0;
  };

  const clearFilters = () => {
    for (const name of FILTERS) {
      const select = field(name);
      if (select && select.value !== '') {
        select.value = '';
        select.dispatchEvent(new Event('change'));
      }
    }
  };

  const search = voteSearch({
    root,
    strings,
    query: () => [input.value.trim(), ...terms()].filter(Boolean).join(' '),
    onQuery: syncUrl,
    onPick: (query) => {
      clearFilters();
      input.value = query;
      void run();
    },
    historyHref: (query) => `${location.pathname}?q=${encodeURIComponent(query)}`,
    allWhenEmpty: true,
  });
  const run = () => {
    void drawHits();
    return search.run();
  };

  let timer: number | undefined;
  input.addEventListener('input', () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void run(), DEBOUNCE_MS);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    window.clearTimeout(timer);
    void run();
  });
  let filterTimer: number | undefined;
  for (const name of FILTERS) {
    field(name)?.addEventListener('change', () => {
      // Clearing every filter at once searches once.
      window.clearTimeout(filterTimer);
      filterTimer = window.setTimeout(() => void run(), 0);
    });
  }
  reset?.addEventListener('click', clearFilters);

  // A phone: the filters fold behind the button beside the box.
  if (toggle) {
    toggle.hidden = false;
    toggle.addEventListener('click', () => {
      const open = !document.body.classList.contains('filters-open');
      document.body.classList.toggle('filters-open', open);
      toggle.setAttribute('aria-expanded', String(open));
    });
  }

  void search.load();
  void run();
  if (!input.value) input.focus();
}

export {};
