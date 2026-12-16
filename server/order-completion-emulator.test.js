"use strict";

// 2026-12-16: メールを送信せずに対応完了 (server/order-completion.js) and 確認済み for orders with no notice record, on real
// Firestore transactions (local emulator only; never production). What must hold:
//  - an order from before the notice records (no orderMails record: "legacy") can be marked 確認済み (no UNKNOWN_ORDER)
//    and completed;
//  - completing sends no mail at all (shop, customer, resends, the daily check), records no made-up method or tracking
//    number, takes the order off the open and late lists and the daily 【要確認】 check, keeps a history, runs once;
//  - payments, sales records and stock are not written;
//  - the admin route, ChatGPT's complete_orders and the approved list after deploy do the same.
// Skipped unless FIRESTORE_EMULATOR_HOST is set (CI runs it under `firebase emulators:exec`).
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const oc = require("./order-completion");
const of = require("./order-fulfillment");
const om = require("./order-mails");
const notice = require("./shipping-notice");
const orders = require("./orders");
const tools = require("./mcp-tools");
const { orderNotice } = require("./order-notice");

const emulator = process.env.FIRESTORE_EMULATOR_HOST;
const skip = emulator ? false : "FIRESTORE_EMULATOR_HOST not set";
const NOW = Date.UTC(2027, 0, 20, 3); // 12:00 JST: the daily check may send
const DAY = 86400e3;
let db;

test.before(async () => {
  if (skip) return;
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(emulator)) throw new Error("EMULATOR_HOST_MUST_BE_LOCAL");
  const admin = require("firebase-admin");
  db = admin.firestore(admin.initializeApp({ projectId: "demo-ryuge-order-completion" }, "order-completion-" + crypto.randomUUID()));
});

async function clear() {
  for (const name of [of.ORDERS, of.OPS, om.MAILS, om.SETTINGS, om.HEALTH, om.APPROVED, om.DIGESTS, notice.MAILS, oc.COMPLETIONS, "inventory", "mcpRepeats"]) {
    const snaps = await db.collection(name).limit(500).get();
    await Promise.all(snaps.docs.map((d) => d.ref.delete()));
  }
  // The notice records started a week ago: orders paid before are "legacy" (as R-2EHK2W1Y and the others are in production).
  await db.collection(om.SETTINGS).doc("cutover").set({ at: new Date(NOW - 7 * DAY), createdAt: new Date(NOW - 7 * DAY) });
  await db.collection("inventory").doc("enma-karamo").set({ ready: 4, held: 0, sold: 9 });
}

// A paid store order exactly as server/orders.js writes it from Stripe's payment_intent.succeeded.
async function paidOrder({ at = NOW - 10 * DAY, livemode = true, email = "buyer@example.com" } = {}) {
  const id = "pi_oc" + crypto.randomBytes(8).toString("hex");
  const intent = { id, object: "payment_intent", status: "succeeded", amount: 2050, currency: "jpy", livemode, created: Math.floor(at / 1000),
    metadata: { items: "enma-karamo:1@1800", subtotal: "1800", shipping: "250", countryCode: "JP", couponCode: "", shippingMethod: "letterpack_light" },
    latest_charge: { id: "ch_" + id.slice(3), created: Math.floor(at / 1000), billing_details: { name: "Test Buyer", email, phone: "0900000000",
      address: { country: "JP", postal_code: "2470062", state: "神奈川県", city: "鎌倉市", line1: "1-2-3", line2: "" } } } };
  assert.deepEqual(await orders.recordPaidOrder(db, null, intent), { recorded: true });
  return id;
}

