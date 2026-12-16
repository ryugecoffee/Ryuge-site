"use strict";

// Moving bags between a coffee and its 「今、飲んでほしい珈琲」 featured product (server/featured.js), CEO, 2026-11-22.
// The two are the same physical beans with separate stock records, so bags are MOVED, never registered twice:
//   into the slot:  inventory/{featured product} -> inventory/{featured SKU}  (only for the coffee featured now)
//   back:           inventory/enma-featured-X    -> inventory/enma-X           (any featured SKU, now or earlier)
// Only free bags move (ready - held: never a bag held by a checkout in progress), and both records change in one
// Firestore transaction, so the total never changes. Same flow as server/initial-stock.js: preview (shows the current
// records and a plan hash) -> the CEO approves that preview -> apply with the same hash, refused if anything changed in
// between. Each apply leaves one audit record (inventoryTransfers/{plan hash}); a repeat changes nothing.
const crypto = require("node:crypto");
const { BASE_CATALOG, FEATURED } = require("./catalog");
const { sourceOfFeaturedSku, featuredSkuOf } = require("./featured");

const MAX_QUANTITY = 1000;
const LOG_COLLECTION = "inventoryTransfers";
const SKU_RE = /^[a-z0-9-]{1,90}$/;

class TransferError extends Error {}
const fail = (code) => { throw new TransferError(code); };

// { from, to, quantity } -> the same, if it is one of the two allowed moves.
function validTransfer(raw, { base = BASE_CATALOG, featured = FEATURED } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("INVALID_TRANSFER");
  const { from, to, quantity } = raw;
  if (!SKU_RE.test(String(from || "")) || !SKU_RE.test(String(to || "")) || from === to) fail("INVALID_TRANSFER");
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) fail("INVALID_QUANTITY");
  const intoSlot = from === featured.product && to === featured.sku;
  const source = sourceOfFeaturedSku(from);
  const back = source !== null && to === source && base[source]?.managedStock === true;
  if (!intoSlot && !back) fail("TRANSFER_NOT_ALLOWED");
  return { from, to, quantity };
}

const stockRef = (db, sku) => db.collection("inventory").doc(sku);
const stockOf = (snapshot) => {
  if (!snapshot.exists) return null;
  const { ready, held, sold } = snapshot.data() || {};
  return { ready: ready ?? null, held: held ?? null, sold: sold ?? null };
};
const counted = (s) => s && [s.ready, s.held, s.sold].every((n) => Number.isSafeInteger(n) && n >= 0) && s.held <= s.ready;

function planHash(projectId, plan, current) {
  return crypto.createHash("sha256").update(JSON.stringify({ kind: "featured-transfer", projectId, plan, current })).digest("hex");
}

// What the move would do, from the two records as they are now.
function outcome(plan, current) {
  const { from, to } = current;
  if (!counted(from)) fail("UNKNOWN_OR_INVALID_SOURCE");
  if (to !== null && !counted(to)) fail("INVALID_TARGET");
  const free = from.ready - from.held;
  if (plan.quantity > free) fail("NOT_ENOUGH_FREE_STOCK");
  return {
    from: { ...from, ready: from.ready - plan.quantity },
    to: to ? { ...to, ready: to.ready + plan.quantity } : { ready: plan.quantity, held: 0, sold: 0 },
  };
}

async function previewFeaturedTransfer(db, raw, { projectId, base, featured } = {}) {
  const plan = validTransfer(raw, { base, featured });
  const [fromSnap, toSnap] = await Promise.all([stockRef(db, plan.from).get(), stockRef(db, plan.to).get()]);
  const current = { from: stockOf(fromSnap), to: stockOf(toSnap) };
  const after = outcome(plan, current);
  return { projectId, plan, current, after, planHash: planHash(projectId, plan, current) };
}

async function applyFeaturedTransfer(db, raw, { projectId, expectedProjectId, planHash: approvedHash, approval, base, featured } = {}) {
  const plan = validTransfer(raw, { base, featured });
  if (!expectedProjectId || expectedProjectId !== projectId) fail("PROJECT_MISMATCH");
  if (!/^[a-f0-9]{64}$/.test(String(approvedHash || ""))) fail("PLAN_HASH_REQUIRED");
  const note = String(approval || "").trim();
  if (note.length < 4 || note.length > 500) fail("APPROVAL_REQUIRED");
  const logRef = db.collection(LOG_COLLECTION).doc(approvedHash);
  const { retryOnContention } = require("./coffee-subscription-records");
  return retryOnContention(() => db.runTransaction(async (tx) => {
    const log = await tx.get(logRef);
    if (log.exists) return { applied: false, reason: "ALREADY_APPLIED", plan: log.data().plan, after: log.data().after };
    const [fromSnap, toSnap] = await Promise.all([tx.get(stockRef(db, plan.from)), tx.get(stockRef(db, plan.to))]);
    const current = { from: stockOf(fromSnap), to: stockOf(toSnap) };
    if (planHash(projectId, plan, current) !== approvedHash) fail("PLAN_CHANGED");
    const after = outcome(plan, current);
    const at = new Date();
    tx.update(stockRef(db, plan.from), { ready: after.from.ready });
    if (current.to) tx.update(stockRef(db, plan.to), { ready: after.to.ready });
    else tx.create(stockRef(db, plan.to), { ...after.to, createdAt: at, createdBy: "featured-transfer" });
    tx.create(logRef, { projectId, plan, before: current, after, approval: note, appliedAt: at });
    return { applied: true, plan, after };
  }));
}

