"use strict";

// Store orders (one-time purchases) on the shop's shipping page (2026-11-21), next to 珈琲の定期便. The orders are the
// paid records written from Stripe's signed payment_intent.succeeded (server/orders.js, orders/{paymentIntentId});
// this module only adds how each one leaves the shop:
//   orders/{pi}.fulfillment = { status: new|preparing|shipped|held, method, trackingNumber, holdReason, … }
// Rules:
//  - stock is NOT touched here: a store order's bags were settled when it was paid (server/inventory.js), so shipping
//    never takes them again (珈琲の定期便 keeps its own reserve-then-ship stock steps);
//  - only a paid order may be prepared or shipped (status paid, or partially_refunded with a visible warning); a
//    refunded one never;
//  - every action runs once per request id, in one transaction with the order (orderFulfillmentOps/{requestId});
//  - "shipped" claims the customer's mail in the same transaction (server/shipping-notice.js), so it is sent once;
//  - the customer's name is shown to signed-in staff; the street address only on request, and each look is recorded.

const notice = require("./shipping-notice");
const plan = require("./coffee-subscription-plan");
const { CALENDAR } = require("./coffee-subscription-calendar");

const ORDERS = "orders";
const OPS = "orderFulfillmentOps";
const ADDRESS_VIEWS = "orderAddressViews";
const STATES = ["new", "preparing", "shipped", "held"];
const HOLD_REASONS = ["CUSTOMER_REQUEST", "ADDRESS_CHECK", "PAYMENT_CHECK", "OUT_OF_STOCK", "OTHER"];
const ORDER_ID_RE = /^pi_[A-Za-z0-9]{8,80}$/;
const REQUEST_RE = /^[A-Za-z0-9_-]{12,100}$/;
// The shop aims to ship the day after the order and promises within 3 working days (CEO 2026-11-21; 3 working days by
// the same calendar as 珈琲の定期便's first delivery).
const PROMISED_WORKING_DAYS = 3;
// Orders paid before this page existed (JST day) were shipped by hand: they are listed under "all" only, as earlier
// orders, and nothing can be done to them here (so no customer gets a late "shipped" mail). Lower it to take an earlier,
// still unshipped order in.
const ORDERS_FROM_DAY = "2026-11-21";
const isEarlier = (order) => jstDay(toMs(order.paidAt)) < ORDERS_FROM_DAY;

class OrderFulfillmentError extends Error {
  constructor(code, status = 400, detail = null) { super(code); this.code = code; this.status = status; this.detail = detail; }
}
const fail = (code, status, detail) => { throw new OrderFulfillmentError(code, status, detail); };
const ref = (id) => `R-${String(id).replace(/^pi_/, "").slice(-8).toUpperCase()}`;
const stateOf = (order) => (STATES.includes(order?.fulfillment?.status) ? order.fulfillment.status : "new");
const toMs = (v) => (v && typeof v.toMillis === "function" ? v.toMillis() : v instanceof Date ? v.getTime() : Number(v) || 0);
const jstDay = (ms) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10);
const nextDay = (day) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };

// Why an order may not be prepared or shipped now (empty: it may). A warning does not block.
function blockers(order) {
  if (!order) return ["UNKNOWN_ORDER"];
  if (isEarlier(order)) return ["EARLIER_ORDER"];
  if (order.status === "refunded") return ["REFUNDED"];
  if (!["paid", "partially_refunded"].includes(order.status)) return ["NOT_PAID"];
  return [];
}
const warnings = (order) => (order?.status === "partially_refunded" ? ["PARTIALLY_REFUNDED"] : []);

// Product names for the mail (the store's own titles; the id if the store data cannot be read).
let names = null;
async function productNames() {
  if (names) return names;
  try {
    const { PRODUCT_DATA, ZEN_ROAST_NAME } = await import("../src/productData.js");
    // 禅の深煎り: 「閻魔 禅の深煎り」 in orders and mails, never the bean (it can change after an order).
    names = Object.fromEntries(Object.values(PRODUCT_DATA).flat().filter((p) => p && p.id).map((p) => [p.id, p.zenRoast ? ZEN_ROAST_NAME.ja : p.title?.ja || p.id]));
    // Orders of an earlier 「今、飲んでほしい珈琲」 coffee (enma-featured-X, not in the store any more) keep their coffee's name.
    const { featuredSkuOf } = require("./featured");
    for (const p of PRODUCT_DATA.enma || []) if (p?.id && !p.featuredFrom && !names[featuredSkuOf(p.id)]) names[featuredSkuOf(p.id)] = p.title?.ja || p.id;
  } catch {
    names = {};
  }
  return names;
}

