"use strict";

// 2026-11-30: 販売中 / 売り切れ / COMING SOON (server/sale-status.js), the Peru light roast → 禅の深煎り（ペルー） stock move
// (server/product-transfers.js) and the two COMING SOON coffees (Panama Talamancas Geisha, Kenya Kirinyaga Markia).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { CATALOG, BASE_CATALOG, priceItems, lotOf } = require("./catalog");
const { quoteOrder } = require("./quote");
const sale = require("./sale-status");
const transfers = require("./product-transfers");
const { allowedPaths } = require("./initial-stock");
const { beanOf } = require("./coffee-subscription-fulfillment");
const { reserve } = require("./inventory");

const ZEN_PERU = "enma-zen-andes-blue";
const PERU = "enma-andes-blue";
const GEISHA = "enma-panama-talamancas-geisha";
const KENYA = "enma-kenya-kirinyaga-markia";
const BRAZIL_ZEN = "enma-zen-dark-roast";
const ACTOR = "shop-staff:0123456789ab";
const storefront = () => import(path.join(__dirname, "..", "src", "productData.js"));
// The Peru light roast → 禅の深煎り move ran while Guatemala was the featured coffee (2026-11-30, before the slot moved to
// 禅の深煎り): its tests use that setting. ZEN_SLOT is the slot's own SKU now.
const { withFeatured } = require("./featured");
const ERA = withFeatured(BASE_CATALOG, { ...require("./featured-coffee.json"), product: "enma-quequesques" });
const ANDES = transfers.APPROVED_PRODUCT_TRANSFERS.find((e) => e.id === "2026-11-30-andes-blue-to-zen");
const runAndes = (db) => transfers.applyApprovedProductTransfers(db, { entries: [ANDES], base: ERA.catalog, featured: ERA.featured });
const ZEN_SLOT = "enma-featured-zen-andes-blue";

function fakeFirestore(initial = {}) {
  const store = new Map(Object.entries(initial));
  const snapshot = (key) => ({ exists: store.has(key), data: () => store.get(key) });
  let failReads = false;
  return {
    store,
    set failReads(v) { failReads = v; },
    collection(name) {
      return { doc(id) { return { key: `${name}/${id}`, get: async () => { if (failReads) throw new Error("UNAVAILABLE"); return snapshot(`${name}/${id}`); } }; },
        // The whole collection (productSettings, server/product-settings.js, read with every cart).
        async get() {
          if (failReads) throw new Error("UNAVAILABLE");
          return { docs: [...store.keys()].filter((k) => k.startsWith(`${name}/`)).map((k) => ({ id: k.slice(name.length + 1), data: () => store.get(k) })) };
        } };
    },
    async runTransaction(callback) {
      const writes = [];
      const tx = {
        get: async (ref) => snapshot(ref.key),
        update(ref, patch) { writes.push(() => { if (!store.has(ref.key)) throw new Error("NOT_FOUND"); store.set(ref.key, { ...store.get(ref.key), ...patch }); }); },
        create(ref, value) { writes.push(() => { if (store.has(ref.key)) throw new Error("ALREADY_EXISTS"); store.set(ref.key, value); }); },
        set(ref, value) { writes.push(() => store.set(ref.key, value)); },
      };
      const result = await callback(tx);
      writes.forEach((write) => write());
      return result;
    },
  };
}
const stock = (db, sku) => { const s = db.store.get(`inventory/${sku}`); return s && { ready: s.ready, held: s.held, sold: s.sold }; };

