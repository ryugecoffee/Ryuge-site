"use strict";

// 2026-12-05: order notices (server/order-mails.js) on real Firestore transactions (local emulator only; never production).
// What must hold: a paid order notifies the shop and the customer from Stripe's webhook alone (the customer's tab may be
// closed); each mail is recorded; a failure is retried; a repeated webhook, a restart, many runs at once never send a mail
// twice; a mail that may have gone is never resent on its own; earlier orders are never mailed; the order record and
// stock are only read. Skipped unless FIRESTORE_EMULATOR_HOST is set (CI runs it under `firebase emulators:exec`).
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const om = require("./order-mails");
const orders = require("./orders");
const { orderNotice } = require("./order-notice");

const emulator = process.env.FIRESTORE_EMULATOR_HOST;
const skip = emulator ? false : "FIRESTORE_EMULATOR_HOST not set";
const START = Date.UTC(2026, 11, 5, 3, 0);
let db;

test.before(async () => {
  if (skip) return;
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(emulator)) throw new Error("EMULATOR_HOST_MUST_BE_LOCAL");
  const admin = require("firebase-admin");
  db = admin.firestore(admin.initializeApp({ projectId: "demo-ryuge-order-mails" }, "order-mails-" + crypto.randomUUID()));
});

// Each test on its own empty data (the cutover and the health record are global).
async function clear() {
  for (const name of [om.MAILS, om.SETTINGS, om.HEALTH, om.APPROVED, om.DIGESTS, "orders", "inventory"]) {
    const snaps = await db.collection(name).get();
    await Promise.all(snaps.docs.map((d) => d.ref.delete()));
  }
}

// A paid store order exactly as server/orders.js writes it from Stripe's payment_intent.succeeded.
async function paidOrder({ at = START, livemode = true, email = "buyer@example.com", id = "pi_emu" + crypto.randomBytes(8).toString("hex"), coupon = "" } = {}) {
  const intent = { id, object: "payment_intent", status: "succeeded", amount: 1780, currency: "jpy", livemode, created: Math.floor(at / 1000),
    metadata: { items: "enma-karamo:1@1800", subtotal: "1530", shipping: "250", countryCode: "JP", couponCode: coupon, shippingMethod: "letterpack_light" },
    latest_charge: { id: "ch_" + id.slice(3), created: Math.floor(at / 1000), billing_details: { name: "Test Buyer", email, phone: "0900000000",
      address: { country: "JP", postal_code: "2470062", state: "神奈川県", city: "鎌倉市", line1: "1-2-3", line2: "" } } } };
  assert.deepEqual(await orders.recordPaidOrder(db, null, intent), { recorded: true });
  return id;
}

function harness({ now = START, fail = null } = {}) {
  const clock = { now };
  const sent = [];
  const logs = [];
  const sendMail = async (m) => {
    const f = typeof fail === "function" ? fail(m, sent) : null;
    if (f) throw f;
    sent.push(m);
    return { messageId: `<${sent.length}@test>` };
  };
  const mails = om.createOrderMails({ getDb: () => db, getStripe: () => null, sendMail, verifyMail: null,
    receiptMessage: (type, d) => (d.email ? { to: d.email, subject: `receipt ${d.lang}`, html: `${d.name} ${d.total} ${d.address}` } : null),
    productNames: async () => ({ "enma-karamo": "閻魔　エチオピア カラモ" }), addressText: async (p) => `〒${p.postalCode} ${p.prefecture} ${p.line1}`,
    orderNotice, log: { log: (...a) => logs.push(a.join(" ")), error: (...a) => logs.push(a.join(" ")) }, clock: () => clock.now });
  return { mails, sent, logs, clock, advance: (ms) => { clock.now += ms; } };
}
const rec = async (id) => (await db.collection(om.MAILS).doc(id).get()).data();
const orderDoc = async (id) => (await db.collection("orders").doc(id).get()).data();
const settle = () => new Promise((r) => setTimeout(r, 300));

