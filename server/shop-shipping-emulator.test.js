"use strict";

// 2026-12-05: shipping from the chat (server/shop-shipping.js, ChatGPT and RYUGE Company through the MCP tools), on real
// Firestore transactions (local emulator only). What must hold: an order is shipped once and its customer mailed once,
// whatever is sent again or at the same moment; nothing at all is done while any part of the instruction is unclear;
// a tracking number added later mails once (or not at all when the shipped mail failed: the resend carries it).
// Skipped unless FIRESTORE_EMULATOR_HOST is set (CI runs it under `firebase emulators:exec`). Never production data.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const ss = require("./shop-shipping");
const of = require("./order-fulfillment");
const notice = require("./shipping-notice");
const orders = require("./orders");
const om = require("./order-mails");
const tools = require("./mcp-tools");

const emulator = process.env.FIRESTORE_EMULATOR_HOST;
const skip = emulator ? false : "FIRESTORE_EMULATOR_HOST not set";
const NOW = Date.UTC(2027, 0, 12, 3);
let db;

async function clear(name) {
  const snaps = await db.collection(name).limit(500).get();
  await Promise.all(snaps.docs.map((d) => d.ref.delete()));
}
test.before(async () => {
  if (skip) return;
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(emulator)) throw new Error("EMULATOR_HOST_MUST_BE_LOCAL");
  const admin = require("firebase-admin");
  db = admin.firestore(admin.initializeApp({ projectId: "demo-ryuge-inventory" }, "shop-shipping-" + crypto.randomUUID()));
  // This file reads "the recent orders" (as the chat does): start from none.
  for (const c of [of.ORDERS, notice.MAILS, of.OPS, om.MAILS]) await clear(c);
});

const rid = () => crypto.randomUUID();
let seq = 0;
async function paidOrder({ livemode = true, email = "buyer@example.com", items = "enma-jimma:1@1800", country = "JP" } = {}) {
  const id = "pi_ss" + crypto.randomBytes(8).toString("hex");
  const at = Math.floor((NOW - 3600e3 + (seq += 1) * 1000) / 1000);
  const intent = { id, object: "payment_intent", status: "succeeded", amount: 2050, currency: "jpy", livemode, created: at,
    metadata: { items, subtotal: "1800", shipping: "250", countryCode: country }, latest_charge: { id: "ch_" + id.slice(3), created: at,
      billing_details: { name: "Test Buyer", email, phone: "0900000000", address: { country, postal_code: "2470062", state: "神奈川県", city: "鎌倉市", line1: "1-2-3", line2: "" } } } };
  assert.deepEqual(await orders.recordPaidOrder(db, null, intent), { recorded: true });
  return id;
}
const refOf = (id) => of.ref(id);
const orderOf = async (id) => (await db.collection(of.ORDERS).doc(id).get()).data();
const mailDoc = async (key) => (await db.collection(notice.MAILS).doc(key).get()).data();
function mailer({ fail = false } = {}) {
  const sent = [];
  const sendMail = async (m) => { if (fail) throw new Error("smtp down"); sent.push(m); };
  return { sent, sendMail };
}
const ctxOf = (sendMail, extra = {}) => ({ actor: "mcp-chatgpt:test", now: NOW, keyPrefix: "mcp-test0001", requireInstruction: true, sendMail, log: { error() {} },
  onMailFailed: null, orderMails: null, ...extra });

