/**
 * The search card (src/render/search.ts). Clicking or typing in the front
 * page's bar opens it over the page, where its query box takes over. Under
 * the box a helper bar adds a field, a term and an operator to the query;
 * under that come the reader's earlier searches while the box is empty, and
 * the results while it is not (src/client/vote-search.ts). The card follows
 * the URL (?q=), so a search can be linked, and opens on such a link.
 */
import { fold } from './fold.ts';
import { DEBOUNCE_MS, readStrings, voteSearch } from './vote-search.ts';

const bar = document.querySelector<HTMLFormElement>('[data-search-bar]');
const card = document.querySelector<HTMLDialogElement>('[data-search-card]');
const strings = readStrings();

if (bar && card && strings) {
  const s = strings;
  const q = <T extends Element>(selector: string) => card.querySelector<T>(selector)!;
  const barInput = bar.elements.namedItem('q') as HTMLInputElement;
  const input = q<HTMLInputElement>('[data-search-query]');
  const builder = q<HTMLFormElement>('[data-search-builder]');
  const field = builder.elements.namedItem('field') as HTMLSelectElement;
  const term = builder.elements.namedItem('term') as HTMLInputElement;
  const op = builder.elements.namedItem('op') as HTMLSelectElement;
  const suggest = q<HTMLDataListElement>('#search-suggest');
  const resultsBox = q<HTMLElement>('[data-search-results]');

  /** Keep ?q= in step, so a search can be linked and the back button closes nothing unexpected. */
  const syncUrl = (query: string) => {
    const next = new URLSearchParams(location.search);
    if (query) next.set('q', query);
    else next.delete('q');
    const qs = next.toString();
    history.replaceState(null, '', qs ? `?${qs}` : location.pathname);
  };

  /**
   * The card opens at its full size even before a search, with or without a
   * history: a smaller card had no room for the helper bar's drop-downs.
   */
  const fit = () => {};

  const setQuery = (query: string) => {
    input.value = query;
    void run();
    input.focus();
  };

  const search = voteSearch({
    root: card,
    strings: s,
    query: () => input.value,
    onQuery: syncUrl,
    onPick: setQuery,
    historyHref: (query) => `${s.prefix}?q=${encodeURIComponent(query)}`,
    onLayout: fit,
  });
  const { run, load, ctx } = search;

  // --- The helper bar --------------------------------------------------------
  const suggestions = (f: string): string[] => {
    if (f.startsWith('puolue')) return s.parties.map((p) => p.abbr.toLowerCase());
    if (f === 'vuosi') return [...s.years].reverse();
    if (f === 'ennen' || f === 'jälkeen') return [...s.years].reverse();
    if (f === 'taso') return ['eduskunta', 'hyvinvointialueet', 'kunnat'];
    if (f === 'paikka') return s.places.map((p) => p.name);
    return [];
  };
  field.addEventListener('change', () => {
    suggest.replaceChildren(
      ...suggestions(field.value).map((v) => {
        const o = document.createElement('option');
        o.value = v;
        return o;
      }),
    );
    term.value = '';
    term.focus();
  });
  builder.addEventListener('submit', (e) => {
    e.preventDefault();
    let value = term.value.trim();
    if (!value) return;
    const f = field.value;
    let added: string;
    if (f.startsWith('puolue')) {
      const slug = ctx.parties.get(fold(value)) ?? fold(value).replace(/\s+/g, '');
      added = `puolue:${slug}${f.slice('puolue'.length)}`;
    } else if (f === 'paikka') {
      added = `paikka:${ctx.places.get(fold(value)) ?? fold(value).replace(/\s+/g, '')}`;
    } else if (f && f !== 'asia') {
      added = `${f}:${value.replace(/\s+/g, '')}`;
    } else {
      if (/\s/.test(value) && !value.startsWith('"')) value = `"${value}"`;
      added = value;
    }
    const current = input.value.trim();
    const operator = op.value;
    input.value = current ? `${current} ${operator} ${added}` : operator === 'NOT' ? `NOT ${added}` : added;
    term.value = '';
    void run();
    input.focus();
  });

  // --- Opening, closing, the URL -----------------------------------------------
  const open = () => {
    if (!card.open) card.showModal();
    document.documentElement.classList.add('card-open');
    void load();
    void run();
    input.focus();
  };

  let timer: number | undefined;
  input.addEventListener('input', () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void run(), DEBOUNCE_MS);
  });
  // Enter submits the box's form, which opens the search page (/haku/?q=…),
  // as the header's search does. With nothing typed it stays in the card.
  q<HTMLFormElement>('[data-search-form]').addEventListener('submit', (e) => {
    window.clearTimeout(timer);
    if (input.value.trim()) return;
    e.preventDefault();
    void run();
  });

  // The bar only opens the card; what is typed there carries over.
  barInput.addEventListener('focus', () => {
    input.value = barInput.value;
    barInput.blur();
    open();
  });
  bar.addEventListener('submit', (e) => {
    e.preventDefault();
    input.value = barInput.value;
    open();
  });

  card.addEventListener('close', () => {
    document.documentElement.classList.remove('card-open');
    barInput.value = input.value;
  });
  // A click on the dimmed page around the card closes it, but only when it
  // was pressed there too: picking from a drop-down (src/client/combo-select.ts)
  // hides the list on press, so its click lands on the card's backdrop.
  let pressedOutside = false;
  card.addEventListener('pointerdown', (e) => {
    pressedOutside = e.target === card;
  });
  card.addEventListener('click', (e) => {
    if (e.target === card && pressedOutside) card.close();
    pressedOutside = false;
  });
  q<HTMLButtonElement>('[data-search-close]').addEventListener('click', () => card.close());

  // --- Examples -----------------------------------------------------------------
  // The dice runs a random example; the bar's placeholder types them out in turn.
  const examples: string[] = JSON.parse(bar.dataset.examples ?? '[]');
  const dice = bar.querySelector<HTMLButtonElement>('[data-search-dice]');
  let last = -1;
  dice?.addEventListener('click', () => {
    if (!examples.length) return;
    let i = Math.floor(Math.random() * examples.length);
    if (examples.length > 1 && i === last) i = (i + 1) % examples.length;
    last = i;
    dice.classList.remove('rolling');
    void dice.offsetWidth;
    dice.classList.add('rolling');
    input.value = examples[i]!;
    open();
  });

  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (examples.length && !still) {
    const resting = barInput.placeholder;
    let n = 0;
    let shown = 0;
    let wait = 0;
    const tick = () => {
      const word = examples[n % examples.length]!;
      if (barInput.value || card.open) {
        barInput.placeholder = resting;
      } else if (wait > 0) {
        wait--;
      } else if (shown < word.length) {
        shown++;
        barInput.placeholder = word.slice(0, shown);
        if (shown === word.length) wait = 22;
      } else {
        barInput.placeholder = resting;
        shown = 0;
        n++;
        wait = 14;
      }
    };
    wait = 14;
    window.setInterval(tick, 90);
  }

  // A link with ?q= opens the card on its search.
  const start = new URLSearchParams(location.search).get('q');
  if (start) {
    input.value = start;
    barInput.value = start;
    open();
  }
}

export {};