test("the webhook alone (tab closed) notifies the shop and the customer, once each, however often it is repeated", { skip }, async () => {
  await clear();
  const h = harness();
  await h.mails.ready(); // the cutover: a minute after this start
  h.advance(2 * 60e3);
  const id = await paidOrder({ at: h.clock.now, coupon: "BRITISH!!!" });
  const before = await orderDoc(id);
  // Stripe sends the event three times, and the sweep runs alongside.
  await Promise.all([h.mails.onPaid(id), h.mails.onPaid(id), h.mails.onPaid(id), h.mails.sweep()]);
  await settle();
  assert.equal(h.sent.filter((m) => m.to === om.ADMIN_TO).length, 1, "the shop's mail once");
  const adminMail = h.sent.find((m) => m.to === om.ADMIN_TO);
  assert.match(adminMail.text, new RegExp(om.refOf(id)));
  assert.match(adminMail.text, /閻魔\u3000エチオピア カラモ × 1/);
  assert.match(adminMail.text, /割引：-¥270（クーポン BRITISH!!!）/);
  assert.match(adminMail.text, /配送方法：レターパックライト|配送方法：（不明）/);
  assert.match(adminMail.text, /合計：¥1,780/);
  // The receipt waits for the browser's language hint (none came: the tab was closed), then goes in Japanese.
  assert.equal(h.sent.filter((m) => m.to === "buyer@example.com").length, 0);
  h.advance(om.CUSTOMER_HINT_WAIT_MS + 1000);
  await Promise.all([h.mails.sweep(), h.mails.processOrder(id), h.mails.processOrder(id)]);
  await h.mails.sweep();
  assert.equal(h.sent.filter((m) => m.to === "buyer@example.com").length, 1, "the receipt once");
  assert.equal(h.sent.find((m) => m.to === "buyer@example.com").subject, "receipt ja");
  const r = await rec(id);
  assert.deepEqual([r.admin.status, r.customer.status, r.open, r.admin.attempts, r.customer.attempts], ["sent", "sent", false, 1, 1]);
  // Later events (a restart, another resend of the event, the browser) send nothing.
  await h.mails.onPaid(id, { source: "browser", hints: { lang: "en" } });
  await h.mails.sweep();
  await settle();
  assert.equal(h.sent.length, 2);
  assert.deepEqual(await orderDoc(id), before, "the order record is only read");
  assert.equal((await db.collection("inventory").get()).size, 0, "no stock written");
});

test("the browser's hint sends the receipt at once in its language; the webhook arriving late changes nothing", { skip }, async () => {
  await clear();
  const h = harness();
  await h.mails.ready();
  h.advance(2 * 60e3);
  const id = await paidOrder({ at: h.clock.now });
  await h.mails.onPaid(id, { source: "browser", hints: { lang: "en", shippingMethod: "yupack" } });
  await settle();
  await h.mails.onPaid(id, { source: "webhook" });
  await h.mails.sweep();
  assert.deepEqual(h.sent.map((m) => m.to).sort(), [om.ADMIN_TO, "buyer@example.com"].sort());
  assert.equal(h.sent.find((m) => m.to === "buyer@example.com").subject, "receipt en");
  assert.match(h.sent.find((m) => m.to === om.ADMIN_TO).text, /配送方法：ゆうパック/);
});

test("Gmail refusing the sign-in (today's failure): recorded, retried with a back-off, sent once it works again", { skip }, async () => {
  await clear();
  let down = true;
  const h = harness({ fail: () => (down ? Object.assign(new Error("Invalid login"), { code: "EAUTH", responseCode: 535, command: "AUTH PLAIN" }) : null) });
  await h.mails.ready();
  h.advance(2 * 60e3);
  const id = await paidOrder({ at: h.clock.now });
  await h.mails.onPaid(id, { hints: { lang: "ja" } });
  await settle();
  let r = await rec(id);
  assert.deepEqual([r.admin.status, r.admin.attempts, r.admin.lastError, r.customer.status], ["failed", 1, "EAUTH", "failed"]);
  assert.equal(r.admin.nextAt.toMillis(), h.clock.now + 60e3, "next try after a minute");
  await h.mails.sweep();
  assert.equal((await rec(id)).admin.attempts, 1, "not before its time");
  h.advance(61e3);
  await h.mails.sweep();
  r = await rec(id);
  assert.deepEqual([r.admin.status, r.admin.attempts], ["failed", 2]);
  assert.equal(r.admin.nextAt.toMillis(), h.clock.now + 5 * 60e3);
  down = false;
  h.advance(5 * 60e3 + 1000);
  await h.mails.sweep();
  r = await rec(id);
  assert.deepEqual([r.admin.status, r.customer.status, r.admin.attempts], ["sent", "sent", 3]);
  assert.equal(h.sent.length, 2);
  await h.mails.sweep();
  assert.equal(h.sent.length, 2);
});

