"use strict";
// 2026-12-02: the bean ledger (server/bean-stock.js) against the real Firestore emulator: real transactions, concurrent
// double reports, all-or-nothing writes, corrections and packing into bags. Skipped unless FIRESTORE_EMULATOR_HOST is set,
// so it can never reach a real project.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const emulator = process.env.FIRESTORE_EMULATOR_HOST;
const skip = emulator ? false : "FIRESTORE_EMULATOR_HOST not set";
const ACTOR = "shop-staff:0123456789ab";
const CH = { actor: ACTOR, channel: "shop-admin" };
const NOW = Date.parse("2026-12-02T05:00:00Z");
let db;
let beans;

test.before(async () => {
  if (skip) return;
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(emulator)) throw new Error("EMULATOR_HOST_MUST_BE_LOCAL");
  const admin = require("firebase-admin");
  const app = admin.initializeApp({ projectId: "demo-ryuge-inventory" }, "bean-stock-" + crypto.randomUUID());
  db = admin.firestore(app);
  beans = require("./bean-stock");
  for (const c of [beans.STOCK, beans.ROASTS, beans.LEDGER, beans.OPS, beans.DUP_KEYS, beans.RTO, "inventory", "inventoryAdjustments", "productSaleStatus", "productSaleStatusLog"]) await db.recursiveDelete(db.collection(c));
});

const stock = async (id) => { const d = (await db.collection("beanStock").doc(id).get()).data(); return d && { greenG: d.greenG, storeG: d.storeG, onlineG: d.onlineG }; };
const rid = () => `r-${crypto.randomUUID()}`;

test("the 2026-12-02 Jimma roast reported twice at once (two ids): recorded once, the other refused as a duplicate", { skip }, async () => {
  const input = { beanId: "ethiopia-jimma", date: "2026-12-02", greenG: 240, roastedG: 200, storeG: 200, onlineG: 0 };
  const results = await Promise.allSettled([1, 2, 3].map(() => beans.recordRoast(db, input, { ...CH, requestId: rid(), now: NOW })));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.ok(results.filter((r) => r.status === "rejected").every((r) => r.reason.code === "DUPLICATE_SUSPECTED"));
  const ok = results.find((r) => r.status === "fulfilled").value;
  assert.deepEqual([ok.lossG, ok.lossRatePct, ok.yieldPct, ok.warnings], [40, 16.67, 83.33, ["GREEN_NOT_COUNTED"]]);
  assert.deepEqual(await stock("ethiopia-jimma"), { greenG: null, storeG: 200, onlineG: 0 });
  assert.equal((await db.collection("roastLogs").get()).size, 1);
  assert.equal((await db.collection("beanLedger").where("op", "==", "roast").get()).size, 1);
});

test("the same request id sent five times at once: applied once; reused for other content: refused", { skip }, async () => {
  await beans.green(db, { beanId: "guatemala-quequesques", kind: "count", grams: 1000 }, { ...CH, requestId: rid(), now: NOW });
  const id = rid();
  const input = { beanId: "guatemala-quequesques", date: "2026-12-02", greenG: 500, roastedG: 420, storeG: 100, onlineG: 320 };
  const results = await Promise.all([1, 2, 3, 4, 5].map(() => beans.recordRoast(db, input, { ...CH, requestId: id, now: NOW })));
  assert.equal(results.filter((r) => r.applied).length, 1);
  assert.deepEqual(await stock("guatemala-quequesques"), { greenG: 500, storeG: 100, onlineG: 320 });
  await assert.rejects(beans.recordRoast(db, { ...input, greenG: 400, roastedG: 340, storeG: 340, onlineG: 0 }, { ...CH, requestId: id, now: NOW }), /REQUEST_ID_CONFLICT/);
});

test("green short: nothing written at all (no roast, no ledger, no stock change)", { skip }, async () => {
  const before = await stock("guatemala-quequesques");
  const roastsBefore = (await db.collection("roastLogs").get()).size;
  await assert.rejects(beans.recordRoast(db, { beanId: "guatemala-quequesques", date: "2026-12-02", greenG: 900, roastedG: 760, storeG: 760, onlineG: 0 },
    { ...CH, requestId: rid(), now: NOW }), /INSUFFICIENT_GREEN_STOCK/);
  assert.deepEqual(await stock("guatemala-quequesques"), before);
  assert.equal((await db.collection("roastLogs").get()).size, roastsBefore);
});

