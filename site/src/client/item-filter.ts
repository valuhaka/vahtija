/**
 * "Show only possible votes" on a meeting page: hides agenda items whose
 * `data-candidate` is 0. The checkbox is hidden in the HTML and only shown
 * here, so without JavaScript every item is listed and no dead control appears.
 */

const box = document.querySelector<HTMLInputElement>('#only-candidates');
const wrapper = box?.closest<HTMLElement>('.filter');

if (box && wrapper) {
  wrapper.hidden = false;
  box.addEventListener('change', () => {
    document.querySelectorAll<HTMLTableRowElement>('table.items tbody tr').forEach((li) => {
      li.hidden = box.checked && li.dataset.candidate !== '1';
    });
  });
}