test("catalogue: 禅の深煎り（ペルー） sold as the ¥1,000 slot only, Peru light roast off sale, two COMING SOON coffees; the Brazil 禅の深煎り untouched", () => {
  const z = CATALOG[ZEN_PERU];
  assert.deepEqual([z.kind, z.contentG, z.flatMail, z.availableForSale, z.managedStock, z.requiresInventory, z.promo, z.lot, z.stockFrom, z.featuredOnly, z.featuredAs],
    ["beans", 100, true, false, true, true, undefined, undefined, PERU, true, ZEN_SLOT]);
  assert.deepEqual([CATALOG[ZEN_SLOT].price, CATALOG[ZEN_SLOT].availableForSale, CATALOG[ZEN_SLOT].promo, CATALOG[ZEN_SLOT].lot], [1000, true, true, undefined]);
  assert.equal(lotOf(ZEN_PERU), null, "never in the Brazil lot (or any lot)");
  assert.deepEqual([CATALOG[PERU].price, CATALOG[PERU].availableForSale], [1500, false]);
  assert.deepEqual([CATALOG[GEISHA].price, CATALOG[GEISHA].availableForSale, CATALOG[GEISHA].saleControl.defaultStatus], [3500, false, "coming_soon"]);
  assert.deepEqual([CATALOG[KENYA].price, CATALOG[KENYA].availableForSale, CATALOG[KENYA].saleControl.defaultStatus], [1800, false, "coming_soon"]);
  assert.deepEqual([CATALOG[BRAZIL_ZEN].price, CATALOG[BRAZIL_ZEN].availableForSale, CATALOG[BRAZIL_ZEN].promo, CATALOG[BRAZIL_ZEN].lot],
    [1000, false, true, "brazil-amarelo-bourbon"], "the earlier Brazil 禅の深煎り keeps its own SKU, lot and limit");
  assert.deepEqual(sale.controlledSkus().sort(), [KENYA, GEISHA].sort());
  assert.equal(sale.validateSaleControl(), true);
  // The featured slot is 禅の深煎り（ペルー） (CEO 2026-11-30).
  assert.equal(require("./featured-coffee.json").product, ZEN_PERU);
});

