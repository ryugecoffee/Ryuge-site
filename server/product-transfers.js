"use strict";

// Moving packed bags from one product to another product of the same green beans, approved by the CEO in a pull request
// and applied once by the payment server after the deploy (as the featured slot's APPROVED_TRANSFERS,
// server/featured-stock.js). 2026-11-30: ペルー アンデスブルー（浅煎り）→ 閻魔 禅の深煎り（ペルー アンデスブルー）.
// The bags are MOVED, never registered twice: both stock records change in one Firestore transaction, so their total
// never changes.
//  - Only the declared pair: the target's stockFrom (server/catalog.js) must name the source; both are counted 100 g bags,
//    neither in a lot nor featured (so the Brazil lot, its 禅の深煎り and the Guatemala slot can never be touched).
//  - Only free bags (ready − held), never more than maxQuantity; bags held by checkouts in progress stay put.
//  - Only the first stock of the target: if its record already exists, nothing moves (recorded as skipped).
//  - No free bag yet: nothing is written, it is tried again at the next start.
//  - One audit record inventoryTransfers/approved-{id} (the same collection and fields Factory's inventory.status reads);
//    a restart or a second instance changes nothing.
const { BASE_CATALOG } = require("./catalog");
const { LOG_COLLECTION } = require("./featured-stock");

class ProductTransferError extends Error {}
const fail = (code) => { throw new ProductTransferError(code); };

const APPROVED_PRODUCT_TRANSFERS = Object.freeze([
  Object.freeze({
    id: "2026-11-30-andes-blue-to-zen",
    from: "enma-andes-blue",
    to: "enma-zen-andes-blue",
    maxQuantity: 15,
    approval: "CEO依頼 2026-11-30：ペルー アンデスブルー（浅煎り）の在庫15袋を、閻魔 禅の深煎り（ペルー アンデスブルー・100g・1,000円）へ移管（浅煎りは0袋・売り切れ）",
  }),
]);

const counted = (s) => s && [s.ready, s.held, s.sold].every((n) => Number.isSafeInteger(n) && n >= 0) && s.held <= s.ready;
const stockOf = (snap) => {
  if (!snap.exists) return null;
  const { ready, held, sold } = snap.data() || {};
  return { ready: ready ?? null, held: held ?? null, sold: sold ?? null };
};

function validEntry(entry, base = BASE_CATALOG) {
  const has = (sku) => Object.prototype.hasOwnProperty.call(base, sku);
  if (!entry || !/^[a-z0-9-]{8,80}$/.test(String(entry.id || ""))) fail("INVALID_TRANSFER");
  if (!has(entry.from) || !has(entry.to) || entry.from === entry.to) fail("INVALID_TRANSFER");
  const from = base[entry.from];
  const to = base[entry.to];
  if (to.stockFrom !== entry.from) fail("TRANSFER_NOT_ALLOWED");
  for (const p of [from, to]) {
    if (p.managedStock !== true || p.kind !== "beans" || p.contentG !== 100 || p.lot || p.featured || p.featuredFrom) fail("TRANSFER_NOT_ALLOWED");
  }
  if (!Number.isSafeInteger(entry.maxQuantity) || entry.maxQuantity < 1 || entry.maxQuantity > 1000) fail("INVALID_QUANTITY");
  if (String(entry.approval || "").trim().length < 4) fail("APPROVAL_REQUIRED");
  return entry;
}

async function applyApprovedProductTransfer(db, raw, { base = BASE_CATALOG, now = Date.now() } = {}) {
  const entry = validEntry(raw, base);
  const logRef = db.collection(LOG_COLLECTION).doc(`approved-${entry.id}`);
  const fromRef = db.collection("inventory").doc(entry.from);
  const toRef = db.collection("inventory").doc(entry.to);
  const { retryOnContention } = require("./coffee-subscription-records");
  return retryOnContention(() => db.runTransaction(async (tx) => {
    const log = await tx.get(logRef);
    if (log.exists) return { id: entry.id, applied: false, reason: "ALREADY_DONE", status: log.data().status, quantity: log.data().quantity };
    const [fromSnap, toSnap] = await Promise.all([tx.get(fromRef), tx.get(toRef)]);
    const current = { from: stockOf(fromSnap), to: stockOf(toSnap) };
    const at = new Date(now);
    const record = { kind: "approved", id: entry.id, from: entry.from, to: entry.to, maxQuantity: entry.maxQuantity, approval: entry.approval, before: current, at };
    if (current.to !== null) {
      tx.create(logRef, { ...record, status: "skipped", reason: "TARGET_EXISTS" });
      return { id: entry.id, applied: false, reason: "TARGET_EXISTS" };
    }
    if (!counted(current.from)) fail("UNKNOWN_OR_INVALID_SOURCE");
    const free = current.from.ready - current.from.held;
    const quantity = Math.min(entry.maxQuantity, free);
    if (quantity < 1) return { id: entry.id, applied: false, reason: "NO_FREE_STOCK" };
    const after = { from: { ...current.from, ready: current.from.ready - quantity }, to: { ready: quantity, held: 0, sold: 0 } };
    tx.update(fromRef, { ready: after.from.ready });
    tx.create(toRef, { ...after.to, createdAt: at, createdBy: `product-transfer:approved-${entry.id}` });
    // shortBy: bags fewer than approved (held by a checkout in progress, or the shelf had fewer): reported, never guessed.
    tx.create(logRef, { ...record, status: "applied", quantity, shortBy: entry.maxQuantity - quantity, heldAtSource: current.from.held, after });
    return { id: entry.id, applied: true, quantity, shortBy: entry.maxQuantity - quantity, after };
  }));
}

async function applyApprovedProductTransfers(db, options = {}) {
  const results = [];
  for (const entry of options.entries || APPROVED_PRODUCT_TRANSFERS) results.push(await applyApprovedProductTransfer(db, entry, options));
  return results;
}

module.exports = { APPROVED_PRODUCT_TRANSFERS, ProductTransferError, validEntry, applyApprovedProductTransfer, applyApprovedProductTransfers };
