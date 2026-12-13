/**
 * Filters on the representatives browser (/person/): name search, party,
 * area (one region, or a whole level: ?area=level-county), constituency, and "include former members". Rows carry the values
 * in data-* attributes (see renderPeople in src/render/person.ts).
 *
 * The form starts from the URL (?q=, ?party=, ?area=, ?district=,
 * ?former=1), so other pages can link to a filtered list, and keeps the URL
 * in step as the filters change. Without JavaScript the form stays hidden
 * and the whole list is shown.
 */
import { fold } from './fold.ts';
import { tableRows } from './table-rows.ts';

const form = document.querySelector<HTMLFormElement>('form[data-people-filter]');
const table = document.querySelector<HTMLTableElement>('table.people-table');

if (form && table) {
  form.hidden = false;
  const output = form.querySelector<HTMLOutputElement>('output');
  const params = new URLSearchParams(location.search);
  for (const name of ['q', 'party', 'area', 'district']) {
    const field = form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | null;
    const value = params.get(name);
    if (field && value !== null) field.value = value;
  }
  // Before any seat is known to be current (only former members), show everyone.
  const anyCurrent = tableRows(table).some((r) => r.dataset.current === '1');
  const former = form.elements.namedItem('former') as HTMLInputElement | null;
  if (former) former.checked = params.get('former') === '1';

  const apply = () => {
    const data = new FormData(form);
    const words = fold(String(data.get('q') ?? '')).split(' ').filter(Boolean);
    const party = String(data.get('party') ?? '');
    const area = String(data.get('area') ?? '');
    const district = String(data.get('district') ?? '');
    const includeFormer = data.get('former') !== null;
    let shown = 0;
    // The folded table keeps most rows out of the page (src/client/table-rows.ts).
    const rows = tableRows(table);
    for (const row of rows) {
      const d = row.dataset;
      const text = ` ${d.search ?? ''}`;
      const match =
        // Every word of the query starts a word of some name: "aino esim" finds "Aino Esimerkki".
        words.every((w) => text.includes(` ${w}`)) &&
        (!party || d.party === party) &&
        (!area ||
          (area.startsWith('level-')
            ? (d.levels ?? '').split(' ').includes(area.slice('level-'.length))
            : (d.areas ?? '').split(' ').includes(area))) &&
        (!district || (d.districts ?? '').split('|').includes(district)) &&
        // A search by name finds former members too.
        (includeFormer || !anyCurrent || words.length > 0 || d.current === '1');
      row.hidden = !match;
      if (match) shown += 1;
    }
    // The folded table and its card (src/client/peek.ts) show the first page again.
    table.dispatchEvent(new Event('rows-filtered', { bubbles: true }));
    if (output) output.value = `${output.dataset.label ?? ''} ${shown} / ${rows.length}`;

    const next = new URLSearchParams();
    if (words.length > 0) next.set('q', String(data.get('q')).trim());
    if (party) next.set('party', party);
    if (area) next.set('area', area);
    if (district) next.set('district', district);
    if (includeFormer) next.set('former', '1');
    const query = next.toString();
    history.replaceState(null, '', query ? `?${query}` : location.pathname);
  };
  form.addEventListener('input', apply);
  form.addEventListener('submit', (e) => e.preventDefault());
  apply();
}

export {};
