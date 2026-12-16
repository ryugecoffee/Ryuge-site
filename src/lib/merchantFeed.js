// Google Merchant Center product feed (2026-12-16): https://coffee.ryuge.biz/merchant-feed.xml (api/merchant-feed.js).
// Built on every request from what the store itself uses, so nothing is kept twice:
//   products, names, descriptions, photos, addresses   src/productData.js, src/lib/productRoutes.js, src/lib/productSeo.js
//   price (tax included) and 非公開                      the payment server's answer (productSettings), as on the store page
//   in stock / sold out / COMING SOON                   src/lib/saleState.js stockStatusOf, as on the store page
//   whether the server sells it at all                  server/catalog.js availableForSale
//   shipping fee                                        server/domestic-shipping.js domesticShipping, per prefecture
// Japanese, yen, Japan only. A product the store does not list (hidden in the data or by the CEO, archived) is left out;
// a product without a price (the subscription, Ryuge Apps, a cookie not yet on sale) is not a shopping product.
// Fail closed: unless the payment server answered completely (inventory "enabled"), every product is out_of_stock —
// never "in stock" from a guess. Pure module (no network): the handler passes the answer in.
import { PRODUCT_DATA } from "../productData.js";
import { CANONICAL_ORIGIN } from "./canonical.js";
import { productPath, productUrlId, listedProducts } from "./productRoutes.js";
import { productName, productDescription, isSoldProduct, sectionOf, SECTION_TEXT } from "./productSeo.js";
import { stockStatusOf } from "./saleState.js";
import { applyProductSettings, cleanProductSettings } from "./productSettings.js";

export const FEED_PATH = "/merchant-feed.xml";
export const BRAND = "龍華珈琲";

// Characters XML 1.0 does not allow are dropped (tab, line feed and carriage return stay).
const xmlChars = (s) => [...s].filter((c) => { const n = c.codePointAt(0); return n === 9 || n === 10 || n === 13 || (n >= 32 && n !== 0xfffe && n !== 0xffff); }).join("");
const esc = (s) => xmlChars(String(s ?? "")).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

// The store state of each product from the payment server's answer (classifyAvailability's result + its body).
// Only "enabled" (a complete answer) can make a product available.
// The CEO's 非公開 and prices are applied whenever the answer carries them, even when its stock part is incomplete.
export function stockState(result, body) {
  if (result?.kind !== "enabled") return { known: false, settings: cleanProductSettings(body?.productSettings), stateOf: () => "checking" };
  const saleStatuses = body?.saleStatuses && typeof body.saleStatuses === "object" ? body.saleStatuses : null;
  const state = { mode: "enabled", quantities: result.quantities, saleStatuses };
  return { known: true, settings: cleanProductSettings(body?.productSettings), stateOf: (item) => stockStatusOf(item, state) };
}

// in_stock only when the store sells it now (and the server's catalogue sells it); anything else out_of_stock.
// A product under sale control (販売中・売り切れ・COMING SOON set by staff, server/sale-status.js) is "not for sale" in the
// catalogue's own data; its status in the answer decides (stockStatusOf), as on the store page.
export function availabilityOf(item, stateOf, catalog) {
  const c = catalog && catalog[item.id];
  if (c && c.availableForSale === false && !c.saleControl) return "out_of_stock";
  const s = stateOf(item);
  return s === "available" || s === "unmanaged" ? "in_stock" : "out_of_stock";
}

// Regional fees: one shipping entry per prefecture, by its ISO 3166-2:JP code without the country prefix (北海道 01 …
// 東京都 13 … 沖縄県 47: the order of server/domestic-shipping.js PREFECTURES). A fee that is the same everywhere: one entry.
export function shippingEntries(item, { prefectures, feeFor }) {
  const fees = prefectures.map((p, i) => ({ code: String(i + 1).padStart(2, "0"), name: p, fee: feeFor(item, p) }));
  if (fees.some((f) => !Number.isSafeInteger(f.fee) || f.fee < 0)) throw new Error(`SHIPPING_UNKNOWN:${item.id}`);
  if (new Set(fees.map((f) => f.fee)).size === 1) return [{ fee: fees[0].fee }];
  return fees.map((f) => ({ region: f.code, fee: f.fee }));
}

// items: the feed's products, in store order: { item, availability, price, shipping }.
export function feedItems({ result, body, catalog, prefectures, feeFor, data = PRODUCT_DATA }) {
  const s = stockState(result, body);
  const products = listedProducts(applyProductSettings(data, s.settings)).filter(isSoldProduct);
  return products.map((item) => ({
    item,
    availability: availabilityOf(item, s.stateOf, catalog),
    price: item.priceNumber,
    shipping: shippingEntries(item, { prefectures, feeFor }),
  }));
}

export function buildFeed({ result, body, catalog, prefectures, feeFor, now = Date.now(), data = PRODUCT_DATA }) {
  const items = feedItems({ result, body, catalog, prefectures, feeFor, data });
  const s = SECTION_TEXT.ja;
  const entries = items.map(({ item, availability, price, shipping }) => {
    const link = CANONICAL_ORIGIN + productPath(productUrlId(item), "ja");
    const lines = [
      `<g:id>${esc(item.id)}</g:id>`,
      `<g:title>${esc(productName(item, "ja").slice(0, 150))}</g:title>`,
      `<g:description>${esc(productDescription(item, "ja").slice(0, 5000))}</g:description>`,
      `<g:link>${esc(link)}</g:link>`,
      `<g:image_link>${esc(CANONICAL_ORIGIN + item.image)}</g:image_link>`,
      `<g:availability>${availability}</g:availability>`,
      `<g:price>${price} JPY</g:price>`,
      `<g:brand>${esc(BRAND)}</g:brand>`,
      `<g:condition>new</g:condition>`,
      `<g:identifier_exists>no</g:identifier_exists>`,
      `<g:product_type>${esc(`${s.home} > ${s[sectionOf(item).key]}`)}</g:product_type>`,
      ...shipping.map((e) => `<g:shipping><g:country>JP</g:country>${e.region ? `<g:region>${e.region}</g:region>` : ""}<g:price>${e.fee} JPY</g:price></g:shipping>`),
    ];
    return `    <item>\n      ${lines.join("\n      ")}\n    </item>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
  <channel>
    <title>${esc("龍華珈琲 Ryuge Coffee")}</title>
    <link>${CANONICAL_ORIGIN}/</link>
    <description>${esc("鎌倉・円応寺の自家焙煎珈琲 龍華珈琲の商品（税込・日本国内向け）")}</description>
    <!-- ${new Date(now).toISOString()} -->
${entries.join("\n")}
  </channel>
</rss>
`;
}