// ---- Transfers the CEO approved in a pull request, applied once by the server itself --------------------------------
// So the first stock of a newly featured coffee needs no admin token: the exact move (which coffee, at most how many
// bags) is written here, reviewed in the PR, and the CEO's merge is its approval. After the deploy the payment server
// applies it once (audit record inventoryTransfers/approved-{id}; a restart or a second instance changes nothing).
// - Only while the entry is still the featured setting (an old entry never runs after the coffee changes).
// - Only free bags (ready - held), never more than maxQuantity; bags held by checkouts in progress stay put.
// - Only the first stock of the slot: if the featured record already exists, nothing moves (recorded as skipped).
// - No free bag yet (e.g. all held): nothing is written, it is tried again at the next start.
const APPROVED_TRANSFERS = Object.freeze([
  Object.freeze({
    id: "2026-11-22-quequesques-initial",
    from: "enma-quequesques",
    to: "enma-featured-quequesques",
    maxQuantity: 15,
    approval: "CEO承認 2026-11-22：通常グアテマラ（enma-quequesques）の空き在庫15袋すべてを「今、飲んでほしい珈琲」へ移動（ryugecoffee/Ryuge-site PR #43）",
  }),
]);

async function applyApprovedTransfer(db, entry, { featured = FEATURED, base = BASE_CATALOG } = {}) {
  if (entry.from !== featured.product || entry.to !== featured.sku) return { id: entry.id, applied: false, reason: "NOT_CURRENT_SETTING" };
  validTransfer({ from: entry.from, to: entry.to, quantity: entry.maxQuantity }, { base, featured });
  const logRef = db.collection(LOG_COLLECTION).doc(`approved-${entry.id}`);
  const { retryOnContention } = require("./coffee-subscription-records");
  return retryOnContention(() => db.runTransaction(async (tx) => {
    const log = await tx.get(logRef);
    if (log.exists) return { id: entry.id, applied: false, reason: "ALREADY_DONE", status: log.data().status };
    const [fromSnap, toSnap] = await Promise.all([tx.get(stockRef(db, entry.from)), tx.get(stockRef(db, entry.to))]);
    const current = { from: stockOf(fromSnap), to: stockOf(toSnap) };
    const at = new Date();
    const record = { kind: "approved", id: entry.id, from: entry.from, to: entry.to, maxQuantity: entry.maxQuantity, approval: entry.approval, before: current, at };
    if (current.to !== null) {
      tx.create(logRef, { ...record, status: "skipped", reason: "TARGET_EXISTS" });
      return { id: entry.id, applied: false, reason: "TARGET_EXISTS" };
    }
    if (!counted(current.from)) fail("UNKNOWN_OR_INVALID_SOURCE");
    const quantity = Math.min(entry.maxQuantity, current.from.ready - current.from.held);
    if (quantity < 1) return { id: entry.id, applied: false, reason: "NO_FREE_STOCK" };
    const after = outcome({ quantity }, current);
    tx.update(stockRef(db, entry.from), { ready: after.from.ready });
    tx.create(stockRef(db, entry.to), { ...after.to, createdAt: at, createdBy: `featured-transfer:approved-${entry.id}` });
    tx.create(logRef, { ...record, status: "applied", quantity, after });
    return { id: entry.id, applied: true, quantity, after };
  }));
}

