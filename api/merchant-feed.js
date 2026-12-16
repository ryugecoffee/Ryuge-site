// Google Merchant Center product feed: https://coffee.ryuge.biz/merchant-feed.xml (vercel.json rewrites it here).
// Built on each request (cached by Vercel for 15 minutes) from the store's own data and the payment server's current answer
// (src/lib/merchantFeed.js). Read only: it asks the payment server the same question as the store page
// (GET /inventory/availability), and never writes anything, so payments, stock and orders are not affected.
// When the answer is missing or incomplete, every product is out_of_stock (never "in stock" from a guess).
import { buildFeed } from "../src/lib/merchantFeed.js";
import { INVENTORY_MANAGED_SKUS } from "../src/lib/saleState.js";
import { classifyAvailability } from "../src/lib/paymentEnv.js";
import catalogModule from "../server/catalog.js";
import shippingModule from "../server/domestic-shipping.js";

const PAYMENT_API_BASE = process.env.VERCEL_ENV === "production" ? "https://ryuge-site.onrender.com" : "https://ryuge-inventory-sandbox.onrender.com";
const { CATALOG } = catalogModule;
const { PREFECTURES, domesticShipping } = shippingModule;

// One item bought on its own, delivered to that prefecture: the fee checkout charges (server/quote.js uses the same function).
const feeFor = (item, prefecture) => domesticShipping([{ quantity: 1, flatMail: CATALOG[item.id]?.flatMail === true }], prefecture).shipping;

export async function readAvailability(fetchImpl = fetch, { attempts = 2, timeoutMs = 20000 } = {}) {
  const ids = [...INVENTORY_MANAGED_SKUS];
  let status = 0;
  let body = null;
  // Render's free plan may be waking up: a longer wait than the store page's, asked twice, then fail closed.
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    status = 0;
    body = null;
    try {
      const res = await fetchImpl(`${PAYMENT_API_BASE}/inventory/availability?ids=${encodeURIComponent(ids.join(","))}`, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
      status = res.status;
      body = await res.json().catch(() => null);
    } catch {
      status = 0;
    }
    if (status === 200 && body) break;
  }
  // Never fail open here: a feed is not checked by the server at checkout time.
  return { result: classifyAvailability(status, body, ids, { failOpen: false }), body };
}

// The server answered (its 非公開 and prices are known): a feed can be built, its stock fail-closed if incomplete.
// No answer at all: no feed (503), so Merchant Center keeps what it last fetched instead of getting products the shop
// hid or prices it changed.
export const canBuild = (body) => Boolean(body && typeof body === "object" && body.productSettings && typeof body.productSettings === "object");

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return res.status(405).end();
  }
  const { result, body } = await readAvailability();
  if (!canBuild(body)) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Retry-After", "300");
    return res.status(503).send("STOCK_UNAVAILABLE");
  }
  let xml;
  try {
    xml = buildFeed({ result, body, catalog: CATALOG, prefectures: PREFECTURES, feeFor });
  } catch (error) {
    console.error("Merchant feed failed:", String(error?.message || "").slice(0, 120));
    return res.status(500).setHeader("Cache-Control", "no-store").send("FEED_FAILED");
  }
  res.setHeader("Content-Type", "application/xml; charset=utf-8");
  // A complete answer is kept 15 minutes; an incomplete one (everything out of stock) only 1 minute.
  res.setHeader("Cache-Control", result.kind === "enabled" ? "public, s-maxage=900, stale-while-revalidate=300" : "public, s-maxage=60");
  res.setHeader("X-Feed-Stock", result.kind === "enabled" ? "live" : "unknown-all-out-of-stock");
  return res.status(200).send(req.method === "HEAD" ? "" : xml);
}
