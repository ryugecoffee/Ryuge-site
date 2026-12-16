"use strict";

// 2026-11-22 (CEO, final): 「今、飲んでほしい珈琲」, the permanent featured slot (server/featured.js,
// server/featured-coffee.json, server/featured-stock.js, docs/featured-coffee.md). One coffee, top left, always 100 g at
// ¥1,000 incl. tax, at most 2 bags per customer in total (every featured coffee and the earlier 禅の深煎り counted
// together). Now: Guatemala Quequesques. Its own SKU, price, stock and sales history; the same beans are never sold on
// the regular shelf meanwhile. Peru Andes Blue is a regular ¥1,500 coffee without the limit; 禅の深煎り is gone from the
// list (history kept); the regular Brazil stays listed as sold out.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const CONFIG = require("./featured-coffee.json");
const { CATALOG, BASE_CATALOG, FEATURED, priceItems, itemsMetadata, managedItems, lotItems } = require("./catalog");
const { withFeatured, validateFeatured, featuredSkuOf, sourceOfFeaturedSku, FEATURED_PRICE_YEN } = require("./featured");
const { quoteOrder, QuoteError, PROMO_MAX_BAGS } = require("./quote");
const { parseItemsMetadata } = require("./orders");
const { reserve, attachPaymentIntent, finish, availability, releaseWithoutPayment } = require("./inventory");
const { promoKeys } = require("./promo");
const { allowedPaths } = require("./initial-stock");
const { validTransfer, previewFeaturedTransfer, applyFeaturedTransfer, LOG_COLLECTION, APPROVED_TRANSFERS, applyApprovedTransfers } = require("./featured-stock");

// 2026-11-30: the slot moved from Guatemala to 禅の深煎り（ペルー）. SOURCE is the coffee in the slot now; GUATEMALA its previous
// coffee, back on the regular shelf at ¥1,500 (its bags returned automatically).
const SKU = "enma-featured-zen-andes-blue";
const SOURCE = "enma-zen-andes-blue";
const GUATEMALA = "enma-quequesques";
const OLD_SKU = "enma-featured-quequesques";
const PERU = "enma-andes-blue"; // regular light roast: sold out since 2026-11-30 (its bags moved to 禅の深煎り（ペルー）)
// A regular coffee on sale, ¥1,500 like Peru was, for the examples below.
const JIMMA = "enma-jimma";
const ZEN_PERU = "enma-zen-andes-blue";
const ZEN = "enma-zen-dark-roast";
const AMARELO = "enma-amarelo-bourbon";
const LABEL = { ja: "今、飲んでほしい珈琲", en: "Coffee We Recommend Now", es: "El café que recomendamos ahora" };
const storefront = () => import(path.join(__dirname, "..", "src", "productData.js"));
const hanako = { email: "Hanako.Yamada+coffee@gmail.com", countryCode: "JP", postalCode: "248-0006", address: "神奈川県 鎌倉市小町1-1" };
const claim = (who, quantity) => ({ keys: promoKeys(who), quantity, limit: PROMO_MAX_BAGS });

function fakeFirestore(initial = {}) {
  const store = new Map(Object.entries(initial));
  const snapshot = (key) => ({ exists: store.has(key), data: () => store.get(key) });
  return {
    store,
    collection(name) { return { doc(id) { return { key: `${name}/${id}`, get: async () => snapshot(`${name}/${id}`) }; } }; },
    async runTransaction(callback) {
      const writes = [];
      const tx = {
        get: async (ref) => snapshot(ref.key),
        update(ref, patch) { writes.push(() => { if (!store.has(ref.key)) throw new Error("NOT_FOUND"); store.set(ref.key, { ...store.get(ref.key), ...patch }); }); },
        create(ref, value) { writes.push(() => { if (store.has(ref.key)) throw new Error("ALREADY_EXISTS"); store.set(ref.key, value); }); },
      };
      const result = await callback(tx);
      writes.forEach((write) => write());
      return result;
    },
  };
}
const stock = (db, sku) => { const s = db.store.get(`inventory/${sku}`); return s && { ready: s.ready, held: s.held, sold: s.sold }; };
const paid = async (db, items, promo, pi) => {
  const id = await reserve(db, items, null, promo);
  await attachPaymentIntent(db, id, pi);
  assert.equal(await finish(db, id, pi, "paid"), true);
};

test("the setting: 禅の深煎り（ペルー） in the slot (since 2026-11-30), 100 g, ¥1,000, the label in ja/en/es", () => {
  assert.equal(CONFIG.product, SOURCE);
  assert.deepEqual([CONFIG.priceYen, CONFIG.contentG, FEATURED_PRICE_YEN, PROMO_MAX_BAGS], [1000, 100, 1000, 2]);
  assert.deepEqual(CONFIG.label, LABEL);
  assert.deepEqual(FEATURED, { product: SOURCE, sku: SKU, priceYen: 1000, contentG: 100, label: LABEL });
  assert.equal(featuredSkuOf(SOURCE), SKU);
  assert.equal(sourceOfFeaturedSku(SKU), SOURCE);
  assert.equal(sourceOfFeaturedSku(SOURCE), null);
});

