"use strict";

// 閻魔 禅の深煎り (CEO 2026-12-16): a fixed product — always 100 g at ¥1,000 in the 「今、飲んでほしい珈琲」 slot, at most 2 bags per
// customer (server/featured.js, server/promo.js, unchanged). What changes with the beans is set here, from the admin page
// (/admin → 商品) or from ChatGPT (server/mcp-tools.js), with no code change or deploy:
//   zenRoast/current        { bean: product id of the bean (e.g. "enma-quequesques"), description: { ja?, en?, es? } | null,
//                             updatedAt, updatedBy }
//   zenRoastLog/{requestId} every change: before, after, who, from where (the same request is applied once)
//   the sellable bags       inventory/{the slot's SKU}: set to a final number (sellable = ready − held), never added to;
//                           audited in inventoryAdjustments like every other bag change.
// The store, its search pages and the Merchant Center feed read the bean and description with the product settings
// (GET /inventory/availability → productSettings[sku].zen; src/lib/productSettings.js applies them). Orders and mails name the
// product 「閻魔 禅の深煎り」 (never a bean that may change after the order). The slot's SKU, its stock record, its orders, sales
// and every history stay one record: nothing is renamed or moved when the beans change.
// Never touched: payments, customers, past orders, other products' stock, the green-bean ledger (no arrival is registered).
const { CATALOG, FEATURED } = require("./catalog");
const DEFAULT = require("./zen-roast.json");

const SETTINGS = "zenRoast";
const LOG = "zenRoastLog";
const APPROVED = "zenRoastApproved";
const ADJUSTMENTS = "inventoryAdjustments";
const REQUEST_RE = /^[A-Za-z0-9_-]{12,100}$/;
const ACTOR_RE = /^(shop-staff:[a-f0-9]{6,64}|mcp-chatgpt:[a-f0-9]{8,32}|approved:[a-z0-9-]{4,60})$/;
const CHANNELS = ["shop-admin", "mcp-chatgpt", "approved"];
const LANGS = ["ja", "en", "es"];
const MAX_DESCRIPTION = 600;
const MAX_BAGS = 200;
const TTL_MS = 15 * 1000;

// Changes the CEO approved in the request of 2026-12-16 (applied once after deploy, server/index.js): the beans become the
// Guatemala Quequesques and the sellable bags are set to 8 (1,000 g of green beans, 120 g of green beans per 100 g bag),
// a final number, not added to what was there. No arrival of green beans is registered.
const APPROVED_CHANGES = Object.freeze([
  { id: "2026-12-16-guatemala-quequesques", bean: "enma-quequesques", bags: 8, notAfter: "2026-12-23T00:00:00+09:00",
    note: "CEO 2026-12-16: 禅の深煎りの豆をペルーからグアテマラ ケケスケスへ。生豆の残り1,000g（120g→100g）で販売可能8袋（最終数）" },
]);

class ZenRoastError extends Error {
  constructor(code, status = 400, detail = null) { super(code); this.code = code; this.status = status; this.detail = detail; }
}
const fail = (code, status = 400, detail = null) => { throw new ZenRoastError(code, status, detail); };
const retrying = (run) => require("./coffee-subscription-records").retryOnContention(run);
const toMs = (v) => (v && typeof v.toMillis === "function" ? v.toMillis() : v instanceof Date ? v.getTime() : Number(v) || 0);

// The slot's SKU while 禅の深煎り is in it (server/featured-coffee.json); anything else is refused.
function zenSku(catalog = CATALOG, featured = FEATURED) {
  const source = catalog[featured.product];
  if (!source || source.featuredOnly !== true || featured.product !== "enma-zen-andes-blue") fail("ZEN_NOT_IN_SLOT", 409);
  return featured.sku;
}

