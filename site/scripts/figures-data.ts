/**
 * Refreshes the two data files the seat figures on the Parties page are
 * drawn from (src/seat-figures.ts). Run with `just site figures-data`; the
 * output is committed, so the build itself needs no network.
 *
 *   data/eduskunta-seating.json   who sits in which seat of the plenary hall:
 *       Eduskunta open data, table SeatingOfParliament
 *       (https://avoindata.eduskunta.fi), CC BY 4.0, Eduskunta.
 *
 *   data/kunnat.json   the municipalities as SVG paths, on the same scale as
 *       the counties: Statistics Finland, "Kunnat 1:4 500 000" (layer
 *       tilastointialueet:kunta4500k), CC BY 4.0, Tilastokeskus, from the
 *       same WFS or GitHub copy. Each gets its Vahtija slug and wellbeing
 *       county from ../docs/municipalities/councils-2025.csv; Åland's have
 *       neither.
 *
 *   data/hyvinvointialueet.json   the wellbeing services counties as SVG paths:
 *       Statistics Finland, "Hyvinvointialueet 1:4 500 000"
 *       (layer tilastointialueet:hyvinvointialue4500k), CC BY 4.0,
 *       Tilastokeskus. Read from the Statistics Finland WFS at geo.stat.fi,
 *       or, where that host is out of reach, from the same layer as saved in
 *       Statistics Finland's own GitHub repository (Jsonstatgraphs).
 *
 * The boundaries come in ETRS-TM35FIN (EPSG:3067) metres, a flat projection
 * made for Finland, so they are only scaled into the figure's box, then
 * simplified (Douglas-Peucker) and stripped of small islands to stay small
 * enough to inline in the page. Each county also gets an anchor, where its
 * block of councillors goes: the city its council sits in (COUNTY_SEATS),
 * or, for Helsinki and Åland, which have no county council, the point inside
 * the county farthest from its border.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION } from '../src/version.ts';

const SITE = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(SITE, 'data');
const CONTACT = process.env.VAHTI_CONTACT ?? '';
const HEADERS = { 'user-agent': `vahtija-site/${VERSION}${CONTACT ? ` (${CONTACT})` : ''}` };

const SEATING_URL = 'https://avoindata.eduskunta.fi/api/v1/tables/SeatingOfParliament/rows';
const WFS_URL =
  'https://geo.stat.fi/geoserver/tilastointialueet/wfs?service=WFS&version=2.0.0&request=GetFeature' +
  '&typeName=tilastointialueet:hyvinvointialue4500k&outputFormat=application/json&srsName=EPSG:3067';
const GITHUB_URL =
  'https://raw.githubusercontent.com/StatisticsFinland/Jsonstatgraphs/main/stories/fixtures/geo-hyvinvointialue4500k.geojson';
const KUNTA_WFS_URL = WFS_URL.replace('hyvinvointialue4500k', 'kunta4500k');
const KUNTA_GITHUB_URL = GITHUB_URL.replace('hyvinvointialue4500k', 'kunta4500k');
const COUNCILS_CSV = join(SITE, '..', 'docs', 'municipalities', 'councils-2025.csv');

/**
 * County numbers in Statistics Finland's and the Ministry of Justice's files
 * -> Vahtija organisation slug (pipeline/elections.py COUNTY_ORGS). 90 is
 * Helsinki and 91 Åland: on the map, but neither has a county council.
 */
const COUNTY_ORGS: Record<string, string> = {
  '01': 'itauusimaa',
  '02': 'keusote',
  '03': 'luvn',
  '04': 'vakehyva',
  '05': 'varha',
  '06': 'satasote',
  '07': 'omahame',
  '08': 'pirha',
  '09': 'paijatha',
  '10': 'kymenhva',
  '11': 'eksote',
  '12': 'eloisa',
  '13': 'pshva',
  '14': 'siunsote',
  '15': 'hyvaks',
  '16': 'hyvaep',
  '17': 'pohjanmaa',
  '18': 'soite',
  '19': 'pohde',
  '20': 'kainuu',
  '21': 'lapha',
};

/**
 * The city each county council sits in, as WGS84 latitude and longitude (the
 * city centre), projected onto the map like the boundaries.
 */