test("the mail account recovering sends the waiting mails at once (checkMail), without waiting for the back-off", { skip }, async () => {
  await clear();
  let down = true;
  const h = harness({ fail: () => (down ? Object.assign(new Error("Invalid login"), { code: "EAUTH", command: "AUTH PLAIN" }) : null) });
  let verifyOk = false;
  const mails = om.createOrderMails({ ...{ getDb: () => db, getStripe: () => null }, sendMail: async (m) => { if (down) throw Object.assign(new Error("x"), { code: "EAUTH" }); h.sent.push(m); return {}; },
    verifyMail: async () => { if (!verifyOk) throw Object.assign(new Error("Invalid login"), { code: "EAUTH" }); },
    receiptMessage: (t, d) => ({ to: d.email, subject: "r", html: "" }), productNames: async () => ({}), addressText: async () => "", orderNotice,
    log: { log() {}, error() {} }, clock: () => h.clock.now });
  await mails.ready();
  h.advance(2 * 60e3);
  const id = await paidOrder({ at: h.clock.now });
  await mails.onPaid(id, { hints: { lang: "ja" } });
  await settle();
  assert.deepEqual(await mails.checkMail(), { ok: false, error: "EAUTH" });
  const health = (await db.collection(om.HEALTH).doc("smtp").get()).data();
  assert.equal(health.ok, false);
  const report = await om.report(db, { now: h.clock.now + om.OVERDUE_MS + 1 });
  assert.equal(report.smtp.ok, false, "the shipping page shows the mail account is down");
  assert.deepEqual(report.orders[0].problems, ["admin_late", "customer_late"], "and the order not yet notified");
  down = false; verifyOk = true;
  h.advance(20e3); // well before the 1-minute back-off
  assert.deepEqual(await mails.checkMail(), { ok: true, error: null });
  assert.equal(h.sent.length, 2);
  assert.equal((await rec(id)).admin.status, "sent");
});

test("a mail that may have gone (lost after handing it over, or a restart while sending) is never resent on its own", { skip }, async () => {
  await clear();
  const h = harness({ fail: (m) => (m.to === om.ADMIN_TO ? Object.assign(new Error("timeout"), { code: "ETIMEDOUT", command: "DATA" }) : null) });
  await h.mails.ready();
  h.advance(2 * 60e3);
  const id = await paidOrder({ at: h.clock.now });
  await h.mails.onPaid(id, { hints: { lang: "ja" } });
  await settle();
  let r = await rec(id);
  assert.deepEqual([r.admin.status, r.customer.status], ["uncertain", "sent"]);
  h.advance(3 * 86400e3);
  await h.mails.sweep();
  assert.equal((await rec(id)).admin.status, "uncertain");
  // A send that stopped half way: the server restarted after claiming it (or nodemailer was still trying).
  const id2 = await paidOrder({ at: h.clock.now });
  await db.collection(om.MAILS).doc(id2).set(om.initialRecord(id2, await orderDoc(id2), { source: "webhook", hints: { lang: "ja" }, now: h.clock.now, cutoverAt: 0 }));
  assert.ok(await om.claim(db, id2, "admin", h.clock.now)); // claimed, then the process died
  await h.mails.sweep();
  assert.equal((await rec(id2)).admin.status, "sending", "still within its lease");
  h.advance(om.LEASE_MS + 1000);
  await h.mails.sweep();
  r = await rec(id2);
  assert.deepEqual([r.admin.status, r.admin.lastError], ["uncertain", "STOPPED_WHILE_SENDING"]);
  assert.equal(h.sent.filter((m) => m.to === om.ADMIN_TO).length, 0, "the shop's mail for id2 was never sent twice");
  // Staff checked Gmail's 送信済み: 再送 sends it once; pressing again is refused; 確認済み on another.
  await om.requestResend(db, { orderId: id, kind: "admin", actor: "staff:test" }, h.clock.now);
  await assert.rejects(om.requestResend(db, { orderId: id, kind: "admin", actor: "staff:test" }, h.clock.now), /MAIL_NOT_RESENDABLE/);
  const ok = harness({ now: h.clock.now });
  await ok.mails.processOrder(id);
  await ok.mails.processOrder(id);
  assert.equal(ok.sent.length, 1);
  assert.equal((await rec(id)).admin.status, "sent");
  await om.markChecked(db, { orderId: id2, kind: "admin", actor: "staff:test" }, h.clock.now);
  r = await rec(id2);
  assert.deepEqual([r.admin.status, r.admin.checkedFrom], ["checked", "uncertain"]);
  await assert.rejects(om.markChecked(db, { orderId: id2, kind: "admin", actor: "staff:test" }, h.clock.now), /MAIL_NOT_CHECKABLE/);
});

