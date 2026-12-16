// Build-time HTML for the store page and each product page (2026-12-16), in Japanese, English and Spanish.
// The shop is a single-page app: without this, every address returns the same HTML and search engines and link previews
// see one title for every product. After `vite build`, this writes one HTML file per address into dist/, from the built
// dist/index.html, with the page's own title, description, canonical, hreflang alternates, Open Graph tags and
// structured data, and the product's information as plain HTML (replaced by the app as soon as it starts):
//   dist/index.html                  /            (the store page, Japanese)
//   dist/en/index.html, es/…         /en, /es
//   dist/products/<id>/index.html    /products/<id>, and the same under en/ and es/
//   dist/app.html                    every other address (vercel.json rewrites to it): the built page, untouched
// Run by the Vite plugin in vite.config.js. Stock and the CEO's prices are not known at build time: offers are given as
// the store shows them before the payment server answers (never "in stock" for stock-counted products); the app
// updates the structured data once it has the answer (src/lib/seo.js).
import fs from "node:fs";
import path from "node:path";
import { LANGS, homePath, productPath, productUrlId, listedProducts } from "../src/lib/productRoutes.js";
import { storeHead, productName, sectionOf, SECTION_TEXT, HOME_TEXT, OG_LOCALE } from "../src/lib/productSeo.js";
import { PRODUCT_SECTIONS, loc } from "../src/productData.js";

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// JSON inside <script>: never closes the tag.
const jsonForScript = (data) => JSON.stringify(data).replace(/</g, "\\u003c");

const DETAIL_FIELDS = ["origin", "producer", "ingredients", "altitude", "variety", "process", "drying", "grade", "harvest", "arrival"];
const BACK_TEXT = { ja: "商品一覧へ", en: "All products", es: "Todos los productos" };
const TAX_TEXT = { ja: "税込", en: "tax incl.", es: "IVA incl." };

function replaceOnce(html, re, replacement, what) {
  if (!re.test(html)) throw new Error(`prerender: ${what} not found in dist/index.html`);
  return html.replace(re, replacement);
}

