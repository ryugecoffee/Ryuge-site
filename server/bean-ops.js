"use strict";

// The bean ledger (server/bean-stock.js) for its two callers (2026-12-02):
//  1. The admin page (behind the staff sign-in): every staff member may read; changes are the owner's (CEO) only.
//  2. Factory (ChatGPT) through the signed Factory API (server/factory-refund-api.js): beans.status (read) and
//     beans.report (a report in plain Japanese: 焙煎・店舗使用・試飲・廃棄). beans.report is a routine record and needs no
//     approval card: the Factory signature, the one-time nonce, its own kill switch FACTORY_BEAN_OPS_ENABLED=false, a request id
//     (sent again: the first answer), the duplicate check, the parser's refusals and every stock check stand in its place.
//     It can never touch bags on sale, prices, sale status, orders, payments or 定期便: only beanStock grams, a roast
//     record and the ledger. Anything unclear (unknown or ambiguous bean, missing weight or allocation, implausible loss,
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

// ---- Admin page (added to the shipping page's router, behind its staff sign-in) ---------------------------------------
function addRoutes(router, { getDb, clock = Date.now, log = console, env = process.env }) {
  const handle = (fn, { owner = false } = {}) => async (req, res) => {
    try {
      if (owner && !req.staff?.owner) return res.status(403).json({ error: "OWNER_ONLY" });
      return res.json(await fn(req.body || {}, req));
    } catch (error) {
      if (error instanceof beans.BeanStockError) return res.status(error.status).json({ error: error.code, detail: error.detail ?? null });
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
  router.get("/beans/roasts", handle((_b, req) => beans.roasts(getDb(), { limit: Number(req.query.limit) || 50 }).then((roasts) => ({ roasts }))));
  router.get("/beans/ledger", handle((_b, req) => beans.ledger(getDb(), { limit: Number(req.query.limit) || 100, beanId: req.query.beanId || null }).then((entries) => ({ entries }))));
  router.post("/beans/roasts", handle((b, req) => beans.recordRoast(getDb(), { beanId: b.beanId, date: b.date, greenG: b.greenG, roastedG: b.roastedG,
    storeG: b.storeG, onlineG: b.onlineG, note: b.note, batch: b.batch }, opts(b, req, { confirmDuplicate: b.confirmDuplicate === true })), { owner: true }));
  router.post("/beans/roasts/correct", handle((b, req) => beans.correctRoast(getDb(), { roastId: b.roastId, void: b.void === true, date: b.date, greenG: b.greenG,
    roastedG: b.roastedG, storeG: b.storeG, onlineG: b.onlineG, note: b.note, reason: b.reason }, opts(b, req)), { owner: true }));
  router.post("/beans/usage", handle((b, req) => beans.recordUsage(getDb(), { beanId: b.beanId, date: b.date, kind: b.kind, grams: b.grams, pool: b.pool, note: b.note, batch: b.batch },
    opts(b, req, { allowOnline: true, confirmDuplicate: b.confirmDuplicate === true })), { owner: true }));
  router.post("/beans/transfer", handle((b, req) => beans.transfer(getDb(), { beanId: b.beanId, from: b.from, to: b.to, grams: b.grams, note: b.note }, opts(b, req)), { owner: true }));
  router.post("/beans/green", handle((b, req) => beans.green(getDb(), { beanId: b.beanId, kind: b.kind, grams: b.grams, note: b.note, date: b.date }, opts(b, req)), { owner: true }));
  router.post("/beans/pack", handle((b, req) => beans.pack(getDb(), { beanId: b.beanId, sku: b.sku, bags: b.bags }, opts(b, req)), { owner: true }));
  // A report typed on the page, read the same way as from ChatGPT (preview only; the page then records it with its form).
  router.post("/beans/interpret", handle((b) => {
    const parsed = interpret(String(b.text || ""), { now: clock() });
    return parsed.status === "OK" && parsed.action === "roast" ? { ...parsed, figures: beans.roastFigures(parsed.plan.greenG, parsed.plan.roastedG) } : parsed;
  }));
}

module.exports = { beanOpsEnabled, factoryStatus, factoryReport, addRoutes, FACTORY_CHANNEL, FACTORY_MAX_AGE_DAYS };
