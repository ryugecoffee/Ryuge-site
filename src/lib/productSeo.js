// What search engines and link previews read for the store page and each product page, in Japanese, English and
// Spanish (2026-12-16): title, description, canonical and language alternates, and the structured data (schema.org).
// Pure module: the browser (src/lib/seo.js) and the build-time prerender (scripts/prerender.mjs) use the same words,
// so the HTML a crawler fetches and the page a visitor sees say the same thing.
import { PRODUCT_DATA, loc } from "../productData.js";
import { CANONICAL_ORIGIN } from "./canonical.js";
import { LANGS, homePath, productPath, productUrlId, listedProducts } from "./productRoutes.js";
import { stockStatusOf } from "./saleState.js";

export const BRAND = { ja: "龍華珈琲 Ryuge Coffee", en: "Ryuge Coffee Kamakura", es: "Ryuge Coffee, Kamakura (Japón)" };

export const HOME_TEXT = {
  ja: {
    title: "鎌倉、円応寺の自家焙煎珈琲 | 龍華珈琲 Ryuge Coffee",
    heading: "鎌倉、円応寺の自家焙煎珈琲",
    subheading: "スペシャルティコーヒー豆を、鎌倉から全国へ。",
    description: "スペシャルティコーヒー豆を、鎌倉から全国へ。鎌倉・円応寺の龍華珈琲が自家焙煎する閻魔シリーズのコーヒー豆、珈琲袋、木函の日本茶、珈琲の定期便をオンラインでお届けします。",
  },
  en: {
    title: "Home-Roasted Coffee from Ennoji Temple, Kamakura | Ryuge Coffee",
    heading: "Home-roasted coffee from Ennoji Temple, Kamakura",
    subheading: "Specialty coffee beans, from Kamakura to all of Japan.",
    description: "Specialty coffee beans, from Kamakura to all of Japan. Ryuge Coffee roasts its ENMA single-origin beans at Ennoji Temple in Kamakura, with drip bags, Japanese tea in wooden boxes and a coffee subscription.",
  },
  es: {
    title: "Café de tueste propio del templo Ennoji, Kamakura | Ryuge Coffee",
    heading: "Café de tueste propio del templo Ennoji, Kamakura",
    subheading: "Café de especialidad, desde Kamakura a todo Japón.",
    description: "Café de especialidad, desde Kamakura a todo Japón. Ryuge Coffee tuesta sus cafés ENMA de origen en el templo Ennoji de Kamakura; también bolsitas de café, té japonés en caja de madera y una suscripción de café.",
  },
};

// The store's sections, for the header menu and the breadcrumbs.
export const SECTION_TEXT = {
  ja: { coffee: "珈琲豆", tea: "日本茶", subscription: "定期便", shop: "店舗案内", wholesale: "卸売", oriori: "折々", home: "龍華珈琲" },
  en: { coffee: "Coffee", tea: "Japanese Tea", subscription: "Subscription", shop: "Our Shop", wholesale: "Wholesale", oriori: "Oriori", home: "Ryuge Coffee" },
  es: { coffee: "Café", tea: "Té japonés", subscription: "Suscripción", shop: "La tienda", wholesale: "Mayoristas", oriori: "Oriori", home: "Ryuge Coffee" },
};

const PRICE_TEXT = {
  ja: (price) => `${price}（税込）`,
  en: (price) => `${price} (tax incl.)`,
  es: (price) => `${price} (IVA incl.)`,
};
const FROM_TEXT = {
  ja: "鎌倉・円応寺の龍華珈琲から全国へお届けします。",
  en: "Shipped from Ryuge Coffee at Ennoji Temple, Kamakura.",
  es: "Enviado desde Ryuge Coffee, templo Ennoji, Kamakura.",
};
const LABELS = {
  ja: { origin: "産地", process: "精製", roast: "焙煎" },
  en: { origin: "Origin", process: "Process", roast: "Roast" },
  es: { origin: "Origen", process: "Proceso", roast: "Tueste" },
};

// One line (modal titles have line breaks); the names keep their own spacing (the full-width space after 閻魔).
const one = (text) => String(text || "").replace(/\s*\n\s*/g, " ").trim();

export function productName(item, lang) {
  return one(loc(item.title, lang));
}

