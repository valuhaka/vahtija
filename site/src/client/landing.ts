/**
 * The front page's switch between the levels (landingExplorer in
 * src/render/home.ts): a tab shows its level's figure and, beside it, the
 * link or drop-down to its pages. The address remembers the tab (/#kunnat),
 * so a link can open on one (the old /kunnat/ redirects there) and scrolls to
 * it. The arrow under the search slides down to it.
 */
const cue = document.querySelector<HTMLButtonElement>('[data-scroll-cue]');
const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Just below the arrow, where the switch starts. */
const below = (smooth: boolean) =>
  cue && window.scrollTo({ top: cue.getBoundingClientRect().bottom + window.scrollY, behavior: smooth && !still() ? 'smooth' : 'auto' });

const root = document.querySelector<HTMLElement>('[data-explorer]');

if (root) {
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('[data-tab]')];
  const panels = [...root.querySelectorAll<HTMLElement>('[data-panel]')];

  const show = (id: string, remember: boolean): boolean => {
    if (!tabs.some((t) => t.dataset.tab === id)) return false;
    for (const t of tabs) t.setAttribute('aria-selected', String(t.dataset.tab === id));
    for (const p of panels) p.hidden = p.dataset.panel !== id;
    if (remember) history.replaceState(null, '', `#${id}`);
    return true;
  };

  for (const t of tabs) {
    t.addEventListener('click', () => show(t.dataset.tab!, true));
    t.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
      const next = tabs[(tabs.indexOf(t) + step + tabs.length) % tabs.length]!;
      next.focus();
      show(next.dataset.tab!, true);
    });
  }

  if (show(location.hash.slice(1), false)) below(false);
  window.addEventListener('hashchange', () => {
    if (show(location.hash.slice(1), false)) below(true);
  });
}

// The arrow at the foot of the first screen slides the page to just below it.
cue?.addEventListener('click', () => below(true));

export {};
