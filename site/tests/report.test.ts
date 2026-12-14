import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { LOCALES } from '../src/i18n/index.ts';
import { html } from '../src/render/html.ts';
import { RESERVED_SEGMENTS, SEGMENT, VOTE_SEGMENT, layout, partyPath, personPath, votePath } from '../src/render/layout.ts';
import { renderReportForm } from '../src/render/report.ts';
import { NOT_REGION, REPORT_SEGMENT, checkReport, reportHref, reportSubjectOf, storeReport, type ReportForm } from '../src/report.ts';
import { handle, type Env } from '../src/worker.ts';

const UUID = '7fb0bca1-ebfd-57c4-ab26-57e57a57c18e';
const assets: Env['ASSETS'] = { fetch: async () => new Response('static', { status: 200 }) };

describe('reportSubjectOf', () => {
  it('knows votes, meetings, people and parties, in every language', () => {
    assert.deepEqual(reportSubjectOf(`/aanestykset/${UUID}/`), { kind: 'vote', item: UUID, page: `/aanestykset/${UUID}/` });
    assert.deepEqual(reportSubjectOf('/kokoukset/12/#v34'), { kind: 'vote', item: '34', page: '/kokoukset/12/#v34' });
    assert.equal(reportSubjectOf('/kokoukset/12/')?.kind, 'meeting');
    assert.equal(reportSubjectOf('/sv/edustajat/petteri-orpo/')?.item, 'petteri-orpo');
    assert.equal(reportSubjectOf('/en/puolueet/kok/')?.kind, 'party');
    assert.deepEqual(reportSubjectOf(`/aanestykset/${UUID}/talousarvio/`)?.item, UUID);
    assert.deepEqual(reportSubjectOf(`/kokoukset/${UUID}/pirha-2025-01-01/#v3`)?.item, '3');
    assert.deepEqual(reportSubjectOf(`/edustajat/${UUID}/petteri-orpo/`)?.item, 'petteri-orpo');
    assert.deepEqual(reportSubjectOf(`/alueet/${UUID}/pirha/`), { kind: 'region', item: 'pirha', page: `/alueet/${UUID}/pirha/` });
    assert.equal(reportSubjectOf('/puolueet/kok/x/'), null);
  });

  it('refuses anything else', () => {
    for (const page of ['/', '/puolueet/', '/kokoukset/abc/', '/edustajat/x/#v1', 'https://evil.example/puolueet/kok/', '//evil.example/puolueet/kok/', '/puolueet/kok', '/tietoa/']) {
      assert.equal(reportSubjectOf(page), null, page);
    }
  });

  it('knows region pages, Eduskunta included, but not the level pages', () => {
    assert.deepEqual(reportSubjectOf('/pirha/'), { kind: 'region', item: 'pirha', page: '/pirha/' });
    assert.equal(reportSubjectOf('/sv/helsinki/')?.item, 'helsinki');
    assert.equal(reportSubjectOf('/eduskunta/')?.kind, 'region');
    for (const page of ['/kunnat/', '/hyvinvointialueet/', '/en/haku/', '/pirha', '/pirha/x/']) {
      assert.notEqual(reportSubjectOf(page)?.kind, 'region', page);
    }
  });

  it('keeps NOT_REGION the reserved segments less Eduskunta', () => {
    assert.deepEqual([...NOT_REGION].sort(), RESERVED_SEGMENTS.filter((s) => s !== 'eduskunta').sort());
  });

  it('matches the segments the site uses', () => {
    for (const segment of [SEGMENT.meetings, SEGMENT.people, SEGMENT.parties, VOTE_SEGMENT]) {
      assert.ok(reportSubjectOf(`/${segment}/1/`), segment);
    }
    assert.ok(RESERVED_SEGMENTS.includes(REPORT_SEGMENT));
  });
});