test("ship by order number: shipped, the customer mailed once with the tracking number; the same request again, or a new one, does nothing more", { skip }, async () => {
  const id = await paidOrder();
  const ref = refOf(id);
  const { sent, sendMail } = mailer();
  const request = rid();
  const instruction = `${ref} をクリックポストで発送しました。追跡番号は１２３４－５６７８－９０１３です`;
  const items = [{ order: ref.toLowerCase(), method: "clickpost", tracking_number: "１２３４－５６７８－９０１３" }];
  const r = await ss.ship(db, { items, request_id: request }, ctxOf(sendMail, { instruction }));
  assert.equal(r.status, "DONE");
  assert.deepEqual([r.results[0].outcome, r.results[0].ref, r.results[0].trackingNumber, r.results[0].mailStatus], ["shipped", ref, "1234-5678-9013", "sent"]);
  assert.match(r.results[0].trackingUrl, /reqCodeNo1=123456789013$/);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /クリックポスト[\s\S]*・お問い合わせ番号：1234-5678-9013/);
  const o = await orderOf(id);
  assert.deepEqual([o.fulfillment.status, o.fulfillment.method, o.fulfillment.trackingNumber, o.fulfillment.shippedBy], ["shipped", "clickpost", "1234-5678-9013", "mcp-chatgpt:test"]);
  // The same request (a retry): the first answer, no second mail.
  const again = await ss.ship(db, { items, request_id: request }, ctxOf(sendMail, { instruction }));
  assert.equal(again.results[0].outcome, "already_shipped");
  // A new request for the same order and number: already shipped, nothing sent.
  const other = await ss.ship(db, { items, request_id: rid() }, ctxOf(sendMail, { instruction }));
  assert.deepEqual([other.status, other.results[0].outcome, other.results[0].mailStatus], ["DONE", "already_shipped", "sent"]);
  assert.equal(sent.length, 1, "one mail in all");
  // A different number on an order already shipped: asked, nothing changed.
  const different = await ss.ship(db, { items: [{ order: ref, method: "clickpost", tracking_number: "1111-2222-3332" }], request_id: rid() },
    ctxOf(sendMail, { instruction: `${ref} 1111-2222-3332` }));
  assert.equal(different.status, "NEEDS_CONFIRMATION");
  assert.equal(different.results[0].issues[0].code, "ALREADY_SHIPPED_DIFFERENT");
  assert.equal((await orderOf(id)).fulfillment.trackingNumber, "1234-5678-9013");
});

test("the same order shipped from two chats at the same moment: shipped once, mailed once", { skip }, async () => {
  const id = await paidOrder();
  const ref = refOf(id);
  const { sent, sendMail } = mailer();
  const instruction = `${ref} レターパックプラス 2222-3333-4444`;
  const items = [{ order: ref, method: "letterpack_plus", tracking_number: "222233334444" }];
  const results = await Promise.all(Array.from({ length: 5 }, (_, i) => ss.ship(db, { items, request_id: rid() }, ctxOf(sendMail, { instruction, keyPrefix: `mcp-chat000${i}` }))));
  assert.equal(results.filter((r) => r.results[0].outcome === "shipped").length, 1);
  assert.equal(sent.length, 1);
  assert.equal((await mailDoc(`order_${id}`)).status, "sent");
});

