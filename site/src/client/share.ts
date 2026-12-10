/**
 * The share box of a vote page (src/render/share.ts): opens the dialog on
 * the tab its button names, swaps tabs and citation styles, copies, keeps
 * the embed code in step with the chosen view, and sets the citations'
 * access date to the reader's own day. On a touch screen with the
 * system's share sheet, one button opens that instead of the services.
 *
 * On the search page the box follows the search: when it opens, the link,
 * its name, the citations and the embed code are those of the search as it
 * stands (the page's script keeps the whole query in data-query).
 */

const dialog = document.querySelector<HTMLDialogElement>('[data-share-box]');
const openButton = document.querySelector<HTMLButtonElement>('[data-share-open]');

function setText(el: Element, text: string): void {
  el.textContent = text;
}

/** The reader's day in the citations: d.m.yyyy (or the language's own) and ISO for BibTeX and RIS. */
function today(): void {
  const now = new Date();
  const iso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const lang = document.documentElement.lang || 'fi';
  const tag = lang === 'en' ? 'en-GB' : lang === 'sv' ? 'sv-FI' : 'fi-FI';
  const day = new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'numeric', year: 'numeric' }).format(now);
  for (const el of document.querySelectorAll('[data-today]')) setText(el, day);
  for (const el of document.querySelectorAll('[data-today-iso]')) setText(el, iso);
  for (const el of document.querySelectorAll('[data-today-year]')) setText(el, String(now.getFullYear()));
}

/** The .bib and .ris files: the citation as it reads now (the reader's day, the search as it stands). */
function citeFiles(): void {
  for (const a of dialog?.querySelectorAll<HTMLAnchorElement>('[data-cite-file]') ?? []) {
    const box = dialog?.querySelector<HTMLElement>(`[data-style-text="${a.dataset.citeFile}"]`);
    const type = a.href.slice(5, a.href.indexOf(';'));
    if (box && type) a.href = `data:${type};charset=utf-8,${encodeURIComponent(box.textContent?.trim() ?? '')}\n`;
  }
}

function selectTab(index: number): void {
  if (!dialog) return;
  for (const tab of dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]')) {
    const on = tab.dataset.tab === String(index);
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    if (on && dialog.open) tab.focus();
  }
  for (const panel of dialog.querySelectorAll<HTMLElement>('[role="tabpanel"]')) {
    panel.hidden = panel.id !== `share-panel-${index}`;
  }
  if (index === 2) loadPreview();
}

/** The preview shows the embed from this site itself (the code names the live site's address). */
function loadPreview(): void {
  const frame = dialog?.querySelector<HTMLIFrameElement>('[data-embed-preview]');
  if (!frame?.dataset.src) return;
  const at = new URL(frame.dataset.src, location.href);
  const src = new URL(`${at.pathname}${at.search}`, location.href).href;
  if (frame.src !== src) frame.src = src;
}

async function copy(text: string, button: HTMLButtonElement): Promise<void> {
  try {
    await navigator.clipboard.writeText(text.trim());
  } catch {
    return;
  }
  const label = button.textContent;
  button.textContent = dialog?.dataset.done ?? label;
  setTimeout(() => {
    button.textContent = label;
  }, 2000);
}