// Where a product sits in the store: its section anchor and name.
export function sectionOf(item) {
  if (item.category === "woodbox" || item.category === "tea-bag") return { anchor: "woodbox", key: "tea" };
  if (item.category === "beans" || item.id === "enma-coffee-bag") return { anchor: "enma", key: "coffee" };
  if (item.category === "subscription") return { anchor: "subscription", key: "subscription" };
  return { anchor: "oriori", key: "oriori" };
}

export function productTitle(item, lang) {
  const name = productName(item, lang);
  // Beans: the roast and the size, as people search for them ("浅煎り 100g").
  // Other products: their size, when it is a plain one ("8個入り", "30g").
  const weight = loc(item.weight, lang);
  const detail = item.category === "beans" ? [loc(item.roast, lang), weight].filter(Boolean).join(lang === "ja" ? "・" : ", ")
    : weight && !/[()（）]/.test(weight) ? weight : "";
  // A name that already ends in brackets (…（ペルー）) takes the detail after a space, not a second pair of brackets.
  const withDetail = !detail ? name : /[)）]$/.test(name) ? `${name} ${detail}` : lang === "ja" ? `${name}（${detail}）` : `${name} (${detail})`;
  return `${withDetail} | ${BRAND[lang] || BRAND.ja}`;
}

export function productDescription(item, lang) {
  const l = LABELS[lang] || LABELS.ja;
  const sep = lang === "ja" ? "。" : ". ";
  const parts = [one(loc(item.description, lang) || loc(item.summary, lang))];
  const facts = [
    loc(item.origin, lang) && `${l.origin}${lang === "ja" ? "：" : ": "}${loc(item.origin, lang)}`,
    loc(item.process, lang) && `${l.process}${lang === "ja" ? "：" : ": "}${loc(item.process, lang)}`,
    loc(item.roast, lang) && `${l.roast}${lang === "ja" ? "：" : ": "}${loc(item.roast, lang)}`,
  ].filter(Boolean);
  if (facts.length) parts.push(facts.join(lang === "ja" ? "／" : " · ") + (lang === "ja" ? "。" : "."));
  if (item.price) parts.push([loc(item.weight, lang), (PRICE_TEXT[lang] || PRICE_TEXT.ja)(item.price)].filter(Boolean).join(" ") + (lang === "ja" ? "。" : "."));
  parts.push(FROM_TEXT[lang] || FROM_TEXT.ja);
  return parts.filter(Boolean).map((p) => (/[。.!?]$/.test(p) ? p : p + sep.trim())).join(lang === "ja" ? "" : " ");
}

export const absoluteUrl = (path) => CANONICAL_ORIGIN + (path === "/" ? "/" : path);

// hreflang alternates of a store path in every language, and x-default (the Japanese page).
export function alternatesOf(pathFor) {
  return [
    ...LANGS.map((lang) => ({ hreflang: lang, href: absoluteUrl(pathFor(lang)) })),
    { hreflang: "x-default", href: absoluteUrl(pathFor("ja")) },
  ];
}

// ── structured data ──────────────────────────────────────────────

const AVAILABILITY = {
  available: "https://schema.org/InStock", unmanaged: "https://schema.org/InStock",
  soldOut: "https://schema.org/OutOfStock", comingSoon: "https://schema.org/OutOfStock",
  // 在庫確認中: the store does not sell it at that moment, so it is never announced as in stock.
  checking: "https://schema.org/OutOfStock",
};
// Before the payment server has answered (and in the prerendered HTML), stock-counted products are 在庫確認中.
export const BEFORE_ANSWER = (p) => stockStatusOf(p, { mode: "checking" });
export const availabilityOf = (p, stateOf = BEFORE_ANSWER) => AVAILABILITY[stateOf(p)] || "https://schema.org/OutOfStock";

// A product with a price is a schema.org Product with an Offer; the subscription and the apps are not.
export const isSoldProduct = (item) => Number.isFinite(item?.priceNumber) && item.category !== "subscription";

