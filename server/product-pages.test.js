// Each product's own address, its search-engine head in three languages, the build-time HTML and the sitemap, and the
// storefront refresh (2026-12-16): white header with the sections, half-height Enma photograph, washi-white lists in
// 4 columns on PC and 2 on a phone. The product panel, the cart and checkout are the same as before.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8");
const load = (...p) => import(path.join(root, ...p));

test("addresses: /products/<id> in Japanese, /en/… and /es/…; the featured coffee keeps its coffee's address", async () => {
  const r = await load("src", "lib", "productRoutes.js");
  assert.equal(r.productPath("enma-jimma", "ja"), "/products/enma-jimma");
  assert.equal(r.productPath("enma-jimma", "en"), "/en/products/enma-jimma");
  assert.equal(r.productPath("enma-jimma", "es"), "/es/products/enma-jimma");
  assert.deepEqual(["/", "/en", "/es"], ["ja", "en", "es"].map(r.homePath));
  assert.equal(r.productSlugOf("/es/products/enma-karamo"), "enma-karamo");
  assert.equal(r.productSlugOf("/products"), null);
  assert.equal(r.prefixLang("/en/products/x"), "en");
  assert.equal(r.prefixLang("/english"), null);
  for (const p of ["/", "/products", "/en", "/es/", "/products/x", "/en/products/x"]) assert.ok(r.isStorePath(p), p);
  for (const p of ["/shipping", "/checkout", "/admin", "/en/shipping", "/products/x/y"]) assert.ok(!r.isStorePath(p), p);
  assert.equal(r.localizedPath("/products/enma-jimma", "en"), "/en/products/enma-jimma");
  assert.equal(r.localizedPath("/es/products/enma-jimma", "ja"), "/products/enma-jimma");
  assert.equal(r.localizedPath("/en", "ja"), "/");
  assert.equal(r.localizedPath("/shipping", "en"), "/shipping");
  // Every listed product opens by its address; hidden and archived ones do not.
  const { PRODUCT_DATA, FEATURED_COFFEE } = await load("src", "productData.js");
  const listed = r.listedProducts();
  for (const item of listed) assert.equal(r.resolveProduct(r.productUrlId(item))?.id, item.id, item.id);
  assert.equal(r.resolveProduct("woodbox-geisha"), null, "archived");
  assert.equal(r.resolveProduct("woodbox-tea-bag"), null, "hidden");
  assert.equal(r.resolveProduct("nope"), null);
  // 「今、飲んでほしい珈琲」: its address is the coffee's own id (stable when the slot moves), and the SKU also opens it.
  const featured = listed.find((p) => p.id === FEATURED_COFFEE.sku);
  // 2026-12-16: 禅の深煎り has a fixed address (/products/enma-zen) whatever its bean; the earlier address still opens it.
  assert.equal(r.productUrlId(featured), "enma-zen");
  assert.equal(r.resolveProduct("enma-zen").id, FEATURED_COFFEE.sku);
  assert.equal(r.resolveProduct(FEATURED_COFFEE.product).id, FEATURED_COFFEE.sku);
  assert.equal(r.resolveProduct(FEATURED_COFFEE.sku).id, FEATURED_COFFEE.sku);
  // Hidden by the CEO's settings (src/lib/productSettings.js): no panel.
  const { applyProductSettings } = await load("src", "lib", "productSettings.js");
  assert.equal(r.resolveProduct("enma-jimma", applyProductSettings(PRODUCT_DATA, { "enma-jimma": { hidden: true } })), null);
  // Crawlers read the Japanese addresses in Japanese.
  assert.ok(r.BOT_PATTERN.test("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"));
  assert.ok(r.BOT_PATTERN.test("Mozilla/5.0 (compatible; bingbot/2.0)"));
  assert.ok(!r.BOT_PATTERN.test("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1"));
});