// The beans 禅の深煎り may be roasted from: the shop's regular single-origin coffees (src/productData.js zenBeanChoices).
async function beanChoices() {
  const { zenBeanChoices } = await import("../src/productData.js");
  return zenBeanChoices().map((p) => ({ bean: p.id, name: String(p.title?.ja || "").replace(/^閻魔[\u3000 ]*/, ""), nameEn: String(p.title?.en || "").replace(/^ENMA\s*/, "") }));
}
// A bean as the CEO names it: its product id ("enma-quequesques"), its name ("グアテマラ ケケスケス") or a word of it that
// names exactly one ("ケケスケス"). Never a guess between two.
async function resolveBean(value) {
  const choices = await beanChoices();
  const norm = (v) => String(v ?? "").normalize("NFKC").toLowerCase().replace(/[\s\u3000・]/g, "");
  const q = norm(value);
  if (!q) fail("INVALID_BEAN", 400, { choices: choices.map((c) => c.name) });
  const exact = choices.filter((c) => norm(c.bean) === q || norm(c.name) === q || norm(c.nameEn) === q || norm(c.bean.replace(/^enma-/, "")) === q);
  if (exact.length === 1) return exact[0];
  const part = choices.filter((c) => norm(c.name).includes(q) || norm(c.nameEn).includes(q));
  if (part.length === 1 && q.length >= 2) return part[0];
  return fail(part.length > 1 ? "AMBIGUOUS_BEAN" : "UNKNOWN_BEAN", 400, { choices: choices.map((c) => c.name), ...(part.length > 1 ? { candidates: part.map((c) => c.name) } : {}) });
}

function cleanDescription(d) {
  if (d === null || d === undefined) return null;
  if (typeof d !== "object" || Array.isArray(d)) fail("INVALID_DESCRIPTION");
  const out = {};
  for (const [k, v] of Object.entries(d)) {
    if (!LANGS.includes(k)) fail("INVALID_DESCRIPTION", 400, { field: k });
    if (v === null || v === undefined || v === "") continue;
    if (typeof v !== "string" || v.trim().length > MAX_DESCRIPTION) fail("INVALID_DESCRIPTION", 400, { field: k, max: MAX_DESCRIPTION });
    if (v.trim()) out[k] = v.trim();
  }
  return Object.keys(out).length ? out : null;
}
const view = (s) => ({ bean: s.bean, description: s.description || null });

// ---- Reading -----------------------------------------------------------------------------------------------------------
let cache = null;
const resetCache = () => { cache = null; };
async function current(db, { now = Date.now(), fresh = false } = {}) {
  if (!fresh && cache && now - cache.at < TTL_MS) return cache.value;
  try {
    const snap = await db.collection(SETTINGS).doc("current").get();
    const d = snap.exists ? snap.data() : null;
    const value = d && typeof d.bean === "string" ? { bean: d.bean, description: d.description || null, updatedAt: toMs(d.updatedAt) || null, set: true }
      : { bean: DEFAULT.defaultBeanProduct, description: null, updatedAt: null, set: false };
    cache = { at: now, value };
    return value;
  } catch {
    if (cache) return cache.value;
    return { bean: DEFAULT.defaultBeanProduct, description: null, updatedAt: null, set: false, unreadable: true };
  }
}
// What the store reads with the product settings: { [slot SKU]: { zen: { bean, description? } } }.
async function publicZen(db, opts = {}) {
  let sku;
  try { sku = zenSku(); } catch { return {}; }
  const z = await current(db, opts);
  return { [sku]: { zen: { bean: z.bean, ...(z.description ? { description: z.description } : {}) } } };
}

// ---- Changing the bean and the description ----------------------------------------------------------------------------
// change: { bean?: name or id, description?: { ja?, en?, es? } | null (null: back to the description made from the bean) }.
async function setRoast(db, { bean, description, requestId, actor, channel, reason = "" }, { now = Date.now(), dryRun = false } = {}) {
  zenSku();
  if (bean === undefined && description === undefined) fail("NOTHING_TO_CHANGE");
  const chosen = bean === undefined ? null : await resolveBean(bean);
  const wantedDescription = description === undefined ? undefined : cleanDescription(description);
  if (typeof reason !== "string" || reason.length > 300) fail("INVALID_NOTE");
  if (!REQUEST_RE.test(String(requestId || ""))) fail("INVALID_REQUEST_ID");
  if (!ACTOR_RE.test(String(actor || "")) || !CHANNELS.includes(channel)) fail("FORBIDDEN", 403);
  const ref = db.collection(SETTINGS).doc("current");
  const logRef = db.collection(LOG).doc(requestId);
  const wanted = { ...(chosen ? { bean: chosen.bean } : {}), ...(wantedDescription !== undefined ? { description: wantedDescription } : {}) };
  const result = await retrying(() => db.runTransaction(async (tx) => {
    const [log, snap] = await Promise.all([tx.get(logRef), tx.get(ref)]);
    if (log.exists) {
      const d = log.data() || {};
      if (JSON.stringify(d.wanted) !== JSON.stringify(wanted) || d.actor !== actor) fail("REQUEST_ID_CONFLICT", 409);
      return { applied: false, replay: true, before: d.before, after: d.after };
    }
    const cur = snap.exists && typeof snap.data().bean === "string" ? { bean: snap.data().bean, description: snap.data().description || null }
      : { bean: DEFAULT.defaultBeanProduct, description: null };
    const after = { ...cur, ...wanted };
    const changed = JSON.stringify(view(cur)) !== JSON.stringify(view(after));
    if (dryRun) return { applied: false, dryRun: true, changed, before: view(cur), after: view(after) };
    const at = new Date(now);
    if (changed || !snap.exists) tx.set(ref, { ...view(after), updatedAt: at, updatedBy: actor });
    tx.create(logRef, { kind: "roast", wanted, before: view(cur), after: view(after), changed, actor, channel, reason: reason.trim(), requestId, at });
    return { applied: changed, before: view(cur), after: view(after) };
  }));
  if (result.applied || !result.replay) resetCache();
  return result;
}