// ---- One action, once per request id --------------------------------------------------------------------------
async function operate(db, { action, orderId, requestId, actor, method = null, tracking = null, reason = null }, now, step) {
  if (!ORDER_ID_RE.test(String(orderId || ""))) fail("INVALID_ORDER");
  if (!REQUEST_RE.test(String(requestId || ""))) fail("INVALID_REQUEST_ID");
  const print = JSON.stringify([action, orderId, method, tracking, reason]);
  const opRef = db.collection(OPS).doc(requestId);
  const orderRef = db.collection(ORDERS).doc(orderId);
  const records = require("./coffee-subscription-records");
  return records.retryOnContention(() => db.runTransaction(async (tx) => {
    const op = await tx.get(opRef);
    if (op.exists) {
      if (op.data().print !== print) fail("REQUEST_ID_CONFLICT", 409);
      return { ...op.data().result, applied: false, replay: true };
    }
    const snap = await tx.get(orderRef);
    if (!snap.exists) fail("UNKNOWN_ORDER", 404);
    const result = await step({ tx, orderRef, order: snap.data(), now, actor });
    if (result.applied !== false) {
      const { mail: _mail, ...stored } = result; // the mail's recipient is never kept in the request record
      tx.create(opRef, { action, orderId, print, actor, result: stored, at: new Date(now) });
    }
    return result;
  }));
}

const patch = (order, fields, now, actor) => ({ fulfillment: { ...(order.fulfillment || {}), ...fields, updatedAt: new Date(now), updatedBy: actor } });

async function prepareOrder(db, { orderId, requestId, actor }, { now = Date.now() } = {}) {
  return operate(db, { action: "prepare", orderId, requestId, actor }, now, async ({ tx, orderRef, order }) => {
    const state = stateOf(order);
    if (state === "preparing") return { orderId, status: "preparing", applied: false };
    if (state !== "new") fail("INVALID_STATE", 409, state);
    const blocked = blockers(order);
    if (blocked.length) fail("NOT_SHIPPABLE", 409, blocked);
    tx.update(orderRef, patch(order, { status: "preparing", preparedAt: new Date(now), preparedBy: actor }, now, actor));
    return { orderId, status: "preparing" };
  });
}

// Shipped: the method (and tracking number if any) recorded, the customer's mail claimed in the same transaction.
async function shipOrder(db, { orderId, requestId, actor, method, trackingNumber = null }, { now = Date.now() } = {}) {
  const m = (() => { try { return notice.validMethod(method); } catch (e) { return fail(e.code); } })();
  const t = (() => { try { return notice.validTracking(trackingNumber); } catch (e) { return fail(e.code); } })();
  return operate(db, { action: "ship", orderId, requestId, actor, method: m, tracking: t }, now, async ({ tx, orderRef, order }) => {
    const state = stateOf(order);
    if (state === "shipped") return { orderId, status: "shipped", applied: false };
    if (!["new", "preparing"].includes(state)) fail("INVALID_STATE", 409, state);
    const blocked = blockers(order);
    if (blocked.length) fail("NOT_SHIPPABLE", 409, blocked);
    const claim = await notice.readClaim(tx, db, `order_${orderId}`);
    const email = String(order.customer?.email || "").trim();
    const live = order.livemode === true;
    const mail = !email ? "no_email" : !live ? "skipped_test" : claim.exists ? "already" : "sending";
    claim.create({ kind: "order", orderId, status: mail === "sending" ? "sending" : mail });
    tx.update(orderRef, patch(order, { status: "shipped", method: m, trackingNumber: t, shippedAt: new Date(now), shippedBy: actor }, now, actor));
    return { orderId, status: "shipped", method: m, trackingNumber: t, mail: mail === "sending" ? { to: email, order } : null, mailStatus: mail };
  });
}