test("unclear instructions do nothing at all: an ambiguous product, an unknown order, a number not in the CEO's words, a number already on another order", { skip }, async () => {
  const a = await paidOrder({ items: "enma-karamo:1@1800" });
  const b = await paidOrder({ items: "enma-karamo:2@1800" });
  const c = await paidOrder({ items: "enma-amarelo-bourbon:1@1800" });
  const { sent, sendMail } = mailer();
  // Two open orders contain カラモ: which one? The batch (with a clear second item) is not started.
  const batch = await ss.ship(db, { items: [{ product: "カラモ", method: "clickpost", tracking_number: "3333-4444-5556" },
    { order: refOf(c), method: "clickpost", tracking_number: "3333-4444-6665" }], request_id: rid() },
  ctxOf(sendMail, { instruction: `カラモを3333-4444-5556、${refOf(c)}を3333-4444-6665で発送` }));
  assert.equal(batch.status, "NEEDS_CONFIRMATION");
  assert.equal(batch.results[0].issues[0].code, "AMBIGUOUS_ORDER");
  assert.deepEqual(batch.results[0].issues[0].candidates.map((x) => x.ref).sort(), [refOf(a), refOf(b)].sort());
  assert.equal(batch.results[1].outcome, "not_started");
  assert.ok(batch.questions.length >= 1);
  for (const id of [a, b, c]) assert.equal(of.stateOf(await orderOf(id)), "new", "nothing shipped");
  assert.equal(sent.length, 0);
  // A product that matches one order: found, and must also be in the CEO's words.
  const byProduct = await ss.ship(db, { items: [{ product: "アマレロ", method: "clickpost", tracking_number: "3333-4444-6665" }], request_id: rid(), dry_run: true },
    ctxOf(sendMail, { instruction: "アマレロを3333-4444-6665で発送しました" }));
  assert.deepEqual([byProduct.status, byProduct.results[0].ref], ["PREVIEW", refOf(c)]);
  // The number is not in the CEO's words (a model's guess): asked.
  const guessed = await ss.ship(db, { items: [{ order: refOf(c), method: "clickpost", tracking_number: "3333-4444-6676" }], request_id: rid() },
    ctxOf(sendMail, { instruction: `${refOf(c)}を発送しました` }));
  assert.equal(guessed.results[0].issues.map((i) => i.code).join(), "NOT_IN_INSTRUCTION");
  // An order the shop does not have; the product does not match the order.
  const unknown = await ss.ship(db, { items: [{ order: "R-ZZZZZZZZ", method: "clickpost" }], request_id: rid() }, ctxOf(sendMail, { instruction: "R-ZZZZZZZZ" }));
  assert.equal(unknown.results[0].issues[0].code, "ORDER_NOT_FOUND");
  const mismatch = await ss.ship(db, { items: [{ order: refOf(c), product: "カラモ", method: "clickpost" }], request_id: rid() }, ctxOf(sendMail, { instruction: `${refOf(c)} カラモ` }));
  assert.equal(mismatch.results[0].issues[0].code, "PRODUCT_MISMATCH");
  // A number already used by another order: asked; confirm_tracking (the CEO said one parcel) lets it through.
  const shipped = await paidOrder({ items: "enma-kindiio:1@1800" });
  await ss.ship(db, { items: [{ order: refOf(shipped), method: "yupack", tracking_number: "5555-6666-7773" }], request_id: rid() }, ctxOf(sendMail, { instruction: `${refOf(shipped)} 5555-6666-7773` }));
  const reuse = await ss.ship(db, { items: [{ order: refOf(c), method: "yupack", tracking_number: "5555-6666-7773" }], request_id: rid() }, ctxOf(sendMail, { instruction: `${refOf(c)} 5555-6666-7773` }));
  assert.equal(reuse.results[0].issues[0].code, "TRACKING_IN_USE");
  // A domestic number of the wrong length: asked; once the CEO confirms, shipped.
  const odd = await ss.ship(db, { items: [{ order: refOf(c), method: "clickpost", tracking_number: "12345678" }], request_id: rid() }, ctxOf(sendMail, { instruction: `${refOf(c)} 12345678` }));
  assert.equal(odd.results[0].issues[0].code, "TRACKING_FORMAT_UNUSUAL");
  // confirm_tracking set by the model alone (the CEO's words say no such thing): still asked.
  const selfConfirmed = await ss.ship(db, { items: [{ order: refOf(c), method: "clickpost", tracking_number: "12345678", confirm_tracking: true }], request_id: rid() },
    ctxOf(sendMail, { instruction: `${refOf(c)} 12345678` }));
  assert.equal(selfConfirmed.status, "NEEDS_CONFIRMATION");
  // Two orders with their numbers swapped by the model: asked, nothing done.
  const swapped = await ss.ship(db, { items: [{ order: refOf(a), method: "clickpost", tracking_number: "1111-2222-3332" }, { order: refOf(c), method: "clickpost", tracking_number: "2222-3333-4444" }],
    request_id: rid() }, ctxOf(sendMail, { instruction: `${refOf(a)} は 2222-3333-4444、${refOf(c)} は 1111-2222-3332 で発送` }));
  assert.equal(swapped.status, "NEEDS_CONFIRMATION");
  assert.ok(swapped.results.every((x) => x.issues.some((i) => i.code === "PAIRING_UNCLEAR")));
  const confirmed = await ss.ship(db, { items: [{ order: refOf(c), method: "clickpost", tracking_number: "12345678", confirm_tracking: true }], request_id: rid() },
    ctxOf(sendMail, { instruction: `${refOf(c)} 12345678 で合っています` }));
  assert.equal(confirmed.results[0].outcome, "shipped");
  // No CEO words at all: refused before anything is read.
  await assert.rejects(ss.ship(db, { items: [{ order: refOf(a), method: "clickpost" }], request_id: rid() }, ctxOf(sendMail, { instruction: "" })), { code: "INSTRUCTION_REQUIRED" });
});

