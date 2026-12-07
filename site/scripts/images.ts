/**
 * Downloads the site's pictures into static/, so the site serves its own
 * copies and visitors' browsers need not contact other sites. Run once (and
 * again when something changes) and commit the files:
 *
 *   just site images
 *
 * - static/party-logos/<slug>.svg (or .png): each party's logo, the one its
 *   Wikidata item names (P154), from Wikimedia Commons. The item is found by
 *   the party's Finnish name (pipeline/config/parties.yaml); a party already
 *   with a logo file is skipped, so a hand-picked file stays.
 * - static/about/author-240.jpg: a small thumbnail of the author's photo
 *   for the About page, shrunk with site/scripts/thumbnail.py (PyMuPDF).
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { AUTHOR_PHOTO, AUTHOR_THUMBNAIL } from '../src/render/about.ts';

const SITE = fileURLToPath(new URL('..', import.meta.url));
const STATIC = join(SITE, 'static');
// Wikimedia asks automated clients for a descriptive User-Agent.
const HEADERS = { 'User-Agent': 'vahtija-site-build (https://github.com/valuhaka/vahtija)' };

async function get(url: string): Promise<Buffer> {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

interface Claim {
  mainsnak?: { datavalue?: { value?: unknown } };
}

/** The Commons file name of a party's logo, from the first matching Wikidata item that has one. */
async function logoFile(name: string): Promise<string | null> {
  const api = 'https://www.wikidata.org/w/api.php';
  const search = JSON.parse(
    (await get(`${api}?action=wbsearchentities&format=json&language=fi&uselang=fi&type=item&limit=5&search=${encodeURIComponent(name)}`)).toString(),
  ) as { search?: { id: string }[] };
  const ids = (search.search ?? []).map((s) => s.id);
  if (ids.length === 0) return null;
  const entities = JSON.parse(
    (await get(`${api}?action=wbgetentities&format=json&props=claims&ids=${ids.join('|')}`)).toString(),
  ) as { entities?: Record<string, { claims?: Record<string, Claim[]> }> };
  for (const id of ids) {
    const claims = entities.entities?.[id]?.claims ?? {};
    const file = claims.P154?.[0]?.mainsnak?.datavalue?.value;
    if (typeof file === 'string') return file;
  }
  return null;
}

/**
 * Slugs that are not a party and so have no logo. Searching Wikidata for
 * 'Sitoutumaton' (independents) finds Åland's Obunden Samling, whose Finnish
 * name is Sitoutumaton kokoomus, and its flag ended up on every independent.
 */
const NO_LOGO = new Set(['sit']);

async function partyLogos(): Promise<void> {
  const dir = join(STATIC, 'party-logos');
  await mkdir(dir, { recursive: true });
  const config = parse(await readFile(join(SITE, '..', 'pipeline', 'config', 'parties.yaml'), 'utf8')) as {
    parties: { slug: string; name_fi: string }[];
  };
  for (const { slug, name_fi } of config.parties) {
    if (NO_LOGO.has(slug)) continue;
    if (['svg', 'png', 'webp'].some((ext) => existsSync(join(dir, `${slug}.${ext}`)))) {
      console.log(`party-logos/${slug}: kept`);
      continue;
    }
    try {
      const file = await logoFile(name_fi);
      if (!file) {
        console.log(`party-logos/${slug}: no logo on Wikidata for ${name_fi}`);
        continue;
      }
      const ext = file.toLowerCase().endsWith('.svg') ? 'svg' : 'png';
      // Special:FilePath gives the file itself; with ?width= a PNG rendering of it.
      const url = `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file)}${ext === 'png' ? '?width=192' : ''}`;
      const body = await get(url);
      await writeFile(join(dir, `${slug}.${ext}`), body);
      console.log(`party-logos/${slug}.${ext}: ${Math.round(body.length / 1024)} kB from ${file}`);
    } catch (e) {
      console.warn(`party-logos/${slug}: ${(e as Error).message}`);
    }
  }
}

async function authorThumbnail(): Promise<void> {
  const dir = join(STATIC, 'about');
  await mkdir(dir, { recursive: true });
  const tmp = await mkdtemp(join(tmpdir(), 'vahtija-images-'));
  const original = join(tmp, 'author');
  await writeFile(original, await get(AUTHOR_PHOTO));
  // 240 px: the photo shows at 120 px, so twice that for sharp screens.
  const run = spawnSync('uv', ['run', 'python', join(SITE, 'scripts', 'thumbnail.py'), original, join(dir, AUTHOR_THUMBNAIL), '240'], {
    cwd: join(SITE, '..'),
    stdio: 'inherit',
  });
  if (run.status !== 0) throw new Error('thumbnail.py failed');
}

await partyLogos();
await authorThumbnail();