test("the routes: product addresses and /en, /es open the store page inside the layout with the cart", () => {
  const app = read("src", "App.jsx");
  for (const p of ["/products/:slug", "/en", "/es", "/en/products", "/es/products", "/en/products/:slug", "/es/products/:slug"])
    assert.ok(app.includes(`<Route path="${p}" element={<ProductsPage lang={lang} />} />`), p);
  assert.ok(app.indexOf('<Route path="/products/:slug"') < app.indexOf('<Route path="/checkout"'));
  // The panel follows the address; cards are links; closing goes back to the list.
  const page = read("src", "pages", "ProductsPage.jsx");
  assert.match(page, /const activeItem = slug \? resolveProduct\(slug, products\) : null;/);
  assert.match(page, /<Link\s+key=\{item\.id\}\s+to=\{itemPath\(item\)\}\s+state=\{\{ fromList: true \}\}\s+className="products-enma-static-card enma-product-card"/);
  assert.doesNotMatch(page, /setActiveItemId/);
  assert.match(page, /if \(location\.state\?\.fromList && window\.history\.length > 1\) navigate\(-1\);/);
  // The head never removes a page's own noindex (定期便, admin): only its own marked tag.
  assert.match(read("src", "lib", "seo.js"), /meta\[name="robots"\]\[\$\{ROBOTS_ATTR\}\]/);
  // Opening and closing a panel keeps the list where it was.
  assert.match(read("src", "components", "ScrollToTop.jsx"), /if \(from !== pathname && isStorePath\(from\) && isStorePath\(pathname\)\) return;/);
});

test("head: every product has its own title, description, canonical, hreflang and Product data in ja, en and es", async () => {
  const seo = await load("src", "lib", "productSeo.js");
  const r = await load("src", "lib", "productRoutes.js");
  const titles = new Set();
  for (const item of r.listedProducts()) {
    for (const lang of r.LANGS) {
      const head = seo.storeHead({ lang, item });
      const id = r.productUrlId(item);
      assert.equal(head.canonical, `https://coffee.ryuge.biz${lang === "ja" ? "" : "/" + lang}/products/${id}`);
      assert.deepEqual(head.alternates.map((a) => a.hreflang), ["ja", "en", "es", "x-default"]);
      assert.equal(head.alternates.find((a) => a.hreflang === "x-default").href, `https://coffee.ryuge.biz/products/${id}`);
      assert.ok(head.title.length > 10 && !titles.has(head.title), `${id} ${lang} title unique: ${head.title}`);
      titles.add(head.title);
      assert.ok(head.description.length > 40, `${id} ${lang} description`);
      assert.ok(head.title.includes(seo.productName(item, lang)), head.title);
      assert.equal(head.noindex, false);
      const graph = head.jsonLd["@graph"];
      assert.equal(graph.at(-1)["@type"], "BreadcrumbList");
      if (seo.isSoldProduct(item)) {
        const product = graph[0];
        assert.equal(product["@type"], "Product");
        assert.equal(product.offers.url, head.canonical);
        assert.equal(product.offers.price, item.priceNumber);
        assert.equal(product.offers.priceCurrency, "JPY");
        assert.equal(product.sku, item.id);
      }
    }
  }
  const jimma = r.resolveProduct("enma-jimma");
  assert.equal(seo.productTitle(jimma, "ja"), "閻魔　エチオピア ジンマ（浅煎り・100g） | 龍華珈琲 Ryuge Coffee");
  assert.equal(seo.productTitle(jimma, "en"), "ENMA Ethiopia Jimma (Light Roast, 100g) | Ryuge Coffee Kamakura");
  assert.equal(seo.productTitle(r.resolveProduct("enma-zen"), "ja"), "閻魔　禅の深煎り（グアテマラ ケケスケス） 深煎り・100g | 龍華珈琲 Ryuge Coffee");
  // Before the payment server answers (and in the build-time HTML), a stock-counted product is never "in stock".
  assert.equal(seo.productJsonLd(jimma, "ja")["@graph"][0].offers.availability, "https://schema.org/OutOfStock");
  assert.equal(seo.productJsonLd(jimma, "ja", () => "available")["@graph"][0].offers.availability, "https://schema.org/InStock");
  assert.equal(seo.productJsonLd(jimma, "ja", () => "comingSoon")["@graph"][0].offers.availability, "https://schema.org/OutOfStock");
  // The store page: its heading as title, its list of products with their own addresses; an unknown product: noindex.
  const home = seo.storeHead({ lang: "ja" });
  assert.equal(home.title, "鎌倉、円応寺の自家焙煎珈琲 | 龍華珈琲 Ryuge Coffee");
  assert.equal(home.canonical, "https://coffee.ryuge.biz/");
  assert.ok(home.jsonLd.itemListElement.every((e) => e.url.startsWith("https://coffee.ryuge.biz/products/")));
  assert.equal(seo.storeHead({ lang: "en" }).canonical, "https://coffee.ryuge.biz/en");
  assert.equal(seo.storeHead({ lang: "ja", slug: "nope" }).noindex, true);
  assert.equal(seo.HOME_TEXT.ja.heading, "鎌倉、円応寺の自家焙煎珈琲");
  assert.equal(seo.HOME_TEXT.ja.subheading, "スペシャルティコーヒー豆を、鎌倉から全国へ。");
});

