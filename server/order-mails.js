"use strict";

// Order notices (2026-12-05, after order R-2WTBMRN3's two mails were lost to a Gmail sign-in failure).
//
// Every paid store order gets one record, orderMails/{paymentIntentId}, with the shop's "new order" mail (admin) and the
// customer's receipt (customer) tracked on their own:
//   pending → sending → sent
//                     → failed (the mail certainly did not leave: retried automatically with a back-off) → … → gave_up
//                     → uncertain (it may have left: never sent again automatically; staff check Gmail's 送信済み)
//   skipped_test (Stripe test mode) · no_email (no address) · legacy (paid before this record existed: nothing is known
//   about its mails, staff check) · checked (staff confirmed it was sent another way)
// What starts it: Stripe's signed payment_intent.succeeded (server/index.js, right after the order is recorded), the
// customer's browser (/order-complete: only a hint of the receipt's language, and the order recorded from Stripe if the
// webhook is late) and a sweep every 2 minutes that also picks up any paid order without a record. So a closed tab, a
// late or repeated webhook, a restart or Gmail being down never loses a notice, and the record makes each mail go once:
//  - a mail is claimed (status sending, a lease) in a transaction before it is sent, so two runs never send it twice;
//  - a run that stopped while sending leaves it "sending"; when the lease runs out it becomes "uncertain", never resent;
//  - only an error that proves the message was not accepted (sign-in refused, no connection, a rejection by the server)
//    is retried.
// Nothing here touches payments, stock, coupons, shipping fees or 珈琲の定期便: the order record is read, never written.
// Staff see every order's notice state on the shipping page (passkey sign-in, no mail needed) and in ChatGPT's
// get_orders; the server's mail account is checked every 10 minutes and its state shown there as well.

const MAILS = "orderMails";
const SETTINGS = "orderMailSettings";
const HEALTH = "orderMailHealth";
const APPROVED = "orderMailApproved";
const DIGESTS = "orderMailDigests";
const ORDERS = "orders";
const KINDS = ["admin", "customer"];
const ADMIN_TO = "ryugecoffee@gmail.com, ryuka2452533@icloud.com";
const ORDER_ID_RE = /^pi_[A-Za-z0-9]{8,80}$/;

// Retried after 1, 5, 15, 30 minutes, 1, 2, 4, 8 hours, then every 12 hours; after 12 attempts (about 2.5 days) it stops
// as gave_up, which the shipping page and the daily check show.
const BACKOFF_MIN = [1, 5, 15, 30, 60, 120, 240, 480, 720, 720, 720, 720];
const MAX_ATTEMPTS = BACKOFF_MIN.length;
const LEASE_MS = 3 * 60 * 1000;
// The receipt waits this long for the browser's language hint (the admin mail never waits).
const CUSTOMER_HINT_WAIT_MS = 40 * 1000;
// Orders the sweep looks at (paid in the last N days) and the window the report covers.
const SWEEP_DAYS = 14;
const REPORT_DAYS = 60;
// An order whose admin mail has not gone this long after payment is listed as 未通知.
const OVERDUE_MS = 10 * 60 * 1000;
// Statuses that need nothing more.
const DONE = ["sent", "skipped_test", "no_email", "checked"];
const OPEN = ["pending", "sending", "failed"];
const NEEDS_STAFF = ["uncertain", "gave_up", "legacy"];

// Approved resends: an order whose mails are known not to have been sent (the evidence is in the pull request). Applied
// once (orderMailApproved/{ref} is created with the change), only to a record that is missing or legacy.
const APPROVED_RESENDS = Object.freeze([
  { ref: "R-2WTBMRN3", paidOn: "2026-12-05", kinds: ["admin", "customer"],
    evidence: "Render log 2026-12-05T01:59:39Z: both order-complete mails failed at AUTH PLAIN (535 5.7.8 EAUTH), so neither message was transmitted" },
]);

