"use strict";

// 2026-12-16: the Google Merchant Center feed (src/lib/merchantFeed.js, api/merchant-feed.js at /merchant-feed.xml).
// What must hold: built from the store's own data (no second list), Japanese / yen / Japan only, hidden products left out,
// sold out and COMING SOON out_of_stock, never in_stock unless the payment server answered completely, the shipping fee
// the checkout charges, and only reading the payment server.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { CATALOG } = require("./catalog");
const { PREFECTURES, domesticShipping } = require("./domestic-shipping");

const root = path.join(__dirname, "..");
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8");
const load = (...p) => import(path.join(root, ...p));
const feeFor = (item, p) => domesticShipping([{ quantity: 1, flatMail: CATALOG[item.id]?.flatMail === true }], p).shipping;

// A complete answer of the payment server: every managed product with stock, as GET /inventory/availability sends it.
async function answer(over = {}) {
  const { INVENTORY_MANAGED_SKUS } = await load("src", "lib", "saleState.js");
  const quantities = Object.fromEntries([...INVENTORY_MANAGED_SKUS].map((id) => [id, 5]));
  const body = { enabled: true, quantities: { ...quantities, ...(over.quantities || {}) }, saleStatuses: over.saleStatuses || {}, productSettings: over.productSettings || {} };
  return { result: { kind: "enabled", quantities: body.quantities }, body };
}
async function feed(a, extra = {}) {
  const { buildFeed } = await load("src", "lib", "merchantFeed.js");
  return buildFeed({ ...a, catalog: CATALOG, prefectures: PREFECTURES, feeFor, now: Date.UTC(2026, 11, 16), ...extra });
}
const items = (xml) => [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
  const get = (tag) => (m[1].match(new RegExp(`<g:${tag}>([^<]*)</g:${tag}>`)) || [])[1];
  return { id: get("id"), title: get("title"), availability: get("availability"), price: get("price"), link: get("link"), image: get("image_link"), brand: get("brand"),
    description: get("description"), condition: get("condition"), identifierExists: get("identifier_exists"),
    shipping: [...m[1].matchAll(/<g:shipping><g:country>JP<\/g:country>(?:<g:region>(\d\d)<\/g:region>)?<g:price>(\d+) JPY<\/g:price><\/g:shipping>/g)].map((s) => ({ region: s[1] || null, fee: Number(s[2]) })) };
});

test("every listed product with a price, with the fields Google needs, in Japanese and yen, linked to its own page", async () => {
  const xml = await feed(await answer());
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<rss version="2\.0" xmlns:g="http:\/\/base\.google\.com\/ns\/1\.0">/);
  const list = items(xml);
  const { listedProducts, productPath, productUrlId } = await load("src", "lib", "productRoutes.js");
  const expected = listedProducts().filter((p) => Number.isFinite(p.priceNumber) && p.category !== "subscription");
  assert.deepEqual(list.map((i) => i.id), expected.map((p) => p.id), "the store's own list, in store order");
  for (const [i, p] of list.map((x, n) => [x, expected[n]])) {
    assert.ok(i.title && i.description && i.description.length > 20, i.id);
    assert.equal(i.price, `${p.priceNumber} JPY`, "tax-included yen");
    assert.equal(i.link, `https://coffee.ryuge.biz${productPath(productUrlId(p), "ja")}`);
    assert.ok(fs.existsSync(path.join(root, "public", i.image.replace("https://coffee.ryuge.biz/", ""))), i.image);
    assert.deepEqual([i.brand, i.condition, i.identifierExists], ["龍華珈琲", "new", "no"]);
    assert.ok(i.shipping.length >= 1);
  }
  // Not shopping products: the subscription, Ryuge Apps, a cookie with no price; archived and hidden ones.
  for (const id of ["oriori-subscription", "oriori-apps", "enma-cookie", "woodbox-geisha", "woodbox-tea-bag", "enma-zen-dark-roast"]) assert.ok(!list.some((i) => i.id === id), id);
  // Balanced, escaped XML.
  for (const tag of ["item", "g:id", "g:title", "g:shipping"]) assert.equal((xml.match(new RegExp(`<${tag}>`, "g")) || []).length, (xml.match(new RegExp(`</${tag}>`, "g")) || []).length, tag);
  assert.doesNotMatch(xml.replace(/<\?xml[^>]*>/, "").replace(/<\/?[a-z:_]+( [^>]*)?>/g, "").replace(/<!--[^>]*-->/g, ""), /[<>]/);
});

