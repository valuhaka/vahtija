/**
 * Writes data/homepages.json: the official website of each council's body
 * (Eduskunta, the wellbeing services counties, the municipalities) and of
 * each party, keyed by the slug the site uses. The top of a region's and a
 * party's page links to it (src/homepages.ts). Run with `just site
 * homepages`; the output is committed, so the build needs no network.
 *
 * Municipalities: the `website` column of
 * ../docs/municipalities/sources-survey.csv, which the scouting script
 * (scripts/scout_municipal_sources.py) found and checked, joined to the
 * site's slugs through data/kunnat.json (by municipality code). Åland's
 * municipalities are not in the survey.
 *
 * Eduskunta, the counties and the parties: by hand, below; checked in
 * December 2026. A party or parliamentary group with no site of its own
 * (a one-person group, the unaffiliated) is left out.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = join(dirname(fileURLToPath(import.meta.url)), '..');

const REGIONS: Record<string, string> = {
  eduskunta: 'https://www.eduskunta.fi/',
  itauusimaa: 'https://itauusimaa.fi/',
  keusote: 'https://www.keusote.fi/',
  luvn: 'https://www.luvn.fi/',
  vakehyva: 'https://www.vakehyva.fi/',
  varha: 'https://www.varha.fi/',
  satasote: 'https://www.satasote.fi/',
  omahame: 'https://www.omahame.fi/',
  pirha: 'https://www.pirha.fi/',
  paijatha: 'https://paijatha.fi/',
  kymenhva: 'https://www.kymenhva.fi/',
  eksote: 'https://www.eksote.fi/',
  eloisa: 'https://etelasavonha.fi/',
  pshva: 'https://pshyvinvointialue.fi/',
  siunsote: 'https://www.siunsote.fi/',
  hyvaks: 'https://www.hyvaks.fi/',
  hyvaep: 'https://www.hyvaep.fi/',
  pohjanmaa: 'https://pohjanmaanhyvinvointi.fi/',
  soite: 'https://www.soite.fi/',
  pohde: 'https://pohde.fi/',
  kainuu: 'https://hyvinvointialue.kainuu.fi/',
  lapha: 'https://lapha.fi/',
};

const PARTIES: Record<string, string> = {
  kok: 'https://www.kokoomus.fi/',
  ps: 'https://www.perussuomalaiset.fi/',
  sd: 'https://sdp.fi/',
  kesk: 'https://keskusta.fi/',
  vihr: 'https://www.vihreat.fi/',
  vas: 'https://vasemmisto.fi/',
  r: 'https://sfp.fi/',
  kd: 'https://www.kd.fi/',
  liik: 'https://liikenyt.fi/',
  vkk: 'https://valtakuuluukansalle.fi/',
};

/** The survey's columns are plain: no quoted commas in code, name or website. */
function surveyWebsites(csv: string): Map<string, string> {
  const [head, ...rows] = csv.trim().split('\n');
  const cols = head!.split(',');
  const code = cols.indexOf('code');
  const website = cols.indexOf('website');
  return new Map(
    rows.map((r) => r.split(',')).filter((c) => c[website]?.startsWith('https://')).map((c) => [c[code]!, c[website]!]),
  );
}

const survey = surveyWebsites(await readFile(join(SITE, '..', 'docs', 'municipalities', 'sources-survey.csv'), 'utf8'));
const kunnat = JSON.parse(await readFile(join(SITE, 'data', 'kunnat.json'), 'utf8')) as {
  regions: { code: string; slug: string | null }[];
};
const municipalities: Record<string, string> = {};
const missing: string[] = [];
for (const k of kunnat.regions) {
  if (!k.slug) continue;
  const url = survey.get(k.code);
  if (url) municipalities[k.slug] = url;
  else missing.push(k.slug);
}

const out = {
  source: 'scripts/homepages-data.ts: municipalities from docs/municipalities/sources-survey.csv, the rest by hand',
  regions: Object.fromEntries(Object.entries({ ...municipalities, ...REGIONS }).sort(([a], [b]) => a.localeCompare(b))),
  parties: PARTIES,
};
await writeFile(join(SITE, 'data', 'homepages.json'), `${JSON.stringify(out, null, 1)}\n`);
console.log(`${Object.keys(out.regions).length} regions, ${Object.keys(PARTIES).length} parties${missing.length ? `; no website: ${missing.join(', ')}` : ''}`);
