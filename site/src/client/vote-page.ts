/**
 * A vote's own page and its embed (src/render/vote-page.ts). Glossary
 * words (dfn.term) show their tip on hover and focus in CSS; a tap gives
 * them focus, so they work on a phone too. The share box has its own
 * script (src/client/share.ts).
 */

/*
 * Switching between the votes of one item (.vote-siblings, under the
 * table) loads another page. Keep the ballot table where it was on screen:
 * the figure above it changes height from vote to vote, so the new page
 * scrolls by that change instead of opening at the top. The table starts
 * where the figure ends. Kept within the page: the scroll is clamped.
 */
const KEEP = 'vahti:vote-keep';

function tableTop(): number | null {
  const figure = document.querySelector('.vote-page .vote-figure') ?? document.querySelector('.vote-page .vote-head');
  return figure ? figure.getBoundingClientRect().bottom : null;
}

function rememberOnSwitch(): void {
  document.querySelector('.vote-siblings')?.addEventListener('click', (e) => {
    const a = (e.target as Element).closest<HTMLAnchorElement>('a[href]');
    const me = e as MouseEvent;
    if (!a || me.button !== 0 || me.metaKey || me.ctrlKey || me.shiftKey || me.altKey) return;
    const top = tableTop();
    if (top === null) return;
    try {
      sessionStorage.setItem(KEEP, JSON.stringify({ path: new URL(a.href).pathname, top }));
    } catch {}
  });
}

function keepTable(): void {
  let kept: { path: string; top: number } | null = null;
  try {
    kept = JSON.parse(sessionStorage.getItem(KEEP) ?? 'null');
    sessionStorage.removeItem(KEEP);
  } catch {}
  if (!kept || kept.path !== location.pathname || location.hash) return;
  const place = (): void => {
    const top = tableTop();
    if (top === null) return;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    const y = Math.max(0, Math.min(max, window.scrollY + top - kept!.top));
    window.scrollTo({ top: y, behavior: 'instant' });
  };
  place();
  // The figure may still grow as the web font arrives; follow it until the reader scrolls.
  if (document.fonts.status !== 'loaded') {
    let moved = false;
    const stop = (): void => { moved = true; };
    for (const ev of ['wheel', 'touchstart', 'keydown']) window.addEventListener(ev, stop, { once: true, passive: true });
    void document.fonts.ready.then(() => { if (!moved) place(); });
  }
}


/*
 * Each party's squares as a block, the blocks side by side under their
 * side: the fewest rows that let them fit the width this screen gives
 * (src/render/vote-page.ts blockRows, which picks them for a wide screen).
 */
function blockRows(sizes: readonly number[], width: number, square: number, gap: number, blockGap: number): number {
  const tallest = Math.max(1, ...sizes);
  for (let rows = 1; rows < tallest; rows++) {
    const used = sizes.reduce((sum, n) => sum + Math.ceil(n / rows) * (square + gap) - gap, 0) + blockGap * (sizes.length - 1);
    if (used <= width) return rows;
  }
  return tallest;
}

function layoutBlocks(): void {
  for (const box of document.querySelectorAll<HTMLElement>('.seat-squares')) {
    const blocks = [...box.querySelectorAll<HTMLElement>('.seat-block')];
    const first = blocks[0]?.querySelector('i');
    if (!first) continue;
    const square = first.getBoundingClientRect().width;
    const gap = parseFloat(getComputedStyle(blocks[0]!).columnGap) || 0;
    const blockGap = parseFloat(getComputedStyle(box).columnGap) || 0;
    const sizes = blocks.map((b) => b.childElementCount);
    const rows = blockRows(sizes, box.clientWidth, square, gap, blockGap);
    blocks.forEach((b, i) => b.style.setProperty('--cols', String(Math.ceil(sizes[i]! / rows))));
  }
}

layoutBlocks();
keepTable();
rememberOnSwitch();
let pending = 0;
window.addEventListener('resize', () => {
  cancelAnimationFrame(pending);
  pending = requestAnimationFrame(layoutBlocks);
});
