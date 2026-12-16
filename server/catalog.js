"use strict";

// Server-side catalogue for one-time checkout (2026-11-17).
// The payment amount is always computed from these prices and weights, never from the browser cart: before this,
// production (inventory off) charged whatever price the browser sent, and a browser-sent `category: "subscription"`
// made domestic shipping free. Keep in step with src/productData.js (a test checks the two agree).
// availableForSale: false keeps "coming soon" and archived products unpurchasable even if a cart still holds them.
// kind: "beans" (100 g roasted coffee; international orders allow beans only), "bag" (drip bags), "tea".
// contentG: coffee/tea weight in grams (the international 600 g limit); weightG: packed item weight for shipping.
// promo: a promotional bean (at most 2 bags per order and per customer); change it here and in src/productData.js.
// requiresInventory: sold only while inventory is on (a sales cap must hold; with inventory off it is not purchasable).
// lot: products roasted from the same purchase of green beans share inventoryLots/{lot} (what can really be roasted);
// each product keeps its own sales cap in inventory/{sku}. An order must fit both (server/inventory.js).
// flatMail: a flat 100 g bag of beans: 1–2 of them go by flat mail (レターパックライト for now), 3+ by ゆうパック
// (server/domestic-shipping.js).
// managedStock: true = sold from counted, packed bags (inventory/{sku}); with inventory on, checkout reserves them and
// refuses past zero. Others are not stock-gated. Must equal INVENTORY_MANAGED_SKUS in src/pages/ProductsPage.jsx.
// featured: the 「今、飲んでほしい珈琲」 slot (server/featured.js, set in server/featured-coffee.json). CATALOG below is the
// regular catalogue plus that slot: the featured SKU (always ¥1,000) on sale, its regular product off sale meanwhile.
const { validItems } = require("./inventory");
const { withFeatured } = require("./featured");
const FEATURED_CONFIG = require("./featured-coffee.json");

const BASE_CATALOG = Object.freeze({
  // CEO final prices (2026-11-17). The Brazil Amarelo Bourbon is sold as two products from the same green beans: the
  // promotional "Zen dark roast" (¥1,000, 2 per customer) and the regular medium-dark roast (¥1,300). They have their
  // own sales caps, orders and promo rules, and share one lot so together they never sell more than can be roasted.
  "enma-zen-dark-roast": { price: 1000, weightG: 120, kind: "beans", contentG: 100, flatMail: true, availableForSale: false, managedStock: true, requiresInventory: true, promo: true, lot: "brazil-amarelo-bourbon" },
  "enma-amarelo-bourbon": { price: 1300, weightG: 120, kind: "beans", contentG: 100, flatMail: true, availableForSale: false, managedStock: true, requiresInventory: true, lot: "brazil-amarelo-bourbon" },
  "enma-jimma": { price: 1500, weightG: 120, kind: "beans", contentG: 100, flatMail: true, availableForSale: true, managedStock: true, requiresInventory: true },
  // Regular price ¥1,500 (CEO 2026-11-30, back from the 「今、飲んでほしい珈琲」 slot; its featured bags return automatically).
  "enma-quequesques": { price: 1500, weightG: 120, kind: "beans", contentG: 100, flatMail: true, availableForSale: true, managedStock: true, requiresInventory: true },
  // CEO 2026-11-30: the regular light roast is sold out; its 15 free bags moved to 禅の深煎り（ペルー） below
  // (server/product-transfers.js). Off sale; its stock record and past orders stay.
  // Not a 定期便 bean any more (subscriptionBean): a bag released by a checkout must not be held again for a delivery
  // before the approved move takes it (deliveries already being prepared ship as before).
  "enma-andes-blue": { price: 1500, weightG: 120, kind: "beans", contentG: 100, flatMail: true, availableForSale: false, managedStock: true, requiresInventory: true, subscriptionBean: false },
  // 閻魔 禅の深煎り（ペルー アンデスブルー）, CEO 2026-11-30: the same Peru Andes Blue beans, roasted dark. Sold only as the
  // 「今、飲んでほしい珈琲」 slot (¥1,000, 2 bags per customer): featuredOnly — it has no regular price, so when another coffee
  // takes the slot it is not sold at all (never a second ¥1,000 bean) until the CEO gives it a regular price.
  // Its own SKU and stock record: never the earlier Brazil 禅の深煎り (enma-zen-dark-roast, its lot brazil-amarelo-bourbon and
  // its promo limit), never in a lot. Its first stock is moved, not registered: stockFrom names the only product its bags may
  // come from (server/product-transfers.js), so the same bags are never counted twice. Not a 定期便 bean (subscriptionBean).
  "enma-zen-andes-blue": { price: 1000, weightG: 120, kind: "beans", contentG: 100, flatMail: true, availableForSale: true, managedStock: true, requiresInventory: true,
    stockFrom: "enma-andes-blue", subscriptionBean: false, featuredOnly: true,
    // 2026-12-16: 閻魔 禅の深煎り is a fixed product; the slot's sellable bags are set directly (server/zen-roast.js), so no bag
    // is forwarded into it from this record any more (server/featured-stock.js forwardToFeatured).
    zenRoast: true },
  // Green beans bought, not roasted yet (CEO 2026-11-30): shown as COMING SOON with photo, description and price, never
  // purchasable until staff register the roasted bags and switch them on sale (server/sale-status.js, the admin page).
  // availableForSale is the default status (coming soon = false); the payment server applies the status set by staff.
  "enma-panama-talamancas-geisha": { price: 3500, weightG: 120, kind: "beans", contentG: 100, flatMail: true, availableForSale: false, managedStock: true, requiresInventory: true,
    subscriptionBean: false, saleControl: { defaultStatus: "coming_soon" } },
  "enma-kenya-kirinyaga-markia": { price: 1800, weightG: 120, kind: "beans", contentG: 100, flatMail: true, availableForSale: false, managedStock: true, requiresInventory: true,
    subscriptionBean: false, saleControl: { defaultStatus: "coming_soon" } },
  "enma-karamo": { price: 1800, weightG: 120, kind: "beans", contentG: 100, flatMail: true, availableForSale: true, managedStock: true },
  "enma-kindiio": { price: 2050, weightG: 120, kind: "beans", contentG: 100, flatMail: true, availableForSale: true, managedStock: true },
  // CEO 2026-11-17: counted stock (20 packs of 8). Managed, but not requiresInventory: still sold while inventory is off.
  // 閻魔 珈琲袋 (8 drip bags; formerly called 珈琲バッグ（折々）). Over 3 cm thick: never Letter Pack Light (not flatMail);
  // レターパックプラス if it fits, otherwise ゆうパック (docs/domestic-shipping.md).
  "enma-coffee-bag": { price: 2400, weightG: 100, kind: "bag", contentG: 100, availableForSale: true, managedStock: true },
  "woodbox-tea-bag": { price: 2800, weightG: 120, kind: "tea", contentG: 100, availableForSale: true },
  "woodbox-geisha": { price: 2600, weightG: 170, kind: "beans", contentG: 100, availableForSale: false },
  "woodbox-ecuador": { price: 3000, weightG: 170, kind: "beans", contentG: 100, availableForSale: false },
  // 木函のお茶 (CEO 2026-11-20): 5 of each, never more (inventory/{sku}; sold only while inventory is on). weightG: wooden
  // box 81.2 g + tea 30 g + 5 g margin = 116.2 g → 120 g provisional (packing material not measured yet). Over 3 cm thick:
  // never Letter Pack Light (not flatMail); the customer pays the regional fee, the shop sends it by レターパックプラス
  // if it fits and closes properly, otherwise ゆうパック (checked before posting).
  "mokkan-oku-yame-hojicha": { price: 2800, weightG: 120, kind: "tea", contentG: 30, availableForSale: true, managedStock: true, requiresInventory: true },
  "mokkan-oku-yame-genmaicha": { price: 2800, weightG: 120, kind: "tea", contentG: 30, availableForSale: true, managedStock: true, requiresInventory: true },
});

