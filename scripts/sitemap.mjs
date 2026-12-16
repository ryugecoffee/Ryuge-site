// The sitemap (public/sitemap.xml): the store page and every product page in Japanese, English and Spanish, with their
// language alternates, then the shop's other pages. Built from src/productData.js; a test (server/product-pages.test.js)
// checks that the committed file is up to date. To refresh it after a product change: node scripts/sitemap.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LANGS, homePath, productPath, productUrlId, listedProducts } from "../src/lib/productRoutes.js";
import { absoluteUrl, alternatesOf } from "../src/lib/productSeo.js";

const OTHER_PAGES = [
  ["/shipping", "monthly", "0.5"],
  ["/access", "monthly", "0.5"],
  ["/legal", "yearly", "0.2"],
  ["/privacy", "yearly", "0.2"],
  ["/terms", "yearly", "0.2"],
  ["/refund", "yearly", "0.2"],
];

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function entry(loc, changefreq, priority, alternates = []) {
  const alt = alternates.map((a) => `\n    <xhtml:link rel="alternate" hreflang="${a.hreflang}" href="${esc(a.href)}" />`).join("");
  return `  <url>\n    <loc>${esc(loc)}</loc>${alt}\n    <changefreq>${changefreq}</changefreq>\n    <priority>${priority}</priority>\n  </url>`;
}

export function buildSitemap() {
  const urls = [];
  for (const lang of LANGS) urls.push(entry(absoluteUrl(homePath(lang)), "weekly", lang === "ja" ? "1.0" : "0.9", alternatesOf(homePath)));
  for (const item of listedProducts()) {
    const id = productUrlId(item);
    for (const lang of LANGS) urls.push(entry(absoluteUrl(productPath(id, lang)), "weekly", "0.8", alternatesOf((l) => productPath(id, l))));
  }
  for (const [p, freq, prio] of OTHER_PAGES) urls.push(entry(absoluteUrl(p), freq, prio));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join("\n")}\n</urlset>\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public", "sitemap.xml");
  fs.writeFileSync(out, buildSitemap());
  console.log("wrote", out);
}