// The server's order notices with a mail spy: every mail any part of it sends is counted.
function harness(now = NOW) {
  const sent = [];
  const sendMail = async (m) => { sent.push(m); return { messageId: `<${sent.length}@test>` }; };
  const mails = om.createOrderMails({ getDb: () => db, getStripe: () => null, sendMail, verifyMail: null,
    receiptMessage: (type, d) => (d.email ? { to: d.email, subject: `receipt ${d.lang}`, html: "x" } : null),
    productNames: async () => ({ "enma-karamo": "閻魔　エチオピア カラモ" }), addressText: async () => "〒247-0062 神奈川県 鎌倉市1-2-3",
    orderNotice, log: { log: () => {}, error: () => {} }, clock: () => now });
  return { mails, sent, sendMail };
}
const orderDoc = async (id) => (await db.collection(of.ORDERS).doc(id).get()).data();
const rec = async (id) => { const s = await db.collection(om.MAILS).doc(id).get(); return s.exists ? s.data() : null; };
const claim = async (id) => { const s = await db.collection(notice.MAILS).doc(`order_${id}`).get(); return s.exists ? s.data() : null; };
const lateRefs = async () => (await require("./factory-store-ops").list(db, { view: "late", kind: "all" }, NOW)).parcels.map((p) => p.ref);
const rid = () => crypto.randomUUID();
const paymentFields = (o) => ({ status: o.status, amount: o.amount, shipping: o.shipping, items: o.items, livemode: o.livemode, paidAt: o.paidAt?.toMillis?.(),
  amountRefunded: o.amountRefunded ?? null, couponCode: o.couponCode ?? null });
const inventory = async () => Object.fromEntries((await db.collection("inventory").get()).docs.map((d) => [d.id, d.data()]));

test("確認済み on an order with no notice record (legacy) works: the record is created, nothing is sent", { skip }, async () => {
  await clear();
  const h = harness();
  const id = await paidOrder();
  assert.equal(await rec(id), null, "an order from before the records has none");
  const r = await om.markChecked(db, { orderId: id, kind: "admin", actor: "staff:test" }, NOW);
  assert.deepEqual([r.status, r.created], ["checked", true]);
  const after = await rec(id);
  assert.equal(after.admin.status, "checked");
  assert.equal(after.admin.checkedFrom, "legacy");
  assert.equal(after.customer.status, "legacy", "the other mail stays as it was: never made sendable");
  assert.equal(after.open, false);
  await om.markChecked(db, { orderId: id, kind: "customer", actor: "staff:test" }, NOW);
  await h.mails.sweep({ findMissing: true });
  assert.equal(h.sent.length, 0);
  assert.deepEqual((await om.report(db, { now: NOW })).orders.find((o) => o.orderId === id).problems, []);
  await assert.rejects(om.markChecked(db, { orderId: "pi_doesnotexist01", kind: "admin", actor: "staff:test" }, NOW), { code: "UNKNOWN_ORDER" });
  // A recent order with no record yet (the webhook's step failed): checking one mail never makes the other one go now.
  const fresh = await paidOrder({ at: NOW - 2 * 3600e3 });
  await om.markChecked(db, { orderId: fresh, kind: "admin", actor: "staff:test" }, NOW);
  assert.equal((await rec(fresh)).customer.status, "legacy");
});