async function holdOrder(db, { orderId, requestId, actor, reason }, { now = Date.now() } = {}) {
  if (!HOLD_REASONS.includes(reason)) fail("INVALID_REASON");
  return operate(db, { action: "hold", orderId, requestId, actor, reason }, now, async ({ tx, orderRef, order }) => {
    const state = stateOf(order);
    if (state === "held" && order.fulfillment?.holdReason === reason) return { orderId, status: "held", applied: false };
    if (!["new", "preparing", "held"].includes(state)) fail("INVALID_STATE", 409, state);
    tx.update(orderRef, patch(order, { status: "held", holdReason: reason, heldAt: new Date(now) }, now, actor));
    return { orderId, status: "held", holdReason: reason };
  });
}

async function resumeOrder(db, { orderId, requestId, actor }, { now = Date.now() } = {}) {
  return operate(db, { action: "resume", orderId, requestId, actor }, now, async ({ tx, orderRef, order }) => {
    const state = stateOf(order);
    if (state === "new") return { orderId, status: "new", applied: false };
    if (!["held", "preparing"].includes(state)) fail("INVALID_STATE", 409, state);
    tx.update(orderRef, patch(order, { status: "new", holdReason: null }, now, actor));
    return { orderId, status: "new" };
  });
}

// A tracking number for an order already shipped (2026-12-05, from the chat): registered once per request id, never on an
// order that is not shipped. The customer hears of it once per number, and only when it adds something:
//  - the shipped mail was sent → a 「お問い合わせ番号のお知らせ」 (or 「訂正」 when it replaces a number sent before) mail,
//    claimed in the same transaction (shippingMails/order_{pi}_t_{number}), so a repeat never mails twice;
//  - the shipped mail failed or is still being sent → no second mail: the shipped mail, sent again, carries the new number;
//  - a test order, no email, or notify false → recorded only.
// A different number already on the order is replaced only with replace: true (the CEO's correction); the earlier one is kept.
// One claim per number registered, numbered in order (A → B → A again is a third mail, not "already sent"); the current one
// is kept on the order (fulfillment.trackingMailKey) for a resend.
const trackingKey = (orderId, compact, seq = 1) => `order_${orderId}_t_${compact}_${seq}`;
async function addTracking(db, { orderId, requestId, actor, trackingNumber, method = null, replace = false, notify = true }, { now = Date.now() } = {}) {
  const m = method === null || method === undefined ? null : (() => { try { return notice.validMethod(method); } catch (e) { return fail(e.code); } })();
  const t = (() => { try { return notice.validTracking(trackingNumber); } catch (e) { return fail(e.code); } })();
  if (!t) fail("INVALID_TRACKING_NUMBER");
  const compact = notice.compactTracking(t);
  return operate(db, { action: "tracking", orderId, requestId, actor, method: m, tracking: t, reason: `${replace === true}|${notify !== false}` }, now, async ({ tx, orderRef, order }) => {
    const state = stateOf(order);
    if (state !== "shipped") fail("NOT_SHIPPED", 409, isEarlier(order) ? "EARLIER_ORDER" : state);
    const f = order.fulfillment || {};
    const before = f.trackingNumber || null;
    const sameNumber = before && notice.compactTracking(before) === compact;
    if (sameNumber && (!m || m === f.method)) return { orderId, status: "shipped", method: f.method, trackingNumber: before, applied: false, mailStatus: null, unchanged: true };
    if (before && !sameNumber && replace !== true) fail("TRACKING_ALREADY_SET", 409, { trackingNumber: before });
    const shippedClaim = await notice.readClaim(tx, db, `order_${orderId}`);
    const seq = (f.trackingMailSeq || 0) + 1;
    const key = trackingKey(orderId, compact, seq);
    const claim = await notice.readClaim(tx, db, key);
    // 「訂正」 only when the customer was told the earlier number: by its own mail, or by the shipped mail that carried it.
    const told = (st) => st === "sent" || st === "sending";
    const knewBefore = Boolean(before) && (f.trackingMailKey
      ? told((await notice.readClaim(tx, db, f.trackingMailKey)).status)
      : told(shippedClaim.status));
    const email = String(order.customer?.email || "").trim();
    const live = order.livemode === true;
    let mail;
    // An order completed without mail (server/order-completion.js) never mails the customer afterwards either.
    if (notify === false || sameNumber || f.completedWithoutMail) mail = "not_requested";
    else if (!email) mail = "no_email";
    else if (!live) mail = "skipped_test";
    else if (shippedClaim.exists && ["failed", "sending"].includes(shippedClaim.status)) mail = shippedClaim.status === "failed" ? "with_shipped_mail_resend" : "shipped_mail_pending";
    else if (claim.exists) mail = "already";
    else mail = "sending";
    if (mail === "sending" || mail === "no_email" || mail === "skipped_test") claim.create({ kind: "order_tracking", orderId, status: mail === "sending" ? "sending" : mail });
    const kind = before && !sameNumber && knewBefore ? "correction" : "later";
    const claimed = mail === "sending" || mail === "no_email" || mail === "skipped_test";
    tx.update(orderRef, patch(order, { trackingNumber: t, ...(m ? { method: m } : {}), trackingAddedAt: new Date(now), trackingAddedBy: actor,
      ...(claimed ? { trackingMailKey: key, trackingMailSeq: seq, trackingMailKind: kind } : {}),
      ...(before && !sameNumber ? { previousTrackingNumbers: [...(f.previousTrackingNumbers || []), before] } : {}) }, now, actor));
    return { orderId, status: "shipped", method: m || f.method, trackingNumber: t, previousTrackingNumber: before && !sameNumber ? before : null, mailKind: kind,
      mailKey: claimed ? key : null,
      mail: mail === "sending" ? { to: email, key, kind, trackingNumber: t, method: m || f.method } : null, mailStatus: mail };
  });
}

