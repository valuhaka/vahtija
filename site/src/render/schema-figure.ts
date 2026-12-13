/**
 * The About page's database diagram, drawn as a DAG: each table below the
 * tables it points at, its keys and links in rows and its other columns
 * listed under them, and a line to each table it points at. Drawn
 * from data/schema.json, which `just site figures` writes from the schema in
 * the pipeline's code (pipeline/schema_doc.py, also docs/schema.md). Plain
 * SVG in the inventory's style; wider than the text column, so it scrolls.
 */
import { formatNumber, type Locale } from '../i18n/index.ts';
import { html, type SafeHtml } from './html.ts';

export interface SchemaColumn {
  name: string;
  type: string;
  pk: boolean;
  /** The table this column points at. */
  ref?: string;
  /** A foreign key in the database; false when only the code joins on it. */
  declared?: boolean;
}

export interface SchemaFile {
  groups: { title: string; tables: string[] }[];
  tables: Record<string, { view: boolean; columns: SchemaColumn[] }>;
}

/** A table's count and tip, from the inventory, keyed by table name. */
export type TableFacts = Record<string, { n: number; tip: string } | undefined>;

// Where each table goes: [column, layer]. Layers run top to bottom and a
// table sits below every table it points at, so the links make a DAG drawn
// downwards (tests/schema-figure.test.ts checks this). The meeting records
// take the first three columns, people and parties the fourth. A table not
// named here goes under the last layer, so a new one still shows.
export const PLACE: Record<string, [number, number]> = {
  organisation: [0, 0],
  party: [3, 0],
  body: [0, 1],
  election_result: [1, 1],
  person: [3, 1],
  meeting: [0, 2],
  roster: [2, 2],
  person_name: [3, 2],
  document: [0, 3],
  missing_file: [1, 3],
  roster_member: [2, 3],
  person_identifier: [3, 3],
  agenda_item: [0, 4],
  extraction: [1, 4],
  attachment_text: [2, 4],
  person_link: [3, 4],
  vote: [0, 5],
  vote_extraction: [1, 5],
  party_membership: [3, 5],
  ballot: [0, 6],
  run_log: [1, 6],
  current_party: [2, 5],
  llm_cache: [2, 6],
  membership: [3, 6],
};
const COLUMNS = 4;

const CARD_W = 168;
const GUTTER = 52;
const HEAD = 24;
const ROW = 15;
const MORE_ROW = 13;
const LAYER_GAP = 44;
// Characters of the other columns' list per line (10.5px text in a card).
const WRAP = 30;

const fix = (n: number): string => (Math.round(n * 10) / 10).toString();

/** Keys and links get a row each; the other columns are listed under them. */
const keyed = (c: SchemaColumn): boolean => c.pk || !!c.ref;

