/**
 * The 404 page's search button (src/render/not-found.ts): a search for the
 * words of the address that was not found, /sv/foo-bar/ to /sv/haku/?q=foo%20bar.
 */
{
  const button = document.querySelector<HTMLAnchorElement>('a[data-search]');
  if (button) {
    const prefix = button.dataset.prefix ?? '/';
    let path = location.pathname;
    if (prefix !== '/' && path.startsWith(prefix)) path = path.slice(prefix.length - 1);
    let words = path;
    try {
      words = decodeURIComponent(path);
    } catch {
      // Keep the address as it was.
    }
    const query = words
      .replace(/\.html?$/, '')
      .replace(/[/_+-]+/g, ' ')
      .trim()
      .slice(0, 100);
    if (query) button.href = `${button.dataset.search}?q=${encodeURIComponent(query)}`;
  }
}
