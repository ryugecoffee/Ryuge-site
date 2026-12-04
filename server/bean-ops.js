"use strict";

// The bean ledger (server/bean-stock.js) for its two callers (2026-12-02):
//  1. The admin page (behind the staff sign-in): every staff member may read; changes are the owner's (CEO) only.
//  2. Factory (ChatGPT) through the signed Factory API (server/factory-refund-api.js): beans.status (read) and
//     beans.report (a report in plain Japanese: 焙煎・店舗使用・試飲・廃棄). beans.report is a routine record and needs no
//     approval card: the Factory signature, the one-time nonce, its own kill switch FACTORY_BEAN_OPS_ENABLED=false, a request id
//     (sent again: the first answer), the duplicate check, the parser's refusals and every stock check stand in its place.
//     beans.report never touches bags on sale, prices, sale status, orders, payments or 定期便: only beanStock grams, a roast
//     record and the ledger. beans.record (2026-12-04, the CEO's daily work from ChatGPT) may also pack bags, offer or
//     withdraw bags of 受注後焙煎 and set the sale status, through the same checks as the admin page; never prices,
//     orders, payments or 定期便. Anything unclear (unknown or ambiguous bean, missing weight or allocation, implausible loss,
//     short stock, a suspected double report) is answered NEEDS_CONFIRMATION / REFUSED and nothing is written.
const beans = require("./bean-stock");
const { interpret } = require("./bean-report");
const { CATALOG } = require("./catalog");

const FACTORY_ACTOR = (env) => `factory-chatgpt:${env.FACTORY_CEO_USER_ID}`;
const FACTORY_CHANNEL = "factory-chatgpt";
const FACTORY_MAX_AGE_DAYS = 14;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// On unless FACTORY_BEAN_OPS_ENABLED=false (the kill switch): enabled by the CEO's approval of the pull request that adds it,
// so no separate setting is needed. The Factory API itself stays off unless its own settings are on.
const beanOpsEnabled = (env) => env.FACTORY_BEAN_OPS_ENABLED !== "false";

// ---- Factory ------------------------------------------------------------------------------------------------------
async function factoryStatus(db, { now = Date.now() } = {}) {
  const [list, recent] = await Promise.all([beans.beansOverview(db), beans.roasts(db, { limit: 10 })]);
  return { asOf: new Date(now).toISOString(), unit: "g",
    beans: list.map(({ beanId, name, greenG, storeG, onlineG }) => ({ beanId, name, greenG, greenCounted: greenG !== null, storeG, onlineG })),
    recentRoasts: recent.map(({ roastId, beanName, date, greenG, roastedG, lossRatePct, storeG, onlineG, status }) => ({ roastId, beanName, date, greenG, roastedG,
      lossRatePct, storeG, onlineG, status })),
    notes: ["オンライン販売用（onlineG）は袋詰め前のグラム数です。販売できる袋数は inventory.status の在庫です。",
      "greenCounted が false の生豆は棚卸し前のため、残量は不明です（焙煎は記録されます）。"] };
}

// Codes that mean "not done, ask the CEO" rather than a broken request.
const REFUSALS = new Set(["UNKNOWN_BEAN", "INVALID_DATE", "FUTURE_DATE", "DATE_TOO_OLD", "INVALID_GREEN_WEIGHT", "INVALID_ROASTED_WEIGHT", "INVALID_GRAMS",
  "ROASTED_NOT_LESS_THAN_GREEN", "LOSS_RATE_OUT_OF_RANGE", "INVALID_ALLOCATION", "ALLOCATION_MISMATCH", "INSUFFICIENT_STORE_STOCK", "INSUFFICIENT_ONLINE_STOCK",
  "INSUFFICIENT_GREEN_STOCK", "DUPLICATE_SUSPECTED", "ONLINE_POOL_NOT_ALLOWED", "INVALID_USAGE_KIND", "INVALID_NOTE", "INVALID_BATCH"]);
// What ChatGPT tells the CEO when a report is refused as a possible double report.
const DUPLICATE_HELP = "同じ日・同じ銘柄・同じ重量の記録がすでにあります。別の焙煎（使用）なら「2回目」のように回数を付けて報告してください。同じ報告の再送なら、記録済みです。";

