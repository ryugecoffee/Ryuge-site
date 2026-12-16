"use strict";

// 2026-12-16: 閻魔 禅の深煎り as a fixed product (server/zen-roast.js), on real Firestore transactions (local emulator only;
// never production). What must hold: the bean and description change with no code change and reach what the store reads;
// the sellable bags are set to a final number (never added to, never below what checkouts hold, applied once per request);
// every change is recorded; the approved change after deploy runs once; ChatGPT's tools do the same; nothing else moves
// (other products' stock, the bean ledger, orders). Skipped unless FIRESTORE_EMULATOR_HOST is set.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const zen = require("./zen-roast");
const tools = require("./mcp-tools");
const { FEATURED } = require("./catalog");

const emulator = process.env.FIRESTORE_EMULATOR_HOST;
const skip = emulator ? false : "FIRESTORE_EMULATOR_HOST not set";
const NOW = Date.UTC(2026, 11, 16, 6);
const SKU = FEATURED.sku;
const STAFF = "shop-staff:" + "ab".repeat(8);
let db;

test.before(async () => {
  if (skip) return;
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(emulator)) throw new Error("EMULATOR_HOST_MUST_BE_LOCAL");
  const admin = require("firebase-admin");
  db = admin.firestore(admin.initializeApp({ projectId: "demo-ryuge-zen-roast" }, "zen-roast-" + crypto.randomUUID()));
});
async function clear() {
  for (const c of [zen.SETTINGS, zen.LOG, zen.APPROVED, "inventory", "inventoryAdjustments", "roastToOrder", "beanStock", "beanLedger", "mcpRecent", "orders"]) {
    const snaps = await db.collection(c).limit(500).get();
    await Promise.all(snaps.docs.map((d) => d.ref.delete()));
  }
  zen.resetCache();
  // As in production on 2026-12-16: the slot holds 15 Peru bags; the Guatemala light roast is sold out; a bean ledger row.
  await db.collection("inventory").doc(SKU).set({ ready: 15, held: 0, sold: 4 });
  await db.collection("inventory").doc("enma-quequesques").set({ ready: 0, held: 0, sold: 30 });
  await db.collection("beanStock").doc("guatemala-quequesques").set({ greenG: 1000, storeG: 0, onlineG: 0 });
}
const rid = () => crypto.randomUUID();
const inv = async (sku) => (await db.collection("inventory").doc(sku).get()).data();

test("the bean and description: changed without code, recorded, applied once, read by the store with the product settings", { skip }, async () => {
  await clear();
  // A fresh database: the default bean (server/zen-roast.json), nothing set.
  assert.deepEqual(await zen.publicZen(db, { fresh: true }), { [SKU]: { zen: { bean: "enma-quequesques" } } });
  const req = rid();
  const r = await zen.setRoast(db, { bean: "コロンビア キンディオ", description: { ja: "キンディオを深煎りに。" }, requestId: req, actor: STAFF, channel: "shop-admin" }, { now: NOW });
  assert.equal(r.applied, true);
  assert.deepEqual(r.after, { bean: "enma-kindiio", description: { ja: "キンディオを深煎りに。" } });
  assert.deepEqual((await zen.publicZen(db, { fresh: true }))[SKU].zen, { bean: "enma-kindiio", description: { ja: "キンディオを深煎りに。" } });
  // The store applies it (src/lib/productSettings.js): name, origin and description from the bean; price and limit unchanged.
  const { cleanProductSettings, applyProductSettings } = await import("../src/lib/productSettings.js");
  const { PRODUCT_DATA } = await import("../src/productData.js");
  const item = applyProductSettings(PRODUCT_DATA, cleanProductSettings(await zen.publicZen(db, { fresh: true }))).enma.find((p) => p.id === SKU);
  assert.equal(item.title.ja, "閻魔　禅の深煎り（コロンビア キンディオ）");
  assert.equal(item.title.en, "ENMA Zen Dark Roast (Colombia Kindiio)");
  assert.equal(item.summary.ja, "キンディオを深煎りに。");
  assert.match(item.summary.es, /Colombia Kindiio/, "a language without a description: made from the bean");
  assert.equal(item.origin.ja, PRODUCT_DATA.enma.find((p) => p.id === "enma-kindiio").origin.ja);
  assert.deepEqual([item.priceNumber, item.promo, item.roast.ja], [1000, true, "深煎り"]);
  // The same request again: its first answer; another content under it: refused.
  assert.equal((await zen.setRoast(db, { bean: "コロンビア キンディオ", description: { ja: "キンディオを深煎りに。" }, requestId: req, actor: STAFF, channel: "shop-admin" }, { now: NOW })).replay, true);
  await assert.rejects(zen.setRoast(db, { bean: "ジンマ", requestId: req, actor: STAFF, channel: "shop-admin" }, { now: NOW }), { code: "REQUEST_ID_CONFLICT" });
  // Back to the description made from the bean; a bean that names two coffees, or none, is refused (never guessed).
  await zen.setRoast(db, { bean: "グアテマラ ケケスケス", description: null, requestId: rid(), actor: STAFF, channel: "shop-admin" }, { now: NOW });
  assert.deepEqual((await zen.current(db, { fresh: true })).description, null);
  await assert.rejects(zen.setRoast(db, { bean: "エチオピア", requestId: rid(), actor: STAFF, channel: "shop-admin" }, { now: NOW }), { code: "AMBIGUOUS_BEAN" });
  await assert.rejects(zen.setRoast(db, { bean: "ハワイ コナ", requestId: rid(), actor: STAFF, channel: "shop-admin" }, { now: NOW }), { code: "UNKNOWN_BEAN" });
  await assert.rejects(zen.setRoast(db, { description: { ja: "あ".repeat(601) }, requestId: rid(), actor: STAFF, channel: "shop-admin" }, { now: NOW }), { code: "INVALID_DESCRIPTION" });
  await assert.rejects(zen.setRoast(db, { bean: "ジンマ", requestId: rid(), actor: "someone", channel: "shop-admin" }, { now: NOW }), { code: "FORBIDDEN" });
  const log = await db.collection(zen.LOG).get();
  assert.equal(log.size, 2, "each applied change recorded once");
  // Nothing else moved.
  assert.deepEqual(await inv(SKU), { ready: 15, held: 0, sold: 4 });
  assert.equal((await db.collection("beanStock").doc("guatemala-quequesques").get()).data().greenG, 1000, "no arrival registered");
});

