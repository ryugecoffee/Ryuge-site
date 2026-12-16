"use strict";

// 珈琲の定期便 ④: the shop prepares and ships each delivery (100 g × 2 different beans = 200 g) from the same counted
// stock as single orders. Off unless COFFEE_SUBSCRIPTION_FULFILLMENT_ENABLED=true and SHOP_STAFF_EMAILS lists the staff
// (server/shop-staff-auth.js: a mailed sign-in link and a server-side session, checked on every request).
//
// A delivery (coffeeSubscriptionShipments/{id}, created only from a paid invoice by coffee-subscription-records.js):
//   planned ──prepare──▶ preparing ──ship──▶ shipped
//      ▲  ╲                 │
//      │   ╲(stock short)   │ hold / resume (the reserved bags are given back)
//      │    ▼               ▼
//      └─resume── held ◀────┘          needs_review (late payment) ──resume──▶ planned
//
// Stock, in three separate steps (the same inventory/{sku} and inventoryLots/{lot} counters as single orders, in the
// same Firestore transactions, so a bag is never sold twice):
//  1. prepare  — the shop picks two different beans: one bag of each is reserved (held + 1). The address is copied
//                onto the delivery (later address changes do not move a delivery being prepared).
//  2. ship     — the bags leave: ready − 1, held − 1, sold + 1. Only now is stock really taken.
//  3. hold / resume from preparing — the reservation is given back (held − 1).
// Nothing is prepared or shipped for an unpaid, skipped, duplicate, ended or reviewed contract or month: see blockers().
// Not enough stock: nothing is reserved, the delivery is held (OUT_OF_STOCK) and the shop is told; nothing else moves.
// Each operation carries a request id (coffeeSubscriptionFulfillmentOps/{requestId}): sent again, it answers the first
// result and changes nothing; reused for another operation, it is refused. A shipped delivery is never shipped again.
// Stripe events never touch stock here: they only create deliveries (once), so repeated webhooks cannot move stock.
// The per-order reservations of single orders (inventoryReservations) are not used: their reconciliation would treat a
// reservation without a PaymentIntent as needing manual review.

const crypto = require("crypto");
const express = require("express");
const plan = require("./coffee-subscription-plan");
const records = require("./coffee-subscription-records");
const { CATALOG } = require("./catalog");
const { createRateLimiter, clientKey } = require("./rate-limit");
const staffAuth = require("./shop-staff-auth");
const notice = require("./shipping-notice");

const PATH = "/internal/coffee-subscription/fulfillment";
const OPS = "coffeeSubscriptionFulfillmentOps";
const LABEL_VIEWS = "coffeeSubscriptionLabelViews";
const PAGE_PATH = "/admin"; // 管理画面 (2026-12-04; /admin/shipping and /admin/subscription-shipping still open it)
const BAGS_PER_DELIVERY = 2;
// Every delivery (100 g × 2 = 200 g) goes by レターパックライト for now (CEO 2026-11-19; クリックポスト later, once its
// packing is measured); shipping is in the monthly price. The tracking number is the レターパック one. Each parcel is
// checked against the size limits (34 × 24.8 cm, ≤ 3 cm thick) before posting.
const SHIPPING_METHOD = "letterpack_light";
const ENDED = ["canceled", "incomplete_expired"];
// Contract reviews that stop every delivery of the contract until the CEO has decided.
const BLOCKING_CONTRACT_REVIEWS = ["DUPLICATE_SUBSCRIPTION", "UNEXPECTED_FIRST_AMOUNT"];
const HOLD_REASONS = ["OUT_OF_STOCK", "CUSTOMER_REQUEST", "ADDRESS_CHECK", "PAYMENT_CHECK", "OTHER"];
const OPEN_STATES = ["planned", "held", "needs_review", "preparing"];

const SHIPMENT_ID_RE = /^sub_[A-Za-z0-9]{6,80}_(first|\d{4}-\d{2}_[1-4])$/;
const REQUEST_RE = /^[A-Za-z0-9_-]{12,100}$/;
const TRACKING_RE = /^[0-9-]{6,30}$/;
const SKU_RE = /^[a-z0-9-]{1,90}$/;

class FulfillmentError extends Error {
  constructor(code, status = 400, detail = null) { super(code); this.code = code; this.status = status; this.detail = detail; }
}
const fail = (code, status, detail) => { throw new FulfillmentError(code, status, detail); };
const integer = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
const contractRef = (id) => `SUB-${String(id).replace(/^sub_/, "").slice(-6).toUpperCase()}`;

