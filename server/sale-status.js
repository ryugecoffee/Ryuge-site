"use strict";

// Sale status of a product: 販売中 (on_sale) / 売り切れ (sold_out) / COMING SOON (coming_soon), CEO 2026-11-30.
// A permanent product-management feature, not a one-off: any product with `saleControl` in server/catalog.js gets a
// status the shop's staff switch on the admin page (/admin/shipping → 商品の販売状態), with no code change or deploy.
//  - The default is saleControl.defaultStatus (the catalogue's availableForSale says the same, so every path that does
//    not read the status, e.g. the sandbox, stays on the safe side). A status set by staff is kept in
//    productSaleStatus/{sku}; each change leaves an audit record in productSaleStatusLog/{requestId}.
//  - The payment server reads the status on every quote and checkout: only on_sale can be priced, reserved or paid.
//    COMING SOON and 売り切れ products keep their photo, description and price on the store, with no cart button.
//  - Stock still decides: on_sale with no free bag shows 売り切れ and checkout refuses it (server/inventory.js).
//  - COMING SOON → 販売中: staff register the roasted bags first (registerRoastedStock), then switch it on sale, which is
//    refused while there is no free bag (ON_SALE_NEEDS_STOCK). No launch date is stored or shown.
// If the status cannot be read, products under sale control are not sold (fail closed); other products are unaffected.
const { CATALOG } = require("./catalog");

const STATUSES = Object.freeze(["on_sale", "sold_out", "coming_soon"]);
const COLLECTION = "productSaleStatus";
const LOG_COLLECTION = "productSaleStatusLog";
const ADJUSTMENTS = "inventoryAdjustments"; // the same audit trail as server/inventory-adjustments.js (read by Factory)
const SKU_RE = /^[a-z0-9-]{1,90}$/;
const REQUEST_RE = /^[a-zA-Z0-9_-]{12,100}$/;
// shop-staff: the admin page; factory-chatgpt: the CEO through Factory (server/bean-ops.js beans.record, 2026-12-04).
// mcp-chatgpt: the CEO through ChatGPT (server/mcp-tools.js, 2026-12-04; the grant the CEO approved with a passkey).
const ACTOR_RE = /^(shop-staff:[a-f0-9]{6,64}|factory-chatgpt:[0-9a-f-]{36}|mcp-chatgpt:[a-f0-9]{8,32})$/;
const MAX_STOCK_IN = 200;

class SaleStatusError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}
const fail = (code, status) => { throw new SaleStatusError(code, status); };
// Firestore contention (two presses at once) aborts one transaction without writing anything; it is run again, as the
// shop's other transactions are (server/coffee-subscription-records.js). Loaded when used, after both modules are ready.
const retryOnContention = (run) => require("./coffee-subscription-records").retryOnContention(run);
const integer = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);

const controlledSkus = (catalog = CATALOG) => Object.keys(catalog).filter((sku) => catalog[sku]?.saleControl);
const isControlled = (sku, catalog = CATALOG) => Object.prototype.hasOwnProperty.call(catalog, sku) && Boolean(catalog[sku].saleControl);
const defaultStatusOf = (product) => (STATUSES.includes(product?.saleControl?.defaultStatus) ? product.saleControl.defaultStatus : "coming_soon");

// Checks the catalogue's sale-control entries (CI and server start): the default matches availableForSale, a
// controlled product is counted stock that is only sold with inventory on, and never featured or in a lot.
function validateSaleControl(catalog = CATALOG) {
  for (const sku of controlledSkus(catalog)) {
    const p = catalog[sku];
    if (!STATUSES.includes(p.saleControl.defaultStatus)) throw new Error(`SALE_CONTROL_INVALID: ${sku} defaultStatus`);
    if ((p.saleControl.defaultStatus === "on_sale") !== (p.availableForSale === true)) throw new Error(`SALE_CONTROL_INVALID: ${sku} availableForSale`);
    if (p.managedStock !== true || p.requiresInventory !== true) throw new Error(`SALE_CONTROL_INVALID: ${sku} must be counted stock`);
    if (p.featured || p.featuredAs || p.lot) throw new Error(`SALE_CONTROL_INVALID: ${sku} featured or in a lot`);
  }
  return true;
}
validateSaleControl();