test("the bags: a final number of unsold bags (checkouts under way included), never added to, never below what they hold, once per request", { skip }, async () => {
  await clear();
  // 2 bags held by checkouts in progress: they keep them, and they count within the 8 (8 can be roasted in all).
  await db.collection("inventory").doc(SKU).set({ ready: 15, held: 2, sold: 4 });
  const preview = await zen.setBags(db, { bags: 8, requestId: rid(), actor: STAFF, channel: "shop-admin" }, { now: NOW, dryRun: true });
  assert.deepEqual([preview.applied, preview.before.sellable, preview.after.sellable], [false, 13, 6]);
  assert.deepEqual(await inv(SKU), { ready: 15, held: 2, sold: 4 }, "a preview writes nothing");
  const req = rid();
  const r = await zen.setBags(db, { bags: 8, requestId: req, actor: STAFF, channel: "shop-admin", note: "生豆1,000g" }, { now: NOW });
  assert.deepEqual([r.applied, r.delta, r.bags, r.sellable], [true, -7, 8, 6]);
  assert.deepEqual(await inv(SKU), { ready: 8, held: 2, sold: 4 });
  // A checkout given up (server/inventory.js only lowers held): its bag is back within the 8, never on top of it.
  await db.collection("inventory").doc(SKU).update({ held: 0 });
  assert.equal((await inv(SKU)).ready - (await inv(SKU)).held, 8);
  await db.collection("inventory").doc(SKU).update({ held: 2 });
  // Fewer than the bags held now: refused (a payment under way is never taken away).
  await assert.rejects(zen.setBags(db, { bags: 1, requestId: rid(), actor: STAFF, channel: "shop-admin" }, { now: NOW }), { code: "BELOW_HELD" });
  // Sent again (a retry): nothing added.
  const again = await zen.setBags(db, { bags: 8, requestId: req, actor: STAFF, channel: "shop-admin", note: "生豆1,000g" }, { now: NOW });
  assert.deepEqual([again.applied, again.replay], [false, true]);
  assert.deepEqual(await inv(SKU), { ready: 8, held: 2, sold: 4 });
  // The same number under a new request: still 8 (a final number, not +8).
  const same = await zen.setBags(db, { bags: 8, requestId: rid(), actor: STAFF, channel: "shop-admin" }, { now: NOW });
  assert.deepEqual([same.applied, same.delta], [false, 0]);
  assert.deepEqual(await inv(SKU), { ready: 8, held: 2, sold: 4 });
  // Many at once with different numbers: each a transaction; the result is one of them, never a sum.
  await Promise.all([3, 5, 7].map((n) => zen.setBags(db, { bags: n, requestId: rid(), actor: STAFF, channel: "shop-admin" }, { now: NOW })));
  const after = await inv(SKU);
  assert.ok([3, 5, 7].includes(after.ready), JSON.stringify(after));
  assert.equal(after.held, 2);
  assert.equal(after.sold, 4, "sales history untouched");
  // Audited like every bag change.
  const adj = (await db.collection("inventoryAdjustments").get()).docs.map((d) => d.data()).filter((a) => a.sku === SKU);
  assert.ok(adj.some((a) => a.target === 8 && a.delta === -7 && a.before.ready === 15 && a.after.ready === 8 && a.note === "生豆1,000g"));
  // Refused: out of range, not an integer, a 受注後焙煎 offer open.
  for (const bad of [-1, 201, 2.5, "8"]) await assert.rejects(zen.setBags(db, { bags: bad, requestId: rid(), actor: STAFF, channel: "shop-admin" }, { now: NOW }), { code: "INVALID_BAGS" });
  await db.collection("roastToOrder").doc(SKU).set({ open: 1 });
  await assert.rejects(zen.setBags(db, { bags: 4, requestId: rid(), actor: STAFF, channel: "shop-admin" }, { now: NOW }), { code: "ROAST_TO_ORDER_OPEN" });
  // Other products never change.
  assert.deepEqual(await inv("enma-quequesques"), { ready: 0, held: 0, sold: 30 });
});

