// ryuge.biz and coffee.ryuge.biz serve the same shop (docs/domains.md). These checks keep both working and point
// search engines at coffee.ryuge.biz, the shop's official address (2026-11-30), ahead of ryuge.biz becoming the corporate site.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8");
const load = () => import(path.join(root, "src", "lib", "canonical.js"));

test("canonical URL: always coffee.ryuge.biz, no query, fragment or trailing slash; /products is the store page /", async () => {
  const { canonicalUrl, CANONICAL_ORIGIN } = await load();
  assert.equal(CANONICAL_ORIGIN, "https://coffee.ryuge.biz");
  assert.equal(canonicalUrl("/"), "https://coffee.ryuge.biz/");
  assert.equal(canonicalUrl(""), "https://coffee.ryuge.biz/");
  assert.equal(canonicalUrl("/products"), "https://coffee.ryuge.biz/");
  assert.equal(canonicalUrl("/products/"), "https://coffee.ryuge.biz/");
  assert.equal(canonicalUrl("/products?utm_source=bean_bag#oriori"), "https://coffee.ryuge.biz/");
  assert.equal(canonicalUrl("/shipping"), "https://coffee.ryuge.biz/shipping");
  assert.equal(canonicalUrl("//evil.example/x"), "https://coffee.ryuge.biz/evil.example/x");
});

test("GA4 reports on every shop host (ryuge.biz, www, coffee) and on no preview", async () => {
  const { SHOP_HOSTS } = await load();
  const source = read("index.html").match(/if \((\/.*\/)\.test\(location\.hostname\)\)/);
  assert.ok(source, "the GA4 host check is in index.html");
  const re = new RegExp(source[1].slice(1, -1));
  for (const host of SHOP_HOSTS) assert.ok(re.test(host), host);
  for (const host of ["ryuge-site-git-x-ryugecoffees-projects.vercel.app", "localhost", "ryuge.biz.evil.example", "notryuge.biz"])
    assert.ok(!re.test(host), host);
  // Staff pages (/admin, /internal) send nothing, on load (index.html) and on every event (analytics.js).
  const staff = read("index.html").match(/var gaStaffPage = (\/.*\/)\.test\(location\.pathname\);/);
  assert.ok(staff, "the staff-page check is in index.html");
  const staffRe = new RegExp(staff[1].slice(1, -1));
  for (const p of ["/admin", "/admin/", "/admin/shipping", "/internal", "/internal/x"]) assert.ok(staffRe.test(p), p);
  for (const p of ["/", "/products", "/products/enma-zen", "/en/products", "/administrator", "/shipping"]) assert.ok(!staffRe.test(p), p);
  assert.match(read("src", "lib", "analytics.js"), new RegExp(staff[1].replace(/[\\/^$.*+?()[\]{}|]/g, "\\$&")));
});

test("payments, webhooks and customer links do not depend on the host the shop was opened on", () => {
  // The browser talks to the one payment server whatever the host; its CORS allows any origin (no cookies are used).
  assert.match(read("src", "lib", "paymentEnv.js"), /"https:\/\/ryuge-site\.onrender\.com"/);
  assert.match(read("server", "index.js"), /app\.use\(cors\(\)\);/);
  // Stripe Checkout (定期便) returns, and mails link, to the one configured SITE_URL, not the request's host; unset, the
  // shop's official address (coffee.ryuge.biz), never ryuge.biz, which becomes the corporate site.
  const checkout = read("server", "coffee-subscription-checkout.js");
  assert.match(checkout, /siteUrl: String\(env\.SITE_URL \|\| "https:\/\/coffee\.ryuge\.biz"\)/);
  // 2026-12-04: the admin sign-in links open coffee.ryuge.biz/admin (a fixed address, never the request's host).
  const staff = read("server", "shop-staff-auth.js");
  assert.match(staff, /String\(env\.ADMIN_SITE_URL \|\| "https:\/\/coffee\.ryuge\.biz"\)/);
  for (const s of [checkout, staff]) assert.doesNotMatch(s, /req\.headers\.(origin|host)|req\.get\("host"\)/);
  // The sitemap and robots.txt name coffee.ryuge.biz only; the sitemap lists the store page once (/, not /products).
  const sitemap = read("public", "sitemap.xml");
  assert.doesNotMatch(sitemap, /https:\/\/(www\.)?ryuge\.biz/);
  assert.match(sitemap, /<loc>https:\/\/coffee\.ryuge\.biz\/<\/loc>/);
  assert.doesNotMatch(sitemap, /\/products</);
  assert.match(read("public", "robots.txt"), /Sitemap: https:\/\/coffee\.ryuge\.biz\/sitemap\.xml/);
  // The QR redirects are paths, so they work on both hosts.
  const vercel = JSON.parse(read("vercel.json"));
  for (const r of vercel.redirects) assert.ok(r.destination.startsWith("/"), r.source);
});

test("every page sets its canonical and og:url from canonical.js", () => {
  const seo = read("src", "lib", "seo.js");
  assert.match(seo, /import \{ CANONICAL_ORIGIN, canonicalUrl \} from "\.\/canonical\.js";/);
  assert.ok(seo.indexOf("setCanonical(pathname);") < seo.indexOf("if (!meta) return;"));
  const html = read("index.html");
  assert.match(html, /<link rel="canonical" href="https:\/\/coffee\.ryuge\.biz\/" \/>/);
  // No page of the shop names a ryuge.biz address for search engines or link previews (ryuge.biz becomes the corporate site).
  assert.doesNotMatch(html, /https:\/\/(www\.)?ryuge\.biz/);
  // Link previews use a photograph that exists.
  for (const m of html.matchAll(/https:\/\/coffee\.ryuge\.biz(\/images\/[^"]+)"/g))
    assert.ok(fs.existsSync(path.join(root, "public", m[1])), m[1]);
});

test("the legal notice and the order mail name the shop's own address, coffee.ryuge.biz, not the corporate ryuge.biz", async () => {
  const legal = read("src", "pages", "LegalNotice.jsx");
  assert.match(legal, /<strong>\{t\.url\}<\/strong><br \/>https:\/\/coffee\.ryuge\.biz<\/p>/);
  assert.doesNotMatch(legal, /https:\/\/(www\.)?ryuge\.biz/);
  const server = read("server", "index.js");
  assert.match(server, /<a href="https:\/\/coffee\.ryuge\.biz"[^>]*>coffee\.ryuge\.biz<\/a>/);
  assert.doesNotMatch(server, /href="https:\/\/(www\.)?ryuge\.biz/);
  const { configFrom: checkout } = require("./coffee-subscription-checkout.js");
  const { configFrom: staff } = require("./shop-staff-auth.js");
  assert.equal(checkout({}).siteUrl, "https://coffee.ryuge.biz");
  // Admin sign-in links: coffee.ryuge.biz (the admin page's own address), even when SITE_URL is set to another host.
  assert.equal(staff({}).adminUrl, "https://coffee.ryuge.biz");
  assert.equal(staff({ SITE_URL: "https://ryuge.biz" }).adminUrl, "https://coffee.ryuge.biz");
  assert.equal(checkout({ SITE_URL: "https://example.test/" }).siteUrl, "https://example.test");
});