// { sku: { status, set: boolean, updatedAt } } for the products under sale control (or the given ones).
async function readStatuses(db, { skus, catalog = CATALOG } = {}) {
  const list = (skus || controlledSkus(catalog)).filter((sku) => isControlled(sku, catalog));
  const snaps = await Promise.all(list.map((sku) => db.collection(COLLECTION).doc(sku).get()));
  return Object.fromEntries(list.map((sku, i) => {
    const stored = snaps[i].exists ? snaps[i].data() || {} : null;
    const set = Boolean(stored && STATUSES.includes(stored.status));
    return [sku, { status: set ? stored.status : defaultStatusOf(catalog[sku]), set, updatedAt: set ? stored.updatedAt || null : null }];
  }));
}

// sku -> status, for the storefront (only products under sale control; nothing about who changed it).
async function publicStatuses(db, ids, catalog = CATALOG) {
  const wanted = [...new Set((ids || []).filter((id) => isControlled(id, catalog)))];
  if (!wanted.length) return {};
  const statuses = await readStatuses(db, { skus: wanted, catalog });
  return Object.fromEntries(Object.entries(statuses).map(([sku, s]) => [sku, s.status]));
}

// The catalogue as the payment server sells it now: a product under sale control is on sale only while its status is
// on_sale. If the status cannot be read, none of them is (fail closed). Other products are returned unchanged.
async function sellingCatalog(db, catalog = CATALOG) {
  const skus = controlledSkus(catalog);
  if (!skus.length) return catalog;
  let statuses = null;
  try { statuses = await readStatuses(db, { skus, catalog }); } catch { statuses = null; }
  const out = { ...catalog };
  for (const sku of skus) out[sku] = Object.freeze({ ...catalog[sku], availableForSale: statuses?.[sku]?.status === "on_sale" });
  return Object.freeze(out);
}

// The catalogue to price a browser cart with: the selling catalogue when the cart holds a product under sale control
// (one read per such product), otherwise the fixed one; then the CEO's prices and 非公開 (server/product-settings.js, cached;
// unreadable: refused, never sold on a guess).
async function cartCatalog(db, items, catalog = CATALOG) {
  const ids = Array.isArray(items) ? items.map((item) => String(item?.id || "")) : [];
  const base = ids.some((id) => isControlled(id, catalog)) ? await sellingCatalog(db, catalog) : catalog;
  const settings = require("./product-settings");
  return settings.applySettings(base, await settings.current(db));
}

const stockRef = (db, sku) => db.collection("inventory").doc(sku);
const countsOf = (snap) => {
  if (!snap.exists) return null;
  const d = snap.data() || {};
  return { ready: integer(d.ready), held: integer(d.held), sold: integer(d.sold) };
};

// Staff switch a product's status. Each request id is applied once (a double click or a retry changes nothing).
async function setStatus(db, { sku, status, requestId, actor }, { now = Date.now(), catalog = CATALOG } = {}) {
  if (!SKU_RE.test(String(sku || "")) || !isControlled(sku, catalog)) fail("NOT_SALE_CONTROLLED");
  if (!STATUSES.includes(status)) fail("INVALID_STATUS");
  if (!REQUEST_RE.test(String(requestId || ""))) fail("INVALID_REQUEST_ID");
  if (!ACTOR_RE.test(String(actor || ""))) fail("FORBIDDEN", 403);
  const ref = db.collection(COLLECTION).doc(sku);
  const logRef = db.collection(LOG_COLLECTION).doc(requestId);
  // Retried when Firestore aborts it for contention (two presses at once): the request id makes a retry harmless.
  return retryOnContention(() => db.runTransaction(async (tx) => {
    const [log, snap, stock] = await Promise.all([tx.get(logRef), tx.get(ref), tx.get(stockRef(db, sku))]);
    if (log.exists) {
      const previous = log.data() || {};
      if (previous.sku !== sku || previous.status !== status) fail("REQUEST_ID_CONFLICT", 409);
      return { sku, status, applied: false };
    }
    const before = snap.exists && STATUSES.includes(snap.data()?.status) ? snap.data().status : defaultStatusOf(catalog[sku]);
    const counts = countsOf(stock);
    // Launching is only possible once roasted bags are registered (a product on sale with nothing to sell would only
    // show 売り切れ): the roast comes first, then the sale.
    if (status === "on_sale" && (!counts || counts.ready - counts.held < 1)) fail("ON_SALE_NEEDS_STOCK", 409);
    const at = new Date(now);
    tx.set(ref, { status, updatedAt: at, updatedBy: actor });
    tx.create(logRef, { sku, status, before, actor, at, stock: counts });
    return { sku, status, before, applied: before !== status };
  }));
}