test("checkout: COMING SOON and sold-out Peru light roast are refused before any amount; 禅の深煎り（ペルー） ¥1,000, 2 bags at most", () => {
  for (const id of [GEISHA, KENYA, PERU, BRAZIL_ZEN, ZEN_PERU]) assert.throws(() => priceItems([{ id, quantity: 1 }]), /PRODUCT_NOT_AVAILABLE/, id);
  const q = quoteOrder([{ id: ZEN_SLOT, quantity: 2, price: 1 }], { prefecture: "東京都" });
  assert.deepEqual([q.subtotal, q.shipping, q.total, q.shippingDetail.method], [2000, 250, 2250, "letterpack_light"]);
  assert.throws(() => quoteOrder([{ id: ZEN_SLOT, quantity: 3 }], { prefecture: "東京都" }), /PROMO_LIMIT/, "2 bags at most");
  // Every route that prices a cart prices it from the catalogue as sold now (staff-set status), before stock or Stripe.
  const source = fs.readFileSync(path.join(__dirname, "index.js"), "utf8");
  const priced = /quoteRequest\(req\.body, await saleStatus\.cartCatalog\(db, req\.body\?\.items\)\)/g;
  assert.equal(source.match(priced).length, 3, "/quote, /create-payment-intent and /calc-shipping");
  assert.equal(source.match(/quoteRequest\(/g).length, 4, "the function and those three calls, nothing else");
  const route = source.slice(source.indexOf('app.post("/create-payment-intent"'), source.indexOf('app.post("/calc-shipping"'));
  assert.ok(route.search(priced) < route.indexOf("inventory.reserve("), "priced before any bag is held");
});

test("status: defaults, staff changes (once per request), on sale only with a free bag, fail closed", async () => {
  const db = fakeFirestore();
  assert.deepEqual(await sale.publicStatuses(db, [ZEN_SLOT, GEISHA, KENYA, "enma-jimma"]), { [GEISHA]: "coming_soon", [KENYA]: "coming_soon" });
  let selling = await sale.sellingCatalog(db);
  assert.deepEqual([selling[ZEN_SLOT].availableForSale, selling[GEISHA].availableForSale, selling["enma-jimma"].availableForSale], [true, false, true]);
  // The real pricing path (server/index.js quoteRequest with cartCatalog): COMING SOON refused, others not even read.
  const comingSoonCatalog = await sale.cartCatalog(db, [{ id: GEISHA, quantity: 1 }]);
  assert.throws(() => quoteOrder([{ id: GEISHA, quantity: 1 }], { prefecture: "東京都" }, undefined, comingSoonCatalog), /PRODUCT_NOT_AVAILABLE/);
  assert.equal(await sale.cartCatalog(db, [{ id: "enma-jimma", quantity: 1 }]), CATALOG, "no controlled product and no price or 非公開 set: the fixed catalogue");
  // Launch Geisha: refused without roasted bags; register 10 bags, then on sale.
  await assert.rejects(sale.setStatus(db, { sku: GEISHA, status: "on_sale", requestId: "req-geisha-on-1", actor: ACTOR }), /ON_SALE_NEEDS_STOCK/);
  assert.equal(db.store.has(`${sale.COLLECTION}/${GEISHA}`), false, "nothing written");
  assert.deepEqual(await sale.registerRoastedStock(db, { sku: GEISHA, quantity: 10, requestId: "req-geisha-roast-1", actor: ACTOR }), { sku: GEISHA, applied: true, remaining: 10 });
  assert.deepEqual(stock(db, GEISHA), { ready: 10, held: 0, sold: 0 });
  assert.equal((await sale.registerRoastedStock(db, { sku: GEISHA, quantity: 10, requestId: "req-geisha-roast-1", actor: ACTOR })).applied, false, "a retry adds nothing");
  assert.deepEqual(stock(db, GEISHA), { ready: 10, held: 0, sold: 0 });
  await assert.rejects(sale.registerRoastedStock(db, { sku: GEISHA, quantity: 9, requestId: "req-geisha-roast-1", actor: ACTOR }), /REQUEST_ID_CONFLICT/);
  assert.equal(db.store.get("inventoryAdjustments/req-geisha-roast-1").action, "stock_in", "audited where Factory reads stock-ins");
  // Still COMING SOON until switched: not sold although bags exist.
  assert.equal((await sale.sellingCatalog(db))[GEISHA].availableForSale, false);
  assert.equal((await sale.setStatus(db, { sku: GEISHA, status: "on_sale", requestId: "req-geisha-on-2", actor: ACTOR })).applied, true);
  selling = await sale.sellingCatalog(db);
  assert.equal(selling[GEISHA].availableForSale, true);
  const cart = [{ id: GEISHA, quantity: 1 }];
  assert.equal(quoteOrder(cart, { prefecture: "東京都" }, undefined, await sale.cartCatalog(db, cart)).subtotal, 3500, "switched on sale: bought at ¥3,500");
  assert.ok(await reserve(db, [{ id: GEISHA, quantity: 1 }]), "checkout can now hold a roasted bag");
  // Staff mark it 売り切れ: refused at once, the bags stay.
  await sale.setStatus(db, { sku: GEISHA, status: "sold_out", requestId: "req-geisha-out-1", actor: ACTOR });
  assert.equal((await sale.sellingCatalog(db))[GEISHA].availableForSale, false);
  assert.deepEqual(stock(db, GEISHA), { ready: 10, held: 1, sold: 0 });
  assert.equal(db.store.get(`${sale.LOG_COLLECTION}/req-geisha-out-1`).before, "on_sale");
  // Back to COMING SOON is allowed with no stock condition; only controlled products, known statuses, signed-in staff.
  await sale.setStatus(db, { sku: KENYA, status: "coming_soon", requestId: "req-kenya-cs-1", actor: ACTOR });
  await assert.rejects(sale.setStatus(db, { sku: "enma-jimma", status: "sold_out", requestId: "req-jimma-out-1", actor: ACTOR }), /NOT_SALE_CONTROLLED/);
  await assert.rejects(sale.setStatus(db, { sku: KENYA, status: "preorder", requestId: "req-kenya-x-1", actor: ACTOR }), /INVALID_STATUS/);
  await assert.rejects(sale.setStatus(db, { sku: KENYA, status: "on_sale", requestId: "req-kenya-x-2", actor: "anyone" }), /FORBIDDEN/);
  await assert.rejects(sale.registerRoastedStock(db, { sku: ZEN_PERU, quantity: 1, requestId: "req-zen-roast-0", actor: ACTOR }), /NOT_SALE_CONTROLLED/,
    "禅の深煎り（ペルー）'s bags arrive only by the approved moves");
  await assert.rejects(sale.registerRoastedStock(db, { sku: GEISHA, quantity: 201, requestId: "req-geisha-roast-9", actor: ACTOR }), /INVALID_QUANTITY/);
  // Status unreadable: no product under sale control is sold; others are unaffected.
  db.failReads = true;
  selling = await sale.sellingCatalog(db);
  assert.deepEqual([selling[ZEN_SLOT].availableForSale, selling[GEISHA].availableForSale, selling["enma-jimma"].availableForSale], [true, false, true]);
});

test("Peru light roast → 禅の深煎り（ペルー）: the approved 15 free bags move once, in one transaction, never counted twice", async () => {
  const entry = ANDES;
  assert.deepEqual([entry.from, entry.to, entry.maxQuantity], [PERU, ZEN_PERU, 15]);
  const brazil = { "inventory/enma-zen-dark-roast": { ready: 6, held: 0, sold: 4 }, "inventoryLots/brazil-amarelo-bourbon": { ready: 18, held: 0, sold: 5 } };
  const db = fakeFirestore({ [`inventory/${PERU}`]: { ready: 15, held: 0, sold: 9 }, ...brazil });
  const [r] = await runAndes(db);
  assert.deepEqual([r.applied, r.quantity, r.shortBy], [true, 15, 0]);
  assert.deepEqual(stock(db, PERU), { ready: 0, held: 0, sold: 9 }, "light roast: 0 bags, its sales history kept");
  assert.deepEqual(stock(db, ZEN_PERU), { ready: 15, held: 0, sold: 0 });
  assert.deepEqual(db.store.get("inventory/enma-zen-dark-roast"), brazil["inventory/enma-zen-dark-roast"], "the Brazil 禅の深煎り is untouched");
  assert.deepEqual(db.store.get("inventoryLots/brazil-amarelo-bourbon"), brazil["inventoryLots/brazil-amarelo-bourbon"], "the Brazil lot is untouched");
  const log = db.store.get("inventoryTransfers/approved-2026-11-30-andes-blue-to-zen");
  assert.deepEqual([log.kind, log.status, log.from, log.to, log.quantity], ["approved", "applied", PERU, ZEN_PERU, 15], "the record Factory reads");
  // A restart (or a second instance) changes nothing.
  assert.equal((await runAndes(db))[0].reason, "ALREADY_DONE");
  assert.deepEqual([stock(db, PERU).ready, stock(db, ZEN_PERU).ready], [0, 15]);
  // Bags held by a checkout in progress stay; the shortfall is recorded, never guessed.
  const busy = fakeFirestore({ [`inventory/${PERU}`]: { ready: 15, held: 2, sold: 9 } });
  const [b] = await runAndes(busy);
  assert.deepEqual([b.quantity, b.shortBy, stock(busy, PERU).ready, stock(busy, ZEN_PERU).ready], [13, 2, 2, 13]);
  // The target already has a record: nothing moves. No free bag: nothing written, tried at the next start.
  const exists = fakeFirestore({ [`inventory/${PERU}`]: { ready: 15, held: 0, sold: 0 }, [`inventory/${ZEN_PERU}`]: { ready: 1, held: 0, sold: 0 } });
  assert.equal((await runAndes(exists))[0].reason, "TARGET_EXISTS");
  assert.equal(stock(exists, PERU).ready, 15);
  const empty = fakeFirestore({ [`inventory/${PERU}`]: { ready: 2, held: 2, sold: 0 } });
  assert.equal((await runAndes(empty))[0].reason, "NO_FREE_STOCK");
  assert.equal(empty.store.size, 1);
  // Only a declared pair of the same beans: never into or out of the Brazil lot, the featured slot or another coffee.
  const no = (e) => assert.throws(() => transfers.validEntry({ ...entry, ...e }, ERA.catalog, ERA.featured), /TRANSFER_NOT_ALLOWED|INVALID_TRANSFER/);
  no({ from: BRAZIL_ZEN });
  no({ from: "enma-amarelo-bourbon" });
  no({ from: "enma-jimma" });
  no({ to: BRAZIL_ZEN });
  no({ from: "enma-jimma", to: "enma-featured-quequesques" });
  no({ to: GEISHA });
  assert.equal(transfers.validEntry(entry, ERA.catalog, ERA.featured), entry);
  // The server applies it at start with the featured transfers.
  const source = fs.readFileSync(path.join(__dirname, "index.js"), "utf8");
  assert.match(source, /const productResults = await productTransfers\.applyApprovedProductTransfers\(db\);/);
});

test("no double counting elsewhere: not initial stock, not a 定期便 bean (nor the Peru light roast, whose bags are moving)", () => {
  for (const sku of [ZEN_PERU, GEISHA, KENYA]) {
    assert.ok(!allowedPaths().includes(`inventory/${sku}`), `${sku} is not registered as initial stock`);
    assert.equal(beanOf(sku), null, `${sku} is not a 定期便 bean`);
  }
  assert.ok(allowedPaths().includes(`inventory/${PERU}`));
  assert.equal(beanOf(PERU), null, "a released bag goes to the dark roast, not to a delivery");
});

test("store: 禅の深煎り（ペルー） top left as 「今、飲んでほしい珈琲」; Peru light roast sold out; COMING SOON with photo, price, no flavour notes", async () => {
  const { PRODUCT_DATA, FEATURED_COFFEE } = await storefront();
  const listed = PRODUCT_DATA.enma.filter((p) => !p.hidden);
  const byId = Object.fromEntries(listed.map((p) => [p.id, p]));
  assert.equal(FEATURED_COFFEE.sku, ZEN_SLOT);
  const zen = listed[0];
  assert.deepEqual([zen.id, zen.title.ja, zen.price, zen.weight, zen.roast.ja, zen.saleControl, zen.comingSoon, zen.isSoldOut, zen.promo],
    [ZEN_SLOT, "閻魔　禅の深煎り（グアテマラ ケケスケス）", "¥1,000", "100g", "深煎り", undefined, false, false, true]);
  assert.equal(zen.promotion.label.ja, "今、飲んでほしい珈琲");
  // 2026-12-16: the bean is a setting (server/zen-roast.js); by default the Guatemala Quequesques, its facts from that product.
  assert.match(zen.summary.ja, /グアテマラ ケケスケス/);
  assert.deepEqual(zen.origin, byId["enma-quequesques"].origin, "the same green beans");
  assert.equal(zen.flavorNotes, undefined, "the dark roast is not cupped yet: no notes");
  assert.deepEqual([byId[PERU].isSoldOut, byId[PERU].priceNumber], [true, 1500]);
  for (const [id, price, process, grade] of [[GEISHA, 3500, "ウォッシュド", "SHB"], [KENYA, 1800, "ウォッシュド", "AA"]]) {
    const p = byId[id];
    assert.ok(p, `${id} listed`);
    assert.deepEqual([p.priceNumber, p.process.ja, p.grade.ja, p.roast.ja, p.roastPlanned, p.comingSoon, p.saleControl, p.weight], [price, process, grade, "浅煎り", undefined, true, true, "100g"]);
    assert.ok(p.image && fs.existsSync(path.join(__dirname, "..", "public", p.image)), `${id} photo`);
    assert.equal(p.flavorNotes, undefined, `${id}: no tasting notes before cupping`);
    assert.doesNotMatch(JSON.stringify(p), /20\d\d年\d+月.*販売|発売日|launch date/i, "no launch date");
  }
  assert.equal(byId[GEISHA].variety.ja, "ゲイシャ");
  assert.equal(byId[GEISHA].producer.ja, "タラマンカス農園");
  assert.equal(byId[KENYA].origin.ja, "ケニア キリニャガ");
  // The page: staff status wins once the server answered; COMING SOON and 売り切れ have no cart button.
  const page = fs.readFileSync(path.join(__dirname, "..", "src", "pages", "ProductsPage.jsx"), "utf8");
  assert.match(page, /const stockStatus = \(item\) => stockStatusOf\(item, inventoryState\);/);
  assert.match(page, /stockStatus\(activeItem\) === "comingSoon" \? \(\s*<button className="modal-cta-link is-disabled" disabled>/);
  // The admin page has the tab; the routes are behind the staff sign-in of the shipping page.
  const admin = fs.readFileSync(path.join(__dirname, "..", "src", "pages", "SubscriptionShippingAdminPage.jsx"), "utf8");
  // 2026-12-04: the sale status is set on the product's card in 管理画面 → 商品 (the default tab; ?tab=products and the
  // earlier bean tabs open it).
  assert.match(admin, /const TABS = \{ products: "商品",/);
  assert.ok(admin.includes('{tab === "products" && <ProductBoard '));
  assert.match(admin, /const tab = OLD_TABS\[asked\] \|\| asked;/);
  const board = fs.readFileSync(path.join(__dirname, "..", "src", "components", "admin", "ProductBoard.jsx"), "utf8");
  assert.ok(board.includes("shippingApi.productStatus({ sku: p.sku, status: st, requestId })"));
  const fulfillment = fs.readFileSync(path.join(__dirname, "coffee-subscription-fulfillment.js"), "utf8");
  assert.ok(fulfillment.indexOf('require("./sale-status").addRoutes(router') > fulfillment.indexOf("router.use(auth.guard);"));
});

// ---- 2026-11-30 (2): no bag left behind, 在庫確認中 always recovers, one store state everywhere ----------------------

test("held Peru bags at the move are moved once released; a sold one ends the move; nothing is left on the light roast", async () => {
  // 2 bags held by a checkout at the first move: 13 move, 2 wait.
  const db = fakeFirestore({ [`inventory/${PERU}`]: { ready: 15, held: 2, sold: 9 } });
  const LOG = "inventoryTransfers/approved-2026-11-30-andes-blue-to-zen";
  let [r] = await runAndes(db);
  assert.deepEqual([r.quantity, r.shortBy, r.complete], [13, 2, false]);
  assert.deepEqual((await transfers.transferStatus(db, [ANDES]))[0], { id: "2026-11-30-andes-blue-to-zen", from: PERU, to: ZEN_PERU, maxQuantity: 15, status: "applied", moved: 13, waiting: 2, complete: false });
  // Still held: nothing moves, the move stays open.
  assert.equal((await runAndes(db))[0].reason, "WAITING_FOR_HELD");
  // The checkout is abandoned: its 2 bags are released, and the next run moves them.
  db.store.set(`inventory/${PERU}`, { ready: 2, held: 0, sold: 9 });
  [r] = await runAndes(db);
  assert.deepEqual([r.applied, r.toppedUp, r.quantity, r.shortBy, r.complete], [true, 2, 15, 0, true]);
  assert.deepEqual([stock(db, PERU), stock(db, ZEN_PERU)], [{ ready: 0, held: 0, sold: 9 }, { ready: 15, held: 0, sold: 0 }]);
  assert.equal(db.store.get(LOG).quantity, 15, "Factory reads the whole move");
  assert.equal(db.store.get(LOG).moves.length, 2);
  assert.equal((await runAndes(db))[0].reason, "ALREADY_DONE");
  // Sales on the new product in between are kept: the top-up adds to ready only.
  const busy = fakeFirestore({ [`inventory/${PERU}`]: { ready: 15, held: 1, sold: 0 } });
  await runAndes(busy);
  busy.store.set(`inventory/${ZEN_PERU}`, { ready: 10, held: 1, sold: 4 });
  // The held bag was paid instead: it is sold on the light roast, nothing more can come back, the move is complete.
  busy.store.set(`inventory/${PERU}`, { ready: 0, held: 0, sold: 1 });
  [r] = await runAndes(busy);
  assert.deepEqual([r.reason, r.quantity, r.shortBy, r.complete], ["COMPLETE", 14, 1, true]);
  assert.deepEqual(stock(busy, ZEN_PERU), { ready: 10, held: 1, sold: 4 });
  // The server checks every 5 minutes.
  const source = fs.readFileSync(path.join(__dirname, "index.js"), "utf8");
  assert.match(source, /setInterval\(\(\) => \{\n(.*\n){1,12}?\s+productTransfers\.applyApprovedProductTransfers\(db\)/);
});

test("在庫確認中 recovers: no status from an older server uses the default; an unreadable status is asked again", async () => {
  const { stockStatusOf, needsRecheck } = await import(path.join(__dirname, "..", "src", "lib", "saleState.js"));
  const { PRODUCT_DATA } = await storefront();
  const geisha = PRODUCT_DATA.enma.find((p) => p.id === GEISHA);
  // A product under sale control whose default is on sale (the shape of a launched coffee).
  const launched = { ...geisha, comingSoon: false };
  const quantities = { [GEISHA]: 15 };
  assert.equal(stockStatusOf(launched, { mode: "enabled", quantities, saleStatuses: null }), "available", "older server: the default, not 在庫確認中");
  assert.equal(stockStatusOf(geisha, { mode: "enabled", quantities, saleStatuses: null }), "comingSoon");
  assert.equal(stockStatusOf(launched, { mode: "enabled", quantities, saleStatuses: { [GEISHA]: "unknown" } }), "checking");
  assert.equal(needsRecheck({ mode: "enabled", saleStatuses: { [GEISHA]: "unknown" } }), true);
  assert.equal(needsRecheck({ mode: "unknown" }), true);
  assert.equal(needsRecheck({ mode: "enabled", saleStatuses: { [GEISHA]: "on_sale" } }), false);
  const page = fs.readFileSync(path.join(__dirname, "..", "src", "pages", "ProductsPage.jsx"), "utf8");
  assert.match(page, /if \(needsRecheck\(\{ mode: result\.kind, saleStatuses: statuses \}\)\) retryId = window\.setTimeout\(refreshInventory, 5000\);/);
  // The server answers "unknown" (never a default) when it cannot read a status.
  const server = fs.readFileSync(path.join(__dirname, "index.js"), "utf8");
  assert.match(server, /\[id, "unknown"\]/);
});

test("one store state everywhere: store page, admin page / Factory, SEO and the AI concierge agree, for every status", async () => {
  const { stockStatusOf, STOREFRONT_STATE } = await import(path.join(__dirname, "..", "src", "lib", "saleState.js"));
  const { PRODUCT_DATA } = await storefront();
  const { buildProductJsonLd } = await import(path.join(__dirname, "..", "src", "lib", "seo.js"));
  const { buildCatalog } = await import(path.join(__dirname, "..", "api", "coffee-concierge.js"));
  const flags = await sale.storefrontFlags();
  const listed = PRODUCT_DATA.enma.filter((p) => !p.hidden);
  const scenarios = [];
  for (const status of ["on_sale", "sold_out", "coming_soon"]) {
    for (const bags of [0, 4]) scenarios.push({ status, bags });
  }
  for (const { status, bags } of scenarios) {
    const quantities = Object.fromEntries(listed.map((p) => [p.id, bags]));
    const saleStatuses = Object.fromEntries(sale.controlledSkus().map((sku) => [sku, status]));
    const inventory = { mode: "enabled", quantities, saleStatuses };
    for (const p of listed) {
      const shop = STOREFRONT_STATE[stockStatusOf(p, inventory)];
      const server = sale.storefrontState({ sku: p.id, flags, sale: saleStatuses[p.id] ?? null, available: bags });
      assert.equal(server, shop, `${p.id} (${status}, ${bags} bags): admin/Factory ${server}, store ${shop}`);
    }
    // SEO: in stock exactly when the store sells it.
    const ld = buildProductJsonLd((p) => stockStatusOf(p, inventory)).itemListElement.map((e) => e.item);
    for (const p of listed) {
      const offer = ld.find((x) => x.name === p.title.ja)?.offers;
      if (!offer) continue;
      assert.equal(offer.availability === "https://schema.org/InStock", STOREFRONT_STATE[stockStatusOf(p, inventory)] === "on_sale", `${p.id} JSON-LD (${status}, ${bags})`);
    }
    // The concierge: the Geisha line says COMING SOON / 売り切れ / nothing, as the store does.
    const line = buildCatalog(inventory).split("\n").find((l) => l.includes("ゲイシャ"));
    const expected = { coming_soon: /COMING SOON・現在は注文不可/, sold_out: /売り切れ（提案しない）/ }[status] || (bags ? null : /売り切れ/);
    if (expected) assert.match(line, expected, `${status} ${bags}`);
    else assert.doesNotMatch(line, /※(売り切れ|COMING SOON|販売状況を確認中)/, `${status} ${bags}`);
  }
  // No answer from the payment server: the concierge offers nothing counted as buyable.
  const offline = buildCatalog({ mode: "unknown" });
  assert.match(offline.split("\n").find((l) => l.includes("禅の深煎り（グアテマラ ケケスケス）")), /販売状況を確認中/);
  // The concierge asks the payment server on every chat (no catalogue frozen at deploy).
  const concierge = fs.readFileSync(path.join(__dirname, "..", "api", "coffee-concierge.js"), "utf8");
  assert.match(concierge, /system: systemPrompt\(await storeInventory\(\)\),/);
});

test("review fixes: empty source closes the move; featured coffees can't be moved; inventory off and 確認中 agree everywhere; fresh request ids", async () => {
  // The light roast sold out before the move: the dark roast gets an empty record (staff can register bags), move closed.
  const empty = fakeFirestore({ [`inventory/${PERU}`]: { ready: 0, held: 0, sold: 15 } });
  const [r] = await runAndes(empty);
  assert.deepEqual([r.applied, r.quantity, r.complete], [true, 0, true]);
  assert.deepEqual(stock(empty, ZEN_PERU), { ready: 0, held: 0, sold: 0 });
  assert.equal((await runAndes(empty))[0].reason, "ALREADY_DONE", "never retried forever");
  // The coffee in the featured slot (featuredAs, in the catalogue as sold) can never be the source of another move.
  assert.throws(() => transfers.validEntry({ ...ANDES, from: "enma-quequesques" }, ERA.catalog, ERA.featured), /TRANSFER_NOT_ALLOWED/);
  // Inventory off on the payment server: store, Factory/admin and the concierge say the same.
  const { stockStatusOf, STOREFRONT_STATE } = await import(path.join(__dirname, "..", "src", "lib", "saleState.js"));
  const { PRODUCT_DATA } = await storefront();
  const flags = await sale.storefrontFlags();
  for (const p of PRODUCT_DATA.enma.filter((x) => !x.hidden)) {
    assert.equal(sale.storefrontState({ sku: p.id, flags, sale: null, available: 0, inventoryEnabled: false }), STOREFRONT_STATE[stockStatusOf(p, { mode: "disabled" })], p.id);
  }
  // SEO: 在庫確認中 (and before the first answer) is never "in stock".
  const { buildProductJsonLd } = await import(path.join(__dirname, "..", "src", "lib", "seo.js"));
  const zenOffer = (ld) => ld.itemListElement.map((e) => e.item).find((i) => i.name === "閻魔　禅の深煎り（グアテマラ ケケスケス）").offers.availability;
  assert.equal(zenOffer(buildProductJsonLd()), "https://schema.org/OutOfStock", "before the first answer");
  assert.equal(zenOffer(buildProductJsonLd(() => "checking")), "https://schema.org/OutOfStock");
  assert.equal(zenOffer(buildProductJsonLd(() => "available")), "https://schema.org/InStock");
  // The concierge reads the answer with the store's own classifyAvailability (same fail-open rule).
  const concierge = fs.readFileSync(path.join(__dirname, "..", "api", "coffee-concierge.js"), "utf8");
  assert.match(concierge, /const result = classifyAvailability\(status, body, ids, \{ failOpen: process\.env\.VERCEL_ENV === "production" \}\);/);
  // The admin page drops its saved request id after a success (one id per form until it succeeds).
  const panel = fs.readFileSync(path.join(__dirname, "..", "src", "components", "admin", "ProductBoard.jsx"), "utf8");
  assert.match(panel, /if \(r\.status === 200\) \{\n\s+id\.current = null;/);
});
