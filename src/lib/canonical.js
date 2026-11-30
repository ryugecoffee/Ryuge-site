// The shop's address for search engines. The same shop is served at https://ryuge.biz and at https://coffee.ryuge.biz
// (docs/domains.md). coffee.ryuge.biz is the shop's official address (CEO, 2026-11-30): every page names it as its
// canonical address, whichever host it was opened on, so search results move to coffee.ryuge.biz before ryuge.biz
// becomes 株式会社龍華's corporate site.
export const CANONICAL_ORIGIN = "https://coffee.ryuge.biz";

// Paths that show the same page as another path. /products is the store page, the same as / (the shop's official
// URL is coffee.ryuge.biz/); /products itself stays for old links and the QR codes (/qr, /visit).
const SAME_PAGE_AS = { "/products": "/" };

// The hosts that serve this same shop (production). Anything else (previews, localhost) is not the shop's address.
export const SHOP_HOSTS = ["ryuge.biz", "www.ryuge.biz", "coffee.ryuge.biz"];

// The canonical URL of a path: no query, no fragment, no trailing slash (except the home page).
export function canonicalUrl(pathname) {
  let path = String(pathname || "/").split(/[?#]/)[0];
  if (!path.startsWith("/")) path = "/" + path;
  path = path.replace(/\/{2,}/g, "/");
  if (path.length > 1) path = path.replace(/\/+$/, "");
  return CANONICAL_ORIGIN + (SAME_PAGE_AS[path] || path);
}