// Roasted bags of a product under sale control, entered by staff after the roast (stock_in). Creates the stock record
// if there is none (a COMING SOON product has none), otherwise adds to ready. Audited in inventoryAdjustments/{requestId}
// as server/inventory-adjustments.js does; the same request id is applied once.
async function registerRoastedStock(db, { sku, quantity, requestId, actor }, { now = Date.now(), catalog = CATALOG } = {}) {
  if (!SKU_RE.test(String(sku || "")) || !isControlled(sku, catalog)) fail("NOT_SALE_CONTROLLED");
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_STOCK_IN) fail("INVALID_QUANTITY");
  if (!REQUEST_RE.test(String(requestId || ""))) fail("INVALID_REQUEST_ID");
  if (!ACTOR_RE.test(String(actor || ""))) fail("FORBIDDEN", 403);
  const recordRef = db.collection(ADJUSTMENTS).doc(requestId);
  // Retried when Firestore aborts it for contention (two presses at once): the request id makes a retry harmless.
  return retryOnContention(() => db.runTransaction(async (tx) => {
    const [record, snap, rto] = await Promise.all([tx.get(recordRef), tx.get(stockRef(db, sku)), tx.get(db.collection("roastToOrder").doc(sku))]);
    if (record.exists) {
      const previous = record.data() || {};
      if (previous.sku !== sku || previous.action !== "stock_in" || previous.quantity !== quantity || previous.actor !== actor) fail("REQUEST_ID_CONFLICT", 409);
      return { sku, applied: false, remaining: previous.remaining };
    }
    // While unroasted bags of 受注後焙煎 are on sale, bags are added only through that flow (the green set aside follows).
    if ((rto.data()?.open || 0) > 0) fail("ROAST_TO_ORDER_OPEN", 409);
    const before = countsOf(snap);
    // A product whose first bags are moved from another (stockFrom, server/product-transfers.js) gets its record only from
    // that move: creating it here first would make the approved move skip and strand the bags on the source.
    if (!snap.exists && catalog[sku].stockFrom) fail("STOCK_ARRIVES_BY_TRANSFER", 409);
    if (snap.exists) {
      const d = snap.data() || {};
      if (![d.ready, d.held, d.sold].every((n) => Number.isSafeInteger(n) && n >= 0) || d.held > d.ready) fail("INVALID_INVENTORY_STATE", 409);
    }
    const after = before ? { ...before, ready: before.ready + quantity } : { ready: quantity, held: 0, sold: 0 };
    const at = new Date(now);
    if (before) tx.update(stockRef(db, sku), { ready: after.ready });
    else tx.create(stockRef(db, sku), { ...after, createdAt: at, createdBy: "sale-status:stock_in" });
    tx.create(recordRef, { sku, action: "stock_in", quantity, actor, requestId, before, after, remaining: after.ready - after.held,
      channel: "shop-admin-roasted", createdAt: at });
    return { sku, applied: true, remaining: after.ready - after.held };
  }));
}

// The admin page's list: every product under sale control, its status and its stock.
async function adminList(db, { catalog = CATALOG } = {}) {
  const skus = controlledSkus(catalog);
  const transfers = require("./product-transfers");
  const [statuses, stocks, flags, moves] = await Promise.all([readStatuses(db, { skus, catalog }), Promise.all(skus.map((sku) => stockRef(db, sku).get())),
    storefrontFlags(), transfers.transferStatus(db)]);
  return {
    statuses: STATUSES,
    products: skus.map((sku, i) => {
      const counts = countsOf(stocks[i]);
      const available = counts ? Math.max(0, counts.ready - counts.held) : 0;
      return { sku, price: catalog[sku].price, status: statuses[sku].status, statusSet: statuses[sku].set, defaultStatus: defaultStatusOf(catalog[sku]),
        stock: counts, available, storefront: storefrontState({ sku, flags, sale: statuses[sku].status, available, catalog }) };
    }),
    // Approved moves between products of the same beans (server/product-transfers.js): bags still waiting to move.
    transfers: moves,
  };
}