test("server: the featured SKU at ¥1,000 with the 2-bag limit; its regular product off sale; Guatemala back at ¥1,500; Brazil refused", () => {
  const f = CATALOG[SKU];
  assert.deepEqual([f.price, f.contentG, f.kind, f.flatMail, f.availableForSale, f.managedStock, f.requiresInventory, f.promo], [1000, 100, "beans", true, true, true, true, true]);
  assert.equal(f.lot, undefined, "no shared lot");
  assert.deepEqual([CATALOG[SOURCE].availableForSale, CATALOG[SOURCE].promo], [false, undefined], "the same beans are not sold twice");
  assert.deepEqual([CATALOG[JIMMA].price, CATALOG[JIMMA].availableForSale, CATALOG[JIMMA].promo], [1500, true, undefined], "a regular coffee: no limit");
  assert.deepEqual([CATALOG[PERU].price, CATALOG[PERU].availableForSale, CATALOG[PERU].promo], [1500, false, undefined], "Peru light roast: sold out");
  assert.deepEqual([CATALOG[GUATEMALA].price, CATALOG[GUATEMALA].availableForSale, CATALOG[GUATEMALA].promo], [1500, true, undefined], "Guatemala: regular again, no limit");
  assert.equal(CATALOG[OLD_SKU], undefined, "Guatemala's earlier featured SKU is not sold");
  assert.deepEqual([CATALOG[AMARELO].price, CATALOG[AMARELO].availableForSale], [1300, false]);
  assert.deepEqual([CATALOG[ZEN].availableForSale, CATALOG[ZEN].promo, CATALOG[ZEN].lot], [false, true, "brazil-amarelo-bourbon"], "kept for its orders, never sold");
  for (const id of Object.keys(BASE_CATALOG)) if (id !== SOURCE) assert.deepEqual(CATALOG[id], BASE_CATALOG[id], `${id} unchanged`);
});

test("payment amount (Stripe PaymentIntent = quoteOrder) and the order record: ¥1,000 per bag, at most 2 in an order", () => {
  const one = quoteOrder([{ id: SKU, quantity: 1, price: 1 }], { prefecture: "東京都" });
  assert.deepEqual([one.subtotal, one.shipping, one.total, one.shippingDetail.method], [1000, 250, 1250, "letterpack_light"]);
  assert.equal(itemsMetadata(one.items), `${SKU}:1@1000`, "PaymentIntent metadata, read back by the webhook");
  assert.deepEqual(parseItemsMetadata(itemsMetadata(one.items)), [{ id: SKU, quantity: 1, unitPrice: 1000 }]);
  assert.equal(quoteOrder([{ id: SKU, quantity: 1 }], { prefecture: "沖縄県" }).total, 1250);
  assert.equal(quoteOrder([{ id: SKU, quantity: 2 }], { prefecture: "北海道" }).total, 2000 + 250);
  assert.throws(() => quoteOrder([{ id: SKU, quantity: 3 }], { prefecture: "東京都" }), (e) => e instanceof QuoteError && e.code === "PROMO_LIMIT");
  // A regular coffee is not limited: 2 featured + 3 Jimma is fine (5 bags by Yu-Pack, Tokyo ¥250).
  assert.equal(quoteOrder([{ id: SKU, quantity: 2 }, { id: JIMMA, quantity: 3 }], { prefecture: "東京都" }).total, 2000 + 4500 + 250);
  assert.equal(quoteOrder([{ id: JIMMA, quantity: 4 }], { prefecture: "東京都" }).total, 6000 + 250);
  assert.equal(quoteOrder([{ id: SKU, quantity: 2 }], { countryCode: "TW" }).subtotal, 2000);
  // Regular Guatemala, the Brazil products or an unknown featured SKU: refused before any payment.
  for (const cart of [[{ id: SOURCE, quantity: 1 }], [{ id: SKU, quantity: 1 }, { id: SOURCE, quantity: 1 }], [{ id: ZEN, quantity: 1 }], [{ id: AMARELO, quantity: 1 }]]) {
    assert.throws(() => quoteOrder(cart, { prefecture: "東京都" }), (e) => e instanceof QuoteError && e.code === "PRODUCT_NOT_AVAILABLE");
  }
  assert.throws(() => quoteOrder([{ id: "enma-featured-andes-blue", quantity: 1 }], { prefecture: "東京都" }), /UNKNOWN_PRODUCT/);
  // /create-payment-intent builds the per-customer claim from every promo item, so the featured bags are always claimed.
  const route = fs.readFileSync(path.join(__dirname, "index.js"), "utf8");
  assert.match(route, /const promoQuantity = quote\.items\.filter\(\(item\) => item\.promo\)\.reduce\(\(sum, item\) => sum \+ item\.quantity, 0\);/);
  assert.match(route, /promo = \{ keys, quantity: promoQuantity, limit: PROMO_MAX_BAGS \};/);
});