export function productJsonLd(item, lang, stateOf = BEFORE_ANSWER) {
  const url = absoluteUrl(productPath(productUrlId(item), lang));
  const graph = [];
  if (isSoldProduct(item)) {
    const additionalProperty = ["origin", "process", "roast"]
      .map((field) => loc(item[field], lang) && { "@type": "PropertyValue", name: (LABELS[lang] || LABELS.ja)[field] || field, value: loc(item[field], lang) })
      .filter(Boolean);
    graph.push({
      "@type": "Product",
      "@id": url + "#product",
      name: productName(item, lang),
      description: one(loc(item.summary, lang)) || undefined,
      image: item.image ? [CANONICAL_ORIGIN + item.image] : undefined,
      sku: item.id,
      url,
      category: (SECTION_TEXT[lang] || SECTION_TEXT.ja)[sectionOf(item).key],
      brand: { "@type": "Brand", name: "Ryuge Coffee 龍華珈琲" },
      additionalProperty: additionalProperty.length ? additionalProperty : undefined,
      offers: {
        "@type": "Offer",
        url,
        price: item.priceNumber,
        priceCurrency: "JPY",
        availability: availabilityOf(item, stateOf),
        itemCondition: "https://schema.org/NewCondition",
        seller: { "@type": "Organization", name: "株式会社龍華 (Ryuge Coffee)" },
        shippingDetails: {
          "@type": "OfferShippingDetails",
          shippingDestination: { "@type": "DefinedRegion", addressCountry: "JP" },
          shippingRate: { "@type": "MonetaryAmount", value: 250, currency: "JPY" },
        },
      },
    });
  }
  const s = SECTION_TEXT[lang] || SECTION_TEXT.ja;
  graph.push({
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: s.home, item: absoluteUrl(homePath(lang)) },
      { "@type": "ListItem", position: 2, name: s[sectionOf(item).key], item: absoluteUrl(homePath(lang)) + `#${sectionOf(item).anchor}` },
      { "@type": "ListItem", position: 3, name: productName(item, lang), item: url },
    ],
  });
  return { "@context": "https://schema.org", "@graph": graph };
}

// The store page: every listed product, each linking to its own page.
export function storeJsonLd(lang, stateOf = BEFORE_ANSWER, data = PRODUCT_DATA) {
  const products = listedProducts(data).filter(isSoldProduct);
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    itemListElement: products.map((p, i) => ({
      "@type": "ListItem",
      position: i + 1,
      url: absoluteUrl(productPath(productUrlId(p), lang)),
      item: {
        "@type": "Product",
        name: productName(p, lang),
        description: one(loc(p.summary, lang)) || undefined,
        image: p.image ? CANONICAL_ORIGIN + p.image : undefined,
        sku: p.id,
        url: absoluteUrl(productPath(productUrlId(p), lang)),
        brand: { "@type": "Brand", name: "Ryuge Coffee 龍華珈琲" },
        offers: {
          "@type": "Offer",
          price: p.priceNumber,
          priceCurrency: "JPY",
          availability: availabilityOf(p, stateOf),
          url: absoluteUrl(productPath(productUrlId(p), lang)),
        },
      },
    })),
  };
}

// Head of a store path: { title, description, canonical, alternates, image, lang, jsonLd, noindex }.
// item: the product shown (resolveProduct), or null for the store page; slug given but no item: an unknown product.
export function storeHead({ lang, item = null, slug = null, stateOf, data }) {
  const home = HOME_TEXT[lang] || HOME_TEXT.ja;
  if (item) {
    return {
      lang,
      title: productTitle(item, lang),
      description: productDescription(item, lang),
      canonical: absoluteUrl(productPath(productUrlId(item), lang)),
      alternates: alternatesOf((l) => productPath(productUrlId(item), l)),
      image: CANONICAL_ORIGIN + (item.image || "/images/hero.jpg"),
      ogType: isSoldProduct(item) ? "product" : "website",
      jsonLd: productJsonLd(item, lang, stateOf),
      noindex: false,
    };
  }
  return {
    lang,
    title: home.title,
    description: home.description,
    canonical: absoluteUrl(homePath(lang)),
    alternates: alternatesOf(homePath),
    image: CANONICAL_ORIGIN + "/images/hero.jpg",
    ogType: "website",
    jsonLd: storeJsonLd(lang, stateOf, data),
    noindex: Boolean(slug),
  };
}

export const OG_LOCALE = { ja: "ja_JP", en: "en_US", es: "es_ES" };