test("対応完了: no mail to anyone, no made-up method or tracking number, off the open, late and daily lists; payments and stock untouched", { skip }, async () => {
  await clear();
  const h = harness();
  const legacy = await paidOrder(); // R-… from before the records, unshipped, past its ship-by day
  const other = await paidOrder({ at: NOW - 9 * DAY }); // another late one, left alone
  const before = await orderDoc(legacy);
  const stock = await inventory();
  assert.ok((await lateRefs()).includes(of.ref(legacy)), "late before");
  assert.ok((await om.report(db, { now: NOW })).orders.find((o) => o.orderId === legacy).problems.includes("admin_legacy"));

  const r = await oc.completeWithoutMail(db, { orderId: legacy, requestId: rid(), actor: "staff:test", note: "対応済み・商品受取済み\u0000" }, { now: NOW });
  assert.equal(r.applied, true);
  assert.equal(r.mailsSent, 0);
  assert.deepEqual(r.notices, { admin: "checked", customer: "checked" });
  const after = await orderDoc(legacy);
  assert.equal(after.fulfillment.status, "shipped");
  assert.equal(after.fulfillment.method, null, "no method was made up");
  assert.equal(after.fulfillment.trackingNumber, null, "no tracking number was made up");
  assert.equal(after.fulfillment.shippedAt, null, "no shipping day was made up");
  assert.equal(after.fulfillment.completedWithoutMail.by, "staff:test");
  assert.equal(after.fulfillment.completedWithoutMail.note, "対応済み・商品受取済み");
  assert.deepEqual(paymentFields(after), paymentFields(before), "payment and sales fields unchanged");
  assert.deepEqual(await inventory(), stock, "stock unchanged");
  assert.equal((await claim(legacy)).status, "not_requested", "the shipped mail is closed: never sent, never resent");
  const history = await oc.history(db);
  assert.equal(history.length, 1);
  assert.deepEqual(history[0].before.notices, { admin: "none", customer: "none" });

  // Lists: off the open list, the late list and the notice problems; the other order stays.
  const open = (await of.workList(db, { view: "open" }, { now: NOW })).orders.map((o) => o.orderId);
  assert.ok(!open.includes(legacy) && open.includes(other));
  const shipped = (await of.workList(db, { view: "shipped" }, { now: NOW })).orders.find((o) => o.orderId === legacy);
  assert.equal(shipped.completed.by, "staff:test");
  assert.equal(shipped.mail, "not_requested");
  assert.ok(!(await lateRefs()).includes(of.ref(legacy)) && (await lateRefs()).includes(of.ref(other)));
  assert.deepEqual((await om.report(db, { now: NOW })).orders.find((o) => o.orderId === legacy).problems, []);

  // Nothing sends a mail for it afterwards: the sweep, the daily check (only the other order is listed), resends.
  await h.mails.sweep({ findMissing: true, ignoreBackoff: true });
  const daily = await h.mails.dailyCheck({ lateOrders: async () => (await require("./factory-store-ops").list(db, { view: "late", kind: "all" }, NOW)).parcels.map((p) => ({ ref: p.ref, shipBy: p.date })) });
  assert.equal(daily.sent, true);
  assert.equal(h.sent.length, 1, "only the daily check mail, for the other order");
  assert.doesNotMatch(h.sent[0].text, new RegExp(of.ref(legacy)));
  assert.match(h.sent[0].text, new RegExp(of.ref(other)));
  await assert.rejects(of.resendOrderMail(db, { orderId: legacy }, { sendMail: h.sendMail }), { code: "MAIL_NOT_FAILED" });
  await assert.rejects(om.requestResend(db, { orderId: legacy, kind: "customer", actor: "staff:test" }, NOW), { code: "MAIL_NOT_RESENDABLE" });
  // A tracking number found later is recorded, never mailed.
  const t = await of.addTrackingAndNotify(db, { orderId: legacy, requestId: rid(), actor: "staff:test", trackingNumber: "1234-5678-9013" }, { sendMail: h.sendMail, now: NOW });
  assert.deepEqual([t.trackingNumber, t.mailStatus], ["1234-5678-9013", "not_requested"]);
  assert.equal(h.sent.length, 1);
});

test("once per order: the same request replays, another request changes nothing, many at once complete it once", { skip }, async () => {
  await clear();
  const id = await paidOrder();
  const req = rid();
  const first = await oc.completeWithoutMail(db, { orderId: id, requestId: req, actor: "staff:a" }, { now: NOW });
  const replay = await oc.completeWithoutMail(db, { orderId: id, requestId: req, actor: "staff:a" }, { now: NOW + 1000 });
  assert.deepEqual([first.applied, replay.applied, replay.replay], [true, false, true]);
  await assert.rejects(oc.completeWithoutMail(db, { orderId: id, requestId: req, actor: "staff:a", note: "別の内容" }, { now: NOW }), { code: "REQUEST_ID_CONFLICT" });
  const again = await oc.completeWithoutMail(db, { orderId: id, requestId: rid(), actor: "staff:b" }, { now: NOW + 2000 });
  assert.deepEqual([again.applied, again.alreadyCompleted, again.completedBy], [false, true, "staff:a"]);

  const many = await paidOrder();
  const results = await Promise.all(Array.from({ length: 6 }, () => oc.completeWithoutMail(db, { orderId: many, requestId: rid(), actor: "staff:c" }, { now: NOW })));
  assert.equal(results.filter((r) => r.applied === true).length, 1);
  assert.equal((await oc.history(db)).filter((e) => e.ref === of.ref(many)).length, 1);
});