test("2 bags per customer in total: earlier featured coffees and 禅の深煎り count; Peru never does", async () => {
  const db = fakeFirestore({
    [`inventory/${SKU}`]: { ready: 10, held: 0, sold: 0 },
    [`inventory/${ZEN}`]: { ready: 5, held: 0, sold: 0 },
    "inventory/enma-featured-andes-blue": { ready: 5, held: 0, sold: 0 },
    [`inventory/${JIMMA}`]: { ready: 10, held: 0, sold: 0 },
  });
  // Hanako bought 2 禅の深煎り before (the earlier recommendation): no featured bag any more, by e-mail or by address.
  await paid(db, [{ id: ZEN, quantity: 2 }], claim(hanako, 2), "pi_zen_past");
  await assert.rejects(reserve(db, [{ id: SKU, quantity: 1 }], null, claim(hanako, 1)), /PROMO_CUSTOMER_LIMIT/);
  await assert.rejects(reserve(db, [{ id: SKU, quantity: 1 }], null, claim({ ...hanako, email: "other@example.com" }, 1)), /PROMO_CUSTOMER_LIMIT/);
  // Jimma is a regular coffee: no claim, so she can still buy it.
  const peruItems = priceItems([{ id: JIMMA, quantity: 3 }]);
  assert.equal(peruItems.some((item) => item.promo), false);
  assert.ok(await reserve(db, managedItems(peruItems)));
  // Taro bought 1 bag of an earlier featured coffee (Peru, when it was featured): 1 more featured bag, not 2.
  const taro = { email: "taro@example.com", countryCode: "JP", postalCode: "100-0001", address: "東京都千代田区千代田1-1" };
  await paid(db, [{ id: "enma-featured-andes-blue", quantity: 1 }], claim(taro, 1), "pi_featured_past");
  await assert.rejects(reserve(db, [{ id: SKU, quantity: 2 }], null, claim(taro, 2)), /PROMO_CUSTOMER_LIMIT/);
  const taroNow = await reserve(db, [{ id: SKU, quantity: 1 }], null, claim(taro, 1));
  assert.ok(taroNow);
  await assert.rejects(reserve(db, [{ id: SKU, quantity: 1 }], null, claim(taro, 1)), /PROMO_CUSTOMER_LIMIT/, "a held bag counts until settled");
  // A failed payment gives the claim back; nothing was sold from the featured stock.
  assert.equal(await releaseWithoutPayment(db, taroNow), true);
  assert.deepEqual(stock(db, SKU), { ready: 10, held: 0, sold: 0 });
  assert.ok(await reserve(db, [{ id: SKU, quantity: 1 }], null, claim(taro, 1)));
});

test("checkout holds only the featured stock record, never the regular Guatemala or any lot", async () => {
  const db = fakeFirestore({
    [`inventory/${SKU}`]: { ready: 3, held: 0, sold: 0 },
    [`inventory/${SOURCE}`]: { ready: 5, held: 0, sold: 7 },
  });
  const items = priceItems([{ id: SKU, quantity: 2 }]);
  assert.deepEqual(lotItems(items), []);
  const reservation = await reserve(db, managedItems(items), null, claim(hanako, 2), lotItems(items));
  await assert.rejects(reserve(db, [{ id: SKU, quantity: 2 }]), /OUT_OF_STOCK/, "only 1 left in the featured record");
  assert.deepEqual(await availability(db, [SKU, SOURCE]), { [SKU]: 1, [SOURCE]: 5 });
  await attachPaymentIntent(db, reservation, "pi_featured_1");
  assert.equal(await finish(db, reservation, "pi_featured_1", "paid"), true);
  assert.deepEqual(stock(db, SKU), { ready: 1, held: 0, sold: 2 }, "the featured sales history");
  assert.deepEqual(stock(db, SOURCE), { ready: 5, held: 0, sold: 7 }, "the regular Guatemala is untouched");
  // No featured stock record: not sold at all (never borrows the regular stock).
  await assert.rejects(reserve(fakeFirestore({ [`inventory/${SOURCE}`]: { ready: 15, held: 0, sold: 0 } }), [{ id: SKU, quantity: 1 }]), /OUT_OF_STOCK/);
});

test("never a subscription bean, and never registered as initial stock (bags only arrive by transfer)", () => {
  const { beanOf, validBeans } = require("./coffee-subscription-fulfillment");
  assert.equal(beanOf(SKU), null);
  assert.throws(() => validBeans([SKU, "enma-jimma"]), /NOT_A_SUBSCRIPTION_BEAN/);
  assert.equal(beanOf(SOURCE), null, "禅の深煎り（ペルー） keeps its bags for the shop (subscriptionBean: false)");
  assert.deepEqual(beanOf(GUATEMALA), { sku: GUATEMALA, lot: null }, "the regular Guatemala's bags go to subscribers again");
  assert.ok(allowedPaths().includes(`inventory/${GUATEMALA}`));
  assert.ok(!allowedPaths().includes(`inventory/${SOURCE}`), "its bags arrive only by transfer");
  assert.ok(!allowedPaths().includes(`inventory/${SKU}`));
});

