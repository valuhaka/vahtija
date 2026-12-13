/**
 * Every drop-down on the page as a drop-down you can type into: clicking it
 * opens the list of choices as before, and typing narrows the list to the
 * choices that match, by any of their names (an option's data-aliases,
 * src/aliases.ts) and with letters folded (src/client/fold.ts), so
 * "helsinki" finds Helsingfors and "soadegilli" Sodankylä. Arrow keys move,
 * Enter picks, Escape closes.
 *
 * The <select> stays in the page, hidden, and holds the value: picking a
 * choice sets it and fires its input and change events, so the scripts and
 * forms that read it work as before. Every choice, the one already chosen
 * too, also fires a "combo-pick" event, as does Enter in the closed box, so
 * a drop-down of pages can open the chosen one again (src/client/region-select.ts).
 * Without JavaScript the plain <select>
 * is shown. Loaded last on a page, after the scripts that set a select's
 * value from the URL.
 *
 * A select's default choice ("Kaikki puolueet": the option with an empty
 * value, or one marked data-placeholder) is the box's ghost text, not text
 * in it: while it is chosen the box is empty and shows it as a placeholder,
 * so there is nothing to select or copy and typing starts from nothing. It
 * stays in the list, so it can be picked again.
 *
 * A text box with a <datalist> (suggestions for free text) gets the same
 * list instead of the browser's own: it narrows as you type, and arrow keys
 * and Enter pick a suggestion, but the box keeps whatever is typed.
 */
import { matches } from './fold.ts';

const NONE: Readonly<Record<string, string>> = { fi: 'Ei osumia', sv: 'Inga träffar', en: 'No matches' };
const none = NONE[document.documentElement.lang.slice(0, 2)] ?? NONE.en!;

let counter = 0;

