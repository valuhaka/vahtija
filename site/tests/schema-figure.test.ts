import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PLACE, schemaFigure, schemaLinks, type SchemaFile } from '../src/render/schema-figure.ts';

const schema = JSON.parse(readFileSync(new URL('../data/schema.json', import.meta.url), 'utf8')) as SchemaFile;

test('every table has a place, below every table it points at', () => {
  for (const name of Object.keys(schema.tables)) assert.ok(PLACE[name], `add ${name} to PLACE in src/render/schema-figure.ts`);
  for (const [from, to] of schemaLinks(schema)) {
    assert.ok((PLACE[to]?.[1] ?? 0) < (PLACE[from]?.[1] ?? 0), `${from} → ${to} must point up a layer or more`);
  }
});

test('the figure lists every column of every table', () => {
  const svg = schemaFigure(schema, {}, 'en', 'Tables').__html;
  for (const [name, table] of Object.entries(schema.tables)) {
    for (const c of table.columns) assert.ok(new RegExp(`\\b${c.name}\\b`).test(svg), `${name}.${c.name}`);
  }
});
