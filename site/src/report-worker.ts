/**
 * The Worker's side of "Report an error" (src/report.ts): GET shows the
 * form, POST checks it, rate-limits it and stores it. Kept out of
 * src/worker.ts, which only calls handleReport() first.
 */
import { HSTS } from './render/layout.ts';
import { renderReportForm, renderReportThanks, type ReportNotice } from './render/report.ts';
import {
  PAGE_PARAM,
  checkReport,
  reportLocaleOf,
  reportsConfigured,
  storeReport,
  type ReportStore,
} from './report.ts';
import { SITE_HOST } from './origin.ts';

/** Cloudflare's rate limiting binding (wrangler.jsonc, ratelimits). */
interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface ReportEnv extends ReportStore {
  REPORT_LIMITER?: RateLimiter;
}

/**
 * Why a report was not saved, on the 503 answer, so a failing form can be
 * told apart from outside: `unconfigured` (the REPORTS_URL and REPORTS_KEY
 * secrets are not set) or `refused` (Supabase said no; `wrangler tail` has
 * its answer). Says nothing about the report or the database.
 */
export const STORE_HEADER = 'x-report-store';

/** The largest form body taken: the message, the email and a few hidden fields. */
const MAX_BODY = 16 * 1024;

function page(request: Request, body: string, status = 200, extra: Record<string, string> = {}): Response {
  const url = new URL(request.url);
  return new Response(request.method === 'HEAD' ? null : body, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // A filled-in form or its answer is no one else's.
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex',
      'referrer-policy': 'same-origin',
      ...(url.protocol === 'https:' ? { 'strict-transport-security': HSTS } : {}),
      ...extra,
    },
  });
}

/** A POST from another site (a form elsewhere posting here) is refused. */
function sameSite(request: Request, url: URL): boolean {
  const origin = request.headers.get('origin');
  if (!origin || origin === 'null') return request.headers.get('sec-fetch-site') !== 'cross-site';
  const host = new URL(origin).host;
  return host === url.host || host === SITE_HOST;
}

/** The form's answer for an address that is the form, or null for any other address. */
export async function handleReport(request: Request, env: ReportEnv, url: URL): Promise<Response | null> {
  const locale = reportLocaleOf(url.pathname);
  if (!locale) return null;
  if (request.method === 'GET' || request.method === 'HEAD') {
    const pagePath = url.searchParams.get(PAGE_PARAM) ?? '';
    return page(request, renderReportForm(locale, { page: pagePath }));
  }
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD, POST' } });

  const length = Number(request.headers.get('content-length') ?? '0');
  if (length > MAX_BODY || !sameSite(request, url)) return new Response(null, { status: 400 });
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return new Response(null, { status: 400 });
  }
  const field = (name: string) => {
    const v = form.get(name);
    return typeof v === 'string' ? v : '';
  };
  const posted = {
    page: field(PAGE_PARAM),
    message: field('viesti'),
    email: field('sahkoposti'),
    website: field('website'),
    shownAt: Number(field('t')),
  };
  const again = (notice: ReportNotice, status: number, extra: Record<string, string> = {}) =>
    page(request, renderReportForm(locale, { page: posted.page, message: posted.message, email: posted.email, notice }), status, extra);

  const report = checkReport(posted, locale);
  if (typeof report === 'string') return again(report, report === 'spam' ? 400 : 422);

  // Five reports a minute from one address. The key is the address as
  // Cloudflare sees it; the binding counts in memory and keeps nothing.
  if (env.REPORT_LIMITER) {
    const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
    const { success } = await env.REPORT_LIMITER.limit({ key: ip });
    if (!success) return again('limited', 429);
  }
  if (!reportsConfigured(env)) {
    // Local `npm run serve` and a deploy without the secrets: say so, and give the email.
    console.log('error report (not stored, REPORTS_URL and REPORTS_KEY are not set):', report.subject, report.message.length, 'chars');
    return again('failed', 503, { [STORE_HEADER]: 'unconfigured' });
  }
  let stored = false;
  try {
    stored = await storeReport(env, report);
  } catch {
    stored = false;
  }
  if (!stored) return again('failed', 503, { [STORE_HEADER]: 'refused' });
  return page(request, renderReportThanks(locale, report.subject.page));
}
