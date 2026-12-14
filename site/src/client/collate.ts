/**
 * Name order for the whole site, on the server and in the browser: Finnish
 * (Swedish on Swedish pages, the same for these letters), so Å, Ä and Ö come
 * after Z, and W sorts as V (Wallenberg between Vaala and Vapaala), as in
 * Finnish phone books. English pages use Finnish order, as their names are
 * Finnish. Numbers inside names compare by value ("§ 9" before "§ 10").
 */
export interface NameOrder {
  compare(a: string, b: string): number;
}

const orders = new Map<string, NameOrder>();

/** The order for a locale or a BCP 47 tag ('fi', 'sv', 'en', 'sv-FI', ...). */
export function nameOrder(locale: string): NameOrder {
  const tag = locale.startsWith('sv') ? 'sv' : 'fi';
  let order = orders.get(tag);
  if (!order) {
    const collator = new Intl.Collator(tag, { numeric: true });
    // W as V first, then W after V where the names are otherwise the same.
    const asV = (s: string) => s.replace(/w/g, 'v').replace(/W/g, 'V');
    order = { compare: (a, b) => collator.compare(asV(a), asV(b)) || collator.compare(a, b) };
    orders.set(tag, order);
  }
  return order;
}
