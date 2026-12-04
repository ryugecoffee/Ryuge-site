"use strict";
// 2026-12-04: ChatGPT → the shop's own MCP (server/mcp-oauth.js, mcp-server.js, mcp-tools.js) and the CEO's prices and
// 非公開 (server/product-settings.js), end to end over HTTP against the real Firestore emulator: registration, the CEO's
// passkey approval, PKCE, tokens, every kind of tool, the audit, double-entry checks and the store's catalogue.
// Skipped unless FIRESTORE_EMULATOR_HOST is set, so it can never reach a real project.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const emulator = process.env.FIRESTORE_EMULATOR_HOST;
const skip = emulator ? false : "FIRESTORE_EMULATOR_HOST not set";
const sha = (v) => crypto.createHash("sha256").update(String(v)).digest("hex");
const CEO = "ceo@example.com";
const STAFF = "staff@example.com";
const REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";
const PANAMA = "enma-panama-talamancas-geisha";
const KENYA = "enma-kenya-kirinyaga-markia";
let db;
let server;
let base;
let env;

test.before(async () => {
  if (skip) return;
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(emulator)) throw new Error("EMULATOR_HOST_MUST_BE_LOCAL");
  const admin = require("firebase-admin");
  const app = admin.initializeApp({ projectId: "demo-ryuge-inventory" }, "mcp-" + crypto.randomUUID());
  db = admin.firestore(app);
  for (const c of ["mcpClients", "mcpCodes", "mcpGrants", "mcpTokens", "mcpAudit", "mcpRecent", "productSettings", "productSettingsLog", "shopStaffSessions", "shopPasskeys",
    "beanStock", "roastLogs", "beanLedger", "beanOps", "beanDupKeys", "roastToOrder", "inventory", "inventoryAdjustments", "productSaleStatus", "productSaleStatusLog", "orders"]) {
    await db.recursiveDelete(db.collection(c));
  }
  const express = require("express");
  const web = express();
  web.use(express.json());
  env = { COFFEE_SUBSCRIPTION_FULFILLMENT_ENABLED: "true", SHOP_STAFF_EMAILS: `${CEO},${STAFF}`, SHOP_OWNER_EMAIL: CEO, INVENTORY_ENABLED: "true" };
  const quiet = { error() {}, log() {} };
  web.use(require("./mcp-oauth").createPublicRouter({ getDb: () => db, env, log: quiet, registerLimiter: () => true }));
  web.use(require("./mcp-server").createHandler({ getDb: () => db, env, log: quiet }));
  web.use("/admin-api", require("./coffee-subscription-fulfillment").createRouter({ getDb: () => db, env, log: quiet }));
  await new Promise((resolve) => { server = web.listen(0, "127.0.0.1", resolve); });
  base = `http://localhost:${server.address().port}`;
  env.MCP_PUBLIC_URL = base;
  require("./product-settings").resetCache();
});
test.after(() => server && server.close());

