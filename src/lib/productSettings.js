// 商品の価格・非公開 set by the CEO (server/product-settings.js, 2026-12-04), as the payment server sends them with the stock
// (/inventory/availability → productSettings: { sku: { price?, hidden? } }). The store shows them; checkout is priced and
// checked by the server alone, so a wrong or missing answer here can never change what is charged.
const SKU_RE = /^[a-z0-9-]{1,90}$/;

import { zenRoastFacts, zenBeanChoices } from "../productData.js";

const LANGS = ["ja", "en", "es"];
// 禅の深煎り's bean and description (server/zen-roast.js), sent with the 禅の深煎り SKU's settings: { bean: product id, description? }.
function cleanZen(z) {
  if (!z || typeof z !== "object" || typeof z.bean !== "string" || !zenBeanChoices().some((p) => p.id === z.bean)) return null;
  const description = {};
  for (const l of LANGS) if (typeof z.description?.[l] === "string" && z.description[l].trim() && z.description[l].length <= 600) description[l] = z.description[l].trim();
  return { bean: z.bean, ...(Object.keys(description).length ? { description } : {}) };
}

// Only well-formed entries: { sku: { price: integer yen } | { hidden: true } | { zen: { bean, description? } } }.
export function cleanProductSettings(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  for (const [sku, s] of Object.entries(raw)) {
    if (!SKU_RE.test(sku) || !s || typeof s !== "object") continue;
    const entry = {};
    if (Number.isSafeInteger(s.price) && s.price > 0) entry.price = s.price;
    if (s.hidden === true) entry.hidden = true;
    const zen = cleanZen(s.zen);
    if (zen) entry.zen = zen;
    if (Object.keys(entry).length) out[sku] = entry;
  }
  return out;
}

export const formatYen = (n) => `¥${Number(n).toLocaleString("ja-JP")}`;

// The store's product lists with the settings applied: a set price replaces price / priceNumber; hidden products are hidden.
export function applyProductSettings(data, settings) {
  const entries = settings ? Object.keys(settings) : [];
  if (!entries.length) return data;
  const apply = (item) => {
    const s = item && settings[item.id];
    if (!s) return item;
    const base = s.zen && item.zenRoast ? zenRoastFacts(item, s.zen) : item;
    return { ...base, ...(s.price ? { price: formatYen(s.price), priceNumber: s.price } : {}), ...(s.hidden ? { hidden: true } : {}) };
  };
  return Object.fromEntries(Object.entries(data).map(([key, list]) => [key, Array.isArray(list) ? list.map(apply) : list]));
}
