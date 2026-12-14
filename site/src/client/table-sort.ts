/**
 * Click a column header of a `table.sortable` to sort its rows; click again
 * to reverse. Cells sort by their `data-sort` value when present, otherwise
 * by text. Without JavaScript the table simply stays in its built order.
 *
 * A header's `.th-help` part (a "?" link to an explanation) stays outside
 * the sort button, after it. A header built with `aria-sort` says the order
 * the rows come in.
 *
 * A `table.grouped` (a vote's ballots by party) sorts its `tr.group-head`
 * rows, and under each the rows of the same `data-group` among themselves,
 * so every member stays under their party.
 *
 * After sorting, the table gets a `table-sorted` event.
 */
import { setTableRows, tableRows } from './table-rows.ts';
import { nameOrder } from './collate.ts';

type Direction = 'ascending' | 'descending';

function sortKey(row: HTMLTableRowElement, column: number): string {
  const cell = row.cells[column];
  return cell?.dataset.sort ?? cell?.textContent?.trim() ?? '';
}

function sortTable(table: HTMLTableElement, column: number, numeric: boolean, direction: Direction): void {
  const body = table.tBodies[0];
  if (!body) return;
  const collator = nameOrder(document.documentElement.lang);
  const sign = direction === 'ascending' ? 1 : -1;
  const order = (rows: HTMLTableRowElement[]) =>
    rows.sort((a, b) => {
      const x = sortKey(a, column);
      const y = sortKey(b, column);
      return sign * (numeric ? Number(x) - Number(y) : collator.compare(x, y));
    });
  if (table.classList.contains('grouped')) {
    const all = Array.from(body.rows);
    for (const head of order(all.filter((r) => r.classList.contains('group-head')))) {
      const group = head.dataset.group;
      body.append(head, ...order(all.filter((r) => r !== head && r.dataset.group === group)));
    }
  } else {
    setTableRows(table, order(tableRows(table)));
  }
  // The pager (src/client/peek.ts) shows the first page of the new order.
  table.dispatchEvent(new Event('table-sorted', { bubbles: true }));
}

function enhance(table: HTMLTableElement): void {
  const headers = Array.from(table.tHead?.rows[0]?.cells ?? []);
  headers.forEach((th, column) => {
    // A header holding controls of its own (a view switch) is not a sort button.
    if (th.hasAttribute('data-nosort')) return;
    const button = document.createElement('button');
    button.type = 'button';
    const help = th.querySelector('.th-help');
    button.append(...Array.from(th.childNodes).filter((n) => n !== help));
    th.prepend(button);
    button.addEventListener('click', () => {
      const direction: Direction = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending';
      headers.forEach((h) => h.removeAttribute('aria-sort'));
      th.setAttribute('aria-sort', direction);
      sortTable(table, column, th.dataset.type === 'number', direction);
    });
  });
  // Rows added later (src/client/peek.ts) are sorted in by the current order.
  table.addEventListener('rows-added', () => {
    const column = headers.findIndex((h) => h.hasAttribute('aria-sort'));
    const th = headers[column];
    if (th) sortTable(table, column, th.dataset.type === 'number', th.getAttribute('aria-sort') as Direction);
    else table.dispatchEvent(new Event('table-sorted', { bubbles: true }));
  });
}

document.querySelectorAll<HTMLTableElement>('table.sortable').forEach(enhance);
