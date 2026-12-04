"use strict";

// 豆の在庫台帳（グラム）: 生豆・店舗用焙煎豆・オンライン販売用焙煎豆（未袋詰め）, 焙煎記録, 店舗使用記録 (2026-12-02).
//
// Records (Firestore, the payment server's own connection; nothing here is reachable from a browser without the staff
// sign-in or from Factory without its signature):
//   beanStock/{beanId}     { greenG: grams | null (not counted yet), storeG, onlineG, updatedAt }
//   roastLogs/{roastId}    one roast: date, bean, green and roasted weight, loss, allocation, note, revisions (訂正履歴)
//   beanLedger/{requestId} one entry per change: what moved (change), before and after, who, from where, why
//   beanOps/{requestId}    the request id of every change: sent again it answers the first result and changes nothing;
//                          reused for different content it is refused (REQUEST_ID_CONFLICT)
//   roastToOrder/{sku}     受注後焙煎 (2026-12-04): bags offered for sale before they are roasted. open = bags promised to
//                          customers or still offered that are not roasted yet; greenPerBagG = green beans set aside per bag.
//                          The bags themselves are the ordinary inventory/{sku}.ready (checkout, limits, holds and refunds
//                          unchanged); this record only says how many of them are still unroasted, so they are never
//                          shown or counted as roasted, and the green beans they need stay set aside (see greenReserved).
//   beanDupKeys/{sha}      the same roast (date, bean, green, roasted) or the same usage within 30 minutes is refused as a
//                          suspected double report (DUPLICATE_SUSPECTED), unless it is numbered (batch: 「2回目」, a
//                          legitimate second roast of the same weights that day) or the CEO confirms it on the admin page.
//                          A numbered report is refused once that many are recorded, so resending 「2回目」 never adds a third.
//
// The green-bean count (棚卸し) is the truth at its date: a roast dated before the count takes nothing off green (the
// count already reflects it), and a correction or void of a record made before a later count moves no green either.
// Until the first count, green is unknown (null) and never guessed.
//
// Every change is one Firestore transaction: the stock, the roast record, the ledger entry and the request id are written
// together or not at all, after every check. Nothing ever goes below zero. A green-bean count that was never taken
// (greenG null) is not guessed: a roast is then recorded and reported as GREEN_NOT_COUNTED, and the balance stays unknown
// until the CEO enters a count (棚卸し).
//
// Online stock: onlineG is roasted beans set aside for online sale, not yet in bags. Customers buy bags
// (inventory/{sku}, server/inventory.js); only 袋詰め (pack) moves grams into bags, and only from the CEO's admin page.
// Reservations by payment (held) and by 定期便 deliveries being prepared are never touched here.
// Store usage takes grams from storeG only: it can never reduce the online stock or the bags on sale.

const crypto = require("node:crypto");
const { CATALOG } = require("./catalog");
const { BEANS, BEAN_IDS, isBean, packable } = require("./bean-registry");

const STOCK = "beanStock";
const ROASTS = "roastLogs";
const LEDGER = "beanLedger";
const OPS = "beanOps";
const DUP_KEYS = "beanDupKeys";
const ADJUSTMENTS = "inventoryAdjustments"; // the existing audit of bag changes (server/inventory-adjustments.js)
const RTO = "roastToOrder";
// Green beans set aside per unroasted bag of 100 g: 125 g allows a roast loss of up to 20 % (the shop's roasts lose 14–18 %).
const DEFAULT_GREEN_PER_BAG_G = 125;
const GREEN_PER_BAG_RANGE = { min: 105, max: 160 };

const MAX_GRAMS = 30000;
const MIN_ROAST_GREEN_G = 50;
// A roast loses between 8 % and 30 % of its weight; outside that the report is taken as a mistake and refused.
const LOSS_RANGE = { min: 0.08, max: 0.30 };
const USAGE_KINDS = ["brew", "tasting", "waste"];
const POOLS = ["store", "online"];
const DUP_WINDOW_MS = 30 * 60 * 1000;
const RECEIVE_DUP_WINDOW_MS = 7 * 24 * 3600 * 1000;
const MAX_NOTE = 500;
const MAX_PACK_BAGS = 200;
const REQUEST_RE = /^[A-Za-z0-9_-]{12,100}$/;
const ROAST_ID_RE = /^roast_[a-f0-9]{24}$/;
const ACTOR_RE = /^(shop-staff:[a-f0-9]{6,64}|factory-chatgpt:[0-9a-f-]{36}|mcp-chatgpt:[a-f0-9]{8,32}|approved:[a-z0-9-]{3,60})$/;
const MAX_BATCH = 20;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

class BeanStockError extends Error {
  constructor(code, status = 400, detail = null) { super(code); this.code = code; this.status = status; this.detail = detail; }
}
const fail = (code, status = 400, detail = null) => { throw new BeanStockError(code, status, detail); };
const sha = (v) => crypto.createHash("sha256").update(String(v)).digest("hex");
const grams = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
const retryOnContention = (run) => require("./coffee-subscription-records").retryOnContention(run);