test("concurrent shop usage never takes more than there is", { skip }, async () => {
  // storeG 200 for Jimma (the roast above): six 50 g uses at once → four pass, two refused, never below zero.
  const results = await Promise.allSettled([1, 2, 3, 4, 5, 6].map((i) => beans.recordUsage(db, { beanId: "ethiopia-jimma", date: "2026-12-02", kind: "brew", grams: 50, note: `cup ${i}` },
    { ...CH, requestId: rid(), now: NOW, confirmDuplicate: true })));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 4);
  assert.ok(results.filter((r) => r.status === "rejected").every((r) => r.reason.code === "INSUFFICIENT_STORE_STOCK"));
  assert.deepEqual(await stock("ethiopia-jimma"), { greenG: null, storeG: 0, onlineG: 0 });
});

test("pack: online grams become bags on sale, audited like every stock_in; held and sold untouched", { skip }, async () => {
  await db.collection("inventory").doc("enma-quequesques").set({ ready: 5, held: 2, sold: 7 });
  const id = rid();
  const r = await beans.pack(db, { beanId: "guatemala-quequesques", sku: "enma-quequesques", bags: 3 }, { ...CH, requestId: id, now: NOW });
  assert.deepEqual([r.bags, r.grams, r.remainingBags], [3, 300, 6]);
  const inv = (await db.collection("inventory").doc("enma-quequesques").get()).data();
  assert.deepEqual([inv.ready, inv.held, inv.sold], [8, 2, 7]);
  assert.deepEqual(await stock("guatemala-quequesques"), { greenG: 500, storeG: 100, onlineG: 20 });
  const adj = (await db.collection("inventoryAdjustments").doc(id).get()).data();
  assert.deepEqual([adj.action, adj.quantity, adj.channel], ["stock_in", 3, "shop-admin-pack"]);
  await assert.rejects(beans.pack(db, { beanId: "guatemala-quequesques", sku: "enma-quequesques", bags: 1 }, { ...CH, requestId: rid(), now: NOW }), /INSUFFICIENT_ONLINE_STOCK/);
});

test("a correction moves only the difference and keeps the history; voiding gives everything back", { skip }, async () => {
  await beans.green(db, { beanId: "ethiopia-karamo", kind: "count", grams: 2000 }, { ...CH, requestId: rid(), now: NOW });
  const r = await beans.recordRoast(db, { beanId: "ethiopia-karamo", date: "2026-12-02", greenG: 500, roastedG: 420, storeG: 420, onlineG: 0 }, { ...CH, requestId: rid(), now: NOW });
  await beans.correctRoast(db, { roastId: r.roastId, date: "2026-12-02", greenG: 500, roastedG: 410, storeG: 210, onlineG: 200, reason: "計量ミス" }, { ...CH, requestId: rid(), now: NOW });
  assert.deepEqual(await stock("ethiopia-karamo"), { greenG: 1500, storeG: 210, onlineG: 200 });
  const log = (await db.collection("roastLogs").doc(r.roastId).get()).data();
  assert.deepEqual([log.roastedG, log.lossRatePct, log.revisions.length, log.revisions[0].before.roastedG], [410, 18, 1, 420]);
  await beans.correctRoast(db, { roastId: r.roastId, void: true, reason: "二重登録" }, { ...CH, requestId: rid(), now: NOW });
  assert.deepEqual(await stock("ethiopia-karamo"), { greenG: 2000, storeG: 0, onlineG: 0 });
  // Voided: the same roast may be recorded again (its duplicate key is released).
  await beans.recordRoast(db, { beanId: "ethiopia-karamo", date: "2026-12-01", greenG: 500, roastedG: 410, storeG: 410, onlineG: 0 }, { ...CH, requestId: rid(), now: NOW });
});

