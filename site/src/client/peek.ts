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
 *
 * Only the rows on view are in the table: the rest wait outside the document
 * (src/client/table-rows.ts), so opening and closing the card restyles a
 * page of rows, not thousands of them.
 */
import { keepTableRows, setTableRows, tableRows } from './table-rows.ts';

/** Taller than this (in px) and a table is folded to it. */
const PEEK_HEIGHT = 420;
/** Never folded shorter than this (in px), whatever the side column. */
const MIN_FOLD = 240;
/** Rows kept in the page while folded; the rest wait for the card. */
const IN_PAGE = 50;
const SIZES = [50, 100, 500, 1000] as const;

const svg = (d: string) =>
  `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" d="${d}"/></svg>`;
// Lucide's chevron-first, chevron-left, chevron-right, chevron-last and x (ISC).
const ICONS = {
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
  // Filters above the table (a party's or representative's votes) do not use up the fold.
  const form = box.querySelector('form');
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

  keepTableRows(table);
  const rows = () => tableRows(table);
  // The empty-table row ("no votes yet") stays in the tbody.
  const empty = Array.from(tbody.rows).filter((r) => r.classList.contains('empty'));

  /** Puts the rows of the current page (or the folded view) in the table, touching it only if they changed. */
  function fill(): void {
    const shown = rows().filter((r) => !r.hidden);
    const pages = Math.max(1, Math.ceil(shown.length / size));
    page = Math.min(page, pages - 1);
    const start = open ? page * size : 0;
    const end = Math.min(open ? start + size : IN_PAGE, shown.length);
    const want = [...empty, ...shown.slice(start, end)];
    const have = tbody.rows;
    if (have.length !== want.length || want.some((r, i) => have[i] !== r)) tbody.replaceChildren(...want);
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
  }

  /**
   * The folded height: at most the header and the first IN_PAGE rows. Beside
   * a side column (a representative's or party's page) the fold ends where
   * that column ends, its button included; elsewhere it is PEEK_HEIGHT.
   */
  function foldHeight(): number {
    const top = box.getBoundingClientRect().top;
    const extra = form ? form.offsetHeight + 24 : 0;
    let want = PEEK_HEIGHT + extra;
    const main = box.closest<HTMLElement>('.content-main');
    const side = main?.parentElement?.querySelector<HTMLElement>(':scope > .content-side');
    if (main && side && side.offsetHeight > 0 && side.getBoundingClientRect().left >= main.getBoundingClientRect().right - 1) {
      const button = more.hidden ? 44 : more.offsetHeight;
      const after = main.getBoundingClientRect().bottom - (more.hidden ? box : more).getBoundingClientRect().bottom;
      // The column's own content, not its grid cell, which is as tall as this one.
      const sideBottom = Math.max(...Array.from(side.children, (c) => c.getBoundingClientRect().bottom));
      want = sideBottom - top - button - 4 - Math.max(0, after);
    }
    const shown = Array.from(tbody.rows).filter((r) => !r.hidden && !r.classList.contains('empty'));
    const last = shown[Math.min(IN_PAGE, shown.length) - 1];
    const cap = last ? last.getBoundingClientRect().bottom - top : Infinity;
    return Math.round(Math.max(MIN_FOLD + extra, Math.min(want, cap)));
  }

  /** Folds the table in the page while it is taller than the fold. */
  function measure(): void {
    if (!open) {
      // A short table (a search that found a few names) shows whole, without the fade or the button.
      box.classList.remove('is-folded');
      const height = foldHeight();
      box.style.setProperty('--peek-height', `${height}px`);
      const fold = box.scrollHeight > height + 40;
      box.classList.toggle('is-folded', fold);
      more.hidden = !fold;
    }
  }

  function apply(): void {
    fill();
    measure();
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
        if (added) setTableRows(table, [...rows(), ...Array.from(added)]);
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
  more.className = 'peek-toggle';
  more.setAttribute('aria-haspopup', 'dialog');
  more.textContent = d.more ?? '';
  box.classList.add('is-folded');
  if (form) box.style.setProperty('--peek-extra', `${form.offsetHeight + 24}px`);
  box.after(more);
  // The fold follows the side column and the window.
  let pending = 0;
  const remeasure = () => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(measure);
  };
  window.addEventListener('resize', remeasure);
  const sideColumn = box.closest('.content-main')?.parentElement?.querySelector(':scope > .content-side');
  if (sideColumn) new ResizeObserver(remeasure).observe(sideColumn);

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
    // Back to the folded rows before the table returns to the page, so only those are restyled there.
    open = false;
    page = 0;
    fill();
    box.append(...Array.from(body.childNodes));
    box.style.height = '';
    measure();
    document.documentElement.classList.remove('card-open');
    more.focus({ preventScroll: true });
  });

  apply();
}

// Until this runs, style.css folds every table so a long one does not show whole first.
document.querySelectorAll<HTMLElement>('[data-peek]').forEach((box) => {
  enhance(box);
  box.classList.add('peek-ready');
});
export {};
