/**
 * The header's language menu (a <details>, so it opens without JavaScript):
 * Escape or a click outside closes it.
 */
const languages = document.querySelector<HTMLDetailsElement>('details.lang-menu');
if (languages) {
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && languages.open) {
      languages.open = false;
      languages.querySelector('summary')?.focus();
    }
  });
  document.addEventListener('click', (e) => {
    if (languages.open && !languages.contains(e.target as Node)) languages.open = false;
  });
}

/*
 * Back and Forward bring a page back as it was left (the back-forward cache),
 * a figure's link just clicked still focused: let it go before leaving, so
 * the figure shows no seat or area as picked out on return.
 */
addEventListener('pagehide', () => {
  const active = document.activeElement;
  if ((active instanceof HTMLElement || active instanceof SVGElement) && active.closest('.seat-figure')) active.blur();
});
export {};