// Beans a delivery may hold: 100 g roasted beans sold from counted stock. Never the featured slot (server/featured.js):
// its stock is the shop's ¥1,000 offer only; the regular product's own stock stays usable for deliveries.
function beanOf(sku, catalog = CATALOG) {
  const p = Object.prototype.hasOwnProperty.call(catalog, sku) ? catalog[sku] : null;
  // subscriptionBean: false (server/catalog.js) keeps a product's bags for the shop (e.g. 禅の深煎り（ペルー）, COMING SOON beans).
  return p && p.kind === "beans" && p.managedStock === true && p.contentG === 100 && p.featured !== true && p.subscriptionBean !== false
    ? { sku, lot: p.lot || null } : null;
}
const beanSkus = (catalog = CATALOG) => Object.keys(catalog).filter((sku) => beanOf(sku, catalog));

function validBeans(skus, catalog = CATALOG) {
  if (!Array.isArray(skus) || skus.length !== BAGS_PER_DELIVERY || !skus.every((s) => typeof s === "string" && SKU_RE.test(s))) fail("INVALID_BEANS");
  const beans = skus.map((s) => beanOf(s, catalog) || fail("NOT_A_SUBSCRIPTION_BEAN", 400, s));
  if (beans[0].sku === beans[1].sku) fail("SAME_BEANS");
  // Two products roasted from the same green beans are not two different beans.
  if (beans[0].lot && beans[0].lot === beans[1].lot) fail("SAME_BEANS");
  return beans;
}

// Why a delivery may not be prepared or shipped now (empty: it may). Pure: the documents read in the transaction.
function blockers({ shipment, contract, month }) {
  const out = [];
  if (!shipment) return ["UNKNOWN_SHIPMENT"];
  if (shipment.status === "cancelled_before_shipping") out.push("CANCELLED");
  if (shipment.status === "needs_review") out.push("SHIPMENT_NEEDS_REVIEW");
  if (!contract) return [...out, "UNKNOWN_SUBSCRIPTION"];
  if (contract.duplicateOf) out.push("DUPLICATE_SUBSCRIPTION");
  else if (contract.needsReview && BLOCKING_CONTRACT_REVIEWS.includes(contract.reviewReason)) out.push(contract.reviewReason);
  if (shipment.kind === "monthly") {
    // Paid by the very invoice that created this delivery (a failed, refunded or replaced charge never ships).
    if (!month || month.status !== "paid" || month.invoiceId !== shipment.invoiceId) out.push("MONTH_NOT_PAID");
    if ((contract.skips || []).includes(shipment.month)) out.push("MONTH_SKIPPED");
    if (contract.firstUnchargedMonth && shipment.month >= contract.firstUnchargedMonth) out.push("AFTER_CANCELLATION");
    // Ended without our own cancellation (Stripe Dashboard, final payment failure): the CEO decides about what is left.
    if (ENDED.includes(contract.status) && !contract.firstUnchargedMonth) out.push("CONTRACT_ENDED");
  } else if (shipment.kind === "first") {
    if (ENDED.includes(contract.status)) out.push("CONTRACT_ENDED");
  } else {
    out.push("UNKNOWN_SHIPMENT_KIND");
  }
  return [...new Set(out)];
}

const stockRefs = (db, beans) => ({
  skus: beans.map((b) => db.collection("inventory").doc(b.sku)),
  lots: beans.filter((b) => b.lot).map((b) => db.collection("inventoryLots").doc(b.lot)),
});
async function readStock(tx, db, beans) {
  const refs = stockRefs(db, beans);
  return { refs, skus: await Promise.all(refs.skus.map((r) => tx.get(r))), lots: await Promise.all(refs.lots.map((r) => tx.get(r))) };
}
const left = (snap) => (snap.exists ? integer(snap.data().ready) - integer(snap.data().held) : 0);
function shortOf(beans, stock) {
  const short = [];
  beans.forEach((b, i) => { if (left(stock.skus[i]) < 1) short.push(b.sku); });
  let j = 0;
  beans.forEach((b) => { if (b.lot) { if (left(stock.lots[j]) < 1 && !short.includes(b.sku)) short.push(b.sku); j += 1; } });
  return short;
}
// The reserved bags are counted as reserved (held ≥ 1) and still on the shelf (ready ≥ held).
function consistent(stock) {
  return [...stock.skus, ...stock.lots].every((s) => s.exists && integer(s.data().held) >= 1 && integer(s.data().ready) >= integer(s.data().held));
}
function writeStock(tx, stock, change) {
  [...stock.refs.skus.map((r, i) => [r, stock.skus[i]]), ...stock.refs.lots.map((r, i) => [r, stock.lots[i]])].forEach(([ref, snap]) => {
    const s = snap.data();
    if (change === "reserve") tx.update(ref, { held: integer(s.held) + 1 });
    else if (change === "release") tx.update(ref, { held: Math.max(0, integer(s.held) - 1) });
    else tx.update(ref, { ready: integer(s.ready) - 1, held: integer(s.held) - 1, sold: integer(s.sold) + 1 });
  });
}

