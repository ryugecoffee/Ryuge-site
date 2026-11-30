// The top page is the store (2026-11-30): / and /products show the same page, built from the former top page's
// photographs and the product list. These checks keep the old addresses, the QR codes and the buying path working.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8");

test("/ and /products both show the store page, inside the layout with the cart", () => {
  const app = read("src", "App.jsx");
  assert.match(app, /<Route path="\/" element=\{<ProductsPage lang=\{lang\} \/>\} \/>/);
  assert.match(app, /<Route path="\/products" element=\{<ProductsPage lang=\{lang\} \/>\} \/>/);
  // Both routes sit inside SiteLayout (header with the cart), before the checkout routes.
  const layout = app.indexOf("<Route element={<SiteLayout");
  assert.ok(layout > 0 && layout < app.indexOf('<Route path="/" '));
  assert.ok(app.indexOf('<Route path="/products"') < app.indexOf('<Route path="/checkout"'));
  for (const p of ["/checkout", "/checkout/complete", "/subscription/apply", "/subscription/manage", "/shipping", "/access", "/legal", "/privacy", "/terms", "/refund", "/admin/shipping", "/admin/subscription-shipping"])
    assert.ok(app.includes(`path="${p}"`), p);
  assert.ok(!fs.existsSync(path.join(root, "src", "pages", "HomePage.jsx")));
});

test("the QR codes (/qr, /visit) keep sending to the store with their tracking", () => {
  const { redirects } = JSON.parse(read("vercel.json"));
  const qr = redirects.find((r) => r.source === "/qr");
  assert.equal(qr.destination, "/products?utm_source=bean_bag&utm_medium=qr&utm_campaign=omiyage");
  const visit = redirects.find((r) => r.source === "/visit");
  assert.equal(visit.destination, "/products?utm_source=store&utm_medium=qr&utm_campaign=instore");
});

test("the store page uses only photographs already in the site", () => {
  const sources = read("src", "pages", "ProductsPage.jsx") + read("src", "components", "StoreStory.jsx");
  const images = [...sources.matchAll(/"\/images\/([^"]+)"/g)].map((m) => m[1]);
  assert.ok(images.includes("hero.jpg"));
  for (const img of images) assert.ok(fs.existsSync(path.join(root, "public", "images", img)), img);
});

test("the subscription block opens the same panel as its card; the products' anchors stay", () => {
  const page = read("src", "pages", "ProductsPage.jsx");
  assert.match(page, /<StoreStory lang=\{lang\} onOpenSubscription=/);
  assert.match(page, /item\.id === "oriori-subscription"/);
  for (const id of ["enma", "woodbox", "oriori"]) assert.ok(page.includes(`id="${id}"`), id);
  const story = read("src", "components", "StoreStory.jsx");
  assert.ok(story.includes('id="subscription"') && story.includes('id="shop"'));
  assert.match(story, /to="\/subscription\/manage"/);
});

test("the company is a link to the corporate site, not a page of the shop", () => {
  assert.match(read("src", "lib", "siteLinks.js"), /export const CORPORATE_SITE_URL = "https:\/\/ryuge\.biz\/";/);
  assert.match(read("src", "components", "SiteFooter.jsx"), /href=\{CORPORATE_SITE_URL\}/);
  assert.match(read("src", "components", "StoreStory.jsx"), /href=\{CORPORATE_SITE_URL\}/);
});
