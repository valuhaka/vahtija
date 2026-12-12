/**
 * Long tables (src/render/card-table.ts). In the page a table shows only its
 * top, fading out, with a button under it. The button opens the whole table
 * in a card over the page, which pages through the rows like Wikipedia's
 * old tables: |< < > >| and 50 / 100 / 500 / 1000 rows a page. A click
 * outside the card, Escape or the close button puts the table back.
 *
 * When the wrapper names a `data-rest` file (the rows the page leaves out,
 * as HTML table rows), the card fetches it the first time it opens and adds
 * the rows to the table. Sorting (src/client/table-sort.ts) and the filters
 * (src/client/person-filter.ts) work on every row; the pager then shows
 * the first page again. Without JavaScript the whole table shows in the page.
 */

/** Taller than this (in px) and a table is folded to it. */
const PEEK_HEIGHT = 420;
/** Rows kept in the page while folded; the rest wait for the card. */
const IN_PAGE = 50;
const SIZES = [50, 100, 500, 1000] as const;

const svg = (d: string) =>
  `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" d="${d}"/></svg>`;
// Lucide's chevron-first, chevron-left, chevron-right, chevron-last, x and maximize-2 (ISC).
const ICONS = {
  expand: svg('M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7'),
  first: svg('m17 18-6-6 6-6M7 6v12'),
  prev: svg('m15 18-6-6 6-6'),
  next: svg('m9 18 6-6-6-6'),
  last: svg('m7 18 6-6-6-6M17 6v12'),
  close: svg('M18 6 6 18M6 6l12 12'),
};

const numbers = new Intl.NumberFormat(document.documentElement.lang || undefined);

function button(className: string, label: string, content: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.setAttribute('aria-label', label);
  b.title = label;
  b.innerHTML = content;
  return b;
}

/** Whether a table's box (with its filters) is tall enough to fold. */
function tall(box: HTMLElement): boolean {
  return box.scrollHeight > PEEK_HEIGHT + 120;
}

