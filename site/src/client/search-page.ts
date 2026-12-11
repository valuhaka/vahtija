/**
 * The search page (src/render/search-page.ts): the query box and the
 * sidebar's filters make one query, searched as on the front page's card
 * (src/client/vote-search.ts); the pages, parties and representatives that
 * match the words come first (src/client/site-match.ts). The address keeps
 * the query and the filters, so a search can be shared and reloaded.
 *
 * The share box (src/render/share.ts, src/client/share.ts) shares the
 * search as it stands: the whole query goes in the dialog's data-query, and
 * its Download tab's CSV and JSON buttons are made here from the results.
 */
import { hitContent, loadSiteIndex, rank } from './site-match.ts';
import { DEBOUNCE_MS, readStrings, voteSearch, type ResultRow } from './vote-search.ts';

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

  const dialog = document.querySelector<HTMLDialogElement>('[data-share-box]');
  const search = voteSearch({
    root,
    strings,
    query: () => [input.value.trim(), ...terms()].filter(Boolean).join(' '),
    onQuery: (query) => {
      syncUrl();
      if (dialog) dialog.dataset.query = query;
    },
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

  // The share box's Download tab: the results as a table.
  const csvHeader = root.dataset.csvHeader ?? '';
  const cell = (v: string) => (/[",\n;]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const files: Record<string, (rows: ResultRow[]) => [string, string]> = {
    csv: (rows) => [
      'text/csv',
      // A byte order mark, so a spreadsheet opens ä and ö right.
      `\ufeff${[csvHeader, ...rows.map((r) => [r.date, r.title, r.detail, r.place, r.outcome, r.yes, r.no, r.parties, r.url].map(cell).join(','))].join('\r\n')}\r\n`,
    ],
    json: (rows) => ['application/json', `${JSON.stringify({ query: dialog?.dataset.query ?? '', url: location.href, votes: rows }, null, 2)}\n`],
  };
  for (const button of dialog?.querySelectorAll<HTMLButtonElement>('[data-download]') ?? []) {
    const kind = button.dataset.download ?? '';
    const make = files[kind];
    if (!make) continue;
    button.addEventListener('click', async () => {
      if (button.disabled) return;
      button.disabled = true;
      try {
        const [type, text] = make(await search.table());
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
        a.download = `vahti-search.${kind}`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      } finally {
        button.disabled = false;
      }
    });
  }

  void search.load();
  void run();
  if (!input.value) input.focus();
}

export {};