// ---- The bags: a final number --------------------------------------------------------------------------------------------
// Sets inventory/{slot SKU} so that the unsold bags (ready: what can still be sold, including bags a checkout holds right now)
// are `bags`, the number that can really be roasted. A checkout under way keeps its bag (never taken away, never sold twice);
// if it is given up, its bag is back within the same number, never on top of it. Fewer than the bags held now: refused
// (BELOW_HELD). Sold bags and every past record stay. One transaction with its
// audit entry (inventoryAdjustments/{requestId}); the same request is applied once, and sending it again never adds bags.
async function setBags(db, { bags, requestId, actor, channel, note = "" }, { now = Date.now(), dryRun = false, catalog = CATALOG, featured = FEATURED } = {}) {
  const sku = zenSku(catalog, featured);
  if (!Number.isSafeInteger(bags) || bags < 0 || bags > MAX_BAGS) fail("INVALID_BAGS", 400, { max: MAX_BAGS });
  if (typeof note !== "string" || note.length > 300) fail("INVALID_NOTE");
  if (!REQUEST_RE.test(String(requestId || ""))) fail("INVALID_REQUEST_ID");
  if (!ACTOR_RE.test(String(actor || "")) || !CHANNELS.includes(channel)) fail("FORBIDDEN", 403);
  const invRef = db.collection("inventory").doc(sku);
  const adjRef = db.collection(ADJUSTMENTS).doc(requestId);
  const rtoRef = db.collection(require("./bean-stock").RTO).doc(sku);
  return retrying(() => db.runTransaction(async (tx) => {
    const [adj, inv, rto] = await Promise.all([tx.get(adjRef), tx.get(invRef), tx.get(rtoRef)]);
    if (adj.exists) {
      const d = adj.data() || {};
      if (d.sku !== sku || d.target !== bags || d.actor !== actor) fail("REQUEST_ID_CONFLICT", 409);
      return { sku, applied: false, replay: true, sellable: d.remaining, before: d.before, after: d.after };
    }
    if ((rto.data()?.open || 0) > 0) fail("ROAST_TO_ORDER_OPEN", 409);
    const d = inv.exists ? inv.data() || {} : { ready: 0, held: 0, sold: 0 };
    if (![d.ready, d.held, d.sold].every((n) => Number.isSafeInteger(n) && n >= 0) || d.held > d.ready) fail("INVALID_INVENTORY_STATE", 409);
    const before = { ready: d.ready, held: d.held, sold: d.sold };
    if (bags < d.held) fail("BELOW_HELD", 409, { held: d.held });
    const after = { ...before, ready: bags };
    const delta = after.ready - before.ready;
    if (dryRun) return { sku, applied: false, dryRun: true, before: { ...before, sellable: before.ready - before.held }, after: { ...after, sellable: bags - d.held }, delta };
    const at = new Date(now);
    if (delta !== 0) {
      if (inv.exists) tx.update(invRef, { ready: after.ready });
      else tx.create(invRef, { ...after, createdAt: at, createdBy: "zen-roast:set" });
    }
    tx.create(adjRef, { sku, action: delta > 0 ? "stock_in" : delta < 0 ? "stock_out" : "set_unchanged", quantity: Math.abs(delta), delta, target: bags, reason: "set",
      note: note.trim(), actor, requestId, before, after, remaining: bags - d.held, channel: `zen-roast:${channel}`, createdAt: at });
    return { sku, applied: delta !== 0, delta, bags, held: d.held, sellable: bags - d.held, before: { ...before, sellable: before.ready - before.held },
      after: { ...after, sellable: bags - d.held } };
  }));
}

