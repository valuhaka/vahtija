/**
 * Region drop-downs (the front page has two): each option's value is that region's page, so choosing
 * one opens it. Without JavaScript the page lists the same choices as links
 * in a <noscript> block instead.
 */

for (const select of document.querySelectorAll<HTMLSelectElement>('select[data-region-select]')) {
  const start = select.value;
  select.addEventListener('change', () => {
    if (select.value && select.value !== start) window.location.assign(select.value);
  });
}