test("stock: sold out, COMING SOON and items the server does not sell are out_of_stock; 非公開 left out; the CEO's price used", async () => {
  const { FEATURED_COFFEE } = await load("src", "productData.js");
  const xml = await feed(await answer({ quantities: { "enma-jimma": 0 }, saleStatuses: { "enma-panama-talamancas-geisha": "coming_soon", "enma-kenya-kirinyaga-markia": "on_sale" },
    productSettings: { "enma-karamo": { hidden: true }, "enma-kindiio": { price: 2200 } } }));
  const by = Object.fromEntries(items(xml).map((i) => [i.id, i]));
  assert.equal(by["enma-jimma"].availability, "out_of_stock", "0 bags");
  assert.equal(by["enma-quequesques"].availability, "in_stock");
  assert.equal(by["enma-panama-talamancas-geisha"].availability, "out_of_stock", "COMING SOON");
  assert.equal(by["enma-kenya-kirinyaga-markia"].availability, "in_stock", "put on sale by staff (sale control): the answer decides, as on the store page");
  assert.equal(by["enma-andes-blue"].availability, "out_of_stock", "isSoldOut in the product data");
  assert.equal(by[FEATURED_COFFEE.sku].availability, "in_stock");
  assert.equal(by["enma-karamo"], undefined, "非公開 is not in the feed");
  assert.equal(by["enma-kindiio"].price, "2200 JPY");
  // The server's catalogue refusing a product makes it out_of_stock whatever the count.
  const { availabilityOf } = await load("src", "lib", "merchantFeed.js");
  assert.equal(availabilityOf({ id: "x" }, () => "available", { x: { availableForSale: false } }), "out_of_stock");
  assert.equal(availabilityOf({ id: "x" }, () => "available", {}), "in_stock");
  assert.equal(availabilityOf({ id: "x" }, () => "available", { x: { availableForSale: false, saleControl: { defaultStatus: "coming_soon" } } }), "in_stock");
  assert.equal(availabilityOf({ id: "x" }, () => "comingSoon", { x: { availableForSale: false, saleControl: { defaultStatus: "coming_soon" } } }), "out_of_stock");
  // Products the server's catalogue never sells stay out of stock even with bags counted.
  const amarelo = await feed(await answer({ productSettings: {} }));
  assert.equal(Object.fromEntries(items(amarelo).map((i) => [i.id, i]))["enma-amarelo-bourbon"]?.availability ?? "out_of_stock", "out_of_stock");
  for (const s of ["soldOut", "comingSoon", "checking"]) assert.equal(availabilityOf({ id: "x" }, () => s, {}), "out_of_stock", s);
});

