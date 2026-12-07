/**
 * Keeps the reader's language while they move between pages. Swedish and
 * English have no data pages yet (DATA_LOCALES in src/i18n/locales.ts), so
 * a level, region, meeting, vote, person or party page is always in
 * Finnish. A reader who chose Swedish or English:
 *
 *   - sees, on such a page, the banner in their language saying the data is
 *     in Finnish (the layout writes one hidden banner per such language);
 *   - is led back to their language from it: the page's links to the pages
 *     every language has (the front page, About, search, the report form,
 *     listed in the banner's data-lang-pages) go to their language's version,
 *     and so does the header search's "every vote" row.
 *
 * The language is remembered (localStorage, so across tabs and visits)
 * from the last Swedish or English page read, from ?lang= (an old /sv/ or
 * /en/ data address redirected here), or from a pick in the language menu;
 * picking Finnish there forgets it.
 */

const KEY = 'vahti-lang';
const notes = [...document.querySelectorAll<HTMLElement>('[data-lang-note]')];
const pageLang = document.documentElement.lang.slice(0, 2);

function remembered(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function remember(lang: string | null): void {
  try {
    if (lang && lang !== 'fi') localStorage.setItem(KEY, lang);
    else localStorage.removeItem(KEY);
  } catch {
    /* storage blocked: the banner shows only with ?lang= */
  }
}

const url = new URL(location.href);
const asked = url.searchParams.get('lang');
if (asked !== null) {
  url.searchParams.delete('lang');
  history.replaceState(history.state, '', url);
}

// A pick in the language menu is the reader's choice, Finnish included.
for (const a of document.querySelectorAll<HTMLAnchorElement>('.lang-menu a[lang]')) {
  a.addEventListener('click', () => remember(a.lang));
}

if (pageLang !== 'fi') remember(pageLang);
else {
  if (asked) remember(asked);
  const lang = asked ?? remembered();
  const note = notes.find((n) => n.dataset.langNote === lang);
  if (lang && note) {
    note.hidden = false;
    const own = new Set((note.dataset.langPages ?? '').split(' '));
    const prefix = `/${lang}`;
    const local = (href: string): string | null => {
      const target = new URL(href, location.href);
      if (target.origin !== location.origin) return null;
      if (!own.has(target.pathname.split('/')[1] ?? '')) return null;
      return `${prefix}${target.pathname}${target.search}${target.hash}`;
    };
    for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      if (a.closest('.lang-menu, [data-lang-note]')) continue;
      const to = local(a.getAttribute('href') ?? '');
      if (to) a.setAttribute('href', to);
    }
    const search = document.querySelector<HTMLElement>('[data-site-search]');
    if (search?.dataset.votes) search.dataset.votes = local(search.dataset.votes) ?? search.dataset.votes;
  }
}
export {};