describe('checkReport', () => {
  const now = 1_800_000_000_000;
  const form = (over: Partial<ReportForm> = {}): ReportForm => ({
    page: '/puolueet/kok/',
    message: 'Wrong seat count',
    email: '',
    website: '',
    shownAt: now - 30_000,
    ...over,
  });

  it('takes a good report, email optional', () => {
    const ok = checkReport(form({ email: ' a@b.fi ' }), 'en', now);
    assert.equal(typeof ok, 'object');
    assert.equal(ok !== null && typeof ok === 'object' && ok.email, 'a@b.fi');
    assert.equal((checkReport(form(), 'fi', now) as { email: null }).email, null);
  });

  it('says what is wrong', () => {
    assert.equal(checkReport(form({ page: '/tietoa/' }), 'fi', now), 'page');
    assert.equal(checkReport(form({ message: ' ' }), 'fi', now), 'message');
    assert.equal(checkReport(form({ message: 'x'.repeat(2001) }), 'fi', now), 'long');
    assert.equal(checkReport(form({ email: 'not an email' }), 'fi', now), 'email');
    assert.equal(checkReport(form({ website: 'http://spam' }), 'fi', now), 'spam');
    assert.equal(checkReport(form({ shownAt: now - 500 }), 'fi', now), 'spam');
    assert.equal(checkReport(form({ shownAt: Number.NaN }), 'fi', now), 'spam');
    assert.equal(checkReport(form({ message: 'https://a https://b https://c https://d' }), 'fi', now), 'spam');
    assert.equal(checkReport(form({ shownAt: now - 2 * 24 * 3600 * 1000 }), 'fi', now), 'stale');
  });
});

describe('storeReport', () => {
  it('calls submit_error_report with the report and nothing else', async () => {
    let call: { url: string; init: RequestInit } | null = null;
    const fake = (async (url: string, init: RequestInit) => {
      call = { url, init };
      return new Response('1', { status: 200 });
    }) as unknown as typeof fetch;
    const report = { subject: reportSubjectOf('/puolueet/kok/')!, locale: 'fi' as const, message: 'm', email: null };
    assert.equal(await storeReport({ REPORTS_URL: 'https://x.supabase.co/', REPORTS_KEY: 'sb_publishable_k' }, report, fake), true);
    assert.equal(call!.url, 'https://x.supabase.co/rest/v1/rpc/submit_error_report');
    const headers = call!.init.headers as Record<string, string>;
    assert.equal(headers.apikey, 'sb_publishable_k');
    assert.equal(headers.authorization, undefined);
    assert.deepEqual(JSON.parse(String(call!.init.body)), {
      p_page: '/puolueet/kok/', p_kind: 'party', p_item: 'kok', p_locale: 'fi', p_message: 'm', p_email: null,
    });
    assert.equal(await storeReport({}, report, fake), false);
  });
});

describe('the flag', () => {
  it('is in the top right corner of person, party and vote pages, not elsewhere', () => {
    const page = (pathFor: (l: 'fi' | 'sv' | 'en') => string) => layout({ locale: 'fi', title: 't', body: html`<p>x</p>`, pathFor });
    assert.match(page((l) => personPath(l, { uuid: UUID, slug: 'petteri-orpo' })), /<div class="crumb-bar">.*class="report-flag"/s);
    assert.match(page((l) => partyPath(l, 'kok')), new RegExp(`href="${reportHref('fi', partyPath('fi', 'kok')).replace(/[?]/g, '\\?')}"`));
    assert.match(page((l) => votePath(l, { uuid: UUID, question: 'q' })), /<div class="crumb-bar">.*class="report-flag"/s);
    assert.doesNotMatch(page(() => '/'), /<div class="crumb-bar">.*class="report-flag"/s);
  });
});

