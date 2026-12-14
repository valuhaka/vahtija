/**
 * Where the site is served, such as https://example.fi.
 *
 * The one place it is written is `site` in the [tool.vahti] table of the
 * repository's pyproject.toml; change it there and nothing else. The build,
 * the tests and the local server read it from that file. The Worker cannot
 * read files, so `wrangler deploy` is given it as the constant VAHTI_SITE,
 * and its host as the custom domain (`just site deploy` and the deploy
 * workflow, see scripts/site.ts).
 */
import { readPyproject, tomlString } from './version.ts';

/** Set by `wrangler deploy --define VAHTI_SITE:'"https://example.fi"'`; absent under Node. */
declare const VAHTI_SITE: string | undefined;

/**
 * The [tool.vahti] site: an https origin with no path or trailing slash.
 * A domain with letters outside ASCII (https://ääni.fi) may be written as it
 * reads; it is returned in its ASCII (punycode) form (https://xn--ni-uiaa.fi),
 * which is what links, the sitemap and Cloudflare's custom domain take.
 */
export function parseSite(pyproject: string): string {
  const site = tomlString(pyproject, 'tool.vahti', 'site');
  if (!site) throw new Error('pyproject.toml has no [tool.vahti] site');
  const url = new URL(site);
  if (url.protocol !== 'https:' || site.endsWith('/') || `${url.origin}/` !== url.href) {
    throw new Error(`[tool.vahti] site must be an origin like https://example.fi, not ${site}`);
  }
  return url.origin;
}

function readSite(): string {
  if (typeof VAHTI_SITE === 'string') return VAHTI_SITE;
  const pyproject = readPyproject();
  if (pyproject === null) throw new Error('VAHTI_SITE was not defined for the Worker (scripts/site.ts)');
  return parseSite(pyproject);
}

/**
 * Where the site is served. Link previews (Open Graph, Twitter cards) need
 * absolute URLs: WhatsApp, LinkedIn and the rest do not resolve relative ones.
 */
export const SITE_ORIGIN = readSite();

/** The bare host, example.fi: the Worker's custom domain. */
export const SITE_HOST = new URL(SITE_ORIGIN).host;
