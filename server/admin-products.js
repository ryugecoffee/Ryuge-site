"use strict";

// 管理画面の商品一覧 (2026-12-04): every product the shop has, in one answer, for the CEO's product board (/admin).
// Read only. It joins what already exists, counted once each:
//  - bags: the stock view Factory also reads (server/factory-inventory-status.js status: ready, held by checkout and by
//    定期便, sold, sellable, lots, the featured SKU as its own record);
//  - grams: the bean ledger (server/bean-stock.js: green, roasted for the shop, roasted for online not packed, unroasted bags
//    of 受注後焙煎 and the green set aside for them), once per bean, never per product: products of the same beans (Peru,
//    Brazil) point to one bean row instead of repeating its grams;
//  - price and kind from the catalogue (server/catalog.js: the price checkout charges), the sale status and what the store
//    shows (server/sale-status.js).
// A lot (Brazil) is one count shared by its products: each product shows the lot's sellable bags, marked as shared.
const { CATALOG } = require("./catalog");
const { sourceOfFeaturedSku } = require("./featured");
const { beanOfSku, BEANS } = require("./bean-registry");
const beans = require("./bean-stock");
const saleStatus = require("./sale-status");

async function adminProducts(db, { now = Date.now(), inventoryEnabled = true, catalog = CATALOG } = {}) {
  const status = require("./factory-inventory-status");
  const productSettings = require("./product-settings");
  const [bags, beanRows, flags, names, settings, zen] = await Promise.all([
    status.status(db, { now, inventoryEnabled, catalog }),
    beans.beansOverview(db, { catalog }),
    saleStatus.storefrontFlags(),
    require("./order-fulfillment").productNames(),
    productSettings.current(db, { now, fresh: true }),
    require("./zen-roast").current(db, { now, fresh: true }).catch(() => null),
  ]);
  // 禅の深煎り is roasted from the bean set on the admin page (server/zen-roast.js), not from a fixed one.
  const zenSkus = new Set(Object.entries(catalog).filter(([, p]) => p.featuredOnly === true || (p.featured === true && catalog[p.featuredFrom]?.featuredOnly === true)).map(([sku]) => sku));
  const items = new Map(bags.items.map((i) => [i.sku, i]));
  const lots = new Map(bags.lots.map((l) => [l.lot, l]));
  const beanBySku = (sku) => (zenSkus.has(sku) && zen ? beanOfSku(zen.bean) : beanOfSku(sku) || beanOfSku(sourceOfFeaturedSku(sku) || ""));
  const skus = [...new Set([...Object.keys(catalog), ...bags.items.map((i) => i.sku)])];
  const products = skus.map((sku) => {
    const p = Object.prototype.hasOwnProperty.call(catalog, sku) ? catalog[sku] : null;
    const i = items.get(sku) || null;
    const f = flags[sku] || null;
    const featuredOf = sourceOfFeaturedSku(sku);
    const beanId = beanBySku(sku);
    const bean = beanId ? beanRows.find((b) => b.beanId === beanId) : null;
    const set = settings[sku] || null;
    const hiddenByShop = set?.hidden === true;
    const rawStorefront = i ? i.storefront : f ? saleStatus.storefrontState({ sku, flags, sale: null, available: 0, catalog, inventoryEnabled }) : "hidden";
    // 非公開 (server/product-settings.js): not listed and not sold, whatever the stock says.
    const storefront = hiddenByShop ? "hidden" : rawStorefront;
    const editable = Boolean(p) && p.featured !== true;
    const fixed = p ? productSettings.priceFixed(p) : true;
    return {
      sku, name: names[sku] || names[featuredOf] || sku, price: p ? (set?.price && !fixed ? set.price : p.price) : null, basePrice: p ? p.price : null,
      priceSet: Boolean(set?.price) && !fixed, hiddenByShop, settings: editable ? { priceFixed: fixed, priceRange: fixed ? null : productSettings.priceRange(p),
        canHide: !hiddenByShop && rawStorefront !== "hidden", canUnhide: hiddenByShop, hiddenByCode: !hiddenByShop && rawStorefront === "hidden" } : null,
      kind: p?.kind || "beans", contentG: p?.contentG || null,
      managed: p ? p.managedStock === true : Boolean(i), controlled: saleStatus.isControlled(sku, catalog), saleStatus: i?.saleStatus ?? null,
      storefront, listed: storefront !== "hidden",
      // Bags (null when the product is sold without counting).
      stock: i ? { ready: i.ready, held: i.held, heldBy: i.heldBy, sold: i.sold, sellable: i.available, unroasted: i.unroastedBags ?? 0 } : null,
      lot: p?.lot ? { id: p.lot, sellable: lots.get(p.lot)?.available ?? 0, skus: lots.get(p.lot)?.skus || [] } : null,
      featuredOf: featuredOf || null, stockFrom: p?.stockFrom || null,
      beanId, beanName: bean ? bean.name : null, packable: bean ? bean.packSkus.includes(sku) : false,
      // 禅の深煎り in the slot: its bean, description and bags are set with the 禅の深煎り tool (server/zen-roast.js).
      zenRoast: Boolean(p?.featured === true && zenSkus.has(sku)),
    };
  });
  const order = (r) => (r.listed ? 0 : 1);
  products.sort((a, b) => order(a) - order(b) || skus.indexOf(a.sku) - skus.indexOf(b.sku));
  return {
    asOf: new Date(now).toISOString(),
    products,
    beans: beanRows.map((b) => ({ ...b, products: products.filter((r) => r.beanId === b.beanId).map((r) => r.sku), shared: BEANS[b.beanId].skus.length > 1 })),
    lots: bags.lots,
    subscriptions: bags.subscriptions,
    openOrders: bags.openOrders,
    checks: bags.checks,
    adjustments: bags.adjustments,
    transfers: bags.transfers,
    greenPerBag: { default: beans.DEFAULT_GREEN_PER_BAG_G, ...beans.GREEN_PER_BAG_RANGE },
  };
}