test("Factory beans.report through the signed API: off by default, recorded once, a resend answers the first result, refusals write nothing", { skip }, async () => {
  const api = require("./factory-refund-api");
  const secret = "s".repeat(40);
  const CEO = "00000000-0000-4000-8000-000000000001";
  const env = { FACTORY_REFUND_API_ENABLED: "true", FACTORY_REFUND_HMAC_SECRET: secret, FACTORY_CEO_USER_ID: CEO, FACTORY_STORE_READ_ENABLED: "true" };
  const call = (body, e = env) => {
    const raw = Buffer.from(JSON.stringify({ nonce: crypto.randomUUID(), ...body }));
    const ts = String(NOW);
    return api.process({ db, stripe: null, env: e, rawBody: raw, timestamp: ts, signature: api.signatureFor(secret, ts, raw), now: NOW });
  };
  const text = "カラモを400g焙煎して330gになった。全量店舗用";
  await assert.rejects(call({ op: "beans.report", text, requestId: crypto.randomUUID() }, { ...env, FACTORY_BEAN_OPS_ENABLED: "false" }), /BEAN_OPS_DISABLED/);
  const on = env; // on by default
  const before = await stock("ethiopia-karamo");
  const requestId = crypto.randomUUID();
  const first = await call({ op: "beans.report", text, requestId }, on);
  assert.deepEqual([first.status, first.action, first.applied, first.plan.lossRatePct], ["RECORDED", "roast", true, 17.5]);
  const again = await call({ op: "beans.report", text, requestId }, on);
  assert.deepEqual([again.status, again.applied, again.roastId], ["RECORDED", false, first.roastId]);
  // The same roast with a new id: a suspected double report, refused.
  const dup = await call({ op: "beans.report", text, requestId: crypto.randomUUID() }, on);
  assert.deepEqual([dup.status, dup.reason], ["REFUSED", "DUPLICATE_SUSPECTED"]);
  assert.deepEqual(await stock("ethiopia-karamo"), { greenG: before.greenG - 400, storeG: before.storeG + 330, onlineG: before.onlineG });
  const roast = (await db.collection("roastLogs").doc(first.roastId).get()).data();
  assert.deepEqual([roast.createdBy, roast.channel, roast.sourceText], [`factory-chatgpt:${CEO}`, "factory-chatgpt", text]);
  // Shop usage beyond the shop's stock: refused, nothing written.
  const short = await call({ op: "beans.report", text: "カフェでカラモ5kg使った", requestId: crypto.randomUUID() }, on);
  assert.deepEqual([short.status, short.reason], ["REFUSED", "INSUFFICIENT_STORE_STOCK"]);
  // Hidden parameters (an actor, a pool) are refused before anything is stored.
  await assert.rejects(call({ op: "beans.report", text, requestId: crypto.randomUUID(), actor: "x" }, on), /INVALID_FIELDS/);
  const status = await call({ op: "beans.status" }, on);
  assert.equal(status.beans.find((b) => b.beanId === "ethiopia-karamo").storeG, before.storeG + 330);
});

test("review fixes: voiding a roast recorded before the count gives back no green; a confirmed duplicate stays detected", { skip }, async () => {
  const kenya = "kenya-kirinyaga-markia";
  const first = await beans.recordRoast(db, { beanId: kenya, date: "2026-12-02", greenG: 300, roastedG: 250, storeG: 250, onlineG: 0 }, { ...CH, requestId: rid(), now: NOW });
  await beans.green(db, { beanId: kenya, kind: "count", grams: 1000 }, { ...CH, requestId: rid(), now: NOW });
  const second = await beans.recordRoast(db, { beanId: kenya, date: "2026-12-02", greenG: 300, roastedG: 250, storeG: 250, onlineG: 0 },
    { ...CH, requestId: rid(), now: NOW, confirmDuplicate: true });
  assert.deepEqual(await stock(kenya), { greenG: 700, storeG: 500, onlineG: 0 });
  await beans.correctRoast(db, { roastId: first.roastId, void: true, reason: "テスト" }, { ...CH, requestId: rid(), now: NOW });
  assert.deepEqual(await stock(kenya), { greenG: 700, storeG: 250, onlineG: 0 }, "the uncounted roast's green was never taken off");
  await assert.rejects(beans.recordRoast(db, { beanId: kenya, date: "2026-12-02", greenG: 300, roastedG: 250, storeG: 250, onlineG: 0 },
    { ...CH, requestId: rid(), now: NOW }), /DUPLICATE_SUSPECTED/, "the second roast still holds the key");
  assert.ok(second.roastId);
});