// Japan dates (the shop's day).
const jstDay = (ms) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10);
const addDays = (day, n) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
function validDate(day, now, maxAgeDays) {
  if (!DATE_RE.test(String(day || "")) || Number.isNaN(Date.parse(`${day}T00:00:00Z`)) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) fail("INVALID_DATE");
  if (day > jstDay(now)) fail("FUTURE_DATE");
  if (day < addDays(jstDay(now), -maxAgeDays)) fail("DATE_TOO_OLD");
  return day;
}
const validGrams = (v, code = "INVALID_GRAMS", min = 1) => (Number.isSafeInteger(v) && v >= min && v <= MAX_GRAMS ? v : fail(code));
const validNote = (v) => {
  if (v === undefined || v === null || v === "") return "";
  if (typeof v !== "string" || v.length > MAX_NOTE || [...v].some((c) => c.charCodeAt(0) < 32 && c !== "\n" && c !== "\t" && c !== "\r")) fail("INVALID_NOTE");
  return v.trim();
};
const validBean = (id) => (isBean(id) ? id : fail("UNKNOWN_BEAN", 400));
function context({ requestId, actor, channel }) {
  if (!REQUEST_RE.test(String(requestId || ""))) fail("INVALID_REQUEST_ID");
  if (!ACTOR_RE.test(String(actor || ""))) fail("FORBIDDEN", 403);
  if (!/^[a-z0-9-]{3,40}$/.test(String(channel || ""))) fail("FORBIDDEN", 403);
  return { requestId, actor, channel };
}

// Loss and yield of a roast, as stored and shown (percent, two decimals).
function roastFigures(greenG, roastedG) {
  const lossG = greenG - roastedG;
  return { lossG, lossRatePct: Math.round((lossG * 10000) / greenG) / 100, yieldPct: Math.round((roastedG * 10000) / greenG) / 100 };
}

// The checks of a roast that need no stored data (also used by the report parser for its answer).
function checkRoast({ greenG, roastedG, storeG, onlineG }) {
  validGrams(greenG, "INVALID_GREEN_WEIGHT", MIN_ROAST_GREEN_G);
  validGrams(roastedG, "INVALID_ROASTED_WEIGHT");
  if (roastedG >= greenG) fail("ROASTED_NOT_LESS_THAN_GREEN");
  const rate = (greenG - roastedG) / greenG;
  if (rate < LOSS_RANGE.min || rate > LOSS_RANGE.max) fail("LOSS_RATE_OUT_OF_RANGE", 400, roastFigures(greenG, roastedG));
  if (!Number.isSafeInteger(storeG) || storeG < 0 || !Number.isSafeInteger(onlineG) || onlineG < 0) fail("INVALID_ALLOCATION");
  if (storeG + onlineG !== roastedG) fail("ALLOCATION_MISMATCH", 400, { roastedG, storeG, onlineG });
}

const stockRef = (db, beanId) => db.collection(STOCK).doc(beanId);
const counts = (snap) => {
  const d = snap && snap.exists ? snap.data() || {} : {};
  return { greenG: Number.isSafeInteger(d.greenG) && d.greenG >= 0 ? d.greenG : null, storeG: grams(d.storeG), onlineG: grams(d.onlineG),
    greenCountDate: DATE_RE.test(String(d.greenCountDate || "")) ? d.greenCountDate : null, greenCountedAt: Number.isSafeInteger(d.greenCountedAt) ? d.greenCountedAt : null };
};

// Applies a change to counts; refuses anything that would go below zero. Green: null (not counted) stays null.
function applyChange(before, change) {
  const after = { ...before };
  for (const pool of ["storeG", "onlineG"]) {
    if (!change[pool]) continue;
    after[pool] = before[pool] + change[pool];
    if (after[pool] < 0) fail(pool === "storeG" ? "INSUFFICIENT_STORE_STOCK" : "INSUFFICIENT_ONLINE_STOCK", 409, { available: before[pool], needed: -change[pool] });
  }
  if (change.greenG && before.greenG !== null) {
    after.greenG = before.greenG + change.greenG;
    if (after.greenG < 0) fail("INSUFFICIENT_GREEN_STOCK", 409, { available: before.greenG, needed: -change.greenG });
  }
  return after;
}

// Green beans that must stay for the unroasted bags already offered (受注後焙煎): the roasted grams still owed to those bags
// (open × contentG), less the roasted online grams already on hand, at greenPerBagG per bag. Never negative.
function greenReserved(rtoRows, onlineG) {
  const rows = rtoRows.filter((r) => r.open > 0);
  if (!rows.length) return 0;
  const owedG = rows.reduce((n, r) => n + r.open * r.contentG, 0);
  const missingG = Math.max(0, owedG - onlineG);
  const perG = Math.max(...rows.map((r) => r.greenPerBagG / r.contentG));
  return Math.ceil(missingG * perG);
}
const rtoOf = (snap, sku, catalog = CATALOG) => {
  const d = snap && snap.exists ? snap.data() || {} : {};
  return { sku, open: grams(d.open), greenPerBagG: Number.isSafeInteger(d.greenPerBagG) ? d.greenPerBagG : DEFAULT_GREEN_PER_BAG_G,
    contentG: catalog[sku]?.contentG || 100 };
};
const rtoRef = (db, sku) => db.collection(RTO).doc(sku);