// ---- 在庫調整（袋）: the CEO corrects a product's bags with a reason (破損・棚卸しの差・店頭で販売 など) -------------------
// For counted products outside the other flows: not a lot product (its own registration), not one moved from another or
// the featured slot (approved moves), and not while bags of 受注後焙煎 are open (withdrawn there, so the green set aside
// follows). Never below what checkouts and 定期便 hold. One transaction; audited in inventoryAdjustments like every other
// bag change (Factory's inventory.status lists it); the same request id is applied once.
const ADJUST_REASONS = ["count", "damaged", "store_sale", "sample", "other"];
const REQUEST_RE = /^[A-Za-z0-9_-]{12,100}$/;
class AdjustError extends Error { constructor(code, status = 400, detail = null) { super(code); this.code = code; this.status = status; this.detail = detail; } }
const refuse = (code, status = 400, detail = null) => { throw new AdjustError(code, status, detail); };

async function adjustBags(db, { sku, delta, reason, note = "", requestId, actor, channel = "shop-admin-adjust" }, { now = Date.now(), catalog = CATALOG, dryRun = false } = {}) {
  const p = Object.prototype.hasOwnProperty.call(catalog, sku) ? catalog[sku] : null;
  if (!p || p.managedStock !== true) refuse("NOT_COUNTED");
  if (p.lot || p.stockFrom || p.featured || p.featuredAs || p.featuredOnly) refuse("ADJUST_ELSEWHERE");
  if (!Number.isSafeInteger(delta) || delta === 0 || Math.abs(delta) > 200) refuse("INVALID_BAGS");
  if (!ADJUST_REASONS.includes(reason)) refuse("INVALID_REASON");
  if (typeof note !== "string" || note.length > 300) refuse("INVALID_NOTE");
  if (reason === "other" && !note.trim()) refuse("REASON_REQUIRED");
  if (!REQUEST_RE.test(String(requestId || ""))) refuse("INVALID_REQUEST_ID");
  if (!["shop-admin-adjust", "mcp-chatgpt"].includes(channel)) refuse("FORBIDDEN", 403);
  if (!/^(shop-staff:[a-f0-9]{6,64}|mcp-chatgpt:[a-f0-9]{8,32})$/.test(String(actor || ""))) refuse("FORBIDDEN", 403);
  const invRef = db.collection("inventory").doc(sku);
  const adjRef = db.collection("inventoryAdjustments").doc(requestId);
  const rtoRef = db.collection(beans.RTO).doc(sku);
  return require("./coffee-subscription-records").retryOnContention(() => db.runTransaction(async (tx) => {
    const [adj, inv, rto] = await Promise.all([tx.get(adjRef), tx.get(invRef), tx.get(rtoRef)]);
    if (adj.exists) {
      const d = adj.data() || {};
      if (d.sku !== sku || d.delta !== delta || d.actor !== actor || d.reason !== reason || d.note !== note.trim()) refuse("REQUEST_ID_CONFLICT", 409);
      return { sku, applied: false, remaining: d.remaining };
    }
    if ((rto.data()?.open || 0) > 0) refuse("ROAST_TO_ORDER_OPEN", 409);
    if (!inv.exists && !(delta > 0 && p.saleControl)) refuse("NO_STOCK_RECORD", 409);
    const d = inv.exists ? inv.data() || {} : { ready: 0, held: 0, sold: 0 };
    if (![d.ready, d.held, d.sold].every((n) => Number.isSafeInteger(n) && n >= 0) || d.held > d.ready) refuse("INVALID_INVENTORY_STATE", 409);
    if (d.ready + delta < d.held) refuse("BELOW_HELD", 409, { free: d.ready - d.held });
    if (dryRun) return { sku, applied: false, dryRun: true, delta, before: { ready: d.ready, held: d.held, sold: d.sold }, remaining: d.ready + delta - d.held };
    const before = { ready: d.ready, held: d.held, sold: d.sold };
    const after = { ...before, ready: d.ready + delta };
    const at = new Date(now);
    if (inv.exists) tx.update(invRef, { ready: after.ready });
    else tx.create(invRef, { ...after, createdAt: at, createdBy: "admin:adjust" });
    const remaining = after.ready - after.held;
    tx.create(adjRef, { sku, action: delta > 0 ? "stock_in" : "stock_out", quantity: Math.abs(delta), delta, reason, note: note.trim(), actor, requestId,
      before, after, remaining, channel, createdAt: at });
    return { sku, applied: true, delta, remaining };
  }));
}

module.exports = { adminProducts, adjustBags, AdjustError, ADJUST_REASONS };