// text: the CEO's own words; requestId: a UUID chosen by Factory for this report (resent: the first answer).
// dryRun: only what would be recorded.
async function factoryReport(db, { text, requestId, dryRun }, { env, now = Date.now() }) {
  if (typeof text !== "string" || !text.trim()) return { status: "NEEDS_CONFIRMATION", reasons: ["INVALID_TEXT"], applied: false };
  if (dryRun !== undefined && typeof dryRun !== "boolean") return { status: "NEEDS_CONFIRMATION", reasons: ["INVALID_FIELDS"], applied: false };
  if (!dryRun && !UUID_RE.test(String(requestId || ""))) return { status: "NEEDS_CONFIRMATION", reasons: ["REQUEST_ID_REQUIRED"], applied: false };
  const parsed = interpret(text, { now });
  if (parsed.status !== "OK") return { ...parsed, applied: false };
  const { plan } = parsed;
  try {
    if (parsed.action === "roast") beans.checkRoast(plan);
  } catch (error) {
    if (error instanceof beans.BeanStockError) return { status: "REFUSED", reason: error.code, detail: error.detail, action: parsed.action, plan, applied: false };
    throw error;
  }
  const figures = parsed.action === "roast" ? beans.roastFigures(plan.greenG, plan.roastedG) : {};
  if (dryRun) return { status: "PREVIEW", action: parsed.action, plan: { ...plan, ...figures }, applied: false };
  const opts = { requestId, actor: FACTORY_ACTOR(env), channel: FACTORY_CHANNEL, now, maxAgeDays: FACTORY_MAX_AGE_DAYS };
  try {
    const result = parsed.action === "roast"
      ? await beans.recordRoast(db, { ...plan, sourceText: text.trim().slice(0, 300) }, opts)
      : await beans.recordUsage(db, { ...plan, sourceText: text.trim().slice(0, 300) }, opts);
    return { status: "RECORDED", action: parsed.action, plan: { ...plan, ...figures }, ...result };
  } catch (error) {
    if (error instanceof beans.BeanStockError && (REFUSALS.has(error.code) || error.code === "REQUEST_ID_CONFLICT")) {
      return { status: "REFUSED", reason: error.code, detail: error.detail, action: parsed.action, plan: { ...plan, ...figures }, applied: false,
        ...(error.code === "DUPLICATE_SUSPECTED" ? { message: DUPLICATE_HELP } : {}) };
    }
    throw error;
  }
}

// beans.record (2026-12-04): the CEO's daily stock work from ChatGPT as structured fields (Factory fills them from the
// conversation), the same functions and checks as the admin page: 入荷・棚卸し (green), 焙煎 (roast), 店舗使用・試飲・廃棄
// (usage, store pool only), 店舗用⇄オンライン用 (transfer), 袋詰め (pack), 受注後焙煎 (rto_offer / rto_pack / rto_withdraw) and
// 販売状態 (sale_status, products under sale control: on sale only with a free bag, as on the admin page).
// No approval card (routine work, CEO 2026-12-04); in its place: the Factory signature and one-time nonce, the kill switch
// FACTORY_BEAN_OPS_ENABLED=false, a UUID request id (sent again: the first answer), strict fields per action, duplicate
// checks, every stock check, and the audit (actor factory-chatgpt:<CEO>, channel factory-chatgpt). It never changes prices,
// orders, payments, refunds, shipping or 定期便. dryRun: true checks the fields only and writes nothing.
const RECORD_FIELDS = {
  green_receive: ["beanId", "grams", "note"],
  green_count: ["beanId", "grams", "note"],
  roast: ["beanId", "date", "greenG", "roastedG", "storeG", "onlineG", "note", "batch"],
  usage: ["beanId", "date", "kind", "grams", "note", "batch"],
  transfer: ["beanId", "from", "to", "grams", "note"],
  pack: ["beanId", "sku", "bags"],
  rto_offer: ["beanId", "sku", "bags", "greenPerBagG"],
  rto_pack: ["beanId", "sku", "bags"],
  rto_withdraw: ["beanId", "sku", "bags"],
  sale_status: ["sku", "status"],
};
const RECORD_REFUSALS = new Set([...REFUSALS, "GREEN_COUNT_FIRST", "GREEN_RESERVED_FOR_ORDERS", "NOT_PACKABLE", "INVALID_BAGS", "NO_STOCK_RECORD",
  "INVALID_INVENTORY_STATE", "INVALID_GREEN_PER_BAG", "GREEN_PER_BAG_LOCKED", "MORE_THAN_UNROASTED", "MORE_THAN_UNSOLD", "INVALID_POOL", "COUNT_DATE_TODAY_ONLY",
  "INVALID_GREEN_KIND", "NOT_SALE_CONTROLLED", "INVALID_STATUS", "ON_SALE_NEEDS_STOCK", "STOCK_ARRIVES_BY_TRANSFER", "REQUEST_ID_CONFLICT"]);

