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
 * On a phone, the header's links and buttons fold behind three lines
 * (static/style.css). Without this script they stay in the header's row.
 */
const header = document.querySelector<HTMLElement>('.site-header');
const toggle = header?.querySelector<HTMLButtonElement>('.menu-toggle');
if (header && toggle) {
  const setOpen = (open: boolean) => {
    header.classList.toggle('menu-open', open);
    toggle.setAttribute('aria-expanded', String(open));
  };
  header.classList.add('has-menu');
  toggle.hidden = false;
  toggle.addEventListener('click', () => setOpen(toggle.getAttribute('aria-expanded') !== 'true'));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && header.classList.contains('menu-open')) {
      setOpen(false);
      toggle.focus();
    }
  });
  document.addEventListener('click', (e) => {
    if (header.classList.contains('menu-open') && !header.contains(e.target as Node)) setOpen(false);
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
