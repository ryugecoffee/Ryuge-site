// ryuge.biz and coffee.ryuge.biz serve the same shop (docs/domains.md). These checks keep both working and keep
// search engines pointed at ryuge.biz until the move is decided.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8");
const load = () => import(path.join(root, "src", "lib", "canonical.js"));

test("canonical URL: always ryuge.biz, no query, fragment or trailing slash", async () => {
  const { canonicalUrl, CANONICAL_ORIGIN } = await load();
  assert.equal(CANONICAL_ORIGIN, "https://ryuge.biz");
  assert.equal(canonicalUrl("/"), "https://ryuge.biz/");
  assert.equal(canonicalUrl(""), "https://ryuge.biz/");
  assert.equal(canonicalUrl("/products"), "https://ryuge.biz/products");
  assert.equal(canonicalUrl("/products/"), "https://ryuge.biz/products");
  assert.equal(canonicalUrl("/products?utm_source=bean_bag#oriori"), "https://ryuge.biz/products");
  assert.equal(canonicalUrl("//evil.example/x"), "https://ryuge.biz/evil.example/x");
});

test("GA4 reports on every shop host (ryuge.biz, www, coffee) and on no preview", async () => {
  const { SHOP_HOSTS } = await load();
  const source = read("index.html").match(/if \((\/.*\/)\.test\(location\.hostname\)\)/);
  assert.ok(source, "the GA4 host check is in index.html");
  const re = new RegExp(source[1].slice(1, -1));
  for (const host of SHOP_HOSTS) assert.ok(re.test(host), host);
  for (const host of ["ryuge-site-git-x-ryugecoffees-projects.vercel.app", "localhost", "ryuge.biz.evil.example", "notryuge.biz"])
    assert.ok(!re.test(host), host);
});

test("payments, webhooks and customer links do not depend on the host the shop was opened on", () => {
  // The browser talks to the one payment server whatever the host; its CORS allows any origin (no cookies are used).
  assert.match(read("src", "lib", "paymentEnv.js"), /"https:\/\/ryuge-site\.onrender\.com"/);
  assert.match(read("server", "index.js"), /app\.use\(cors\(\)\);/);
  // Stripe Checkout (定期便) returns, and mails link, to the one configured SITE_URL (ryuge.biz), not the request's host.
  for (const file of ["coffee-subscription-checkout.js", "shop-staff-auth.js"]) {
    const s = read("server", file);
    assert.match(s, /siteUrl: String\(env\.SITE_URL \|\| "https:\/\/ryuge\.biz"\)/, file);
    assert.doesNotMatch(s, /req\.headers\.(origin|host)|req\.get\("host"\)/, file);
  }
  // The sitemap and robots.txt name ryuge.biz only.
  assert.doesNotMatch(read("public", "sitemap.xml"), /coffee\.ryuge\.biz/);
  assert.match(read("public", "robots.txt"), /Sitemap: https:\/\/ryuge\.biz\/sitemap\.xml/);
  // The QR redirects are paths, so they work on both hosts.
  const vercel = JSON.parse(read("vercel.json"));
  for (const r of vercel.redirects) assert.ok(r.destination.startsWith("/"), r.source);
});

test("every page sets its canonical and og:url from canonical.js", () => {
  const seo = read("src", "lib", "seo.js");
  assert.match(seo, /import \{ CANONICAL_ORIGIN, canonicalUrl \} from "\.\/canonical\.js";/);
  assert.ok(seo.indexOf("setCanonical(pathname);") < seo.indexOf("if (!meta) return;"));
  assert.match(read("index.html"), /<link rel="canonical" href="https:\/\/ryuge\.biz\/" \/>/);
});