test("a batch: several orders shipped, each mailed once; a test order is shipped without a mail", { skip }, async () => {
  const ids = [await paidOrder(), await paidOrder(), await paidOrder({ livemode: false })];
  const { sent, sendMail } = mailer();
  const numbers = ["6000-0000-0014", "6000-0000-0025", "6000-0000-0003"];
  const items = ids.map((id, i) => ({ order: refOf(id), method: "letterpack_light", tracking_number: numbers[i] }));
  const instruction = ids.map((id, i) => `${refOf(id)} ${numbers[i]}`).join("\n");
  const r = await ss.ship(db, { items, request_id: rid() }, ctxOf(sendMail, { instruction }));
  assert.equal(r.status, "DONE");
  assert.deepEqual(r.results.map((x) => [x.outcome, x.mailStatus]), [["shipped", "sent"], ["shipped", "sent"], ["shipped", "skipped_test"]]);
  assert.equal(sent.length, 2);
});

test("a tracking number added later: one 「お問い合わせ番号のお知らせ」; a correction only when asked; a failed shipped mail carries the number when resent", { skip }, async () => {
  const id = await paidOrder();
  const ref = refOf(id);
  const { sent, sendMail } = mailer();
  // Shipped by letter pack without a number.
  await ss.ship(db, { items: [{ order: ref, method: "letterpack_light" }], request_id: rid() }, ctxOf(sendMail, { instruction: `${ref} レターパックライトで発送` }));
  assert.equal(sent.length, 1);
  assert.doesNotMatch(sent[0].text, /お問い合わせ番号/);
  const request = rid();
  const items = [{ order: ref, tracking_number: "7000-1111-2220" }];
  const add = await ss.addTracking(db, { items, request_id: request }, ctxOf(sendMail, { instruction: `${ref}の追跡番号は7000-1111-2220` }));
  assert.deepEqual([add.status, add.results[0].outcome, add.results[0].mailStatus], ["DONE", "added", "sent"]);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].subject, "【龍華珈琲】お問い合わせ番号のお知らせ");
  assert.match(sent[1].text, /2027年1月12日に発送いたしました珈琲豆の、お問い合わせ番号をお知らせいたします。[\s\S]*・お問い合わせ番号：7000-1111-2220/);
  // Again (same request, or a new one): nothing more.
  assert.equal((await ss.addTracking(db, { items, request_id: request }, ctxOf(sendMail, { instruction: `${ref} 7000-1111-2220` }))).results[0].outcome, "unchanged");
  assert.equal((await ss.addTracking(db, { items, request_id: rid() }, ctxOf(sendMail, { instruction: `${ref} 7000-1111-2220` }))).results[0].outcome, "unchanged");
  assert.equal(sent.length, 2);
  // A different number: asked; with replace (the CEO's correction) a 訂正 mail, and the earlier number kept.
  const wrong = await ss.addTracking(db, { items: [{ order: ref, tracking_number: "7000-1111-3336" }], request_id: rid() }, ctxOf(sendMail, { instruction: `${ref} 7000-1111-3336` }));
  assert.equal(wrong.results[0].issues[0].code, "TRACKING_ALREADY_SET");
  const fixed = await ss.addTracking(db, { items: [{ order: ref, tracking_number: "7000-1111-3336", replace: true }], request_id: rid() },
    ctxOf(sendMail, { instruction: `${ref}の番号を7000-1111-3336に直して` }));
  assert.deepEqual([fixed.results[0].outcome, fixed.results[0].previousTrackingNumber, fixed.results[0].mailStatus], ["corrected", "7000-1111-2220", "sent"]);
  assert.equal(sent[2].subject, "【龍華珈琲】お問い合わせ番号の訂正");
  assert.deepEqual((await orderOf(id)).fulfillment.previousTrackingNumbers, ["7000-1111-2220"]);
  // An order not shipped yet cannot take a number here.
  const open = await paidOrder();
  const notShipped = await ss.addTracking(db, { items: [{ order: refOf(open), tracking_number: "7000-1111-4445" }], request_id: rid() }, ctxOf(sendMail, { instruction: `${refOf(open)} 7000-1111-4445` }));
  assert.equal(notShipped.results[0].issues[0].code, "NOT_SHIPPED");

  // The shipped mail failed (Gmail down): adding the number sends no second mail; the resend carries it; once only.
  const failing = await paidOrder();
  const down = mailer({ fail: true });
  const f1 = await ss.ship(db, { items: [{ order: refOf(failing), method: "letterpack_light" }], request_id: rid() }, ctxOf(down.sendMail, { instruction: `${refOf(failing)} 発送` }));
  assert.equal(f1.results[0].mailStatus, "failed");
  const up = mailer();
  const t = await ss.addTracking(db, { items: [{ order: refOf(failing), tracking_number: "8000-1111-2224" }], request_id: rid() }, ctxOf(up.sendMail, { instruction: `${refOf(failing)} 8000-1111-2224` }));
  assert.deepEqual([t.results[0].outcome, t.results[0].mailStatus], ["added", "with_shipped_mail_resend"]);
  assert.equal(up.sent.length, 0);
  // The CEO's words must name the order.
  assert.equal((await ss.resendShippingMail(db, { order: refOf(failing) }, ctxOf(up.sendMail, { instruction: "発送メールを再送して" }))).issues[0].code, "NOT_IN_INSTRUCTION");
  await assert.rejects(ss.resendShippingMail(db, { order: refOf(failing) }, ctxOf(up.sendMail)), { code: "INSTRUCTION_REQUIRED" });
  const say = { instruction: `${refOf(failing)} の発送メールを再送して` };
  const resent = await ss.resendShippingMail(db, { order: refOf(failing) }, ctxOf(up.sendMail, say));
  assert.deepEqual([resent.status, resent.mailKind, resent.mailStatus], ["DONE", "shipped", "sent"]);
  assert.match(up.sent[0].text, /本日、珈琲豆を発送いたしました。[\s\S]*8000-1111-2224/);
  const twice = await Promise.all([ss.resendShippingMail(db, { order: refOf(failing) }, ctxOf(up.sendMail, say)), ss.resendShippingMail(db, { order: refOf(failing) }, ctxOf(up.sendMail, say))]);
  assert.deepEqual(twice.map((x) => x.status), ["NOT_RESENT", "NOT_RESENT"]);
  assert.equal(up.sent.length, 1, "the resend is sent once");

  // A → B → A: each number registered gets its own mail (the third is a 訂正 again, not "already sent").
  const aba = await paidOrder();
  const r3 = refOf(aba);
  const m3 = mailer();
  await ss.ship(db, { items: [{ order: r3, method: "clickpost", tracking_number: "3333-4444-5556" }], request_id: rid() }, ctxOf(m3.sendMail, { instruction: `${r3} クリックポスト 3333-4444-5556` }));
  const toB = await ss.addTracking(db, { items: [{ order: r3, tracking_number: "3333-4444-6665", replace: true }], request_id: rid() }, ctxOf(m3.sendMail, { instruction: `${r3} を 3333-4444-6665 に直して` }));
  assert.deepEqual([toB.results[0].outcome, toB.results[0].mailStatus], ["corrected", "sent"]);
  const toA = await ss.addTracking(db, { items: [{ order: r3, tracking_number: "3333-4444-5556", replace: true }], request_id: rid() }, ctxOf(m3.sendMail, { instruction: `${r3} やっぱり 3333-4444-5556 に直して` }));
  assert.deepEqual([toA.results[0].outcome, toA.results[0].mailStatus], ["corrected", "sent"]);
  assert.deepEqual(m3.sent.map((x) => x.subject), ["【龍華珈琲】珈琲を発送いたしました", "【龍華珈琲】お問い合わせ番号の訂正", "【龍華珈琲】お問い合わせ番号の訂正"]);
  assert.match(m3.sent[2].text, /3333-4444-5556/);

  // The customer never learnt the first number (its shipped mail failed, then a correction): no 「訂正」, the shipped mail resent carries the new one.
  const unknown = await paidOrder();
  const r4 = refOf(unknown);
  const down4 = mailer({ fail: true });
  await ss.ship(db, { items: [{ order: r4, method: "clickpost", tracking_number: "4321-8765-4323" }], request_id: rid() }, ctxOf(down4.sendMail, { instruction: `${r4} 4321-8765-4323` }));
  const up4 = mailer();
  const fix4 = await ss.addTracking(db, { items: [{ order: r4, tracking_number: "4321-8765-4312", replace: true }], request_id: rid() }, ctxOf(up4.sendMail, { instruction: `${r4} を 4321-8765-4312 に直して` }));
  assert.deepEqual([fix4.results[0].outcome, fix4.results[0].mailStatus], ["corrected", "with_shipped_mail_resend"]);
  assert.equal(up4.sent.length, 0);
});