function enhance(select: HTMLSelectElement): void {
  const n = ++counter;
  const listId = `combo-list-${n}`;
  const wrap = document.createElement('div');
  wrap.className = 'combo';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'combo-input';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-controls', listId);
  input.autocomplete = 'off';
  input.spellcheck = false;
  const label = select.getAttribute('aria-label') ?? select.title;
  if (label) input.setAttribute('aria-label', label);
  if (select.title) input.title = select.title;
  if (select.id) {
    // A <label for> on the select now names the box.
    for (const l of document.querySelectorAll<HTMLLabelElement>(`label[for="${CSS.escape(select.id)}"]`)) l.htmlFor = `combo-${n}`;
  }
  input.id = `combo-${n}`;
  const list = document.createElement('ul');
  list.className = 'combo-list';
  list.id = listId;
  list.setAttribute('role', 'listbox');
  if (label) list.setAttribute('aria-label', label);
  list.hidden = true;

  // One row per option, a heading row per optgroup.
  type Row = { li: HTMLLIElement; option: HTMLOptionElement; text: string; group: HTMLLIElement | null };
  const rows: Row[] = [];
  const groups: HTMLLIElement[] = [];
  const add = (option: HTMLOptionElement, group: HTMLLIElement | null) => {
    const li = document.createElement('li');
    li.id = `combo-${n}-${rows.length}`;
    li.setAttribute('role', 'option');
    li.textContent = option.text;
    const aliases = option.dataset.aliases ? option.dataset.aliases.split('|') : [];
    if (aliases.length > 0) li.title = aliases.join(', ');
    list.append(li);
    rows.push({ li, option, text: [option.text, ...aliases].join(' '), group });
  };
  for (const child of select.children) {
    if (child instanceof HTMLOptGroupElement) {
      const head = document.createElement('li');
      head.className = 'combo-group';
      head.setAttribute('role', 'presentation');
      head.textContent = child.label;
      list.append(head);
      groups.push(head);
      // A group's option marked data-group-head ("Kaikki kunnat") is picked by its heading.
      const headOption = child.querySelector<HTMLOptionElement>('option[data-group-head]');
      if (headOption) {
        head.id = `combo-${n}-${rows.length}`;
        head.setAttribute('role', 'option');
        head.classList.add('combo-pick');
        head.title = headOption.text;
        rows.push({ li: head, option: headOption, text: `${child.label} ${headOption.text}`, group: head });
      }
      for (const option of child.querySelectorAll('option:not([data-group-head])')) add(option as HTMLOptionElement, head);
    } else if (child instanceof HTMLOptionElement) add(child, null);
  }
  const empty = document.createElement('li');
  empty.className = 'combo-empty';
  empty.setAttribute('role', 'presentation');
  empty.textContent = none;
  empty.hidden = true;
  list.append(empty);

  input.size = Math.min(40, Math.max(8, ...rows.map((r) => r.option.text.length)) + 2);
  select.before(wrap);
  wrap.append(input, list, select);
  select.classList.add('combo-native');
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');

  // The default choice is ghost text: shown as the placeholder while it is chosen.
  const ghost = [...select.options].find((o) => o.value === '' || o.hasAttribute('data-placeholder')) ?? null;
  if (ghost) input.placeholder = ghost.text;

  let active = -1;
  const shown = () => rows.filter((r) => !r.li.hidden);
  const current = () => {
    const option = select.options[select.selectedIndex];
    return !option || option === ghost ? '' : option.text;
  };
  const sync = () => {
    input.value = current();
    wrap.classList.toggle('empty', input.value === '');
    rows.forEach((r) => r.li.setAttribute('aria-selected', String(r.option.selected)));
  };
  const setActive = (i: number) => {
    rows[active]?.li.classList.remove('active');
    active = i;
    const row = rows[i];
    if (row) {
      row.li.classList.add('active');
      input.setAttribute('aria-activedescendant', row.li.id);
      row.li.scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  };
  const filter = (query: string) => {
    const hits = new Set(rows.filter((r) => matches(r.text, query)));
    for (const r of rows) r.li.hidden = !hits.has(r);
    // A heading shows while any row of its group does; one that is a choice too stays a choice.
    for (const g of groups) g.hidden = !rows.some((r) => r.group === g && hits.has(r));
    empty.hidden = hits.size > 0;
    // Typing picks the first row that matched itself, not a heading shown for its rows.
    const first = rows.findIndex((r) => hits.has(r));
    setActive(query ? first : Math.max(0, rows.findIndex((r) => r.option.selected && !r.li.hidden)));
  };
  const open = () => {
    if (!list.hidden) return;
    filter('');
    list.hidden = false;
    wrap.classList.add('open');
    input.setAttribute('aria-expanded', 'true');
    rows[active]?.li.scrollIntoView({ block: 'nearest' });
  };
  const close = () => {
    list.hidden = true;
    wrap.classList.remove('open');
    input.setAttribute('aria-expanded', 'false');
    setActive(-1);
    sync();
  };
  const choose = (row: Row | undefined) => {
    if (!row) return;
    const changed = !row.option.selected;
    select.value = row.option.value;
    close();
    if (changed) {
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    select.dispatchEvent(new Event('combo-pick', { bubbles: true }));
  };

  input.addEventListener('focus', () => {
    sync();
    open();
    input.select();
  });
  input.addEventListener('click', () => open());
  input.addEventListener('blur', () => close());
  input.addEventListener('input', (e) => {
    // The box's own typing is not the form's input: only a choice is.
    e.stopPropagation();
    open();
    filter(input.value);
  });
  input.addEventListener('keydown', (e) => {
    const visible = shown();
    const at = visible.findIndex((r) => rows.indexOf(r) === active);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (list.hidden) return open();
      const next = visible[Math.max(0, Math.min(visible.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (next) setActive(rows.indexOf(next));
    } else if (e.key === 'Enter') {
      if (!list.hidden) {
        e.preventDefault();
        choose(rows[active]);
      } else select.dispatchEvent(new Event('combo-pick', { bubbles: true }));
    } else if (e.key === 'Escape') {
      if (!list.hidden) {
        e.preventDefault();
        close();
        input.select();
      }
    }
  });
  // Pressing a row would blur the box before the click; keep the focus and pick on press.
  list.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const li = (e.target as Element).closest('li[role="option"]');
    choose(rows.find((r) => r.li === li));
  });
  select.addEventListener('change', sync);
  sync();
}

/**
 * A text box's suggestions (its <datalist>) in the same list as the
 * drop-downs. The datalist may change while the page is open (the search
 * card's term box lists parties, places or years by field), so its options
 * are read each time the list opens or the text changes.
 */
function suggest(input: HTMLInputElement, source: HTMLDataListElement): void {
  const n = ++counter;
  const list = document.createElement('ul');
  list.className = 'combo-list';
  list.id = `combo-list-${n}`;
  list.setAttribute('role', 'listbox');
  list.hidden = true;
  input.removeAttribute('list');
  input.autocomplete = 'off';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-controls', list.id);
  const wrap = document.createElement('div');
  wrap.className = 'combo combo-free';
  input.before(wrap);
  wrap.append(input, list);

  let items: HTMLLIElement[] = [];
  let active = -1;
  const setActive = (i: number) => {
    items[active]?.classList.remove('active');
    active = i;
    const li = items[i];
    if (li) {
      li.classList.add('active');
      input.setAttribute('aria-activedescendant', li.id);
      li.scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  };
  const close = () => {
    list.hidden = true;
    wrap.classList.remove('open');
    input.setAttribute('aria-expanded', 'false');
    setActive(-1);
  };
  const draw = () => {
    const query = input.value.trim();
    const values = [...source.options].map((o) => o.value).filter((v) => v && matches(v, query) && v !== query);
    items = values.slice(0, 50).map((v, i) => {
      const li = document.createElement('li');
      li.id = `combo-${n}-${i}`;
      li.setAttribute('role', 'option');
      li.textContent = v;
      return li;
    });
    list.replaceChildren(...items);
    active = -1;
    input.removeAttribute('aria-activedescendant');
    const open = items.length > 0 && document.activeElement === input;
    list.hidden = !open;
    wrap.classList.toggle('open', open);
    input.setAttribute('aria-expanded', String(open));
  };
  const pick = (li: HTMLLIElement | undefined) => {
    if (!li) return;
    input.value = li.textContent ?? '';
    close();
  };
  input.addEventListener('focus', draw);
  input.addEventListener('input', draw);
  input.addEventListener('blur', close);
  // Its field changed the suggestions: show the new ones.
  new MutationObserver(() => {
    if (document.activeElement === input) draw();
  }).observe(source, { childList: true });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (list.hidden) return draw();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive(Math.max(-1, Math.min(items.length - 1, active + step)));
    } else if (e.key === 'Enter' && !list.hidden && active >= 0) {
      // A highlighted suggestion is picked; otherwise Enter does what it always does.
      e.preventDefault();
      pick(items[active]);
    } else if (e.key === 'Escape' && !list.hidden) {
      e.preventDefault();
      close();
    }
  });
  list.addEventListener('mousedown', (e) => {
    e.preventDefault();
    pick((e.target as Element).closest<HTMLLIElement>('li[role="option"]') ?? undefined);
  });
}

for (const select of document.querySelectorAll<HTMLSelectElement>('select:not([multiple])')) enhance(select);
for (const input of document.querySelectorAll<HTMLInputElement>('input[list]')) {
  const source = input.list;
  if (source) suggest(input, source);
}