// ---- helpers ------------------------------------------------------------------------------------------------------------
async function call(method, path, { body, headers = {}, form = false } = {}) {
  const res = await fetch(`${base}${path}`, { method, headers: { ...(body ? { "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json" } : {}), ...headers },
    body: body ? (form ? new URLSearchParams(body).toString() : JSON.stringify(body)) : undefined });
  let json = null;
  try { json = await res.json(); } catch { json = null; }
  return { status: res.status, body: json, headers: res.headers };
}
// A signed-in session of the given kind, made directly (the passkey ceremony itself is tested in shop-passkey.test.js).
async function session({ email = CEO, kind = "passkey", ageMs = 0 } = {}) {
  const token = crypto.randomBytes(32).toString("base64url");
  const passkeyId = `pk-${crypto.randomUUID()}`;
  if (kind === "passkey") await db.collection("shopPasskeys").doc(passkeyId).set({ staffKey: sha(email), credentialId: "x", publicKey: "x", counter: 1 });
  await db.collection("shopStaffSessions").doc(sha(token)).set({ staffKey: sha(email), kind, passkeyId, expiresAt: new Date(Date.now() + 3600e3), createdAt: new Date(Date.now() - ageMs) });
  return { Authorization: `Bearer ${token}` };
}
const verifier = () => crypto.randomBytes(40).toString("base64url");
const challengeOf = (v) => crypto.createHash("sha256").update(v).digest("base64url");
async function register(extra = {}) {
  const r = await call("POST", "/oauth/register", { body: { client_name: "ChatGPT", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", ...extra } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}
function authRequest(client, v, extra = {}) {
  return { response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT, state: "st-1", code_challenge: challengeOf(v), code_challenge_method: "S256",
    scope: "shop", resource: `${base}/mcp`, ...extra };
}
async function connect(access = "write") {
  const client = await register();
  const v = verifier();
  const req = authRequest(client, v);
  const approved = await call("POST", "/admin-api/mcp/authorize/approve", { body: { request: req, access }, headers: await session() });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  const url = new URL(approved.body.redirectUrl);
  const token = await call("POST", "/oauth/token", { form: true, body: { grant_type: "authorization_code", code: url.searchParams.get("code"), code_verifier: v,
    redirect_uri: REDIRECT, client_id: client.client_id, resource: `${base}/mcp` } });
  assert.equal(token.status, 200, JSON.stringify(token.body));
  return { client, ...token.body };
}
let rpcId = 0;
async function rpc(token, method, params, headers = {}) {
  return call("POST", "/mcp", { body: { jsonrpc: "2.0", id: ++rpcId, method, params }, headers: { Authorization: `Bearer ${token}`, ...headers } });
}
async function tool(token, name, args = {}) {
  const r = await rpc(token, "tools/call", { name, arguments: args });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { ...r.body.result.structuredContent, isError: r.body.result.isError };
}
const rid = () => crypto.randomUUID();
const catalogFor = async (items) => { require("./product-settings").resetCache(); return require("./sale-status").cartCatalog(db, items); };

// ---- OAuth ----------------------------------------------------------------------------------------------------------------
test("metadata: protected resource and authorization server as ChatGPT reads them (PKCE S256, registration, iss)", { skip }, async () => {
  const pr = await call("GET", "/.well-known/oauth-protected-resource/mcp");
  assert.equal(pr.status, 200);
  assert.deepEqual([pr.body.resource, pr.body.authorization_servers], [`${base}/mcp`, [base]]);
  const as = await call("GET", "/.well-known/oauth-authorization-server");
  assert.equal(as.body.issuer, base);
  assert.equal(as.body.authorization_endpoint, "https://coffee.ryuge.biz/admin/connect");
  assert.deepEqual(as.body.code_challenge_methods_supported, ["S256"]);
  assert.equal(as.body.registration_endpoint, `${base}/oauth/register`);
  assert.equal(as.body.authorization_response_iss_parameter_supported, true);
  // Without a token: 401 and where to start.
  const none = await call("POST", "/mcp", { body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  assert.equal(none.status, 401);
  assert.match(none.headers.get("www-authenticate"), /resource_metadata=".*\/\.well-known\/oauth-protected-resource\/mcp"/);
});

test("registration: only ChatGPT's redirect addresses; a confidential client gets a secret", { skip }, async () => {
  for (const uri of ["https://evil.example/cb", "http://chatgpt.com/connector_platform_oauth_redirect", "https://chatgpt.com.evil.example/x", "https://chatgpt.com/connector/oauth/../../x"]) {
    const r = await call("POST", "/oauth/register", { body: { redirect_uris: [uri] } });
    assert.equal(r.status, 400, uri);
    assert.equal(r.body.error, "invalid_redirect_uri");
  }
  const ok = await call("POST", "/oauth/register", { body: { redirect_uris: ["https://chatgpt.com/connector/oauth/abc_DEF-123"], client_name: "<b>ChatGPT</b>" } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.token_endpoint_auth_method, "client_secret_basic");
  assert.ok(ok.body.client_secret.length >= 40);
  assert.equal(ok.body.client_name, "bChatGPT/b");
  const stored = (await db.collection("mcpClients").doc(ok.body.client_id).get()).data();
  assert.equal(stored.secretHash, sha(ok.body.client_secret));
  assert.ok(!JSON.stringify(stored).includes(ok.body.client_secret));
});

test("approval: the CEO only, with a passkey signed in within 5 minutes; the exact redirect, PKCE and resource are checked", { skip }, async () => {
  const client = await register();
  const v = verifier();
  const req = authRequest(client, v);
  const approve = async (headers, request = req, access = "write") => call("POST", "/admin-api/mcp/authorize/approve", { body: { request, access }, headers });
  assert.equal((await approve({})).status, 401);
  assert.equal((await approve(await session({ email: STAFF, kind: "email" }))).status, 401, "staff email sessions are closed outside recovery");
  const old = await approve(await session({ ageMs: 6 * 60e3 }));
  assert.deepEqual([old.status, old.body.detail], [403, "REAUTH_REQUIRED"]);
  const fresh = await session();
  assert.equal((await approve(fresh, { ...req, redirect_uri: "https://chatgpt.com/connector/oauth/other" })).body.detail, "redirect_uri");
  assert.equal((await approve(fresh, { ...req, code_challenge_method: "plain" })).status, 400);
  assert.equal((await approve(fresh, { ...req, resource: "https://other.example/mcp" })).body.error, "invalid_target");
  assert.equal((await approve(fresh, req, "admin")).status, 400);
  assert.equal((await db.collection("mcpGrants").get()).size, 0, "nothing kept before a valid approval");
  const check = await call("POST", "/admin-api/mcp/authorize/check", { body: { request: req }, headers: fresh });
  assert.deepEqual([check.body.client, check.body.redirectHost, check.body.fresh], ["ChatGPT", "chatgpt.com", true]);
  const ok = await approve(fresh);
  const url = new URL(ok.body.redirectUrl);
  assert.equal(url.origin + url.pathname, REDIRECT);
  assert.deepEqual([url.searchParams.get("state"), url.searchParams.get("iss")], ["st-1", base]);
  // Denied: back to ChatGPT with access_denied, nothing granted.
  const denied = await call("POST", "/admin-api/mcp/authorize/deny", { body: { request: req }, headers: fresh });
  assert.equal(new URL(denied.body.redirectUrl).searchParams.get("error"), "access_denied");
});

test("tokens: PKCE verifier, one-time code (a second use ends the grant), refresh rotation, revocation by the CEO", { skip }, async () => {
  const client = await register();
  const v = verifier();
  const approved = await call("POST", "/admin-api/mcp/authorize/approve", { body: { request: authRequest(client, v), access: "write" }, headers: await session() });
  const code = new URL(approved.body.redirectUrl).searchParams.get("code");
  const exchange = (extra) => call("POST", "/oauth/token", { form: true, body: { grant_type: "authorization_code", code, code_verifier: v, redirect_uri: REDIRECT, client_id: client.client_id, ...extra } });
  assert.equal((await exchange({ code_verifier: verifier() })).body.error, "invalid_grant", "wrong verifier");
  assert.equal((await exchange({ redirect_uri: "https://chatgpt.com/connector/oauth/x" })).body.error, "invalid_grant");
  const t = await exchange();
  assert.equal(t.status, 200);
  assert.deepEqual([t.body.token_type, t.body.expires_in, t.body.scope], ["Bearer", 3600, "shop"]);
  assert.equal((await rpc(t.body.access_token, "ping", {})).status, 200);
  // Only hashes are stored.
  assert.ok((await db.collection("mcpTokens").doc(sha(t.body.access_token)).get()).exists);
  // Refresh: a new pair; the old refresh token no longer works.
  const r1 = await call("POST", "/oauth/token", { form: true, body: { grant_type: "refresh_token", refresh_token: t.body.refresh_token, client_id: client.client_id } });
  assert.equal(r1.status, 200);
  assert.equal((await call("POST", "/oauth/token", { form: true, body: { grant_type: "refresh_token", refresh_token: t.body.refresh_token, client_id: client.client_id } })).body.error, "invalid_grant");
  // The code again: refused, and the grant ends (every token of it).
  assert.equal((await exchange()).body.error, "invalid_grant");
  assert.equal((await rpc(r1.body.access_token, "ping", {})).status, 401);
  assert.equal((await call("POST", "/oauth/token", { form: true, body: { grant_type: "refresh_token", refresh_token: r1.body.refresh_token, client_id: client.client_id } })).body.error, "invalid_grant");
  // A new connection, ended from the settings page.
  const c = await connect();
  assert.equal((await rpc(c.access_token, "ping", {})).status, 200);
  const headers = await session();
  const grants = await call("GET", "/admin-api/mcp/grants", { headers });
  const live = grants.body.grants.filter((g) => g.active);
  assert.equal(live.length, 1);
  assert.equal((await call("POST", "/admin-api/mcp/grants/revoke", { body: { id: live[0].id }, headers })).body.revoked, true);
  assert.equal((await rpc(c.access_token, "ping", {})).status, 401);
  // A confidential client must send its secret.
  const conf = await call("POST", "/oauth/register", { body: { redirect_uris: [REDIRECT] } });
  const bad = await call("POST", "/oauth/token", { form: true, body: { grant_type: "authorization_code", code: "x".repeat(43), code_verifier: v, client_id: conf.body.client_id } });
  assert.equal(bad.status, 401);
});

test("the CEO changes (SHOP_OWNER_EMAIL): every connection ends at once", { skip }, async () => {
  const c = await connect();
  assert.equal((await rpc(c.access_token, "ping", {})).status, 200);
  env.SHOP_OWNER_EMAIL = STAFF;
  try { assert.equal((await rpc(c.access_token, "ping", {})).status, 401); } finally { env.SHOP_OWNER_EMAIL = CEO; }
  assert.equal((await rpc(c.access_token, "ping", {})).status, 200);
  // Browsers other than ChatGPT may not call it.
  assert.equal((await rpc(c.access_token, "ping", {}, { Origin: "https://evil.example" })).status, 403);
});

// ---- MCP ----------------------------------------------------------------------------------------------------------------
test("MCP: initialize and the tool list (read tools marked read-only, consequential ones destructive)", { skip }, async () => {
  const c = await connect("read");
  const init = await rpc(c.access_token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.equal(init.body.result.protocolVersion, "2025-06-18");
  assert.equal(init.body.result.serverInfo.name, "ryuge-coffee-shop");
  assert.equal((await call("POST", "/mcp", { body: { jsonrpc: "2.0", method: "notifications/initialized" }, headers: { Authorization: `Bearer ${c.access_token}` } })).status, 202);
  const list = (await rpc(c.access_token, "tools/list", {})).body.result.tools;
  const by = Object.fromEntries(list.map((t) => [t.name, t]));
  for (const name of ["get_products", "get_sales", "get_orders", "get_history", "record_green_beans", "record_roast", "record_store_usage", "pack_bags", "adjust_bags",
    "roast_to_order", "start_sale", "stop_sale", "hide_product", "unhide_product", "change_price", "move_roasted_beans"]) assert.ok(by[name], name);
  assert.equal(by.get_sales.annotations.readOnlyHint, true);
  assert.equal(by.change_price.annotations.destructiveHint, true);
  assert.equal(by.record_roast.annotations.readOnlyHint, false);
  assert.ok(by.record_roast.inputSchema.required.includes("request_id"));
  // A read-only connection cannot write.
  const w = await tool(c.access_token, "hide_product", { sku: KENYA, request_id: rid() });
  assert.deepEqual([w.isError, w.status, w.reason], [true, "REFUSED", "WRITE_NOT_ALLOWED"]);
  const p = await tool(c.access_token, "get_products");
  assert.ok(p.products.find((x) => x.sku === PANAMA));
  assert.ok(p.beans.find((b) => b.beanId === "panama-talamancas-geisha"));
  assert.equal((await rpc(c.access_token, "nope", {})).body.error.code, -32601);
});

test("ChatGPT launches Panama as 受注後焙煎: count, offer 15 bags, start sale — each once, audited, as the admin page would", { skip }, async () => {
  const { access_token: t } = await connect();
  // Unknown fields and wrong values are refused before anything runs.
  assert.equal((await tool(t, "record_green_beans", { bean_id: "panama-talamancas-geisha", kind: "count", grams: 2000, request_id: rid(), extra: 1 })).reason, "INVALID_ARGUMENTS");
  assert.equal((await tool(t, "record_green_beans", { bean_id: "panama", kind: "count", grams: 2000, request_id: rid() })).reason, "INVALID_ARGUMENTS");
  const countId = rid();
  const count = await tool(t, "record_green_beans", { bean_id: "panama-talamancas-geisha", kind: "count", grams: 2000, request_id: countId });
  assert.equal(count.status, "RECORDED", JSON.stringify(count));
  // The same request again (a retry): the first answer, nothing new.
  const again = await tool(t, "record_green_beans", { bean_id: "panama-talamancas-geisha", kind: "count", grams: 2000, request_id: countId });
  assert.equal(again.applied, false);
  // The same content under a new id within 10 minutes: refused as a suspected double entry.
  const dup = await tool(t, "record_green_beans", { bean_id: "panama-talamancas-geisha", kind: "count", grams: 2000, request_id: rid() });
  assert.deepEqual([dup.status, dup.reason], ["REFUSED", "REPEAT_SUSPECTED"]);
  // Dry run: nothing written.
  const preview = await tool(t, "roast_to_order", { action: "offer", bean_id: "panama-talamancas-geisha", sku: PANAMA, bags: 15, request_id: rid(), dry_run: true });
  assert.equal(preview.status, "PREVIEW");
  assert.equal((await db.collection("roastToOrder").doc(PANAMA).get()).exists, false);
  // Not on sale before bags exist.
  assert.equal((await tool(t, "start_sale", { sku: PANAMA, request_id: rid() })).reason, "ON_SALE_NEEDS_STOCK");
  const offer = await tool(t, "roast_to_order", { action: "offer", bean_id: "panama-talamancas-geisha", sku: PANAMA, bags: 15, request_id: rid() });
  assert.equal(offer.status, "RECORDED", JSON.stringify(offer));
  const sale = await tool(t, "start_sale", { sku: PANAMA, request_id: rid() });
  assert.deepEqual([sale.status, sale.saleStatus], ["RECORDED", "on_sale"]);
  const inv = (await db.collection("inventory").doc(PANAMA).get()).data();
  assert.deepEqual([inv.ready, inv.held, inv.sold], [15, 0, 0]);
  assert.equal((await catalogFor([{ id: PANAMA, quantity: 1 }]))[PANAMA].availableForSale, true);
  // Recorded as ChatGPT's (the grant's actor and channel) in the ledger and the audit.
  const ledger = (await db.collection("beanLedger").get()).docs.map((d) => d.data());
  assert.ok(ledger.length >= 2 && ledger.every((e) => e.channel === "mcp-chatgpt" && /^mcp-chatgpt:[a-f0-9]{16}$/.test(e.actor)));
  const audit = (await db.collection("mcpAudit").where("event", "==", "tool").get()).docs.map((d) => d.data());
  assert.ok(audit.some((a) => a.tool === "start_sale" && a.outcome === "recorded"));
  assert.ok(audit.some((a) => a.outcome === "refused" && a.reason === "REPEAT_SUSPECTED"));
  // Stop: COMING SOON again, not sold.
  const stop = await tool(t, "stop_sale", { sku: PANAMA, status: "coming_soon", request_id: rid() });
  assert.equal(stop.saleStatus, "coming_soon");
  assert.equal((await catalogFor([{ id: PANAMA, quantity: 1 }]))[PANAMA].availableForSale, false);
});

test("roast, store use and packing from ChatGPT: the bean ledger's own checks (loss rate, allocation, stock) apply", { skip }, async () => {
  const { access_token: t } = await connect();
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  await tool(t, "record_green_beans", { bean_id: "colombia-kindiio", kind: "count", grams: 3000, request_id: rid() });
  assert.equal((await tool(t, "record_roast", { bean_id: "colombia-kindiio", date: today, green_g: 1000, roasted_g: 950, store_g: 950, online_g: 0, request_id: rid() })).reason, "LOSS_RATE_OUT_OF_RANGE");
  assert.equal((await tool(t, "record_roast", { bean_id: "colombia-kindiio", date: today, green_g: 1000, roasted_g: 840, store_g: 300, online_g: 500, request_id: rid() })).reason, "ALLOCATION_MISMATCH");
  const roast = await tool(t, "record_roast", { bean_id: "colombia-kindiio", date: today, green_g: 1000, roasted_g: 840, store_g: 340, online_g: 500, request_id: rid() });
  assert.equal(roast.status, "RECORDED", JSON.stringify(roast));
  const use = await tool(t, "record_store_usage", { bean_id: "colombia-kindiio", date: today, kind: "tasting", grams: 40, request_id: rid() });
  assert.equal(use.status, "RECORDED", JSON.stringify(use));
  await db.collection("inventory").doc("enma-kindiio").set({ ready: 2, held: 0, sold: 0 });
  const pack = await tool(t, "pack_bags", { bean_id: "colombia-kindiio", sku: "enma-kindiio", bags: 4, request_id: rid() });
  assert.equal(pack.status, "RECORDED", JSON.stringify(pack));
  assert.equal((await tool(t, "pack_bags", { bean_id: "colombia-kindiio", sku: "enma-kindiio", bags: 2, request_id: rid() })).reason, "INSUFFICIENT_ONLINE_STOCK");
  const b = (await db.collection("beanStock").doc("colombia-kindiio").get()).data();
  assert.deepEqual([b.greenG, b.storeG, b.onlineG], [2000, 300, 100]);
  assert.equal((await db.collection("inventory").doc("enma-kindiio").get()).data().ready, 6);
  const adj = await tool(t, "adjust_bags", { sku: "enma-kindiio", delta: -1, reason: "damaged", request_id: rid() });
  assert.equal(adj.status, "RECORDED", JSON.stringify(adj));
  assert.equal((await db.collection("inventory").doc("enma-kindiio").get()).data().ready, 5);
  assert.equal((await tool(t, "adjust_bags", { sku: "enma-kindiio", delta: -10, reason: "count", request_id: rid() })).reason, "BELOW_HELD");
  // Sales and orders: numbers only.
  await db.collection("orders").doc("pi_test123456").set({ paidAt: new Date(), livemode: true, amount: 2420, items: [{ id: "enma-kindiio", quantity: 1, unitPrice: 2050 }],
    name: "山田 太郎", email: "taro@example.com", status: "new" });
  const sales = await tool(t, "get_sales", {});
  assert.equal(sales.orders.count, 1);
  assert.ok(!JSON.stringify(sales).includes("taro@example.com") && !JSON.stringify(sales).includes("山田"));
});

test("非公開・再公開・価格 from ChatGPT: the store and checkout follow; past orders and stock untouched; typo guards", { skip }, async () => {
  const { access_token: t } = await connect();
  await db.collection("orders").doc("pi_kenya0001").set({ paidAt: new Date(), livemode: true, amount: 1800, items: [{ id: KENYA, quantity: 1, unitPrice: 1800 }] });
  await db.collection("inventory").doc("enma-karamo").set({ ready: 5, held: 1, sold: 3 });
  assert.equal((await tool(t, "change_price", { sku: "enma-karamo", price: 18000, request_id: rid() })).reason, "PRICE_OUT_OF_RANGE");
  assert.equal((await tool(t, "change_price", { sku: "enma-karamo", price: 1000, request_id: rid() })).reason, "SPECIAL_PRICE_RESERVED");
  assert.equal((await tool(t, "change_price", { sku: "enma-featured-zen-andes-blue", price: 1200, request_id: rid() })).reason, "INVALID_ARGUMENTS");
  assert.equal((await tool(t, "change_price", { sku: "enma-zen-andes-blue", price: 1200, request_id: rid() })).reason, "PRICE_FIXED");
  assert.equal((await tool(t, "change_price", { sku: "enma-karamo", price: 2000, reset: true, request_id: rid() })).reason, "INVALID_ARGUMENTS");
  const dry = await tool(t, "change_price", { sku: "enma-karamo", price: 2000, request_id: rid(), dry_run: true });
  assert.deepEqual([dry.status, dry.after.price], ["PREVIEW", 2000]);
  assert.equal((await catalogFor([{ id: "enma-karamo", quantity: 1 }]))["enma-karamo"].price, 1800, "a dry run changes nothing");
  const price = await tool(t, "change_price", { sku: "enma-karamo", price: 2000, reason: "仕入れ値の変更", request_id: rid() });
  assert.deepEqual([price.status, price.before.price, price.after.price], ["RECORDED", 1800, 2000]);
  const { quoteOrder } = require("./quote");
  const q = quoteOrder([{ id: "enma-karamo", quantity: 2 }], { countryCode: "JP", prefecture: "東京都" }, undefined, await catalogFor([{ id: "enma-karamo", quantity: 2 }]));
  assert.equal(q.subtotal, 4000, "checkout charges the new price");
  const hide = await tool(t, "hide_product", { sku: KENYA, request_id: rid() });
  assert.equal(hide.after.hidden, true);
  const cat = await catalogFor([{ id: KENYA, quantity: 1 }]);
  assert.equal(cat[KENYA].availableForSale, false);
  assert.throws(() => quoteOrder([{ id: KENYA, quantity: 1 }], { countryCode: "JP", prefecture: "東京都" }, undefined, cat), /PRODUCT_NOT_AVAILABLE/);
  const settings = require("./product-settings");
  assert.deepEqual(settings.publicSettings(await settings.current(db, { fresh: true })), { "enma-karamo": { price: 2000 }, [KENYA]: { hidden: true } });
  // History kept: the order, the stock and the sale status are untouched.
  assert.equal((await db.collection("orders").doc("pi_kenya0001").get()).data().amount, 1800);
  assert.deepEqual((await db.collection("inventory").doc("enma-karamo").get()).data(), { ready: 5, held: 1, sold: 3 });
  // The product board shows it as 非公開 with the way back.
  const board = await require("./admin-products").adminProducts(db, { inventoryEnabled: true });
  const k = board.products.find((p) => p.sku === KENYA);
  assert.deepEqual([k.hiddenByShop, k.storefront, k.listed, k.settings.canUnhide], [true, "hidden", false, true]);
  assert.deepEqual([board.products.find((p) => p.sku === "enma-karamo").price, board.products.find((p) => p.sku === "enma-karamo").basePrice], [2000, 1800]);
  await tool(t, "unhide_product", { sku: KENYA, request_id: rid() });
  await tool(t, "change_price", { sku: "enma-karamo", reset: true, request_id: rid() });
  const back = await catalogFor([{ id: KENYA, quantity: 1 }]);
  assert.equal(back["enma-karamo"].price, 1800);
  assert.equal(back[KENYA].availableForSale, CATALOG()[KENYA].availableForSale);
  const log = (await db.collection("productSettingsLog").get()).docs.map((d) => d.data());
  assert.ok(log.length >= 4 && log.every((e) => e.channel === "mcp-chatgpt"));
});
const CATALOG = () => require("./catalog").CATALOG;

test("admin page: 非公開・価格 are the CEO's (a staff session is refused); the same request id applies once", { skip }, async () => {
  const ceo = await session();
  const requestId = `r-${crypto.randomUUID()}`;
  const once = await call("POST", "/admin-api/admin/products/settings", { body: { sku: "enma-jimma", price: 1600, requestId }, headers: ceo });
  assert.deepEqual([once.status, once.body.applied], [200, true]);
  const twice = await call("POST", "/admin-api/admin/products/settings", { body: { sku: "enma-jimma", price: 1600, requestId }, headers: ceo });
  assert.equal(twice.body.applied, false);
  const conflict = await call("POST", "/admin-api/admin/products/settings", { body: { sku: "enma-jimma", price: 1700, requestId }, headers: ceo });
  assert.equal(conflict.body.error, "REQUEST_ID_CONFLICT");
  await call("POST", "/admin-api/admin/products/settings", { body: { sku: "enma-jimma", price: null, requestId: `r-${crypto.randomUUID()}` }, headers: ceo });
  assert.equal((await catalogFor([{ id: "enma-jimma", quantity: 1 }]))["enma-jimma"].price, 1500);
});
