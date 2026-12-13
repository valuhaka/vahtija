/**
 * Region drop-downs (the front page has two): each option's value is that
 * region's page, so choosing one opens it, even the one already chosen, as
 * after coming back to the page (combo-select's "combo-pick"). The default
 * choice the page opened with stays put. Without JavaScript the page lists
 * the same choices as links in a <noscript> block instead.
 */

for (const select of document.querySelectorAll<HTMLSelectElement>('select[data-region-select]')) {
  const start = select.querySelector<HTMLOptionElement>('option[data-placeholder]')?.selected
    ? select.value
    : null;
  const go = () => {
    if (select.value && select.value !== start) window.location.assign(select.value);
  };
  select.addEventListener('combo-pick', go);
  // The plain <select>, should combo-select not have run.
  select.addEventListener('change', () => {
    if (!select.classList.contains('combo-native')) go();
  });
}

export {};