test("order notices from the chat: 確認済み (no mail) and 再送 (only an uncertain / failed / legacy one, once)", { skip }, async () => {
  const id = await paidOrder();
  const ref = refOf(id);
  await om.ensureRecord(db, id, { source: "webhook", now: NOW, cutoverAt: NOW }); // paid before the cutover → legacy
  const rec = (await db.collection(om.MAILS).doc(id).get()).data();
  assert.deepEqual([rec.admin.status, rec.customer.status], ["legacy", "legacy"]);
  const checked = await ss.orderNotice(db, { order: ref, kind: "admin", action: "checked" }, ctxOf(null, { instruction: `${ref} の通知は確認済みにして` }));
  assert.deepEqual(checked.results, [{ kind: "admin", outcome: "checked", status: "checked" }]);
  const again = await ss.orderNotice(db, { order: ref, kind: "admin", action: "checked" }, ctxOf(null, { instruction: `${ref} の通知は確認済みにして` }));
  assert.equal(again.results[0].outcome, "unchanged");
  let processed = 0;
  const orderMails = { processOrder: async (orderId) => {
    processed += 1;
    const r = (await db.collection(om.MAILS).doc(orderId).get()).data();
    if (r.customer.status === "pending") await db.collection(om.MAILS).doc(orderId).update({ "customer.status": "sent" });
    return {};
  } };
  const resend = await ss.orderNotice(db, { order: ref, kind: "customer", action: "resend" }, ctxOf(null, { orderMails, instruction: `${ref} の確認メールを再送` }));
  assert.deepEqual(resend.results, [{ kind: "customer", outcome: "resent", status: "sent" }]);
  const resendAgain = await ss.orderNotice(db, { order: ref, kind: "customer", action: "resend" }, ctxOf(null, { orderMails, instruction: `${ref} の確認メールを再送` }));
  assert.deepEqual([resendAgain.results[0].outcome, resendAgain.results[0].reason, resendAgain.results[0].status], ["unchanged", "MAIL_NOT_RESENDABLE", "sent"]);
  assert.equal(processed, 1);
});

