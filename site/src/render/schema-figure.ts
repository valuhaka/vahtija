/**
 * The About page's database diagram: every table with its columns, and a
 * line from each column that points at another table to that table. Drawn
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

// Columns of the drawing, left to right, in the order the data flows. A table
// not named here goes to the last column, so a new one still shows.
// Four columns fit the About page's width.
const LAYOUT: string[][] = [
  ['organisation', 'body', 'meeting', 'missing_file', 'document', 'run_log', 'llm_cache'],
  ['agenda_item', 'extraction', 'vote_text', 'vote_extraction', 'membership'],
  ['roster', 'vote', 'roster_member', 'ballot'],
  ['person', 'person_name', 'person_identifier', 'person_link', 'party_membership', 'party'],
];

const CARD_W = 184;
const COL_GAP = 56;
const HEAD = 24;
const ROW = 15;
const CARD_GAP = 26;
// Room on the left for the first column's loops.
const PAD = 40;

const fix = (n: number): string => (Math.round(n * 10) / 10).toString();

interface Placed {
  name: string;
  x: number;
  y: number;
  col: number;
  h: number;
}

function place(schema: SchemaFile): Map<string, Placed> {
  const names = Object.keys(schema.tables);
  const columns = LAYOUT.map((c) => c.filter((t) => t in schema.tables));
  const known = new Set(LAYOUT.flat());
  columns[columns.length - 1]?.push(...names.filter((t) => !known.has(t)));
  const out = new Map<string, Placed>();
  columns.forEach((tables, col) => {
    let y = 0;
    for (const name of tables) {
      const h = HEAD + (schema.tables[name]?.columns.length ?? 0) * ROW + 6;
      out.set(name, { name, x: PAD + col * (CARD_W + COL_GAP), y, col, h });
      y += h + CARD_GAP;
    }
  });
  return out;
}

/** A link from a column's row to the target table's header. */
function link(from: Placed, row: number, to: Placed, declared: boolean): SafeHtml {
  const sy = from.y + HEAD + row * ROW + ROW / 2 + 1;
  const ty = to.y + HEAD / 2;
  let d: string;
  if (to.col === from.col) {
    // Same column: a loop out on the left.
    const out = Math.min(40, 14 + Math.abs(sy - ty) / 12);
    d = `M${fix(from.x)},${fix(sy)} C${fix(from.x - out)},${fix(sy)} ${fix(to.x - out)},${fix(ty)} ${fix(to.x - 2)},${fix(ty)}`;
  } else if (to.col < from.col) {
    const sx = from.x;
    const tx = to.x + CARD_W;
    const mid = (sx - tx) / 2;
    d = `M${fix(sx)},${fix(sy)} C${fix(sx - mid)},${fix(sy)} ${fix(tx + mid)},${fix(ty)} ${fix(tx + 2)},${fix(ty)}`;
  } else {
    const sx = from.x + CARD_W;
    const tx = to.x;
    const mid = (tx - sx) / 2;
    d = `M${fix(sx)},${fix(sy)} C${fix(sx + mid)},${fix(sy)} ${fix(tx - mid)},${fix(ty)} ${fix(tx - 2)},${fix(ty)}`;
  }
  return html`<path class="schema-link${declared ? '' : ' schema-loose'}" d="${d}" marker-end="url(#schema-arrow)"></path>`;
}

function card(p: Placed, schema: SchemaFile, facts: TableFacts, locale: Locale): SafeHtml {
  const table = schema.tables[p.name];
  const fact = facts[p.name];
  const rows = (table?.columns ?? []).map(
    (c, i) => html`<text class="schema-col${c.pk ? ' schema-pk' : ''}" x="${p.x + 8}" y="${p.y + HEAD + i * ROW + 12}">${c.name}</text>
<text class="schema-type" x="${p.x + CARD_W - 8}" y="${p.y + HEAD + i * ROW + 12}" text-anchor="end">${c.type}</text>`,
  );
  return html`<g class="schema-table${table?.view ? ' schema-view' : ''}" id="schema-${p.name}">${fact && html`<title>${fact.tip}</title>`}
<rect x="${p.x}" y="${p.y}" width="${CARD_W}" height="${p.h}" rx="4"></rect>
<line class="schema-rule" x1="${p.x}" y1="${p.y + HEAD}" x2="${p.x + CARD_W}" y2="${p.y + HEAD}"></line>
<text class="schema-name" x="${p.x + 8}" y="${p.y + 16}">${p.name}</text>
${fact && html`<text class="schema-n" x="${p.x + CARD_W - 8}" y="${p.y + 16}" text-anchor="end">${formatNumber(fact.n, locale)}</text>`}
${rows}</g>`;
}

export function schemaFigure(schema: SchemaFile, facts: TableFacts, locale: Locale, title: string): SafeHtml {
  const placed = place(schema);
  const links: SafeHtml[] = [];
  for (const p of placed.values()) {
    (schema.tables[p.name]?.columns ?? []).forEach((c, i) => {
      const to = c.ref ? placed.get(c.ref) : undefined;
      if (to) links.push(link(p, i, to, c.declared ?? true));
    });
  }
  const all = [...placed.values()];
  const width = PAD + 4 + (Math.max(...all.map((p) => p.col)) + 1) * (CARD_W + COL_GAP) - COL_GAP;
  const height = Math.max(...all.map((p) => p.y + p.h)) + 2;
  return html`<div class="scroll schema-scroll">
<svg class="schema-figure" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="schema-title">
<title id="schema-title">${title}</title>
<defs><marker id="schema-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L8 4 L0 8 z" class="schema-arrowhead"></path></marker></defs>
${links}${all.map((p) => card(p, schema, facts, locale))}
</svg>
</div>`;
}
