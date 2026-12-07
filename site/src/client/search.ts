/**
 * The search card (src/render/search.ts). Clicking or typing in the front
 * page's bar opens it over the page, where its query box takes over. Under
 * the box a helper bar adds a field, a term and an operator to the query;
 * under that come the reader's earlier searches (kept in localStorage) while
 * the box is empty, and the results while it is not.
 *
 * The query is read by src/client/search-query.ts and run against the
 * Pagefind index the build writes (src/search.ts): one Pagefind search per
 * combination of OR alternatives, with the fields as filters, minus the
 * matches of the NOT words. A single search is sorted by Pagefind itself
 * (sort keys date, title, yes, p_<party>); merged ones are sorted here from
 * the results' meta, which needs every result's fragment, so at most
 * MERGE_MAX of them are read.
 *
 * Each result is a row: the item and what was decided, the parties on the
 * yes and on the no side as tiles in their colours (striped when the party
 * split), the named party's own count when the query names one, the count
 * and the date and place. The card follows the URL (?q=), so a search can be
 * linked, and opens on such a link.
 */
import { fold } from './fold.ts';
import { parseQuery, type ParsedQuery, type QueryContext } from './search-query.ts';

interface PartyInfo {
  slug: string;
  abbr: string;
  name: string;
  colour: string;
  light: boolean;
  aliases: string[];
}
interface PlaceInfo {
  slug: string;
  name: string;
  level: string | null;
  aliases: string[];
}
interface Strings {
  locale: string;
  tag: string;
  prefix: string;
  bundle: string;
  yes: string;
  no: string;
  split: string;
  absent: string;
  review: string;
  none: string;
  unavailable: string;
  parties: PartyInfo[];
  places: PlaceInfo[];
  years: string[];
}

/** The part of Pagefind's browser API this page uses (https://pagefind.app/docs/api/). */
interface PagefindResultData {
  url: string;
  meta: Record<string, string | undefined>;
}
interface PagefindResult {
  id: string;
  data(): Promise<PagefindResultData>;
}
interface Pagefind {
  init(): Promise<void>;
  search(
    query: string | null,
    options?: { filters?: Record<string, unknown>; sort?: Record<string, 'asc' | 'desc'> },
  ): Promise<{ results: PagefindResult[] } | null>;
}

/** Results drawn at a time; "Show more" draws the next ones. */
const PAGE = 20;
/** Wait after the last keystroke before searching. */
const DEBOUNCE_MS = 250;
/** Wait before a search counts as one to remember. */
const REMEMBER_MS = 1500;
/** Searches kept in the history. */
const HISTORY_MAX = 20;
const HISTORY_KEY = 'vahti-search-history';
/** At most this many results of an OR search are read to merge and sort them. */
const MERGE_MAX = 300;

type SortKey = 'title' | 'party' | 'yes' | 'date';
interface HistoryEntry {
  q: string;
  n: number;
  t: number;
}
interface Row {
  id: string;
  data?: PagefindResultData;
  load: () => Promise<PagefindResultData>;
}

const bar = document.querySelector<HTMLFormElement>('[data-search-bar]');
const card = document.querySelector<HTMLDialogElement>('[data-search-card]');
const stringsEl = document.getElementById('search-strings');

