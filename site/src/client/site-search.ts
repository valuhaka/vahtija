/**
 * The header's search (src/render/layout.ts siteSearch): the magnifying
 * glass opens a box under the header. As you type, a list under it offers
 * first to search every vote for the text (the front page's search card,
 * /?q=…), then the pages, parties and representatives that match
 * (src/client/site-match.ts). Arrow keys move in the list and Enter opens
 * the row; Enter with no row picked opens the search page (/haku/?q=…).
 * Escape or a click outside closes the box. Without JavaScript the glass
 * is a link to the search page.
 */
import { hitContent, icon, loadSiteIndex, rank } from './site-match.ts';

/** Rows of pages, parties and people at most. */
const LIMIT = 8;

const link = document.querySelector<HTMLAnchorElement>('a[data-site-search]');
const header = link?.closest<HTMLElement>('.site-header');

if (link && header) {
  const d = link.dataset;
  const panel = document.createElement('div');
  panel.className = 'site-search';
  panel.hidden = true;
  const form = document.createElement('form');
  form.role = 'search';
  form.action = link.pathname;
  form.method = 'get';
  const input = document.createElement('input');
  input.type = 'search';
  input.name = 'q';
  input.placeholder = d.placeholder ?? '';
  input.setAttribute('aria-label', link.getAttribute('aria-label') ?? '');
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.enterKeyHint = 'search';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-controls', 'site-search-list');
  form.append(icon('votes'), input);
  const list = document.createElement('ul');
  list.id = 'site-search-list';
  list.className = 'site-search-list';
  list.setAttribute('role', 'listbox');
  list.hidden = true;
  panel.append(form, list);
  header.append(panel);

  let items: HTMLAnchorElement[] = [];
  let active = -1;
  let generation = 0;

  const setActive = (i: number) => {
    items[active]?.classList.remove('active');
    active = i;
    const a = items[i];
    if (a) {
      a.classList.add('active');
      input.setAttribute('aria-activedescendant', a.id);
      a.scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  };

  const row = (href: string, content: Node[], className = '') => {
    const li = document.createElement('li');
    li.setAttribute('role', 'presentation');
    const a = document.createElement('a');
    a.href = href;
    a.id = `site-search-${items.length}`;
    a.setAttribute('role', 'option');
    if (className) a.className = className;
    a.append(...content);
    li.append(a);
    items.push(a);
    return li;
  };

  const draw = async () => {
    const mine = ++generation;
    const query = input.value.trim();
    if (!query) {
      items = [];
      list.replaceChildren();
      list.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      setActive(-1);
      return;
    }
    const entries = await loadSiteIndex(d.siteSearch ?? '');
    if (mine !== generation) return;
    items = [];
    active = -1;
    input.removeAttribute('aria-activedescendant');
    const votes = document.createElement('span');
    votes.className = 'hit-name';
    votes.textContent = (d.allVotes ?? '{q}').replace('{q}', query);
    const rows = [row(`${d.votes ?? '/'}?q=${encodeURIComponent(query)}`, [icon('votes'), votes], 'all-votes')];
    const hits = rank(entries, query, LIMIT);
    for (const hit of hits) rows.push(row(hit.url, hitContent(hit)));
    if (hits.length === 0 && entries.length > 0) {
      const li = document.createElement('li');
      li.className = 'site-search-none';
      li.setAttribute('role', 'presentation');
      li.textContent = d.none ?? '';
      rows.push(li);
    }
    list.replaceChildren(...rows);
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };

  const open = () => {
    panel.hidden = false;
    link.setAttribute('aria-expanded', 'true');
    header.classList.add('searching');
    input.focus();
    input.select();
    void loadSiteIndex(d.siteSearch ?? '');
    void draw();
  };
  const close = () => {
    panel.hidden = true;
    link.setAttribute('aria-expanded', 'false');
    header.classList.remove('searching');
  };

  link.addEventListener('click', (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    if (panel.hidden) open();
    else close();
  });
  input.addEventListener('input', () => void draw());
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length === 0) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive(Math.max(-1, Math.min(items.length - 1, active + step)));
    } else if (e.key === 'Enter' && active >= 0) {
      // A picked row opens; Enter alone submits the form, to the search page.
      e.preventDefault();
      items[active]?.click();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
      link.focus();
    }
  });
  form.addEventListener('submit', (e) => {
    if (!input.value.trim()) e.preventDefault();
  });
  document.addEventListener('click', (e) => {
    if (!panel.hidden && !panel.contains(e.target as Node) && !link.contains(e.target as Node)) close();
  });
  // "/" or F opens the search from anywhere but a text box, as on many sites.
  document.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement;
    if ((e.key !== '/' && e.key !== 'f' && e.key !== 'F') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (target.closest('input, textarea, select, [contenteditable="true"]') || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    open();
  });
}

export {};