function setHead(template, head) {
  let html = template;
  html = replaceOnce(html, /<html lang="[^"]*">/, `<html lang="${head.lang}">`, "<html lang>");
  html = replaceOnce(html, /<title>[\s\S]*?<\/title>/, `<title>${esc(head.title)}</title>`, "<title>");
  html = replaceOnce(html, /(<meta\s+name="description"\s+content=")[^"]*(")/, `$1${esc(head.description)}$2`, "meta description");
  html = replaceOnce(html, /(<link rel="canonical" href=")[^"]*(")/, `$1${esc(head.canonical)}$2`, "canonical");
  const props = {
    'property="og:title"': head.title, 'property="og:description"': head.description, 'property="og:url"': head.canonical,
    'property="og:image"': head.image, 'property="og:type"': head.ogType, 'property="og:locale"': OG_LOCALE[head.lang],
    'name="twitter:title"': head.title, 'name="twitter:description"': head.description, 'name="twitter:image"': head.image,
  };
  for (const [attr, value] of Object.entries(props)) {
    const re = new RegExp(`(<meta\\s+${attr}\\s+content=")[^"]*(")`);
    html = replaceOnce(html, re, `$1${esc(value)}$2`, attr);
  }
  // The other languages' locales (the page's own is og:locale).
  html = html.replace(/\s*<meta property="og:locale:alternate" content="[^"]*" \/>/g, "");
  const others = LANGS.filter((l) => l !== head.lang).map((l) => `<meta property="og:locale:alternate" content="${OG_LOCALE[l]}" />`);
  html = replaceOnce(html, /(<meta property="og:locale" content="[^"]*" \/>)/, `$1\n    ${others.join("\n    ")}`, "og:locale");
  const extra = [
    ...head.alternates.map((a) => `<link rel="alternate" hreflang="${a.hreflang}" href="${esc(a.href)}" data-ryuge-alternate />`),
    head.noindex ? '<meta name="robots" content="noindex" data-ryuge-robots />' : "",
    `<script type="application/ld+json" id="ryuge-products-jsonld">${jsonForScript(head.jsonLd)}</script>`,
  ].filter(Boolean).join("\n    ");
  return replaceOnce(html, /<\/head>/, `    ${extra}\n  </head>`, "</head>");
}

function setBody(html, body) {
  return replaceOnce(html, /<div id="root"><\/div>/, `<div id="root">${body}</div>`, '<div id="root">');
}

function productBody(item, lang) {
  const s = SECTION_TEXT[lang] || SECTION_TEXT.ja;
  const labels = (PRODUCT_SECTIONS[lang] || PRODUCT_SECTIONS.ja).specLabels;
  const name = productName(item, lang);
  const section = sectionOf(item);
  const home = homePath(lang);
  const priceText = item.price ? (lang === "ja" ? `${item.price}（${TAX_TEXT.ja}）` : `${item.price} (${TAX_TEXT[lang]})`) : "";
  const meta = [loc(item.weight, lang), priceText, loc(item.roast, lang)].filter(Boolean).map(esc).join(" · ");
  const notes = item.flavorNotes?.[lang]?.length ? `<ul>${item.flavorNotes[lang].map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : "";
  const specs = DETAIL_FIELDS.map((f) => loc(item[f], lang) && `<dt>${esc(labels[f] || f)}</dt><dd>${esc(loc(item[f], lang))}</dd>`).filter(Boolean).join("");
  const text = loc(item.description, lang) || loc(item.summary, lang);
  return `<div class="prerender"><div class="prerender-inner">`
    + `<nav class="prerender-crumbs" aria-label="breadcrumb"><a href="${home}">${esc(s.home)}</a> / <a href="${home}#${section.anchor}">${esc(s[section.key])}</a> / ${esc(name)}</nav>`
    + `<article class="prerender-product">`
    + (item.image ? `<img src="${esc(item.image)}" alt="${esc(name)}" width="800" height="800" />` : "")
    + `<div><h1>${esc(name)}</h1>`
    + (meta ? `<p>${meta}</p>` : "")
    + (text ? `<p>${esc(text)}</p>` : "")
    + notes
    + (specs ? `<dl>${specs}</dl>` : "")
    + (loc(item.notice, lang) ? `<p>${esc(loc(item.notice, lang))}</p>` : "")
    + `<p><a href="${home}">${esc(BACK_TEXT[lang])}</a></p>`
    + `</div></article></div></div>`;
}

function homeBody(lang) {
  const s = SECTION_TEXT[lang] || SECTION_TEXT.ja;
  const h = HOME_TEXT[lang] || HOME_TEXT.ja;
  const groups = new Map();
  for (const item of listedProducts()) {
    const key = sectionOf(item).key;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const lists = [...groups].map(([key, items]) => `<h2>${esc(s[key])}</h2><ul class="prerender-list">`
    + items.map((item) => `<li><a href="${productPath(productUrlId(item), lang)}">${esc(productName(item, lang))}</a>${item.price ? ` <span>${esc(item.price)}</span>` : ""}</li>`).join("")
    + `</ul>`).join("");
  return `<div class="prerender"><div class="prerender-inner"><h1>${esc(h.heading)}</h1><p>${esc(h.subheading)}</p>${lists}</div></div>`;
}

function write(dist, urlPath, html) {
  const dir = path.join(dist, ...urlPath.split("/").filter(Boolean));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), html);
}

export function prerender(dist) {
  const indexFile = path.join(dist, "index.html");
  const template = fs.readFileSync(indexFile, "utf8");
  // Every address that is not a page of its own (shipping, checkout, admin…): the built page as it was.
  fs.writeFileSync(path.join(dist, "app.html"), template);
  const written = [];
  for (const lang of LANGS) {
    const html = setBody(setHead(template, storeHead({ lang })), homeBody(lang));
    write(dist, homePath(lang), html);
    written.push(homePath(lang));
  }
  // /products (old links and the QR codes): the store page, canonical /.
  write(dist, "/products", fs.readFileSync(indexFile, "utf8"));
  for (const item of listedProducts()) {
    for (const lang of LANGS) {
      const p = productPath(productUrlId(item), lang);
      write(dist, p, setBody(setHead(template, storeHead({ lang, item })), productBody(item, lang)));
      written.push(p);
    }
  }
  return written;
}
