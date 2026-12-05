"use strict";

// 2026-12-05: shipping from the chat, the parts that need no Firestore (shop-shipping-emulator.test.js covers the rest).
const test = require("node:test");
const assert = require("node:assert/strict");
const ss = require("./shop-shipping");
const notice = require("./shipping-notice");
const tools = require("./mcp-tools");
const oauth = require("./mcp-oauth");

test("order numbers as said in a chat", () => {
  assert.deepEqual(ss.orderKey("R-2WTBMRN3"), { kind: "order", ref: "R-2WTBMRN3" });
  assert.deepEqual(ss.orderKey("ｒ－２ｗｔｂｍｒｎ３"), { kind: "order", ref: "R-2WTBMRN3" });
  assert.deepEqual(ss.orderKey("2wtbmrn3"), { kind: "order", ref: "R-2WTBMRN3" });
  assert.deepEqual(ss.orderKey("R 2WTB MRN3"), { kind: "order", ref: "R-2WTBMRN3" });
  assert.deepEqual(ss.orderKey("SUB-bcdef9"), { kind: "subscription", ref: "SUB-BCDEF9" });
  assert.deepEqual(ss.orderKey("pi_3AbcDefGhi2WTBMRN3"), { kind: "order", id: "pi_3AbcDefGhi2WTBMRN3" });
  assert.equal(ss.orderKey("カラモ"), null);
  assert.equal(ss.orderKey("R-123"), null);
});

test("tracking numbers: full-width and any dash; domestic 11–12 digits; international S10 with its check digit; anything else asked, never guessed", () => {
  assert.deepEqual(notice.checkTracking("letterpack_plus", "１２３４ー５６７８－９０１３"), { number: "1234-5678-9013", compact: "123456789013", issues: [] });
  assert.deepEqual(notice.checkTracking("yupack", "12345678901"), { number: "12345678901", compact: "12345678901", issues: [] });
  assert.deepEqual(notice.checkTracking("clickpost", "1234 5678").issues, ["TRACKING_FORMAT_UNUSUAL"]);
  assert.deepEqual(notice.checkTracking("clickpost", "AB123456789JP").issues, ["TRACKING_FORMAT_UNUSUAL"]);
  // UPU S10 examples (check digit 8-6-4-2-3-5-9-7, mod 11).
  assert.deepEqual(notice.checkTracking("intl_air_packet", "rr473124829jp").issues, []);
  assert.deepEqual(notice.checkTracking("intl_air_packet", "RR473124828JP").issues, ["TRACKING_CHECK_DIGIT"]);
  assert.deepEqual(notice.checkTracking("intl_air_packet", "123456789013").issues, ["TRACKING_FORMAT_UNUSUAL"]);
  assert.equal(notice.s10CheckDigit("47312482"), 9);
  assert.throws(() => notice.checkTracking("clickpost", "12-34"), { code: "INVALID_TRACKING_NUMBER" });
  assert.throws(() => notice.checkTracking("clickpost", "<script>"), { code: "INVALID_TRACKING_NUMBER" });
  assert.match(notice.checkTracking("clickpost", "1234-5678-9013").number, notice.TRACKING_RE, "stored as the shipping page stores it");
  // 12 digits: the last is the first eleven mod 7 — a typo in one digit is asked back (confirmable).
  assert.deepEqual(notice.checkTracking("clickpost", "1234-5678-9012").issues, ["TRACKING_CHECK_DIGIT"]);
  assert.deepEqual(notice.checkTracking("clickpost", "1234-5678-9113").issues, ["TRACKING_CHECK_DIGIT"]);
});

test("the CEO's words must hold the order (number, or product when found by product) and the number", () => {
  const row = { kind: "order", id: "pi_3AbcDefGhi2WTBMRN3", ref: "R-2WTBMRN3", items: [{ id: "enma-karamo", name: "閻魔　エチオピア カラモ", quantity: 1 }] };
  const tracking = notice.checkTracking("clickpost", "1234-5678-9013");
  assert.equal(ss.inInstruction("r-2wtbmrn3 をクリックポスト １２３４ー５６７８ー９０１３ で発送", { row, tracking }), true);
  assert.equal(ss.inInstruction("R-2WTBMRN3 を発送", { row, tracking }), false, "a number the CEO never said");
  assert.equal(ss.inInstruction("カラモを 123456789013 で発送", { row, product: "カラモ", byProduct: true, tracking }), true);
  assert.equal(ss.inInstruction("カラモを 123456789013 で発送", { row, product: "カラモ", byProduct: false, tracking }), false, "a number chosen by the model, not found by product");
  assert.equal(ss.inInstruction("ケニアを 123456789013 で発送", { row, product: "カラモ", byProduct: true, tracking }), false);
});