test("after deploy: the approved change (Guatemala, 8 bags) runs once, also when started again", { skip }, async () => {
  await clear();
  const first = await zen.applyApproved(db, { now: NOW });
  assert.deepEqual(first.map((r) => [r.applied, r.bean, r.sellable]), [[true, "enma-quequesques", 8]]);
  assert.deepEqual(await inv(SKU), { ready: 8, held: 0, sold: 4 });
  assert.equal((await zen.current(db, { fresh: true })).bean, "enma-quequesques");
  // Past its week, an approved change is never applied (it would overwrite what the CEO set since).
  const late = await zen.applyApproved(db, { now: Date.parse("2026-12-24T00:00:00+09:00"), list: [{ ...zen.APPROVED_CHANGES[0], id: "late-one" }] });
  assert.deepEqual(late.map((r) => r.reason), ["EXPIRED"]);
  // A checkout then holds 1, the process restarts: nothing is set again.
  await db.collection("inventory").doc(SKU).update({ held: 1 });
  const second = await zen.applyApproved(db, { now: NOW + 60e3 });
  assert.deepEqual(second.map((r) => [r.applied, r.reason]), [[false, "ALREADY_APPLIED"]]);
  assert.deepEqual(await inv(SKU), { ready: 8, held: 1, sold: 4 });
  assert.equal((await db.collection(zen.APPROVED).get()).size, 1);
  // Two processes at once: one change.
  await clear();
  await Promise.all([zen.applyApproved(db, { now: NOW }), zen.applyApproved(db, { now: NOW })]);
  assert.deepEqual(await inv(SKU), { ready: 8, held: 0, sold: 4 });
  assert.equal((await db.collection("inventoryAdjustments").get()).docs.filter((d) => d.data().sku === SKU && d.data().delta !== 0).length, 1);
});

test("ChatGPT: get_zen_roast, set_zen_roast and set_zen_bags (dry run first), write access only", { skip }, async () => {
  await clear();
  const grant = { grantId: "gwrite", access: "write" };
  const read = { grantId: "gread", access: "read" };
  const view = await tools.run(db, "get_zen_roast", {}, { grant: read, now: NOW });
  assert.deepEqual([view.sku, view.bean, view.beanName, view.bags.sellable, view.price, view.limitPerCustomer], [SKU, "enma-quequesques", "グアテマラ ケケスケス", 15, 1000, 2]);
  assert.ok(view.beanChoices.some((c) => c.name === "ペルー アンデスブルー"));
  await assert.rejects(tools.run(db, "set_zen_bags", { bags: 8, request_id: rid() }, { grant: read, now: NOW }), { code: "WRITE_NOT_ALLOWED" });
  const dry = await tools.run(db, "set_zen_bags", { bags: 8, request_id: rid(), dry_run: true }, { grant, now: NOW });
  assert.deepEqual([dry.dryRun, dry.after.sellable], [true, 8]);
  assert.equal((await inv(SKU)).ready, 15);
  const set = await tools.run(db, "set_zen_bags", { bags: 8, note: "生豆1,000g・120g→100g", request_id: rid() }, { grant, now: NOW });
  assert.deepEqual([set.applied, set.sellable], [true, 8]);
  assert.equal((await inv(SKU)).ready, 8);
  const roast = await tools.run(db, "set_zen_roast", { bean: "ケケスケス", description_ja: "グアテマラ ケケスケスを深煎りに。", request_id: rid() }, { grant, now: NOW });
  assert.deepEqual(roast.after, { bean: "enma-quequesques", description: { ja: "グアテマラ ケケスケスを深煎りに。" } });
  const reset = await tools.run(db, "set_zen_roast", { reset_description: true, request_id: rid() }, { grant, now: NOW });
  assert.equal(reset.after.description, null);
  await assert.rejects(tools.run(db, "set_zen_roast", { bean: "エチオピア", request_id: rid() }, { grant, now: NOW }), { code: "AMBIGUOUS_BEAN" });
  await assert.rejects(tools.run(db, "set_zen_roast", { reset_description: true, description_ja: "x", request_id: rid() }, { grant, now: NOW }), { code: "INVALID_ARGUMENTS" });
  await assert.rejects(tools.run(db, "set_zen_bags", { bags: 300, request_id: rid() }, { grant, now: NOW }), { code: "INVALID_ARGUMENTS" });
  const after = await tools.run(db, "get_zen_roast", {}, { grant: read, now: NOW });
  assert.ok(after.history.length >= 2);
  assert.ok(after.history.every((h) => h.channel === "mcp-chatgpt"));
});
