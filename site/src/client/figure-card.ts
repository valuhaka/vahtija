/**
 * A figure or table too big for the page (the About page's database
 * diagram, its tables and small charts; src/render/figure-card.ts): shown at
 * the column's width in the page, and opened whole in a card over the page, the same card as a long table's (src/client/peek.ts),
 * with only the figure and a close button. A click or Enter on the figure
 * opens it; a click outside the card, Escape or the close button closes it.
 * The figure moves into the card and back, so its ids stay single.
 */
const icon = (d: string) =>
  `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" d="${d}"/></svg>`;
// Lucide's x and maximize-2 (ISC).
const CLOSE_ICON = icon('M18 6 6 18M6 6l12 12');
const OPEN_ICON = icon('M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7');

function enhance(figure: HTMLElement): void {
  const label = figure.dataset.label ?? figure.querySelector('svg title')?.textContent ?? '';
  const dialog = document.createElement('dialog');
  dialog.className = 'table-card figure-card';
  dialog.setAttribute('aria-label', label);
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'icon-btn table-card-close figure-card-close';
  const closeLabel = figure.dataset.close ?? '';
  close.setAttribute('aria-label', closeLabel);
  close.title = closeLabel;
  close.innerHTML = CLOSE_ICON;
  const body = document.createElement('div');
  body.className = 'table-card-body figure-card-body';
  dialog.append(close, body);
  document.body.append(dialog);

  figure.classList.add('figure-zoom');
  // The figure's content in a view of its own, so the fade leaves the expand mark whole.
  const view = document.createElement('div');
  view.className = 'figure-zoom-view';
  view.append(...Array.from(figure.childNodes));
  figure.append(view);
  const mark = document.createElement('span');
  mark.className = 'figure-zoom-mark';
  mark.innerHTML = OPEN_ICON;
  figure.append(mark);
  // A table wider than the column fades out at its right edge too.
  const wide = () =>
    !dialog.open &&
    figure.classList.toggle('wide', (figure.querySelector('.scroll')?.scrollWidth ?? view.scrollWidth) > view.clientWidth + 1);
  wide();
  new ResizeObserver(wide).observe(figure);
  figure.tabIndex = 0;
  figure.setAttribute('role', 'button');
  figure.setAttribute('aria-haspopup', 'dialog');
  figure.setAttribute('aria-label', label);

  const open = () => {
    figure.style.height = `${figure.offsetHeight}px`;
    body.append(...Array.from(view.childNodes));
    document.documentElement.classList.add('card-open');
    dialog.showModal();
    close.focus({ preventScroll: true });
  };
  figure.addEventListener('click', open);
  figure.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      open();
    }
  });

  close.addEventListener('click', () => dialog.close());
  let downOutside = false;
  dialog.addEventListener('pointerdown', (e) => {
    downOutside = e.target === dialog;
  });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog && downOutside) dialog.close();
  });
  dialog.addEventListener('close', () => {
    view.append(...Array.from(body.childNodes));
    figure.style.height = '';
    document.documentElement.classList.remove('card-open');
    figure.focus({ preventScroll: true });
  });
}

document.querySelectorAll<HTMLElement>('[data-figure-card]').forEach(enhance);
export {};