const toMs = (v) => (v && typeof v.toMillis === "function" ? v.toMillis() : v instanceof Date ? v.getTime() : Number(v) || 0);
const refOf = (id) => `R-${String(id).replace(/^pi_/, "").slice(-8).toUpperCase()}`;
const isOpen = (rec) => KINDS.some((k) => OPEN.includes(rec?.[k]?.status));
const cleanError = (error) => String(error?.code || error?.message || "ERROR").replace(/[^A-Za-z0-9_ .:-]/g, "").slice(0, 60);

// Did the SMTP server certainly not take the message? Then a retry cannot duplicate it. Anything else (a connection lost
// after the message was handed over, an unknown error) may have been delivered: "uncertain", never retried on its own.
const BEFORE_DATA = /^(CONN|EHLO|HELO|LHLO|STARTTLS|AUTH.*|MAIL FROM.*|RCPT TO.*)$/i;
function notAccepted(error) {
  if (!error) return false;
  if (error.notSent === true) return true; // the message could not even be put together
  const code = String(error.code || "");
  if (["EAUTH", "EDNS", "ECONFIG", "EENVELOPE", "ENOAUTH", "EOAUTH2"].includes(code)) return true;
  const response = Number(error.responseCode);
  if (Number.isFinite(response) && response >= 400) return true; // the server answered with a refusal
  if (["ECONNECTION", "ETIMEDOUT", "ESOCKET", "ETLS", "EPROTOCOL", "ECONNREFUSED", "ENOTFOUND"].includes(code)) {
    return BEFORE_DATA.test(String(error.command || "CONN"));
  }
  return false;
}

// ---- The record ------------------------------------------------------------------------------------------------------
function freshMail(status, nextAt) { return { status, attempts: 0, nextAt: nextAt ? new Date(nextAt) : null, leaseUntil: null, lastError: null, sentAt: null }; }

// What a new record holds for an order. cutoverAt: orders paid before it were notified (or not) by the earlier browser-only
// way, so nothing is known: "legacy", never sent automatically.
function initialRecord(orderId, order, { source, hints = {}, now, cutoverAt }) {
  const paidAt = toMs(order.paidAt);
  const live = order.livemode === true;
  const legacy = Number.isFinite(cutoverAt) && paidAt < cutoverAt;
  const email = String(order.customer?.email || "").trim();
  const hinted = Boolean(hints.lang);
  const admin = !live ? freshMail("skipped_test") : legacy ? freshMail("legacy") : freshMail("pending", now);
  const customer = !live ? freshMail("skipped_test") : legacy ? freshMail("legacy") : !email ? freshMail("no_email")
    : freshMail("pending", hinted ? now : Math.max(now, paidAt + CUSTOMER_HINT_WAIT_MS));
  const rec = { orderId, ref: refOf(orderId), paidAt: new Date(paidAt || now), livemode: live, source, hints: cleanHints(hints),
    createdAt: new Date(now), admin, customer };
  return { ...rec, open: isOpen(rec) };
}

function cleanHints(hints = {}) {
  const out = {};
  if (["ja", "en", "es"].includes(hints.lang)) out.lang = hints.lang;
  if (typeof hints.shippingMethod === "string" && /^[a-z_]{2,30}$/.test(hints.shippingMethod)) out.shippingMethod = hints.shippingMethod;
  return out;
}

async function cutover(db, now = Date.now()) {
  // The first start of this code fixes the moment from which orders are notified here. A minute later than the start,
  // so an order paid while the earlier server was still answering is never mailed by both (it is listed as legacy).
  const ref = db.collection(SETTINGS).doc("cutover");
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) return toMs(snap.data().at);
    const at = now + 60 * 1000;
    tx.create(ref, { at: new Date(at), createdAt: new Date(now) });
    return at;
  });
}

