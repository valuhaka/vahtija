/**
 * "Show only possible votes" on a meeting page: hides the agenda items (and
 * so their rows) whose `data-candidate` is 0, then tells the table's pager
 * (src/client/peek.ts). The form is hidden in the HTML and only shown here,
 * so without JavaScript every item is listed and no dead control appears.
 */

const form = document.querySelector<HTMLElement>('[data-item-filter]');
const box = form?.querySelector<HTMLInputElement>('#only-candidates');
const table = document.querySelector<HTMLTableElement>('table.meeting-table');

if (form && box && table) {
  form.hidden = false;
  box.addEventListener('change', () => {
    table.querySelectorAll<HTMLTableRowElement>('tbody tr').forEach((row) => {
      row.hidden = box.checked && row.dataset.candidate !== '1';
    });
    table.dispatchEvent(new Event('rows-filtered', { bubbles: true }));
  });
}