// The mail claimed by shipOrder, sent after its transaction (or a failed one sent again by staff).
// tracking: "later" / "correction" for addTracking's mail (key: its own claim).
// trackingNumber / method: as the transaction wrote them (not a later read, which another change could have overtaken).
async function sendShippedMail(db, { orderId, to, order, tracking = null, key = null, trackingNumber, method }, sendMail, log) {
  const n = await productNames();
  const { CATALOG } = require("./catalog");
  const { BASE_CATALOG } = require("./catalog");
  const { sourceOfFeaturedSku } = require("./featured");
  // An earlier featured coffee's SKU is no longer in the catalogue: its kind is its coffee's (beans → 袋).
  const items = (order.items || []).map((i) => ({ name: n[i.id] || i.id, quantity: i.quantity, kind: CATALOG[i.id]?.kind || BASE_CATALOG[sourceOfFeaturedSku(i.id)]?.kind || "other" }));
  const f = order.fulfillment || {};
  // The day it was marked shipped (a mail sent again by staff keeps that day).
  const message = notice.orderShippedMail({ to, ref: ref(orderId), items, method: method ?? f.method,
    trackingNumber: trackingNumber === undefined ? f.trackingNumber : trackingNumber, shippedAt: f.shippedAt || Date.now(),
    english: String(order.countryCode || "JP").toUpperCase() !== "JP", tracking });
  return notice.deliver(db, key || `order_${orderId}`, message, sendMail, log);
}

// Tracking added, then its claimed mail sent (the order as it is now, so the mail carries the number just registered).
async function addTrackingAndNotify(db, input, { sendMail, log = console, now = Date.now(), onMailFailed = null } = {}) {
  const r = await addTracking(db, input, { now });
  let mailStatus = r.mailStatus || null;
  if (r.mail) {
    const fresh = (await db.collection(ORDERS).doc(r.orderId).get()).data();
    mailStatus = await sendShippedMail(db, { orderId: r.orderId, to: r.mail.to, order: fresh, tracking: r.mail.kind, key: r.mail.key,
      trackingNumber: r.mail.trackingNumber, method: r.mail.method }, sendMail, log);
    if (mailStatus === "failed" && onMailFailed) await Promise.resolve(onMailFailed({ kind: "order", id: r.orderId, ref: ref(r.orderId) })).catch(() => {});
  }
  const { mail: _m, ...out } = r;
  return { ...out, mailStatus };
}

