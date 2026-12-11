/**
 * Serve dist/ on http://localhost:4321 for local viewing, the way Cloudflare
 * does: a file when there is one (index.html for a directory), else the
 * Worker (src/worker.ts), which renders meeting and person pages from their
 * shards and otherwise answers with the language's 404 page. Not for
 * production.
 */
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle, type Env } from '../src/worker.ts';
import { searchPageLocale } from '../src/search-preview.ts';

const DIST = fileURLToPath(new URL('../dist', import.meta.url));
const PORT = Number(process.env.PORT ?? 4321);

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
};

/** A static file's response, or null when there is no file at that path. */
async function fileResponse(urlPath: string, status = 200): Promise<Response | null> {
  const file = await resolveFile(urlPath);
  if (!file) return null;
  try {
    const body = await readFile(file);
    return new Response(body, { status, headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' } });
  } catch {
    return null;
  }
}

/** dist/ as the Worker's ASSETS binding, with Cloudflare's 404-page rule. */
const assets: Env['ASSETS'] = {
  async fetch(input) {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const found = await fileResponse(path);
    if (found) return found;
    const locale = /^\/(sv|en)\//.exec(path)?.[1];
    return (
      (await fileResponse(locale ? `/${locale}/404.html` : '/404.html', 404)) ??
      new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } })
    );
  },
};

async function resolveFile(urlPath: string): Promise<string | null> {
  const path = normalize(join(DIST, decodeURIComponent(urlPath)));
  if (!path.startsWith(DIST)) return null;
  try {
    const info = await stat(path);
    return info.isDirectory() ? join(path, 'index.html') : path;
  } catch {
    return null;
  }
}

export function serve(port: number = PORT): void {
  createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://localhost:${port}`);
    // A POST (the error report form, src/report.ts) goes to the Worker with its headers and body.
    const post = req.method === 'POST';
    const headers = new Headers(Object.entries(req.headers).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v]] : [])));
    const chunks: Buffer[] = [];
    if (post) for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = post ? Buffer.concat(chunks) : undefined;
    const request = new Request(url, { method: req.method, headers, body });
    // REPORTS_URL and REPORTS_KEY in the environment store reports, as the Worker's secrets do.
    const env = { ASSETS: assets, REPORTS_URL: process.env.REPORTS_URL, REPORTS_KEY: process.env.REPORTS_KEY };
    // As on Cloudflare (wrangler.jsonc run_worker_first), the search page goes to the Worker before its file.
    const first = post || searchPageLocale(url.pathname) !== null;
    const response = (!first && (await fileResponse(url.pathname))) || (await handle(request, env));
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  }).listen(port, () => console.log(`[vahti] serving ${DIST} at http://localhost:${port}/`));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  serve();
}