test("item 4: two legitimate roasts of the same weights the same day — 「2回目」 records the second; resending it never adds a third", { skip }, async () => {
  const bean = "panama-talamancas-geisha";
  const input = { beanId: bean, date: "2026-12-02", greenG: 250, roastedG: 210, storeG: 210, onlineG: 0 };
  await beans.recordRoast(db, input, { ...CH, requestId: rid(), now: NOW });
  await assert.rejects(beans.recordRoast(db, input, { ...CH, requestId: rid(), now: NOW }), (e) => e.code === "DUPLICATE_SUSPECTED" && e.detail.hint === "BATCH_NUMBER");
  const second = await beans.recordRoast(db, { ...input, batch: 2 }, { ...CH, requestId: rid(), now: NOW });
  assert.equal(second.applied, true);
  await assert.rejects(beans.recordRoast(db, { ...input, batch: 2 }, { ...CH, requestId: rid(), now: NOW }), /DUPLICATE_SUSPECTED/, "a resent 「2回目」 with a new id");
  const third = await beans.recordRoast(db, { ...input, batch: 3 }, { ...CH, requestId: rid(), now: NOW });
  assert.equal(third.applied, true);
  assert.equal((await stock(bean)).storeG, 630);
  // Usage: two 15 g tastings within 30 minutes.
  await beans.recordUsage(db, { beanId: bean, date: "2026-12-02", kind: "tasting", grams: 15 }, { ...CH, requestId: rid(), now: NOW });
  await assert.rejects(beans.recordUsage(db, { beanId: bean, date: "2026-12-02", kind: "tasting", grams: 15 }, { ...CH, requestId: rid(), now: NOW + 60000 }), /DUPLICATE_SUSPECTED/);
  await beans.recordUsage(db, { beanId: bean, date: "2026-12-02", kind: "tasting", grams: 15, batch: 2 }, { ...CH, requestId: rid(), now: NOW + 60000 });
  await assert.rejects(beans.recordUsage(db, { beanId: bean, date: "2026-12-02", kind: "tasting", grams: 15, batch: 2 }, { ...CH, requestId: rid(), now: NOW + 120000 }), /DUPLICATE_SUSPECTED/);
  assert.equal((await stock(bean)).storeG, 600);
});

test("item 5: the first count and roasts around it — never taken off twice, never guessed", { skip }, async () => {
  const bean = "colombia-kindiio";
  const day = (d) => Date.parse(`2026-12-0${d}T05:00:00Z`);
  // 12/1: roast before any count → green unknown, nothing taken off.
  const r1 = await beans.recordRoast(db, { beanId: bean, date: "2026-12-01", greenG: 300, roastedG: 250, storeG: 250, onlineG: 0 }, { ...CH, requestId: rid(), now: day(1) });
  assert.deepEqual(r1.warnings, ["GREEN_NOT_COUNTED"]);
  assert.equal((await stock(bean)).greenG, null);
  // 12/3: first count, 2,000 g (after the 12/1 and 12/2 roasts physically happened).
  await beans.green(db, { beanId: bean, kind: "count", grams: 2000, date: "2026-12-03" }, { ...CH, requestId: rid(), now: day(3) });
  // The 12/2 roast reported late (after the count): the count already holds it → no green taken off.
  const late = await beans.recordRoast(db, { beanId: bean, date: "2026-12-02", greenG: 400, roastedG: 330, storeG: 330, onlineG: 0 }, { ...CH, requestId: rid(), now: day(3) });
  assert.deepEqual(late.warnings, ["ROAST_BEFORE_COUNT"]);
  assert.equal((await stock(bean)).greenG, 2000);
  // 12/3 roast after the count: taken off once.
  const r3 = await beans.recordRoast(db, { beanId: bean, date: "2026-12-03", greenG: 500, roastedG: 420, storeG: 420, onlineG: 0 }, { ...CH, requestId: rid(), now: day(3) + 1000 });
  assert.equal((await stock(bean)).greenG, 1500);
  // Voiding the uncounted 12/1 roast and the late 12/2 roast: green does not move.
  await beans.correctRoast(db, { roastId: r1.roastId, void: true, reason: "テスト" }, { ...CH, requestId: rid(), now: day(4) });
  await beans.correctRoast(db, { roastId: late.roastId, void: true, reason: "テスト" }, { ...CH, requestId: rid(), now: day(4) });
  assert.equal((await stock(bean)).greenG, 1500);
  // A recount on 12/4, then voiding the 12/3 roast (recorded before that count): the count is the truth, green stays.
  await beans.green(db, { beanId: bean, kind: "count", grams: 1480, date: "2026-12-04" }, { ...CH, requestId: rid(), now: day(4) + 1000 });
  await beans.correctRoast(db, { roastId: r3.roastId, void: true, reason: "テスト" }, { ...CH, requestId: rid(), now: day(4) + 2000 });
  assert.equal((await stock(bean)).greenG, 1480);
});