// For coffee-subscription-stripe.js: a delivery being prepared when its contract is cancelled gives its bags back.
// readRelease (inside the transaction, before any write) returns the write.
// Several deliveries at once (a cancellation can stop more than one) may hold the same bean: each stock record is read
// once and given back one bag per delivery holding it, never one write per delivery over the same record.
async function readRelease(tx, db, ...shipments) {
  const counts = new Map();
  for (const shipment of shipments) {
    if (shipment?.status !== "preparing" || !Array.isArray(shipment.beans) || !shipment.beans.length) continue;
    const refs = stockRefs(db, shipment.beans);
    for (const ref of [...refs.skus, ...refs.lots]) {
      const id = ref.path || ref.key; // Firestore's path (`key` in the unit tests' stand-in)
      const entry = counts.get(id) || { ref, bags: 0 };
      entry.bags += 1;
      counts.set(id, entry);
    }
  }
  const entries = [...counts.values()];
  const snaps = await Promise.all(entries.map((e) => tx.get(e.ref)));
  return () => entries.forEach((e, i) => tx.update(e.ref, { held: Math.max(0, integer(snaps[i].data()?.held) - e.bags) }));
}

const fingerprint = (parts) => crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");

// One operation in one transaction: the request record, the delivery, its contract and month, and the stock.
async function operate(db, { action, shipmentId, requestId, actor, beans = null, tracking = null, reason = null, method = null }, now, step) {
  if (!SHIPMENT_ID_RE.test(String(shipmentId || ""))) fail("INVALID_SHIPMENT");
  if (!REQUEST_RE.test(String(requestId || ""))) fail("INVALID_REQUEST_ID");
  // The shipping method joins the fingerprint only when it is not the usual レターパックライト (earlier records stay valid).
  const print = fingerprint([action, shipmentId, beans ? beans.map((b) => b.sku) : null, tracking, reason, ...(method && method !== SHIPPING_METHOD ? [method] : [])]);
  const opRef = db.collection(OPS).doc(requestId);
  const ref = db.collection(records.SHIPMENTS).doc(shipmentId);
  // Contention (nothing committed) is run again here: the request record makes a repeat a replay (records.retryOnContention).
  return records.retryOnContention(() => db.runTransaction(async (tx) => {
    const op = await tx.get(opRef);
    if (op.exists) {
      if (op.data().fingerprint !== print) fail("REQUEST_ID_CONFLICT", 409);
      return { ...op.data().result, applied: false, replay: true };
    }
    const snap = await tx.get(ref);
    if (!snap.exists) fail("UNKNOWN_SHIPMENT", 404);
    const shipment = snap.data();
    const contractSnap = await tx.get(db.collection(records.SUBS).doc(shipment.subscriptionId));
    const monthSnap = shipment.kind === "monthly" ? await tx.get(db.collection(records.MONTHS).doc(`${shipment.subscriptionId}_${shipment.month}`)) : null;
    const contract = contractSnap.exists ? contractSnap.data() : null;
    const ctx = { tx, db, ref, shipment, contract, month: monthSnap?.exists ? monthSnap.data() : null, now, actor };
    const result = await step(ctx);
    if (result.applied !== false) {
      const { mail: _mail, ...stored } = result; // the customer's address for the mail is never kept in the request record
      tx.create(opRef, { action, shipmentId, fingerprint: print, actor, result: stored, at: new Date(now) });
    }
    return result;
  }));
}

const summaryOf = (shipmentId, status, extra = {}) => ({ shipmentId, status, ...extra });