describe('the form', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const post = (fields: Record<string, string>, headers: Record<string, string> = {}, path = '/virheilmoitus/') =>
    new Request(`https://example.org${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://example.org', ...headers },
      body: new URLSearchParams(fields),
    });
  const good = () => ({ sivu: '/puolueet/kok/', viesti: 'Wrong count', sahkoposti: '', website: '', t: String(Date.now() - 10_000) });

  it('is filled in from the address, in each language, without JavaScript', async () => {
    for (const locale of LOCALES) {
      const res = await handle(new Request(`https://example.org${reportHref(locale, `/kokoukset/${UUID}/pirha-2025-01-01/#v34`)}`), { ASSETS: assets });
      assert.equal(res.status, 200, locale);
      const body = await res.text();
      assert.match(body, /<form class="report-form" method="post"/);
      assert.match(body, /name="sivu" value="\/kokoukset\/[\w-]+\/[\w-]+\/#v34"/);
      assert.match(body, /noindex/);
      assert.equal(res.headers.get('cache-control'), 'no-store');
    }
  });

  it('without a page, from the footer, is the general form, stored as general', async () => {
    const res = await handle(new Request('https://example.org/virheilmoitus/'), { ASSETS: assets });
    const body = await res.text();
    assert.match(body, /name="sivu" value=""/);
    assert.match(body, /placeholder="Hei, sivulla [^"]*\/… on virhe/);
    const ok = checkReport({ page: '', message: 'Typo on the about page', email: '', website: '', shownAt: 0 }, 'fi', 60_000);
    assert.deepEqual(typeof ok === 'object' && ok.subject, { kind: 'general', item: '-', page: '/' });
  });

  it('has a ghost text naming the page, a required message and an optional email', () => {
    const body = renderReportForm('fi', { page: '/puolueet/kok/' });
    assert.match(body, /placeholder="Hei, sivulla [^"]*\/puolueet\/kok\/ on virhe\./);
    assert.match(body, /Kuvaile ongelma\. <span class="required" aria-hidden="true">\*<\/span><\/label>/);
    assert.match(body, /<label for="report-email">Sähköposti<\/label>/);
    assert.doesNotMatch(body, /<input type="email"[^>]*required/);
  });

  it('escapes what it shows back', () => {
    const body = renderReportForm('fi', { page: '/puolueet/kok/', message: '<script>x</script>', notice: 'email' });
    assert.ok(!body.includes('<script>x'));
  });

  it('stores a good report and thanks', async () => {
    let sent = '';
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      sent = String(init.body);
      return new Response('1');
    }) as unknown as typeof fetch;
    const env: Env = { ASSETS: assets, REPORTS_URL: 'https://x.supabase.co', REPORTS_KEY: 'k', REPORT_LIMITER: { limit: async () => ({ success: true }) } };
    const res = await handle(post(good(), {}, '/en/virheilmoitus/'), env);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /Thank you/);
    assert.equal(JSON.parse(sent).p_locale, 'en');
  });

  it('refuses spam, floods and other sites, and says when it cannot store', async () => {
    globalThis.fetch = (async () => assert.fail('nothing should be stored')) as unknown as typeof fetch;
    const env: Env = { ASSETS: assets, REPORTS_URL: 'https://x.supabase.co', REPORTS_KEY: 'k', REPORT_LIMITER: { limit: async () => ({ success: false }) } };
    assert.equal((await handle(post({ ...good(), website: 'x' }), env)).status, 400);
    assert.equal((await handle(post(good(), { origin: 'https://evil.example' }), env)).status, 400);
    assert.equal((await handle(post(good()), env)).status, 429);
    const unset = await handle(post(good()), { ASSETS: assets });
    assert.equal(unset.status, 503);
    assert.equal(unset.headers.get('x-report-store'), 'unconfigured');
    assert.match(await unset.text(), /\[at\]/);
  });

  it('says when Supabase refuses a report', async () => {
    globalThis.fetch = (async () => new Response('{"code":"PGRST202"}', { status: 404 })) as unknown as typeof fetch;
    const env: Env = { ASSETS: assets, REPORTS_URL: 'https://x.supabase.co', REPORTS_KEY: 'k', REPORT_LIMITER: { limit: async () => ({ success: true }) } };
    const res = await handle(post(good()), env);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('x-report-store'), 'refused');
  });
});