test("item 9: the approved 2026-12-02 Jimma record — once, on any number of starts; skipped if already reported; never the bags on sale", { skip }, async () => {
  const approved = require("./approved-bean-records");
  for (const c of [beans.STOCK, beans.ROASTS, beans.LEDGER, beans.OPS, beans.DUP_KEYS, approved.DONE]) await db.recursiveDelete(db.collection(c));
  await db.collection("inventory").doc("enma-jimma").set({ ready: 9, held: 1, sold: 20 });
  const runs = await Promise.all([1, 2, 3].map(() => approved.applyApprovedRoasts(db, { now: NOW })));
  assert.equal(runs.flat().filter((r) => r.applied).length, 1);
  assert.deepEqual(await stock("ethiopia-jimma"), { greenG: null, storeG: 200, onlineG: 0 });
  const later = await approved.applyApprovedRoasts(db, { now: NOW + 86400000 });
  assert.deepEqual(later.map((r) => r.applied), [false]);
  const inv = (await db.collection("inventory").doc("enma-jimma").get()).data();
  assert.deepEqual([inv.ready, inv.held, inv.sold], [9, 1, 20], "online bags untouched");
  const roast = (await db.collection("roastLogs").where("channel", "==", "approved-record").get()).docs.map((d) => d.data());
  assert.deepEqual(roast.map((r) => [r.date, r.greenG, r.roastedG, r.lossG, r.lossRatePct, r.storeG, r.onlineG]), [["2026-12-02", 240, 200, 40, 16.67, 200, 0]]);
  // Reported by ChatGPT first (fresh ledger): the approved record then skips as already recorded, and stays settled even
  // if the CEO later voids the ChatGPT copy (no +200 g at the next deploy).
  for (const c of [beans.STOCK, beans.ROASTS, beans.LEDGER, beans.OPS, beans.DUP_KEYS, approved.DONE]) await db.recursiveDelete(db.collection(c));
  const chat = await beans.recordRoast(db, { beanId: "ethiopia-jimma", date: "2026-12-02", greenG: 240, roastedG: 200, storeG: 200, onlineG: 0 },
    { actor: "factory-chatgpt:00000000-0000-4000-8000-000000000001", channel: "factory-chatgpt", requestId: rid(), now: NOW });
  assert.deepEqual((await approved.applyApprovedRoasts(db, { now: NOW })).map((r) => r.reason), ["ALREADY_RECORDED"]);
  assert.equal((await stock("ethiopia-jimma")).storeG, 200);
  await beans.correctRoast(db, { roastId: chat.roastId, void: true, reason: "テスト" }, { ...CH, requestId: rid(), now: NOW });
  assert.deepEqual((await approved.applyApprovedRoasts(db, { now: NOW + 86400000 })).map((r) => r.reason), ["SETTLED"]);
  assert.equal((await stock("ethiopia-jimma")).storeG, 0);
});

test("review 2: a numbered report is recorded once, whatever came before (「3回目」 after one unnumbered roast, then resent)", { skip }, async () => {
  const bean = "ethiopia-jimma";
  const input = { beanId: bean, date: "2026-12-01", greenG: 260, roastedG: 220, storeG: 220, onlineG: 0 };
  await beans.recordRoast(db, input, { ...CH, requestId: rid(), now: NOW });
  await beans.recordRoast(db, { ...input, batch: 3 }, { ...CH, requestId: rid(), now: NOW });
  await assert.rejects(beans.recordRoast(db, { ...input, batch: 3 }, { ...CH, requestId: rid(), now: NOW }), /DUPLICATE_SUSPECTED/);
  await assert.rejects(beans.recordRoast(db, { ...input, batch: 1 }, { ...CH, requestId: rid(), now: NOW }), /DUPLICATE_SUSPECTED/, "the unnumbered one is 1");
  await beans.recordRoast(db, { ...input, batch: 2 }, { ...CH, requestId: rid(), now: NOW });
  const roasts = (await db.collection("roastLogs").where("date", "==", "2026-12-01").get()).docs.filter((d) => d.data().beanId === bean && d.data().greenG === 260);
  assert.equal(roasts.length, 3);
});

test("review 1, 6: a count is today's weight only; a roast moved to before the count gives its green back in full", { skip }, async () => {
  const bean = "ethiopia-karamo";
  await assert.rejects(beans.green(db, { beanId: bean, kind: "count", grams: 900, date: "2026-11-28" }, { ...CH, requestId: rid(), now: NOW }), /COUNT_DATE_TODAY_ONLY/);
  await beans.green(db, { beanId: bean, kind: "count", grams: 900, date: "2026-12-02" }, { ...CH, requestId: rid(), now: NOW });
  const r = await beans.recordRoast(db, { beanId: bean, date: "2026-12-02", greenG: 200, roastedG: 170, storeG: 170, onlineG: 0 }, { ...CH, requestId: rid(), now: NOW + 1000 });
  assert.deepEqual(r.warnings, ["SAME_DAY_AS_COUNT"]);
  assert.equal((await stock(bean)).greenG, 700);
  // It was in fact roasted the day before (already in the count): moved to 12-01, all 200 g come back, and it stays untracked.
  await beans.correctRoast(db, { roastId: r.roastId, date: "2026-12-01", greenG: 200, roastedG: 170, storeG: 170, onlineG: 0, reason: "日付の訂正" }, { ...CH, requestId: rid(), now: NOW + 2000 });
  assert.equal((await stock(bean)).greenG, 900);
  await beans.correctRoast(db, { roastId: r.roastId, void: true, reason: "テスト" }, { ...CH, requestId: rid(), now: NOW + 3000 });
  assert.equal((await stock(bean)).greenG, 900, "no green moves once untracked");
});

