import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle, type Env } from '../src/worker.ts';
import { HSTS, SITE_ORIGIN } from '../src/render/layout.ts';
import { SITE_HOST } from '../src/origin.ts';

const assets: Env = { ASSETS: { fetch: async () => new Response('static', { status: 200 }) } };

test('plain http to the site redirects to https, keeping path and query', async () => {
  const res = await handle(new Request(`http://${SITE_HOST}/en/people/?q=x`), assets);
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('location'), `${SITE_ORIGIN}/en/people/?q=x`);
});

test('local http is served as is', async () => {
  const res = await handle(new Request('http://localhost:4321/'), assets);
  assert.equal(res.status, 200);
});

test('https is served as is', async () => {
  const res = await handle(new Request(`${SITE_ORIGIN}/`), assets);
  assert.equal(res.status, 200);
});

test('HSTS lasts at least six months', () => {
  const age = Number(/max-age=(\d+)/.exec(HSTS)?.[1]);
  assert.ok(age >= 182 * 24 * 3600);
});

test('the Worker runs first for every address it renders, as wrangler.jsonc says', async () => {
  const { readFileSync } = await import('node:fs');
  const { WORKER_FIRST_PATHS, isWorkerFirst } = await import('../src/worker-first.ts');
  const { routeOf } = await import('../src/pages.ts');
  const { apiRouteOf } = await import('../src/api.ts');
  const { reportLocaleOf } = await import('../src/report.ts');
  const wrangler = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  assert.equal(/"run_worker_first": (\[[^\]]*\])/.exec(wrangler)?.[1], JSON.stringify(WORKER_FIRST_PATHS).replace(/","/g, '", "'));
  const uuid = '0dd8ef48-19f7-5e55-9278-f1b9e7a6b9d1';
  const worker = [
    '/kokoukset/10744/', '/kokoukset/10744', '/sv/kokoukset/10744/', '/edustajat/abdifatah-qaaje/',
    `/aanestykset/${uuid}/`, `/aanestykset/${uuid}/a-name/`, `/upota/aanestykset/${uuid}/`, '/en/upota/edustajat/x/',
    '/api/v1', '/api/v1/', '/api/v1/meetings/12.json', '/api/v1/people/x.csv', `/api/v1/votes/${uuid}.json`,
    '/virheilmoitus/', '/virheilmoitus', '/sv/virheilmoitus/',
    '/puolueet/kok/', `/puolueet/${uuid}/kok/`, `/alueet/${uuid}/pirha/`, '/upota/pirha/', `/kokoukset/${uuid}/x/`, `/edustajat/${uuid}/x/`,
  ];
  for (const p of worker) {
    assert.ok(routeOf(p) || apiRouteOf(p) || reportLocaleOf(p), `${p} is a Worker address`);
    assert.ok(isWorkerFirst(p), `${p} runs the Worker first`);
  }
  for (const p of ['/', '/helsinki/', '/api/v1/index.json', '/assets/style.css', '/_pages/meetings/1.json']) {
    assert.ok(!isWorkerFirst(p), `${p} is a file`);
  }
});

test('an API address with no shard input is served from the files, else a JSON 404', async () => {
  const files: Env = {
    ASSETS: {
      fetch: async (r) => {
        const path = new URL(typeof r === 'string' ? r : r instanceof URL ? r.href : r.url).pathname;
        return path === '/api/v1/votes/2025.json' ? new Response('[]', { status: 200 }) : new Response('nope', { status: 404 });
      },
    },
  };
  const list = await handle(new Request(`${SITE_ORIGIN}/api/v1/votes/2025.json`), files);
  assert.equal(list.status, 200);
  assert.equal(await list.text(), '[]');
  const missing = await handle(new Request(`${SITE_ORIGIN}/api/v1/meetings/99999999.json`), files);
  assert.equal(missing.status, 404);
  assert.match(missing.headers.get('content-type') ?? '', /json/);
});

test('a page address with no shard input is served from the files (a large page the build wrote)', async () => {
  const res = await handle(new Request(`${SITE_ORIGIN}/kokoukset/99999999/`), assets);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'static');
});
