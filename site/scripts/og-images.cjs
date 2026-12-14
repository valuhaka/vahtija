/**
 * Makes the link preview images, static/og/{fi,sv,en}.png: 1200×630, Vahti's
 * mascot and the front page's question in that language, nothing else.
 * Commit them.
 *
 *   just site og
 *
 * The question is the lander's title (`home.title` in src/i18n/), so the
 * picture says what the page it is shared from says. Needs Playwright's
 * Chromium, which the recipe installs (`npx playwright install chromium`).
 * PNG keeps the flat drawing crisp, well under the ~300 KB WhatsApp accepts.
 */
const { chromium } = require('playwright');
const { readFileSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');

const STATIC = join(__dirname, '..', 'static');
const LOGO = readFileSync(join(STATIC, 'logo.svg'), 'utf8');
const STYLE = readFileSync(join(STATIC, 'style.css'), 'utf8');
// The dictionaries are TypeScript; their titles are plain one-line strings.
const title = (locale) => {
  const src = readFileSync(join(__dirname, '..', 'src', 'i18n', `${locale}.ts`), 'utf8');
  const m = /\bhome:\s*\{[^]*?\btitle:\s*'([^']+)'/.exec(src);
  if (!m) throw new Error(`No home title in src/i18n/${locale}.ts`);
  return m[1];
};

const frame = (locale, text) => `<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8"><style>${STYLE}</style><style>
html, body { margin: 0; width: 1200px; height: 630px; min-height: 0; overflow: hidden; }
body { display: flex; flex-direction: row; align-items: center; gap: 56px; padding: 0 96px 0 80px; box-sizing: border-box; background: var(--page); }
.face { flex: none; width: 360px; height: 360px; }
.face svg { width: 100%; height: 100%; display: block; }
.slogan { margin: 0; font-size: 84px; line-height: 1.08; font-weight: 600; letter-spacing: -0.01em; color: var(--text); text-wrap: balance; hyphens: manual; }
</style></head>
<body><div class="face">${LOGO}</div><p class="slogan">${text}</p></body></html>`;

(async () => {
  mkdirSync(join(STATIC, 'og'), { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, colorScheme: 'light' });
  // Served from static/, so the stylesheet's fonts load.
  await page.goto(pathToFileURL(join(STATIC, 'style.css')).href);
  for (const locale of ['fi', 'sv', 'en']) {
    await page.setContent(frame(locale, title(locale)), { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    const out = join(STATIC, 'og', `${locale}.png`);
    await page.screenshot({ path: out });
    console.log(`static/og/${locale}.png`);
  }
  await browser.close();
})();