test("build-time HTML: one page per product and language, with its own head; every other address keeps the app page", async () => {
  const { prerender } = await load("scripts", "prerender.mjs");
  const r = await load("src", "lib", "productRoutes.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ryuge-prerender-"));
  try {
    const template = read("index.html");
    fs.writeFileSync(path.join(dir, "index.html"), template);
    const written = prerender(dir);
    assert.equal(fs.readFileSync(path.join(dir, "app.html"), "utf8"), template, "app.html is the page as built");
    assert.equal(written.length, 3 + r.listedProducts().length * 3);
    const page = (p) => fs.readFileSync(path.join(dir, ...p.split("/").filter(Boolean), "index.html"), "utf8");
    const es = page("/es/products/enma-jimma");
    assert.match(es, /<html lang="es">/);
    assert.match(es, /<title>ENMA Etiopía Jimma \(Tueste claro, 100g\) \| Ryuge Coffee, Kamakura \(Japón\)<\/title>/);
    assert.match(es, /<link rel="canonical" href="https:\/\/coffee\.ryuge\.biz\/es\/products\/enma-jimma" \/>/);
    assert.match(es, /<meta property="og:url" content="https:\/\/coffee\.ryuge\.biz\/es\/products\/enma-jimma" \/>/);
    assert.match(es, /<link rel="alternate" hreflang="ja" href="https:\/\/coffee\.ryuge\.biz\/products\/enma-jimma" data-ryuge-alternate \/>/);
    assert.match(es, /<script type="application\/ld\+json" id="ryuge-products-jsonld">\{"@context":"https:\/\/schema\.org","@graph":\[\{"@type":"Product"/);
    assert.match(es, /<div id="root"><div class="prerender">.*<h1>ENMA Etiopía Jimma<\/h1>/s);
    assert.equal((es.match(/<title>/g) || []).length, 1);
    const ja = page("/");
    assert.match(ja, /<title>鎌倉、円応寺の自家焙煎珈琲 \| 龍華珈琲 Ryuge Coffee<\/title>/);
    assert.match(ja, /<a href="\/products\/enma-karamo">/);
    assert.match(page("/products"), /<link rel="canonical" href="https:\/\/coffee\.ryuge\.biz\/" \/>/);
    // No text can break out of the HTML.
    for (const p of written) assert.doesNotMatch(page(p), /<\/script><script|<script>alert/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // The build runs it, and Vercel sends every other address to app.html (the files above are served as they are).
  assert.match(read("vite.config.js"), /plugins: \[react\(\), prerenderPages\(\)\]/);
  const vercel = JSON.parse(read("vercel.json"));
  // The app's catch-all is the last rule; only fixed paths (the Merchant Center feed) come before it.
  assert.deepEqual(vercel.rewrites.at(-1), { source: "/(.*)", destination: "/app.html" });
  assert.ok(vercel.rewrites.slice(0, -1).every((r) => !/[(*:]/.test(r.source)), "no other pattern");
});

test("sitemap: every product page in three languages with alternates, generated from the product data", async () => {
  const { buildSitemap } = await load("scripts", "sitemap.mjs");
  const committed = read("public", "sitemap.xml");
  assert.equal(committed, buildSitemap(), "public/sitemap.xml is out of date: run node scripts/sitemap.mjs");
  const r = await load("src", "lib", "productRoutes.js");
  for (const item of r.listedProducts()) {
    const id = r.productUrlId(item);
    for (const prefix of ["", "/en", "/es"]) assert.ok(committed.includes(`<loc>https://coffee.ryuge.biz${prefix}/products/${id}</loc>`), prefix + id);
  }
  assert.ok(committed.includes("<loc>https://coffee.ryuge.biz/en</loc>"));
  assert.ok(!committed.includes("woodbox-geisha"), "archived products are not listed");
});

test("storefront: white header with the sections and a phone menu; half-height photograph; washi lists in 4 / 2 columns", () => {
  assert.match(read("src", "main.jsx"), /import "\.\/App\.css";\nimport "\.\/storefront\.css";/);
  const css = read("src", "storefront.css");
  assert.match(css, /\.site-header\.storefront-header \{[^}]*background: rgba\(251, 249, 245, 0\.97\);/);
  assert.match(css, /\.store-hero \{\s*height: min\(39vh, 390px\);\s*min-height: 280px;/);
  assert.match(css, /--washi: #f6f2ea;/);
  assert.match(css, /\.products-enma-grid,\n\.products-woodbox-grid,\n\.oriori-services-grid \{\s*display: grid;\s*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\);/);
  assert.match(css, /@media \(max-width: 768px\) \{[\s\S]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
  assert.match(css, /aspect-ratio: 1 \/ 1;/);
  assert.match(css, /border: 0;\s*border-radius: 0;\s*background: transparent;/);
  // The photograph at the top and the footer stay black.
  assert.doesNotMatch(css, /\.store-hero \{[^}]*background/);
  assert.doesNotMatch(css, /\.site-footer \{/);
  const layout = read("src", "components", "SiteLayout.jsx");
  assert.match(layout, /className="header-menu-toggle"/);
  assert.match(layout, /aria-expanded=\{menuOpen\}/);
  for (const key of ["coffee", "tea", "subscription", "shop", "wholesale"]) assert.ok(layout.includes(`{s.${key}}`), key);
  assert.match(layout, /className="cart-indicator"/);
  assert.match(layout, /setLang\("es"\)/);
  assert.doesNotMatch(read("src", "pages", "ProductsPage.jsx"), /heroTitle|"Another Day,\\nAnother Coffee"/, "the words moved to the footer");
  assert.match(read("src", "components", "SiteFooter.jsx"), /<p className="footer-motto" lang="en">Another Day, Another Coffee<\/p>/);
});

test("header sections: 珈琲豆・日本茶・定期便・店舗案内・卸売 in three languages", async () => {
  const { SECTION_TEXT } = await load("src", "lib", "productSeo.js");
  assert.deepEqual([SECTION_TEXT.ja.coffee, SECTION_TEXT.ja.tea, SECTION_TEXT.ja.subscription, SECTION_TEXT.ja.shop, SECTION_TEXT.ja.wholesale], ["珈琲豆", "日本茶", "定期便", "店舗案内", "卸売"]);
  for (const lang of ["en", "es"]) for (const key of ["coffee", "tea", "subscription", "shop", "wholesale"]) assert.ok(SECTION_TEXT[lang][key], lang + key);
});
