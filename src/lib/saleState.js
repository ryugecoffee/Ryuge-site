// What the store shows for a product — 販売中 (available) / 売り切れ (soldOut) / COMING SOON (comingSoon) / 在庫確認中
// (checking) / not stock-counted (unmanaged) — from the payment server's answer (GET /inventory/availability: counts and
// the sale status staff set, server/sale-status.js). One function, used by the store page, its structured data (SEO)
// and the AI bean concierge (api/coffee-concierge.js), so they never disagree. The payment server's Factory view
// (server/sale-status.js storefrontState) follows the same rules; a test compares the two.

// Must equal the products with managedStock: true in server/catalog.js (a server test checks it). The featured slot's
// SKU (「今、飲んでほしい珈琲」, server/featured-coffee.json) is added from the setting, so changing the coffee needs no edit here.
import { FEATURED_COFFEE } from "../productData.js";

export const INVENTORY_MANAGED_SKUS = new Set([FEATURED_COFFEE.sku, "enma-karamo", "enma-kindiio", "enma-coffee-bag", "enma-zen-dark-roast", "enma-amarelo-bourbon", "enma-jimma", "enma-quequesques", "enma-andes-blue", "enma-zen-andes-blue", "enma-panama-talamancas-geisha", "enma-kenya-kirinyaga-markia", "mokkan-oku-yame-hojicha", "mokkan-oku-yame-genmaicha"]);
// Sold only while the payment server has inventory on (a sales cap must hold): requiresInventory in server/catalog.js.
export const REQUIRES_INVENTORY_SKUS = new Set([FEATURED_COFFEE.sku, "enma-zen-dark-roast", "enma-amarelo-bourbon", "enma-jimma", "enma-quequesques", "enma-andes-blue", "enma-zen-andes-blue", "enma-panama-talamancas-geisha", "enma-kenya-kirinyaga-markia", "mokkan-oku-yame-hojicha", "mokkan-oku-yame-genmaicha"]);

// inventory: { mode: "checking" | "enabled" | "disabled" | "unknown", quantities, saleStatuses } (classifyAvailability).
export function stockStatusOf(item, { mode, quantities, saleStatuses } = {}) {
  // A product under sale control follows the status staff set, once the server has answered.
  if (item.saleControl && mode === "enabled" && quantities) {
    const sale = saleStatuses ? saleStatuses[item.id] : undefined;
    if (sale === "coming_soon") return "comingSoon";
    if (sale === "sold_out") return "soldOut";
    if (sale === "on_sale") return quantities[item.id] === 0 ? "soldOut" : "available";
    // The server could not read the status: not sold now; the page asks again shortly (never stays on this).
    if (sale === "unknown") return "checking";
    // No status in the answer (a payment server from before sale control): the product's own default below.
  }
  if (item.comingSoon) return "comingSoon";
  if (item.isSoldOut) return "soldOut";
  if (!INVENTORY_MANAGED_SKUS.has(item.id)) return "unmanaged";
  if (mode === "disabled") return REQUIRES_INVENTORY_SKUS.has(item.id) ? "comingSoon" : "unmanaged";
  if (mode !== "enabled" || !quantities) return "checking";
  return quantities[item.id] === 0 ? "soldOut" : "available";
}

// True when the answer should be asked for again soon (a status the server could not read, or no complete answer).
export function needsRecheck({ mode, saleStatuses } = {}) {
  if (mode === "unknown" || mode === "checking") return true;
  return Boolean(saleStatuses && Object.values(saleStatuses).some((s) => s === "unknown"));
}

// The same states in the words Factory and the admin page use.
export const STOREFRONT_STATE = { available: "on_sale", unmanaged: "on_sale", soldOut: "sold_out", comingSoon: "coming_soon", checking: "unknown" };
