/**
 * A table's body rows, wherever they are. A long table folded or paged by
 * src/client/peek.ts keeps only the rows on view in its tbody and the rest
 * out of the document, so a phone does not restyle thousands of rows when
 * the card opens or closes. Sorting (src/client/table-sort.ts) and the
 * filters reach every row through here; the empty-table row (`tr.empty`)
 * stays in the tbody and is not one of them.
 */

const kept = new WeakMap<HTMLTableElement, HTMLTableRowElement[]>();

/** Every body row in order, on view or not. */
export function tableRows(table: HTMLTableElement): HTMLTableRowElement[] {
  return kept.get(table) ?? Array.from(table.tBodies[0]?.rows ?? []).filter((r) => !r.classList.contains('empty'));
}

/** Puts the rows in this order; a table that keeps its rows shows them at its next `table-sorted`. */
export function setTableRows(table: HTMLTableElement, rows: HTMLTableRowElement[]): void {
  if (kept.has(table)) kept.set(table, rows);
  else table.tBodies[0]?.append(...rows);
}

/** From now on the table's rows are kept here (src/client/peek.ts), and its tbody shows what peek puts there. */
export function keepTableRows(table: HTMLTableElement): void {
  if (!kept.has(table)) kept.set(table, tableRows(table));
}