// Makes sure the order has its record (created once); hints only fill in what is missing. Returns the record or null
// when there is no such paid store order.
async function ensureRecord(db, orderId, { source = "webhook", hints = {}, now = Date.now(), cutoverAt } = {}) {
  if (!ORDER_ID_RE.test(String(orderId || ""))) return null;
  const orderRef = db.collection(ORDERS).doc(orderId);
  const ref = db.collection(MAILS).doc(orderId);
  return db.runTransaction(async (tx) => {
    const [orderSnap, snap] = await Promise.all([tx.get(orderRef), tx.get(ref)]);
    if (!orderSnap.exists) return null;
    if (snap.exists) {
      const rec = snap.data();
      const add = cleanHints(hints);
      const missing = Object.fromEntries(Object.entries(add).filter(([k]) => !rec.hints?.[k]));
      if (!Object.keys(missing).length) return rec;
      const update = { hints: { ...(rec.hints || {}), ...missing } };
      // The receipt was waiting for the language: it may go now.
      if (missing.lang && rec.customer?.status === "pending" && rec.customer.attempts === 0) update["customer.nextAt"] = new Date(now);
      tx.update(ref, update);
      return { ...rec, ...update };
    }
    const rec = initialRecord(orderId, orderSnap.data(), { source, hints, now, cutoverAt });
    tx.create(ref, rec);
    return rec;
  });
}

// Claims one mail for sending: only one run at a time, only when it is due. Returns the order and record, or null.
async function claim(db, orderId, kind, now, { ignoreBackoff = false } = {}) {
  const ref = db.collection(MAILS).doc(orderId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const rec = snap.data();
    const m = rec[kind] || {};
    const due = m.status === "pending" ? toMs(m.nextAt) <= now : m.status === "failed" ? (ignoreBackoff || toMs(m.nextAt) <= now) : false;
    if (!due) return null;
    const orderSnap = await tx.get(db.collection(ORDERS).doc(orderId));
    if (!orderSnap.exists) return null;
    const attempts = (Number(m.attempts) || 0) + 1;
    tx.update(ref, { [`${kind}.status`]: "sending", [`${kind}.attempts`]: attempts, [`${kind}.leaseUntil`]: new Date(now + LEASE_MS),
      [`${kind}.lastAttemptAt`]: new Date(now), open: true });
    return { rec, order: orderSnap.data(), attempts };
  });
}

// How the send went, written only while this run still holds the mail.
async function settle(db, orderId, kind, outcome, now) {
  const ref = db.collection(MAILS).doc(orderId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data()[kind]?.status !== "sending") return false;
    const rec = snap.data();
    const m = { ...rec[kind] };
    if (outcome.sent) Object.assign(m, { status: "sent", sentAt: new Date(now), leaseUntil: null, lastError: null, messageId: outcome.messageId || null });
    else if (outcome.retry) {
      const attempts = Number(m.attempts) || 1;
      Object.assign(m, attempts >= MAX_ATTEMPTS ? { status: "gave_up", nextAt: null } : { status: "failed", nextAt: new Date(now + BACKOFF_MIN[attempts - 1] * 60e3) },
        { leaseUntil: null, lastError: outcome.error, failedAt: new Date(now) });
    } else Object.assign(m, { status: "uncertain", leaseUntil: null, lastError: outcome.error, failedAt: new Date(now) });
    const next = { ...rec, [kind]: m };
    tx.update(ref, { [kind]: m, open: isOpen(next) });
    return m.status;
  });
}

// A send that stopped half way (the server restarted while sending): it may have gone, so it is never sent again.
async function expireLeases(db, rec, now) {
  const ref = db.collection(MAILS).doc(rec.orderId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return [];
    const cur = snap.data();
    const changed = KINDS.filter((k) => cur[k]?.status === "sending" && toMs(cur[k].leaseUntil) < now);
    if (!changed.length) return [];
    const next = { ...cur };
    const update = {};
    for (const k of changed) {
      next[k] = { ...cur[k], status: "uncertain", leaseUntil: null, lastError: "STOPPED_WHILE_SENDING", failedAt: new Date(now) };
      update[k] = next[k];
    }
    update.open = isOpen(next);
    tx.update(ref, update);
    return changed;
  });
}

// ---- Staff actions (the shipping page) -------------------------------------------------------------------------------
class OrderMailError extends Error { constructor(code, status = 400) { super(code); this.code = code; this.status = status; } }