function enhance(box: HTMLElement): void {
  // A table not shown yet (a vote's list of every member, src/client/ballots.ts)
  // is measured when it first shows.
  if (box.getClientRects().length === 0) {
    const watch = new ResizeObserver(() => {
      if (box.getClientRects().length === 0) return;
      watch.disconnect();
      enhance(box);
    });
    watch.observe(box);
    return;
  }
  const found = box.querySelector<HTMLTableElement>('table');
  const foundBody = found?.tBodies[0];
  if (!found || !foundBody) return;
  // A table with filters (the representatives) can grow or shrink later, so it
  // is set up whatever its height and folds only while it is tall.
  const filtered = box.querySelector('form') !== null;
  if (!filtered && !tall(box)) return;
  const table: HTMLTableElement = found;
  const tbody: HTMLTableSectionElement = foundBody;
  const d = box.dataset;
  const title = d.title ?? '';

  // --- the card -------------------------------------------------------------
  const dialog = document.createElement('dialog');
  dialog.className = 'table-card';
  dialog.setAttribute('aria-label', title);
  const inner = document.createElement('div');
  inner.className = 'table-card-inner';
  const head = document.createElement('div');
  head.className = 'table-card-head';
  const heading = document.createElement('h2');
  heading.textContent = title;
  const close = button('icon-btn table-card-close', d.close ?? '', ICONS.close);
  head.append(heading, close);
  const body = document.createElement('div');
  body.className = 'table-card-body';

  const pager = document.createElement('div');
  pager.className = 'pager';
  const nav = document.createElement('div');
  nav.className = 'pager-nav';
  const first = button('pager-btn', d.first ?? '', ICONS.first);
  const prev = button('pager-btn', d.prev ?? '', ICONS.prev);
  const next = button('pager-btn', d.next ?? '', ICONS.next);
  const last = button('pager-btn', d.last ?? '', ICONS.last);
  const range = document.createElement('span');
  range.className = 'pager-range';
  range.setAttribute('aria-live', 'polite');
  nav.append(first, prev, range, next, last);
  const sizes = document.createElement('div');
  sizes.className = 'pager-sizes';
  sizes.setAttribute('role', 'group');
  sizes.setAttribute('aria-label', d.size ?? '');
  const sizeButtons = SIZES.map((n) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pager-size';
    b.textContent = numbers.format(n);
    b.dataset.size = String(n);
    return b;
  });
  sizes.append(...sizeButtons);
  pager.append(nav, sizes);
  inner.append(head, body, pager);
  dialog.append(inner);
  document.body.append(dialog);

  // --- paging -----------------------------------------------------------------
  let open = false;
  let page = 0;
  let size: number = SIZES[0];
  let status: string | null = null;
  // The button under the folded table, made with the page view below.
  const more = document.createElement('button');
  const count = document.createElement('span');
  // Whether the rows the page left out (data-rest) are in the table yet.
  let loaded = !d.rest;

  const rows = () => Array.from(tbody.rows).filter((r) => !r.classList.contains('empty'));

  function apply(): void {
    const all = rows();
    const shown = all.filter((r) => !r.hidden);
    const pages = Math.max(1, Math.ceil(shown.length / size));
    page = Math.min(page, pages - 1);
    const start = open ? page * size : 0;
    const end = open ? start + size : IN_PAGE;
    for (const r of all) r.classList.remove('off-page');
    shown.forEach((r, i) => r.classList.toggle('off-page', i < start || i >= end));
    const total = shown.length;
    range.textContent =
      status ??
      (d.range ?? '{from}–{to} / {total}')
        .replace('{from}', numbers.format(total === 0 ? 0 : start + 1))
        .replace('{to}', numbers.format(Math.min(end, total)))
        .replace('{total}', numbers.format(total));
    first.disabled = prev.disabled = page === 0;
    next.disabled = last.disabled = page >= pages - 1;
    for (const b of sizeButtons) b.setAttribute('aria-pressed', String(Number(b.dataset.size) === size));
    if (!open) {
      // A short table (a search that found a few names) shows whole, without the fade or the button.
      box.classList.remove('is-folded');
      const fold = tall(box);
      box.classList.toggle('is-folded', fold);
      more.hidden = !fold;
      // Before the left-out rows come, data-total counts them, unless a filter has hidden some.
      const n = !loaded && total === all.length && d.total ? Number(d.total) : loaded ? total : null;
      count.textContent = n === null ? '' : numbers.format(n);
      const label = n === null ? (d.more ?? '') : `${d.more ?? ''} (${numbers.format(n)})`;
      more.setAttribute('aria-label', label);
      more.title = label;
    }
  }

  const go = (to: number) => {
    page = to;
    apply();
    body.scrollTop = 0;
  };
  first.addEventListener('click', () => go(0));
  prev.addEventListener('click', () => go(page - 1));
  next.addEventListener('click', () => go(page + 1));
  last.addEventListener('click', () => go(Number.MAX_SAFE_INTEGER));
  for (const b of sizeButtons) {
    b.addEventListener('click', () => {
      size = Number(b.dataset.size);
      go(0);
    });
  }
  table.addEventListener('table-sorted', () => go(0));
  table.addEventListener('rows-filtered', () => go(0));

  // --- the rows the page left out -----------------------------------------------
  let rest: Promise<void> | null = null;
  function loadRest(): Promise<void> {
    if (!d.rest) return Promise.resolve();
    rest ??= (async () => {
      status = d.loading ?? '';
      apply();
      try {
        const res = await fetch(d.rest!);
        if (!res.ok) throw new Error(String(res.status));
        const template = document.createElement('template');
        template.innerHTML = `<table><tbody>${await res.text()}</tbody></table>`;
        const added = template.content.querySelector('tbody')?.rows;
        if (added) tbody.append(...Array.from(added));
        loaded = true;
        // "Showing the 200 most interesting of 2 797" no longer holds.
        box.querySelectorAll('[data-shown-note]').forEach((n) => n.remove());
        body.querySelectorAll('[data-shown-note]').forEach((n) => n.remove());
        status = null;
        // Sorts the new rows in with the rest, and tells the pager.
        table.dispatchEvent(new Event('rows-added', { bubbles: true }));
      } catch {
        status = (d.failed ?? '').replace('{shown}', numbers.format(rows().length));
        rest = null;
      }
      apply();
      status = null;
    })();
    return rest;
  }

  // --- the page view ------------------------------------------------------------
  more.type = 'button';
  more.className = 'peek-toggle peek-pill';
  more.setAttribute('aria-haspopup', 'dialog');
  more.innerHTML = ICONS.expand;
  more.append(count);
  box.classList.add('is-folded');
  // Filters above the table (a party's or representative's votes) do not use up the fold.
  const form = box.querySelector('form');
  if (form) box.style.setProperty('--peek-extra', `${form.offsetHeight + 24}px`);
  box.after(more);

  more.addEventListener('click', () => {
    // Keep the page's height while the table is in the card, so it does not jump.
    box.style.height = `${box.offsetHeight}px`;
    body.append(...Array.from(box.childNodes));
    open = true;
    page = 0;
    apply();
    document.documentElement.classList.add('card-open');
    dialog.showModal();
    body.scrollTop = 0;
    void loadRest();
  });

  close.addEventListener('click', () => dialog.close());
  // A click on the backdrop lands on the dialog itself (the card fills it);
  // a drag that starts inside the card and ends outside does not count.
  let downOutside = false;
  dialog.addEventListener('pointerdown', (e) => {
    downOutside = e.target === dialog;
  });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog && downOutside) dialog.close();
  });
  dialog.addEventListener('close', () => {
    box.append(...Array.from(body.childNodes));
    box.style.height = '';
    open = false;
    page = 0;
    apply();
    document.documentElement.classList.remove('card-open');
    more.focus({ preventScroll: true });
  });

  apply();
}

document.querySelectorAll<HTMLElement>('[data-peek]').forEach(enhance);
export {};