async function factoryRecord(db, { action, fields, requestId, dryRun }, { env, now = Date.now() }) {
  if (!Object.prototype.hasOwnProperty.call(RECORD_FIELDS, action)) return { status: "REFUSED", reason: "UNKNOWN_ACTION", actions: Object.keys(RECORD_FIELDS), applied: false };
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) return { status: "REFUSED", reason: "INVALID_FIELDS", applied: false };
  const extra = Object.keys(fields).filter((k) => !RECORD_FIELDS[action].includes(k));
  if (extra.length) return { status: "REFUSED", reason: "INVALID_FIELDS", detail: { allowed: RECORD_FIELDS[action], extra }, applied: false };
  if (dryRun !== undefined && typeof dryRun !== "boolean") return { status: "REFUSED", reason: "INVALID_FIELDS", applied: false };
  if (dryRun) return { status: "PREVIEW", action, fields, applied: false };
  if (!UUID_RE.test(String(requestId || ""))) return { status: "REFUSED", reason: "REQUEST_ID_REQUIRED", applied: false };
  const f = fields;
  const opts = { requestId, actor: FACTORY_ACTOR(env), channel: FACTORY_CHANNEL, now, maxAgeDays: FACTORY_MAX_AGE_DAYS };
  const run = {
    green_receive: () => beans.green(db, { beanId: f.beanId, kind: "receive", grams: f.grams, note: f.note }, opts),
    green_count: () => beans.green(db, { beanId: f.beanId, kind: "count", grams: f.grams, note: f.note }, opts),
    roast: () => beans.recordRoast(db, { beanId: f.beanId, date: f.date, greenG: f.greenG, roastedG: f.roastedG, storeG: f.storeG, onlineG: f.onlineG, note: f.note, batch: f.batch }, opts),
    usage: () => beans.recordUsage(db, { beanId: f.beanId, date: f.date, kind: f.kind, grams: f.grams, note: f.note, batch: f.batch }, opts),
    transfer: () => beans.transfer(db, { beanId: f.beanId, from: f.from, to: f.to, grams: f.grams, note: f.note }, opts),
    pack: () => beans.pack(db, { beanId: f.beanId, sku: f.sku, bags: f.bags }, opts),
    rto_offer: () => beans.offerRoastToOrder(db, { beanId: f.beanId, sku: f.sku, bags: f.bags, greenPerBagG: f.greenPerBagG }, opts),
    rto_pack: () => beans.packRoastToOrder(db, { beanId: f.beanId, sku: f.sku, bags: f.bags }, opts),
    rto_withdraw: () => beans.withdrawRoastToOrder(db, { beanId: f.beanId, sku: f.sku, bags: f.bags }, opts),
    sale_status: () => require("./sale-status").setStatus(db, { sku: f.sku, status: f.status, requestId, actor: FACTORY_ACTOR(env) }, { now }),
  }[action];
  try {
    const result = await run();
    // setStatus answers its own `status` (the sale status): returned as saleStatus so RECORDED stays the outcome.
    const { status: saleState, ...rest } = result;
    return { ...rest, ...(action === "sale_status" ? { saleStatus: saleState } : {}), status: "RECORDED", action };
  } catch (error) {
    const code = error?.code;
    const known = error instanceof beans.BeanStockError || error?.constructor?.name === "SaleStatusError";
    if (known && RECORD_REFUSALS.has(code)) return { status: "REFUSED", reason: code, detail: error.detail ?? null, action, applied: false,
      ...(code === "DUPLICATE_SUSPECTED" ? { message: DUPLICATE_HELP } : {}) };
    throw error;
  }
}