async function prepareShipment(db, { shipmentId, skus, requestId, actor }, { now = Date.now(), catalog = CATALOG } = {}) {
  const beans = validBeans(skus, catalog);
  return operate(db, { action: "prepare", shipmentId, requestId, actor, beans }, now, async ({ tx, ref, shipment, contract, month }) => {
    if (shipment.status === "preparing") {
      const same = (shipment.beans || []).map((b) => b.sku).sort().join() === beans.map((b) => b.sku).sort().join();
      if (same) return { ...summaryOf(shipmentId, "preparing", { beans: shipment.beans }), applied: false };
      fail("ALREADY_PREPARING", 409);
    }
    if (!["planned", "held"].includes(shipment.status)) fail("INVALID_STATE", 409, shipment.status);
    const blocked = blockers({ shipment, contract, month });
    if (blocked.length) fail("NOT_SHIPPABLE", 409, blocked);
    const stock = await readStock(tx, db, beans);
    const short = shortOf(beans, stock);
    if (short.length) {
      // Not enough stock: nothing is reserved or shipped; the delivery waits and the shop is told.
      tx.update(ref, { status: "held", holdReason: "OUT_OF_STOCK", shortSkus: short, heldAt: new Date(now), updatedBy: actor, updatedAt: new Date(now) });
      return summaryOf(shipmentId, "held", { holdReason: "OUT_OF_STOCK", shortSkus: short, notify: true });
    }
    writeStock(tx, stock, "reserve");
    const s = contract.shipping || {};
    const shipTo = { name: s.name || "", postalCode: s.postalCode || "", prefecture: s.prefecture || "", city: s.city || "", line1: s.line1 || "",
      line2: s.line2 || "", phone: s.phone || "", version: Number(contract.shippingVersion || 0) };
    tx.update(ref, { status: "preparing", beans, shipTo, preparedAt: new Date(now), preparedBy: actor, holdReason: null, shortSkus: null,
      updatedBy: actor, updatedAt: new Date(now) });
    return summaryOf(shipmentId, "preparing", { beans });
  });
}

// Shipped: the usual レターパックライト, or another domestic way chosen by staff (e.g. レターパックプラス for a thick parcel).
// The customer's "shipped" mail is claimed in the same transaction (server/shipping-notice.js): sent once.
const SUBSCRIPTION_METHODS = ["letterpack_light", "letterpack_plus", "yupack", "clickpost"];
async function shipShipment(db, { shipmentId, requestId, actor, trackingNumber = null, method = SHIPPING_METHOD }, { now = Date.now() } = {}) {
  const tracking = trackingNumber === null || trackingNumber === undefined || trackingNumber === "" ? null : String(trackingNumber);
  if (tracking !== null && !TRACKING_RE.test(tracking)) fail("INVALID_TRACKING_NUMBER");
  const shippingMethod = method || SHIPPING_METHOD;
  if (!SUBSCRIPTION_METHODS.includes(shippingMethod)) fail("INVALID_SHIPPING_METHOD");
  return operate(db, { action: "ship", shipmentId, requestId, actor, tracking, method: shippingMethod }, now, async ({ tx, ref, shipment, contract, month }) => {
    if (shipment.status === "shipped") return { ...summaryOf(shipmentId, "shipped"), applied: false };
    if (shipment.status !== "preparing") fail("INVALID_STATE", 409, shipment.status);
    // Checked again: the contract may have been cancelled or flagged since the bags were reserved.
    const blocked = blockers({ shipment, contract, month });
    if (blocked.length) fail("NOT_SHIPPABLE", 409, blocked);
    const stock = await readStock(tx, db, shipment.beans || []);
    const claim = await notice.readClaim(tx, db, `subscription_${shipmentId}`);
    if (!(shipment.beans || []).length || !consistent(stock)) {
      // Stock and delivery disagree: nothing is taken twice or guessed; the delivery is flagged for the CEO.
      tx.update(ref, { needsReview: true, reviewReason: "INVENTORY_INCONSISTENCY", updatedAt: new Date(now) });
      return summaryOf(shipmentId, "preparing", { review: "INVENTORY_INCONSISTENCY", notify: true });
    }
    writeStock(tx, stock, "ship");
    tx.update(ref, { status: "shipped", shippedAt: new Date(now), shippedBy: actor, shippingMethod, trackingNumber: tracking,
      updatedBy: actor, updatedAt: new Date(now) });
    const email = String(contract?.email || "").trim();
    const mailState = !email ? "no_email" : contract?.livemode !== true ? "skipped_test" : claim.exists ? "already" : "sending";
    claim.create({ kind: "subscription", shipmentId, status: mailState === "sending" ? "sending" : mailState });
    return summaryOf(shipmentId, "shipped", { beans: shipment.beans, mailStatus: mailState,
      ...(mailState === "sending" ? { mail: { to: email, kind: shipment.kind, month: shipment.month || null, seq: shipment.seq ?? null, method: shippingMethod, trackingNumber: tracking } } : {}) });
  });
}

