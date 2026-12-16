"use strict";

// 2026-11-18: tea cards in two columns (like the coffee cards), 折々 three across with the subscription larger,
// and the promotional badge reworded (2026-11-30: the earlier seasonal label is abolished; only 「今、飲んでほしい珈琲」) while the 2-bag limit stays (shown in the detail; enforced by
// the server as before).
// 2026-11-22 (CEO): the Brazil promo is sold out; the recommended coffee is now Peru Andes Blue, "今、飲んでほしい珈琲".
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8");
const data = () => import(path.join(root, "src", "productData.js"));

test("「今、飲んでほしい珈琲」: one featured slot, first in the list, in every language, with the 2-bag limit", async () => {
  const { PRODUCT_DATA, DETAIL_TEXT, FEATURED_COFFEE } = await data();
  const label = { ja: "今、飲んでほしい珈琲", en: "Coffee We Recommend Now", es: "El café que recomendamos ahora" };
  const listed = PRODUCT_DATA.enma.filter((p) => !p.hidden);
  const recommended = listed.filter((p) => p.promotion?.active);
  assert.deepEqual(recommended.map((p) => p.id), [FEATURED_COFFEE.sku], "only the featured slot carries the badge");
  assert.equal(listed[0].id, FEATURED_COFFEE.sku, "the top-left card, where 禅の深煎り was");
  assert.deepEqual(recommended[0].promotion.label, label);
  assert.equal(recommended[0].isSoldOut, false);
  assert.equal(recommended[0].promo, true, "2 bags per customer in total (server/featured.js)");
  assert.ok(!listed.some((p) => p.id === "enma-zen-dark-roast"), "禅の深煎り is no longer listed");
  assert.doesNotMatch(read("src", "productData.js"), /今、飲んでほしい珈琲|Coffee We Recommend Now/,
    "the slot's label lives only in server/featured-coffee.json");
  // 「季節のおすすめ」 is abolished for good (CEO 2026-11-30): no label, translation or code anywhere in the shop.
  for (const file of [["src", "productData.js"], ["src", "pages", "ProductsPage.jsx"], ["api", "coffee-concierge.js"], ["src", "lib", "seo.js"], ["server", "catalog.js"]]) {
    assert.doesNotMatch(read(...file), /季節のおすすめ|Seasonal Pick|Recomendación de temporada|SEASONAL_LABEL/i, file.join("/"));
  }
  assert.equal(DETAIL_TEXT.ja.promoNote, "この豆は、お一人様2袋までのご購入となります（これまでのご注文を含みます）。");
  for (const lang of ["en", "es"]) assert.match(DETAIL_TEXT[lang].promoNote, /2/, lang);
  assert.doesNotMatch(read("src", "productData.js"), /プロモ・お一人様|Promo · max|Promo · máx|プロモーション豆/);
  assert.doesNotMatch(read("src", "lib", "shippingPolicy.js"), /プロモーション豆|Promotional beans|granos promocionales/i);
  // The limit itself is unchanged: 2 bags in the cart, the product page and on the server.
  assert.match(read("src", "CartContext.jsx"), /const PROMO_MAX_BAGS = 2;/);
  assert.match(read("src", "pages", "ProductsPage.jsx"), /const PROMO_MAX_BAGS = 2;/);
  assert.match(read("src", "pages", "ProductsPage.jsx"), /\{activeItem\.promo && stockStatus\(activeItem\) !== "comingSoon" && \(\s*<p className="product-detail-promo-note">/);
  const { CATALOG } = require("./catalog");
  assert.equal(CATALOG["enma-zen-dark-roast"].promo, true);
});

test("tea: base card rules in App.css (since 2026-12-16 laid out 4 / 2 across by src/storefront.css, server/product-pages.test.js)", () => {
  const css = read("src", "App.css");
  const tea = css.slice(css.indexOf("2026-11-18 — Tea (木函) cards"), css.indexOf("2026-11-18 — 折々"));
  assert.match(tea, /\.products-woodbox-grid \{\s*display: grid;\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
  assert.match(tea, /aspect-ratio: 4 \/ 5;/, "same photo ratio as the coffee cards");
  assert.match(tea, /-webkit-line-clamp: 3;/, "long descriptions are shortened on a phone");
  assert.doesNotMatch(tea, /\.products-enma|\.enma-/, "no coffee card rule in the tea block");
  const page = read("src", "pages", "ProductsPage.jsx");
  assert.match(page, /className="products-enma-static-card enma-product-card"/);
});

test("折々: base card rules in App.css (since 2026-12-16 laid out 4 / 2 across by src/storefront.css); short paused badge", async () => {
  const css = read("src", "App.css");
  const oriori = css.slice(css.indexOf("2026-11-18 — 折々"), css.indexOf("2026-11-18 — 珈琲の定期便 (detail)"));
  assert.match(oriori, /flex-wrap: nowrap;\s*justify-content: center;/);
  assert.match(oriori, /\.oriori-service-card\.is-featured \{\s*flex-basis: 340px;/);
  assert.match(oriori, /\.oriori-service-card\.is-featured \{ flex: 1\.55 1 0; \}/);
  assert.match(oriori, /\.oriori-services-grid \.oriori-service-summary,/);
  const page = read("src", "pages", "ProductsPage.jsx");
  assert.match(page, /className=\{`oriori-service-card \$\{item\.subscription \? "is-featured" : ""\}`\}/);
  assert.match(page, /\{loc\(SUBSCRIPTIONS_PAUSED_SHORT_TEXT, lang\)\}/);
  const { PRODUCT_DATA, SUBSCRIPTIONS_PAUSED_SHORT_TEXT } = await data();
  assert.deepEqual(PRODUCT_DATA.oriori.map((p) => p.id), ["enma-cookie", "oriori-subscription", "oriori-apps"], "the subscription sits in the middle");
  assert.equal(SUBSCRIPTIONS_PAUSED_SHORT_TEXT.ja, "受付休止中");
});

test("one recommendation, permanently: a label on any product other than the featured one is refused; the page and concierge show it only there", async () => {
  const { PRODUCT_DATA, FEATURED_COFFEE } = await data();
  const labelled = Object.values(PRODUCT_DATA).flat().filter((p) => p && p.promotion !== undefined).map((p) => p.id);
  assert.deepEqual(labelled, [FEATURED_COFFEE.sku], "the Guatemala slot only");
  const source = read("src", "productData.js");
  assert.match(source, /if \(product && product\.promotion !== undefined && product\.id !== FEATURED_SKU\) \{\n\s+throw new Error/);
  const page = read("src", "pages", "ProductsPage.jsx");
  assert.match(page, /\{item\.featuredFrom && item\.promotion\?\.active && \(/);
  assert.match(page, /\{activeItem\.featuredFrom && activeItem\.promotion\?\.active && \(/);
  assert.equal((page.match(/promotion\?\.active/g) || []).length, 3, "ribbon, detail label, and the featured-only original price");
  assert.match(read("api", "coffee-concierge.js"), /\(p\.featuredFrom && p\.promotion\?\.active \?/);
});
