"use strict";

// 2026-12-16: 閻魔 禅の深煎り as a fixed product (server/zen-roast.js), the parts that need no Firestore. The emulator test
// (server/zen-roast-emulator.test.js) covers the settings, the bags and the approved change on real transactions.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8");
const load = (...p) => import(path.join(root, ...p));

test("禅の深煎り stays the same product: 100 g, ¥1,000, the featured slot, 2 bags per customer, one SKU and record", async () => {
  const { CATALOG, FEATURED } = require("./catalog");
  assert.equal(FEATURED.product, "enma-zen-andes-blue");
  assert.equal(FEATURED.sku, "enma-featured-zen-andes-blue", "the stock record, orders and sales stay on this SKU");
  const p = CATALOG[FEATURED.sku];
  assert.deepEqual([p.price, p.contentG, p.promo, p.featured, p.availableForSale], [1000, 100, true, true, true]);
  const zen = require("./zen-roast");
  assert.deepEqual(zen.APPROVED_CHANGES.map((c) => [c.bean, c.bags]), [["enma-quequesques", 8]], "the CEO's change of 2026-12-16");
  assert.equal(JSON.parse(read("server", "zen-roast.json")).defaultBeanProduct, "enma-quequesques");
});

test("the store, its search pages and the Merchant Center feed name the bean from the setting, in ja / en / es", async () => {
  const { PRODUCT_DATA, FEATURED_COFFEE, ZEN_ROAST_NAME } = await load("src", "productData.js");
  const { cleanProductSettings, applyProductSettings } = await load("src", "lib", "productSettings.js");
  const seo = await load("src", "lib", "productSeo.js");
  const r = await load("src", "lib", "productRoutes.js");
  const def = PRODUCT_DATA.enma.find((p) => p.id === FEATURED_COFFEE.sku);
  assert.deepEqual(def.title, { ja: "閻魔　禅の深煎り（グアテマラ ケケスケス）", en: "ENMA Zen Dark Roast (Guatemala Quequesques)", es: "ENMA Tueste oscuro Zen (Guatemala Quequesques)" });
  assert.equal(r.productUrlId(def), "enma-zen");
  // A setting from the payment server: another bean and a Japanese description.
  const settings = cleanProductSettings({ [FEATURED_COFFEE.sku]: { zen: { bean: "enma-jimma", description: { ja: "ジンマを深煎りに。" } } }, evil: { zen: { bean: "x" } } });
  assert.deepEqual(Object.keys(settings), [FEATURED_COFFEE.sku]);
  const data = applyProductSettings(PRODUCT_DATA, settings);
  const item = r.resolveProduct("enma-zen", data);
  assert.equal(item.title.ja, "閻魔　禅の深煎り（エチオピア ジンマ）");
  assert.equal(seo.productTitle(item, "en"), "ENMA Zen Dark Roast (Ethiopia Jimma) Dark Roast, 100g | Ryuge Coffee Kamakura");
  assert.match(seo.productDescription(item, "ja"), /^ジンマを深煎りに。/);
  assert.match(seo.productDescription(item, "es"), /Etiopía Jimma/);
  const head = seo.storeHead({ lang: "ja", item });
  assert.equal(head.canonical, "https://coffee.ryuge.biz/products/enma-zen");
  assert.equal(head.jsonLd["@graph"][0].name, "閻魔　禅の深煎り（エチオピア ジンマ）");
  // Unknown beans are ignored (the default stays).
  assert.equal(applyProductSettings(PRODUCT_DATA, cleanProductSettings({ [FEATURED_COFFEE.sku]: { zen: { bean: "enma-nope" } } })).enma[0].title.ja, def.title.ja);
  // The feed (built from the same settings).
  const { buildFeed } = await load("src", "lib", "merchantFeed.js");
  const { CATALOG } = require("./catalog");
  const { PREFECTURES, domesticShipping } = require("./domestic-shipping");
  const feed = buildFeed({ result: { kind: "unknown" }, body: { productSettings: { [FEATURED_COFFEE.sku]: { zen: { bean: "enma-jimma" } } } }, catalog: CATALOG, prefectures: PREFECTURES,
    feeFor: (i, p) => domesticShipping([{ quantity: 1, flatMail: CATALOG[i.id]?.flatMail === true }], p).shipping });
  assert.match(feed, /<g:title>閻魔\u3000禅の深煎り（エチオピア ジンマ）<\/g:title>/);
  assert.match(feed, /<g:link>https:\/\/coffee\.ryuge\.biz\/products\/enma-zen<\/g:link>/);
  // Orders and mails: the product's own name, never a bean that may change after the order.
  assert.deepEqual(ZEN_ROAST_NAME, { ja: "閻魔　禅の深煎り", en: "ENMA Zen Dark Roast", es: "ENMA Tueste oscuro Zen" });
  assert.equal((await require("./order-fulfillment").productNames())[FEATURED_COFFEE.sku], "閻魔　禅の深煎り");
  // The sitemap lists the fixed address.
  assert.match(read("public", "sitemap.xml"), /<loc>https:\/\/coffee\.ryuge\.biz\/products\/enma-zen<\/loc>/);
});