test("a recent order's waiting notices are closed, not sent; a failed shipped mail is closed; refunded and mails being sent are refused", { skip }, async () => {
  await clear();
  const h = harness();
  const fresh = await paidOrder({ at: NOW - 60e3 });
  await om.ensureRecord(db, fresh, { now: NOW, cutoverAt: NOW - 7 * DAY });
  assert.equal((await rec(fresh)).admin.status, "pending");
  await oc.completeWithoutMail(db, { orderId: fresh, requestId: rid(), actor: "staff:test" }, { now: NOW });
  assert.deepEqual([(await rec(fresh)).admin.status, (await rec(fresh)).customer.status, (await rec(fresh)).open], ["checked", "checked", false]);
  await h.mails.sweep({ ignoreBackoff: true });
  assert.equal(h.sent.length, 0, "the pending notices were never sent");

  // Shipped before, its shipped mail failed: the order is closed and the mail is never resent.
  const shipped = await paidOrder({ at: NOW - 3 * DAY });
  await of.shipOrderAndNotify(db, { orderId: shipped, requestId: rid(), actor: "staff:test", method: "letterpack_light" },
    { sendMail: async () => { throw Object.assign(new Error("x"), { code: "EAUTH" }); }, log: { error: () => {} }, now: NOW });
  assert.equal((await claim(shipped)).status, "failed");
  const r = await oc.completeWithoutMail(db, { orderId: shipped, requestId: rid(), actor: "staff:test" }, { now: NOW });
  assert.equal(r.method, "letterpack_light", "a method already recorded is kept");
  assert.equal((await claim(shipped)).status, "not_requested");
  await assert.rejects(of.resendOrderMail(db, { orderId: shipped }, { sendMail: h.sendMail }), { code: "MAIL_NOT_FAILED" });

  // Shipped with a tracking number whose mail failed: that mail is closed too and never resent.
  const tracked = await paidOrder({ at: NOW - 3 * DAY });
  await of.shipOrderAndNotify(db, { orderId: tracked, requestId: rid(), actor: "staff:test", method: "letterpack_light" }, { sendMail: h.sendMail, log: { error: () => {} }, now: NOW });
  const before = h.sent.length;
  await of.addTrackingAndNotify(db, { orderId: tracked, requestId: rid(), actor: "staff:test", trackingNumber: "1234-5678-9013" },
    { sendMail: async () => { throw new Error("down"); }, log: { error: () => {} }, now: NOW });
  const tkey = (await orderDoc(tracked)).fulfillment.trackingMailKey;
  assert.equal((await db.collection(notice.MAILS).doc(tkey).get()).data().status, "failed");
  await oc.completeWithoutMail(db, { orderId: tracked, requestId: rid(), actor: "staff:test" }, { now: NOW });
  assert.equal((await db.collection(notice.MAILS).doc(tkey).get()).data().status, "not_requested");
  await assert.rejects(of.resendOrderMail(db, { orderId: tracked }, { sendMail: h.sendMail }), { code: "MAIL_NOT_FAILED" });
  assert.equal(h.sent.length, before);
  // A shipped mail claim left "sending" by a stopped process: waits while recent, closed once it is stale.
  const stuck = await paidOrder({ at: NOW - 3 * DAY });
  await db.collection(notice.MAILS).doc(`order_${stuck}`).set({ kind: "order", orderId: stuck, status: "sending", createdAt: new Date(NOW - 60e3) });
  await assert.rejects(oc.completeWithoutMail(db, { orderId: stuck, requestId: rid(), actor: "staff:test" }, { now: NOW }), { code: "MAIL_SENDING" });
  const later = await oc.completeWithoutMail(db, { orderId: stuck, requestId: rid(), actor: "staff:test" }, { now: NOW + 20 * 60e3 });
  assert.equal(later.applied, true);
  assert.equal((await claim(stuck)).status, "not_requested");

  // Refunded: refused. A notice being handed over right now: refused (try again), nothing written.
  const refunded = await paidOrder();
  await db.collection(of.ORDERS).doc(refunded).update({ status: "refunded" });
  await assert.rejects(oc.completeWithoutMail(db, { orderId: refunded, requestId: rid(), actor: "staff:test" }, { now: NOW }), { code: "NOT_COMPLETABLE" });
  const busy = await paidOrder({ at: NOW - 60e3 });
  await om.ensureRecord(db, busy, { now: NOW, cutoverAt: NOW - 7 * DAY });
  await om.claim(db, busy, "admin", NOW);
  await assert.rejects(oc.completeWithoutMail(db, { orderId: busy, requestId: rid(), actor: "staff:test" }, { now: NOW }), { code: "MAIL_SENDING" });
  assert.equal((await orderDoc(busy)).fulfillment, undefined);
  await assert.rejects(oc.completeWithoutMail(db, { orderId: "pi_doesnotexist01", requestId: rid(), actor: "staff:test" }, { now: NOW }), { code: "UNKNOWN_ORDER" });
});