test("Jennifer finding 1: an untracked late roast corrected to the count's day or later takes green off exactly once", { skip }, async () => {
  const bean = "guatemala-quequesques";
  const day = (d) => Date.parse(`2026-12-0${d}T05:00:00Z`);
  await db.collection("beanStock").doc(bean).delete();
  await beans.green(db, { beanId: bean, kind: "count", grams: 3000 }, { ...CH, requestId: rid(), now: day(5) }); // count on 12-05
  // Reported late with an earlier date: untracked, nothing taken off.
  const r = await beans.recordRoast(db, { beanId: bean, date: "2026-12-04", greenG: 400, roastedG: 335, storeG: 335, onlineG: 0 }, { ...CH, requestId: rid(), now: day(5) + 1000 });
  assert.deepEqual(r.warnings, ["ROAST_BEFORE_COUNT"]);
  assert.equal((await stock(bean)).greenG, 3000);
  // It was really roasted on 12-05 after the weighing: corrected to the count's day → 400 g taken off once.
  await beans.correctRoast(db, { roastId: r.roastId, date: "2026-12-05", greenG: 400, roastedG: 335, storeG: 335, onlineG: 0, reason: "日付の訂正" }, { ...CH, requestId: rid(), now: day(5) + 2000 });
  assert.equal((await stock(bean)).greenG, 2600);
  const log = (await db.collection("roastLogs").doc(r.roastId).get()).data();
  assert.equal(log.greenTracked, true);
  // A further correction of the weight moves only the difference; another to a later day moves nothing more.
  await beans.correctRoast(db, { roastId: r.roastId, date: "2026-12-05", greenG: 420, roastedG: 350, storeG: 350, onlineG: 0, reason: "計量" }, { ...CH, requestId: rid(), now: day(5) + 3000 });
  assert.equal((await stock(bean)).greenG, 2580);
  await beans.correctRoast(db, { roastId: r.roastId, date: "2026-12-06", greenG: 420, roastedG: 350, storeG: 350, onlineG: 0, reason: "日付" }, { ...CH, requestId: rid(), now: day(6) });
  assert.equal((await stock(bean)).greenG, 2580);
  // Void: the 420 g come back once.
  await beans.correctRoast(db, { roastId: r.roastId, void: true, reason: "テスト" }, { ...CH, requestId: rid(), now: day(6) + 1000 });
  assert.equal((await stock(bean)).greenG, 3000);
});

// ---- 受注後焙煎 (2026-12-04): Panama and Kenya, 2 kg of green each, 15 bags each before roasting ----------------------
const inv = async (sku) => { const d = (await db.collection("inventory").doc(sku).get()).data(); return d && { ready: d.ready, held: d.held, sold: d.sold }; };
const open_ = async (sku) => (await db.collection("roastToOrder").doc(sku).get()).data()?.open ?? 0;
const PANAMA = { beanId: "panama-talamancas-geisha", sku: "enma-panama-talamancas-geisha" };

test("roast to order: offered against counted green only, 15 bags at 125 g set 1,875 g aside, the 16th and 17th refused", { skip }, async () => {
  await assert.rejects(beans.offerRoastToOrder(db, { ...PANAMA, bags: 15 }, { ...CH, requestId: rid(), now: NOW }), /GREEN_COUNT_FIRST/);
  assert.equal(await inv(PANAMA.sku), undefined);
  await beans.green(db, { beanId: PANAMA.beanId, kind: "count", grams: 2000 }, { ...CH, requestId: rid(), now: NOW });
  const r = await beans.offerRoastToOrder(db, { ...PANAMA, bags: 15 }, { ...CH, requestId: rid(), now: NOW });
  assert.deepEqual([r.unroastedBags, r.remainingBags, r.greenReservedG], [15, 15, 1875]);
  assert.deepEqual(await inv(PANAMA.sku), { ready: 15, held: 0, sold: 0 });
  // Not roasted: the gram ledger still shows only green beans.
  assert.deepEqual(await stock(PANAMA.beanId), { greenG: 2000, storeG: 0, onlineG: 0 });
  await assert.rejects(beans.offerRoastToOrder(db, { ...PANAMA, bags: 2 }, { ...CH, requestId: rid(), now: NOW }), /INSUFFICIENT_GREEN_STOCK/);
  await assert.rejects(beans.offerRoastToOrder(db, { ...PANAMA, bags: 1, greenPerBagG: 130 }, { ...CH, requestId: rid(), now: NOW }), /GREEN_PER_BAG_LOCKED/);
  const audit = (await db.collection("inventoryAdjustments").where("sku", "==", PANAMA.sku).get()).docs.map((d) => d.data());
  assert.deepEqual(audit.map((a) => [a.action, a.quantity, a.roastToOrder, a.channel]), [["stock_in", 15, true, "shop-admin-roast-to-order"]]);
});