// ---- When the slot changes: the coffee that left it gets its bags back, automatically (CEO 2026-11-30, permanent) ----
// For every earlier featured SKU (enma-featured-X, X no longer in the slot), all free bags (ready − held) move back to the
// regular product X, in one transaction each, with an audit record the Factory view reads. Bags held by a checkout in
// progress stay until released (or sold: their sale stays in the featured SKU's history); the server runs this at start
// and every 5 minutes, so released bags follow. The current featured SKU is never touched. Nothing is counted twice: the
// featured SKU loses exactly what the regular product gains.
async function returnEarlierFeatured(db, { featured = FEATURED, base = BASE_CATALOG, now = Date.now() } = {}) {
  const { retryOnContention } = require("./coffee-subscription-records");
  const sources = Object.keys(base).filter((sku) => base[sku].managedStock === true && base[sku].kind === "beans" && featuredSkuOf(sku) !== featured.sku);
  const results = [];
  for (const source of sources) {
    const sku = featuredSkuOf(source);
    if (Object.prototype.hasOwnProperty.call(base, sku)) continue;
    const result = await retryOnContention(() => db.runTransaction(async (tx) => {
      const [fromSnap, toSnap] = await Promise.all([tx.get(stockRef(db, sku)), tx.get(stockRef(db, source))]);
      const from = stockOf(fromSnap);
      if (!from) return null;
      if (!counted(from)) return { from: sku, to: source, applied: false, reason: "INVALID_SOURCE" };
      const quantity = from.ready - from.held;
      if (quantity < 1) return null;
      const to = stockOf(toSnap);
      if (to !== null && !counted(to)) return { from: sku, to: source, applied: false, reason: "INVALID_TARGET" };
      const at = new Date(now);
      const after = { from: { ...from, ready: from.ready - quantity }, to: to ? { ...to, ready: to.ready + quantity } : { ready: quantity, held: 0, sold: 0 } };
      tx.update(stockRef(db, sku), { ready: after.from.ready });
      if (to) tx.update(stockRef(db, source), { ready: after.to.ready });
      else tx.create(stockRef(db, source), { ...after.to, createdAt: at, createdBy: "featured-return" });
      tx.create(db.collection(LOG_COLLECTION).doc(`return-${sku}-${at.getTime()}-${crypto.randomUUID().slice(0, 8)}`), {
        kind: "approved", id: "featured-return", status: "applied", from: sku, to: source, quantity, before: { from, to }, after, at,
        approval: "おすすめ枠の切り替え：旧おすすめ商品の残り在庫を通常商品へ自動で戻す（CEO 2026-11-30 の恒久仕様）" });
      return { from: sku, to: source, applied: true, quantity, heldLeft: from.held };
    }));
    if (result) results.push(result);
  }
  return results;
}

// The coffee in the slot now, when it is sold only through the slot (featuredOnly, e.g. 禅の深煎り（ペルー）): a bag that comes
// back to its regular record later (a refund of an order from before the switch) can never be sold there, so it moves on
// into the slot. Only once the slot's record exists (the approved first move creates it); a regular product that is also a
// 定期便 bean keeps its own bags (it is never featuredOnly).
async function forwardToFeatured(db, { featured = FEATURED, base = BASE_CATALOG, now = Date.now() } = {}) {
  if (base[featured.product]?.featuredOnly !== true) return null;
  // 禅の深煎り (2026-12-16): its bags are a number set by the CEO (server/zen-roast.js setBags); nothing flows in on its own,
  // so the number set is never exceeded by bags of another bean.
  if (base[featured.product]?.zenRoast === true) return null;
  const { retryOnContention } = require("./coffee-subscription-records");
  return retryOnContention(() => db.runTransaction(async (tx) => {
    const [fromSnap, toSnap] = await Promise.all([tx.get(stockRef(db, featured.product)), tx.get(stockRef(db, featured.sku))]);
    const from = stockOf(fromSnap);
    const to = stockOf(toSnap);
    if (!counted(from) || !counted(to)) return null;
    const quantity = from.ready - from.held;
    if (quantity < 1) return null;
    const at = new Date(now);
    const after = { from: { ...from, ready: from.ready - quantity }, to: { ...to, ready: to.ready + quantity } };
    tx.update(stockRef(db, featured.product), { ready: after.from.ready });
    tx.update(stockRef(db, featured.sku), { ready: after.to.ready });
    tx.create(db.collection(LOG_COLLECTION).doc(`forward-${featured.sku}-${at.getTime()}-${crypto.randomUUID().slice(0, 8)}`), {
      kind: "approved", id: "featured-forward", status: "applied", from: featured.product, to: featured.sku, quantity, before: { from, to }, after, at,
      approval: "おすすめ枠専用の珈琲：通常SKUに戻った袋（返金など）をおすすめ枠へ自動で移す（CEO 2026-11-30 の恒久仕様）" });
    return { from: featured.product, to: featured.sku, applied: true, quantity };
  }));
}

async function applyApprovedTransfers(db, options = {}) {
  const results = [];
  for (const entry of options.entries || APPROVED_TRANSFERS) results.push(await applyApprovedTransfer(db, entry, options));
  return results;
}

module.exports = {
  validTransfer, previewFeaturedTransfer, applyFeaturedTransfer, TransferError, LOG_COLLECTION, MAX_QUANTITY,
  APPROVED_TRANSFERS, applyApprovedTransfer, applyApprovedTransfers, returnEarlierFeatured, forwardToFeatured,
};