// One change, in one transaction. plan(tx, reads) returns { beanId, change, ledger, writes(tx), result }.
// reads: the request id record, the bean's stock and its 受注後焙煎 records (read first, as Firestore needs every read
// before any write). No change may leave the counted green beans below what the unroasted bags on offer need
// (GREEN_RESERVED_FOR_ORDERS); a count (棚卸し) is the truth and is recorded, with a warning, whatever it shows.
async function runOp(db, { op, ctx, digest, beanId, extraReads = async () => ({}), now, catalog = CATALOG }, plan) {
  const opRef = db.collection(OPS).doc(ctx.requestId);
  const rtoSkus = BEANS[beanId].packSkus;
  return retryOnContention(() => db.runTransaction(async (tx) => {
    const [previous, stock, ...rtoSnaps] = await Promise.all([tx.get(opRef), tx.get(stockRef(db, beanId)), ...rtoSkus.map((sku) => tx.get(rtoRef(db, sku)))]);
    if (previous.exists) {
      const p = previous.data() || {};
      if (p.op !== op || p.digest !== digest || p.actor !== ctx.actor) fail("REQUEST_ID_CONFLICT", 409);
      return { ...(p.result || {}), applied: false };
    }
    const extra = await extraReads(tx);
    const before = counts(stock);
    const rto = rtoSkus.map((sku, i) => rtoOf(rtoSnaps[i], sku, catalog));
    const planned = plan({ before, extra, rto });
    const after = { ...applyChange(before, planned.change), ...(planned.afterPatch || {}) };
    const rtoAfter = rto.map((r) => ({ ...r, ...(planned.rtoPatch?.[r.sku] || {}) }));
    const reservedBefore = greenReserved(rto, before.onlineG);
    const reserved = greenReserved(rtoAfter, after.onlineG);
    const warnings = [...(planned.warnings || [])];
    if (after.greenG !== null && after.greenG < reserved) {
      // Only a change that makes it worse is refused; a count records what is really there.
      const worse = after.greenG - reserved < (before.greenG === null ? 0 : before.greenG - reservedBefore);
      if (op === "green") warnings.push("GREEN_SHORT_FOR_ORDERS");
      else if (worse) fail("GREEN_RESERVED_FOR_ORDERS", 409, { greenG: after.greenG, reservedG: reserved });
    }
    const at = new Date(now);
    planned.writes?.(tx, at);
    for (const r of rtoAfter) {
      if (!planned.rtoPatch?.[r.sku]) continue;
      tx.set(rtoRef(db, r.sku), { sku: r.sku, beanId, open: r.open, greenPerBagG: r.greenPerBagG, updatedAt: at, updatedBy: ctx.actor }, { merge: true });
    }
    tx.set(stockRef(db, beanId), { ...after, updatedAt: at }, { merge: true });
    const result = { ...planned.result, beanId, stock: after, greenReservedG: reserved, applied: true, ...(warnings.length ? { warnings } : {}) };
    tx.create(db.collection(LEDGER).doc(ctx.requestId), { op, beanId, change: planned.change, before, after, actor: ctx.actor, channel: ctx.channel,
      requestId: ctx.requestId, refId: planned.refId || null, kind: planned.kind || null, date: planned.date || null, note: planned.note || "",
      ...(planned.ledger || {}), createdAt: at });
    tx.create(opRef, { op, digest, actor: ctx.actor, result, at });
    return result;
  }));
}

const digestOf = (o) => sha(JSON.stringify(o));
const dupId = (parts) => sha(parts.join("|"));
// A roast key lists every active roast with that date, bean and weights, each with its number (1 for the first): a
// numbered repeat 「N回目」 is refused once N is there, so a resend never records it twice whatever was reported before.
// Earlier shapes ({ roastIds } or { roastId, active }) are read with numbers in order.
const roastsOfKey = (snap) => {
  if (!snap?.exists) return [];
  const d = snap.data() || {};
  if (Array.isArray(d.entries)) return d.entries.filter((e) => e && typeof e.id === "string" && Number.isSafeInteger(e.batch));
  if (Array.isArray(d.roastIds)) return d.roastIds.map((id, i) => ({ id, batch: i + 1 }));
  return d.active && d.roastId ? [{ id: d.roastId, batch: 1 }] : [];
};
const dupRef = (db, parts) => db.collection(DUP_KEYS).doc(dupId(parts));
const validBatch = (v) => (v === undefined || v === null ? null : Number.isSafeInteger(v) && v >= 1 && v <= MAX_BATCH ? v : fail("INVALID_BATCH"));
// Whether one more record with the same content may go in, and its number: numbered (batch N) only if no record has N yet;
// unnumbered only as the first (number 1), unless the CEO confirmed it on the admin page (then the next free number).
function allowRepeat(entries, batch, confirmDuplicate, detail) {
  const used = entries.map((e) => e.batch);
  if (batch !== null) {
    if (used.includes(batch)) fail("DUPLICATE_SUSPECTED", 409, { ...detail, recorded: entries.length, batch });
    return batch;
  }
  if (entries.length > 0 && !confirmDuplicate) fail("DUPLICATE_SUSPECTED", 409, { ...detail, recorded: entries.length, hint: "BATCH_NUMBER" });
  let n = 1;
  while (used.includes(n)) n += 1;
  return n;
}

