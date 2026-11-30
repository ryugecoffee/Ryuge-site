"use strict";

// Moving packed bags from one product to another product of the same green beans, approved by the CEO in a pull request
// and applied once by the payment server after the deploy (as the featured slot's APPROVED_TRANSFERS,
// server/featured-stock.js). 2026-11-30: ペルー アンデスブルー（浅煎り）→ 閻魔 禅の深煎り（ペルー アンデスブルー）.
// The bags are MOVED, never registered twice: both stock records change in one Firestore transaction, so their total
// never changes.
//  - Only the declared pair: the target's stockFrom (server/catalog.js) must name the source; both are counted 100 g bags,
//    neither in a lot nor featured (so the Brazil lot, its 禅の深煎り and the Guatemala slot can never be touched).
//  - Only free bags (ready − held), never more than maxQuantity. Bags held by a checkout or a 定期便 delivery at that moment
//    stay put, and are moved by a later run (every start, then every 5 minutes) once released, until all maxQuantity
//    bags moved or no bag of the source is held any more (complete). Nothing is ever left behind on the source.
//  - Only the first stock of the target: if its record already exists, nothing moves (recorded as skipped).
//  - No free bag yet: nothing is written, it is tried again at the next start.
//  - One audit record inventoryTransfers/approved-{id} (the same collection and fields Factory's inventory.status reads);
//    a restart or a second instance changes nothing.
const { CATALOG, FEATURED } = require("./catalog");
const { LOG_COLLECTION } = require("./featured-stock");

class ProductTransferError extends Error {}
const fail = (code) => { throw new ProductTransferError(code); };

