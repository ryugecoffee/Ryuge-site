// SEO ユーティリティ
// - ルートごとの document.title / meta description 更新
// - 商品ページの JSON-LD 構造化データ注入(Google は JS 実行後の JSON-LD を認識する)

import { PRODUCT_DATA } from "../productData.js";
import { CANONICAL_ORIGIN, canonicalUrl } from "./canonical.js";
import { stockStatusOf } from "./saleState.js";
import { applyProductSettings } from "./productSettings.js";

const SITE_URL = CANONICAL_ORIGIN;

const PAGE_META = {
  "/": {
    title: "Ryuge Coffee | 鎌倉の自家焙煎コーヒー 龍華珈琲",
    description:
      "鎌倉・円応寺の珈琲ブランド 龍華珈琲。閻魔シリーズのスペシャルティコーヒー豆、珈琲袋、木函の日本茶、珈琲の定期便をオンラインでお届けします。",
  },
  "/products": {
    title: "商品一覧 | Ryuge Coffee 龍華珈琲 - コーヒー豆・定期便の通販",
    description:
      "閻魔・木函シリーズのスペシャルティコーヒー豆、珈琲袋、ほうじ茶袋、定期便「折々」。鎌倉から全国・海外（台湾・香港・シンガポール）へお届け。",
  },
  "/shipping": {
    title: "配送について | Ryuge Coffee 龍華珈琲",
    description: "龍華珈琲の配送・送料のご案内。国内送料はコーヒー豆1〜2袋がレターパックライトで全国一律250円、3袋以上はゆうパックで本州・四国250円、北海道・九州500円、沖縄550円。定期便は全国一律・送料込み。海外発送のご案内。",
  },
  "/access": {
    title: "アクセス | Ryuge Coffee 龍華珈琲 - 鎌倉",
    description: "鎌倉の龍華珈琲へのアクセスのご案内。",
  },
  "/legal": { title: "特定商取引法に基づく表記 | Ryuge Coffee" },
  "/privacy": { title: "プライバシーポリシー | Ryuge Coffee" },
  "/terms": { title: "利用規約 | Ryuge Coffee" },
  "/refund": { title: "返金ポリシー | Ryuge Coffee" },
  "/checkout": { title: "チェックアウト | Ryuge Coffee" },
  "/checkout/complete": { title: "ご注文完了 | Ryuge Coffee" },
};

// Every page, on either host (ryuge.biz or coffee.ryuge.biz), names its coffee.ryuge.biz address as canonical (src/lib/canonical.js).
function setCanonical(pathname) {
  const href = canonicalUrl(pathname);
  const link = document.querySelector('link[rel="canonical"]');
  if (link) link.setAttribute("href", href);
  const ogUrl = document.querySelector('meta[property="og:url"]');
  if (ogUrl) ogUrl.setAttribute("content", href);
}

export function updatePageMeta(pathname) {
  setCanonical(pathname);
  const meta = PAGE_META[pathname];
  if (!meta) return;
  document.title = meta.title;
  if (meta.description) {
    let tag = document.querySelector('meta[name="description"]');
    if (tag) tag.setAttribute("content", meta.description);
  }
}

// ── JSON-LD ──────────────────────────────────────────────

// stateOf (optional): item -> the store state (src/lib/saleState.js stockStatusOf), once the payment server has answered,
// so the structured data says what the store says (sold out, COMING SOON, staff-set status). Before that: the defaults.
const AVAILABILITY = { available: "https://schema.org/InStock", unmanaged: "https://schema.org/InStock",
  soldOut: "https://schema.org/OutOfStock", comingSoon: "https://schema.org/OutOfStock",
  // 在庫確認中: the store does not sell it at that moment, so it is never announced as in stock.
  checking: "https://schema.org/OutOfStock" };
// Before the payment server has answered, stock-counted products are 在庫確認中, as on the store page.
const BEFORE_ANSWER = (p) => stockStatusOf(p, { mode: "checking" });
const availabilityOf = (p, stateOf) => AVAILABILITY[stateOf(p)] || "https://schema.org/OutOfStock";

// settings: the CEO's prices and 非公開 (src/lib/productSettings.js), once the payment server has sent them.
export function buildProductJsonLd(stateOf = BEFORE_ANSWER, settings = null) {
  const data = applyProductSettings(PRODUCT_DATA, settings);
  const products = [
    ...(data.enma || []),
    ...(data.woodbox || []),
    ...(data.bag || []),
  ].filter((p) => !p.archived && !p.hidden);

  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    itemListElement: products.map((p, i) => ({
      "@type": "ListItem",
      position: i + 1,
      item: {
        "@type": "Product",
        name: p.title?.ja || p.id,
        alternateName: p.title?.en || undefined,
        description: p.summary?.ja || undefined,
        image: p.image ? SITE_URL + p.image : undefined,
        brand: { "@type": "Brand", name: "Ryuge Coffee 龍華珈琲" },
        offers: {
          "@type": "Offer",
          price: p.priceNumber,
          priceCurrency: "JPY",
          availability: availabilityOf(p, stateOf),
          url: SITE_URL + "/",
        },
      },
    })),
  };
}

const JSONLD_ID = "ryuge-products-jsonld";

export function injectProductJsonLd() {
  if (document.getElementById(JSONLD_ID)) return;
  const script = document.createElement("script");
  script.type = "application/ld+json";
  script.id = JSONLD_ID;
  script.textContent = JSON.stringify(buildProductJsonLd());
  document.head.appendChild(script);
}

// The store page, after each answer of the payment server (src/pages/ProductsPage.jsx).
export function updateProductJsonLd(stateOf, settings = null) {
  if (!document.getElementById(JSONLD_ID)) injectProductJsonLd();
  document.getElementById(JSONLD_ID).textContent = JSON.stringify(buildProductJsonLd(stateOf, settings));
}

export function removeProductJsonLd() {
  const el = document.getElementById(JSONLD_ID);
  if (el) el.remove();
}