// A failed mail of this order sent again, once: the shipped mail, else the mail of its current tracking number.
// Each claim moves from "failed" to "sending" in a transaction first, so two resends never mail twice.
async function resendOrderMail(db, { orderId }, { sendMail, log = console } = {}) {
  if (!ORDER_ID_RE.test(String(orderId || ""))) fail("INVALID_ORDER");
  const order = (await db.collection(ORDERS).doc(orderId).get()).data();
  if (!order) fail("UNKNOWN_ORDER", 404);
  // Completed without mail (server/order-completion.js): no mail of this order is ever sent again.
  if (order.fulfillment?.completedWithoutMail) fail("MAIL_NOT_FAILED", 409);
  const to = String(order.customer?.email || "").trim();
  if (await notice.claimRetry(db, `order_${orderId}`)) {
    return { orderId, mail: "shipped", mailStatus: await sendShippedMail(db, { orderId, to, order }, sendMail, log) };
  }
  const f = order.fulfillment || {};
  if (f.trackingMailKey && await notice.claimRetry(db, f.trackingMailKey)) {
    return { orderId, mail: "tracking", mailStatus: await sendShippedMail(db, { orderId, to, order, tracking: f.trackingMailKind || "later", key: f.trackingMailKey }, sendMail, log) };
  }
  return fail("MAIL_NOT_FAILED", 409);
}

// Shipped, then the claimed mail sent: the one way an order is marked shipped (the shop's page and Factory alike).
// onMailFailed is told when the customer's mail could not be sent (the shop is notified; the parcel stays shipped).
async function shipOrderAndNotify(db, { orderId, requestId, actor, method, trackingNumber }, { sendMail, log = console, now = Date.now(), onMailFailed = null } = {}) {
  const r = await shipOrder(db, { orderId, requestId, actor, method, trackingNumber }, { now });
  let mailStatus = r.mailStatus || null;
  if (r.mail) {
    const fresh = (await db.collection(ORDERS).doc(r.orderId).get()).data();
    mailStatus = await sendShippedMail(db, { orderId: r.orderId, to: r.mail.to, order: fresh }, sendMail, log);
    if (mailStatus === "failed" && onMailFailed) await Promise.resolve(onMailFailed({ kind: "order", id: r.orderId, ref: ref(r.orderId) })).catch(() => {});
  }
  const { mail: _m, ...out } = r;
  return { ...out, mailStatus };
}

// ---- The work list (names yes, street addresses no) -----------------------------------------------------------
async function workList(db, { view = "open" } = {}, { now = Date.now() } = {}) {
  if (!["open", "shipped", "all"].includes(view)) fail("INVALID_VIEW");
  const snaps = await db.collection(ORDERS).orderBy("paidAt", "desc").limit(200).get();
  const all = snaps.docs.map((d) => ({ id: d.id, ...d.data() }));
  const mails = await notice.mailStatus(db, all.filter((o) => stateOf(o) === "shipped").map((o) => `order_${o.id}`));
  // The order's own notices (the shop's "new order" mail, the customer's receipt; server/order-mails.js). Never stops the list.
  let notices = {};
  try { notices = await require("./order-mails").statusFor(db, all.map((o) => ({ id: o.id, paidAt: o.paidAt, livemode: o.livemode === true }))); } catch { notices = {}; }
  const rows = all.map((o) => {
    const paidDay = jstDay(toMs(o.paidAt));
    const state = stateOf(o);
    let shipBy = null;
    try { shipBy = plan.workingDayAfter(paidDay, PROMISED_WORKING_DAYS, CALENDAR); } catch { shipBy = null; }
    const f = o.fulfillment || {};
    return {
      orderId: o.id, ref: ref(o.id), paidAt: toMs(o.paidAt), paymentStatus: o.status, livemode: o.livemode === true,
      amount: o.amount, shipping: o.shipping, amountRefunded: o.amountRefunded || 0, countryCode: o.countryCode || "",
      items: (o.items || []).map((i) => ({ id: i.id, quantity: i.quantity })),
      name: o.customer?.name || "", prefecture: o.customer?.address?.state || "", city: o.customer?.address?.city || "",
      status: state, method: f.method || null, trackingNumber: f.trackingNumber || null, holdReason: f.holdReason || null,
      shippedAt: f.shippedAt ? toMs(f.shippedAt) : null, mail: state === "shipped" ? mails[`order_${o.id}`] || null : null,
      aimDay: nextDay(paidDay), shipBy, late: state !== "shipped" && !isEarlier(o) && Boolean(shipBy) && jstDay(now) > shipBy,
      blockers: blockers(o), warnings: warnings(o), notice: notices[o.id] || null,
      // メールを送信せずに対応完了 (server/order-completion.js): when, by whom (no mail was sent).
      completed: f.completedWithoutMail ? { at: toMs(f.completedWithoutMail.at), by: f.completedWithoutMail.by, source: f.completedWithoutMail.source || null } : null,
    };
  });
  const shown = rows.filter((r) => view === "all" || (!r.blockers.includes("EARLIER_ORDER")
    && (view === "shipped" ? r.status === "shipped" : r.status !== "shipped" && !r.blockers.includes("REFUNDED"))));
  const counts = Object.fromEntries(STATES.map((s) => [s, rows.filter((r) => r.status === s && !r.blockers.includes("EARLIER_ORDER")).length]));
  return { orders: shown, counts, refundedOpen: rows.filter((r) => r.status !== "shipped" && r.blockers.includes("REFUNDED")).length };
}