const COUNTY_SEATS: Record<string, { city: string; lat: number; lon: number }> = {
  '01': { city: 'Porvoo', lat: 60.3932, lon: 25.6649 },
  '02': { city: 'Hyvinkää', lat: 60.6306, lon: 24.8589 },
  '03': { city: 'Espoo', lat: 60.2055, lon: 24.6559 },
  '04': { city: 'Vantaa', lat: 60.2934, lon: 25.0378 },
  '05': { city: 'Turku', lat: 60.4518, lon: 22.2666 },
  '06': { city: 'Pori', lat: 61.4851, lon: 21.7974 },
  '07': { city: 'Hämeenlinna', lat: 60.9959, lon: 24.4643 },
  '08': { city: 'Tampere', lat: 61.4978, lon: 23.761 },
  '09': { city: 'Lahti', lat: 60.9827, lon: 25.6612 },
  '10': { city: 'Kotka', lat: 60.4664, lon: 26.9458 },
  '11': { city: 'Lappeenranta', lat: 61.0587, lon: 28.1887 },
  '12': { city: 'Mikkeli', lat: 61.6886, lon: 27.2723 },
  '13': { city: 'Kuopio', lat: 62.8924, lon: 27.677 },
  '14': { city: 'Joensuu', lat: 62.601, lon: 29.7636 },
  '15': { city: 'Jyväskylä', lat: 62.2426, lon: 25.7473 },
  '16': { city: 'Seinäjoki', lat: 62.7903, lon: 22.8403 },
  '17': { city: 'Vaasa', lat: 63.0951, lon: 21.6165 },
  '18': { city: 'Kokkola', lat: 63.8385, lon: 23.1307 },
  '19': { city: 'Oulu', lat: 65.0121, lon: 25.4651 },
  '20': { city: 'Kajaani', lat: 64.2273, lon: 27.7285 },
  '21': { city: 'Rovaniemi', lat: 66.5039, lon: 25.7294 },
};

/**
 * WGS84 latitude and longitude -> ETRS-TM35FIN (EPSG:3067) easting and
 * northing in metres: transverse Mercator on GRS80, central meridian 27°E,
 * scale 0.9996, false easting 500 km (Krüger's series, to the millimetre).
 */
function tm35fin(lat: number, lon: number): Point {
  const a = 6378137;
  const f = 1 / 298.257222101;
  const n = f / (2 - f);
  const A = (a / (1 + n)) * (1 + n ** 2 / 4 + n ** 4 / 64);
  const alpha = [n / 2 - (2 * n ** 2) / 3 + (5 * n ** 3) / 16, (13 * n ** 2) / 48 - (3 * n ** 3) / 5, (61 * n ** 3) / 240];
  const phi = (lat * Math.PI) / 180;
  const dl = ((lon - 27) * Math.PI) / 180;
  const e = (2 * Math.sqrt(n)) / (1 + n);
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - e * Math.atanh(e * Math.sin(phi)));
  const xi = Math.atan(t / Math.cos(dl));
  const eta = Math.atanh(Math.sin(dl) / Math.sqrt(1 + t * t));
  let x = xi;
  let y = eta;
  alpha.forEach((al, i) => {
    const j = 2 * (i + 1);
    x += al * Math.sin(j * xi) * Math.cosh(j * eta);
    y += al * Math.cos(j * xi) * Math.sinh(j * eta);
  });
  return [500000 + 0.9996 * A * y, 0.9996 * A * x];
}

/** Width of the figure's box; the height follows from Finland's shape. */
const WIDTH = 600;
const MARGIN = 12;
/** Douglas-Peucker tolerance and smallest island kept, in figure units. */
const TOLERANCE = 0.6;
const MIN_ISLAND = 6;

type Point = [number, number];
type Ring = Point[];

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

// --- Eduskunta seating ----------------------------------------------------------

interface SeatingPage {
  columnNames: string[];
  rowData: string[][];
  hasMore: boolean;
}

async function seating(): Promise<void> {
  const rows: string[][] = [];
  let columns: string[] = [];
  for (let page = 0; page < 10; page++) {
    const data = (await getJson(`${SEATING_URL}?perPage=100&page=${page}`)) as SeatingPage;
    columns = data.columnNames;
    rows.push(...data.rowData);
    if (!data.hasMore) break;
  }
  const col = (name: string) => {
    const i = columns.indexOf(name);
    if (i < 0) throw new Error(`SeatingOfParliament has no column ${name}`);
    return i;
  };
  const [id, seat, last, first, party, minister] = ['hetekaId', 'seatNumber', 'lastname', 'firstname', 'party', 'minister'].map(col);
  const seats = rows
    .map((r) => ({
      seat: Number(r[seat!]),
      eduskunta_id: r[id!] ?? '',
      name: `${r[first!] ?? ''} ${r[last!] ?? ''}`.trim(),
      party: r[party!] || null,
      minister: r[minister!] === 't',
    }))
    .sort((a, b) => a.seat - b.seat);
  const body = {
    source: 'Eduskunta, avoin data: SeatingOfParliament (CC BY 4.0)',
    url: 'https://avoindata.eduskunta.fi',
    fetched_on: new Date().toISOString().slice(0, 10),
    seats,
  };
  await writeFile(join(OUT, 'eduskunta-seating.json'), `${JSON.stringify(body, null, 1)}\n`);
  console.log(`[figures] ${seats.length} seats -> data/eduskunta-seating.json`);
}

