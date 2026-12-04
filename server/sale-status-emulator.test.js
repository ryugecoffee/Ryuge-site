"use strict";
// 2026-11-30: the Peru stock move and the sale status against the real Firestore emulator (real transactions, contention,
// tx.set/create/update rules). Skipped unless FIRESTORE_EMULATOR_HOST is set, so it can never reach a real project.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const emulator = process.env.FIRESTORE_EMULATOR_HOST;
const skip = emulator ? false : "FIRESTORE_EMULATOR_HOST not set";
const PERU = "enma-andes-blue";
const ZEN = "enma-zen-andes-blue";
const GEISHA = "enma-panama-talamancas-geisha";
const ACTOR = "shop-staff:0123456789ab";
let db;

test.before(() => {
  if (skip) return;
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(emulator)) throw new Error("EMULATOR_HOST_MUST_BE_LOCAL");
  const admin = require("firebase-admin");
  const app = admin.initializeApp({ projectId: "demo-ryuge-inventory" }, "sale-status-" + crypto.randomUUID());
  db = admin.firestore(app);
});

const counts = async (sku) => { const d = (await db.collection("inventory").doc(sku).get()).data(); return d && { ready: d.ready, held: d.held, sold: d.sold }; };

test("the Peru move with a held bag, run by many instances at once: 15 bags in total, never counted twice", { skip }, async () => {
  const transfers = require("./product-transfers");
  const inventory = require("./inventory");
  const tag = crypto.randomUUID().slice(0, 8);
  // The Peru move ran while Guatemala was the featured coffee: exercised with that setting.
  const { withFeatured } = require("./featured");
  const { BASE_CATALOG } = require("./catalog");
  const era = withFeatured(BASE_CATALOG, { ...require("./featured-coffee.json"), product: "enma-quequesques" });
  const peru = transfers.APPROVED_PRODUCT_TRANSFERS.find((e) => e.id === "2026-11-30-andes-blue-to-zen");
  const entry = { ...peru, id: `emulator-${tag}` };
  const opts = { base: era.catalog, featured: era.featured };
  // Fresh records for this run (the emulator is shared by the test files).
  await db.recursiveDelete(db.collection("inventory"));
  await db.collection("inventory").doc(PERU).set({ ready: 15, held: 0, sold: 3 });
  const reservation = await inventory.reserve(db, [{ id: PERU, quantity: 2 }]); // a checkout in progress
  const results = await Promise.all(Array.from({ length: 5 }, () => transfers.applyApprovedProductTransfer(db, entry, opts)));
  assert.equal(results.filter((r) => r.applied).length, 1, "applied once although five instances ran it together");
  assert.deepEqual([await counts(PERU), await counts(ZEN)], [{ ready: 2, held: 2, sold: 3 }, { ready: 13, held: 0, sold: 0 }]);
  // The checkout is abandoned: the 2 bags come back and the top-up moves them (again run concurrently).
  await inventory.releaseWithoutPayment(db, reservation);
  await Promise.all(Array.from({ length: 5 }, () => transfers.applyApprovedProductTransfer(db, entry, opts)));
  assert.deepEqual([await counts(PERU), await counts(ZEN)], [{ ready: 0, held: 0, sold: 3 }, { ready: 15, held: 0, sold: 0 }]);
  const log = (await db.collection("inventoryTransfers").doc(`approved-${entry.id}`).get()).data();
  assert.deepEqual([log.quantity, log.shortBy, log.complete, log.moves.length], [15, 0, true, 2]);
  assert.equal((await transfers.applyApprovedProductTransfer(db, entry, opts)).reason, "ALREADY_DONE");
});

test("COMING SOON → roasted stock → on sale, on real Firestore; a double click registers once", { skip }, async () => {
  const sale = require("./sale-status");
  const tag = crypto.randomUUID().slice(0, 8);
  await db.collection("inventory").doc(GEISHA).delete();
  await db.collection(sale.COLLECTION).doc(GEISHA).delete();
  await db.collection("roastToOrder").doc(GEISHA).delete(); // left by the bean ledger tests on the same emulator
  assert.equal((await sale.publicStatuses(db, [GEISHA]))[GEISHA], "coming_soon");
  await assert.rejects(sale.setStatus(db, { sku: GEISHA, status: "on_sale", requestId: `status-on-${tag}-1`, actor: ACTOR }), /ON_SALE_NEEDS_STOCK/);
  const twice = await Promise.all([1, 2].map(() => sale.registerRoastedStock(db, { sku: GEISHA, quantity: 8, requestId: `roast-${tag}`, actor: ACTOR })));
  assert.equal(twice.filter((r) => r.applied).length, 1);
  assert.deepEqual(await counts(GEISHA), { ready: 8, held: 0, sold: 0 });
  await sale.setStatus(db, { sku: GEISHA, status: "on_sale", requestId: `status-on-${tag}-2`, actor: ACTOR });
  assert.equal((await sale.sellingCatalog(db))[GEISHA].availableForSale, true);
  const list = await sale.adminList(db);
  const row = list.products.find((p) => p.sku === GEISHA);
  assert.deepEqual([row.status, row.available, row.storefront], ["on_sale", 8, "on_sale"]);
  await sale.setStatus(db, { sku: GEISHA, status: "coming_soon", requestId: `status-cs-${tag}`, actor: ACTOR });
  assert.equal((await sale.sellingCatalog(db))[GEISHA].availableForSale, false);
});
