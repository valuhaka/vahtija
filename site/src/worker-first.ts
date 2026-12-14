/**
 * The addresses the Worker answers before the static files
 * (wrangler.jsonc run_worker_first; a test keeps the two in step).
 *
 * With run_worker_first as a list, Cloudflare serves every other address
 * from the files, and a missing file gets the 404 page (not_found_handling)
 * without the Worker ever running. So every address the Worker renders from
 * a shard (src/pages.ts) or redirects to a page's address (every page with
 * a uuid, parties and places too), the API's items (src/api.ts), the error report
 * form (src/report.ts) and the search page's link preview
 * (src/search-preview.ts) must be on this list. When the Worker has no
 * input for one of them it hands the request back to the files, so the
 * large pages the build writes as files are still served.
 */
import { LOCALES } from './i18n/index.ts';
import { API_PREFIX } from './api.ts';
import { EMBED_SEGMENT, PLACE_SEGMENT, SEGMENT, VOTE_SEGMENT } from './render/layout.ts';
import { REPORT_SEGMENT } from './report.ts';
import { SEARCH_PREVIEW_PATHS } from './search-preview.ts';

const PAGE_SEGMENTS = [SEGMENT.meetings, SEGMENT.people, VOTE_SEGMENT, SEGMENT.parties, PLACE_SEGMENT, EMBED_SEGMENT];

export const WORKER_FIRST_PATHS: readonly string[] = [
  ...SEARCH_PREVIEW_PATHS,
  ...LOCALES.flatMap((l) => {
    const prefix = l === 'fi' ? '' : `/${l}`;
    return [...PAGE_SEGMENTS.map((s) => `${prefix}/${s}/*`), `${prefix}/${REPORT_SEGMENT}*`];
  }),
  API_PREFIX,
  `${API_PREFIX}/`,
  `${API_PREFIX}/meetings/*`,
  `${API_PREFIX}/people/*`,
  `${API_PREFIX}/votes/*`,
];

/** Whether Cloudflare runs the Worker first for `pathname`: a trailing * matches any rest, anything else the whole path. */
export function isWorkerFirst(pathname: string): boolean {
  return WORKER_FIRST_PATHS.some((p) => (p.endsWith('*') ? pathname.startsWith(p.slice(0, -1)) : pathname === p));
}
