/**
 * A figure too big for the page (the About page's database diagram,
 * src/render/inventory.ts): shown small in the page, and opened whole in a
 * card over the page, the same card as a long table's (src/client/peek.ts),
 * with only the figure and a close button. A click or Enter on the figure
 * opens it; a click outside the card, Escape or the close button closes it.
 * The figure moves into the card and back, so its ids stay single.
 */
const CLOSE_ICON =
  '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" d="M18 6 6 18M6 6l12 12"/></svg>';

function enhance(figure: HTMLElement): void {
  const label = figure.querySelector('svg title')?.textContent ?? '';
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
  figure.tabIndex = 0;
  figure.setAttribute('role', 'button');
  figure.setAttribute('aria-haspopup', 'dialog');
  figure.setAttribute('aria-label', label);

  const open = () => {
    figure.style.height = `${figure.offsetHeight}px`;
    body.append(...Array.from(figure.childNodes));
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
    figure.append(...Array.from(body.childNodes));
    figure.style.height = '';
    document.documentElement.classList.remove('card-open');
    figure.focus({ preventScroll: true });
  });
}

document.querySelectorAll<HTMLElement>('[data-figure-card]').forEach(enhance);
export {};