// ---- 焙煎記録 ----------------------------------------------------------------------------------------------------
// maxAgeDays: how far back a date may be (Factory reports: 14 days; the admin page: a year).
async function recordRoast(db, input, { requestId, actor, channel, now = Date.now(), maxAgeDays = 366, confirmDuplicate = false } = {}) {
  const ctx = context({ requestId, actor, channel });
  const beanId = validBean(input.beanId);
  const date = validDate(input.date, now, maxAgeDays);
  const { greenG, roastedG, storeG, onlineG } = input;
  checkRoast({ greenG, roastedG, storeG, onlineG });
  const note = validNote(input.note);
  const sourceText = input.sourceText ? validNote(input.sourceText) : "";
  const batch = validBatch(input.batch);
  const roastId = `roast_${sha(`roast|${ctx.requestId}`).slice(0, 24)}`;
  const roastRef = db.collection(ROASTS).doc(roastId);
  const keyRef = dupRef(db, ["roast", date, beanId, greenG, roastedG]);
  const digest = digestOf({ beanId, date, greenG, roastedG, storeG, onlineG, note, batch });
  return runOp(db, { op: "roast", ctx, digest, beanId, now, extraReads: async (tx) => ({ key: await tx.get(keyRef) }) }, ({ before, extra }) => {
    const existing = roastsOfKey(extra.key);
    const number = allowRepeat(existing, batch, confirmDuplicate, { roastId: existing[0]?.id || null });
    const figures = roastFigures(greenG, roastedG);
    // Green is taken off only when counted, and only for a roast on or after the count's date (the count already holds
    // the roasts before it). Never a guess: otherwise the roast is recorded and green stays as it is.
    const beforeCount = before.greenG !== null && before.greenCountDate !== null && date < before.greenCountDate;
    const greenTracked = before.greenG !== null && !beforeCount;
    const warnings = before.greenG === null ? ["GREEN_NOT_COUNTED"] : beforeCount ? ["ROAST_BEFORE_COUNT"]
      // On the count's own day it is taken off (record the day's roasts before weighing): said, so a mistake is seen.
      : date === before.greenCountDate ? ["SAME_DAY_AS_COUNT"] : [];
    return {
      change: { greenG: greenTracked ? -greenG : 0, storeG, onlineG }, refId: roastId, kind: "roast", date, note,
      ledger: { greenTracked, ...(batch ? { batch } : {}), ...(sourceText ? { sourceText } : {}) }, warnings,
      writes: (tx, at) => {
        tx.create(roastRef, { roastId, beanId, beanName: BEANS[beanId].name, date, greenG, roastedG, ...figures, storeG, onlineG, note,
          ...(sourceText ? { sourceText } : {}), ...(batch ? { batch } : {}), status: "active", greenTracked, revisions: [],
          createdAt: at, createdBy: ctx.actor, channel: ctx.channel, requestId: ctx.requestId });
        tx.set(keyRef, { entries: [...existing, { id: roastId, batch: number }], at });
      },
      result: { roastId, date, greenG, roastedG, ...figures, storeG, onlineG },
    };
  });
}

// 訂正: new values for a roast (or void: everything given back). The difference moves in the same transaction; a
// correction that would make any stock negative is refused. Every revision is kept on the roast (before, after, who, why).
async function correctRoast(db, input, { requestId, actor, channel, now = Date.now(), maxAgeDays = 366 } = {}) {
  const ctx = context({ requestId, actor, channel });
  if (!ROAST_ID_RE.test(String(input.roastId || ""))) fail("UNKNOWN_ROAST", 404);
  const reason = validNote(input.reason);
  if (!reason) fail("REASON_REQUIRED");
  const voiding = input.void === true;
  const roastRef = db.collection(ROASTS).doc(input.roastId);
  const first = await roastRef.get();
  if (!first.exists) fail("UNKNOWN_ROAST", 404);
  const beanId = first.data().beanId;
  const next = voiding ? null : { date: validDate(input.date, now, maxAgeDays), greenG: input.greenG, roastedG: input.roastedG, storeG: input.storeG, onlineG: input.onlineG,
    note: validNote(input.note) };
  if (next) checkRoast(next);
  const digest = digestOf({ roastId: input.roastId, voiding, next, reason });
  const newKeyId = next ? dupId(["roast", next.date, beanId, next.greenG, next.roastedG]) : null;
  const newKeyRef = next ? db.collection(DUP_KEYS).doc(newKeyId) : null;
  return runOp(db, { op: "roast_correct", ctx, digest, beanId, now,
    extraReads: async (tx) => {
      const roast = await tx.get(roastRef);
      const r = roast.data() || {};
      const oldKeyId = dupId(["roast", r.date, beanId, r.greenG, r.roastedG]);
      const oldKeyRef = db.collection(DUP_KEYS).doc(oldKeyId);
      const [oldKey, newKey] = await Promise.all([tx.get(oldKeyRef), newKeyRef && newKeyId !== oldKeyId ? tx.get(newKeyRef) : null]);
      return { roast, oldKeyId, oldKeyRef, oldKey, newKey };
    } }, ({ before, extra }) => {
    const r = extra.roast.data() || {};
    if (r.status !== "active") fail("ROAST_VOIDED", 409);
    if (r.beanId !== beanId) fail("UNKNOWN_ROAST", 404);
    const was = { date: r.date, greenG: r.greenG, roastedG: r.roastedG, storeG: r.storeG, onlineG: r.onlineG, note: r.note || "" };
    const now_ = next || { ...was, greenG: 0, roastedG: 0, storeG: 0, onlineG: 0 };
    const sameKey = Boolean(next) && extra.oldKeyId === newKeyId;
    const newRoasts = roastsOfKey(extra.newKey);
    if (next && !sameKey && newRoasts.length) fail("DUPLICATE_SUSPECTED", 409, { roastId: newRoasts[0].id });
    // A roast recorded before the green beans were counted never took grams off them: its correction moves none either.
    // A later count (棚卸し) is the truth for green: a record made before it moves no green when corrected or voided.
    // Whether green is taken off is decided again from the corrected date and the current count, the same rule as a new
    // roast: before the correction, only a deduction made after the latest count still counts (a later count is the truth);
    // after it, a counted bean is deducted when the roast is dated after the count's day, or on that day if the roast was
    // recorded after the count. The difference moves in this transaction.
    const basisMs = toMs(r.greenBasisAt) ?? toMs(r.createdAt);
    const countedSince = before.greenCountedAt !== null && before.greenCountedAt > basisMs;
    const prevDeducted = r.greenTracked !== false && !countedSince;
    const countDate = before.greenCountDate;
    const nextDeducted = Boolean(next) && before.greenG !== null
      && (countDate === null || next.date > countDate || (next.date === countDate && !countedSince));
    const change = { greenG: (prevDeducted ? was.greenG : 0) - (nextDeducted ? now_.greenG : 0), storeG: now_.storeG - was.storeG, onlineG: now_.onlineG - was.onlineG };
    return {
      change, refId: input.roastId, kind: voiding ? "roast_void" : "roast_correct", date: now_.date, note: reason,
      ledger: { was, now: next },
      writes: (tx, at) => {
        const revision = { at, by: ctx.actor, channel: ctx.channel, requestId: ctx.requestId, reason, before: was, after: next };
        const update = voiding ? { status: "voided", voidedAt: at } : { ...next, ...roastFigures(next.greenG, next.roastedG), greenTracked: nextDeducted, greenBasisAt: at };
        tx.update(roastRef, { ...update, revisions: [...(r.revisions || []), revision], updatedAt: at });
        if (voiding || !sameKey) tx.set(extra.oldKeyRef, { entries: roastsOfKey(extra.oldKey).filter((e) => e.id !== input.roastId), at });
        if (next && !sameKey) tx.set(newKeyRef, { entries: [{ id: input.roastId, batch: 1 }], at });
      },
      result: { roastId: input.roastId, status: voiding ? "voided" : "active", ...(next ? { ...next, ...roastFigures(next.greenG, next.roastedG) } : {}) },
    };
  });
}