const { catalog: CATALOG, featured: FEATURED } = withFeatured(BASE_CATALOG, FEATURED_CONFIG);

// Browser cart -> priced items. Only id and quantity are taken from the browser.
// Throws INVALID_ITEMS, UNKNOWN_PRODUCT or PRODUCT_NOT_AVAILABLE (answered as 400, nothing is charged).
function priceItems(items, catalog = CATALOG) {
  return validItems(items).map(({ id, quantity }) => {
    const product = Object.prototype.hasOwnProperty.call(catalog, id) ? catalog[id] : null;
    if (!product) throw new Error("UNKNOWN_PRODUCT");
    if (!product.availableForSale) throw new Error("PRODUCT_NOT_AVAILABLE");
    return { id, quantity, price: product.price, weightG: product.weightG, kind: product.kind, contentG: product.contentG, promo: product.promo === true,
      requiresInventory: product.requiresInventory === true, flatMail: product.flatMail === true };
  });
}

// "sku:qty@unitPrice,..." for the PaymentIntent metadata (Stripe allows 500 characters per value), so the paid order
// can be recorded from Stripe's own event, at the price charged, without trusting the browser.
function itemsMetadata(items) {
  const value = items.map(({ id, quantity, price }) => `${id}:${quantity}@${price}`).join(",");
  if (value.length > 500) throw new Error("INVALID_ITEMS");
  return value;
}

// The part of a priced cart that is sold from counted stock (what checkout reserves with inventory on).
function managedItems(items, catalog = CATALOG) {
  return items.filter(({ id }) => catalog[id]?.managedStock === true).map(({ id, quantity }) => ({ id, quantity }));
}

// sku -> its lot (or null).
function lotOf(id, catalog = CATALOG) {
  return Object.prototype.hasOwnProperty.call(catalog, id) ? catalog[id].lot || null : null;
}

// The managed part of a priced cart, summed per lot: [{ id: lot, quantity }] (what checkout holds in inventoryLots).
function lotItems(items, catalog = CATALOG) {
  const totals = new Map();
  for (const { id, quantity } of managedItems(items, catalog)) {
    const lot = lotOf(id, catalog);
    if (lot) totals.set(lot, (totals.get(lot) || 0) + quantity);
  }
  return [...totals].map(([id, quantity]) => ({ id, quantity }));
}

module.exports = { CATALOG, BASE_CATALOG, FEATURED, priceItems, itemsMetadata, managedItems, lotOf, lotItems };