// ---- What the store shows, for Factory's inventory.status and the admin page --------------------------------------
// The same rules as the store page (src/lib/saleState.js stockStatusOf; a test compares the two), from the server's side:
// "on_sale" (can be bought now), "sold_out", "coming_soon", "hidden" (not listed: the regular product of the featured
// coffee, earlier featured SKUs, removed products), or "unknown" (a sale status that could not be read: not sold).
let flagsPromise = null;
function storefrontFlags() {
  flagsPromise ||= import("../src/productData.js").then(({ PRODUCT_DATA }) => Object.fromEntries(Object.values(PRODUCT_DATA).flat()
    .filter((p) => p && p.id).map((p) => [p.id, { hidden: p.hidden === true || p.archived === true, comingSoon: p.comingSoon === true, isSoldOut: p.isSoldOut === true }])))
    .catch((error) => { flagsPromise = null; throw error; });
  return flagsPromise;
}

// sale: the status of a product under sale control (or null when it could not be read); available: free bags.
// inventoryEnabled false: the store reads no counts and shows products sold only with inventory on as COMING SOON.
function storefrontState({ sku, flags, sale, available, catalog = CATALOG, inventoryEnabled = true }) {
  const f = flags?.[sku];
  if (!f || f.hidden) return "hidden";
  if (!inventoryEnabled) {
    if (f.comingSoon) return "coming_soon";
    if (f.isSoldOut) return "sold_out";
    return catalog[sku]?.requiresInventory === true ? "coming_soon" : "on_sale";
  }
  if (isControlled(sku, catalog)) {
    if (!STATUSES.includes(sale)) return "unknown";
    if (sale !== "on_sale") return sale;
    return available > 0 ? "on_sale" : "sold_out";
  }
  if (f.comingSoon) return "coming_soon";
  if (f.isSoldOut || catalog[sku]?.availableForSale !== true) return "sold_out";
  if (catalog[sku]?.managedStock !== true) return "on_sale";
  return available > 0 ? "on_sale" : "sold_out";
}

// Routes behind the shop staff's sign-in (added to the shipping page's router, server/coffee-subscription-fulfillment.js).
function addRoutes(router, { getDb, clock = Date.now, log = console }) {
  const handle = (fn) => async (req, res) => {
    try { return res.json(await fn(req.body || {}, req.staff.actor)); } catch (error) {
      if (error instanceof SaleStatusError) return res.status(error.status).json({ error: error.code });
      log.error("Sale status failed:", error.message);
      return res.status(500).json({ error: "FAILED" });
    }
  };
  router.get("/products", handle(() => adminList(getDb())));
  router.post("/products/status", handle((b, actor) => setStatus(getDb(), { sku: b.sku, status: b.status, requestId: b.requestId, actor }, { now: clock() })));
  // 2026-12-04: the CEO only (the admin page adds bags through 袋詰め / 受注後焙煎 of the bean ledger; this stays for API use).
  router.post("/products/stock-in", (req, res, next) => (req.staff?.owner ? next() : res.status(403).json({ error: "OWNER_ONLY" })),
    handle((b, actor) => registerRoastedStock(getDb(), { sku: b.sku, quantity: b.quantity, requestId: b.requestId, actor }, { now: clock() })));
}

module.exports = {
  STATUSES, COLLECTION, LOG_COLLECTION, MAX_STOCK_IN, SaleStatusError, controlledSkus, isControlled, defaultStatusOf, validateSaleControl,
  readStatuses, publicStatuses, sellingCatalog, cartCatalog, setStatus, registerRoastedStock, adminList, addRoutes, storefrontFlags, storefrontState,
};