test("no complete answer from the payment server: never in stock; no answer at all: no feed (503)", async () => {
  const { readAvailability, canBuild } = await load("api", "merchant-feed.js");
  const fast = { timeoutMs: 1000 };
  // No answer (network, 5xx, 404, unreadable): nothing can be built (非公開 and prices unknown).
  for (const [n, fetchImpl] of [
    async () => { throw new Error("network"); },
    async () => ({ status: 503, json: async () => ({}) }),
    async () => ({ status: 404, json: async () => ({}) }),
    async () => ({ status: 200, json: async () => { throw new Error("bad json"); } }),
  ].entries()) {
    const a = await readAvailability(fetchImpl, fast);
    assert.notEqual(a.result.kind, "enabled", `case ${n}`);
    assert.equal(canBuild(a.body), false, `case ${n}`);
  }
  // An answer whose stock part is off or incomplete: the feed is built with 非公開 applied, every product out_of_stock.
  for (const [n, body] of [
    { enabled: false, productSettings: { "enma-karamo": { hidden: true } } },
    { enabled: true, quantities: { "enma-jimma": 3 }, productSettings: { "enma-karamo": { hidden: true } } },
  ].entries()) {
    const a = await readAvailability(async () => ({ status: 200, json: async () => body }), fast);
    assert.notEqual(a.result.kind, "enabled", `incomplete ${n}`);
    assert.equal(canBuild(a.body), true);
    const list = items(await feed(a));
    assert.ok(list.length > 5, `incomplete ${n}: the products stay listed`);
    assert.ok(list.every((i) => i.availability === "out_of_stock"), `incomplete ${n}: all out_of_stock`);
    assert.ok(!list.some((i) => i.id === "enma-karamo"), `incomplete ${n}: 非公開 still left out`);
  }
  // A sleeping server is asked twice before giving up.
  let calls = 0;
  const second = await readAvailability(async () => { calls += 1; if (calls === 1) throw new Error("cold"); return { status: 200, json: async () => (await answer()).body }; }, fast);
  assert.deepEqual([calls, second.result.kind], [2, "enabled"]);
  // A complete answer is read as the store page reads it.
  const ok = await readAvailability(async () => ({ status: 200, json: async () => (await answer()).body }));
  assert.equal(ok.result.kind, "enabled");
  // The feed only reads: one GET to /inventory/availability, nothing else.
  const src = read("api", "merchant-feed.js");
  assert.equal((src.match(/fetchImpl\(/g) || []).length, 1);
  assert.match(src, /\/inventory\/availability\?ids=/);
  assert.doesNotMatch(src, /method: "POST"|firebase|stripe/i);
  assert.match(src, /classifyAvailability\(status, body, ids, \{ failOpen: false \}\)/);
});

test("shipping: the fee checkout charges for one item, per prefecture where it differs", async () => {
  const by = Object.fromEntries(items(await feed(await answer())).map((i) => [i.id, i]));
  // 100 g beans: ¥250 anywhere in Japan (Letter Pack Light) — one entry.
  assert.deepEqual(by["enma-jimma"].shipping, [{ region: null, fee: 250 }]);
  // Other products: the regional fee — 47 entries by ISO 3166-2:JP code.
  const bag = by["enma-coffee-bag"].shipping;
  assert.equal(bag.length, 47);
  const fee = (code) => bag.find((s) => s.region === code).fee;
  assert.deepEqual([fee("01"), fee("13"), fee("14"), fee("27"), fee("40"), fee("46"), fee("47")], [500, 250, 250, 250, 500, 500, 550]);
  assert.deepEqual([PREFECTURES[0], PREFECTURES[12], PREFECTURES[46]], ["北海道", "東京都", "沖縄県"], "codes follow the JIS order");
  for (const [i, p] of PREFECTURES.entries()) assert.equal(fee(String(i + 1).padStart(2, "0")), domesticShipping([{ quantity: 1, flatMail: false }], p).shipping, p);
  assert.equal(by["mokkan-oku-yame-hojicha"].shipping.length, 47);
});

test("served at /merchant-feed.xml as XML, before the app's catch-all; cached briefly; fail-closed answers cached 1 minute", async () => {
  const vercel = JSON.parse(read("vercel.json"));
  assert.deepEqual(vercel.rewrites[0], { source: "/merchant-feed.xml", destination: "/api/merchant-feed" });
  assert.equal(vercel.rewrites.at(-1).source, "/(.*)");
  assert.equal(vercel.functions["api/merchant-feed.js"].maxDuration, 60, "time for two asks of a waking server");
  const { FEED_PATH } = await load("src", "lib", "merchantFeed.js");
  assert.equal(FEED_PATH, "/merchant-feed.xml");
  // The handler, with the payment server unreachable.
  const handler = (await load("api", "merchant-feed.js")).default;
  const realFetch = global.fetch;
  global.fetch = async () => { throw new Error("down"); };
  try {
    const headers = {};
    let status = 0;
    let sent = "";
    const res = { setHeader: (k, v) => { headers[k] = v; return res; }, status: (s) => { status = s; return res; }, send: (b) => { sent = b; return res; }, end: () => res };
    await handler({ method: "GET" }, res);
    assert.equal(status, 503, "no answer: no feed, Merchant Center keeps its last fetch");
    assert.equal(headers["Cache-Control"], "no-store");
    assert.doesNotMatch(sent, /<item>/);
    // An answer with stock off: a feed, everything out_of_stock, cached one minute.
    global.fetch = async () => ({ status: 200, json: async () => ({ enabled: false, productSettings: {} }) });
    await handler({ method: "GET" }, res);
    assert.equal(status, 200);
    assert.equal(headers["Content-Type"], "application/xml; charset=utf-8");
    assert.equal(headers["X-Feed-Stock"], "unknown-all-out-of-stock");
    assert.equal(headers["Cache-Control"], "public, s-maxage=60");
    assert.ok(items(sent).length > 5 && items(sent).every((i) => i.availability === "out_of_stock"));
    await handler({ method: "POST" }, res);
    assert.equal(status, 405);
  } finally {
    global.fetch = realFetch;
  }
});

test("text is escaped for XML (a name or description with & < > or a control character cannot break the feed)", async () => {
  const { PRODUCT_DATA } = await load("src", "productData.js");
  const odd = { ...PRODUCT_DATA.enma.find((p) => p.id === "enma-karamo"), title: { ja: "閻魔 <テスト> & \"豆\"\u0001" }, summary: { ja: "a < b & c > d" } };
  const data = { enma: [odd], woodbox: [], bag: [], oriori: [] };
  const xml = await feed(await answer(), { data });
  assert.match(xml, /<g:title>閻魔 &lt;テスト&gt; &amp; &quot;豆&quot;<\/g:title>/);
  assert.match(xml, /<g:description>a &lt; b &amp; c &gt; d/);
  assert.ok(!xml.includes(String.fromCharCode(1)));
});