test("store: 禅の深煎り（ペルー） featured top left; Guatemala back at ¥1,500 without the badge; Peru light roast and Brazil sold out", async () => {
  const { PRODUCT_DATA, FEATURED_COFFEE } = await storefront();
  assert.deepEqual(FEATURED_COFFEE, { product: SOURCE, sku: SKU, priceNumber: 1000, label: LABEL });
  const listed = PRODUCT_DATA.enma.filter((p) => !p.hidden);
  const byId = Object.fromEntries(PRODUCT_DATA.enma.map((p) => [p.id, p]));
  const [first] = listed;
  assert.deepEqual([first.id, first.price, first.priceNumber, first.size, first.featuredFrom], [SKU, "¥1,000", 1000, "100g", SOURCE]);
  assert.deepEqual(first.promotion, { active: true, label: LABEL });
  assert.deepEqual([first.promo, first.isSoldOut, first.comingSoon, first.requiresInventory], [true, false, false, true]);
  for (const key of ["title", "roast", "origin", "process", "flavorNotes", "image", "notice"]) assert.deepEqual(first[key], byId[SOURCE][key], key);
  assert.equal(first.roast.ja, "深煎り");
  // 2026-12-16: 禅の深煎り is a fixed product; its bean is a setting (server/zen-roast.js), by default the Guatemala Quequesques.
  assert.equal(first.title.ja, "閻魔　禅の深煎り（グアテマラ ケケスケス）");
  assert.equal(first.origin.ja, byId[GUATEMALA].origin.ja);
  // One recommendation, on one coffee (CEO 2026-11-30, permanent), and each coffee once.
  assert.deepEqual(listed.filter((p) => p.promotion?.active).map((p) => p.id), [SKU]);
  assert.deepEqual([byId[SOURCE].hidden, byId[SOURCE].featuredAs], [true, SKU]);
  assert.ok(!listed.some((p) => p.id === SOURCE), "not shown on the regular shelf too");
  // 2026-11-30: the Peru light roast is listed sold out; Guatemala is a regular ¥1,500 coffee again, without label or limit.
  const peru = listed.find((p) => p.id === PERU);
  assert.deepEqual([peru.priceNumber, peru.promo, peru.promotion, peru.isSoldOut, peru.roast.ja], [1500, undefined, undefined, true, "浅煎り"]);
  const guatemala = listed.find((p) => p.id === GUATEMALA);
  assert.deepEqual([guatemala.price, guatemala.priceNumber, guatemala.promo, guatemala.promotion, guatemala.isSoldOut, guatemala.featuredAs], ["¥1,500", 1500, undefined, undefined, false, undefined]);
  assert.ok(!listed.some((p) => p.id === OLD_SKU), "Guatemala's earlier featured SKU is gone from the store");
  assert.ok(!listed.some((p) => p.id === ZEN), "禅の深煎り is not listed");
  assert.deepEqual([byId[ZEN].hidden, byId[ZEN].isSoldOut], [true, true], "kept only for past orders' names");
  const amarelo = listed.find((p) => p.id === AMARELO);
  assert.deepEqual([amarelo.priceNumber, amarelo.isSoldOut, amarelo.roast.ja], [1300, true, "中深煎り"]);
  // The page lists only these, stock-checks the featured SKU; the concierge does not suggest hidden products.
  const page = fs.readFileSync(path.join(__dirname, "..", "src", "pages", "ProductsPage.jsx"), "utf8");
  assert.match(page, /const listedEnma = products\.enma\.filter\(\(item\) => !item\.hidden\);/);
  assert.match(page, /\{listedEnma\.map\(\(item\) => \(/);
  assert.doesNotMatch(page, /\{products\.enma\.map\(/);
  assert.match(page, /const maxQuantity = \(item\) => Math\.min\(item\?\.promo \? PROMO_MAX_BAGS : 50,/, "2 at most in the cart");
  const concierge = fs.readFileSync(path.join(__dirname, "..", "api", "coffee-concierge.js"), "utf8");
  assert.match(concierge, /\(data\.enma \|\| \[\]\)\.filter\(\(p\) => !p\.hidden\)\.forEach/);
  // The limit messages name the slot, in every language.
  const policy = fs.readFileSync(path.join(__dirname, "..", "src", "lib", "shippingPolicy.js"), "utf8");
  assert.match(policy, /PROMO_CUSTOMER_LIMIT: "「今、飲んでほしい珈琲」は、お一人様2袋までです（これまでのおすすめ枠のご注文を含みます）。"/);
  assert.match(policy, /PROMO_CUSTOMER_LIMIT: "“Coffee We Recommend Now” is limited to 2 bags per customer/);
  assert.match(policy, /PROMO_CUSTOMER_LIMIT: "«El café que recomendamos ahora» está limitado a 2 bolsas por cliente/);
});

test("changing the coffee is one setting; settings that would mix with lots, sold-out or other prices are refused", () => {
  // Example: Jimma in the slot instead. Its own SKU at ¥1,000 with the limit; the coffee that leaves is not sold at ¥1,000:
  // 禅の深煎り（ペルー） has no regular price (featuredOnly), so it is simply off sale.
  const { catalog, featured } = withFeatured(BASE_CATALOG, { ...CONFIG, product: JIMMA });
  assert.equal(featured.sku, "enma-featured-jimma");
  assert.deepEqual([catalog["enma-featured-jimma"].price, catalog["enma-featured-jimma"].promo, catalog[JIMMA].availableForSale], [1000, true, false]);
  assert.deepEqual([catalog[SOURCE].availableForSale, catalog[GUATEMALA].price, catalog[GUATEMALA].availableForSale], [false, 1500, true]);
  assert.equal(catalog[SKU], undefined, "the earlier featured SKU is no longer sold");
  // Guatemala back in the slot: ¥1,000 only as its featured SKU; its regular ¥1,500 product off sale meanwhile.
  const back = withFeatured(BASE_CATALOG, { ...CONFIG, product: GUATEMALA }).catalog;
  assert.deepEqual([back[OLD_SKU].price, back[GUATEMALA].availableForSale, back[SOURCE].availableForSale], [1000, false, false]);
  // The roast is not fixed: it is whatever the coffee is.
  assert.equal(withFeatured(BASE_CATALOG, { ...CONFIG, product: "enma-kindiio" }).catalog["enma-featured-kindiio"].price, 1000);
  const refused = (config, why) => assert.throws(() => validateFeatured(config, BASE_CATALOG), /FEATURED_CONFIG_INVALID/, why);
  refused({ ...CONFIG, product: ZEN }, "removed, sold out and in the Brazil lot");
  refused({ ...CONFIG, product: AMARELO }, "sold out and in the Brazil lot");
  refused({ ...CONFIG, product: "enma-coffee-bag" }, "not a 100 g bag of beans");
  refused({ ...CONFIG, product: "woodbox-geisha" }, "not ENMA");
  refused({ ...CONFIG, product: "enma-nope" }, "unknown");
  refused({ ...CONFIG, product: "enma-panama-talamancas-geisha" }, "COMING SOON (under sale control)");
  refused({ ...CONFIG, product: SKU }, "a featured SKU itself");
  refused({ ...CONFIG, priceYen: 1200 }, "the price is always ¥1,000");
  refused({ ...CONFIG, contentG: 200 }, "always 100 g");
  refused({ ...CONFIG, label: { ja: LABEL.ja, en: LABEL.en } }, "every language");
  refused(null, "missing");
});

test("stock transfer: only free bags move, in one transaction, between a coffee and its featured product", async () => {
  const PROJECT = "ryuge-site";
  const db = fakeFirestore({ [`inventory/${SOURCE}`]: { ready: 15, held: 2, sold: 7 } });
  const into = { from: SOURCE, to: SKU, quantity: 10 };
  const before = new Map(db.store);
  const preview = await previewFeaturedTransfer(db, into, { projectId: PROJECT });
  assert.deepEqual(db.store, before, "preview writes nothing");
  assert.deepEqual(preview.current, { from: { ready: 15, held: 2, sold: 7 }, to: null });
  assert.deepEqual(preview.after, { from: { ready: 5, held: 2, sold: 7 }, to: { ready: 10, held: 0, sold: 0 } });
  const approve = { projectId: PROJECT, expectedProjectId: PROJECT, planHash: preview.planHash, approval: "CEO承認（テスト）" };
  await assert.rejects(applyFeaturedTransfer(db, into, { ...approve, approval: "" }), /APPROVAL_REQUIRED/);
  await assert.rejects(applyFeaturedTransfer(db, into, { ...approve, expectedProjectId: "other" }), /PROJECT_MISMATCH/);
  await assert.rejects(applyFeaturedTransfer(db, into, { ...approve, planHash: undefined }), /PLAN_HASH_REQUIRED/);
  assert.deepEqual(await applyFeaturedTransfer(db, into, approve), { applied: true, plan: into, after: preview.after });
  assert.deepEqual(stock(db, SOURCE), { ready: 5, held: 2, sold: 7 });
  assert.deepEqual(stock(db, SKU), { ready: 10, held: 0, sold: 0 });
  assert.equal(stock(db, SOURCE).ready + stock(db, SKU).ready, 15, "the same 15 physical bags, never counted twice");
  assert.ok(db.store.get(`${LOG_COLLECTION}/${preview.planHash}`).approval);
  assert.equal((await applyFeaturedTransfer(db, into, approve)).reason, "ALREADY_APPLIED", "the same approval again changes nothing");
  assert.deepEqual(stock(db, SKU), { ready: 10, held: 0, sold: 0 });
  await assert.rejects(previewFeaturedTransfer(db, { ...into, quantity: 4 }, { projectId: PROJECT }), /NOT_ENOUGH_FREE_STOCK/, "3 free (5 ready, 2 held)");
  const next = await previewFeaturedTransfer(db, { ...into, quantity: 1 }, { projectId: PROJECT });
  db.store.set(`inventory/${SOURCE}`, { ready: 5, held: 3, sold: 7 });
  await assert.rejects(applyFeaturedTransfer(db, { ...into, quantity: 1 }, { ...approve, planHash: next.planHash }), /PLAN_CHANGED/);
  const back = { from: SKU, to: SOURCE, quantity: 10 };
  const p2 = await previewFeaturedTransfer(db, back, { projectId: PROJECT });
  await applyFeaturedTransfer(db, back, { ...approve, planHash: p2.planHash });
  assert.deepEqual([stock(db, SKU).ready, stock(db, SOURCE).ready], [0, 15]);
});

test("stock transfer: no other moves are possible", () => {
  const ok = (t) => assert.deepEqual(validTransfer(t), t);
  const no = (t, code = /TRANSFER_NOT_ALLOWED/) => assert.throws(() => validTransfer(t), code);
  ok({ from: SOURCE, to: SKU, quantity: 1 });
  ok({ from: SKU, to: SOURCE, quantity: 1 });
  ok({ from: "enma-featured-andes-blue", to: PERU, quantity: 1 }); // an earlier featured SKU can always give its bags back
  no({ from: "enma-jimma", to: SKU, quantity: 1 });
  no({ from: JIMMA, to: "enma-featured-jimma", quantity: 1 }, "not the coffee featured now");
  no({ from: SKU, to: "enma-jimma", quantity: 1 });
  no({ from: ZEN, to: "enma-featured-zen-dark-roast", quantity: 1 });
  no({ from: "enma-featured-nope", to: "enma-nope", quantity: 1 });
  no({ from: SOURCE, to: PERU, quantity: 1 });
  no({ from: SOURCE, to: SKU, quantity: 0 }, /INVALID_QUANTITY/);
  no({ from: SOURCE, to: SKU, quantity: 1.5 }, /INVALID_QUANTITY/);
  no({ from: SOURCE, to: SKU, quantity: 1001 }, /INVALID_QUANTITY/);
  no({ from: SOURCE, to: SOURCE, quantity: 1 }, /INVALID_TRANSFER/);
  no(null, /INVALID_TRANSFER/);
});

test("the CEO-approved first stock (PR #43): all free regular Guatemala bags, at most 15, moved once — only while Guatemala is the slot", async () => {
  // Guatemala was the slot then (2026-11-22 to 11-30): the entry is exercised with that setting.
  const slot = withFeatured(BASE_CATALOG, { ...CONFIG, product: GUATEMALA }).featured;
  const run = (db) => applyApprovedTransfers(db, { featured: slot });
  assert.deepEqual(APPROVED_TRANSFERS.map(({ id, from, to, maxQuantity }) => ({ id, from, to, maxQuantity })),
    [{ id: "2026-11-22-quequesques-initial", from: GUATEMALA, to: OLD_SKU, maxQuantity: 15 }]);
  assert.match(APPROVED_TRANSFERS[0].approval, /CEO承認 2026-11-22/);
  // Production today: 15 free bags of the regular Guatemala.
  const db = fakeFirestore({ [`inventory/${GUATEMALA}`]: { ready: 15, held: 0, sold: 0 } });
  const [first] = await run(db);
  assert.deepEqual([first.applied, first.quantity], [true, 15]);
  assert.deepEqual(stock(db, GUATEMALA), { ready: 0, held: 0, sold: 0 });
  assert.deepEqual(stock(db, OLD_SKU), { ready: 15, held: 0, sold: 0 });
  const audit = db.store.get(`${LOG_COLLECTION}/approved-2026-11-22-quequesques-initial`);
  assert.deepEqual([audit.status, audit.quantity, audit.before.from.ready], ["applied", 15, 15]);
  // A restart (or a second instance) changes nothing.
  assert.equal((await run(db))[0].reason, "ALREADY_DONE");
  assert.deepEqual([stock(db, GUATEMALA).ready, stock(db, OLD_SKU).ready], [0, 15]);

  // Never more than 15, and never a bag held by a checkout in progress.
  const more = fakeFirestore({ [`inventory/${GUATEMALA}`]: { ready: 20, held: 0, sold: 0 } });
  assert.equal((await run(more))[0].quantity, 15);
  assert.deepEqual(stock(more, GUATEMALA).ready, 5);
  const busy = fakeFirestore({ [`inventory/${GUATEMALA}`]: { ready: 15, held: 2, sold: 3 } });
  assert.equal((await run(busy))[0].quantity, 13);
  assert.deepEqual(stock(busy, GUATEMALA), { ready: 2, held: 2, sold: 3 });
  // Nothing free yet: nothing written, tried again later.
  const held = fakeFirestore({ [`inventory/${GUATEMALA}`]: { ready: 2, held: 2, sold: 0 } });
  assert.equal((await run(held))[0].reason, "NO_FREE_STOCK");
  assert.equal(held.store.has(`${LOG_COLLECTION}/approved-2026-11-22-quequesques-initial`), false);
  assert.equal(stock(held, OLD_SKU), undefined);
  // The slot already has stock (moved by hand): nothing moves, and it is recorded so it never moves later.
  const done = fakeFirestore({ [`inventory/${GUATEMALA}`]: { ready: 5, held: 0, sold: 0 }, [`inventory/${OLD_SKU}`]: { ready: 10, held: 0, sold: 0 } });
  assert.equal((await run(done))[0].reason, "TARGET_EXISTS");
  assert.deepEqual([stock(done, GUATEMALA).ready, stock(done, OLD_SKU).ready], [5, 10]);
  assert.equal(done.store.get(`${LOG_COLLECTION}/approved-2026-11-22-quequesques-initial`).status, "skipped");
  // After the coffee in the slot changes, the old entry never runs.
  const rotated = withFeatured(BASE_CATALOG, { ...CONFIG, product: JIMMA }).featured;
  const later = fakeFirestore({ [`inventory/${GUATEMALA}`]: { ready: 15, held: 0, sold: 0 } });
  assert.equal((await applyApprovedTransfers(later, { featured: rotated }))[0].reason, "NOT_CURRENT_SETTING");
  assert.deepEqual(stock(later, GUATEMALA).ready, 15);
  // The server runs it at start only with inventory on, never blocking, with a few retries.
  const source = fs.readFileSync(path.join(__dirname, "index.js"), "utf8");
  assert.match(source, /if \(INVENTORY_ENABLED\) \{\n\s+const applyApproved = async \(attempt\) => \{\n\s+try \{\n(.*\n){3}\s+const results = await featuredStock\.applyApprovedTransfers\(db\);/);
  // With today's setting (禅の深煎り in the slot) the entry never runs again.
  assert.equal((await applyApprovedTransfers(fakeFirestore({ [`inventory/${GUATEMALA}`]: { ready: 15, held: 0, sold: 0 } })))[0].reason, "NOT_CURRENT_SETTING");
  assert.match(source, /setTimeout\(\(\) => applyApproved\(1\), 5 \* 1000\)\.unref\?\.\(\);/);
});

test("the transfer route is off unless the inventory admin token is set, and checks it like initial stock", () => {
  const source = fs.readFileSync(path.join(__dirname, "index.js"), "utf8");
  const route = source.slice(source.indexOf('app.post("/internal/inventory/featured-transfer"'), source.indexOf("// Refunds and partial cancellations"));
  assert.match(route, /const token = process\.env\.INVENTORY_ADMIN_TOKEN;\n\s+if \(!token \|\| token\.length < 32\) return res\.status\(404\)\.end\(\);/);
  assert.match(route, /timingSafeEqual\(digest\(token\), digest\(supplied\)\)/);
  assert.match(route, /featuredStock\.previewFeaturedTransfer\(db, transfer, \{ projectId \}\)/);
  assert.match(route, /featuredStock\.applyFeaturedTransfer\(db, transfer, \{ projectId, expectedProjectId, planHash, approval \}\)/);
});

// ---- 2026-11-30 (CEO): the slot is the shop's one ¥1,000 offer; switching returns the old coffee to its regular life ----

test("regression: 100 g at ¥1,000 exists exactly once (the featured SKU) and the slot is one product — now and after any switch", async () => {
  const { assertOneSpecialPrice } = require("./featured");
  const sale = require("./sale-status");
  const special = (catalog) => Object.entries(catalog).filter(([, p]) => p.kind === "beans" && p.contentG === 100 && p.price === 1000 && p.availableForSale === true).map(([sku]) => sku);
  const slots = (catalog) => Object.entries(catalog).filter(([, p]) => p.featured === true && p.availableForSale === true).map(([sku]) => sku);
  // Now, including every product staff could switch on (sale control, all on sale).
  assert.deepEqual(special(CATALOG), [SKU]);
  assert.deepEqual(slots(CATALOG), [SKU]);
  const allOn = { ...CATALOG };
  for (const sku of sale.controlledSkus()) allOn[sku] = { ...CATALOG[sku], availableForSale: true };
  assert.deepEqual(special(allOn), [SKU], "no COMING SOON coffee is priced ¥1,000");
  // Every coffee that may take the slot: exactly one ¥1,000 bean and one slot, and every other coffee at its own price.
  const eligible = Object.keys(BASE_CATALOG).filter((p) => { try { validateFeatured({ ...CONFIG, product: p }, BASE_CATALOG); return true; } catch { return false; } });
  assert.ok(eligible.includes(GUATEMALA) && eligible.includes(SOURCE) && eligible.includes(JIMMA));
  for (const product of eligible) {
    const { catalog, featured } = withFeatured(BASE_CATALOG, { ...CONFIG, product });
    assert.deepEqual(special(catalog), [featured.sku], `${product} in the slot`);
    assert.deepEqual(slots(catalog), [featured.sku], `${product} in the slot`);
    assert.equal(catalog[product].availableForSale, false, `${product}'s regular product is off sale while featured`);
    for (const other of eligible.filter((o) => o !== product)) {
      // The coffee that left: back at its own regular price (never ¥1,000), or off sale when it has none (featuredOnly).
      if (BASE_CATALOG[other].featuredOnly) assert.equal(catalog[other].availableForSale, false, `${other} off sale`);
      else assert.deepEqual([catalog[other].price, catalog[other].availableForSale, catalog[other].promo], [BASE_CATALOG[other].price, true, undefined], other);
    }
  }
  // A second ¥1,000 bean or a regular product priced ¥1,000 stops the server and CI.
  assert.throws(() => withFeatured({ ...BASE_CATALOG, [JIMMA]: { ...BASE_CATALOG[JIMMA], price: 1000 } }, CONFIG), /FEATURED_CONFIG_INVALID: 100 g at ¥1000 must be the featured coffee only/);
  assert.throws(() => assertOneSpecialPrice({ ...CATALOG, "enma-featured-x": { ...CATALOG[SKU] } }, SKU), /FEATURED_CONFIG_INVALID/);
  // The store: one ¥1,000 bean on offer and one label, the slot's; the data refuses a second one when loaded.
  const { PRODUCT_DATA } = await storefront();
  const listed = PRODUCT_DATA.enma.filter((p) => !p.hidden && !p.isSoldOut);
  assert.deepEqual(listed.filter((p) => p.category === "beans" && p.priceNumber === 1000).map((p) => p.id), [SKU]);
  assert.deepEqual(Object.values(PRODUCT_DATA).flat().filter((p) => p?.promotion).map((p) => p.id), [SKU]);
  const data = fs.readFileSync(path.join(__dirname, "..", "src", "productData.js"), "utf8");
  assert.match(data, /if \(special\.length !== 1 \|\| special\[0\]\.id !== FEATURED_SKU\) throw new Error/);
});

test("switch Guatemala → 禅の深煎り: Guatemala's bags come back automatically (held ones when released); 禅の深煎り's 15 bags go into the slot once", async () => {
  const { returnEarlierFeatured } = require("./featured-stock");
  const transfers = require("./product-transfers");
  // Production at the switch: Guatemala's featured SKU 15 (2 held by a checkout in this example), its regular 0; 禅の深煎り 15.
  const db = fakeFirestore({
    [`inventory/${OLD_SKU}`]: { ready: 15, held: 2, sold: 4 }, [`inventory/${GUATEMALA}`]: { ready: 0, held: 0, sold: 7 },
    [`inventory/${SOURCE}`]: { ready: 15, held: 0, sold: 0 },
  });
  let returned = await returnEarlierFeatured(db);
  assert.deepEqual(returned.map(({ from, to, quantity, heldLeft }) => ({ from, to, quantity, heldLeft })), [{ from: OLD_SKU, to: GUATEMALA, quantity: 13, heldLeft: 2 }]);
  assert.deepEqual([stock(db, OLD_SKU), stock(db, GUATEMALA)], [{ ready: 2, held: 2, sold: 4 }, { ready: 13, held: 0, sold: 7 }]);
  // The checkout is given up: its 2 bags come back at the next run; a run with nothing free writes nothing.
  assert.deepEqual(await returnEarlierFeatured(db), []);
  db.store.set(`inventory/${OLD_SKU}`, { ready: 2, held: 0, sold: 4 });
  returned = await returnEarlierFeatured(db);
  assert.equal(returned[0].quantity, 2);
  assert.deepEqual([stock(db, OLD_SKU), stock(db, GUATEMALA)], [{ ready: 0, held: 0, sold: 4 }, { ready: 15, held: 0, sold: 7 }], "all 15 back, sales history kept");
  const logs = [...db.store.keys()].filter((k) => k.startsWith(`${LOG_COLLECTION}/return-${OLD_SKU}-`));
  assert.equal(logs.length, 2, "an audit record per move (Factory reads them as transfers)");
  // 禅の深煎り into its slot: the approved move (top-up like the Peru move), only while it is the slot.
  const into = transfers.APPROVED_PRODUCT_TRANSFERS.find((e) => e.id === "2026-11-30-zen-andes-blue-featured");
  assert.deepEqual([into.from, into.to, into.maxQuantity], [SOURCE, SKU, 15]);
  const [moved] = await transfers.applyApprovedProductTransfers(db, { entries: [into] });
  assert.deepEqual([moved.applied, moved.quantity, moved.complete], [true, 15, true]);
  assert.deepEqual([stock(db, SOURCE), stock(db, SKU)], [{ ready: 0, held: 0, sold: 0 }, { ready: 15, held: 0, sold: 0 }]);
  assert.equal((await transfers.applyApprovedProductTransfers(db, { entries: [into] }))[0].reason, "ALREADY_DONE");
  // The current slot is never returned; total bags never change (15 Guatemala + 15 禅の深煎り).
  assert.deepEqual(await returnEarlierFeatured(db), []);
  assert.equal(stock(db, GUATEMALA).ready + stock(db, OLD_SKU).ready + stock(db, SOURCE).ready + stock(db, SKU).ready, 30);
  // After a later switch, this entry never runs again; the earlier Peru move, already complete, is never re-checked.
  const later = withFeatured(BASE_CATALOG, { ...CONFIG, product: JIMMA });
  const fresh = fakeFirestore({ [`inventory/${SOURCE}`]: { ready: 5, held: 0, sold: 0 } });
  assert.equal((await transfers.applyApprovedProductTransfers(fresh, { entries: [into], base: later.catalog, featured: later.featured }))[0].reason, "NOT_CURRENT_SETTING");
  const peruDone = fakeFirestore({ [`${LOG_COLLECTION}/approved-2026-11-30-andes-blue-to-zen`]: { status: "applied", complete: true, quantity: 15 } });
  assert.equal((await transfers.applyApprovedProductTransfers(peruDone, { entries: [transfers.APPROVED_PRODUCT_TRANSFERS.find((e) => e.id === "2026-11-30-andes-blue-to-zen")] }))[0].reason, "ALREADY_DONE");
  // The server returns earlier featured bags at start and every 5 minutes.
  const source = fs.readFileSync(path.join(__dirname, "index.js"), "utf8");
  assert.match(source, /const returned = await featuredStock\.returnEarlierFeatured\(db\);/);
  assert.match(source, /setInterval\(\(\) => \{\n\s+\/\/[^\n]*\n\s+featuredStock\.returnEarlierFeatured\(db\)/);
});

test("review: a refunded 禅の深煎り bag moves on into the slot; orders of an earlier featured coffee keep its name and 袋", async () => {
  const { forwardToFeatured } = require("./featured-stock");
  // Before the slot's record exists nothing moves (the approved first move creates it, never skipped as TARGET_EXISTS).
  const early = fakeFirestore({ [`inventory/${SOURCE}`]: { ready: 15, held: 0, sold: 0 } });
  assert.equal(await forwardToFeatured(early), null);
  assert.equal(stock(early, SKU), undefined);
  // 2026-12-16: 禅の深煎り's bags are a number the CEO sets (server/zen-roast.js): a bag back on its regular record stays there.
  const db = fakeFirestore({ [`inventory/${SOURCE}`]: { ready: 2, held: 1, sold: 0 }, [`inventory/${SKU}`]: { ready: 14, held: 0, sold: 3 } });
  assert.equal(await forwardToFeatured(db), null);
  assert.deepEqual([stock(db, SOURCE), stock(db, SKU)], [{ ready: 2, held: 1, sold: 0 }, { ready: 14, held: 0, sold: 3 }]);
  // Another coffee sold only through the slot would still be forwarded (the earlier rule, kept for it).
  const { zenRoast: _z, ...plain } = BASE_CATALOG[SOURCE];
  assert.deepEqual(await forwardToFeatured(db, { base: { ...BASE_CATALOG, [SOURCE]: plain } }), { from: SOURCE, to: SKU, applied: true, quantity: 1 });
  // A coffee that is also a regular product (e.g. Guatemala in the slot) keeps its own bags (定期便).
  const guatemalaSlot = withFeatured(BASE_CATALOG, { ...CONFIG, product: GUATEMALA }).featured;
  const g = fakeFirestore({ [`inventory/${GUATEMALA}`]: { ready: 5, held: 0, sold: 0 }, [`inventory/${OLD_SKU}`]: { ready: 1, held: 0, sold: 0 } });
  assert.equal(await forwardToFeatured(g, { featured: guatemalaSlot }), null);
  // Names: an earlier featured SKU shows its coffee's name; the shipped mail counts beans in 袋.
  const of = require("./order-fulfillment");
  const names = await of.productNames();
  assert.equal(names[OLD_SKU], "閻魔　グアテマラ ケケスケス");
  assert.equal(names[SKU], "閻魔　禅の深煎り", "orders and mails never name a bean that can change after the order");
  const src = fs.readFileSync(path.join(__dirname, "order-fulfillment.js"), "utf8");
  assert.match(src, /kind: CATALOG\[i\.id\]\?\.kind \|\| BASE_CATALOG\[sourceOfFeaturedSku\(i\.id\)\]\?\.kind \|\| "other"/);
  const index = fs.readFileSync(path.join(__dirname, "index.js"), "utf8");
  assert.match(index, /featuredStock\.forwardToFeatured\(db\)/);
});
