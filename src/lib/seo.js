// SEO ユーティリティ
// - ルートごとの document.title / meta description / canonical の更新
// - 店舗ページ（/・/en・/es）と商品ページ（/products/<id>・/en/products/<id>・/es/products/<id>）: 言語ごとのタイトル・説明文・
//   hreflang・構造化データ (JSON-LD)。同じ文言をビルド時の静的 HTML (scripts/prerender.mjs) も使う (src/lib/productSeo.js)。

import { CANONICAL_ORIGIN, canonicalUrl } from "./canonical.js";
import { prefixLang, productSlugOf, isStorePath, resolveProduct } from "./productRoutes.js";
import { storeHead, storeJsonLd, OG_LOCALE } from "./productSeo.js";
import { applyProductSettings } from "./productSettings.js";
import { PRODUCT_DATA } from "../productData.js";

const SITE_URL = CANONICAL_ORIGIN;

const PAGE_META = {
  "/shipping": {
    title: "配送について | Ryuge Coffee 龍華珈琲",
    description: "龍華珈琲の配送・送料のご案内。国内送料はコーヒー豆1〜2袋がレターパックライトで全国一律250円、3袋以上はゆうパックで本州・四国250円、北海道・九州500円、沖縄550円。定期便は全国一律・送料込み。海外発送のご案内。",
  },
  "/access": {
    title: "店舗案内・アクセス | Ryuge Coffee 龍華珈琲 - 鎌倉・円応寺",
    description: "鎌倉・円応寺の龍華珈琲へのアクセスのご案内。",
  },
  "/legal": { title: "特定商取引法に基づく表記 | Ryuge Coffee" },
  "/privacy": { title: "プライバシーポリシー | Ryuge Coffee" },
  "/terms": { title: "利用規約 | Ryuge Coffee" },
  "/refund": { title: "返金ポリシー | Ryuge Coffee" },
  "/checkout": { title: "チェックアウト | Ryuge Coffee" },
  "/checkout/complete": { title: "ご注文完了 | Ryuge Coffee" },
};

const setMeta = (selector, attr, value) => {
  const tag = document.querySelector(selector);
  if (tag && value !== undefined) tag.setAttribute(attr, value);
};

// Every page, on either host (ryuge.biz or coffee.ryuge.biz), names its coffee.ryuge.biz address as canonical (src/lib/canonical.js).
function setCanonical(pathname, href = canonicalUrl(pathname)) {
  setMeta('link[rel="canonical"]', "href", href);
  setMeta('meta[property="og:url"]', "content", href);
}

const ALT_ATTR = "data-ryuge-alternate";
function setAlternates(alternates) {
  document.querySelectorAll(`link[${ALT_ATTR}]`).forEach((el) => el.remove());
  for (const { hreflang, href } of alternates || []) {
    const link = document.createElement("link");
    link.rel = "alternate";
    link.hreflang = hreflang;
    link.href = href;
    link.setAttribute(ALT_ATTR, "");
    document.head.appendChild(link);
  }
}

// Only the tag this file adds (data-ryuge-robots): the pages that set their own noindex (定期便, admin) keep theirs.
const ROBOTS_ATTR = "data-ryuge-robots";
function setRobots(noindex) {
  let tag = document.querySelector(`meta[name="robots"][${ROBOTS_ATTR}]`);
  if (noindex) {
    if (!tag) {
      tag = document.createElement("meta");
      tag.name = "robots";
      tag.setAttribute(ROBOTS_ATTR, "");
      document.head.appendChild(tag);
    }
    tag.content = "noindex";
  } else if (tag) tag.remove();
}

// ── JSON-LD ──────────────────────────────────────────────

const JSONLD_ID = "ryuge-products-jsonld";
function setJsonLd(data) {
  let el = document.getElementById(JSONLD_ID);
  if (!data) {
    if (el) el.remove();
    return;
  }
  if (!el) {
    el = document.createElement("script");
    el.type = "application/ld+json";
    el.id = JSONLD_ID;
    document.head.appendChild(el);
  }
  el.textContent = JSON.stringify(data);
}

// The store page and product pages: what the store shows now (stateOf: src/lib/saleState.js stockStatusOf once the
// payment server has answered; settings: the CEO's prices and 非公開, src/lib/productSettings.js).
let storeState = { stateOf: undefined, settings: null };

function applyStoreHead(pathname) {
  const lang = prefixLang(pathname) || "ja";
  const data = applyProductSettings(PRODUCT_DATA, storeState.settings);
  const slug = productSlugOf(pathname);
  const item = slug ? resolveProduct(slug, data) : null;
  const head = storeHead({ lang, item, slug, stateOf: storeState.stateOf, data });
  document.title = head.title;
  setMeta('meta[name="description"]', "content", head.description);
  setCanonical(pathname, head.canonical);
  setAlternates(head.alternates);
  setRobots(head.noindex);
  setMeta('meta[property="og:title"]', "content", head.title);
  setMeta('meta[property="og:description"]', "content", head.description);
  setMeta('meta[property="og:image"]', "content", head.image);
  setMeta('meta[property="og:type"]', "content", head.ogType);
  setMeta('meta[property="og:locale"]', "content", OG_LOCALE[lang]);
  setMeta('meta[name="twitter:title"]', "content", head.title);
  setMeta('meta[name="twitter:description"]', "content", head.description);
  setMeta('meta[name="twitter:image"]', "content", head.image);
  setJsonLd(head.jsonLd);
}

let currentPath = "/";

export function updatePageMeta(pathname) {
  currentPath = pathname;
  if (isStorePath(pathname)) {
    applyStoreHead(pathname);
    return;
  }
  setCanonical(pathname);
  setAlternates([]);
  setRobots(false);
  setJsonLd(null);
  const meta = PAGE_META[pathname];
  if (!meta) return;
  document.title = meta.title;
  if (meta.description) setMeta('meta[name="description"]', "content", meta.description);
}

// The store page, after each answer of the payment server (src/pages/ProductsPage.jsx): the structured data says what
// the store says (in stock, sold out, not yet on sale) and the CEO's prices.
export function updateProductJsonLd(stateOf, settings = null) {
  storeState = { stateOf, settings };
  if (isStorePath(currentPath)) applyStoreHead(currentPath);
}

// The store page's product list (Japanese), as search engines get it; stateOf / settings as above.
export function buildProductJsonLd(stateOf, settings = null) {
  return storeJsonLd("ja", stateOf, applyProductSettings(PRODUCT_DATA, settings));
}

export { SITE_URL };
