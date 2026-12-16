"use strict";

// 龍華珈琲の MCP サーバー（ChatGPT のカスタムコネクタ用）, CEO 2026-12-04: POST /mcp, Streamable HTTP without sessions
// (each request stands alone and is answered with JSON; no server-sent events). Only with an access token from
// server/mcp-oauth.js (the CEO's passkey approval); without one: 401 and where to sign in (WWW-Authenticate).
// Methods: initialize, ping, tools/list, tools/call (server/mcp-tools.js), and notifications (accepted, 202).
// Every tools/call is recorded in mcpAudit: which tool, outcome and a short summary (bean, product, grams, bags, price);
// never notes, customer data or tokens.
const express = require("express");
const { createRateLimiter, clientKey } = require("./rate-limit");
const oauth = require("./mcp-oauth");
const tools = require("./mcp-tools");

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const SERVER_INFO = { name: "ryuge-coffee-shop", title: "龍華珈琲 店舗管理", version: "1.0.0" };
const INSTRUCTIONS = [
  "龍華珈琲（Ryuge Coffee）の店舗管理です。CEO 本人の指示で、在庫・焙煎・販売状態・公開・価格の確認と記録を行います。",
  "記録・変更の前に、何をどう変えるかを日本語で CEO に確認してください。数字（グラム・袋数・価格・日付）や豆が曖昧なら推測せず聞き返してください。",
  "まず get_products で現状と SKU・bean_id を確認します。request_id は操作ごとに新しい UUID、同じ操作の再送だけ同じ値にします。",
  "REFUSED の答えは記録されていません。message を CEO に伝えてください。返金・顧客情報の操作はできません（管理画面で行います）。",
  "発送：CEO が注文（注文番号か商品）・配送方法・追跡番号を伝えて発送を指示したら、それが承認です。get_orders で未発送の注文を確かめ、ship_orders（発送済みの注文の追跡番号は add_tracking）に CEO の指示の文を ceo_instruction として渡します。",
  "NEEDS_CONFIRMATION のときは何もしていません。questions を CEO に聞き、推測で埋めないでください。結果の mail（お客様へのメールの送信結果）は必ず CEO に伝えます。PARTIAL は一部の注文だけ実行できなかった結果です。",
  "ceo_instruction は CEO の言葉をそのまま（要約・言い換えなし）。確認に答えてもらったら、元の指示と確認の答えの両方を入れて送り直します。再送・通知の操作にも注文番号を含む CEO の言葉が必要です。",
].join("\n");
// Codes of the shop's own refusals (nothing written): answered as a tool result with isError, not a protocol error.
const REFUSAL_ERRORS = new Set(["ZenRoastError", "BeanStockError", "SaleStatusError", "AdjustError", "ProductSettingsError", "StoreOpsError", "ToolError", "ShopShippingError",
  "OrderFulfillmentError", "FulfillmentError", "OrderMailError"]);

const rpcError = (id, code, message, data) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });
const rpcResult = (id, result) => ({ jsonrpc: "2.0", id, result });
// Shipping: the order numbers, methods and how many (tracking numbers and the CEO's words are not kept in the audit).
const shippingSummary = (a) => ({ ...(Array.isArray(a.items) ? { orders: a.items.slice(0, 20).map((i) => String(i?.order || i?.product || "").slice(0, 40)),
  methods: [...new Set(a.items.map((i) => i?.method).filter(Boolean))], count: a.items.length } : {}), ...(a.order ? { order: String(a.order).slice(0, 40) } : {}),
  ...(a.action ? { action: a.action } : {}), ...(a.kind ? { kind: a.kind } : {}) });
const summaryOf = (a = {}) => a.items || a.order ? shippingSummary(a) : Object.fromEntries(["sku", "bean_id", "kind", "grams", "green_g", "roasted_g", "bags", "delta", "reason", "price", "reset", "status", "action", "from", "to", "view"]
  .filter((k) => a[k] !== undefined && k !== "reason").map((k) => [k, a[k]]).concat(a.reason && ["count", "damaged", "store_sale", "sample", "other"].includes(a.reason) ? [["reason", a.reason]] : []));
const textResult = (value, isError = false) => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError });

