"use strict";

// 銘柄 (one green-coffee purchase) → the products roasted from it (2026-12-02). The gram ledger (server/bean-stock.js)
// counts per bean, not per product: green beans (生豆), roasted beans for the shop (店舗用) and roasted beans for online sale
// not yet packed (オンライン販売用・未袋詰め). Packed bags are the existing inventory/{sku} records, untouched here except by
// an explicit 袋詰め (pack) from the CEO.
// aliases: the words a report may use for the bean (server/bean-report.js). An alias must name exactly one bean: a word that
// could mean two (エチオピア: ジンマ or カラモ; 禅: ブラジル or ペルー) is deliberately not an alias, so such a report is refused.
// packSkus: the products 袋詰め may add bags to. Products sold through another route are left out: the Brazil products share
// the lot inventoryLots/brazil-amarelo-bourbon (its own registration), 禅の深煎り（ペルー） gets its bags only by the approved move
// and the featured slot (server/product-transfers.js, server/featured-stock.js).
const { CATALOG } = require("./catalog");

const BEANS = Object.freeze({
  "ethiopia-jimma": { name: "エチオピア ジンマ", aliases: ["ジンマ", "jimma", "ジマ"], skus: ["enma-jimma"], packSkus: ["enma-jimma"] },
  "ethiopia-karamo": { name: "エチオピア カラモ", aliases: ["カラモ", "karamo"], skus: ["enma-karamo"], packSkus: ["enma-karamo"] },
  "guatemala-quequesques": { name: "グアテマラ ケケスケス", aliases: ["ケケスケス", "グアテマラ", "quequesques", "guatemala"], skus: ["enma-quequesques"],
    packSkus: ["enma-quequesques"] },
  "peru-andes-blue": { name: "ペルー アンデスブルー", aliases: ["アンデスブルー", "ペルー", "andes blue", "peru"], skus: ["enma-andes-blue", "enma-zen-andes-blue"],
    packSkus: [] },
  "brazil-amarelo-bourbon": { name: "ブラジル アマレロブルボン", aliases: ["アマレロブルボン", "アマレロ", "ブラジル", "amarelo", "brazil"],
    skus: ["enma-amarelo-bourbon", "enma-zen-dark-roast"], packSkus: [] },
  "colombia-kindiio": { name: "コロンビア キンディオ", aliases: ["キンディオ", "コロンビア", "kindiio", "colombia"], skus: ["enma-kindiio"], packSkus: ["enma-kindiio"] },
  "panama-talamancas-geisha": { name: "パナマ タラマンカス ゲイシャ", aliases: ["タラマンカス", "ゲイシャ", "パナマ", "geisha", "panama"],
    skus: ["enma-panama-talamancas-geisha"], packSkus: ["enma-panama-talamancas-geisha"] },
  "kenya-kirinyaga-markia": { name: "ケニア キリニャガ マルキア", aliases: ["キリニャガ", "マルキア", "ケニア", "kirinyaga", "markia", "kenya"],
    skus: ["enma-kenya-kirinyaga-markia"], packSkus: ["enma-kenya-kirinyaga-markia"] },
});

const BEAN_IDS = Object.keys(BEANS);
const isBean = (id) => typeof id === "string" && Object.prototype.hasOwnProperty.call(BEANS, id);
const beanOfSku = (sku) => BEAN_IDS.find((id) => BEANS[id].skus.includes(sku)) || null;

// Bags of this product hold contentG grams (100 g); null when the product may not be packed from the ledger.
function packable(beanId, sku, catalog = CATALOG) {
  if (!isBean(beanId) || !BEANS[beanId].packSkus.includes(sku)) return null;
  const p = Object.prototype.hasOwnProperty.call(catalog, sku) ? catalog[sku] : null;
  if (!p || p.kind !== "beans" || p.managedStock !== true || !Number.isSafeInteger(p.contentG) || p.contentG <= 0) return null;
  // Never a product in a lot, moved from another, sold only as the featured slot, or the featured product itself.
  if (p.lot || p.stockFrom || p.featuredOnly || p.featured || p.featuredAs) return null;
  return { sku, contentG: p.contentG };
}

// Every alias names one bean only (a test checks it; an alias shared by two beans would make reports ambiguous).
function aliasIndex() {
  const out = [];
  for (const id of BEAN_IDS) for (const a of [BEANS[id].name, ...BEANS[id].aliases]) out.push({ alias: a.normalize("NFKC").toLowerCase().replace(/\s+/g, ""), id });
  return out.sort((a, b) => b.alias.length - a.alias.length);
}

module.exports = { BEANS, BEAN_IDS, isBean, beanOfSku, packable, aliasIndex };
