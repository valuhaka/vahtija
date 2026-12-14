import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DATA_LOCALES, hasData, type Locale } from '../src/i18n/index.ts';
import { robotsTxt, sitemapFiles, SITEMAP_CHUNK } from '../src/sitemap.ts';
import { aboutPath, layout, personPath } from '../src/render/layout.ts';
import { html } from '../src/render/html.ts';

test('the sitemap lists every page in each language it is in, with its other languages', () => {
  const files = sitemapFiles([aboutPath, (l) => personPath(l, { uuid: 'u-1', slug: 'aino-esimerkki' })], '2026-12-02');
  assert.deepEqual([...files.keys()], ['sitemap-1.xml', 'sitemap.xml']);
  const urls = files.get('sitemap-1.xml')!;
  // About in all three; a data page only in the languages that have data pages (DATA_LOCALES).
  assert.equal(urls.match(/<url>/g)?.length, 3 + DATA_LOCALES.length);
  if (!hasData('sv')) assert.doesNotMatch(urls, /\/sv\/edustajat\//);
  assert.match(urls, /<url><loc>https:\/\/xn--nestykset-u2aa\.fi\/sv\/[^<]+<\/loc><xhtml:link rel="alternate" hreflang="fi" href="https:\/\/xn--nestykset-u2aa\.fi\/tietoa\/"\/>/);
  assert.match(urls, /hreflang="x-default" href="https:\/\/xn--nestykset-u2aa\.fi\/tietoa\/"/);
  assert.match(files.get('sitemap.xml')!, /<loc>https:\/\/xn--nestykset-u2aa\.fi\/sitemap-1\.xml<\/loc><lastmod>2026-12-02<\/lastmod>/);
});

test('a big sitemap is split under one index', () => {
  const pages = Array.from({ length: SITEMAP_CHUNK }, (_, i) => (l: Locale) => `/${l}/p/${i}/`);
  const files = sitemapFiles(pages, '2026-12-02');
  assert.deepEqual([...files.keys()], ['sitemap-1.xml', 'sitemap-2.xml', 'sitemap-3.xml', 'sitemap.xml']);
});

test('robots.txt lets crawlers in and points to the sitemap', () => {
  assert.match(robotsTxt(), /^User-agent: \*\nAllow: \/\n/);
  assert.match(robotsTxt(), /Disallow: \/_pages\/\nDisallow: \/pagefind\//);
  assert.match(robotsTxt(), /Sitemap: https:\/\/xn--nestykset-u2aa\.fi\/sitemap\.xml\n$/);
});

test('a page has its canonical address, its languages and its summary', () => {
  const page = layout({
    locale: 'sv',
    title: 'Om',
    body: html`<p>x</p>`,
    pathFor: aboutPath,
    description: 'Vad <Vahti> är',
    breadcrumbs: [{ href: '', label: 'Om' }],
  });
  assert.match(page, /<meta name="description" content="Vad &lt;Vahti&gt; är">/);
  assert.match(page, /<link rel="canonical" href="https:\/\/xn--nestykset-u2aa\.fi\/sv\/[^"]+">/);
  assert.match(page, /<link rel="alternate" hreflang="fi" href="https:\/\/xn--nestykset-u2aa\.fi\/tietoa\/">/);
  assert.match(page, /<link rel="alternate" hreflang="x-default" href="https:\/\/xn--nestykset-u2aa\.fi\/tietoa\/">/);
  const ld = JSON.parse(page.match(/<script type="application\/ld\+json">(.*?)<\/script>/)![1]!);
  assert.equal(ld['@type'], 'BreadcrumbList');
  assert.equal(ld.itemListElement.length, 2);
  assert.match(ld.itemListElement[1].item, /^https:\/\/xn--nestykset-u2aa\.fi\/sv\//);
  assert.doesNotMatch(layout({ locale: 'fi', title: 'x', body: html``, noindex: true }), /rel="canonical"/);
});