// --- County boundaries -------------------------------------------------------------

interface Feature {
  properties: Record<string, unknown>;
  geometry: { type: 'Polygon' | 'MultiPolygon'; coordinates: number[][][] | number[][][][] };
}

function area(ring: Ring): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j]![0] - ring[i]![0]) * (ring[j]![1] + ring[i]![1]);
  return a / 2;
}

function simplify(points: Ring, tolerance: number): Ring {
  if (points.length < 4) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = points[a]!;
    const [bx, by] = points[b]!;
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    let worst = -1;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = points[i]!;
      const d = len === 0 ? Math.hypot(px - ax, py - ay) : Math.abs(dy * px - dx * py + bx * ay - by * ax) / len;
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > tolerance) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/** Distance from a point to the nearest edge of the rings, negative outside. */
function signedDistance(p: Point, rings: Ring[]): number {
  let inside = false;
  let best = Infinity;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[i]!;
      const [bx, by] = ring[j]!;
      if (ay > p[1] !== by > p[1] && p[0] < ((bx - ax) * (p[1] - ay)) / (by - ay) + ax) inside = !inside;
      const dx = bx - ax;
      const dy = by - ay;
      const t = dx === 0 && dy === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (dx * dx + dy * dy)));
      best = Math.min(best, Math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy));
    }
  }
  return inside ? best : -best;
}

/** The point inside the polygon farthest from its border (a coarse-to-fine grid search). */
function anchor(rings: Ring[]): Point {
  const xs = rings[0]!.map((p) => p[0]);
  const ys = rings[0]!.map((p) => p[1]);
  let [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  let best: Point = [(x0 + x1) / 2, (y0 + y1) / 2];
  let bestD = signedDistance(best, rings);
  for (let round = 0; round < 6; round++) {
    const n = 24;
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j <= n; j++) {
        const p: Point = [x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * j) / n];
        const d = signedDistance(p, rings);
        if (d > bestD) [best, bestD] = [p, d];
      }
    }
    const w = (x1 - x0) / 4;
    const h = (y1 - y0) / 4;
    [x0, x1, y0, y1] = [best[0] - w, best[0] + w, best[1] - h, best[1] + h];
  }
  return best;
}

const round = (n: number) => Math.round(n * 10) / 10;

async function boundaries(wfs: string, github: string): Promise<{ data: { features: Feature[] }; source: string }> {
  try {
    return { data: (await getJson(wfs)) as { features: Feature[] }, source: wfs };
  } catch (err) {
    console.warn(`[figures] ${(err as Error).message}; reading the GitHub copy instead`);
    return { data: (await getJson(github)) as { features: Feature[] }, source: github };
  }
}

const polygons = (f: Feature): number[][][][] =>
  f.geometry.type === 'Polygon' ? [f.geometry.coordinates as number[][][]] : (f.geometry.coordinates as number[][][][]);

/**
 * Metres east/north -> figure units right/down, fitted to Finland's extent
 * in `features`. The counties and the municipalities cover the same land,
 * so both get the same box and line up.
 */
function projection(features: Feature[]): { height: number; project: (p: number[]) => Point } {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const f of features) {
    for (const poly of polygons(f)) {
      for (const [x, y] of poly[0]! as unknown as Point[]) {
        [minX, maxX, minY, maxY] = [Math.min(minX, x), Math.max(maxX, x), Math.min(minY, y), Math.max(maxY, y)];
      }
    }
  }
  const scale = (WIDTH - 2 * MARGIN) / (maxX - minX);
  const height = Math.ceil((maxY - minY) * scale + 2 * MARGIN);
  return { height, project: ([x, y]: number[]): Point => [MARGIN + (x! - minX) * scale, MARGIN + (maxY - y!) * scale] };
}

/** One area's SVG path, its largest polygon (for an anchor) and its bounding box. */
function shape(
  f: Feature,
  project: (p: number[]) => Point,
  tolerance: number,
  minIsland: number,
): { path: string; largest: Ring[]; box: [number, number, number, number] } {
  const rings: Ring[] = [];
  let largest: Ring[] = [];
  let largestArea = 0;
  for (const poly of polygons(f)) {
    const projected = poly.map((ring) => ring.map(project));
    const outer = Math.abs(area(projected[0]!));
    if (outer > largestArea) [largest, largestArea] = [projected, outer];
    if (outer < minIsland) continue;
    for (const ring of projected) {
      const s = simplify(ring, tolerance);
      if (s.length >= 4 && Math.abs(area(s)) >= minIsland) rings.push(s);
    }
  }
  // A small municipality whose every polygon is under the island limit keeps its largest one.
  if (rings.length === 0 && largest.length > 0) rings.push(simplify(largest[0]!, tolerance / 4));
  const path = rings
    .map((ring) => `M${ring.slice(0, -1).map(([x, y]) => `${round(x)} ${round(y)}`).join('L')}Z`)
    .join('');
  const xs = rings.flatMap((r) => r.map((p) => p[0]));
  const ys = rings.flatMap((r) => r.map((p) => p[1]));
  const box: [number, number, number, number] = [
    round(Math.min(...xs)),
    round(Math.min(...ys)),
    round(Math.max(...xs)),
    round(Math.max(...ys)),
  ];
  return { path, largest, box };
}