// Send again: from uncertain, gave_up, failed or legacy only, once per press (the state moves to pending in a transaction,
// so a second press finds it pending and is refused). The staff member has checked Gmail's 送信済み first.
async function requestResend(db, { orderId, kind, actor }, now = Date.now()) {
  if (!ORDER_ID_RE.test(String(orderId || ""))) throw new OrderMailError("INVALID_ORDER");
  if (!KINDS.includes(kind)) throw new OrderMailError("INVALID_KIND");
  const ref = db.collection(MAILS).doc(orderId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new OrderMailError("UNKNOWN_ORDER", 404);
    const rec = snap.data();
    const m = rec[kind] || {};
    if (!["uncertain", "gave_up", "failed", "legacy"].includes(m.status)) throw new OrderMailError("MAIL_NOT_RESENDABLE", 409);
    if (kind === "customer" && rec.livemode !== true) throw new OrderMailError("TEST_ORDER", 409);
    const order = (await tx.get(db.collection(ORDERS).doc(orderId))).data() || {};
    if (kind === "customer" && !String(order.customer?.email || "").trim()) throw new OrderMailError("NO_EMAIL", 409);
    const mail = { ...m, status: "pending", attempts: 0, nextAt: new Date(now), leaseUntil: null, resendBy: actor, resendAt: new Date(now), resendFrom: m.status };
    tx.update(ref, { [kind]: mail, open: true });
    return { orderId, kind, status: "pending" };
  });
}

// Mark as confirmed sent another way (e.g. found in Gmail's 送信済み, or sent by hand): no mail is sent.
async function markChecked(db, { orderId, kind, actor }, now = Date.now()) {
  if (!ORDER_ID_RE.test(String(orderId || ""))) throw new OrderMailError("INVALID_ORDER");
  if (!KINDS.includes(kind)) throw new OrderMailError("INVALID_KIND");
  const ref = db.collection(MAILS).doc(orderId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new OrderMailError("UNKNOWN_ORDER", 404);
    const rec = snap.data();
    const m = rec[kind] || {};
    if (!NEEDS_STAFF.includes(m.status) && m.status !== "failed") throw new OrderMailError("MAIL_NOT_CHECKABLE", 409);
    const next = { ...rec, [kind]: { ...m, status: "checked", checkedBy: actor, checkedAt: new Date(now), checkedFrom: m.status, nextAt: null } };
    tx.update(ref, { [kind]: next[kind], open: isOpen(next) });
    return { orderId, kind, status: "checked" };
  });
}

// Approved resends (APPROVED_RESENDS): the record made pending, once.
async function applyApprovedResends(db, { now = Date.now(), cutoverAt, list = APPROVED_RESENDS } = {}) {
  const results = [];
  for (const item of list) {
    const from = new Date(Date.parse(`${item.paidOn}T00:00:00+09:00`) - 86400e3);
    const to = new Date(Date.parse(`${item.paidOn}T00:00:00+09:00`) + 2 * 86400e3);
    const snaps = await db.collection(ORDERS).where("paidAt", ">=", from).where("paidAt", "<", to).get();
    const found = snaps.docs.filter((d) => refOf(d.id) === item.ref);
    if (found.length !== 1) { results.push({ ref: item.ref, applied: false, reason: found.length ? "AMBIGUOUS" : "NOT_FOUND" }); continue; }
    const orderId = found[0].id;
    const markRef = db.collection(APPROVED).doc(item.ref);
    const recRef = db.collection(MAILS).doc(orderId);
    results.push(await db.runTransaction(async (tx) => {
      const [mark, snap] = await Promise.all([tx.get(markRef), tx.get(recRef)]);
      if (mark.exists) return { ref: item.ref, applied: false, reason: "ALREADY_APPLIED" };
      const order = found[0].data();
      const base = snap.exists ? snap.data() : initialRecord(orderId, order, { source: "approved_resend", now, cutoverAt });
      const next = { ...base };
      const kinds = [];
      for (const k of item.kinds) {
        if (snap.exists && base[k]?.status !== "legacy") continue; // only what nothing is known about
        if (k === "customer" && (order.livemode !== true || !String(order.customer?.email || "").trim())) continue;
        next[k] = { ...freshMail("pending", now), approvedResend: item.ref };
        kinds.push(k);
      }
      next.open = isOpen(next);
      if (snap.exists) tx.update(recRef, { admin: next.admin, customer: next.customer, open: next.open }); else tx.create(recRef, next);
      tx.create(markRef, { ref: item.ref, orderId, kinds, evidence: item.evidence, at: new Date(now) });
      return { ref: item.ref, applied: kinds.length > 0, kinds };
    }));
  }
  return results;
}