test("the CEO's words: whole numbers only, each number with its own order, confirmation only when said", () => {
  const row = { kind: "order", id: "pi_3AbcDefGhi2WTBMRN3", ref: "R-2WTBMRN3", items: [{ id: "enma-karamo", name: "閻魔　エチオピア カラモ", quantity: 1 }] };
  const eleven = notice.checkTracking("yupack", "12345678901");
  // An 11-digit number inside a 12-digit one the CEO said is not "said".
  assert.equal(ss.inInstruction("R-2WTBMRN3 は 1234-5678-9013", { row, tracking: eleven }), false);
  assert.equal(ss.inInstruction("R-2WTBMRN3 は 1234 5678 9013", { row, tracking: notice.checkTracking("clickpost", "123456789013") }), true);
  assert.equal(ss.inInstruction("XR-2WTBMRN3Y は 1234-5678-9013", { row, tracking: notice.checkTracking("clickpost", "123456789013") }), false, "inside a longer word");
  const A = { kind: "order", id: "pi_aaaaaaaaaaaaAAAAAAAA", ref: "R-AAAAAAAA", items: [] };
  const B = { kind: "order", id: "pi_bbbbbbbbbbbbBBBBBBBB", ref: "R-BBBBBBBB", items: [] };
  const t1 = notice.checkTracking("clickpost", "1111-2222-3332");
  const t2 = notice.checkTracking("clickpost", "5555-6666-7773");
  const plan = (ta, tb) => [{ row: A, tracking: ta, found: { row: A } }, { row: B, tracking: tb, found: { row: B } }];
  assert.equal(ss.pairedAsSaid("R-AAAAAAAA は 1111-2222-3332、R-BBBBBBBB は 5555-6666-7773", plan(t1, t2)).size, 0);
  assert.equal(ss.pairedAsSaid("1111-2222-3332 は R-AAAAAAAA、5555-6666-7773 は R-BBBBBBBB", plan(t1, t2)).size, 0);
  assert.equal(ss.pairedAsSaid("R-AAAAAAAA は 1111-2222-3332、R-BBBBBBBB は 5555-6666-7773", plan(t2, t1)).size, 2, "swapped by the model");
  assert.equal(ss.confirmedBy({ confirm_tracking: true }, "R-AAAAAAAA を 1111-2222-3332 で"), false, "the model alone cannot confirm");
  assert.equal(ss.confirmedBy({ confirm_tracking: true }, "その番号で合っています"), true);
});

test("resolving: by number, by a product that matches exactly one order able to take the action", () => {
  const rows = [
    { kind: "order", id: "pi_a", ref: "R-AAAAAAAA", state: "new", blockers: [], items: [{ id: "enma-karamo", name: "閻魔　エチオピア カラモ" }] },
    { kind: "order", id: "pi_b", ref: "R-BBBBBBBB", state: "shipped", blockers: [], items: [{ id: "enma-karamo", name: "閻魔　エチオピア カラモ" }] },
    { kind: "order", id: "pi_c", ref: "R-CCCCCCCC", state: "new", blockers: [], items: [{ id: "enma-jimma", name: "閻魔　エチオピア ジンマ" }] },
  ];
  const open = (r) => r.state === "new";
  assert.equal(ss.resolve(rows, { product: "カラモ" }, open).row.ref, "R-AAAAAAAA");
  assert.equal(ss.resolve(rows, { product: "エチオピア" }, open).issue, "AMBIGUOUS_ORDER");
  assert.equal(ss.resolve(rows, { product: "ケニア" }, open).issue, "ORDER_NOT_FOUND");
  assert.equal(ss.resolve(rows, { order: "bbbbbbbb" }, open).row.ref, "R-BBBBBBBB", "by number, whatever its state (the action checks it)");
  assert.equal(ss.resolve(rows, { order: "R-CCCCCCCC", product: "カラモ" }, open).issue, "PRODUCT_MISMATCH");
  assert.equal(ss.resolve(rows, {}, open).issue, "ORDER_NOT_FOUND");
  assert.equal(ss.resolve(rows, { product: "カ" }, open).issue, "ORDER_NOT_FOUND", "one character matches nothing");
});

