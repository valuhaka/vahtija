import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { loadPortraits, portraitOf, publicPortrait } from '../src/portraits.ts';

describe('portraits', () => {
  const dir = mkdtempSync(join(tmpdir(), 'portraits-'));
  mkdirSync(join(dir, 'eduskunta'));
  writeFileSync(join(dir, 'eduskunta', '1432.jpg'), 'jpg');
  writeFileSync(join(dir, 'eduskunta', '77.jpg'), 'jpg');
  writeFileSync(
    join(dir, 'eduskunta', 'manifest.json'),
    JSON.stringify({
      source: 'eduskunta',
      credit: 'Kuva: Eduskunta',
      people: {
        '1432': { key: 'portraits/eduskunta/1432.jpg', width: 590, height: 866 },
        '77': { key: 'portraits/eduskunta/77.jpg', width: 400, height: 520, credit: 'Kuva: Jane Doe' },
        '9': { key: 'portraits/eduskunta/9.jpg', width: 400, height: 520 },
        '10': { key: 'portraits/eduskunta/77.jpg' },
        '11': { key: '../../etc/passwd', width: 1, height: 1 },
      },
    }),
  );
  const map = loadPortraits(dir);

  it('reads the manifest and keeps only entries with a file and a size', () => {
    assert.deepEqual([...map.keys()].sort(), ['eduskunta:1432', 'eduskunta:77']);
    assert.equal(map.get('eduskunta:1432')?.credit, 'Kuva: Eduskunta');
    assert.equal(map.get('eduskunta:77')?.credit, 'Kuva: Jane Doe');
  });

  it('finds a person by identifier and gives the page a site path', () => {
    const found = portraitOf([{ scheme: 'kuntavaalit', value: 'x' }, { scheme: 'eduskunta', value: '1432' }], map);
    assert.ok(found);
    // Served at 264 px wide (twice the frame), its height in proportion.
    assert.deepEqual(publicPortrait(found), { src: '/assets/portraits/eduskunta/1432.jpg', width: 264, height: 387, credit: 'Kuva: Eduskunta' });
    assert.equal(portraitOf([{ scheme: 'eduskunta', value: '9' }], map), null);
  });

  it('has none without a folder', () => {
    assert.equal(loadPortraits(join(dir, 'missing')).size, 0);
  });
});
