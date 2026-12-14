/**
 * The Cloudflare Worker in front of the static site (site/wrangler.jsonc).
 *
 * Cloudflare serves every file in dist/ itself; this Worker runs first for
 * the addresses in src/worker-first.ts. If the address is a vote, meeting
 * or person page whose input the build put in a shard (src/pages.ts), it
 * reads the shard from the site's own files and renders the page with the
 * same functions the build uses. Any other name of a page (its uuid or slug
 * alone, an old slug or id) is redirected to the page's address,
 * /<segment>/<uuid>/<slug>/ (src/ids.ts). Anything else goes back to the
 * static files, which answer with the right language's 404 page. An old address (src/render/layout.ts
 * redirectOf) is sent to its new one. The search page runs the Worker first,
 * so a shared search's link preview names it (src/search-preview.ts). The JSON API (src/api.ts) answers a
 * meeting or person from the same shards.
 *
 * The same handler serves `npm run serve` and `npm run dev` locally
 * (scripts/serve.ts), with dist/ standing in for the ASSETS binding.
 */
import { handleReport, type ReportEnv } from './report-worker.ts';
import { pausedRedirectOf } from './render/layout.ts';
import { meetingSeats, renderMeeting, type MeetingData, type OrganisationSeats } from './render/meeting.ts';
import { renderPerson, type PersonData } from './render/person.ts';
import { renderPersonEmbed } from './render/embed.ts';
import {
  MANIFEST_FILE,
  aliasShardFile,
  pagePathOf,
  routeOf,
  seatsShardFile,
  shardFileOf,
  type AliasKind,
  type PageRoute,
  type ShardManifest,
} from './pages.ts';
import { renderVoteEmbed, renderVotePage, type VoteData } from './render/vote-page.ts';
import { HSTS, SITE_ORIGIN, embedPathOf, meetingPath, personPath, redirectOf, voteEmbedPath, votePath } from './render/layout.ts';
import { SITE_HOST } from './origin.ts';
import { searchPageLocale, withSearchTitle } from './search-preview.ts';
// The API's imports stand apart from the page routes' above.
import { meetingShard, meetingShardFile, personShard, personShardFile, voteShard, voteShardFile } from './pages.ts';
import { API_HEADERS, API_PREFIX, CSV_HEADERS, apiRouteOf, meetingJson, personCsv, personJson, voteJson } from './api.ts';

export interface Env extends ReportEnv {
  ASSETS: { fetch(request: Request | URL | string): Promise<Response> };
}

/**
 * Static pages are revalidated by Cloudflare on every deploy; a rendered
 * page is cached by browsers and the edge for a few minutes, so a deploy
 * shows within that time.
 */
const CACHE_CONTROL = 'public, max-age=300';


/** Parsed shards, kept while the Worker instance lives (they change only with a deploy). */
const shards = new Map<string, Promise<Record<string, unknown> | null>>();
const MAX_CACHED_SHARDS = 64;

/** Drops the parsed shards, for tests that serve different files under the same names. */
export function forgetShards(): void {
  shards.clear();
}

async function loadShard(env: Env, origin: string, file: string): Promise<Record<string, unknown> | null> {
  let shard = shards.get(file);
  if (!shard) {
    shard = env.ASSETS.fetch(new URL(`/${file}`, origin)).then(async (res) =>
      res.ok ? ((await res.json()) as Record<string, unknown>) : null,
    );
    if (shards.size >= MAX_CACHED_SHARDS) shards.delete(shards.keys().next().value!);
    shards.set(file, shard);
    shard.catch(() => shards.delete(file));
  }
  return shard;
}

async function loadManifest(env: Env, origin: string): Promise<ShardManifest | null> {
  return (await loadShard(env, origin, MANIFEST_FILE)) as ShardManifest | null;
}

/** A page's "<uuid>/<slug>" by another of its names (src/pages.ts ShardWriter.addAlias), or null. */
async function aliasOf(env: Env, origin: string, manifest: ShardManifest | null, kind: AliasKind, key: string): Promise<string | null> {
  if (!manifest) return null;
  const file = await loadShard(env, origin, aliasShardFile(kind, key, manifest.aliases[kind]));
  const target = file?.[key];
  return typeof target === 'string' ? target : null;
}

/** The JSON API: a meeting or person (or the person's ballots as CSV) from its shard; the lists and big records are files, else a JSON 404. */
async function handleApi(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (!url.pathname.startsWith(API_PREFIX)) return null;
  const route = apiRouteOf(url.pathname);
  const json = (status: number, body: string) =>
    new Response(request.method === 'HEAD' ? null : body, { status, headers: API_HEADERS });
  if (route?.kind === 'index') return Response.redirect(`${url.origin}${API_PREFIX}/index.json`, 302);
  if (route && (request.method === 'GET' || request.method === 'HEAD')) {
    // The API names meetings by id and people by slug; their shards are by uuid.
    const manifest = route.kind === 'vote' ? null : await loadManifest(env, url.origin);
    const key =
      route.kind === 'vote'
        ? route.uuid
        : (await aliasOf(env, url.origin, manifest, route.kind, route.kind === 'meeting' ? String(route.id) : route.slug))?.split('/')[0];
    const file =
      key === undefined
        ? null
        : route.kind === 'meeting'
          ? manifest && meetingShardFile(meetingShard(key, manifest.meetings))
          : route.kind === 'vote'
            ? voteShardFile(voteShard(key))
            : personShardFile(personShard(key));
    const shard = file ? await loadShard(env, url.origin, file) : null;
    const input = key === undefined ? undefined : shard?.[key];
    if (input && route.kind === 'person' && route.csv) {
      return new Response(request.method === 'HEAD' ? null : personCsv(input as PersonData, url.origin), { headers: CSV_HEADERS });
    }
    if (input) {
      return json(
        200,
        route.kind === 'meeting'
          ? meetingJson(input as MeetingData, url.origin)
          : route.kind === 'vote'
            ? voteJson(input as VoteData, url.origin)
            : personJson(input as PersonData, url.origin),
      );
    }
  }
  // Lists, and items too big for a shard, are files (the Worker runs first for them too, src/worker-first.ts).
  const file = await env.ASSETS.fetch(request);
  return file.status === 404 ? json(404, JSON.stringify({ error: 'not found', index: `${url.origin}${API_PREFIX}/index.json` })) : file;
}