test("受注後焙煎: no product carries its own note (every coffee is roasted after the order)", async () => {
  const { PRODUCT_DATA } = await load("src", "productData.js");
  for (const p of Object.values(PRODUCT_DATA).flat()) assert.equal(p.notice, undefined, p.id);
  const page = read("src", "pages", "ProductsPage.jsx");
  assert.doesNotMatch(page, /ROAST_TO_ORDER_NOTICE|data-roast-to-order|activeItem\.notice/);
  assert.doesNotMatch(read("scripts", "prerender.mjs"), /item\.notice/);
  // COMING SOON keeps its own notice (it says why it is not on sale).
  assert.match(page, /activeItem\.comingSoonNotice/);
});

test("the admin page and ChatGPT can change the bean, the description and the bags", () => {
  const tools = require("./mcp-tools");
  for (const name of ["get_zen_roast", "set_zen_roast", "set_zen_bags"]) assert.ok(tools.TOOLS.some((t) => t.name === name), name);
  assert.equal(tools.TOOLS.find((t) => t.name === "set_zen_bags").destructive, true);
  assert.match(read("server", "coffee-subscription-fulfillment.js"), /require\("\.\/zen-roast"\)\.addRoutes\(router, \{ getDb, clock, log \}\);/);
  const board = read("src", "components", "admin", "ProductBoard.jsx");
  assert.match(board, /\["zen", "豆・説明・袋数", \(p\) => p\.zenRoast, true\]/);
  assert.match(board, /productApi\.zenBags\(\{ bags: n, note, requestId \}\)/);
  // The store reads the setting with the product settings; the approved change runs after deploy, before the sweep.
  const index = read("server", "index.js");
  assert.match(index, /require\("\.\/zen-roast"\)\.publicZen\(db\)/);
  assert.ok(index.indexOf('require("./zen-roast").applyApproved(db)') > 0 && index.indexOf('require("./zen-roast").applyApproved(db)') < index.indexOf("await orderMails.sweep({ findMissing: true });"));
});

test("the earlier address of 禅の深煎り is permanently redirected to /products/enma-zen, in every language", () => {
  const { redirects } = JSON.parse(read("vercel.json"));
  for (const pre of ["", "/en", "/es"]) {
    assert.deepEqual(redirects.find((r) => r.source === `${pre}/products/enma-zen-andes-blue`), { source: `${pre}/products/enma-zen-andes-blue`, destination: `${pre}/products/enma-zen`, permanent: true });
  }
  // Nothing flows into the slot on its own any more: its bags are the number set (server/featured-stock.js).
  assert.match(read("server", "featured-stock.js"), /if \(base\[featured\.product\]\?\.zenRoast === true\) return null;/);
  assert.equal(require("./catalog").BASE_CATALOG["enma-zen-andes-blue"].zenRoast, true);
});
