/**
 * A vote's own page and its embed (src/render/vote-page.ts). Glossary
 * words (dfn.term) show their tip on hover and focus in CSS; a tap gives
 * them focus, so they work on a phone too. The share box has its own
 * script (src/client/share.ts).
 */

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
let pending = 0;
window.addEventListener('resize', () => {
  cancelAnimationFrame(pending);
  pending = requestAnimationFrame(layoutBlocks);
});