if (bar && card && stringsEl) {
  const s = JSON.parse(stringsEl.textContent ?? '{}') as Strings;
  const q = <T extends Element>(selector: string) => card.querySelector<T>(selector)!;
  const barInput = bar.elements.namedItem('q') as HTMLInputElement;
  const input = q<HTMLInputElement>('[data-search-query]');
  const builder = q<HTMLFormElement>('[data-search-builder]');
  const field = builder.elements.namedItem('field') as HTMLSelectElement;
  const term = builder.elements.namedItem('term') as HTMLInputElement;
  const op = builder.elements.namedItem('op') as HTMLSelectElement;
  const suggest = q<HTMLDataListElement>('#search-suggest');
  const historyBox = q<HTMLElement>('[data-search-history]');
  const historyRows = q<HTMLTableSectionElement>('[data-search-history-rows]');
  const resultsBox = q<HTMLElement>('[data-search-results]');
  const status = q<HTMLElement>('[data-search-status]');
  const table = q<HTMLTableElement>('.search-results-table');
  const rowsEl = q<HTMLTableSectionElement>('[data-search-rows]');
  const partyHead = q<HTMLTableCellElement>('[data-search-party]');
  const more = q<HTMLButtonElement>('[data-search-more]');

  const dates = new Intl.DateTimeFormat(s.tag, { dateStyle: 'medium', timeZone: 'UTC' });
  const times = new Intl.DateTimeFormat(s.tag, { dateStyle: 'short', timeStyle: 'short' });
  const numbers = new Intl.NumberFormat(s.tag);
  const partyBySlug = new Map(s.parties.map((p) => [p.slug, p]));
  const ctx: QueryContext = {
    parties: new Map(s.parties.flatMap((p) => p.aliases.map((a) => [a, p.slug] as const))),
    places: new Map(s.places.flatMap((p) => p.aliases.map((a) => [a, p.slug] as const))),
    years: s.years,
  };

  // --- Pagefind, loaded when the reader first shows interest ---------------
  let loading: Promise<Pagefind | null> | null = null;
  const load = () =>
    (loading ??= import(`${s.bundle}pagefind.js`)
      .then(async (module: Pagefind) => {
        await module.init();
        return module;
      })
      .catch(() => null));

  // --- History ---------------------------------------------------------------
  const readHistory = (): HistoryEntry[] => {
    try {
      const list = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]') as unknown;
      return Array.isArray(list) ? (list as HistoryEntry[]).filter((e) => typeof e?.q === 'string') : [];
    } catch {
      return [];
    }
  };
  const writeHistory = (list: HistoryEntry[]) => {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, HISTORY_MAX)));
    } catch {
      // Private browsing or storage off: no history, search still works.
    }
  };
  let rememberTimer: number | undefined;
  const remember = (query: string, n: number) => {
    window.clearTimeout(rememberTimer);
    rememberTimer = window.setTimeout(() => {
      writeHistory([{ q: query, n, t: Date.now() }, ...readHistory().filter((e) => e.q !== query)]);
    }, REMEMBER_MS);
  };
  const drawHistory = () => {
    const list = readHistory();
    historyRows.replaceChildren(
      ...list.map((e) => {
        const tr = document.createElement('tr');
        const a = document.createElement('a');
        a.href = `${s.prefix}?q=${encodeURIComponent(e.q)}`;
        a.textContent = e.q;
        a.addEventListener('click', (ev) => {
          if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0) return;
          ev.preventDefault();
          setQuery(e.q);
        });
        const cells = [a, numbers.format(e.n), times.format(e.t), ''];
        cells.forEach((c, i) => {
          const td = document.createElement('td');
          if (i === 1) td.className = 'num';
          if (i === 2) td.className = 'nowrap meta';
          td.append(c);
          tr.append(td);
        });
        return tr;
      }),
    );
    historyBox.hidden = list.length === 0;
  };
  q<HTMLButtonElement>('[data-search-clear]').addEventListener('click', () => {
    writeHistory([]);
    drawHistory();
    fit();
  });

  // --- Results ---------------------------------------------------------------
  let sort: { key: SortKey; dir: 'asc' | 'desc' } | null = null;
  let parsed: ParsedQuery | null = null;
  let rows: Row[] = [];
  let shown = 0;
  /** Bumped on every search, so a slow answer to an older query is dropped. */
  let generation = 0;

  /** "/kokoukset/12/#v34" in the reader's language: "/sv/kokoukset/12/#v34". */
  const localUrl = (url: string) => `${s.prefix}${url.replace(/^\//, '')}`;

  /** meta.parties, 'kesk:46:2:0:1;kok:…', as counts per party. */
  const splitsOf = (meta: Record<string, string | undefined>) =>
    (meta.parties ?? '')
      .split(';')
      .filter(Boolean)
      .map((part) => {
        const [slug, yes, no, blank, absent] = part.split(':');
        return { slug: slug ?? '', yes: Number(yes), no: Number(no), blank: Number(blank), absent: Number(absent) };
      });
  const sideOf = (x: { yes: number; no: number }) => {
    const total = x.yes + x.no;
    if (total === 0) return null;
    return { side: x.yes >= x.no ? 'yes' : 'no', split: Math.min(x.yes, x.no) / total >= 0.2 } as const;
  };

  const tile = (slug: string, x: { yes: number; no: number; blank: number; absent: number }, split: boolean) => {
    const p = partyBySlug.get(slug);
    const el = document.createElement('span');
    el.className = `party-chip${p?.light ? ' light' : ''}${split ? ' split' : ''}${slug === parsed?.party ? ' focus' : ''}`;
    el.style.backgroundColor = p?.colour ?? 'var(--muted)';
    el.textContent = p?.abbr ?? slug.toUpperCase();
    el.title = `${p?.name ?? slug}: ${s.yes} ${x.yes}, ${s.no} ${x.no}, ${s.absent} ${x.absent}${split ? ` (${s.split})` : ''}`;
    return el;
  };

  const row = (data: PagefindResultData): HTMLTableRowElement => {
    const m = data.meta;
    const tr = document.createElement('tr');
    const cell = (className: string, label?: string) => {
      const td = document.createElement('td');
      td.className = className;
      if (label) td.dataset.label = label;
      tr.append(td);
      return td;
    };

    const name = cell('vote-name');
    const a = document.createElement('a');
    a.href = localUrl(data.url);
    a.textContent = m.title ?? data.url;
    name.append(a);
    if (m.review) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = s.review;
      name.append(' ', badge);
    }
    if (m.detail) {
      const detail = document.createElement('span');
      detail.className = 'vote-org';
      detail.textContent = m.detail;
      name.append(detail);
    }
    const splits = splitsOf(m);
    if (splits.length > 0) {
      const sides = document.createElement('span');
      sides.className = 'party-sides';
      for (const [side, label] of [
        ['yes', s.yes],
        ['no', s.no],
      ] as const) {
        const group = splits.filter((x) => sideOf(x)?.side === side);
        if (group.length === 0) continue;
        const span = document.createElement('span');
        span.className = 'party-side';
        const b = document.createElement('b');
        b.textContent = label;
        span.append(b, ...group.map((x) => tile(x.slug, x, sideOf(x)!.split)));
        sides.append(span);
      }
      name.append(sides);
    }

    if (parsed?.party) {
      const p = splits.find((x) => x.slug === parsed!.party);
      const td = cell('num count party-count', partyBySlug.get(parsed.party)?.abbr ?? parsed.party);
      if (p) {
        const side = sideOf(p);
        td.append(`${p.yes}–${p.no}`);
        const how = document.createElement('span');
        how.className = 'meta';
        how.textContent = side?.split ? s.split : side?.side === 'yes' ? s.yes : side?.side === 'no' ? s.no : '';
        td.append(how);
      }
    }

    const count = cell('num count', `${s.yes}–${s.no}`);
    if (m.yes !== undefined && m.no !== undefined) {
      const yes = numbers.format(Number(m.yes));
      const no = numbers.format(Number(m.no));
      const strong = document.createElement('strong');
      if (m.outcome === 'yes') {
        strong.textContent = yes;
        count.append(strong, `–${no}`);
      } else if (m.outcome === 'no') {
        strong.textContent = no;
        count.append(`${yes}–`, strong);
      } else count.append(`${yes}–${no}`);
    }

    const when = cell('meta');
    if (m.date) {
      const time = document.createElement('time');
      time.dateTime = m.date;
      time.className = 'nowrap';
      time.textContent = dates.format(new Date(`${m.date}T00:00:00Z`));
      when.append(time);
    }
    const place = m[`place_${s.locale}`] ?? m.place_fi;
    if (place) {
      const span = document.createElement('span');
      span.className = 'vote-org';
      span.textContent = place;
      when.append(span);
    }
    return tr;
  };

  /** Draws the next page of results; `fresh` replaces what is shown once the new rows are ready. */
  const showMore = async (mine: number, fresh = false) => {
    const next = rows.slice(shown, shown + PAGE);
    shown += next.length;
    more.hidden = true;
    const found = await Promise.all(next.map((r) => (r.data ? Promise.resolve(r.data) : r.load())));
    if (mine !== generation) return;
    if (fresh) rowsEl.replaceChildren();
    rowsEl.append(...found.map(row));
    more.hidden = shown >= rows.length;
  };

  /** Sort keys as Pagefind knows them (src/search.ts). */
  const pagefindSort = (): Record<string, 'asc' | 'desc'> | undefined => {
    if (!sort) return undefined;
    if (sort.key === 'party') return parsed?.party ? { [`p_${parsed.party}`]: sort.dir } : undefined;
    return { [sort.key]: sort.dir };
  };
  /** The same order from a result's meta, for merged searches. */
  const metaKey = (d: PagefindResultData): string | number => {
    const m = d.meta;
    if (!sort) return 0;
    if (sort.key === 'title') return (m.title ?? '').toLocaleLowerCase(s.tag);
    if (sort.key === 'date') return m.date ?? '';
    if (sort.key === 'yes') return m.yes && m.no ? Number(m.yes) / Math.max(1, Number(m.yes) + Number(m.no)) : -1;
    const p = splitsOf(m).find((x) => x.slug === parsed?.party);
    return p ? p.yes / Math.max(1, p.yes + p.no) : -1;
  };

  const drawSort = () => {
    table.querySelectorAll<HTMLTableCellElement>('th[data-sort-key]').forEach((th) => {
      if (sort && th.dataset.sortKey === sort.key) th.setAttribute('aria-sort', sort.dir === 'asc' ? 'ascending' : 'descending');
      else th.removeAttribute('aria-sort');
    });
  };

  const run = async () => {
    const mine = ++generation;
    const query = input.value.trim();
    syncUrl(query);
    rows = [];
    shown = 0;
    more.hidden = true;
    if (!query) {
      rowsEl.replaceChildren();
      status.textContent = '';
      resultsBox.hidden = true;
      drawHistory();
      fit();
      return;
    }
    historyBox.hidden = true;
    resultsBox.hidden = false;
    fit();
    parsed = parseQuery(query, ctx);
    const party = parsed.party ? partyBySlug.get(parsed.party) : undefined;
    partyHead.hidden = !parsed.party;
    partyHead.querySelector('button')!.textContent = party?.abbr ?? parsed.party ?? '';
    if (sort?.key === 'party' && !parsed.party) sort = null;
    drawSort();

    const engine = await load();
    if (mine !== generation) return;
    if (!engine) {
      rowsEl.replaceChildren();
      table.hidden = true;
      status.textContent = s.unavailable;
      return;
    }
    const filters = parsed.filters;
    const searches = await Promise.all(parsed.searches.map((text) => engine.search(text, { filters, sort: pagefindSort() })));
    const excluded = await Promise.all(parsed.not.map((text) => engine.search(text, { filters })));
    if (mine !== generation) return;
    const drop = new Set(excluded.flatMap((r) => r?.results.map((x) => x.id) ?? []));
    const seen = new Set<string>();
    let found: Row[] = [];
    for (const r of searches) {
      for (const x of r?.results ?? []) {
        if (drop.has(x.id) || seen.has(x.id)) continue;
        seen.add(x.id);
        found.push({ id: x.id, load: () => x.data() });
      }
    }
    // Several searches: their orders do not mix, so read the results and sort them here.
    if (searches.length > 1 && sort) {
      const head = found.slice(0, MERGE_MAX);
      const data = await Promise.all(head.map((r) => r.load()));
      if (mine !== generation) return;
      head.forEach((r, i) => (r.data = data[i]));
      const sign = sort.dir === 'asc' ? 1 : -1;
      const collator = new Intl.Collator(s.tag, { numeric: true });
      head.sort((a, b) => {
        const x = metaKey(a.data!);
        const y = metaKey(b.data!);
        return sign * (typeof x === 'string' && typeof y === 'string' ? collator.compare(x, y) : Number(x) - Number(y));
      });
      found = [...head, ...found.slice(MERGE_MAX)];
    }
    rows = found;
    table.hidden = rows.length === 0;
    status.textContent = rows.length === 0 ? s.none : '';
    remember(query, rows.length);
    // The old rows stay until the new ones are drawn, so the list does not flicker while typing.
    await showMore(mine, true);
  };

  table.querySelectorAll<HTMLTableCellElement>('th[data-sort-key]').forEach((th) => {
    th.querySelector('button')!.addEventListener('click', () => {
      const key = th.dataset.sortKey as SortKey;
      // Text sorts A to Ö first; numbers and dates largest and newest first.
      const first = key === 'title' ? 'asc' : 'desc';
      sort = sort?.key === key ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: first };
      void run();
    });
  });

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
  /** Keep ?q= in step, so a search can be linked and the back button closes nothing unexpected. */
  const syncUrl = (query: string) => {
    const next = new URLSearchParams(location.search);
    if (query) next.set('q', query);
    else next.delete('q');
    const qs = next.toString();
    history.replaceState(null, '', qs ? `?${qs}` : location.pathname);
  };

  /** With nothing to list, the card is just the box and the helper bar, over the search bar. */
  const fit = () => {
    const compact = resultsBox.hidden === true;
    card.classList.toggle('compact', compact);
    const top = bar.getBoundingClientRect().top - 17;
    card.style.setProperty('--search-top', `${Math.max(24, Math.round(top))}px`);
  };

  const open = () => {
    if (!card.open) card.showModal();
    document.documentElement.classList.add('card-open');
    void load();
    void run();
    input.focus();
  };
  const setQuery = (query: string) => {
    input.value = query;
    void run();
    input.focus();
  };

  let timer: number | undefined;
  input.addEventListener('input', () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void run(), DEBOUNCE_MS);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    window.clearTimeout(timer);
    void run();
  });
  more.addEventListener('click', () => void showMore(generation));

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
  card.addEventListener('click', (e) => {
    if (e.target === card) card.close();
  });
  q<HTMLButtonElement>('[data-search-close]').addEventListener('click', () => card.close());

  // A link with ?q= opens the card on its search.
  const start = new URLSearchParams(location.search).get('q');
  if (start) {
    input.value = start;
    barInput.value = start;
    open();
  }
}

export {};