test("after 12 failed attempts: gave_up, listed for staff, never retried on its own", { skip }, async () => {
  await clear();
  const h = harness({ fail: () => Object.assign(new Error("Invalid login"), { code: "EAUTH" }) });
  await h.mails.ready();
  h.advance(2 * 60e3);
  const id = await paidOrder({ at: h.clock.now });
  await h.mails.onPaid(id, { hints: { lang: "ja" } });
  await settle();
  for (let i = 0; i < 14; i += 1) { h.advance(13 * 3600e3); await h.mails.sweep(); }
  const r = await rec(id);
  assert.deepEqual([r.admin.status, r.admin.attempts, r.open], ["gave_up", om.MAX_ATTEMPTS, false]);
  const report = await om.report(db, { now: h.clock.now });
  assert.deepEqual(report.orders[0].problems, ["admin_gave_up", "customer_gave_up"]);
});

test("orders paid before this went live are never mailed (legacy); the approved R-2WTBMRN3 is resent once; test orders never", { skip }, async () => {
  await clear();
  const h = harness();
  const cut = await h.mails.ready(); // START + 1 minute
  const earlier = await paidOrder({ at: START - 3600e3 });
  const target = await paidOrder({ at: Date.parse("2026-12-05T01:59:00Z"), id: "pi_3TargetXXXXXX2wTbMRN3" });
  const testOrder = await paidOrder({ at: cut + 1000, livemode: false });
  assert.equal(om.refOf(target), "R-2WTBMRN3");
  h.advance(2 * 60e3);
  await h.mails.sweep({ findMissing: true }); // the sweep finds paid orders with no record
  assert.deepEqual([(await rec(earlier)).admin.status, (await rec(target)).admin.status, (await rec(testOrder)).admin.status], ["legacy", "legacy", "skipped_test"]);
  assert.equal(h.sent.length, 0, "no earlier order mailed");
  assert.deepEqual(await h.mails.applyApproved(), [{ ref: "R-2WTBMRN3", applied: true, kinds: ["admin", "customer"] }]);
  await h.mails.sweep();
  assert.deepEqual(h.sent.map((m) => m.to).sort(), [om.ADMIN_TO, "buyer@example.com"].sort());
  // A restart applies nothing again.
  assert.deepEqual(await h.mails.applyApproved(), [{ ref: "R-2WTBMRN3", applied: false, reason: "ALREADY_APPLIED" }]);
  await h.mails.sweep();
  assert.equal(h.sent.length, 2);
  // The report: R-2WTBMRN3 sent, the earlier order waiting for staff to confirm.
  const report = await om.report(db, { now: h.clock.now });
  const byRef = Object.fromEntries(report.orders.map((o) => [o.ref, o]));
  assert.deepEqual([byRef["R-2WTBMRN3"].admin.status, byRef["R-2WTBMRN3"].customer.status], ["sent", "sent"]);
  assert.deepEqual(byRef[om.refOf(earlier)].problems, ["admin_legacy", "customer_legacy"]);
  assert.deepEqual(byRef[om.refOf(testOrder)].problems, []);
  assert.equal((await om.statusFor(db, [earlier]))[earlier].admin, "legacy");
});

test("an approved resend of a record already sent does nothing", { skip }, async () => {
  await clear();
  const h = harness();
  await h.mails.ready();
  h.advance(2 * 60e3);
  const id = await paidOrder({ at: h.clock.now, id: "pi_3OtherXXXXXXX2wTbMRN3" });
  await h.mails.onPaid(id, { hints: { lang: "ja" } });
  await settle();
  assert.equal(h.sent.length, 2);
  const results = await om.applyApprovedResends(db, { now: h.clock.now, cutoverAt: 0, list: [{ ref: "R-2WTBMRN3", paidOn: "2026-12-05", kinds: ["admin", "customer"], evidence: "test" }] });
  assert.deepEqual(results, [{ ref: "R-2WTBMRN3", applied: false, kinds: [] }]);
  await h.mails.sweep();
  assert.equal(h.sent.length, 2);
});

