/**
 * The Hyvinvointialueet and Kunnat pages: hovering or focusing a county's button picks
 * out the county on the map, and hovering a county on the map picks out its
 * button. Both are links to the county's page, so without JavaScript only
 * the picking out is missing.
 *
 * A shape on the map drawn before its neighbours has half of its border
 * painted over by them, so the one hovered (and the one selected) is moved
 * to the end of its group, to be painted last with its whole border.
 */

const links = [...document.querySelectorAll<HTMLElement | SVGElement>('[data-region]')];

/** Picks out one region everywhere it is shown, and paints its shapes last so no neighbour covers their border. */
function mark(slug: string | null): void {
  for (const el of links) {
    const on = slug !== null && el.dataset.region === slug;
    el.classList.toggle('hover', on);
    if (on) raise(el);
  }
  if (slug === null) raiseSelected();
}

function raise(el: Element): void {
  if (el instanceof SVGElement && el.parentNode && el.parentNode.lastElementChild !== el) el.parentNode.appendChild(el);
}

const raiseSelected = () => {
  for (const selected of document.querySelectorAll('svg .selected')) raise(selected.closest('a') ?? selected);
};
raiseSelected();

for (const el of links) {
  const slug = el.dataset.region ?? null;
  el.addEventListener('mouseenter', () => mark(slug));
  el.addEventListener('mouseleave', () => mark(null));
  el.addEventListener('focus', () => mark(slug));
  el.addEventListener('blur', () => mark(null));
}

/* Leaving by a link sends no mouseleave: drop the picking out on return by Back. */
addEventListener('pageshow', (e) => {
  if (!e.persisted) return;
  mark(null);
});

/*
 * The map fills the window under its top (static/style.css): measure where
 * that top is, since the banners above it can wrap to more lines.
 */
const head = document.querySelector<HTMLElement>('.county-map-head');
if (head) {
  const place = (): void => {
    head.style.setProperty('--map-top', `${Math.round(head.getBoundingClientRect().top + window.scrollY)}px`);
  };
  place();
  addEventListener('resize', place);
}