test("the approved list after deploy: each order completed once by its number, a second start changes nothing", { skip }, async () => {
  await clear();
  const ids = [await paidOrder(), await paidOrder(), await paidOrder()];
  const list = ids.map((id) => ({ ref: of.ref(id), note: "CEO: 対応済み" })).concat([{ ref: "R-NOTHERE1", note: "x" }]);
  const first = await oc.applyApprovedCompletions(db, { now: NOW, list });
  assert.deepEqual(first.map((r) => [r.applied, r.reason || null]), [[true, null], [true, null], [true, null], [false, "NOT_FOUND"]]);
  for (const id of ids) {
    assert.equal((await orderDoc(id)).fulfillment.completedWithoutMail.source, "approved");
    assert.equal((await rec(id)).admin.status, "checked");
  }
  const testOrder = await paidOrder({ livemode: false });
  assert.deepEqual((await oc.applyApprovedCompletions(db, { now: NOW, list: [{ ref: of.ref(testOrder), note: "x" }] })).map((r) => r.reason), ["NOT_FOUND"], "test orders never");
  const second = await oc.applyApprovedCompletions(db, { now: NOW + 60e3, list });
  assert.ok(second.slice(0, 3).every((r) => r.applied === false));
  assert.equal((await oc.history(db)).length, 3);
});

test("ChatGPT complete_orders: the CEO's words name each order, dry run first, then completed once with no mail; order_notice checked on a legacy order", { skip }, async () => {
  await clear();
  const id = await paidOrder();
  const ref = of.ref(id);
  const grant = { grantId: "gwrite", access: "write" };
  const words = `${ref} は対応済み・商品受取済みです。メールを送らずに対応完了にしてください`;
  const args = { items: [{ order: ref }], note: "対応済み・商品受取済み", ceo_instruction: words, request_id: rid() };
  // No mail sender is needed: this tool sends nothing.
  const notNamed = await tools.run(db, "complete_orders", { ...args, ceo_instruction: "対応完了にして", request_id: rid() }, { grant, now: NOW });
  assert.equal(notNamed.status, "NEEDS_CONFIRMATION");
  assert.equal((await orderDoc(id)).fulfillment, undefined, "nothing written");
  const preview = await tools.run(db, "complete_orders", { ...args, dry_run: true }, { grant, now: NOW });
  assert.equal(preview.status, "PREVIEW");
  assert.equal((await orderDoc(id)).fulfillment, undefined);
  const done = await tools.run(db, "complete_orders", args, { grant, now: NOW });
  assert.equal(done.status, "DONE");
  assert.equal(done.results[0].outcome, "completed");
  assert.equal(done.results[0].mailsSent, 0);
  assert.equal((await orderDoc(id)).fulfillment.completedWithoutMail.source, "mcp");
  const again = await tools.run(db, "complete_orders", { ...args, request_id: rid() }, { grant, now: NOW });
  assert.equal(again.results[0].outcome, "already_completed");
  await assert.rejects(tools.run(db, "complete_orders", args, { grant: { grantId: "gread", access: "read" }, now: NOW }), { code: "WRITE_NOT_ALLOWED" });

  // order_notice checked on an order with no record (was UNKNOWN_ORDER), no mail.
  const legacy = await paidOrder();
  const lref = of.ref(legacy);
  const sent = [];
  const shipping = { sendMail: async (m) => { sent.push(m); return {}; }, log: { error: () => {} }, orderMails: harness().mails };
  const checked = await tools.run(db, "order_notice", { order: lref, action: "checked", ceo_instruction: `${lref} は確認済みにして`, request_id: rid() }, { grant, now: NOW, shipping });
  assert.deepEqual(checked.results.map((r) => [r.kind, r.outcome, r.status]), [["admin", "checked", "checked"], ["customer", "checked", "checked"]]);
  assert.equal(sent.length, 0);
});