// The current state, for the admin page and ChatGPT.
async function overview(db, { now = Date.now() } = {}) {
  const sku = zenSku();
  const [z, inv, choices, history] = await Promise.all([current(db, { now, fresh: true }), db.collection("inventory").doc(sku).get(), beanChoices(),
    db.collection(LOG).orderBy("at", "desc").limit(10).get()]);
  const d = inv.exists ? inv.data() : { ready: 0, held: 0, sold: 0 };
  const { zenRoastFacts, PRODUCT_DATA } = await import("../src/productData.js");
  const item = zenRoastFacts(PRODUCT_DATA.enma.find((p) => p.id === sku), { bean: z.bean, description: z.description });
  return {
    sku, product: "閻魔　禅の深煎り", price: 1000, limitPerCustomer: 2,
    bean: z.bean, beanName: choices.find((c) => c.bean === z.bean)?.name || z.bean, title: item.title, description: item.summary,
    descriptionSet: Boolean(z.description), origin: item.origin || null, process: item.process || null,
    bags: { sellable: d.ready - d.held, ready: d.ready, held: d.held, sold: d.sold },
    beanChoices: choices,
    history: history.docs.map((h) => { const e = h.data(); return { kind: e.kind, before: e.before, after: e.after, actor: e.actor, channel: e.channel, at: toMs(e.at) }; }),
  };
}

// ---- After deploy: the approved changes, once each ------------------------------------------------------------------
async function applyApproved(db, { now = Date.now(), list = APPROVED_CHANGES } = {}) {
  const results = [];
  for (const item of list) {
    const markRef = db.collection(APPROVED).doc(item.id);
    if ((await markRef.get()).exists) { results.push({ id: item.id, applied: false, reason: "ALREADY_APPLIED" }); continue; }
    // A change that could not be applied in its week is never applied later (it would overwrite what the CEO set since).
    if (item.notAfter && now > Date.parse(item.notAfter)) { results.push({ id: item.id, applied: false, reason: "EXPIRED" }); continue; }
    try {
      const actor = "approved:ceo-2026-12-16";
      const roast = await setRoast(db, { bean: item.bean, requestId: `approved-zen-roast-${item.id}`, actor, channel: "approved", reason: item.note }, { now });
      const bags = await setBags(db, { bags: item.bags, requestId: `approved-zen-bags-${item.id}`, actor, channel: "approved", note: item.note }, { now });
      await db.runTransaction(async (tx) => {
        if ((await tx.get(markRef)).exists) return;
        tx.create(markRef, { id: item.id, bean: item.bean, bags: item.bags, note: item.note, at: new Date(now), roast: roast.after || null, sellable: bags.sellable });
      });
      results.push({ id: item.id, applied: true, bean: roast.after?.bean, sellable: bags.sellable, delta: bags.delta ?? 0 });
    } catch (error) {
      results.push({ id: item.id, applied: false, reason: error.code || "FAILED" });
    }
  }
  return results;
}

// Admin page routes (behind the staff sign-in; changes: the CEO only).
function addRoutes(router, { getDb, clock = Date.now, log = console }) {
  const handle = (fn, { owner = false } = {}) => async (req, res) => {
    try {
      if (owner && !req.staff?.owner) return res.status(403).json({ error: "OWNER_ONLY" });
      return res.json(await fn(req.body || {}, req));
    } catch (error) {
      if (error instanceof ZenRoastError) return res.status(error.status).json({ error: error.code, detail: error.detail ?? null });
      log.error("Zen roast failed:", String(error?.message || "").slice(0, 120));
      return res.status(500).json({ error: "FAILED" });
    }
  };
  router.get("/admin/zen-roast", handle(() => overview(getDb(), { now: clock() })));
  router.post("/admin/zen-roast/roast", handle((b, req) => setRoast(getDb(), { bean: b.bean, description: b.description, requestId: b.requestId,
    actor: req.staff.actor, channel: "shop-admin", reason: b.reason || "" }, { now: clock() }), { owner: true }));
  router.post("/admin/zen-roast/bags", handle((b, req) => setBags(getDb(), { bags: b.bags, requestId: b.requestId, actor: req.staff.actor,
    channel: "shop-admin", note: b.note || "" }, { now: clock() }), { owner: true }));
}

module.exports = { SETTINGS, LOG, APPROVED, APPROVED_CHANGES, MAX_BAGS, ZenRoastError, zenSku, beanChoices, resolveBean, current, publicZen, setRoast, setBags,
  overview, applyApproved, addRoutes, resetCache };