const APPROVED_PRODUCT_TRANSFERS = Object.freeze([
  // 「今、飲んでほしい珈琲」 moves from Guatemala to 禅の深煎り（ペルー） (CEO 2026-11-30): its 15 bags go into the slot's own SKU
  // (¥1,000, 2 per customer), with the same top-up for bags held at the moment. Runs only while 禅の深煎り is the slot.
  Object.freeze({
    id: "2026-11-30-zen-andes-blue-featured",
    from: "enma-zen-andes-blue",
    to: "enma-featured-zen-andes-blue",
    maxQuantity: 15,
    approval: "CEO依頼 2026-11-30：「今、飲んでほしい珈琲」をグアテマラから禅の深煎り（ペルー）へ切り替え、禅の深煎りの在庫15袋をおすすめ枠へ移動",
  }),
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

// Checked against the catalogue as sold (CATALOG), so a product in the featured slot (featuredAs) or the slot itself is
// refused too.
// Two kinds of move: a product made from another's beans (stockFrom), or a coffee into the featured slot while it is the
// coffee featured now (featured: the setting).
function validEntry(entry, base = CATALOG, featured = FEATURED) {
  const has = (sku) => Object.prototype.hasOwnProperty.call(base, sku);
  if (!entry || !/^[a-z0-9-]{8,80}$/.test(String(entry.id || ""))) fail("INVALID_TRANSFER");
  if (!has(entry.from) || !has(entry.to) || entry.from === entry.to) fail("INVALID_TRANSFER");
  const from = base[entry.from];
  const to = base[entry.to];
  if (entry.from === featured.product && entry.to === featured.sku) {
    if (to.featured !== true || to.featuredFrom !== entry.from || from.lot || from.kind !== "beans") fail("TRANSFER_NOT_ALLOWED");
  } else {
    if (to.stockFrom !== entry.from) fail("TRANSFER_NOT_ALLOWED");
  for (const p of [from, to]) {
      if (p.managedStock !== true || p.kind !== "beans" || p.contentG !== 100 || p.lot || p.featured || p.featuredFrom || p.featuredAs) fail("TRANSFER_NOT_ALLOWED");
    }
  }
  if (!Number.isSafeInteger(entry.maxQuantity) || entry.maxQuantity < 1 || entry.maxQuantity > 1000) fail("INVALID_QUANTITY");
  if (String(entry.approval || "").trim().length < 4) fail("APPROVAL_REQUIRED");
  return entry;
}

// complete: nothing more can come back to the source for this move — every approved bag moved, or no bag of the source is
// held any more (a held bag ends sold or released; once none is held, what is free now is all there will be).
const completeAfter = (moved, max, fromAfter) => moved >= max || fromAfter.held === 0;

async function applyApprovedProductTransfer(db, raw, { base = CATALOG, featured = FEATURED, now = Date.now() } = {}) {
  // A move already finished is never looked at again (the products may have changed since, e.g. a coffee now featured).
  const logRef = db.collection(LOG_COLLECTION).doc(`approved-${raw?.id}`);
  const finished = await logRef.get();
  if (finished.exists && (finished.data().status !== "applied" || finished.data().complete === true)) {
    return { id: raw.id, applied: false, reason: "ALREADY_DONE", status: finished.data().status, quantity: finished.data().quantity };
  }
  // A move into the featured slot runs only while that coffee is the one featured (an old entry never runs after a switch).
  const into = Object.prototype.hasOwnProperty.call(base, raw?.to || "") && base[raw.to].featured === true;
  if (into && (raw.from !== featured.product || raw.to !== featured.sku)) return { id: raw.id, applied: false, reason: "NOT_CURRENT_SETTING" };
  if (!into && String(raw?.to || "").startsWith("enma-featured-") && !Object.prototype.hasOwnProperty.call(base, raw.to)) return { id: raw.id, applied: false, reason: "NOT_CURRENT_SETTING" };
  const entry = validEntry(raw, base, featured);
  const fromRef = db.collection("inventory").doc(entry.from);
  const toRef = db.collection("inventory").doc(entry.to);
  const { retryOnContention } = require("./coffee-subscription-records");
  return retryOnContention(() => db.runTransaction(async (tx) => {
    const log = await tx.get(logRef);
    const done = log.exists ? log.data() || {} : null;
    if (done && (done.status !== "applied" || done.complete === true)) {
      return { id: entry.id, applied: false, reason: "ALREADY_DONE", status: done.status, quantity: done.quantity };
    }
    const [fromSnap, toSnap] = await Promise.all([tx.get(fromRef), tx.get(toRef)]);
    const current = { from: stockOf(fromSnap), to: stockOf(toSnap) };
    const at = new Date(now);
    if (!done) {
      const record = { kind: "approved", id: entry.id, from: entry.from, to: entry.to, maxQuantity: entry.maxQuantity, approval: entry.approval, before: current, at };
      if (current.to !== null) {
        tx.create(logRef, { ...record, status: "skipped", reason: "TARGET_EXISTS" });
        return { id: entry.id, applied: false, reason: "TARGET_EXISTS" };
      }
      if (!counted(current.from)) fail("UNKNOWN_OR_INVALID_SOURCE");
      const quantity = Math.min(entry.maxQuantity, current.from.ready - current.from.held);
      if (quantity < 1 && current.from.held > 0) return { id: entry.id, applied: false, reason: "NO_FREE_STOCK" };
      if (quantity < 1) {
        // The source has no bag at all (sold out before the move): nothing will ever come. The target gets an empty record
        // (shown 売り切れ; staff can then register roasted bags for it) and the move is closed, never retried forever.
        tx.create(toRef, { ready: 0, held: 0, sold: 0, createdAt: at, createdBy: `product-transfer:approved-${entry.id}` });
        tx.create(logRef, { ...record, status: "applied", quantity: 0, shortBy: entry.maxQuantity, heldAtSource: 0, complete: true, completedAt: at,
          after: { from: current.from, to: { ready: 0, held: 0, sold: 0 } }, moves: [] });
        return { id: entry.id, applied: true, quantity: 0, shortBy: entry.maxQuantity, complete: true };
      }
      const after = { from: { ...current.from, ready: current.from.ready - quantity }, to: { ready: quantity, held: 0, sold: 0 } };
      const complete = completeAfter(quantity, entry.maxQuantity, after.from);
      tx.update(fromRef, { ready: after.from.ready });
      tx.create(toRef, { ...after.to, createdAt: at, createdBy: `product-transfer:approved-${entry.id}` });
      // shortBy: bags not moved yet because a checkout or a 定期便 delivery held them. They are moved by the next runs
      // (top-up, below) as soon as they are released, so no bag is left behind on the source.
      tx.create(logRef, { ...record, status: "applied", quantity, shortBy: entry.maxQuantity - quantity, heldAtSource: current.from.held, complete, after, moves: [{ at, quantity }] });
      return { id: entry.id, applied: true, quantity, shortBy: entry.maxQuantity - quantity, complete, after };
    }
    // Top-up: bags that were held at the first move and have been released since.
    if (!counted(current.from) || !counted(current.to)) fail("UNKNOWN_OR_INVALID_SOURCE");
    const moved = Number.isSafeInteger(done.quantity) ? done.quantity : 0;
    const quantity = Math.min(entry.maxQuantity - moved, current.from.ready - current.from.held);
    if (quantity < 1) {
      if (current.from.held === 0) {
        tx.update(logRef, { complete: true, completedAt: at });
        return { id: entry.id, applied: false, reason: "COMPLETE", quantity: moved, shortBy: entry.maxQuantity - moved, complete: true };
      }
      return { id: entry.id, applied: false, reason: "WAITING_FOR_HELD", quantity: moved, shortBy: entry.maxQuantity - moved, complete: false };
    }
    const after = { from: { ...current.from, ready: current.from.ready - quantity }, to: { ...current.to, ready: current.to.ready + quantity } };
    const total = moved + quantity;
    const complete = completeAfter(total, entry.maxQuantity, after.from);
    tx.update(fromRef, { ready: after.from.ready });
    tx.update(toRef, { ready: after.to.ready });
    tx.update(logRef, { quantity: total, shortBy: entry.maxQuantity - total, complete, after, moves: [...(Array.isArray(done.moves) ? done.moves : []), { at, quantity }],
      ...(complete ? { completedAt: at } : {}) });
    return { id: entry.id, applied: true, quantity: total, toppedUp: quantity, shortBy: entry.maxQuantity - total, complete, after };
  }));
}

// What Factory and the admin page show: each approved move, how many bags moved and how many are still waiting.
async function transferStatus(db, entries = APPROVED_PRODUCT_TRANSFERS) {
  const snaps = await Promise.all(entries.map((e) => db.collection(LOG_COLLECTION).doc(`approved-${e.id}`).get()));
  return entries.map((e, i) => {
    const d = snaps[i].exists ? snaps[i].data() || {} : null;
    return { id: e.id, from: e.from, to: e.to, maxQuantity: e.maxQuantity, status: d ? d.status : "pending",
      moved: d && Number.isSafeInteger(d.quantity) ? d.quantity : 0, waiting: d && d.status === "applied" && d.complete !== true ? e.maxQuantity - (d.quantity || 0) : 0,
      complete: d ? d.complete === true || d.status !== "applied" : false };
  });
}

async function applyApprovedProductTransfers(db, options = {}) {
  const results = [];
  for (const entry of options.entries || APPROVED_PRODUCT_TRANSFERS) results.push(await applyApprovedProductTransfer(db, entry, options));
  return results;
}

module.exports = { APPROVED_PRODUCT_TRANSFERS, ProductTransferError, validEntry, applyApprovedProductTransfer, applyApprovedProductTransfers, transferStatus };