async function callTool(db, params, { grant, config, env, now, log, shipping = null }) {
  const name = String(params?.name || "");
  const args = params?.arguments ?? {};
  const write = tools.TOOLS.find((t) => t.name === name)?.write === true;
  const entry = { event: "tool", tool: name.slice(0, 40), grantId: grant.grantId, clientName: grant.clientName, write, dryRun: args?.dry_run === true,
    summary: args && typeof args === "object" ? summaryOf(args) : null };
  try {
    const value = await tools.run(db, name, args, { grant, now, env, writeEnabled: config.writeEnabled, shipping });
    // Shipping answers carry their own status (DONE / NEEDS_CONFIRMATION / PREVIEW / NOT_RESENT) and per-order outcomes.
    const shippingTool = tools.TOOLS.find((t) => t.name === name)?.shipping === true;
    await oauth.audit(db, { ...entry, outcome: shippingTool ? String(value?.status || "ok").toLowerCase()
      : write && !(args?.dry_run === true) ? (value?.applied === false ? "replayed_or_unchanged" : "recorded") : "ok",
    ...(shippingTool && Array.isArray(value?.results) ? { results: value.results.slice(0, 20).map((r) => ({ ref: r.ref || null, outcome: r.outcome, mail: r.mailStatus || r.status || null })) } : {}) }, now);
    if (shippingTool) return textResult(value, value?.status === "NEEDS_CONFIRMATION");
    return textResult(write ? { status: args?.dry_run === true ? "PREVIEW" : "RECORDED", ...value } : value);
  } catch (error) {
    if (REFUSAL_ERRORS.has(error?.constructor?.name) && typeof error.code === "string") {
      await oauth.audit(db, { ...entry, outcome: "refused", reason: error.code }, now);
      return textResult({ status: "REFUSED", reason: error.code, detail: error.detail ?? null, message: tools.HELP[error.code] || "実行できませんでした（記録していません）。" }, true);
    }
    log.error("MCP tool failed:", name, error?.message);
    await oauth.audit(db, { ...entry, outcome: "failed" }, now);
    return textResult({ status: "FAILED", message: "サーバーで失敗しました（記録していません）。少し待ってからもう一度お試しください。" }, true);
  }
}

async function handleRpc(db, msg, ctx) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcError(msg?.id, -32600, "Invalid Request");
  const isNotification = msg.id === undefined;
  if (isNotification) return null;
  switch (msg.method) {
    case "initialize": {
      const asked = msg.params?.protocolVersion;
      return rpcResult(msg.id, { protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[1], capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
    }
    case "ping": return rpcResult(msg.id, {});
    case "tools/list": return rpcResult(msg.id, { tools: tools.listTools() });
    case "tools/call": return rpcResult(msg.id, await callTool(db, msg.params, ctx));
    default: return rpcError(msg.id, -32601, "Method not found");
  }
}

// Browsers other than ChatGPT's own may not call it (DNS rebinding and cross-site requests); ChatGPT calls from its servers.
const ORIGINS = new Set(["https://chatgpt.com", "https://chat.openai.com"]);

function createHandler({ getDb, env = process.env, clock = Date.now, log = console, shipping = null, limiter = createRateLimiter({ limit: 120, windowMs: 60 * 1000 }),
  ipLimiter = createRateLimiter({ limit: 300, windowMs: 60 * 1000 }) } = {}) {
  const router = express.Router();
  router.all("/mcp", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const config = oauth.mcpConfig(env, clock());
    if (!config.enabled) return res.status(404).end();
    if (req.headers.origin && !ORIGINS.has(String(req.headers.origin))) return res.status(403).json(rpcError(null, -32000, "Origin not allowed"));
    if (!ipLimiter(clientKey(req).key)) return res.status(429).json(rpcError(null, -32000, "Too many requests"));
    if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).end(); }
    let grant = null;
    try { grant = await oauth.verifyAccessToken(getDb(), req.headers.authorization, { config, now: clock() }); } catch (error) {
      log.error("MCP token check failed:", error.message);
      return res.status(503).json(rpcError(null, -32000, "Unavailable"));
    }
    if (!grant) {
      res.setHeader("WWW-Authenticate", oauth.challengeHeader(config, req.headers.authorization ? "invalid_token" : null));
      return res.status(401).json(rpcError(req.body?.id, -32001, "Authorization required"));
    }
    if (!limiter(grant.grantId)) return res.status(429).json(rpcError(req.body?.id, -32000, "Too many requests"));
    if (Array.isArray(req.body)) return res.status(400).json(rpcError(null, -32600, "Batch requests are not supported"));
    try {
      const answer = await handleRpc(getDb(), req.body, { grant, config, env, now: clock(), log, shipping });
      if (!answer) return res.status(202).end();
      return res.json(answer);
    } catch (error) {
      log.error("MCP request failed:", error.message);
      return res.status(500).json(rpcError(req.body?.id, -32603, "Internal error"));
    }
  });
  return router;
}

module.exports = { PROTOCOL_VERSIONS, SERVER_INFO, INSTRUCTIONS, handleRpc, callTool, createHandler };
