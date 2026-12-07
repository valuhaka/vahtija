/**
 * Portraits of representatives, shown on their pages when we have one.
 *
 * The pipeline keeps the photos in the archive's R2 bucket, one folder per
 * source with a manifest (portraits/eduskunta/manifest.json, PR #123):
 *
 *   { "source": "eduskunta", "credit": "Kuva: Eduskunta",
 *     "people": { "1432": { "key": "portraits/eduskunta/1432.jpg",
 *                           "width": 600, "height": 800, "credit"?: "..." } } }
 *
 * A person's entry is found by their identifier of the same scheme (an
 * MP's 'eduskunta' id is Eduskunta's HenkiloNro). The build reads a local
 * copy of that tree (VAHTI_PORTRAITS_DIR, default ../data/portraits, laid
 * out as the bucket's portraits/ folder) and copies only the photos of the
 * people it publishes into dist/assets/portraits/: served by the site
 * itself, never linked from the source. No copy, or no entry: no portrait,
 * and the page shows no frame.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface Portrait {
  /** Path on the site: /assets/portraits/eduskunta/1432.jpg. */
  src: string;
  width: number;
  height: number;
  credit: string | null;
}

/** A portrait the build can publish: where it is on disk, where it goes, and its size as served. */
export interface PortraitFile extends Portrait {
  file: string;
  /** Path under dist/. */
  out: string;
}

interface Manifest {
  source?: string;
  credit?: string;
  people?: Record<string, { key?: string; width?: number; height?: number; credit?: string }>;
}

/**
 * The width the site serves a portrait at: twice the 132 px frame, for
 * sharp screens. The build resizes each photo to it (scripts/build.ts);
 * Eduskunta's originals are 590 x 866, about 360 KB.
 */
export const PORTRAIT_WIDTH = 264;

const SAFE = /^[a-z0-9-]+$/;
const SAFE_FILE = /^[A-Za-z0-9._-]+\.(jpe?g|png|webp)$/;

/** Every portrait in a local copy of the bucket's portraits/ folder, by "scheme:id". */
export function loadPortraits(dir: string): Map<string, PortraitFile> {
  const out = new Map<string, PortraitFile>();
  if (!existsSync(dir)) return out;
  for (const scheme of readdirSync(dir)) {
    if (!SAFE.test(scheme)) continue;
    const manifestFile = join(dir, scheme, 'manifest.json');
    if (!existsSync(manifestFile)) continue;
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as Manifest;
    for (const [id, entry] of Object.entries(manifest.people ?? {})) {
      const name = (entry.key ?? `${id}.jpg`).split('/').pop() ?? '';
      const file = join(dir, scheme, name);
      if (!SAFE_FILE.test(name) || !existsSync(file) || !entry.width || !entry.height) continue;
      const out_ = `assets/portraits/${scheme}/${name.replace(/\.[a-z]+$/i, '.jpg')}`;
      const width = Math.min(PORTRAIT_WIDTH, entry.width);
      out.set(`${scheme}:${id}`, {
        src: `/${out_}`,
        out: out_,
        file,
        width,
        height: Math.round((entry.height * width) / entry.width),
        credit: entry.credit ?? manifest.credit ?? null,
      });
    }
  }
  return out;
}

/** A person's portrait, by any of their identifiers. */
export function portraitOf(identifiers: readonly { scheme: string; value: string }[], portraits: ReadonlyMap<string, PortraitFile>): PortraitFile | null {
  for (const { scheme, value } of identifiers) {
    const found = portraits.get(`${scheme}:${value}`);
    if (found) return found;
  }
  return null;
}

/** What a page needs of a portrait (the shard keeps no paths on disk). */
export function publicPortrait(p: PortraitFile): Portrait {
  return { src: p.src, width: p.width, height: p.height, credit: p.credit };
}