// ---- What staff see (no street address, phone or e-mail) ------------------------------------------------------------
async function recordsFor(db, ids) {
  if (!ids.length) return {};
  const refs = ids.map((id) => db.collection(MAILS).doc(id));
  const snaps = typeof db.getAll === "function" ? await db.getAll(...refs) : await Promise.all(refs.map((r) => r.get()));
  return Object.fromEntries(snaps.map((s, i) => [ids[i], s]).filter(([, s]) => s.exists).map(([id, s]) => [id, s.data()]));
}
const mailView = (m) => (m ? { status: m.status, attempts: m.attempts || 0, lastError: m.lastError || null, sentAt: m.sentAt ? toMs(m.sentAt) : null,
  nextAt: m.nextAt ? toMs(m.nextAt) : null } : null);

// Paid orders of the last REPORT_DAYS days with their notices; problems first. Read only.
async function report(db, { now = Date.now(), days = REPORT_DAYS } = {}) {
  const snaps = await db.collection(ORDERS).where("paidAt", ">=", new Date(now - days * 86400e3)).orderBy("paidAt", "desc").limit(300).get();
  const orders = snaps.docs.map((d) => ({ id: d.id, ...d.data() }));
  const recs = await recordsFor(db, orders.map((o) => o.id));
  const health = await db.collection(HEALTH).doc("smtp").get();
  const rows = orders.map((o) => {
    const rec = recs[o.id] || null;
    const paidAt = toMs(o.paidAt);
    const admin = rec?.admin?.status || "missing";
    const customer = rec?.customer?.status || "missing";
    const problems = [];
    for (const [kind, status] of [["admin", admin], ["customer", customer]]) {
      if (DONE.includes(status)) continue;
      if (NEEDS_STAFF.includes(status)) problems.push(`${kind}_${status}`);
      else if (status === "missing" || now - paidAt > OVERDUE_MS) problems.push(`${kind}_${status === "missing" ? "missing" : "late"}`);
    }
    return { orderId: o.id, ref: refOf(o.id), paidAt, livemode: o.livemode === true, amount: o.amount, paymentStatus: o.status,
      shipped: o.fulfillment?.status === "shipped", admin: mailView(rec?.admin) || { status: "missing" }, customer: mailView(rec?.customer) || { status: "missing" }, problems };
  });
  const h = health.exists ? health.data() : null;
  return {
    smtp: h ? { ok: h.ok === true, checkedAt: toMs(h.checkedAt), since: h.since ? toMs(h.since) : null, error: h.error || null } : null,
    counts: {
      orders: rows.length,
      problems: rows.filter((r) => r.problems.length).length,
      adminNotSent: rows.filter((r) => !DONE.includes(r.admin.status)).length,
      customerNotSent: rows.filter((r) => !DONE.includes(r.customer.status)).length,
    },
    orders: rows.sort((a, b) => (b.problems.length > 0) - (a.problems.length > 0) || b.paidAt - a.paidAt),
  };
}

// The notice state of the orders a list shows (server/order-fulfillment.js workList).
async function statusFor(db, ids) {
  const recs = await recordsFor(db, ids);
  return Object.fromEntries(ids.map((id) => [id, { admin: recs[id]?.admin?.status || "missing", customer: recs[id]?.customer?.status || "missing" }]));
}