async function holdShipment(db, { shipmentId, requestId, actor, reason }, { now = Date.now() } = {}) {
  if (!HOLD_REASONS.includes(reason)) fail("INVALID_REASON");
  return operate(db, { action: "hold", shipmentId, requestId, actor, reason }, now, async ({ tx, ref, shipment }) => {
    if (shipment.status === "held" && shipment.holdReason === reason) return { ...summaryOf(shipmentId, "held", { holdReason: reason }), applied: false };
    if (!["planned", "preparing", "held"].includes(shipment.status)) fail("INVALID_STATE", 409, shipment.status);
    const release = await readRelease(tx, db, shipment);
    release();
    tx.update(ref, { status: "held", holdReason: reason, heldAt: new Date(now), beans: null, shipTo: null, updatedBy: actor, updatedAt: new Date(now) });
    return summaryOf(shipmentId, "held", { holdReason: reason, released: shipment.status === "preparing" });
  });
}

// Back to planned: a held delivery, a delivery the CEO has reviewed (needs_review), or one being prepared (to pick other
// beans; its bags are given back).
async function resumeShipment(db, { shipmentId, requestId, actor }, { now = Date.now() } = {}) {
  return operate(db, { action: "resume", shipmentId, requestId, actor }, now, async ({ tx, ref, shipment }) => {
    if (shipment.status === "planned") return { ...summaryOf(shipmentId, "planned"), applied: false };
    if (!["held", "needs_review", "preparing"].includes(shipment.status)) fail("INVALID_STATE", 409, shipment.status);
    const release = await readRelease(tx, db, shipment);
    release();
    tx.update(ref, { status: "planned", holdReason: null, shortSkus: null, beans: null, shipTo: null, needsReview: false, reviewReason: null,
      ...(shipment.status === "needs_review" ? { reviewedBy: actor, reviewedAt: new Date(now) } : {}), updatedBy: actor, updatedAt: new Date(now) });
    return summaryOf(shipmentId, "planned", { released: shipment.status === "preparing" });
  });
}

// ---- The shop's work list (no name, email, phone or street address) ---------------------------------------------
const jstDay = (ms) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

async function stockView(db, catalog = CATALOG) {
  const skus = beanSkus(catalog);
  const snaps = await Promise.all(skus.map((sku) => db.collection("inventory").doc(sku).get()));
  const lots = [...new Set(skus.map((sku) => catalog[sku].lot).filter(Boolean))];
  const lotSnaps = await Promise.all(lots.map((lot) => db.collection("inventoryLots").doc(lot).get()));
  const lotLeft = Object.fromEntries(lots.map((lot, i) => [lot, Math.max(0, left(lotSnaps[i]))]));
  const beans = skus.map((sku, i) => {
    const own = Math.max(0, left(snaps[i]));
    const lot = catalog[sku].lot || null;
    return { sku, lot, available: lot ? Math.min(own, lotLeft[lot]) : own };
  });
  // Bags that can really go out: a lot's products together never exceed the lot.
  const groups = new Map();
  for (const b of beans) {
    const key = b.lot || `sku:${b.sku}`;
    const g = groups.get(key) || { sum: 0, cap: b.lot ? lotLeft[b.lot] : Infinity };
    g.sum += b.available;
    groups.set(key, g);
  }
  const totals = [...groups.values()].map((g) => Math.min(g.sum, g.cap));
  // Each delivery needs two different beans: at most one bag per bean group per delivery.
  return { beans, bagsAvailable: totals.reduce((n, v) => n + v, 0), beanGroupsInStock: totals.filter((v) => v > 0).length };
}

