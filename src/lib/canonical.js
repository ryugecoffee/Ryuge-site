// The shop's address for search engines. The same shop is served at https://ryuge.biz and at https://coffee.ryuge.biz
// (docs/domains.md); for now every page names ryuge.biz as its canonical address, whichever host it was opened on,
// so search results keep pointing at ryuge.biz. When the shop moves to coffee.ryuge.biz for good, only this changes.
export const CANONICAL_ORIGIN = "https://ryuge.biz";

// The hosts that serve this same shop (production). Anything else (previews, localhost) is not the shop's address.
export const SHOP_HOSTS = ["ryuge.biz", "www.ryuge.biz", "coffee.ryuge.biz"];

// The canonical URL of a path: no query, no fragment, no trailing slash (except the home page).
export function canonicalUrl(pathname) {
  let path = String(pathname || "/").split(/[?#]/)[0];
  if (!path.startsWith("/")) path = "/" + path;
  path = path.replace(/\/{2,}/g, "/");
  if (path.length > 1) path = path.replace(/\/+$/, "");
  return CANONICAL_ORIGIN + path;
}
