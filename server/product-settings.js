"use strict";

// 商品の公開・非公開と価格 (CEO 2026-12-04): changed by the CEO on the admin page (/admin → 商品) or from ChatGPT (server/mcp-*.js),
// with no code change or deploy.
//   productSettings/{sku}       { price: yen | null (the catalogue's price), hidden: boolean, updatedAt, updatedBy }
//   productSettingsLog/{id}     one entry per change: what changed, before and after, who, from where (the audit); the id is
//                               the request id, so the same request is applied once and a different change under it is refused
// What it does:
//  - 非公開 (hidden): the store does not list the product and the payment server refuses it (quote, checkout). Nothing is
//    deleted: its orders, sales, stock record, bags held by checkouts and 定期便 and every history stay as they are, and
//    再公開 puts it back as it was. Products already kept off the store in the code (archived, the regular product of the
//    featured coffee, …) stay off: 再公開 only removes the CEO's 非公開.
//  - 価格 (price): the price the store shows and checkout charges (server/catalog.js priceItems through cartCatalog). Past
//    orders keep the price they were charged (orders/{id}, from Stripe's metadata). A change is refused when it is far from
//    the catalogue's price (half to three times, a typo guard), for 100 g of beans at ¥1,000 (the featured coffee's special
//    price, server/featured.js), and for the featured slot, products sold only in it and promotional beans (fixed prices).
//    The coffee 定期便 has its own Stripe prices and is not affected.
// The payment server reads the settings on every quote and checkout (cached for SETTINGS_TTL_MS; a change made here is seen
// at once by this process). If they cannot be read and no copy younger than STALE_MAX_MS is kept, checkout is refused
// (fail closed: a hidden product or a new price is never sold on a guess).
const { CATALOG } = require("./catalog");
const { FEATURED_PRICE_YEN, FEATURED_CONTENT_G } = require("./featured");

const COLLECTION = "productSettings";
const LOG = "productSettingsLog";
const SKU_RE = /^[a-z0-9-]{1,90}$/;
const REQUEST_RE = /^[A-Za-z0-9_-]{12,100}$/;
// shop-staff: the admin page (the CEO); mcp-chatgpt: the CEO through ChatGPT (server/mcp-oauth.js grant).
const ACTOR_RE = /^(shop-staff:[a-f0-9]{6,64}|mcp-chatgpt:[a-f0-9]{8,32})$/;
const CHANNELS = ["shop-admin", "mcp-chatgpt"];
const MIN_PRICE = 100;
const MAX_PRICE = 100000;
const SETTINGS_TTL_MS = 15 * 1000;
const STALE_MAX_MS = 10 * 60 * 1000;

class ProductSettingsError extends Error {
  constructor(code, status = 400, detail = null) { super(code); this.code = code; this.status = status; this.detail = detail; }
}
const fail = (code, status = 400, detail = null) => { throw new ProductSettingsError(code, status, detail); };
const retryOnContention = (run) => require("./coffee-subscription-records").retryOnContention(run);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// A product the CEO may hide or reprice: one of the catalogue's own products (not the featured slot's SKU).
function editable(sku, catalog = CATALOG) {
  if (!SKU_RE.test(String(sku || "")) || !has(catalog, sku)) fail("UNKNOWN_PRODUCT", 404);
  if (catalog[sku].featured === true) fail("FEATURED_SLOT_FIXED", 409);
  return catalog[sku];
}
const priceFixed = (p) => p.featured === true || p.featuredOnly === true || p.promo === true;
function priceRange(p) {
  return { min: Math.max(MIN_PRICE, Math.ceil(p.price / 2)), max: Math.min(MAX_PRICE, p.price * 3) };
}
function checkPrice(p, price) {
  if (price === null) return null; // back to the catalogue's price
  if (priceFixed(p)) fail("PRICE_FIXED", 409);
  if (!Number.isSafeInteger(price)) fail("INVALID_PRICE");
  const range = priceRange(p);
  if (price < range.min || price > range.max) fail("PRICE_OUT_OF_RANGE", 400, range);
  if (p.kind === "beans" && p.contentG === FEATURED_CONTENT_G && price === FEATURED_PRICE_YEN) fail("SPECIAL_PRICE_RESERVED", 409);
  return price;
}

const clean = (d) => ({
  price: Number.isSafeInteger(d?.price) && d.price > 0 ? d.price : null,
  hidden: d?.hidden === true,
});

// ---- Reading (cached) ---------------------------------------------------------------------------------------------
let cache = null; // { at, settings }
const resetCache = () => { cache = null; };
async function readAll(db) {
  const snap = await db.collection(COLLECTION).get();
  const settings = {};
  for (const doc of snap.docs) {
    const s = clean(doc.data());
    if (s.price !== null || s.hidden) settings[doc.id] = s;
  }
  return settings;
}
// { sku: { price, hidden } } for the products with a setting. now: for tests.
async function current(db, { now = Date.now(), fresh = false } = {}) {
  if (!fresh && cache && now - cache.at < SETTINGS_TTL_MS) return cache.settings;
  try {
    const settings = await readAll(db);
    cache = { at: now, settings };
    return settings;
  } catch {
    if (cache && now - cache.at < STALE_MAX_MS) return cache.settings;
    throw new ProductSettingsError("PRODUCT_SETTINGS_UNAVAILABLE", 503);
  }
}