// The address of one order, for its label: staff only, each look recorded (never the address itself).
async function orderAddress(db, orderId, actor, now = Date.now()) {
  if (!ORDER_ID_RE.test(String(orderId || ""))) fail("INVALID_ORDER");
  const snap = await db.collection(ORDERS).doc(orderId).get();
  if (!snap.exists) fail("UNKNOWN_ORDER", 404);
  const c = snap.data().customer || {};
  await db.collection(ADDRESS_VIEWS).add({ orderId, by: actor, at: new Date(now) });
  return { orderId, ref: ref(orderId), name: c.name || "", phone: c.phone || "", email: c.email || "", address: c.address || {}, countryCode: snap.data().countryCode || "" };
}

// ---- Routes (mounted by coffee-subscription-fulfillment.js after its staff sign-in check) ------------------------
function addRoutes(router, { getDb, sendMail, clock, log, onMailFailed = null }) {
  const handle = (fn) => async (req, res) => {
    try {
      return res.json(await fn(req.body || {}, req, req.staff.actor));
    } catch (error) {
      if (error instanceof OrderFulfillmentError) return res.status(error.status).json({ error: error.code, detail: error.detail ?? null });
      log.error("Order fulfillment failed:", String(error?.message || "").slice(0, 120));
      return res.status(500).json({ error: "FULFILLMENT_FAILED" });
    }
  };
  router.get("/orders", handle((_b, req) => workList(getDb(), { view: String(req.query.view || "open") }, { now: clock() })));
  router.get("/orders/:orderId/address", handle((_b, req, actor) => orderAddress(getDb(), req.params.orderId, actor, clock())));
  router.post("/orders/prepare", handle((b, _r, actor) => prepareOrder(getDb(), { orderId: b.orderId, requestId: b.requestId, actor }, { now: clock() })));
  router.post("/orders/hold", handle((b, _r, actor) => holdOrder(getDb(), { orderId: b.orderId, requestId: b.requestId, reason: b.reason, actor }, { now: clock() })));
  router.post("/orders/resume", handle((b, _r, actor) => resumeOrder(getDb(), { orderId: b.orderId, requestId: b.requestId, actor }, { now: clock() })));
  router.post("/orders/ship", handle((b, _r, actor) => shipOrderAndNotify(getDb(),
    { orderId: b.orderId, requestId: b.requestId, actor, method: b.method, trackingNumber: b.trackingNumber },
    { sendMail, log, now: clock(), onMailFailed })));
  // A failed shipping mail, sent again (only from "failed", once).
  router.post("/orders/resend-mail", handle(async (b) => resendOrderMail(getDb(), { orderId: b.orderId }, { sendMail, log })));
}

module.exports = { ORDERS_FROM_DAY, ORDERS, OPS, ADDRESS_VIEWS, STATES, HOLD_REASONS, OrderFulfillmentError, blockers, stateOf, prepareOrder, shipOrder, holdOrder,
  resumeOrder, sendShippedMail, shipOrderAndNotify, addTracking, addTrackingAndNotify, resendOrderMail, trackingKey, isEarlier, workList, orderAddress, addRoutes, ref, productNames };