test("security review: while bags of 受注後焙煎 are open, no bags are added outside that flow; a reused adjust id with another reason is refused", { skip }, async () => {
  const saleStatus = require("./sale-status");
  const before = await inv(PANAMA.sku);
  await assert.rejects(saleStatus.registerRoastedStock(db, { sku: PANAMA.sku, quantity: 20, requestId: rid(), actor: ACTOR }, { now: NOW }), /ROAST_TO_ORDER_OPEN/);
  const products = require("./admin-products");
  await assert.rejects(products.adjustBags(db, { sku: PANAMA.sku, delta: 5, reason: "count", requestId: rid(), actor: ACTOR }, { now: NOW }), /ROAST_TO_ORDER_OPEN/);
  assert.deepEqual(await inv(PANAMA.sku), before);
  // A product without open bags: applied once; the same id with another reason is a conflict, not "already applied".
  await db.collection("inventory").doc("enma-jimma").set({ ready: 0, held: 0, sold: 0 });
  const id = rid();
  await products.adjustBags(db, { sku: "enma-jimma", delta: 3, reason: "count", requestId: id, actor: ACTOR }, { now: NOW });
  assert.equal((await products.adjustBags(db, { sku: "enma-jimma", delta: 3, reason: "count", requestId: id, actor: ACTOR }, { now: NOW })).applied, false);
  await assert.rejects(products.adjustBags(db, { sku: "enma-jimma", delta: 3, reason: "damaged", requestId: id, actor: ACTOR }, { now: NOW }), /REQUEST_ID_CONFLICT/);
  assert.deepEqual(await inv("enma-jimma"), { ready: 3, held: 0, sold: 0 });
});

test("roast to order: a roast for the shop that would use the reserved green is refused and writes nothing", { skip }, async () => {
  const before = await stock(PANAMA.beanId);
  await assert.rejects(beans.recordRoast(db, { beanId: PANAMA.beanId, date: "2026-12-02", greenG: 200, roastedG: 168, storeG: 168, onlineG: 0 },
    { ...CH, requestId: rid(), now: NOW }), /GREEN_RESERVED_FOR_ORDERS/);
  assert.deepEqual(await stock(PANAMA.beanId), before);
  // A transfer from online to the shop is refused for the same reason once roasted beans are owed to the orders.
});

test("roast to order: roasted for the orders, packed for them (bags on sale unchanged), then the rest taken off sale", { skip }, async () => {
  await beans.recordRoast(db, { beanId: PANAMA.beanId, date: "2026-12-02", greenG: 1000, roastedG: 840, storeG: 0, onlineG: 840 }, { ...CH, requestId: rid(), now: NOW });
  assert.deepEqual(await stock(PANAMA.beanId), { greenG: 1000, storeG: 0, onlineG: 840 });
  // Moving roasted beans meant for the orders to the shop would leave the remaining bags short of green: refused.
  await assert.rejects(beans.transfer(db, { beanId: PANAMA.beanId, from: "online", to: "store", grams: 400 }, { ...CH, requestId: rid(), now: NOW }), /GREEN_RESERVED_FOR_ORDERS/);
  // Packing as ordinary extra bags would sell more bags than there are beans for: refused for the same reason.
  await assert.rejects(beans.pack(db, { ...PANAMA, bags: 8 }, { ...CH, requestId: rid(), now: NOW }), /GREEN_RESERVED_FOR_ORDERS/);
  const packed = await beans.packRoastToOrder(db, { ...PANAMA, bags: 8 }, { ...CH, requestId: rid(), now: NOW });
  assert.deepEqual([packed.unroastedBags, packed.grams], [7, 800]);
  assert.deepEqual(await stock(PANAMA.beanId), { greenG: 1000, storeG: 0, onlineG: 40 });
  assert.deepEqual(await inv(PANAMA.sku), { ready: 15, held: 0, sold: 0 });
  await assert.rejects(beans.packRoastToOrder(db, { ...PANAMA, bags: 8 }, { ...CH, requestId: rid(), now: NOW }), /MORE_THAN_UNROASTED/);
  await assert.rejects(beans.withdrawRoastToOrder(db, { ...PANAMA, bags: 8 }, { ...CH, requestId: rid(), now: NOW }), /MORE_THAN_UNSOLD/);
  const w = await beans.withdrawRoastToOrder(db, { ...PANAMA, bags: 2 }, { ...CH, requestId: rid(), now: NOW });
  assert.deepEqual([w.unroastedBags, w.remainingBags], [5, 13]);
  assert.equal(await open_(PANAMA.sku), 5);
  // The ledger keeps every step.
  const ops = (await db.collection("beanLedger").where("beanId", "==", PANAMA.beanId).get()).docs.map((d) => d.data().op).sort();
  assert.deepEqual(ops, ["green", "roast", "rto_offer", "rto_pack", "rto_withdraw"]);
});