async function counties(): Promise<void> {
  const { data, source } = await boundaries(WFS_URL, GITHUB_URL);
  const { height, project } = projection(data.features);

  const regions = data.features
    .map((f) => {
      const code = String(f.properties.hyvinvointialue ?? f.properties.hyvinvointialue_koodi ?? '').padStart(2, '0');
      const { path, largest } = shape(f, project, TOLERANCE, MIN_ISLAND);
      const seat = COUNTY_SEATS[code];
      const [ax, ay] = seat ? project(tm35fin(seat.lat, seat.lon)) : anchor(largest);
      return {
        code,
        slug: COUNTY_ORGS[code] ?? null,
        name_fi: String(f.properties.nimi ?? ''),
        name_sv: f.properties.namn ? String(f.properties.namn) : null,
        seat: seat?.city ?? null,
        anchor: [round(ax), round(ay)],
        path,
      };
    })
    .sort((a, b) => a.code.localeCompare(b.code));

  const body = {
    source: 'Tilastokeskus, Hyvinvointialueet 1:4 500 000 (CC BY 4.0)',
    url: source,
    fetched_on: new Date().toISOString().slice(0, 10),
    width: WIDTH,
    height,
    regions,
  };
  await writeFile(join(OUT, 'hyvinvointialueet.json'), `${JSON.stringify(body)}\n`);
  console.log(`[figures] ${regions.length} counties -> data/hyvinvointialueet.json (${height} high)`);
}

// --- Municipal boundaries -------------------------------------------------------------

/** Finer than the counties: a municipality page zooms in on its county. */
const KUNTA_TOLERANCE = 0.25;
const KUNTA_MIN_ISLAND = 0.6;

/** councils-2025.csv: code -> slug, county slug. A plain split: its fields have no commas or quotes. */
async function councilsByCode(): Promise<Map<string, { slug: string; county: string }>> {
  const [header, ...lines] = (await readFile(COUNCILS_CSV, 'utf8')).trim().split('\n');
  const cols = header!.split(',');
  const at = (name: string) => cols.indexOf(name);
  const out = new Map<string, { slug: string; county: string }>();
  for (const line of lines) {
    const f = line.split(',');
    out.set(f[at('code')]!, { slug: f[at('slug')]!, county: f[at('county')]! });
  }
  return out;
}

async function municipalities(): Promise<void> {
  // The projection is the counties', so a municipality sits where its county does.
  const { data: countyData } = await boundaries(WFS_URL, GITHUB_URL);
  const { height, project } = projection(countyData.features);
  const { data, source } = await boundaries(KUNTA_WFS_URL, KUNTA_GITHUB_URL);
  const councils = await councilsByCode();
  const regions = data.features
    .map((f) => {
      const code = String(f.properties.kunta ?? f.properties.natcode ?? '').padStart(3, '0');
      const { path, largest, box } = shape(f, project, KUNTA_TOLERANCE, KUNTA_MIN_ISLAND);
      const [ax, ay] = anchor(largest);
      const council = councils.get(code);
      return {
        code,
        slug: council?.slug ?? null,
        county: council?.county || null,
        name_fi: String(f.properties.nimi ?? ''),
        name_sv: f.properties.namn ? String(f.properties.namn) : null,
        anchor: [round(ax), round(ay)],
        box,
        path,
      };
    })
    .sort((a, b) => a.code.localeCompare(b.code));
  const missing = [...councils.keys()].filter((code) => !regions.some((r) => r.code === code));
  if (missing.length > 0) console.warn(`[figures] no boundary for municipality ${missing.join(', ')}`);
  const body = {
    source: 'Tilastokeskus, Kunnat 1:4 500 000 (CC BY 4.0)',
    url: source,
    fetched_on: new Date().toISOString().slice(0, 10),
    width: WIDTH,
    height,
    regions,
  };
  await writeFile(join(OUT, 'kunnat.json'), `${JSON.stringify(body)}\n`);
  console.log(`[figures] ${regions.length} municipalities -> data/kunnat.json (${height} high)`);
}

const only = process.argv[2];
if (!only || only === 'seating') await seating();
if (!only || only === 'counties') await counties();
if (!only || only === 'municipalities') await municipalities();
