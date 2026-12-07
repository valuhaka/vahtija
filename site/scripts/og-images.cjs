/**
 * Makes the link preview image, static/og/levels.png: a transparent 1200×630 picture of
 * Vahti's mascot and the three levels scattered around it, each the site's own figure taken from its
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

const LOGO = readFileSync(join(__dirname, '..', 'static', 'logo.svg'), 'utf8');

/**
 * The frame: Vahti's mascot and name, and the three figures scattered around
 * it as tilted cards: the hall above, the county map below it, the municipalities right.
 */
const frame = (figures) => `<!doctype html>
<html lang="fi"><head><meta charset="utf-8"><style>${STYLE}</style><style>
html, body { margin: 0; width: 1200px; height: 630px; overflow: hidden; }
body { position: relative; background: transparent; }
.brand { position: absolute; left: 70px; top: 150px; flex-direction: column; gap: 14px; }
.brand svg { width: 200px; height: 200px; display: block; }
.brand-name { font-size: 76px; color: var(--text); -webkit-text-stroke: 8px #fff; paint-order: stroke fill; }
.card { position: absolute; background: #fff; border-radius: 18px; padding: 18px;
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.08), 0 10px 30px rgb(30 45 60 / 0.16); }
.card .seat-figure { margin: 0 !important; padding: 0 !important; width: auto !important; max-width: none !important; }
.card svg { display: block; margin: 0 !important; max-width: none !important; }
.card.hall { left: 300px; top: 150px; transform: rotate(-4deg); }
.card.hall svg { width: 330px !important; height: auto !important; }
.card.counties { left: 680px; top: 262px; transform: rotate(5deg); }
.card.municipalities { left: 935px; top: 40px; transform: rotate(-5deg); }
.card.counties svg { width: auto !important; height: 290px !important; }
.card.municipalities svg { width: auto !important; height: 340px !important; }
</style></head>
<body>
<div class="brand">${LOGO}<span class="brand-name">Vahti</span></div>
${figures.map((f, i) => `<div class="card ${['hall', 'counties', 'municipalities'][i]}">${f}</div>`).join('\n')}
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