// ---- 店舗使用・試飲・廃棄 ----------------------------------------------------------------------------------------
// pool "store" (default). "online" only for waste, and only from the admin page (allowOnline): a report never touches
// the online stock.
async function recordUsage(db, input, { requestId, actor, channel, now = Date.now(), maxAgeDays = 366, allowOnline = false, confirmDuplicate = false } = {}) {
  const ctx = context({ requestId, actor, channel });
  const beanId = validBean(input.beanId);
  const date = validDate(input.date, now, maxAgeDays);
  if (!USAGE_KINDS.includes(input.kind)) fail("INVALID_USAGE_KIND");
  const pool = input.pool === undefined ? "store" : input.pool;
  if (!POOLS.includes(pool)) fail("INVALID_POOL");
  if (pool === "online" && (!allowOnline || input.kind !== "waste")) fail("ONLINE_POOL_NOT_ALLOWED", 403);
  const g = validGrams(input.grams);
  const note = validNote(input.note);
  const sourceText = input.sourceText ? validNote(input.sourceText) : "";
  const batch = validBatch(input.batch);
  const keyRef = dupRef(db, ["usage", date, beanId, input.kind, pool, g]);
  const digest = digestOf({ beanId, date, kind: input.kind, pool, g, note, batch });
  return runOp(db, { op: "usage", ctx, digest, beanId, now, extraReads: async (tx) => ({ key: await tx.get(keyRef) }) }, ({ extra }) => {
    // The same usage within 30 minutes: the times kept on the key (the earlier shape kept only the last one).
    const d = extra.key.exists ? extra.key.data() || {} : {};
    const recent = (Array.isArray(d.recent) ? d.recent : Array.isArray(d.times) ? d.times.map((t, i) => ({ t, batch: i + 1 })) : d.at ? [{ t: toMs(d.at), batch: 1 }] : [])
      .filter((e) => e && Number.isFinite(e.t) && Number.isSafeInteger(e.batch) && now - e.t < DUP_WINDOW_MS);
    const number = allowRepeat(recent, batch, confirmDuplicate, {});
    return {
      change: pool === "store" ? { storeG: -g } : { onlineG: -g }, kind: input.kind, date, note,
      ledger: { pool, grams: g, ...(batch ? { batch } : {}), ...(sourceText ? { sourceText } : {}) },
      writes: (tx, at) => tx.set(keyRef, { recent: [...recent, { t: now, batch: number }].slice(-MAX_BATCH), at }),
      result: { date, kind: input.kind, pool, grams: g },
    };
  });
}

// ---- 在庫移動（店舗用 ⇄ オンライン販売用） --------------------------------------------------------------------------
async function transfer(db, input, { requestId, actor, channel, now = Date.now() } = {}) {
  const ctx = context({ requestId, actor, channel });
  const beanId = validBean(input.beanId);
  if (!POOLS.includes(input.from) || !POOLS.includes(input.to) || input.from === input.to) fail("INVALID_POOL");
  const g = validGrams(input.grams);
  const note = validNote(input.note);
  const digest = digestOf({ beanId, from: input.from, to: input.to, g, note });
  return runOp(db, { op: "transfer", ctx, digest, beanId, now }, () => ({
    change: input.from === "store" ? { storeG: -g, onlineG: g } : { storeG: g, onlineG: -g }, kind: "transfer", note, date: jstDay(now),
    ledger: { from: input.from, to: input.to, grams: g },
    result: { from: input.from, to: input.to, grams: g },
  }));
}

