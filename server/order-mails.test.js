"use strict";

// 2026-12-05: order notices (server/order-mails.js), the parts that need no Firestore. The emulator test
// (server/order-mails-emulator.test.js) covers the records, retries and "never twice" on real transactions.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const om = require("./order-mails");

test("only an error proving the message was not accepted is retried; anything that may have been delivered is not", () => {
  // Today's failure: Gmail refused the sign-in (nothing was transmitted).
  assert.equal(om.notAccepted({ code: "EAUTH", responseCode: 535, command: "AUTH PLAIN" }), true);
  assert.equal(om.notAccepted({ code: "EDNS", command: "CONN" }), true);
  assert.equal(om.notAccepted({ code: "EENVELOPE" }), true);
  assert.equal(om.notAccepted({ code: "EMESSAGE", responseCode: 552, command: "DATA" }), true, "the server answered with a refusal");
  assert.equal(om.notAccepted({ code: "EENVELOPE", responseCode: 550, command: "RCPT TO" }), true);
  assert.equal(om.notAccepted({ notSent: true }), true);
  // nodemailer marks every socket-level failure "CONN", at any stage (before or after the message was handed over).
  assert.equal(om.notAccepted({ code: "ECONNECTION", command: "CONN" }), false);
  assert.equal(om.notAccepted({ code: "ETIMEDOUT", command: "CONN" }), false);
  assert.equal(om.notAccepted({ code: "ESOCKET", command: "CONN" }), false);
  assert.equal(om.notAccepted({ code: "ECONNECTION", responseCode: 421, command: "CONN" }), false, "a reply read off a closing socket is not proof");
  assert.equal(om.notAccepted({ code: "ETIMEDOUT", command: "DATA" }), false);
  assert.equal(om.notAccepted(new Error("something else")), false);
  assert.equal(om.notAccepted(null), false);
});

test("the nodemailer in use still marks socket-level failures CONN (the reason they are never retried)", () => {
  const src = fs.readFileSync(require.resolve("nodemailer/lib/smtp-connection/index.js"), "utf8");
  assert.match(src, /this\._onSocketError = error => this\._onError\(error, 'ESOCKET', false, 'CONN'\)/);
});

test("a new record: live orders pending (the receipt waits briefly for its language), test orders and earlier orders never mailed", () => {
  const now = Date.UTC(2026, 11, 5, 3);
  const order = (o = {}) => ({ paidAt: new Date(now - 5000), livemode: true, customer: { email: "buyer@example.com" }, ...o });
  const live = om.initialRecord("pi_TestOrder0001", order(), { source: "webhook", now, cutoverAt: now - 3600e3 });
  assert.equal(live.ref, "R-RDER0001");
  assert.equal(live.admin.status, "pending");
  assert.equal(live.admin.nextAt.getTime(), now);
  assert.equal(live.customer.status, "pending");
  assert.equal(live.customer.nextAt.getTime(), now - 5000 + om.CUSTOMER_HINT_WAIT_MS);
  assert.equal(live.open, true);
  const hinted = om.initialRecord("pi_TestOrder0001", order(), { source: "browser", hints: { lang: "en", shippingMethod: "yupack", evil: "x" }, now, cutoverAt: 0 });
  assert.equal(hinted.customer.nextAt.getTime(), now);
  assert.deepEqual(hinted.hints, { lang: "en", shippingMethod: "yupack" });
  assert.deepEqual(om.initialRecord("pi_TestOrder0001", order(), { now, cutoverAt: 0, hints: { lang: "fr" } }).hints, {});
  const testMode = om.initialRecord("pi_TestOrder0001", order({ livemode: false }), { now, cutoverAt: 0 });
  assert.deepEqual([testMode.admin.status, testMode.customer.status, testMode.open], ["skipped_test", "skipped_test", false]);
  const noMail = om.initialRecord("pi_TestOrder0001", order({ customer: {} }), { now, cutoverAt: 0 });
  assert.deepEqual([noMail.admin.status, noMail.customer.status], ["pending", "no_email"]);
  const earlier = om.initialRecord("pi_TestOrder0001", order(), { now, cutoverAt: now });
  assert.deepEqual([earlier.admin.status, earlier.customer.status, earlier.open], ["legacy", "legacy", false]);
});

test("retries: 12 attempts over about two and a half days", () => {
  assert.equal(om.MAX_ATTEMPTS, 12);
  const hours = om.BACKOFF_MIN.slice(0, -1).reduce((a, b) => a + b, 0) / 60;
  assert.ok(hours > 48 && hours < 72, `${hours} h`);
});

test("R-2WTBMRN3 is the one approved resend, with its evidence", () => {
  assert.equal(om.APPROVED_RESENDS.length, 1);
  assert.deepEqual(om.APPROVED_RESENDS[0].kinds, ["admin", "customer"]);
  assert.equal(om.APPROVED_RESENDS[0].ref, "R-2WTBMRN3");
  assert.match(om.APPROVED_RESENDS[0].evidence, /EAUTH/);
});

test("/order-complete no longer sends any mail; the webhook starts the notices; payments and stock code unchanged", () => {
  const src = fs.readFileSync(path.join(__dirname, "index.js"), "utf8");
  const handler = src.slice(src.indexOf('app.post("/order-complete"'), src.indexOf("// ===== サブスク完了 ====="));
  assert.ok(handler.length > 100);
  assert.doesNotMatch(handler, /sendMail|sendUnifiedReceiptEmail|orderNotice\(/);
  assert.match(handler, /orderMails\.onPaid\(id, \{ source: "browser"/);
  assert.doesNotMatch(handler, /inventory\./, "the browser never moves stock");
  const webhook = src.slice(src.indexOf('app.post("/stripe-inventory-webhook"'), src.indexOf("// Factory (Jennifer) orders and refunds"));
  assert.match(webhook, /orderMails\.onPaid\(object\.id, \{ source: "webhook", hints: \{ shippingMethod: object\.metadata\?\.shippingMethod \} \}\)\.catch/, "never fails the webhook");
  // The stock and order steps of the webhook are as they were.
  assert.match(webhook, /const recorded = await orders\.recordPaidOrder\(db, stripe, object\);\n\s+if \(INVENTORY_ENABLED && reservationId\) await inventory\.finish\(db, reservationId, object\.id, "paid"\);/);
});