// ---- Admin page (added to the shipping page's router, behind its staff sign-in) ---------------------------------------
function addRoutes(router, { getDb, clock = Date.now, log = console, env = process.env }) {
  const handle = (fn, { owner = false } = {}) => async (req, res) => {
    try {
      if (owner && !req.staff?.owner) return res.status(403).json({ error: "OWNER_ONLY" });
      return res.json(await fn(req.body || {}, req));
    } catch (error) {
      if (error instanceof beans.BeanStockError || error instanceof require("./admin-products").AdjustError) return res.status(error.status).json({ error: error.code, detail: error.detail ?? null });
      log.error("Bean ledger failed:", error.message);
      return res.status(500).json({ error: "FAILED" });
    }
  };
  const opts = (b, req, extra = {}) => ({ requestId: b.requestId, actor: req.staff.actor, channel: "shop-admin", now: clock(), ...extra });
  // Overview: grams per bean and the bags on sale with their reservations (payment, 定期便), from the existing stock view.
  router.get("/beans/overview", handle(async () => {
    const status = require("./factory-inventory-status");
    const [list, bags] = await Promise.all([beans.beansOverview(getDb()), status.status(getDb(), { now: clock(), inventoryEnabled: env.INVENTORY_ENABLED === "true" })]);
    return { beans: list, bags: { items: bags.items, lots: bags.lots, subscriptions: bags.subscriptions, openOrders: bags.openOrders, checks: bags.checks,
      adjustments: bags.adjustments }, contentG: Object.fromEntries(Object.entries(CATALOG).filter(([, p]) => p.kind === "beans").map(([sku, p]) => [sku, p.contentG])) };
  }));
  // 管理画面の商品一覧 (server/admin-products.js): every product with price, sale state, bags and the bean grams, read only.
  router.get("/admin/products", handle(() => require("./admin-products").adminProducts(getDb(), { now: clock(), inventoryEnabled: env.INVENTORY_ENABLED === "true" })));
  router.post("/admin/products/adjust", handle((b, req) => require("./admin-products").adjustBags(getDb(), { sku: b.sku, delta: b.delta, reason: b.reason, note: b.note || "",
    requestId: b.requestId, actor: req.staff.actor }, { now: clock() }), { owner: true }));
  router.get("/beans/roasts", handle((_b, req) => beans.roasts(getDb(), { limit: Number(req.query.limit) || 50 }).then((roasts) => ({ roasts }))));
  router.get("/beans/ledger", handle((_b, req) => beans.ledger(getDb(), { limit: Number(req.query.limit) || 100, beanId: req.query.beanId || null }).then((entries) => ({ entries }))));
  router.post("/beans/roasts", handle((b, req) => beans.recordRoast(getDb(), { beanId: b.beanId, date: b.date, greenG: b.greenG, roastedG: b.roastedG,
    storeG: b.storeG, onlineG: b.onlineG, note: b.note, batch: b.batch }, opts(b, req, { confirmDuplicate: b.confirmDuplicate === true })), { owner: true }));
  router.post("/beans/roasts/correct", handle((b, req) => beans.correctRoast(getDb(), { roastId: b.roastId, void: b.void === true, date: b.date, greenG: b.greenG,
    roastedG: b.roastedG, storeG: b.storeG, onlineG: b.onlineG, note: b.note, reason: b.reason }, opts(b, req)), { owner: true }));
  router.post("/beans/usage", handle((b, req) => beans.recordUsage(getDb(), { beanId: b.beanId, date: b.date, kind: b.kind, grams: b.grams, pool: b.pool, note: b.note, batch: b.batch },
    opts(b, req, { allowOnline: true, confirmDuplicate: b.confirmDuplicate === true })), { owner: true }));
  router.post("/beans/transfer", handle((b, req) => beans.transfer(getDb(), { beanId: b.beanId, from: b.from, to: b.to, grams: b.grams, note: b.note }, opts(b, req)), { owner: true }));
  router.post("/beans/green", handle((b, req) => beans.green(getDb(), { beanId: b.beanId, kind: b.kind, grams: b.grams, note: b.note, date: b.date },
    opts(b, req, { confirmDuplicate: b.confirmDuplicate === true })), { owner: true }));
  router.post("/beans/pack", handle((b, req) => beans.pack(getDb(), { beanId: b.beanId, sku: b.sku, bags: b.bags }, opts(b, req)), { owner: true }));
  // 受注後焙煎 (2026-12-04): unroasted bags offered, packed for orders, or taken off sale.
  router.post("/beans/rto/offer", handle((b, req) => beans.offerRoastToOrder(getDb(), { beanId: b.beanId, sku: b.sku, bags: b.bags, greenPerBagG: b.greenPerBagG },
    opts(b, req)), { owner: true }));
  router.post("/beans/rto/pack", handle((b, req) => beans.packRoastToOrder(getDb(), { beanId: b.beanId, sku: b.sku, bags: b.bags }, opts(b, req)), { owner: true }));
  router.post("/beans/rto/withdraw", handle((b, req) => beans.withdrawRoastToOrder(getDb(), { beanId: b.beanId, sku: b.sku, bags: b.bags }, opts(b, req)), { owner: true }));
  // A report typed on the page, read the same way as from ChatGPT (preview only; the page then records it with its form).
  router.post("/beans/interpret", handle((b) => {
    const parsed = interpret(String(b.text || ""), { now: clock() });
    return parsed.status === "OK" && parsed.action === "roast" ? { ...parsed, figures: beans.roastFigures(parsed.plan.greenG, parsed.plan.roastedG) } : parsed;
  }));
}

module.exports = { beanOpsEnabled, factoryStatus, factoryReport, factoryRecord, RECORD_FIELDS, addRoutes, FACTORY_CHANNEL, FACTORY_MAX_AGE_DAYS };