test("the hourly check: logs the state; once a day from 9:00 one mail to the shop, only when something needs a look", { skip }, async () => {
  await clear();
  const h = harness({ fail: (m) => (m.to === om.ADMIN_TO && !String(m.subject).startsWith("【要確認】") ? Object.assign(new Error("t"), { code: "ETIMEDOUT", command: "DATA" }) : null) });
  await h.mails.ready();
  h.advance(2 * 60e3);
  const id = await paidOrder({ at: h.clock.now });
  await h.mails.onPaid(id, { hints: { lang: "ja" } });
  await settle();
  // Before 9:00 JST: logged only.
  h.clock.now = Date.parse("2026-12-05T23:30:00Z"); // 08:30 JST on the 6th
  assert.equal((await h.mails.dailyCheck()).reason, "BEFORE_9");
  assert.ok(h.logs.some((l) => l.includes("Order notice check:") && l.includes(om.refOf(id))));
  h.clock.now = Date.parse("2026-12-06T00:10:00Z"); // 09:10 JST
  const late = async () => [{ ref: "R-LATE0001", shipBy: "2026-12-04" }];
  assert.equal((await h.mails.dailyCheck({ lateOrders: late })).sent, true);
  assert.equal((await h.mails.dailyCheck({ lateOrders: late })).sent, false, "once a day");
  const digest = h.sent.filter((m) => String(m.subject).startsWith("【要確認】"));
  assert.equal(digest.length, 1);
  assert.match(digest[0].text, new RegExp(`${om.refOf(id)}.*送信済みか不明`));
  assert.match(digest[0].text, /R-LATE0001（期限 2026-12-04）/);
  assert.doesNotMatch(digest[0].text, /buyer@example\.com|鎌倉/, "order numbers only");
});

test("the webhook's step failed: the sweep finds the paid order and sends; one paid long ago (e.g. mailed by an earlier version after a rollback) is listed, never sent", { skip }, async () => {
  await clear();
  const h = harness();
  await h.mails.ready();
  h.advance(3 * 3600e3);
  const recent = await paidOrder({ at: h.clock.now - 5 * 60e3 });
  const old = await paidOrder({ at: h.clock.now - 2 * 3600e3 });
  await h.mails.sweep();
  assert.equal(h.sent.length, 0, "missing records are looked for every 10 minutes, not every sweep");
  await h.mails.sweep({ findMissing: true });
  assert.deepEqual([(await rec(recent)).admin.status, (await rec(old)).admin.status], ["sent", "legacy"]);
  assert.equal(h.sent.filter((m) => m.to === om.ADMIN_TO).length, 1);
  assert.match(h.sent[0].text, new RegExp(om.refOf(recent)));
  // The old one is mailed to the shop in the daily check (it is after the cutover): staff look at Gmail's 送信済み.
  h.clock.now = Date.parse("2026-12-06T00:30:00Z");
  await h.mails.dailyCheck();
  const digest = h.sent.find((m) => String(m.subject).startsWith("【要確認】"));
  assert.match(digest.text, new RegExp(om.refOf(old)));
});

test("the report: an order from before this existed without a record reads legacy (not missing); test orders skipped; statusFor agrees", { skip }, async () => {
  await clear();
  const h = harness();
  const cut = await h.mails.ready();
  const before = await paidOrder({ at: cut - 20 * 86400e3 });
  const testOrder = await paidOrder({ at: cut - 86400e3, livemode: false });
  const r = await om.report(db, { now: cut + 3600e3 });
  const byId = Object.fromEntries(r.orders.map((o) => [o.orderId, o]));
  assert.deepEqual([byId[before].admin.status, byId[before].customer.status, byId[before].problems], ["legacy", "legacy", ["admin_legacy", "customer_legacy"]]);
  assert.deepEqual(byId[testOrder].problems, []);
  const st = await om.statusFor(db, [{ id: before, paidAt: new Date(cut - 20 * 86400e3), livemode: true }, { id: testOrder, paidAt: new Date(cut), livemode: false }]);
  assert.deepEqual(st[before], { admin: "legacy", customer: "legacy" });
  assert.deepEqual(st[testOrder], { admin: "skipped_test", customer: "skipped_test" });
  // The daily check lists it in the log, but does not mail the shop about orders from before.
  h.clock.now = Date.parse("2026-12-06T00:30:00Z");
  const d = await h.mails.dailyCheck();
  assert.equal(d.sent, false);
  assert.ok(h.logs.some((l) => l.includes("Order notice check:") && l.includes(om.refOf(before))));
});

test("after a restart (or a rollback and redeploy), a paid order without a record from before this process started is listed, never sent", { skip }, async () => {
  await clear();
  const first = harness();
  await first.mails.ready();
  first.advance(3 * 3600e3);
  const id = await paidOrder({ at: first.clock.now - 60e3 }); // paid a minute before the new process; no record
  const second = harness({ now: first.clock.now });
  await second.mails.sweep({ findMissing: true });
  assert.equal((await rec(id)).admin.status, "legacy");
  assert.equal(second.sent.length, 0);
  // One paid after the start is sent by the same sweep.
  second.advance(60e3);
  const later = await paidOrder({ at: second.clock.now });
  await second.mails.sweep({ findMissing: true });
  assert.equal((await rec(later)).admin.status, "sent");
});
