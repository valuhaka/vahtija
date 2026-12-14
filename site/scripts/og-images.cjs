/**
 * Makes the link preview image, static/og/levels.png: a transparent 1200×630 picture of
 * Vahti's mascot with two of the site's own figures, each taken from its
 * level page: Eduskunta's hall, and the municipalities coloured by their
 * largest party.
 * The figures carry no words, so one image serves every language. Commit it.
 *
 *   just site og [origin]
 *
 * The origin defaults to the live site, [tool.vahti] site in pyproject.toml;
 * `just site preview` serves a local build at http://localhost:4321.
 *
 * Needs Playwright's Chromium, which the recipe installs
 * (`npx playwright install chromium`). PNG keeps the flat figures crisp, well under the
 * ~300 KB WhatsApp accepts.
 */
const { chromium } = require('playwright');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const ORIGIN =
  process.argv[2] ??
  /^site\s*=\s*"([^"]+)"/m.exec(readFileSync(join(__dirname, '..', '..', 'pyproject.toml'), 'utf8').split('[tool.vahti]')[1] ?? '')?.[1];
if (!ORIGIN) throw new Error('No origin given and no [tool.vahti] site in pyproject.toml');
// `just site og site::check` hands the next recipe's name in as the origin, since
// the recipe's argument takes everything after it: run other recipes separately.
if (!/^https?:\/\/[^/]/.test(ORIGIN)) {
  console.error(`Not a site address: ${ORIGIN}\nGive one like http://localhost:4321, or nothing for the live site; run other recipes separately.`);
  process.exit(2);
}
const OUT = join(__dirname, '..', 'static', 'og', 'levels.png');
const STYLE = readFileSync(join(__dirname, '..', 'static', 'style.css'), 'utf8');

/** Each level page and the figure on it, left to right. */
const LEVELS = [
  ['eduskunta', 'figure.seat-figure.hall'],
  ['kunnat', 'figure.seat-figure.municipalities'],
];

const LOGO = readFileSync(join(__dirname, '..', 'static', 'logo.svg'), 'utf8');

/**
 * The frame: Vahti's mascot and name, then the two figures, each tilted a
 * little: the hall in the middle, the municipalities on the right.
 */
const frame = (figures) => `<!doctype html>
<html lang="fi"><head><meta charset="utf-8"><style>${STYLE}</style><style>
html, body { margin: 0; width: 1200px; height: 630px; overflow: hidden; }
body { position: relative; background: transparent; }
.brand { position: absolute; left: 70px; top: 150px; flex-direction: column; gap: 14px; }
.brand svg { width: 200px; height: 200px; display: block; }
.brand-name { font-size: 76px; color: #8a9297; }
.card { position: absolute; }
.card.hall { left: 330px; top: 170px; transform: rotate(-4deg); }
.card .seat-figure { margin: 0 !important; padding: 0 !important; width: auto !important; max-width: none !important; }
.card .seat:not(.board) { stroke: none !important; }
.card svg { display: block; margin: 0 !important; max-width: none !important; }
.card.hall svg { width: 470px !important; height: auto !important; }
.card.municipalities { left: 845px; top: 35px; transform: rotate(-5deg); }
.card.municipalities svg { width: auto !important; height: 540px !important; }
</style></head>
<body>
<div class="brand">${LOGO}<span class="brand-name">äänestykset.fi</span></div>
${figures.map((f, i) => `<div class="card ${['hall', 'municipalities'][i]}">${f}</div>`).join('\n')}
</body></html>`;

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1200, height: 630 }, colorScheme: 'light' });
  const page = await context.newPage();
  const figures = [];
  for (const [segment, selector] of LEVELS) {
    await page.goto(`${ORIGIN}/${segment}/`, { waitUntil: 'networkidle' });
    figures.push(await page.locator(selector).first().evaluate((f) => f.outerHTML));
  }
  await page.setContent(frame(figures), { waitUntil: 'load' });
  // Each figure cropped to what it draws, so the maps' empty corners take no room.
  await page.evaluate(() => {
    for (const svg of document.querySelectorAll('.card svg')) {
      const b = svg.getBBox();
      const pad = Math.max(b.width, b.height) * 0.01;
      svg.setAttribute('viewBox', [b.x - pad, b.y - pad, b.width + 2 * pad, b.height + 2 * pad].join(' '));
    }
  });
  await page.screenshot({ path: OUT, omitBackground: true });
  await browser.close();
  console.log('static/og/levels.png');
})();