// ---- The sender (needs the mail account and the mail texts from server/index.js) ------------------------------------
function createOrderMails({ getDb, getStripe = () => null, sendMail, receiptMessage, verifyMail = null, productNames, addressText,
  orderNotice, log = console, clock = Date.now }) {
  let cutoverAt = null;
  let sweeping = false;
  const db = () => getDb();
  const ready = async () => {
    if (cutoverAt === null) cutoverAt = await cutover(db(), clock());
    return cutoverAt;
  };

  async function messageFor(kind, orderId, order, hints) {
    const names = await productNames();
    const items = (order.items || []).map((i) => ({ id: i.id, title: names[i.id] || i.id, name: names[i.id] || i.id, quantity: i.quantity, price: i.unitPrice }));
    const c = order.customer || {};
    const a = c.address || {};
    const country = String(order.countryCode || a.country || "JP").toUpperCase();
    const address = await addressText(country === "JP"
      ? { countryCode: "JP", postalCode: a.postalCode, prefecture: a.state, line1: [a.city, a.line1].filter(Boolean).join(""), line2: a.line2 || "" }
      : { countryCode: country, line1: a.line1, line2: a.line2, city: a.city, stateProvince: a.state, postalCode: a.postalCode, countryName: a.country || country });
    if (kind === "admin") {
      let method = hints?.shippingMethod || null;
      if (!method && country !== "JP") method = "intl_air_packet";
      if (!method) {
        // The method the checkout charged for is on the PaymentIntent (metadata.shippingMethod).
        try { method = (await getStripe()?.paymentIntents.retrieve(orderId))?.metadata?.shippingMethod || null; } catch { method = null; }
      }
      const notice = orderNotice({ paymentIntentId: orderId, at: toMs(order.paidAt), name: c.name, email: c.email, phone: c.phone, addressText: address,
        items, shipping: order.shipping, total: order.amount, couponCode: order.couponCode, shippingMethod: method });
      return { to: ADMIN_TO, ...notice, ...(order.livemode === true ? {} : { subject: `【テスト】${notice.subject}` }) };
    }
    const lang = hints?.lang || (country === "JP" ? "ja" : "en");
    return receiptMessage("order", { email: String(c.email || "").trim(), name: c.name, lang, items, total: order.amount, shipping: order.shipping,
      address, countryCode: country });
  }

  // Sends what is due for one order (each mail once). Never throws.
  async function processOrder(orderId, { ignoreBackoff = false } = {}) {
    const out = {};
    for (const kind of KINDS) {
      try {
        const now = clock();
        const claimed = await claim(db(), orderId, kind, now, { ignoreBackoff });
        if (!claimed) continue;
        let message;
        try {
          message = await messageFor(kind, orderId, claimed.order, claimed.rec.hints || {});
          if (!message?.to) throw Object.assign(new Error("NO_RECIPIENT"), { notSent: true });
        } catch (error) {
          error.notSent = true;
          out[kind] = await settle(db(), orderId, kind, { retry: true, error: cleanError(error) }, clock());
          log.error("Order notice could not be prepared:", refOf(orderId), kind, cleanError(error));
          continue;
        }
        let outcome;
        try {
          const info = await sendMail(message);
          outcome = { sent: true, messageId: String(info?.messageId || "").slice(0, 200) || null };
        } catch (error) {
          outcome = { retry: notAccepted(error), error: cleanError(error) };
        }
        out[kind] = await settle(db(), orderId, kind, outcome, clock());
        if (outcome.sent) log.log("Order notice sent:", refOf(orderId), kind);
        else log.error("Order notice failed:", refOf(orderId), kind, outcome.error, outcome.retry ? `(retry ${out[kind]})` : "(may have been sent: not retried, staff to check)");
      } catch (error) {
        log.error("Order notice step failed:", refOf(orderId), kind, cleanError(error));
      }
    }
    return out;
  }

  // From the webhook or the browser: the record, then an attempt in the background (the caller never waits for mail).
  async function onPaid(orderId, { source = "webhook", hints = {} } = {}) {
    const rec = await ensureRecord(db(), orderId, { source, hints, now: clock(), cutoverAt: await ready() });
    if (rec && isOpen(rec)) {
      setImmediate(() => { processOrder(orderId).catch(() => {}); });
      // The receipt may be waiting for the language hint: look again once it is due.
      const wait = toMs(rec.customer?.nextAt) - clock();
      if (rec.customer?.status === "pending" && wait > 0) setTimeout(() => { processOrder(orderId).catch(() => {}); }, wait + 1000).unref?.();
    }
    return rec;
  }

  // Every 2 minutes: records for paid orders that have none, due mails sent, stopped sends made "uncertain".
  async function sweep({ ignoreBackoff = false } = {}) {
    if (sweeping) return { skipped: true };
    sweeping = true;
    const summary = { created: [], processed: 0, uncertain: [] };
    try {
      const now = clock();
      const at = await ready();
      const recent = await db().collection(ORDERS).where("paidAt", ">=", new Date(now - SWEEP_DAYS * 86400e3)).orderBy("paidAt", "desc").limit(300).get();
      const have = await recordsFor(db(), recent.docs.map((d) => d.id));
      for (const d of recent.docs) {
        if (have[d.id]) continue;
        const rec = await ensureRecord(db(), d.id, { source: "sweep", now, cutoverAt: at });
        if (rec) summary.created.push(`${rec.ref}:${rec.admin.status}`);
      }
      const open = await db().collection(MAILS).where("open", "==", true).limit(100).get();
      for (const s of open.docs) {
        const rec = s.data();
        const stopped = await expireLeases(db(), rec, clock());
        if (stopped.length) summary.uncertain.push(`${rec.ref}:${stopped.join("+")}`);
        await processOrder(s.id, { ignoreBackoff });
        summary.processed += 1;
      }
      if (summary.created.length || summary.uncertain.length) log.log("Order notice sweep:", JSON.stringify(summary));
      return summary;
    } catch (error) {
      log.error("Order notice sweep failed:", cleanError(error));
      return { error: cleanError(error) };
    } finally {
      sweeping = false;
    }
  }

  // Every 10 minutes: can the server sign in to its mail account? Kept for the shipping page; on recovery, the failed
  // mails are tried at once instead of waiting for their back-off.
  async function checkMail() {
    if (!verifyMail) return null;
    const now = clock();
    let ok = true;
    let error = null;
    try { await verifyMail(); } catch (e) { ok = false; error = cleanError(e); }
    const ref = db().collection(HEALTH).doc("smtp");
    const before = await ref.get();
    const was = before.exists ? before.data() : null;
    const since = was && was.ok === ok ? was.since || was.checkedAt : new Date(now);
    await ref.set({ ok, error, checkedAt: new Date(now), since });
    if (!ok) log.error("Mail account check failed:", error);
    if (ok && was && was.ok === false) {
      log.log("Mail account recovered: sending the waiting order notices now");
      await sweep({ ignoreBackoff: true });
    }
    return { ok, error };
  }

  // Every hour: the paid orders checked against their notices and the parcels against their ship-by day, written to the
  // log (order numbers only). Once a day from 9:00 (JST), if any order needs staff (a notice not sent or not known to be
  // sent, or a parcel past its ship-by day), one mail to the shop listing them. Orders from before this record existed
  // (legacy) are listed on the shipping page only, where staff confirm them once.
  async function dailyCheck({ lateOrders = async () => [] } = {}) {
    const now = clock();
    const jst = new Date(now + 9 * 3600e3);
    const day = jst.toISOString().slice(0, 10);
    const r = await report(db(), { now });
    const notices = r.orders.filter((o) => o.problems.some((p) => !p.endsWith("_legacy")));
    const legacy = r.orders.filter((o) => o.problems.length && o.problems.every((p) => p.endsWith("_legacy")));
    const late = await lateOrders();
    log.log("Order notice check:", JSON.stringify({ day, orders: r.counts.orders, smtp: r.smtp?.ok ?? null,
      problems: notices.map((o) => `${o.ref}:${o.problems.join("+")}`), legacy: legacy.map((o) => o.ref), late: late.map((o) => o.ref) }));
    if (jst.getUTCHours() < 9) return { day, sent: false, reason: "BEFORE_9" };
    if (!notices.length && !late.length) return { day, sent: false };
    const mark = db().collection(DIGESTS).doc(day);
    const claimed = await db().runTransaction(async (tx) => {
      if ((await tx.get(mark)).exists) return false;
      tx.create(mark, { at: new Date(now), notices: notices.map((o) => o.ref), late: late.map((o) => o.ref), status: "sending" });
      return true;
    });
    if (!claimed) return { day, sent: false, reason: "ALREADY" };
    const lines = [
      "注文の確認が必要です（自動照合・1日1回）。",
      "",
      ...(notices.length ? ["【通知が送れていない・確認が必要な注文】", ...notices.map((o) => `・${o.ref}（${new Date(o.paidAt + 9 * 3600e3).toISOString().slice(5, 16).replace("T", " ")}）${o.problems.map((p) => PROBLEM_TEXT[p] || p).join("、")}`), ""] : []),
      ...(late.length ? ["【発送期限を過ぎた未発送の注文】", ...late.map((o) => `・${o.ref}（期限 ${o.shipBy}）`), ""] : []),
      "詳細と再送・確認済みの操作：https://coffee.ryuge.biz/admin （通常注文タブ）",
    ];
    try {
      await sendMail({ to: ADMIN_TO, subject: `【要確認】注文の確認が必要です（${notices.length + late.length}件）`, text: lines.join("\n") });
      await mark.update({ status: "sent" });
      return { day, sent: true };
    } catch (error) {
      await mark.update({ status: "failed", error: cleanError(error) }).catch(() => {});
      log.error("Order check mail failed:", cleanError(error));
      return { day, sent: false, error: cleanError(error) };
    }
  }

  // Shipping page routes (mounted behind the staff sign-in by server/coffee-subscription-fulfillment.js).
  function addRoutes(router) {
    const handle = (fn) => async (req, res) => {
      try { return res.json(await fn(req.body || {}, req, req.staff.actor)); } catch (error) {
        if (error instanceof OrderMailError) return res.status(error.status).json({ error: error.code });
        log.error("Order notice route failed:", cleanError(error));
        return res.status(500).json({ error: "ORDER_NOTICE_FAILED" });
      }
    };
    router.get("/orders/notices", handle(() => report(db(), { now: clock() })));
    router.post("/orders/notices/resend", handle(async (b, _r, actor) => {
      const r = await requestResend(db(), { orderId: b.orderId, kind: b.kind, actor }, clock());
      const sent = await processOrder(b.orderId);
      return { ...r, status: sent[b.kind] || r.status };
    }));
    router.post("/orders/notices/checked", handle((b, _r, actor) => markChecked(db(), { orderId: b.orderId, kind: b.kind, actor }, clock())));
  }

  return { onPaid, processOrder, sweep, checkMail, dailyCheck, addRoutes, ready, messageFor,
    applyApproved: async () => applyApprovedResends(db(), { now: clock(), cutoverAt: await ready() }) };
}

const PROBLEM_TEXT = {
  admin_missing: "通知の記録なし", customer_missing: "お客様メールの記録なし",
  admin_late: "店舗への通知が未送信", customer_late: "お客様への確認メールが未送信",
  admin_uncertain: "店舗への通知：送信済みか不明", customer_uncertain: "お客様メール：送信済みか不明",
  admin_gave_up: "店舗への通知：再試行を終了", customer_gave_up: "お客様メール：再試行を終了",
  admin_legacy: "店舗への通知：以前の方式（記録なし）", customer_legacy: "お客様メール：以前の方式（記録なし）",
};

module.exports = { MAILS, SETTINGS, HEALTH, APPROVED, DIGESTS, KINDS, ADMIN_TO, BACKOFF_MIN, MAX_ATTEMPTS, LEASE_MS, CUSTOMER_HINT_WAIT_MS, OVERDUE_MS,
  APPROVED_RESENDS, PROBLEM_TEXT, OrderMailError, notAccepted, initialRecord, cutover, ensureRecord, claim, settle, expireLeases, requestResend, markChecked,
  applyApprovedResends, report, statusFor, createOrderMails, refOf };
