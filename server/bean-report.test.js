"use strict";

// 2026-12-02: reports in plain Japanese → roast / shop usage (server/bean-report.js), the bean registry and the checks that
// need no stored data. Nothing here touches Firestore.
const test = require("node:test");
const assert = require("node:assert/strict");
const { interpret } = require("./bean-report");
const { BEANS, BEAN_IDS, aliasIndex, packable, beanOfSku } = require("./bean-registry");
const beans = require("./bean-stock");
const ops = require("./bean-ops");
const { CATALOG } = require("./catalog");

const NOW = Date.parse("2026-12-02T05:00:00Z"); // 14:00 in Japan
const read = (t) => interpret(t, { now: NOW });

test("the CEO's own example: ジンマ 240 g → 200 g, all for the shop (2026-12-02)", () => {
  assert.deepEqual(read("ジンマを240g焙煎して200gになった。全量店舗用"), { status: "OK", action: "roast",
    plan: { beanId: "ethiopia-jimma", beanName: "エチオピア ジンマ", date: "2026-12-02", greenG: 240, roastedG: 200, storeG: 200, onlineG: 0 } });
  assert.deepEqual(beans.roastFigures(240, 200), { lossG: 40, lossRatePct: 16.67, yieldPct: 83.33 });
});

test("other ways of saying a roast", () => {
  const cases = [
    ["2026年12月2日 エチオピア ジンマ 生豆240g→焙煎後200g、全量店舗用", { date: "2026-12-02", greenG: 240, roastedG: 200, storeG: 200, onlineG: 0 }],
    ["ケケスケス 1kg焙煎、840g。店舗用200g、オンライン用640g", { beanId: "guatemala-quequesques", greenG: 1000, roastedG: 840, storeG: 200, onlineG: 640 }],
    ["カラモを500g焙煎して420g。店舗用100g、残りはオンライン", { beanId: "ethiopia-karamo", storeG: 100, onlineG: 320 }],
    ["12/1 ペルー 300g焙煎して250g 全部オンライン用", { beanId: "peru-andes-blue", date: "2026-12-01", storeG: 0, onlineG: 250 }],
    ["昨日 キンディオ ５００ｇ 焙煎 → ４１５ｇ 全量店舗用", { beanId: "colombia-kindiio", date: "2026-12-01", greenG: 500, roastedG: 415, storeG: 415 }],
  ];
  for (const [text, expected] of cases) {
    const r = read(text);
    assert.equal(r.status, "OK", text);
    for (const [k, v] of Object.entries(expected)) assert.equal(r.plan[k], v, `${text}: ${k}`);
  }
});

test("shop usage, tasting and waste come from the shop's stock only", () => {
  assert.deepEqual(read("昨日カフェでジンマ120g使った").plan, { beanId: "ethiopia-jimma", beanName: "エチオピア ジンマ", date: "2026-12-01", kind: "brew", grams: 120, pool: "store" });
  assert.equal(read("ジンマ 30g 試飲").plan.kind, "tasting");
  assert.equal(read("ケケスケス 50g 廃棄").plan.kind, "waste");
  assert.deepEqual(read("ジンマ 20g 試飲 オンライン").reasons, ["ONLINE_POOL_NOT_ALLOWED"]);
});

test("anything unclear is never guessed: NEEDS_CONFIRMATION with the reason", () => {
  const reasons = (t) => read(t).reasons;
  assert.equal(read("エチオピアを240g焙煎して200gになった。全量店舗用").status, "NEEDS_CONFIRMATION");
  assert.deepEqual(reasons("エチオピアを240g焙煎して200gになった。全量店舗用"), ["UNKNOWN_BEAN"]); // ジンマ or カラモ
  assert.ok(reasons("ジンマとカラモを240g焙煎して200g 全量店舗用").includes("AMBIGUOUS_BEAN"));
  assert.ok(reasons("ジンマ 240g焙煎 200g").includes("NEEDS_ALLOCATION"));
  assert.ok(reasons("ジンマを焙煎した。全量店舗用").includes("NEEDS_WEIGHTS"));
  assert.ok(reasons("ジンマを240.5g焙煎して200g 全量店舗用").includes("NEEDS_WEIGHTS"));
  assert.ok(reasons("ジンマ 200g").includes("UNKNOWN_ACTION"));
  assert.ok(reasons("ジンマ 店舗用からオンラインへ100g移動").includes("UNSUPPORTED"));
  assert.ok(reasons("ジンマ 1kg 入荷").includes("UNSUPPORTED"));
  assert.ok(reasons("さっきのジンマの焙煎、200gじゃなくて198gに訂正").includes("UNSUPPORTED"));
  assert.ok(reasons("ジンマ 2月30日 240g焙煎して200g 全量店舗用").includes("INVALID_DATE"));
  assert.ok(reasons("x".repeat(301)).includes("INVALID_TEXT"));
});

