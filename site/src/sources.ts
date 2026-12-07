/**
 * The wellbeing-county sources, read from the pipeline's registry
 * (pipeline/config/sources.yaml) at build time, so the About page's table
 * follows the config without a site change.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

/** Why a source is or is not collected, as the About page says it. */
export type SourceStatus = 'collected' | 'robots' | 'unsupported' | 'disabled';

export interface CountySource {
  id: string;
  /** organisation slug, as in organisation.slug and the region page's URL. */
  org: string;
  name_fi: string;
  name_sv: string | null;
  /** The body: 'Aluevaltuusto' (council) or 'Aluehallitus' (board). */
  body_fi: string;
  body_sv: string | null;
  platform: string;
  /** The body's page on its publishing system. */
  url: string;
  /** Earliest meeting date collected, YYYY-MM-DD. */
  since: string | null;
  status: SourceStatus;
}

/** Display names of the publishing platforms; others are shown as written. */
export const PLATFORM_NAMES: Record<string, string> = {
  cloudnc: 'CloudNC',
  dynasty: 'Dynasty',
  tweb: 'Tweb',
  mfiles: 'M-Files',
  eduskunta: 'Eduskunta',
};

/** Path of the registry inside the repository, for links to it. */
export const SOURCES_FILE = 'pipeline/config/sources.yaml';

interface RawSource {
  id?: unknown;
  org?: unknown;
  org_name_fi?: unknown;
  org_name_sv?: unknown;
  org_kind?: unknown;
  body_name_fi?: unknown;
  body_name_sv?: unknown;
  platform?: unknown;
  base_url?: unknown;
  body_path?: unknown;
  since?: unknown;
  enabled?: unknown;
  note?: unknown;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/** `since` may be read as a string or (unquoted in YAML 1.1 readers) a Date. */
function day(v: unknown): string | null {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return text(v);
}

/**
 * A disabled source's reason: robots.txt when its note says so, an
 * unsupported system when the pipeline has no adapter for its platform,
 * otherwise just "not collected".
 */
function statusOf(raw: RawSource, hasAdapter: (platform: string) => boolean): SourceStatus {
  if (raw.enabled !== false) return 'collected';
  if (/robots\.txt/i.test(text(raw.note) ?? '')) return 'robots';
  const platform = text(raw.platform);
  if (platform && !hasAdapter(platform)) return 'unsupported';
  return 'disabled';
}

/**
 * Parses sources.yaml and returns the wellbeing-county rows (org_kind
 * `county`) in file order, which is the official order of the counties.
 */
export function parseCountySources(yamlText: string, hasAdapter: (platform: string) => boolean = () => true): CountySource[] {
  const doc = parse(yamlText) as { sources?: unknown } | null;
  const rows = Array.isArray(doc?.sources) ? (doc.sources as RawSource[]) : [];
  const out: CountySource[] = [];
  for (const raw of rows) {
    if (raw?.org_kind !== 'county') continue;
    const id = text(raw.id);
    const org = text(raw.org);
    const name = text(raw.org_name_fi);
    const base = text(raw.base_url);
    if (!id || !org || !name || !base) continue;
    const path = text(raw.body_path) ?? '';
    out.push({
      id,
      org,
      name_fi: name,
      name_sv: text(raw.org_name_sv),
      body_fi: text(raw.body_name_fi) ?? 'Aluevaltuusto',
      body_sv: text(raw.body_name_sv),
      platform: text(raw.platform) ?? '',
      url: base.replace(/\/+$/, '') + (path.startsWith('/') ? path : path ? `/${path}` : ''),
      since: day(raw.since),
      status: statusOf(raw, hasAdapter),
    });
  }
  return out;
}

/**
 * Reads the registry from a repository checkout. Returns null, with a
 * warning, when the file is not there (the site built on its own).
 */
export function loadCountySources(repoRoot: string): CountySource[] | null {
  const file = join(repoRoot, SOURCES_FILE);
  if (!existsSync(file)) {
    console.warn(`[vahtija] ${file} not found; the About page is built without the sources table`);
    return null;
  }
  // Document platforms are adapters in pipeline/adapters/<platform>.py.
  const adapters = join(repoRoot, 'pipeline', 'adapters');
  const hasAdapter = (platform: string) => existsSync(join(adapters, `${platform}.py`));
  return parseCountySources(readFileSync(file, 'utf8'), hasAdapter);
}
