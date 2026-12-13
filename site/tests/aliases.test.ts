import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fold, matches } from '../src/client/fold.ts';
import { ABBREVIATIONS, otherNames, regionNames, SAMI_NAMES } from '../src/aliases.ts';

test('folding drops accents and spells out the letters that do not decompose', () => {
  assert.equal(fold('Häkkinen Åbo Öberg'), 'hakkinen abo oberg');
  assert.equal(fold('Soađegilli'), 'soadegilli');
  assert.equal(fold('Uʹccjuuʹǩ'), 'uccjuuk');
  assert.equal(fold('Suäʹđjel'), 'suadjel');
  assert.equal(fold('ŋ ŧ ž č š ø æ ß'), 'n t z c s o ae ss');
});

test('a query matches by any name, folded, word by word', () => {
  const sodankyla = regionNames({ slug: 'sodankyla', name_fi: 'Sodankylä', name_sv: 'Sodankylä' }).join(' ');
  assert.ok(matches(sodankyla, 'soadegilli'));
  assert.ok(matches(sodankyla, 'Soađegilli'));
  assert.ok(matches(sodankyla, 'sodankyla'));
  assert.ok(!matches(sodankyla, 'inari'));
  const helsinki = { slug: 'helsinki', name_fi: 'Helsinki', name_sv: 'Helsingfors' };
  assert.deepEqual(otherNames(helsinki, 'Helsingfors'), ['Helsinki']);
  assert.deepEqual(otherNames(helsinki, 'Helsinki'), ['Helsingfors']);
  assert.ok(matches(`Välfärdsområdet Birkaland Pirkanmaan hyvinvointialue`, 'pirkanmaa'));
});

test('the Sami homeland municipalities have their Sami names', () => {
  assert.deepEqual(Object.keys(SAMI_NAMES).sort(), ['enontekio', 'inari', 'sodankyla', 'utsjoki']);
  assert.deepEqual(regionNames({ slug: 'inari', name_fi: 'Inari', name_sv: 'Enare' }), ['Inari', 'Enare', 'Anár', 'Aanaar', 'Âʹvvel']);
});

test('the wellbeing services counties are found by their abbreviations', () => {
  const luvn = regionNames({ slug: 'luvn', name_fi: 'Länsi-Uudenmaan hyvinvointialue', name_sv: 'Västra Nylands välfärdsområde' }).join(' ');
  assert.ok(matches(luvn, 'LUVN'));
  assert.ok(matches(luvn, 'luvn'));
  const siun = regionNames({ slug: 'siunsote', name_fi: 'Pohjois-Karjalan hyvinvointialue', name_sv: null }).join(' ');
  assert.ok(matches(siun, 'siun sote'));
  assert.ok(matches(siun, 'siunsote'));
  assert.ok(!matches(siun, 'luvn'));
  const counties = JSON.parse(readFileSync(new URL('../data/hyvinvointialueet.json', import.meta.url), 'utf8')) as { regions: { slug: string | null }[] };
  const slugs = counties.regions.map((r) => r.slug).filter((s): s is string => Boolean(s));
  assert.deepEqual(Object.keys(ABBREVIATIONS).sort(), slugs.sort());
});

test('a municipality is found by its genitive and by its authorities, each name once', () => {
  const tampere = { slug: 'tampere', name_fi: 'Tampere', name_sv: 'Tammerfors', genitive_fi: 'Tampereen' };
  assert.deepEqual(regionNames(tampere, ['Kaupunginvaltuusto', 'Kaupunginhallitus', 'Kaupunginvaltuusto']), [
    'Tampere',
    'Tammerfors',
    'Tampereen',
    'Tampereen kaupunginvaltuusto',
    'Tampereen kaupunginhallitus',
  ]);
  assert.deepEqual(regionNames({ ...tampere, genitive_fi: null }, ['Kaupunginvaltuusto']), ['Tampere', 'Tammerfors']);
});