function wrap(names: string[]): string[] {
  const lines: string[] = [];
  let line = '';
  for (const n of names) {
    const next = line ? `${line}, ${n}` : n;
    if (line && next.length > WRAP) {
      lines.push(`${line},`);
      line = n;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

interface Placed {
  name: string;
  col: number;
  layer: number;
  x: number;
  y: number;
  h: number;
  keys: SchemaColumn[];
  rest: string[];
}

interface Layout {
  cards: Map<string, Placed>;
  /** Top and bottom of each layer. */
  top: number[];
  bottom: number[];
  width: number;
  height: number;
}

function layout(schema: SchemaFile): Layout {
  const names = Object.keys(schema.tables);
  const lastLayer = Math.max(...Object.values(PLACE).map(([, l]) => l));
  let extra = 0;
  const spot = (name: string): [number, number] => PLACE[name] ?? [extra % COLUMNS, lastLayer + 1 + Math.floor(extra++ / COLUMNS)];
  const cards = new Map<string, Placed>();
  for (const name of names) {
    const [col, layer] = spot(name);
    const columns = schema.tables[name]?.columns ?? [];
    const keys = columns.filter(keyed);
    const rest = wrap(columns.filter((c) => !keyed(c)).map((c) => c.name));
    const h = HEAD + keys.length * ROW + rest.length * MORE_ROW + 8;
    cards.set(name, { name, col, layer, x: GUTTER + col * (CARD_W + GUTTER), y: 0, h, keys, rest });
  }
  const layers = Math.max(...[...cards.values()].map((c) => c.layer)) + 1;
  const top: number[] = [];
  const bottom: number[] = [];
  let y = 0;
  for (let l = 0; l < layers; l++) {
    const here = [...cards.values()].filter((c) => c.layer === l);
    for (const c of here) c.y = y;
    top.push(y);
    bottom.push(y + Math.max(0, ...here.map((c) => c.h)));
    y = (bottom[l] ?? y) + LAYER_GAP;
  }
  return { cards, top, bottom, width: GUTTER + COLUMNS * (CARD_W + GUTTER), height: (bottom.at(-1) ?? 0) + 2 };
}

/**
 * A link from the top of one table to the bottom of the table it points at,
 * in straight runs through the gaps between cards: up into the gap above,
 * along it to a gutter between columns, up the gutter to the gap under the
 * target's layer, and along it to the target. A table right above goes
 * straight up. ``lane`` spreads links that share a gap.
 */
function link(from: Placed, to: Placed, declared: boolean, lane: number, l: Layout): SafeHtml {
  const off = ((lane % 7) - 3) * 4;
  const sx = from.x + CARD_W / 2 + off * 2;
  const tx = to.x + CARD_W / 2 + off * 2;
  const ty = to.y + to.h + 2;
  const gapAbove = (layer: number) => (l.top[layer] ?? 0) - LAYER_GAP / 2 + off;
  const gapBelow = (layer: number) => (l.bottom[layer] ?? 0) + LAYER_GAP / 2 + off;
  let points: [number, number][];
  if (to.col === from.col && to.layer === from.layer - 1) {
    points = [
      [sx, from.y],
      [sx, ty],
    ];
  } else if (to.layer === from.layer - 1) {
    const gy = gapAbove(from.layer);
    points = [
      [sx, from.y],
      [sx, gy],
      [tx, gy],
      [tx, ty],
    ];
  } else {
    // The gutter on the target's side, or for the same column the outer one.
    const gutter = to.col < from.col ? from.col : to.col > from.col ? from.col + 1 : from.col === COLUMNS - 1 ? COLUMNS : from.col;
    const gx = gutter * (CARD_W + GUTTER) + GUTTER / 2 + off;
    const up = gapAbove(from.layer);
    const down = gapBelow(to.layer);
    points = [
      [sx, from.y],
      [sx, up],
      [gx, up],
      [gx, down],
      [tx, down],
      [tx, ty],
    ];
  }
  const d = points.map(([x, y], i) => `${i ? 'L' : 'M'}${fix(x)},${fix(y)}`).join(' ');
  return html`<path class="schema-link${declared ? '' : ' schema-loose'}" d="${d}" marker-end="url(#schema-arrow)"></path>`;
}

function card(p: Placed, schema: SchemaFile, facts: TableFacts, locale: Locale): SafeHtml {
  const table = schema.tables[p.name];
  const fact = facts[p.name];
  const keyY = (i: number) => p.y + HEAD + i * ROW + 12;
  const restY = (i: number) => p.y + HEAD + p.keys.length * ROW + i * MORE_ROW + 13;
  const keys = p.keys.map(
    (c, i) => html`<text class="schema-col${c.pk ? ' schema-pk' : ''}" x="${p.x + 8}" y="${keyY(i)}">${c.name}</text>
<text class="schema-type" x="${p.x + CARD_W - 8}" y="${keyY(i)}" text-anchor="end">${c.ref ? (c.name.length + c.ref.length > WRAP - 4 ? '→' : `→ ${c.ref}`) : 'PK'}</text>`,
  );
  const rest = p.rest.map((line, i) => html`<text class="schema-more" x="${p.x + 8}" y="${restY(i)}">${line}</text>`);
  const tip = [fact?.tip, (table?.columns ?? []).map((c) => `${c.name} ${c.type}`).join('\n')].filter(Boolean).join('\n\n');
  return html`<g class="schema-table${table?.view ? ' schema-view' : ''}" id="schema-${p.name}"><title>${tip}</title>
<rect x="${p.x}" y="${p.y}" width="${CARD_W}" height="${p.h}" rx="4"></rect>
<line class="schema-rule" x1="${p.x}" y1="${p.y + HEAD}" x2="${p.x + CARD_W}" y2="${p.y + HEAD}"></line>
<text class="schema-name" x="${p.x + 8}" y="${p.y + 16}">${p.name}</text>
${fact && html`<text class="schema-n" x="${p.x + CARD_W - 8}" y="${p.y + 16}" text-anchor="end">${formatNumber(fact.n, locale)}</text>`}
${keys}${rest}</g>`;
}

/** Every link as [from, to, declared], one per pair of tables. */
export function schemaLinks(schema: SchemaFile): [string, string, boolean][] {
  const out: [string, string, boolean][] = [];
  for (const [name, table] of Object.entries(schema.tables)) {
    const seen = new Set<string>();
    for (const c of table.columns) {
      if (!c.ref || !(c.ref in schema.tables) || seen.has(c.ref)) continue;
      seen.add(c.ref);
      out.push([name, c.ref, c.declared ?? true]);
    }
  }
  return out;
}

export function schemaFigure(schema: SchemaFile, facts: TableFacts, locale: Locale, title: string): SafeHtml {
  const l = layout(schema);
  const links = schemaLinks(schema).map(([from, to, declared], i) => {
    const a = l.cards.get(from);
    const b = l.cards.get(to);
    return a && b ? link(a, b, declared, i, l) : '';
  });
  return html`<div class="scroll schema-scroll">
<svg class="schema-figure" viewBox="0 0 ${l.width} ${l.height}" width="${l.width}" height="${l.height}" role="img" aria-labelledby="schema-title">
<title id="schema-title">${title}</title>
<defs><marker id="schema-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L8 4 L0 8 z" class="schema-arrowhead"></path></marker></defs>
${links}${[...l.cards.values()].map((p) => card(p, schema, facts, locale))}
</svg>
</div>`;
}
