/**
 * Makes the link preview image, static/og/levels.png: a 1200×630 picture of
 * the three levels side by side, each the site's own figure taken from its
 * level page: Eduskunta's hall, the wellbeing services counties with each
 * council's block, and the municipalities coloured by their largest party.
 * The figures carry no words, so one image serves every language. Commit it.
 *
 *   NODE_PATH=$(npm root -g) node scripts/og-images.cjs [origin]
 *
 * The origin defaults to the live site, [tool.vahti] site in pyproject.toml;
 * `just site preview` serves a local build at http://localhost:4321.
 *
 * Needs Playwright with Chromium (not a dependency of the site; any global
 * install will do). PNG keeps the flat figures crisp, well under the
 * ~300 KB WhatsApp accepts.
 */
const { chromium } = require('playwright');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const ORIGIN =
  process.argv[2] ??
  /^site\s*=\s*"([^"]+)"/m.exec(readFileSync(join(__dirname, '..', '..', 'pyproject.toml'), 'utf8').split('[tool.vahti]')[1] ?? '')?.[1];
if (!ORIGIN) throw new Error('No origin given and no [tool.vahti] site in pyproject.toml');
const OUT = join(__dirname, '..', 'static', 'og', 'levels.png');
const STYLE = readFileSync(join(__dirname, '..', 'static', 'style.css'), 'utf8');

/** Each level page and the figure on it, left to right. */
const LEVELS = [
  ['eduskunta', 'figure.seat-figure.hall'],
  ['hyvinvointialueet', 'figure.seat-figure.counties'],
  ['kunnat', 'figure.seat-figure.municipalities'],
];

/** The frame: the hall, then the two maps as tall as the frame allows, in a row. */
const frame = (figures) => `<!doctype html>
<html lang="fi"><head><meta charset="utf-8"><style>${STYLE}</style><style>
html, body { margin: 0; width: 1200px; height: 630px; background: var(--page); overflow: hidden; }
main { height: 630px; display: flex; align-items: center; justify-content: space-evenly; }
.seat-figure svg { margin: 0 !important; max-width: none !important; }
.seat-figure.hall svg { width: 420px !important; height: auto !important; }
.seat-figure.counties svg, .seat-figure.municipalities svg { width: auto !important; height: 570px !important; }
.seat-figure { flex: none; width: auto !important; max-width: none !important; margin: 0 !important; padding: 0 !important; }
</style></head>
<body><main>${figures.join('')}</main></body></html>`;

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
    for (const svg of document.querySelectorAll('svg')) {
      const b = svg.getBBox();
      const pad = Math.max(b.width, b.height) * 0.01;
      svg.setAttribute('viewBox', [b.x - pad, b.y - pad, b.width + 2 * pad, b.height + 2 * pad].join(' '));
    }
  });
  await page.screenshot({ path: OUT });
  await browser.close();
  console.log('static/og/levels.png');
})();