test("roast checks: implausible loss, roasted not lighter, allocation not adding up", () => {
  const ok = { greenG: 240, roastedG: 200, storeG: 200, onlineG: 0 };
  beans.checkRoast(ok);
  assert.throws(() => beans.checkRoast({ ...ok, roastedG: 239, storeG: 239 }), /LOSS_RATE_OUT_OF_RANGE/);
  assert.throws(() => beans.checkRoast({ ...ok, roastedG: 150, storeG: 150 }), /LOSS_RATE_OUT_OF_RANGE/);
  assert.throws(() => beans.checkRoast({ ...ok, roastedG: 240, storeG: 240 }), /ROASTED_NOT_LESS_THAN_GREEN/);
  assert.throws(() => beans.checkRoast({ ...ok, storeG: 150 }), /ALLOCATION_MISMATCH/);
  assert.throws(() => beans.checkRoast({ ...ok, greenG: 10, roastedG: 9, storeG: 9 }), /INVALID_GREEN_WEIGHT/);
});

test("Factory beans.report: refusals and previews write nothing (no database is even given)", async () => {
  const env = { FACTORY_CEO_USER_ID: "00000000-0000-4000-8000-000000000001" };
  const run = (body) => ops.factoryReport(null, body, { env, now: NOW });
  assert.equal((await run({ text: "ジンマ 240g焙煎 200g", requestId: "11111111-1111-4111-8111-111111111111" })).status, "NEEDS_CONFIRMATION");
  const loss = await run({ text: "ジンマを240g焙煎して239gになった。全量店舗用", requestId: "11111111-1111-4111-8111-111111111111" });
  assert.deepEqual([loss.status, loss.reason, loss.applied], ["REFUSED", "LOSS_RATE_OUT_OF_RANGE", false]);
  const preview = await run({ text: "ジンマを240g焙煎して200gになった。全量店舗用", dryRun: true });
  assert.deepEqual([preview.status, preview.plan.lossRatePct, preview.plan.storeG], ["PREVIEW", 16.67, 200]);
  assert.deepEqual((await run({ text: "ジンマを240g焙煎して200gになった。全量店舗用" })).reasons, ["REQUEST_ID_REQUIRED"]);
});

test("registry: every alias names one bean; every product of a bean is in the catalogue; packing never touches lot, moved or featured products", () => {
  const seen = new Map();
  for (const { alias, id } of aliasIndex()) {
    assert.ok(!seen.has(alias) || seen.get(alias) === id, `alias ${alias} names two beans`);
    seen.set(alias, id);
  }
  for (const id of BEAN_IDS) for (const sku of BEANS[id].skus) {
    assert.ok(CATALOG[sku], `${id}: ${sku} in the catalogue`);
    assert.equal(beanOfSku(sku), id);
  }
  for (const sku of ["enma-zen-dark-roast", "enma-amarelo-bourbon", "enma-zen-andes-blue", "enma-andes-blue"]) assert.equal(packable(beanOfSku(sku), sku), null, sku);
  assert.deepEqual(packable("ethiopia-jimma", "enma-jimma"), { sku: "enma-jimma", contentG: 100 });
  assert.equal(packable("ethiopia-jimma", "enma-karamo"), null, "only a bean's own products");
});

test("review fixes: thousands separators and exact kilograms are read as one weight", () => {
  const r = read("ケケスケス 10,250g焙煎して9,225g 全量オンライン用");
  assert.deepEqual([r.status, r.plan.greenG, r.plan.roastedG, r.plan.onlineG], ["OK", 10250, 9225, 9225]);
  const k = read("ジンマ 1.1kg焙煎して920g 全量店舗用");
  assert.deepEqual([k.status, k.plan.greenG], ["OK", 1100]);
});

test("repeats of the same weights the same day: numbered 「2回目」 is read; 「もう1回」 without a number is asked back", () => {
  const two = read("ジンマを240g焙煎して200gになった。2回目、全量店舗用");
  assert.deepEqual([two.status, two.plan.batch, two.plan.greenG, two.plan.roastedG], ["OK", 2, 240, 200]);
  assert.equal(read("ジンマを240g焙煎して200gになった。全量店舗用").plan.batch, undefined);
  assert.ok(read("もう1回 ジンマを240g焙煎して200g 全量店舗用").reasons.includes("NEEDS_BATCH_NUMBER"));
  assert.equal(read("ジンマ 15g 試飲 2回目").plan.batch, 2);
});