// ---- 生豆：入荷・棚卸し ---------------------------------------------------------------------------------------------
// receive: adds to a counted balance (a bean never counted must be counted first: its true balance is unknown).
// count: sets the balance to what was weighed; the difference is recorded.
// count: today's weight (record today's roasts first). Roasts dated before today take nothing off green afterwards.
async function green(db, input, { requestId, actor, channel, now = Date.now(), confirmDuplicate = false } = {}) {
  const ctx = context({ requestId, actor, channel });
  const beanId = validBean(input.beanId);
  if (!["receive", "count"].includes(input.kind)) fail("INVALID_GREEN_KIND");
  const g = validGrams(input.grams, "INVALID_GRAMS", input.kind === "count" ? 0 : 1);
  const note = validNote(input.note);
  // A count is today's weight: a back-dated count would undo roasts already taken off since that day.
  if (input.kind === "count" && input.date !== undefined && input.date !== "" && input.date !== jstDay(now)) fail("COUNT_DATE_TODAY_ONLY");
  const countDate = input.kind === "count" ? jstDay(now) : null;
  const digest = digestOf({ beanId, kind: input.kind, g, note, countDate });
  // The same arrival (bean, weight) entered twice within 7 days is taken as a double entry unless the CEO confirms it.
  const keyRef = input.kind === "receive" ? dupRef(db, ["green_receive", beanId, g]) : null;
  return runOp(db, { op: "green", ctx, digest, beanId, now, extraReads: async (tx) => ({ key: keyRef ? await tx.get(keyRef) : null }) }, ({ before, extra }) => {
    if (input.kind === "receive" && before.greenG === null) fail("GREEN_COUNT_FIRST", 409);
    const recent = extra.key?.exists ? (extra.key.data()?.times || []).filter((t) => Number.isFinite(t) && now - t < RECEIVE_DUP_WINDOW_MS) : [];
    if (keyRef && recent.length && !confirmDuplicate) fail("DUPLICATE_SUSPECTED", 409, { recorded: recent.length });
    return {
      writes: keyRef ? (tx, at) => tx.set(keyRef, { times: [...recent, now].slice(-MAX_BATCH), at }) : undefined,
      // A count sets the balance (a bean never counted starts here): afterPatch, the change records the difference.
      change: input.kind === "receive" ? { greenG: g } : { greenG: before.greenG === null ? 0 : g - before.greenG },
      kind: `green_${input.kind}`, note, date: jstDay(now), ledger: { grams: g },
      afterPatch: input.kind === "count" ? { greenG: g, greenCountDate: countDate, greenCountedAt: now } : null,
      result: { kind: input.kind, grams: g, ...(countDate ? { countDate } : {}) },
    };
  });
}

// ---- 袋詰め（オンライン販売用の g → 販売できる袋） --------------------------------------------------------------------
// The CEO's admin page only. onlineG − bags × 100 g, inventory/{sku}.ready + bags, audited in inventoryAdjustments as
// every other stock_in. held and sold are never touched; a broken stock record is refused.
async function pack(db, input, { requestId, actor, channel, now = Date.now(), catalog = CATALOG } = {}) {
  const ctx = context({ requestId, actor, channel });
  const beanId = validBean(input.beanId);
  const target = packable(beanId, input.sku, catalog) || fail("NOT_PACKABLE", 400);
  const bags = input.bags;
  if (!Number.isSafeInteger(bags) || bags < 1 || bags > MAX_PACK_BAGS) fail("INVALID_BAGS");
  const g = bags * target.contentG;
  const invRef = db.collection("inventory").doc(target.sku);
  const adjRef = db.collection(ADJUSTMENTS).doc(ctx.requestId);
  const digest = digestOf({ beanId, sku: target.sku, bags });
  return runOp(db, { op: "pack", ctx, digest, beanId, now, extraReads: async (tx) => ({ inv: await tx.get(invRef), adj: await tx.get(adjRef) }) }, ({ extra }) => {
    if (extra.adj.exists) fail("REQUEST_ID_CONFLICT", 409);
    const controlled = Boolean(catalog[target.sku].saleControl);
    if (!extra.inv.exists && !controlled) fail("NO_STOCK_RECORD", 409);
    const d = extra.inv.exists ? extra.inv.data() || {} : { ready: 0, held: 0, sold: 0 };
    if (![d.ready, d.held, d.sold].every((n) => Number.isSafeInteger(n) && n >= 0) || d.held > d.ready) fail("INVALID_INVENTORY_STATE", 409);
    const before = { ready: d.ready, held: d.held, sold: d.sold };
    const after = { ...before, ready: before.ready + bags };
    return {
      change: { onlineG: -g }, kind: "pack", date: jstDay(now), ledger: { sku: target.sku, bags, grams: g, bagsBefore: before, bagsAfter: after },
      writes: (tx, at) => {
        if (extra.inv.exists) tx.update(invRef, { ready: after.ready });
        else tx.create(invRef, { ...after, createdAt: at, createdBy: "bean-stock:pack" });
        tx.create(adjRef, { sku: target.sku, action: "stock_in", quantity: bags, actor: ctx.actor, requestId: ctx.requestId, before, after,
          remaining: after.ready - after.held, channel: "shop-admin-pack", beanId, grams: g, createdAt: at });
      },
      result: { sku: target.sku, bags, grams: g, remainingBags: after.ready - after.held },
    };
  });
}

