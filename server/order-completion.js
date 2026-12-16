"use strict";

// メールを送信せずに対応完了（2026-12-16）: closes a store order that was already dealt with outside the shop's own tools
// (shipped and received, or settled with the customer another way), with no mail to anyone. One transaction:
//  - orders/{pi}.fulfillment: shipped, with completedWithoutMail (who, when, note). A shipping method or tracking number is
//    recorded only when it is known; none is ever made up (method and trackingNumber stay null otherwise);
//  - orderMails/{pi}: the shop's new-order notice and the customer's receipt marked "checked" (closed, never sent), the
//    record created when the order has none (an order from before the notice records: "legacy");
//  - shippingMails/order_{pi}: the customer's shipped mail closed as "not_requested" when there is none, or when the earlier
//    one failed, so no resend can send it later;
//  - orderCompletions/{pi}: the history (once per order: a second completion is answered "already completed", nothing changes);
//  - orderFulfillmentOps/{requestId}: the request, so a repeated request returns its first answer.
// It holds no mail sender: nothing here can send a mail. Payments, sales records, stock, coupons and 珈琲の定期便 are never
// written (the order's payment fields are only read). The daily 【要確認】 check, the admin page's 対応が必要 list and
// ChatGPT's get_orders then show the order as done: it is shipped (not late) and its notices are closed.

const of = require("./order-fulfillment");
const om = require("./order-mails");
const notice = require("./shipping-notice");

const COMPLETIONS = "orderCompletions";
const ORDER_ID_RE = /^pi_[A-Za-z0-9]{8,80}$/;
const REQUEST_RE = /^[A-Za-z0-9_-]{12,100}$/;
const SOURCES = ["admin", "mcp", "approved"];
const toMs = (v) => (v && typeof v.toMillis === "function" ? v.toMillis() : v instanceof Date ? v.getTime() : Number(v) || 0);
const fail = (code, status = 400, detail = null) => { throw new of.OrderFulfillmentError(code, status, detail); };
// One line of plain text (control characters become spaces), at most 300 characters.
const cleanNote = (v) => [...String(v ?? "")].map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? " " : c)).join("").trim().slice(0, 300);

// Orders completed by the CEO's instruction in this request (2026-12-16): all three handled and received, no mail to the
// customer or the shop. Applied once after deploy (server/index.js), by order number, with the same function as the
// admin page and ChatGPT (each is completed once; a repeat changes nothing).
const APPROVED_COMPLETIONS = Object.freeze([
  { ref: "R-2EHK2W1Y", note: "CEO 2026-12-16: 対応済み・商品受取済み。メール送信なしで完了" },
  { ref: "R-3C7CW5FG", note: "CEO 2026-12-16: 対応済み・商品受取済み。メール送信なしで完了" },
  { ref: "R-08SIWGIX", note: "CEO 2026-12-16: 対応済み・商品受取済み。メール送信なしで完了" },
]);

// The notice states that close without a mail. "sending" is a mail being handed over right now: refused (try again in a
// minute), so a completion never claims a mail that is on its way.
const CLOSEABLE = ["pending", "failed", "uncertain", "gave_up", "legacy"];
const STALE_SENDING_MS = 15 * 60 * 1000;