test("the MCP tools: a write connection ships with the CEO's words; a read-only one and a server without its mail account do nothing", { skip }, async () => {
  const id = await paidOrder();
  const ref = refOf(id);
  const { sent, sendMail } = mailer();
  const shipping = { sendMail, log: { error() {} } };
  const args = { request_id: rid(), items: [{ order: ref, method: "yupack", tracking_number: "9000-1111-2221" }], ceo_instruction: `${ref}をゆうパックで発送、9000-1111-2221` };
  await assert.rejects(tools.run(db, "ship_orders", args, { grant: { grantId: "gread", access: "read" }, now: NOW, shipping }), { code: "WRITE_NOT_ALLOWED" });
  await assert.rejects(tools.run(db, "ship_orders", args, { grant: { grantId: "gwrite", access: "write" }, now: NOW }), { code: "SHIPPING_UNAVAILABLE" });
  await assert.rejects(tools.run(db, "ship_orders", { ...args, ceo_instruction: undefined }, { grant: { grantId: "gwrite", access: "write" }, now: NOW, shipping }), { code: "INVALID_ARGUMENTS" });
  await assert.rejects(tools.run(db, "ship_orders", { ...args, items: [{ order: ref, method: "pigeon" }] }, { grant: { grantId: "gwrite", access: "write" }, now: NOW, shipping }), { code: "INVALID_ARGUMENTS" });
  assert.equal(of.stateOf(await orderOf(id)), "new");
  const r = await tools.run(db, "ship_orders", args, { grant: { grantId: "gwrite", access: "write" }, now: NOW, shipping });
  assert.deepEqual([r.status, r.results[0].outcome, r.results[0].mailStatus], ["DONE", "shipped", "sent"]);
  assert.match((await orderOf(id)).fulfillment.shippedBy, /^mcp-chatgpt:/);
  // ChatGPT sends the call again (same request id): the first answer, no second mail.
  const again = await tools.run(db, "ship_orders", args, { grant: { grantId: "gwrite", access: "write" }, now: NOW, shipping });
  assert.equal(again.results[0].outcome, "already_shipped");
  assert.equal(sent.length, 1);
  // The list reads the shipped order with its number.
  const list = await tools.run(db, "get_orders", { view: "shipped", kind: "order" }, { grant: { grantId: "gread", access: "read" }, now: NOW });
  assert.equal(list.parcels.find((p) => p.ref === ref).trackingNumber, "9000-1111-2221");
});