/** A meeting's input with the seats of the body that met, from its organisation's file. */
async function withSeats(env: Env, origin: string, input: MeetingData): Promise<MeetingData> {
  if (input.seats) return input;
  const org = (await loadShard(env, origin, seatsShardFile(input.meeting.organisation_slug))) as OrganisationSeats | null;
  const seats = meetingSeats(input.meeting, org);
  return seats ? { ...input, seats } : input;
}

/** The address of a page rendered from its shard input. */
function canonicalOf(route: PageRoute, input: unknown): string {
  if (route.kind === 'vote') {
    const { vote } = input as VoteData;
    const key = { ...vote, uuid: vote.uuid! };
    return route.embed ? voteEmbedPath(route.locale, key) : votePath(route.locale, key);
  }
  if (route.kind === 'person') {
    const path = personPath(route.locale, (input as PersonData).person);
    return route.embed ? embedPathOf(path) : path;
  }
  return meetingPath(route.locale, (input as MeetingData).meeting);
}

function renderRoute(route: PageRoute, input: unknown, url: URL): string {
  if (route.kind === 'vote' && route.embed) return renderVoteEmbed(route.locale, input as VoteData, url.searchParams.get('v'));
  if (route.kind === 'vote') return renderVotePage(route.locale, input as VoteData);
  if (route.kind === 'person' && route.embed) return renderPersonEmbed(route.locale, input as PersonData, url.searchParams.get('v'));
  return route.kind === 'meeting'
    ? renderMeeting(route.locale, input as MeetingData)
    : renderPerson(route.locale, input as PersonData);
}

/** The search page with a query, its link preview naming the search (src/search-preview.ts). */
async function handleSearchPreview(request: Request, env: Env, url: URL): Promise<Response | null> {
  const locale = searchPageLocale(url.pathname);
  const query = url.searchParams.get('q');
  if (!locale || !query?.trim() || (request.method !== 'GET' && request.method !== 'HEAD')) return null;
  const page = await env.ASSETS.fetch(new URL(url.pathname, url.origin));
  if (!page.ok) return page;
  const body = withSearchTitle(await page.text(), locale, query, url.href);
  return new Response(request.method === 'HEAD' ? null : body, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': CACHE_CONTROL,
      ...(url.protocol === 'https:' ? { 'strict-transport-security': HSTS } : {}),
    },
  });
}

export async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  // Static files never reach the Worker, so Cloudflare's "Always Use HTTPS"
  // does the redirect for them (docs/deploy.md); this covers the rendered
  // pages should that setting be off.
  if (url.protocol === 'http:' && url.host === SITE_HOST) {
    return Response.redirect(`${SITE_ORIGIN}${url.pathname}${url.search}`, 301);
  }
  // "Report an error" (src/report.ts): the form, in every language, and its POST.
  const report = await handleReport(request, env, url);
  if (report) return report;
  // A Swedish or English data page while the language has none (DATA_LOCALES): the Finnish one.
  const paused = pausedRedirectOf(url.pathname);
  if (paused) return Response.redirect(`${url.origin}${paused}${url.search.replace('?', '&')}`, 302);
  // Old addresses (/meetings/12/, /party/kok/), should one get past dist/_redirects.
  const moved = redirectOf(url.pathname);
  if (moved) return Response.redirect(`${url.origin}${moved}${url.search}`, 301);
  const api = await handleApi(request, env, url);
  if (api) return api;
  const search = await handleSearchPreview(request, env, url);
  if (search) return search;
  const route = request.method === 'GET' || request.method === 'HEAD' ? routeOf(url.pathname) : null;
  if (route) {
    const manifest = await loadManifest(env, url.origin);
    const file = manifest && shardFileOf(route, manifest);
    const input = file ? (await loadShard(env, url.origin, file))?.[route.key] : undefined;
    if (input) {
      // A page's address is /<uuid>/<slug>/: the uuid alone, an old slug or no slash lead there.
      const canonical = canonicalOf(route, input);
      if (url.pathname !== canonical) return Response.redirect(`${url.origin}${canonical}${url.search}`, 301);
      // A meeting page's corner shows its body's seats, kept once per organisation.
      const page =
        route.kind === 'meeting'
          ? await withSeats(env, url.origin, input as MeetingData)
          : input;
      const body = renderRoute(route, page, url);
      return new Response(request.method === 'HEAD' ? null : body, {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': CACHE_CONTROL,
          ...(url.protocol === 'https:' ? { 'strict-transport-security': HSTS } : {}),
        },
      });
    }
    // A page written as a file, or another name of a page: its address from the aliases.
    // Votes are all rendered, and meetings have no embed.
    const aliased = route.kind !== 'vote' && !(route.embed && route.kind === 'meeting');
    const target = aliased ? await aliasOf(env, url.origin, manifest, route.kind as AliasKind, route.key) : null;
    if (target) {
      const canonical = pagePathOf(route.kind, route.locale, route.embed, target);
      if (url.pathname !== canonical) return Response.redirect(`${url.origin}${canonical}${url.search}`, 301);
    }
  }
  return env.ASSETS.fetch(request);
}

export default { fetch: handle };