async function completeWithoutMail(db, { orderId, requestId, actor, note = "", method = null, source = "admin" }, { now = Date.now() } = {}) {
  if (!ORDER_ID_RE.test(String(orderId || ""))) fail("INVALID_ORDER");
  if (!REQUEST_RE.test(String(requestId || ""))) fail("INVALID_REQUEST_ID");
  if (!SOURCES.includes(source)) fail("INVALID_ARGUMENTS");
  const m = method === null || method === undefined || method === "" ? null : (() => { try { return notice.validMethod(method); } catch (e) { return fail(e.code); } })();
  const memo = cleanNote(note);
  const print = JSON.stringify(["complete_without_mail", orderId, m, memo]);
  const opRef = db.collection(of.OPS).doc(requestId);
  const orderRef = db.collection(of.ORDERS).doc(orderId);
  const doneRef = db.collection(COMPLETIONS).doc(orderId);
  const mailsRef = db.collection(om.MAILS).doc(orderId);
  const cutRef = db.collection(om.SETTINGS).doc("cutover");
  return require("./coffee-subscription-records").retryOnContention(() => db.runTransaction(async (tx) => {
    // Every read first (a transaction writes only after its reads).
    const [op, orderSnap, done, mailSnap, cut] = await Promise.all([tx.get(opRef), tx.get(orderRef), tx.get(doneRef), tx.get(mailsRef), tx.get(cutRef)]);
    if (op.exists) {
      if (op.data().print !== print) fail("REQUEST_ID_CONFLICT", 409);
      return { ...op.data().result, applied: false, replay: true };
    }
    if (!orderSnap.exists) fail("UNKNOWN_ORDER", 404);
    const ref = of.ref(orderId);
    if (done.exists) {
      const d = done.data();
      return { orderId, ref, status: "completed", applied: false, alreadyCompleted: true, completedAt: toMs(d.at), completedBy: d.actor, mailsSent: 0 };
    }
    const order = orderSnap.data();
    if (order.status === "refunded") fail("NOT_COMPLETABLE", 409, ["REFUNDED"]);
    if (!["paid", "partially_refunded"].includes(order.status)) fail("NOT_COMPLETABLE", 409, ["NOT_PAID"]);
    const claim = await notice.readClaim(tx, db, `order_${orderId}`);
    // The mail of a tracking number registered earlier (order-fulfillment addTracking), closed the same way.
    const trackingKey = order.fulfillment?.trackingMailKey || null;
    const trackingRef = trackingKey ? db.collection(notice.MAILS).doc(trackingKey) : null;
    const trackingSnap = trackingRef ? await tx.get(trackingRef) : null;
    const shippedRef = db.collection(notice.MAILS).doc(`order_${orderId}`);
    const shippedSnap = claim.exists ? await tx.get(shippedRef) : null;

    // The order's notices: closed, never sent.
    const cutoverAt = cut.exists ? toMs(cut.data().at) : Infinity;
    const base = mailSnap.exists ? mailSnap.data() : om.initialRecord(orderId, order, { source: "completion", now, cutoverAt });
    const notices = {};
    const nextRec = { ...base };
    for (const k of om.KINDS) {
      const cur = base[k] || {};
      if (cur.status === "sending") fail("MAIL_SENDING", 409, [k]);
      if (CLOSEABLE.includes(cur.status)) {
        nextRec[k] = { ...cur, status: "checked", checkedBy: actor, checkedAt: new Date(now), checkedFrom: cur.status, nextAt: null, leaseUntil: null, completedWithoutMail: true };
      }
      notices[k] = nextRec[k].status;
    }
    nextRec.open = false;

    // The shipped mail (and a tracking mail): none is ever sent for this order from now on (a failed one is not resent).
    // A shipped mail is handed over right after its claim; one still "sending" after STALE_SENDING_MS was cut off (the
    // process stopped) and is closed as it is, otherwise the completion waits (MAIL_SENDING).
    const shippedMailBefore = claim.exists ? claim.status : null;
    const stillSending = (snap) => snap?.exists && snap.data().status === "sending" && now - toMs(snap.data().retriedAt || snap.data().createdAt) < STALE_SENDING_MS;
    if (stillSending(shippedSnap)) fail("MAIL_SENDING", 409, ["shipped"]);
    if (stillSending(trackingSnap)) fail("MAIL_SENDING", 409, ["tracking"]);

    // ---- writes ----
    const f = order.fulfillment || {};
    const before = { fulfillment: of.stateOf(order), notices: { admin: mailSnap.exists ? base.admin?.status || null : "none", customer: mailSnap.exists ? base.customer?.status || null : "none" },
      shippedMail: shippedMailBefore };
    const completion = { by: actor, at: new Date(now), source, note: memo || null, from: before.fulfillment };
    const fulfillment = of.stateOf(order) === "shipped"
      ? { ...f, completedWithoutMail: completion, updatedAt: new Date(now), updatedBy: actor }
      : { ...f, status: "shipped", method: m || f.method || null, trackingNumber: f.trackingNumber || null, shippedAt: f.shippedAt || null,
        holdReason: null, completedWithoutMail: completion, updatedAt: new Date(now), updatedBy: actor };
    tx.update(orderRef, { fulfillment });
    if (mailSnap.exists) tx.update(mailsRef, { admin: nextRec.admin, customer: nextRec.customer, open: false });
    else tx.create(mailsRef, { ...nextRec, open: false });
    const close = (snap) => ({ status: "not_requested", closedFrom: snap.data().status, closedAt: new Date(now), completedWithoutMail: true });
    if (!claim.exists) claim.create({ kind: "order", orderId, status: "not_requested", completedWithoutMail: true });
    else if (["failed", "sending"].includes(claim.status)) tx.update(shippedRef, close(shippedSnap));
    if (trackingSnap?.exists && ["failed", "sending"].includes(trackingSnap.data().status)) tx.update(trackingRef, close(trackingSnap));
    const result = { orderId, ref, status: "completed", fulfillment: "shipped", method: fulfillment.method || null, trackingNumber: fulfillment.trackingNumber || null,
      notices, shippedMail: claim.exists && !["failed", "sending"].includes(claim.status) ? claim.status : "not_requested", mailsSent: 0 };
    tx.create(doneRef, { orderId, ref, actor, source, note: memo || null, requestId, at: new Date(now), before, after: { notices, shippedMail: result.shippedMail } });
    tx.create(opRef, { action: "complete_without_mail", orderId, print, actor, result, at: new Date(now) });
    return { ...result, applied: true };
  }));
}