test("the tracking mails: 「お知らせ」 for a number added later, 「訂正」 for a corrected one; the shipped mail unchanged", () => {
  const base = { to: "a@example.com", ref: "R-1A2B3C4D", items: [{ name: "エチオピア カラモ", quantity: 1, kind: "beans" }], method: "letterpack_light",
    trackingNumber: "1234-5678-9013", shippedAt: Date.UTC(2026, 11, 4, 3) };
  const later = notice.orderShippedMail({ ...base, tracking: "later" });
  assert.equal(later.subject, "【龍華珈琲】お問い合わせ番号のお知らせ");
  assert.match(later.text, /^いつも龍華珈琲をご利用いただき、誠にありがとうございます。\n2026年12月4日に発送いたしました珈琲豆の、お問い合わせ番号をお知らせいたします。\n\n【発送内容】\n・ご注文番号：R-1A2B3C4D/);
  assert.match(later.text, /・お問い合わせ番号：1234-5678-9013\n\n配送状況は、日本郵便の追跡サービスよりご確認いただけます。\nhttps:\/\/trackings\.post\.japanpost\.jp/);
  const fix = notice.orderShippedMail({ ...base, tracking: "correction" });
  assert.equal(fix.subject, "【龍華珈琲】お問い合わせ番号の訂正");
  assert.match(fix.text, /先日お知らせしたお問い合わせ番号に誤りがございました。\n大変申し訳ございません。正しい番号は次のとおりです。/);
  const en = notice.orderShippedMail({ ...base, english: true, tracking: "later" });
  assert.equal(en.subject, "Ryuge Coffee: your tracking number");
  assert.match(en.text, /reqCodeNo1=123456789013/);
  assert.equal(notice.orderShippedMail(base).subject, "【龍華珈琲】珈琲を発送いたしました");
  assert.match(notice.orderShippedMail(base).text, /本日、珈琲豆を発送いたしました。/);
});

test("MCP: the shipping tools write, need the CEO's words and a request id; arrays are checked item by item", () => {
  const list = tools.listTools();
  for (const name of ["ship_orders", "add_tracking", "resend_shipping_mail", "order_notice"]) {
    const t = list.find((x) => x.name === name);
    assert.ok(t, name);
    assert.equal(t.annotations.readOnlyHint, false);
    assert.ok(t.inputSchema.required.includes("request_id"));
  }
  assert.ok(list.find((x) => x.name === "ship_orders").inputSchema.required.includes("ceo_instruction"));
  const ship = tools.TOOLS.find((t) => t.name === "ship_orders");
  const ok = { request_id: "abcdefgh1234", ceo_instruction: "x", items: [{ order: "R-AAAAAAAA", method: "clickpost", tracking_number: "1234-5678-9013" }] };
  tools.checkArgs(ship, ok);
  assert.throws(() => tools.checkArgs(ship, { ...ok, items: [] }), { code: "INVALID_ARGUMENTS" });
  assert.throws(() => tools.checkArgs(ship, { ...ok, items: [{ order: "R-AAAAAAAA" }] }), { code: "INVALID_ARGUMENTS" }, "method required");
  assert.throws(() => tools.checkArgs(ship, { ...ok, items: [{ method: "clickpost", actor: "x" }] }), { code: "INVALID_ARGUMENTS" }, "no hidden fields");
  assert.throws(() => tools.checkArgs(ship, { ...ok, items: Array.from({ length: 21 }, () => ok.items[0]) }), { code: "INVALID_ARGUMENTS" });
  assert.throws(() => tools.checkArgs(ship, { ...ok, items: "R-AAAAAAAA" }), { code: "INVALID_ARGUMENTS" });
});

test("OAuth: RYUGE AI Company's own callback is accepted as a redirect address; look-alikes are not", () => {
  const env = { SHOP_OWNER_EMAIL: "owner@example.com", SHOP_STAFF_EMAILS: "owner@example.com", COFFEE_SUBSCRIPTION_FULFILLMENT_ENABLED: "true" };
  const config = oauth.mcpConfig(env);
  assert.equal(config.redirectAllowed("https://ryuge-ai-company.vercel.app/api/shop/oauth/callback"), true);
  assert.equal(config.redirectAllowed("https://ryuge-ai-company.vercel.app/api/shop/oauth/callback/x"), false);
  assert.equal(config.redirectAllowed("https://ryuge-ai-company-git-x.vercel.app/api/shop/oauth/callback"), false);
  assert.equal(config.redirectAllowed("https://chatgpt.com/connector_platform_oauth_redirect"), true);
});