// The catalogue with the settings applied: a set price replaces the catalogue's; a hidden product is not for sale.
function applySettings(catalog, settings) {
  const entries = Object.entries(settings || {}).filter(([sku]) => has(catalog, sku) && catalog[sku].featured !== true);
  if (!entries.length) return catalog;
  const out = { ...catalog };
  for (const [sku, s] of entries) {
    const p = catalog[sku];
    const price = s.price !== null && !priceFixed(p) ? s.price : p.price;
    out[sku] = Object.freeze({ ...p, price, availableForSale: s.hidden ? false : p.availableForSale, hiddenByShop: s.hidden === true });
  }
  return Object.freeze(out);
}

// What the store page needs: only products with a setting, only price and hidden (nothing about who changed it).
function publicSettings(settings, catalog = CATALOG) {
  return Object.fromEntries(Object.entries(settings || {}).filter(([sku]) => has(catalog, sku) && catalog[sku].featured !== true)
    .map(([sku, s]) => [sku, { ...(s.price !== null && !priceFixed(catalog[sku]) ? { price: s.price } : {}), ...(s.hidden ? { hidden: true } : {}) }]));
}

// ---- Changing -----------------------------------------------------------------------------------------------------
// change: { hidden: boolean } and/or { price: yen | null }. One transaction with its log entry; the same request id is applied
// once (sent again: the first answer; with different content: REQUEST_ID_CONFLICT). dryRun: checks only, writes nothing.
async function change(db, { sku, hidden, price, requestId, actor, channel, reason = "" }, { now = Date.now(), catalog = CATALOG, dryRun = false } = {}) {
  const p = editable(sku, catalog);
  const wantsHidden = hidden !== undefined;
  const wantsPrice = price !== undefined;
  if (!wantsHidden && !wantsPrice) fail("NOTHING_TO_CHANGE");
  if (wantsHidden && typeof hidden !== "boolean") fail("INVALID_HIDDEN");
  const newPrice = wantsPrice ? checkPrice(p, price) : undefined;
  if (typeof reason !== "string" || reason.length > 300) fail("INVALID_NOTE");
  if (!REQUEST_RE.test(String(requestId || ""))) fail("INVALID_REQUEST_ID");
  if (!ACTOR_RE.test(String(actor || ""))) fail("FORBIDDEN", 403);
  if (!CHANNELS.includes(channel)) fail("FORBIDDEN", 403);
  const ref = db.collection(COLLECTION).doc(sku);
  const logRef = db.collection(LOG).doc(requestId);
  const wanted = { ...(wantsHidden ? { hidden } : {}), ...(wantsPrice ? { price: newPrice } : {}) };
  const view = (s) => ({ hidden: s.hidden, price: s.price ?? p.price, priceSet: s.price !== null });
  const result = await retryOnContention(() => db.runTransaction(async (tx) => {
    const [log, snap] = await Promise.all([tx.get(logRef), tx.get(ref)]);
    if (log.exists) {
      const d = log.data() || {};
      if (d.sku !== sku || JSON.stringify(d.wanted) !== JSON.stringify(wanted) || d.actor !== actor) fail("REQUEST_ID_CONFLICT", 409);
      return { sku, applied: false, before: d.before, after: d.after, replay: true };
    }
    const before = clean(snap.exists ? snap.data() : null);
    const after = { ...before, ...wanted };
    const changed = before.hidden !== after.hidden || before.price !== after.price;
    if (dryRun) return { sku, applied: false, dryRun: true, changed, before: view(before), after: view(after) };
    const at = new Date(now);
    if (changed) tx.set(ref, { ...after, updatedAt: at, updatedBy: actor });
    tx.create(logRef, { sku, wanted, before: view(before), after: view(after), changed, actor, channel, reason: reason.trim(), requestId, at });
    return { sku, applied: changed, before: view(before), after: view(after) };
  }));
  if (result.applied) resetCache();
  return result;
}

// The last changes (newest first), for the admin page and ChatGPT.
async function history(db, { sku = null, limit = 30 } = {}) {
  const n = Math.min(Math.max(Number(limit) || 30, 1), 100);
  const docs = (await db.collection(LOG).orderBy("at", "desc").limit(sku ? 300 : n).get()).docs.map((d) => d.data());
  const rows = (sku ? docs.filter((d) => d.sku === sku) : docs).slice(0, n);
  return rows.map((d) => ({ sku: d.sku, before: d.before, after: d.after, changed: d.changed !== false, actor: d.actor, channel: d.channel, reason: d.reason || "",
    at: d.at?.toDate ? d.at.toDate().toISOString() : null }));
}

// Routes behind the staff sign-in (added to the admin page's router). Changes: the CEO only.
function addRoutes(router, { getDb, clock = Date.now, log = console }) {
  const handle = (fn, { owner = false } = {}) => async (req, res) => {
    try {
      if (owner && !req.staff?.owner) return res.status(403).json({ error: "OWNER_ONLY" });
      return res.json(await fn(req.body || {}, req));
    } catch (error) {
      if (error instanceof ProductSettingsError) return res.status(error.status).json({ error: error.code, detail: error.detail ?? null });
      log.error("Product settings failed:", error.message);
      return res.status(500).json({ error: "FAILED" });
    }
  };
  router.post("/admin/products/settings", handle((b, req) => change(getDb(), { sku: b.sku, hidden: b.hidden, price: b.price, requestId: b.requestId,
    actor: req.staff.actor, channel: "shop-admin", reason: b.reason || "" }, { now: clock() }), { owner: true }));
  router.get("/admin/products/settings/history", handle((_b, req) => history(getDb(), { sku: req.query.sku || null, limit: req.query.limit }).then((entries) => ({ entries }))));
}

module.exports = { COLLECTION, LOG, MIN_PRICE, MAX_PRICE, SETTINGS_TTL_MS, STALE_MAX_MS, ProductSettingsError, editable, priceFixed, priceRange, current,
  applySettings, publicSettings, change, history, addRoutes, resetCache };