// The completions applied after deploy (APPROVED_COMPLETIONS): each order found by its number among the recent orders,
// completed once (the request id is fixed per order number, so a restart replays the first answer).
async function applyApprovedCompletions(db, { now = Date.now(), list = APPROVED_COMPLETIONS } = {}) {
  const snaps = await db.collection(of.ORDERS).orderBy("paidAt", "desc").limit(500).get();
  const results = [];
  for (const item of list) {
    // Live (production) orders only: the sandbox server never matches, and a test order can never be taken for one.
    const found = snaps.docs.filter((d) => of.ref(d.id) === item.ref && d.data().livemode === true);
    if (found.length !== 1) { results.push({ ref: item.ref, applied: false, reason: found.length ? "AMBIGUOUS" : "NOT_FOUND" }); continue; }
    try {
      const r = await completeWithoutMail(db, { orderId: found[0].id, requestId: `approved-completion-${item.ref}`, actor: "approved:ceo-2026-12-16",
        note: item.note, source: "approved" }, { now });
      results.push({ ref: item.ref, applied: r.applied === true, ...(r.applied ? {} : { reason: r.alreadyCompleted ? "ALREADY_COMPLETED" : "ALREADY_APPLIED" }),
        notices: r.notices || null, mailsSent: 0 });
    } catch (error) {
      results.push({ ref: item.ref, applied: false, reason: error.code || "FAILED", detail: error.detail || null });
    }
  }
  return results;
}

// The history, newest first (no customer data).
async function history(db, { limit = 50 } = {}) {
  const snaps = await db.collection(COMPLETIONS).orderBy("at", "desc").limit(Math.min(Math.max(limit, 1), 200)).get();
  return snaps.docs.map((d) => { const c = d.data(); return { ref: c.ref, at: toMs(c.at), actor: c.actor, source: c.source, note: c.note, before: c.before, after: c.after }; });
}

// Admin page routes (behind the staff sign-in, mounted with the order routes).
function addRoutes(router, { getDb, clock, log }) {
  const handle = (fn) => async (req, res) => {
    try { return res.json(await fn(req.body || {}, req, req.staff.actor)); } catch (error) {
      if (error instanceof of.OrderFulfillmentError) return res.status(error.status).json({ error: error.code, detail: error.detail ?? null });
      log.error("Order completion failed:", String(error?.message || "").slice(0, 120));
      return res.status(500).json({ error: "COMPLETION_FAILED" });
    }
  };
  router.post("/orders/complete-without-mail", handle((b, _r, actor) => completeWithoutMail(getDb(),
    { orderId: b.orderId, requestId: b.requestId, actor, note: b.note, method: b.method || null, source: "admin" }, { now: clock() })));
  router.get("/orders/completions", handle(() => history(getDb()).then((entries) => ({ entries }))));
}

module.exports = { COMPLETIONS, APPROVED_COMPLETIONS, CLOSEABLE, completeWithoutMail, applyApprovedCompletions, history, addRoutes };