async function workList(db, { from, to } = {}, { now = Date.now(), catalog = CATALOG } = {}) {
  const today = jstDay(now);
  const start = from === undefined ? today : String(from);
  const end = to === undefined ? jstDay(now + 14 * 86400e3) : String(to);
  if (!DAY_RE.test(start) || !DAY_RE.test(end) || start > end) fail("INVALID_RANGE");
  // Deliveries due in the range, plus every open one before it (late, held, being prepared).
  const months = [];
  for (let m = plan.addMonths(start.slice(0, 7), -2); m <= end.slice(0, 7) && months.length < 30; m = plan.addMonths(m, 1)) months.push(m);
  const docs = (await db.collection(records.SHIPMENTS).where("month", "in", months).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  const due = (s) => s.plannedDate || s.shipBy || null;
  const rows = docs.filter((s) => {
    const d = due(s);
    if (s.status === "preparing" || s.status === "held" || s.status === "needs_review") return true;
    if (s.status === "planned") return d !== null && d <= end;
    if (s.status === "shipped") return d !== null && d >= start && d <= end;
    return false;
  });
  const ids = [...new Set(rows.map((s) => s.subscriptionId))];
  const contracts = new Map();
  for (const id of ids) {
    const snap = await db.collection(records.SUBS).doc(id).get();
    if (snap.exists) contracts.set(id, snap.data());
  }
  const monthDocs = new Map();
  for (const key of [...new Set(rows.filter((s) => s.kind === "monthly").map((s) => `${s.subscriptionId}_${s.month}`))]) {
    const snap = await db.collection(records.MONTHS).doc(key).get();
    if (snap.exists) monthDocs.set(key, snap.data());
  }
  // The beans each contract last received (shipped or being prepared), so the shop can vary them.
  const history = new Map();
  for (const id of ids) {
    const all = (await db.collection(records.SHIPMENTS).where("subscriptionId", "==", id).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
    history.set(id, all.filter((s) => Array.isArray(s.beans) && s.beans.length && ["preparing", "shipped", "delivered"].includes(s.status)));
  }
  const deliveries = rows.map((s) => {
    const c = contracts.get(s.subscriptionId) || null;
    const date = due(s);
    const previous = (history.get(s.subscriptionId) || []).filter((h) => h.id !== s.id && String(due(h) || "") <= String(date || "9999"))
      .sort((a, b) => String(due(b) || "").localeCompare(String(due(a) || "")))[0] || null;
    const blocked = s.status === "shipped" ? [] : blockers({ shipment: s, contract: c, month: monthDocs.get(`${s.subscriptionId}_${s.month}`) || null });
    const repeated = previous && Array.isArray(s.beans) ? s.beans.filter((b) => previous.beans.some((p) => p.sku === b.sku)).map((b) => b.sku) : [];
    return {
      shipmentId: s.id, ref: contractRef(s.subscriptionId), kind: s.kind, month: s.month, seq: s.seq ?? null, date, byDate: !s.plannedDate && Boolean(s.shipBy),
      overdue: s.status !== "shipped" && date !== null && date < today, paidLate: s.paidLate === true, status: s.status,
      holdReason: s.holdReason || null, shortSkus: s.shortSkus || null, review: s.needsReview ? s.reviewReason || null : null,
      blockers: blocked, grams: s.grams || plan.GRAMS_PER_DELIVERY, beans: s.beans || null, shippingMethod: s.shippingMethod || SHIPPING_METHOD,
      trackingNumber: s.trackingNumber || null,
      previousBeans: previous ? previous.beans.map((b) => b.sku) : [], repeatedBeans: repeated,
      preference: c?.preference?.text || "", prefecture: c?.shipping?.prefecture || "", livemode: c?.livemode === true,
    };
  }).sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")) || a.ref.localeCompare(b.ref) || String(a.shipmentId).localeCompare(String(b.shipmentId)));
  // The customer's "shipped" mail, for shipped deliveries (sent once; a failed one may be sent again by staff).
  const mails = await notice.mailStatus(db, deliveries.filter((d) => d.status === "shipped").map((d) => `subscription_${d.shipmentId}`));
  for (const d of deliveries) d.mail = d.status === "shipped" ? mails[`subscription_${d.shipmentId}`] || null : null;
  const stock = await stockView(db, catalog);
  const toPrepare = deliveries.filter((d) => ["planned", "held"].includes(d.status) && !d.blockers.length);
  const bagsNeeded = toPrepare.length * BAGS_PER_DELIVERY;
  return {
    range: { from: start, to: end, today }, deliveries,
    counts: Object.fromEntries(["planned", "preparing", "held", "needs_review", "shipped"].map((k) => [k, deliveries.filter((d) => d.status === k).length])),
    stock: { ...stock, bagsNeeded, short: bagsNeeded > stock.bagsAvailable || (toPrepare.length > 0 && stock.beanGroupsInStock < BAGS_PER_DELIVERY) },
  };
}

// The address of one delivery, for its label: only while it is being prepared or once shipped (copied at preparation).
async function shippingLabel(db, shipmentId) {
  if (!SHIPMENT_ID_RE.test(String(shipmentId || ""))) fail("INVALID_SHIPMENT");
  const snap = await db.collection(records.SHIPMENTS).doc(shipmentId).get();
  if (!snap.exists) fail("UNKNOWN_SHIPMENT", 404);
  const s = snap.data();
  if (!["preparing", "shipped"].includes(s.status) || !s.shipTo) fail("NOT_PREPARED", 409);
  return { shipmentId, ref: contractRef(s.subscriptionId), beans: s.beans || [], grams: s.grams || plan.GRAMS_PER_DELIVERY,
    shippingMethod: s.shippingMethod || SHIPPING_METHOD, shipTo: s.shipTo };
}

// Shipped, then the claimed mail sent: the one way a delivery is marked shipped (the shop's page and Factory alike).
async function shipShipmentAndNotify(db, { shipmentId, requestId, actor, trackingNumber = null, method }, { sendMail, log = console, now = Date.now(), onMailFailed = null } = {}) {
  const r = await shipShipment(db, { shipmentId, requestId, actor, trackingNumber, method }, { now });
  if (!r.mail) return r;
  const { mail, ...out } = r;
  const mailStatus = await sendSubscriptionShippedMail(db, { shipmentId: r.shipmentId, ...mail, beans: r.beans || [] }, sendMail, log);
  if (mailStatus === "failed" && onMailFailed) {
    await Promise.resolve(onMailFailed({ kind: "subscription", id: r.shipmentId, ref: contractRef(String(r.shipmentId).replace(/_(first|\d{4}-\d{2}_[1-4])$/, "")) })).catch(() => {});
  }
  return { ...out, mailStatus };
}

// The customer's "shipped" mail for a delivery (claimed by shipShipment, so sent once).
async function sendSubscriptionShippedMail(db, { shipmentId, to, kind, month, seq, method, trackingNumber, beans, shippedAt }, sendMail, log = console) {
  const { productNames } = require("./order-fulfillment");
  const names = await productNames();
  const which = kind === "first" ? "初回" : `${Number(String(month).slice(5))}月分・${seq}回目`;
  const contract = contractRef(String(shipmentId).replace(/_(first|\d{4}-\d{2}_[1-4])$/, ""));
  const message = notice.subscriptionShippedMail({ to, contract, which, beans: (beans || []).map((b) => names[b.sku] || b.sku), method, trackingNumber,
    shippedAt: shippedAt || Date.now() });
  return notice.deliver(db, `subscription_${shipmentId}`, message, sendMail, log);
}

// ---- Router (signed-in staff only; the actor is the server's record of the session, never taken from the request) ----
const enabled = (env) => staffAuth.configFrom(env).enabled;

function createRouter({ getDb, getStripe = () => null, notify = async () => {}, sendMail = async () => {}, onMailFailed = null, orderMails = null, env = process.env, clock = Date.now, log = console,
  limiter = createRateLimiter({ limit: 60, windowMs: 60 * 1000 }), loginLimiter } = {}) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (!enabled(env)) return res.status(404).end();
    if (!limiter(clientKey(req).key)) return res.status(429).json({ error: "RATE_LIMITED" });
    return next();
  });
  const auth = staffAuth.createAuth({ getDb, sendMail, env, clock, log, linkPath: PAGE_PATH, ...(loginLimiter ? { loginLimiter } : {}) });
  router.use(auth.router);
  router.use(auth.guard);
  const handle = (fn) => async (req, res) => {
    try {
      const result = await fn(req.body || {}, req, req.staff.actor);
      if (result?.notify && result.applied !== false) {
        // The shop is told (contract number, delivery and beans only; no personal details). A failed mail never undoes
        // the hold: the work list shows it too.
        try { await notify({ type: result.review ? "inventory_inconsistency" : "out_of_stock", shipmentId: result.shipmentId,
          ref: contractRef(String(result.shipmentId).replace(/_(first|\d{4}-\d{2}_[1-4])$/, "")), shortSkus: result.shortSkus || [] }); } catch (error) {
          log.error("Fulfillment notice failed:", error.message);
        }
      }
      const { notify: _n, ...out } = result || {};
      return res.json(out);
    } catch (error) {
      if (error instanceof FulfillmentError) return res.status(error.status).json({ error: error.code, detail: error.detail ?? null });
      log.error("Fulfillment failed:", error.message);
      return res.status(500).json({ error: "FULFILLMENT_FAILED" });
    }
  };
  router.get("/work", handle((_b, req) => workList(getDb(), { from: req.query.from, to: req.query.to }, { now: clock() })));
  // The address: only for a signed-in staff member (checked above, on the server), only for a delivery being prepared or
  // shipped. Who looked at which delivery, and when, is recorded (never the address itself).
  router.get("/label/:shipmentId", handle(async (_b, req, actor) => {
    const label = await shippingLabel(getDb(), req.params.shipmentId);
    await getDb().collection(LABEL_VIEWS).add({ shipmentId: label.shipmentId, ref: label.ref, by: actor, at: new Date(clock()) });
    return label;
  }));
  router.post("/prepare", handle((b, _r, actor) => prepareShipment(getDb(), { shipmentId: b.shipmentId, skus: b.skus, requestId: b.requestId, actor }, { now: clock() })));
  router.post("/ship", handle((b, _r, actor) => shipShipmentAndNotify(getDb(),
    { shipmentId: b.shipmentId, requestId: b.requestId, trackingNumber: b.trackingNumber, method: b.method, actor },
    { sendMail, log, now: clock(), onMailFailed })));
  // A failed "shipped" mail, sent again by staff (only from "failed", once).
  router.post("/resend-mail", handle(async (b) => {
    const snap = SHIPMENT_ID_RE.test(String(b.shipmentId || "")) ? await getDb().collection(records.SHIPMENTS).doc(b.shipmentId).get() : null;
    if (!snap?.exists || snap.data().status !== "shipped") fail("UNKNOWN_SHIPMENT", 404);
    if (!(await notice.claimRetry(getDb(), `subscription_${b.shipmentId}`))) fail("MAIL_NOT_FAILED", 409);
    const s = snap.data();
    const contract = (await getDb().collection(records.SUBS).doc(s.subscriptionId).get()).data() || {};
    return { shipmentId: b.shipmentId, mailStatus: await sendSubscriptionShippedMail(getDb(), { shipmentId: b.shipmentId, to: String(contract.email || "").trim(),
      kind: s.kind, month: s.month || null, seq: s.seq ?? null, method: s.shippingMethod, trackingNumber: s.trackingNumber, beans: s.beans || [],
      shippedAt: s.shippedAt || null }, sendMail, log) };
  }));
  router.post("/hold", handle((b, _r, actor) => holdShipment(getDb(), { shipmentId: b.shipmentId, requestId: b.requestId, reason: b.reason, actor }, { now: clock() })));
  router.post("/resume", handle((b, _r, actor) => resumeShipment(getDb(), { shipmentId: b.shipmentId, requestId: b.requestId, actor }, { now: clock() })));
  // A cancellation the customer asked for by email (server/coffee-subscription-email-cancel.js; loaded here, after this
  // module, because it builds on coffee-subscription-stripe.js, which uses this one).
  require("./coffee-subscription-email-cancel").addRoutes(router, { getDb, getStripe, sendMail, env, clock, log });
  // Store orders on the same page, behind the same staff sign-in (server/order-fulfillment.js).
  require("./order-fulfillment").addRoutes(router, { getDb, sendMail, clock, log, onMailFailed });
  // メールを送信せずに対応完了 (server/order-completion.js, 2026-12-16): no mail sender is passed.
  require("./order-completion").addRoutes(router, { getDb, clock, log });
  // 禅の深煎り: the bean, its description and the sellable bags (server/zen-roast.js, 2026-12-16).
  require("./zen-roast").addRoutes(router, { getDb, clock, log });
  // Each order's notices (the shop's mail, the customer's receipt): state, send again, confirmed (server/order-mails.js).
  if (orderMails) orderMails.addRoutes(router);
  // 商品の販売状態 (販売中・売り切れ・COMING SOON) and roasted stock, behind the same staff sign-in (server/sale-status.js).
  require("./sale-status").addRoutes(router, { getDb, clock, log });
  // 豆の在庫台帳（生豆・焙煎・店舗用・オンライン用）, behind the same sign-in; changes by the owner only (server/bean-ops.js).
  require("./bean-ops").addRoutes(router, { getDb, clock, log, env });
  // 商品の非公開・再公開・価格 (server/product-settings.js), the CEO only.
  require("./product-settings").addRoutes(router, { getDb, clock, log });
  // ChatGPT との接続 (server/mcp-oauth.js): the CEO approves a connection with a fresh passkey sign-in, lists and ends them.
  require("./mcp-oauth").addAdminRoutes(router, { getDb, clock, log, env });
  return router;
}

module.exports = { PATH, PAGE_PATH, OPS, contractRef, LABEL_VIEWS, SHIPPING_METHOD, SUBSCRIPTION_METHODS, sendSubscriptionShippedMail, shipShipmentAndNotify, BAGS_PER_DELIVERY, HOLD_REASONS, OPEN_STATES, FulfillmentError, beanOf, beanSkus, validBeans, blockers, readRelease,
  prepareShipment, shipShipment, holdShipment, resumeShipment, workList, stockView, shippingLabel, enabled, createRouter };