// ---- 受注後焙煎（未焙煎の袋を販売し、ご注文後に焙煎） ---------------------------------------------------------------------
// The CEO offers bags of a bean that is not roasted yet. They are sold like any bag (inventory/{sku}.ready: checkout,
// purchase limits, holds, refunds and 定期便 unchanged), while roastToOrder/{sku}.open counts them as unroasted, so nothing
// ever calls them roasted, and green beans for them stay set aside: no roast for the shop, transfer or pack may use those
// (GREEN_RESERVED_FOR_ORDERS). The green count must be known (棚卸し) and must cover every unroasted bag at greenPerBagG.
// The customer is told on the store page that the beans are roasted after the order and shipped within 3 working days
// (the shop's promise for every order, docs/order-shipping.md).
async function offerRoastToOrder(db, input, { requestId, actor, channel, now = Date.now(), catalog = CATALOG } = {}) {
  const ctx = context({ requestId, actor, channel });
  const beanId = validBean(input.beanId);
  const target = packable(beanId, input.sku, catalog) || fail("NOT_PACKABLE", 400);
  const bags = input.bags;
  if (!Number.isSafeInteger(bags) || bags < 1 || bags > MAX_PACK_BAGS) fail("INVALID_BAGS");
  const perBag = input.greenPerBagG === undefined || input.greenPerBagG === null ? DEFAULT_GREEN_PER_BAG_G : input.greenPerBagG;
  if (!Number.isSafeInteger(perBag) || perBag < GREEN_PER_BAG_RANGE.min || perBag > GREEN_PER_BAG_RANGE.max) fail("INVALID_GREEN_PER_BAG");
  const invRef = db.collection("inventory").doc(target.sku);
  const adjRef = db.collection(ADJUSTMENTS).doc(ctx.requestId);
  const digest = digestOf({ beanId, sku: target.sku, bags, perBag });
  return runOp(db, { op: "rto_offer", ctx, digest, beanId, now, catalog, extraReads: async (tx) => ({ inv: await tx.get(invRef), adj: await tx.get(adjRef) }) }, ({ before, extra, rto }) => {
    if (extra.adj.exists) fail("REQUEST_ID_CONFLICT", 409);
    if (before.greenG === null) fail("GREEN_COUNT_FIRST", 409);
    const current = rto.find((r) => r.sku === target.sku);
    // One setting per product while bags are open (the reservation would otherwise change under orders already taken).
    if (current.open > 0 && current.greenPerBagG !== perBag) fail("GREEN_PER_BAG_LOCKED", 409, { greenPerBagG: current.greenPerBagG });
    const reserved = greenReserved(rto.map((r) => (r.sku === target.sku ? { ...r, open: r.open + bags, greenPerBagG: perBag } : r)), before.onlineG);
    if (before.greenG < reserved) fail("INSUFFICIENT_GREEN_STOCK", 409, { available: before.greenG, needed: reserved, maxBags: Math.floor(before.greenG / perBag) - current.open });
    const controlled = Boolean(catalog[target.sku].saleControl);
    if (!extra.inv.exists && !controlled) fail("NO_STOCK_RECORD", 409);
    const d = extra.inv.exists ? extra.inv.data() || {} : { ready: 0, held: 0, sold: 0 };
    if (![d.ready, d.held, d.sold].every((n) => Number.isSafeInteger(n) && n >= 0) || d.held > d.ready) fail("INVALID_INVENTORY_STATE", 409);
    const bagsBefore = { ready: d.ready, held: d.held, sold: d.sold };
    const bagsAfter = { ...bagsBefore, ready: bagsBefore.ready + bags };
    return {
      change: {}, kind: "rto_offer", date: jstDay(now), rtoPatch: { [target.sku]: { open: current.open + bags, greenPerBagG: perBag } },
      ledger: { sku: target.sku, bags, greenPerBagG: perBag, bagsBefore, bagsAfter, rtoOpenBefore: current.open, rtoOpenAfter: current.open + bags },
      writes: (tx, at) => {
        if (extra.inv.exists) tx.update(invRef, { ready: bagsAfter.ready });
        else tx.create(invRef, { ...bagsAfter, createdAt: at, createdBy: "bean-stock:roast-to-order" });
        tx.create(adjRef, { sku: target.sku, action: "stock_in", quantity: bags, actor: ctx.actor, requestId: ctx.requestId, before: bagsBefore, after: bagsAfter,
          remaining: bagsAfter.ready - bagsAfter.held, channel: "shop-admin-roast-to-order", roastToOrder: true, beanId, createdAt: at });
      },
      result: { sku: target.sku, bags, greenPerBagG: perBag, unroastedBags: current.open + bags, remainingBags: bagsAfter.ready - bagsAfter.held },
    };
  });
}

// 注文分の袋詰め: bags roasted (onlineG) and packed for orders already taken or still offered. The bags on sale do not
// change (they were already counted when offered); onlineG − bags × 100 g and the unroasted count − bags.
async function packRoastToOrder(db, input, { requestId, actor, channel, now = Date.now(), catalog = CATALOG } = {}) {
  const ctx = context({ requestId, actor, channel });
  const beanId = validBean(input.beanId);
  const target = packable(beanId, input.sku, catalog) || fail("NOT_PACKABLE", 400);
  const bags = input.bags;
  if (!Number.isSafeInteger(bags) || bags < 1 || bags > MAX_PACK_BAGS) fail("INVALID_BAGS");
  const g = bags * target.contentG;
  const digest = digestOf({ beanId, sku: target.sku, bags });
  return runOp(db, { op: "rto_pack", ctx, digest, beanId, now, catalog }, ({ rto }) => {
    const current = rto.find((r) => r.sku === target.sku);
    if (current.open < bags) fail("MORE_THAN_UNROASTED", 409, { unroastedBags: current.open });
    return {
      change: { onlineG: -g }, kind: "rto_pack", date: jstDay(now), rtoPatch: { [target.sku]: { open: current.open - bags } },
      ledger: { sku: target.sku, bags, grams: g, rtoOpenBefore: current.open, rtoOpenAfter: current.open - bags },
      result: { sku: target.sku, bags, grams: g, unroastedBags: current.open - bags },
    };
  });
}

