/**
 * Filters on a votes table (a representative's or a party's): free text over
 * the item, the body, the choice, and "only against the party majority" (on
 * a party's page: "only where the party split"). Rows carry the
 * values in data-* attributes. The form is hidden in the HTML and shown
 * here, so without JavaScript the whole list is shown and no dead control
 * appears.
 */
import { matches } from './fold.ts';
import { tableRows } from './table-rows.ts';

const form = document.querySelector<HTMLFormElement>('form[data-person-filter]');
const table = document.querySelector<HTMLTableElement>('table.filtered-votes');

if (form && table) {
  form.hidden = false;
  const output = form.querySelector<HTMLOutputElement>('output');
  const apply = () => {
    const data = new FormData(form);
    const q = String(data.get('q') ?? '');
    const body = String(data.get('body') ?? '');
    const choice = String(data.get('choice') ?? '');
    const against = data.get('against') !== null;
    let shown = 0;
    // The folded table keeps most rows out of the page (src/client/table-rows.ts).
    const rows = tableRows(table);
    for (const row of rows) {
      const d = row.dataset;
      const match =
        matches(d.text ?? '', q) &&
        (!body || d.body === body) &&
        (!choice || d.choice === choice) &&
        (!against || d.against === '1');
      row.hidden = !match;
      if (match) shown += 1;
    }
    table.dispatchEvent(new Event('rows-filtered', { bubbles: true }));
    if (output) output.value = `${output.dataset.label ?? ''} ${shown} / ${rows.length}`;
  };
  form.addEventListener('input', apply);
  form.addEventListener('submit', (e) => e.preventDefault());
  apply();
}
