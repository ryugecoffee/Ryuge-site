// Each product's own address (2026-12-16). The store keeps one page with a product panel (popup); the panel now has an
// address of its own, so a product can be linked, shared and found by search engines:
//   Japanese  /products/<id>        English  /en/products/<id>        Spanish  /es/products/<id>
// and the store page itself: / (ja), /en, /es. The id is the product's SKU (src/productData.js), which never changes.
// Pure module: used by the browser (src/App.jsx, src/pages/ProductsPage.jsx, src/lib/seo.js), by the build-time
// prerender (scripts/prerender.mjs) and by the sitemap (scripts/sitemap.mjs).
import { PRODUCT_DATA } from "../productData.js";

export const LANGS = ["ja", "en", "es"];
export const DEFAULT_LANG = "ja";

// "/en/…" and "/es/…" name their language; anything else is Japanese (the default) or a page with no language of its own.
export function prefixLang(pathname) {
  const m = String(pathname || "/").match(/^\/(en|es)(?:\/|$)/);
  return m ? m[1] : null;
}

// The part of the path after the language prefix ("/en/products/x" -> "/products/x", "/en" -> "/").
export function stripLang(pathname) {
  const path = String(pathname || "/");
  const rest = prefixLang(path) ? path.slice(3) : path;
  return rest.startsWith("/") ? rest : "/" + rest;
}

const prefix = (lang) => (lang === "en" || lang === "es" ? "/" + lang : "");

export function homePath(lang) {
  return prefix(lang) || "/";
}

export function productPath(id, lang) {
  return `${prefix(lang)}/products/${encodeURIComponent(id)}`;
}

// The id in a product's address: the coffee's own id for the featured coffee (「今、飲んでほしい珈琲」, whose SKU
// enma-featured-… changes with the slot), so its address stays the same while it is featured and after; every other
// product: its SKU.
// 閻魔 禅の深煎り has a fixed address of its own (urlId: /products/enma-zen) whatever bean it is roasted from.
export function productUrlId(item) {
  return item?.urlId || item?.featuredFrom || item?.id;
}

// The product id in a store path ("/products/x", "/en/products/x"), or null.
export function productSlugOf(pathname) {
  const m = stripLang(pathname).match(/^\/products\/([^/?#]+)\/?$/);
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}

// The store page's paths (its list and its product panels): "/", "/products", "/en", "/es", and every product path.
export function isStorePath(pathname) {
  const rest = stripLang(pathname).replace(/\/+$/, "") || "/";
  return rest === "/" || rest === "/products" || productSlugOf(pathname) !== null;
}

// The same page in another language, for the language switch: product and store paths change their prefix; other
// pages (shipping, legal…) keep their single address.
export function localizedPath(pathname, lang) {
  if (!isStorePath(pathname)) return pathname;
  const slug = productSlugOf(pathname);
  return slug ? productPath(slug, lang) : homePath(lang);
}

// Every product that is listed in the store and therefore has a page of its own, in store order.
// data: PRODUCT_DATA, or PRODUCT_DATA with the CEO's settings applied (src/lib/productSettings.js).
export function listedProducts(data = PRODUCT_DATA) {
  return [
    ...(data.enma || []).filter((p) => !p.hidden),
    ...(data.woodbox || []).filter((p) => !p.archived && !p.hidden),
    ...(data.bag || []).filter((p) => !p.hidden),
    ...(data.oriori || []).filter((p) => !p.hidden),
  ];
}

// The product an address names: its own listed product, or, for a coffee now sold through the featured slot, the
// featured product (its regular page is hidden while it is featured). null for an id that is not listed.
export function resolveProduct(slug, data = PRODUCT_DATA) {
  if (!slug) return null;
  const listed = listedProducts(data);
  const own = listed.find((p) => productUrlId(p) === slug) || listed.find((p) => p.id === slug);
  if (own) return own;
  const source = (data.enma || []).find((p) => p.id === slug);
  if (source?.featuredAs) return listed.find((p) => p.id === source.featuredAs) || null;
  return null;
}

// Crawlers read the address's language; people keep the language they chose (or their browser's) on the Japanese
// addresses, as before.
export const BOT_PATTERN = /bot|crawl|spider|slurp|inspectiontool|lighthouse|facebookexternalhit|embedly|preview/i;