// 受注後焙煎の枠を減らす: unsold unroasted bags taken off sale (ready − bags, never below what checkouts and 定期便 hold).
async function withdrawRoastToOrder(db, input, { requestId, actor, channel, now = Date.now(), catalog = CATALOG } = {}) {
  const ctx = context({ requestId, actor, channel });
  const beanId = validBean(input.beanId);
  const target = packable(beanId, input.sku, catalog) || fail("NOT_PACKABLE", 400);
  const bags = input.bags;
  if (!Number.isSafeInteger(bags) || bags < 1 || bags > MAX_PACK_BAGS) fail("INVALID_BAGS");
  const invRef = db.collection("inventory").doc(target.sku);
  const adjRef = db.collection(ADJUSTMENTS).doc(ctx.requestId);
  const digest = digestOf({ beanId, sku: target.sku, bags, withdraw: true });
  return runOp(db, { op: "rto_withdraw", ctx, digest, beanId, now, catalog, extraReads: async (tx) => ({ inv: await tx.get(invRef), adj: await tx.get(adjRef) }) }, ({ extra, rto }) => {
    if (extra.adj.exists) fail("REQUEST_ID_CONFLICT", 409);
    const current = rto.find((r) => r.sku === target.sku);
    if (!extra.inv.exists) fail("NO_STOCK_RECORD", 409);
    const d = extra.inv.data() || {};
    if (![d.ready, d.held, d.sold].every((n) => Number.isSafeInteger(n) && n >= 0) || d.held > d.ready) fail("INVALID_INVENTORY_STATE", 409);
    const free = d.ready - d.held;
    if (current.open < bags || free < bags) fail("MORE_THAN_UNSOLD", 409, { unroastedBags: current.open, freeBags: free });
    const bagsBefore = { ready: d.ready, held: d.held, sold: d.sold };
    const bagsAfter = { ...bagsBefore, ready: d.ready - bags };
    return {
      change: {}, kind: "rto_withdraw", date: jstDay(now), rtoPatch: { [target.sku]: { open: current.open - bags } },
      ledger: { sku: target.sku, bags, bagsBefore, bagsAfter, rtoOpenBefore: current.open, rtoOpenAfter: current.open - bags },
      writes: (tx, at) => {
        tx.update(invRef, { ready: bagsAfter.ready });
        tx.create(adjRef, { sku: target.sku, action: "stock_out", quantity: bags, actor: ctx.actor, requestId: ctx.requestId, before: bagsBefore, after: bagsAfter,
          remaining: bagsAfter.ready - bagsAfter.held, channel: "shop-admin-roast-to-order", roastToOrder: true, beanId, createdAt: at });
      },
      result: { sku: target.sku, bags, unroastedBags: current.open - bags, remainingBags: bagsAfter.ready - bagsAfter.held },
    };
  });
}

// The unroasted bags of every product (受注後焙煎), for the store page, the admin page and Factory.
async function roastToOrder(db, { skus = null, catalog = CATALOG } = {}) {
  const all = BEAN_IDS.flatMap((id) => BEANS[id].packSkus.map((sku) => ({ sku, beanId: id })));
  const list = skus ? all.filter((r) => skus.includes(r.sku)) : all;
  const snaps = await Promise.all(list.map((r) => rtoRef(db, r.sku).get()));
  return Object.fromEntries(list.map((r, i) => [r.sku, { beanId: r.beanId, ...rtoOf(snaps[i], r.sku, catalog) }]));
}

// ---- 照会 ------------------------------------------------------------------------------------------------------
async function beansOverview(db, { catalog = CATALOG } = {}) {
  const snaps = await Promise.all(BEAN_IDS.map((id) => stockRef(db, id).get()));
  const rto = await roastToOrder(db, { catalog });
  return BEAN_IDS.map((id, i) => {
    const c = counts(snaps[i]);
    const rows = BEANS[id].packSkus.map((sku) => rto[sku]).filter(Boolean);
    return { beanId: id, name: BEANS[id].name, skus: BEANS[id].skus, packSkus: BEANS[id].packSkus.filter((sku) => packable(id, sku, catalog)), ...c,
      unroastedBags: Object.fromEntries(rows.filter((r) => r.open > 0).map((r) => [r.sku, r.open])), greenReservedG: greenReserved(rows, c.onlineG),
      greenPerBagG: Object.fromEntries(rows.map((r) => [r.sku, r.greenPerBagG])) };
  });
}

const toMs = (v) => (v?.toMillis ? v.toMillis() : v instanceof Date ? v.getTime() : typeof v === "number" ? v : null);
const plain = (row) => JSON.parse(JSON.stringify(row, (_k, v) => (v && typeof v.toMillis === "function" ? v.toMillis() : v)));

// Newest first (one ordered field: no composite index). beanId filters after reading.
async function ledger(db, { limit = 100, beanId = null } = {}) {
  const n = Math.min(Math.max(Number.isSafeInteger(limit) ? limit : 100, 1), 300);
  if (beanId !== null && !isBean(beanId)) fail("UNKNOWN_BEAN");
  const docs = (await db.collection(LEDGER).orderBy("createdAt", "desc").limit(beanId ? 300 : n).get()).docs;
  return docs.map((d) => ({ id: d.id, ...plain(d.data()), createdAt: toMs(d.data().createdAt) }))
    .filter((e) => !beanId || e.beanId === beanId).slice(0, n)
    // Factory and the page never need who exactly beyond the channel and actor kind.
    .map(({ sourceText, ...e }) => ({ ...e, ...(sourceText ? { sourceText } : {}) }));
}

async function roasts(db, { limit = 50 } = {}) {
  const n = Math.min(Math.max(Number.isSafeInteger(limit) ? limit : 50, 1), 200);
  const docs = (await db.collection(ROASTS).orderBy("createdAt", "desc").limit(n).get()).docs;
  return docs.map((d) => ({ ...plain(d.data()), createdAt: toMs(d.data().createdAt) }));
}

module.exports = {
  STOCK, ROASTS, LEDGER, OPS, DUP_KEYS, MAX_BATCH, LOSS_RANGE, USAGE_KINDS, POOLS, MAX_GRAMS, DUP_WINDOW_MS, BeanStockError, jstDay, addDays, roastFigures, checkRoast,
  recordRoast, correctRoast, recordUsage, transfer, green, pack, beansOverview, ledger, roasts,
  RTO, DEFAULT_GREEN_PER_BAG_G, GREEN_PER_BAG_RANGE, greenReserved, offerRoastToOrder, packRoastToOrder, withdrawRoastToOrder, roastToOrder,
};