function sourceText(name: string): string {
  if (!dialog) return '';
  if (name === 'cite') {
    const shown = dialog.querySelector<HTMLElement>('[data-style-text]:not([hidden])');
    return shown?.innerText ?? '';
  }
  const el = dialog.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-copy-source="${name}"]`);
  return el?.value ?? '';
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * A page whose address changes as it is used (the search page) shares the
 * address as it is now: the link to copy, the share sheet's and every
 * service's link; and, where the page names its query, the link's name,
 * the citations and the embed code too.
 */
let shared: { url: string; title: string } | undefined;
function liveUrl(): void {
  if (!dialog?.dataset.liveUrl) return;
  const before = shared ?? { url: dialog.dataset.liveUrl, title: dialog.dataset.liveTitle ?? '' };
  const query = (dialog.dataset.query ?? '').trim();
  const { liveOf, liveNone, liveSuffix } = dialog.dataset;
  const name = liveOf && liveNone ? (query ? liveOf.replace('{q}', query) : liveNone) : undefined;
  const now = { url: location.href, title: name ? `${name}${liveSuffix ?? ''}` : before.title };
  shared = now;
  if (before.url === now.url && before.title === now.title) return;
  const link = dialog.querySelector<HTMLInputElement>('[data-copy-source="link"]');
  if (link) link.value = now.url;
  const native = dialog.querySelector<HTMLElement>('[data-native-share]');
  if (native) {
    native.dataset.url = now.url;
    native.dataset.title = now.title;
  }
  for (const a of dialog.querySelectorAll<HTMLAnchorElement>('.share-services a')) {
    a.href = a.href
      .split(encodeURIComponent(before.url))
      .join(encodeURIComponent(now.url))
      .split(encodeURIComponent(before.title))
      .join(encodeURIComponent(now.title));
  }
  for (const a of dialog.querySelectorAll<HTMLAnchorElement>('[data-live-href]')) a.href = now.url;
  for (const el of dialog.querySelectorAll('[data-live-title-text]')) setText(el, now.title);
  if (name) for (const el of dialog.querySelectorAll('[data-live-name]')) setText(el, name);
  for (const el of dialog.querySelectorAll<HTMLElement>('[data-live-url]')) {
    setText(el, 'bare' in el.dataset ? now.url.replace(/^https?:\/\//, '') : now.url);
  }

  // An embed of the search: the same query, filters and all.
  const code = dialog.querySelector<HTMLTextAreaElement>('[data-copy-source="embed"][data-embed-height]');
  if (code) {
    const src = `${code.dataset.embedUrl}${query ? `?q=${encodeURIComponent(query)}` : ''}`;
    writeEmbed(code, src, code.dataset.embedHeight ?? '480', now.title);
  }
}

function writeEmbed(code: HTMLTextAreaElement, src: string, height: string, title = code.dataset.embedTitle ?? ''): void {
  code.value = `<iframe src="${escapeAttr(src)}" title="${escapeAttr(title)}" width="100%" height="${height}" loading="lazy" style="border:0;max-width:640px"></iframe>`;
  const frame = dialog?.querySelector<HTMLIFrameElement>('[data-embed-preview]');
  if (!frame) return;
  frame.dataset.src = src;
  frame.height = height;
  if (frame.getAttribute('src')) loadPreview();
}

if (dialog && openButton && typeof dialog.showModal === 'function') {
  today();
  openButton.hidden = false;
  openButton.addEventListener('click', (event) => {
    const target = (event.target as Element).closest<HTMLElement>('[data-open-tab]');
    liveUrl();
    citeFiles();
    dialog.showModal();
    selectTab(Number(target?.dataset.openTab ?? 0));
  });
  dialog.querySelector('[data-share-close]')?.addEventListener('click', () => dialog.close());
  // A click on the backdrop (outside the box) closes it.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });

  const tabs = [...dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  for (const tab of tabs) {
    tab.addEventListener('click', () => selectTab(Number(tab.dataset.tab)));
    tab.addEventListener('keydown', (event) => {
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const next = tabs[(tabs.indexOf(tab) + step + tabs.length) % tabs.length];
      if (next) selectTab(Number(next.dataset.tab));
    });
  }

  for (const button of dialog.querySelectorAll<HTMLButtonElement>('[data-style]')) {
    button.addEventListener('click', () => {
      for (const b of dialog.querySelectorAll<HTMLButtonElement>('[data-style]')) b.setAttribute('aria-pressed', String(b === button));
      for (const box of dialog.querySelectorAll<HTMLElement>('[data-style-text]')) box.hidden = box.dataset.styleText !== button.dataset.style;
    });
  }

  const clipboard = 'clipboard' in navigator;
  for (const button of dialog.querySelectorAll<HTMLButtonElement>('[data-copy]')) {
    if (!clipboard) button.hidden = true;
    button.addEventListener('click', () => void copy(sourceText(button.dataset.copy ?? ''), button));
  }
  for (const field of dialog.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input[readonly], textarea[readonly]')) {
    field.addEventListener('focus', () => field.select());
  }

  const code = dialog.querySelector<HTMLTextAreaElement>('[data-copy-source="embed"]');
  for (const radio of dialog.querySelectorAll<HTMLInputElement>('input[name="embed-view"]')) {
    radio.addEventListener('change', () => {
      if (!code || !radio.checked) return;
      writeEmbed(code, `${code.dataset.embedUrl}?v=${radio.value}`, radio.dataset.height ?? '290');
      loadPreview();
    });
  }

  // A phone: its own share sheet lists every app the reader has.
  const native = dialog.querySelector<HTMLButtonElement>('[data-native-share]');
  if (native && 'share' in navigator && matchMedia('(pointer: coarse)').matches) {
    native.hidden = false;
    dialog.classList.add('has-native-share');
    native.addEventListener('click', () => {
      navigator.share({ title: native.dataset.title, url: native.dataset.url }).catch(() => undefined);
    });
  }
}