test("green arrival: the same bean and weight twice within 7 days is refused unless confirmed (2 kg is not counted twice)", { skip }, async () => {
  const kenya = "kenya-kirinyaga-markia";
  await beans.green(db, { beanId: kenya, kind: "count", grams: 0 }, { ...CH, requestId: rid(), now: NOW });
  await beans.green(db, { beanId: kenya, kind: "receive", grams: 2000 }, { ...CH, requestId: rid(), now: NOW });
  await assert.rejects(beans.green(db, { beanId: kenya, kind: "receive", grams: 2000 }, { ...CH, requestId: rid(), now: NOW + 3600e3 }), /DUPLICATE_SUSPECTED/);
  assert.deepEqual(await stock(kenya), { greenG: 2000, storeG: 0, onlineG: 0 });
  await beans.green(db, { beanId: kenya, kind: "receive", grams: 2000 }, { ...CH, requestId: rid(), now: NOW + 3600e3, confirmDuplicate: true });
  assert.equal((await stock(kenya)).greenG, 4000);
});

test("ChatGPT (beans.record): Kenya counted, 15 bags offered and put on sale; unknown fields and actions refused; nothing without a request id", { skip }, async () => {
  const ops = require("./bean-ops");
  const env = { FACTORY_CEO_USER_ID: "1b7c6a52-3f4e-4d8a-9c6b-2e1f0a9d8c7b" };
  const uuid = () => crypto.randomUUID();
  const sku = "enma-kenya-kirinyaga-markia";
  assert.equal((await ops.factoryRecord(db, { action: "price", fields: {}, requestId: uuid() }, { env, now: NOW })).reason, "UNKNOWN_ACTION");
  assert.equal((await ops.factoryRecord(db, { action: "rto_offer", fields: { beanId: "kenya-kirinyaga-markia", sku, bags: 15, price: 1 }, requestId: uuid() }, { env, now: NOW })).reason, "INVALID_FIELDS");
  assert.equal((await ops.factoryRecord(db, { action: "rto_offer", fields: { beanId: "kenya-kirinyaga-markia", sku, bags: 15 } }, { env, now: NOW })).reason, "REQUEST_ID_REQUIRED");
  // On sale is refused while no bag is offered.
  const early = await ops.factoryRecord(db, { action: "sale_status", fields: { sku, status: "on_sale" }, requestId: uuid() }, { env, now: NOW });
  assert.deepEqual([early.status, early.reason], ["REFUSED", "ON_SALE_NEEDS_STOCK"]);
  const id = uuid();
  const offer = await ops.factoryRecord(db, { action: "rto_offer", fields: { beanId: "kenya-kirinyaga-markia", sku, bags: 15 }, requestId: id }, { env, now: NOW + 7200e3 });
  assert.deepEqual([offer.status, offer.unroastedBags, offer.reason], ["RECORDED", 15, undefined]);
  const again = await ops.factoryRecord(db, { action: "rto_offer", fields: { beanId: "kenya-kirinyaga-markia", sku, bags: 15 }, requestId: id }, { env, now: NOW + 7200e3 });
  assert.equal(again.applied, false);
  assert.deepEqual(await inv(sku), { ready: 15, held: 0, sold: 0 });
  const sale = await ops.factoryRecord(db, { action: "sale_status", fields: { sku, status: "on_sale" }, requestId: uuid() }, { env, now: NOW + 7200e3 });
  assert.deepEqual([sale.status, sale.status === "RECORDED" ? (await db.collection("productSaleStatus").doc(sku).get()).data().status : null], ["RECORDED", "on_sale"]);
  const entry = (await db.collection("beanLedger").doc(id).get()).data();
  assert.deepEqual([entry.channel, entry.actor], ["factory-chatgpt", `factory-chatgpt:${env.FACTORY_CEO_USER_ID}`]);
});
