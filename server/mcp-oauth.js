"use strict";

// ChatGPT から店舗を操作するための接続（OAuth 2.1）, CEO 2026-12-04. Factory is not involved: ChatGPT talks to this server's
// own MCP endpoint (server/mcp-server.js) with a token this server issued after the CEO approved the connection with a
// passkey on coffee.ryuge.biz/admin/connect. docs/chatgpt-mcp.md has the steps.
//
// The flow (OAuth 2.1 authorization code + PKCE S256, as ChatGPT's custom MCP connector uses it):
//  1. ChatGPT reads /.well-known/oauth-protected-resource(/mcp) and /.well-known/oauth-authorization-server, registers itself
//     (/oauth/register, RFC 7591; only ChatGPT's own redirect addresses are accepted) and opens the approval page.
//  2. The approval page (/admin/connect, the admin site) needs the CEO's passkey: it signs in with a passkey again right
//     before 「許可する」 (a session younger than FRESH_MS), and the CEO chooses 確認のみ (read) or 確認と記録・変更 (write).
//     The server checks the client, the exact redirect address and PKCE again, keeps a grant and gives a one-time code
//     (5 minutes, its SHA-256 stored).
//  3. ChatGPT exchanges the code with the PKCE verifier (/oauth/token) for an access token (1 hour) and a refresh token
//     (30 days, renewed at each use, the old one ends; the grant itself ends after GRANT_MAX_MS). Only SHA-256 hashes of
//     tokens are stored. A code used twice ends its grant.
//  4. Every MCP request: the token is alive, its grant is not revoked, the audience is this MCP endpoint, and the grant was
//     approved by the CEO who is the CEO now (changing SHOP_OWNER_EMAIL ends every connection).
// The CEO sees and ends connections in 設定 → ChatGPT との接続 (ending one ends its tokens at once). Every approval, token
// and tool call is recorded in mcpAudit (no customer data). Switches: MCP_ENABLED=false turns all of it off (404);
// MCP_WRITE_ENABLED=false keeps ChatGPT read-only.
//
// Records: mcpClients/{clientId}, mcpCodes/{sha256(code)}, mcpGrants/{grantId}, mcpTokens/{sha256(token)}, mcpAudit/{auto}.

const crypto = require("node:crypto");
const express = require("express");
const { createRateLimiter, clientKey } = require("./rate-limit");
const staffAuth = require("./shop-staff-auth");

const CLIENTS = "mcpClients";
const CODES = "mcpCodes";
const GRANTS = "mcpGrants";
const TOKENS = "mcpTokens";
const AUDIT = "mcpAudit";
const CODE_TTL_MS = 5 * 60 * 1000;
const ACCESS_TTL_MS = 60 * 60 * 1000;
const REFRESH_TTL_MS = 30 * 24 * 3600 * 1000;
const GRANT_MAX_MS = 180 * 24 * 3600 * 1000;
const FRESH_MS = 5 * 60 * 1000;
const MAX_CLIENTS = 50;
const SCOPE = "shop";
const ACCESS_LEVELS = ["read", "write"];
// ChatGPT's redirect addresses (developers.openai.com/apps-sdk/build/auth): the fixed one (RFC 9207 iss supported, as here) and
// the per-connector one. MCP_REDIRECT_URIS (comma separated, exact https addresses) adds others.
const CHATGPT_REDIRECTS = ["https://chatgpt.com/connector_platform_oauth_redirect"];
const CHATGPT_REDIRECT_RE = /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{1,128}$/;
// RYUGE AI Company (ryuge-inc/ryuge-ai-company, 2026-12-05): its Jennifer uses the same tools as ChatGPT, through the same
// CEO passkey approval (設定 → 店舗（龍華珈琲）との接続 in Company opens /admin/connect here). Only its production address.
const COMPANY_REDIRECTS = ["https://ryuge-ai-company.vercel.app/api/shop/oauth/callback"];

class OAuthError extends Error {
  constructor(error, status = 400, description = "") { super(error); this.error = error; this.status = status; this.description = description; }
}
const oauthFail = (error, status = 400, description = "") => { throw new OAuthError(error, status, description); };
const sha = (v) => crypto.createHash("sha256").update(String(v)).digest("hex");
const random = (n = 32) => crypto.randomBytes(n).toString("base64url");
const toMs = (v) => (v?.toMillis ? v.toMillis() : v instanceof Date ? v.getTime() : Number(v || 0));
const trimSlash = (u) => String(u || "").trim().replace(/\/+$/, "");
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

function mcpConfig(env = process.env, now = Date.now()) {
  const raw = trimSlash(env.MCP_PUBLIC_URL || "https://ryuge-site.onrender.com");
  const baseUrl = /^https:\/\/[a-z0-9.-]+$/.test(raw) || /^http:\/\/localhost(:\d+)?$/.test(raw) ? raw : "https://ryuge-site.onrender.com";
  const owner = staffAuth.ownerConfigFrom(env, now);
  const extra = String(env.MCP_REDIRECT_URIS || "").split(",").map((u) => u.trim()).filter((u) => /^https:\/\/[a-z0-9.-]+\/[A-Za-z0-9/_.-]{1,200}$/.test(u));
  return {
    enabled: env.MCP_ENABLED !== "false" && owner.enabled && Boolean(owner.ownerKey),
    writeEnabled: env.MCP_WRITE_ENABLED !== "false",
    baseUrl, issuer: baseUrl, resource: `${baseUrl}/mcp`,
    authorizeUrl: `${owner.adminUrl}/admin/connect`,
    ownerKey: owner.ownerKey, owner,
    redirectAllowed: (uri) => CHATGPT_REDIRECTS.includes(uri) || CHATGPT_REDIRECT_RE.test(uri) || COMPANY_REDIRECTS.includes(uri) || extra.includes(uri),
  };
}

// The MCP endpoint's address in all the forms a client may send it as `resource` (RFC 8707).
const resourceMatches = (config, value) => value === undefined || value === null || value === ""
  || [config.resource, config.baseUrl, `${config.baseUrl}/`, `${config.resource}/`].includes(String(value));

async function audit(db, entry, now = Date.now()) {
  try { await db.collection(AUDIT).add({ ...entry, at: new Date(now) }); } catch { /* best effort: never blocks the work */ }
}

// ---- Metadata ------------------------------------------------------------------------------------------------------
function protectedResourceMetadata(config) {
  return { resource: config.resource, authorization_servers: [config.issuer], scopes_supported: [SCOPE], bearer_methods_supported: ["header"],
    resource_name: "龍華珈琲 店舗管理" };
}
function authorizationServerMetadata(config) {
  return {
    issuer: config.issuer,
    authorization_endpoint: config.authorizeUrl,
    token_endpoint: `${config.baseUrl}/oauth/token`,
    registration_endpoint: `${config.baseUrl}/oauth/register`,
    revocation_endpoint: `${config.baseUrl}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: [SCOPE],
    authorization_response_iss_parameter_supported: true,
  };
}

// ---- Client registration (RFC 7591) -----------------------------------------------------------------------------------
const cleanName = (v) => [...String(v || "")].filter((c) => c.charCodeAt(0) >= 32 && !"<>\"'`".includes(c)).join("").trim().slice(0, 60) || "ChatGPT";

async function registerClient(db, body, { config, now = Date.now() }) {
  const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris.map(String) : [];
  if (!uris.length || uris.length > 5 || !uris.every((u) => config.redirectAllowed(u))) oauthFail("invalid_redirect_uri", 400, "Only ChatGPT's (or RYUGE AI Company's) redirect addresses are accepted.");
  const method = body?.token_endpoint_auth_method === undefined ? "client_secret_basic" : String(body.token_endpoint_auth_method);
  if (!["none", "client_secret_post", "client_secret_basic"].includes(method)) oauthFail("invalid_client_metadata", 400, "token_endpoint_auth_method");
  const grantTypes = Array.isArray(body?.grant_types) ? body.grant_types.map(String) : ["authorization_code", "refresh_token"];
  if (!grantTypes.includes("authorization_code") || grantTypes.some((g) => !["authorization_code", "refresh_token"].includes(g))) oauthFail("invalid_client_metadata", 400, "grant_types");
  // Unapproved registrations older than a day are removed; at most MAX_CLIENTS are kept.
  try {
    const stale = (await db.collection(CLIENTS).where("createdAt", "<", new Date(now - 24 * 3600e3)).limit(50).get()).docs.filter((d) => !d.data().approvedAt);
    await Promise.all(stale.map((d) => d.ref.delete()));
  } catch { /* best effort */ }
  const count = (await db.collection(CLIENTS).limit(MAX_CLIENTS + 1).get()).size;
  if (count >= MAX_CLIENTS) oauthFail("temporarily_unavailable", 503, "Too many registered clients.");
  const clientId = `mcpc_${random(18)}`;
  const secret = method === "none" ? null : random(32);
  const name = cleanName(body?.client_name);
  await db.collection(CLIENTS).doc(clientId).create({ name, redirectUris: uris, authMethod: method, secretHash: secret ? sha(secret) : null, grantTypes,
    createdAt: new Date(now), approvedAt: null });
  await audit(db, { event: "client_registered", clientId, clientName: name }, now);
  return { client_id: clientId, client_id_issued_at: Math.floor(now / 1000), client_name: name, redirect_uris: uris, token_endpoint_auth_method: method,
    grant_types: grantTypes, response_types: ["code"], scope: SCOPE, ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}) };
}

async function getClient(db, clientId) {
  if (!/^mcpc_[A-Za-z0-9_-]{20,40}$/.test(String(clientId || ""))) return null;
  const snap = await db.collection(CLIENTS).doc(clientId).get();
  return snap.exists ? { id: clientId, ...snap.data() } : null;
}

// ---- Authorization request (checked when the approval page opens and again on 許可する) ---------------------------------
async function checkAuthorizeRequest(db, q, { config }) {
  if (q?.response_type !== "code") oauthFail("unsupported_response_type");
  const client = await getClient(db, q.client_id);
  if (!client) oauthFail("invalid_client", 400, "unknown client");
  const redirectUri = String(q.redirect_uri || "");
  if (!client.redirectUris.includes(redirectUri) || !config.redirectAllowed(redirectUri)) oauthFail("invalid_request", 400, "redirect_uri");
  if (q.code_challenge_method !== "S256" || !/^[A-Za-z0-9._~-]{43,128}$/.test(String(q.code_challenge || ""))) oauthFail("invalid_request", 400, "PKCE S256 is required");
  if (q.state !== undefined && (typeof q.state !== "string" || q.state.length > 1000)) oauthFail("invalid_request", 400, "state");
  if (!resourceMatches(config, q.resource)) oauthFail("invalid_target", 400, "resource");
  return { client, redirectUri, codeChallenge: String(q.code_challenge), state: q.state === undefined ? null : String(q.state) };
}

const withParams = (uri, params) => {
  const url = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined) url.searchParams.set(k, v);
  return url.toString();
};

// The CEO's approval: an owner session started by a passkey less than FRESH_MS ago.
function freshOwner(staff, now) {
  if (!staff?.owner || staff.kind !== "passkey") oauthFail("access_denied", 403, "OWNER_PASSKEY_REQUIRED");
  if (now - staff.sessionCreatedAt > FRESH_MS) oauthFail("access_denied", 403, "REAUTH_REQUIRED");
}

async function approve(db, q, { staff, access, config, now = Date.now() }) {
  freshOwner(staff, now);
  if (!ACCESS_LEVELS.includes(access)) oauthFail("invalid_request", 400, "access");
  const req = await checkAuthorizeRequest(db, q, { config });
  const grantId = `g${random(12).replace(/[^A-Za-z0-9]/g, "")}`.slice(0, 17);
  const code = random(32);
  await db.runTransaction(async (tx) => {
    tx.create(db.collection(GRANTS).doc(grantId), { clientId: req.client.id, clientName: req.client.name, access, ownerKey: staff.staffKey, approvedBySession: staff.sessionId.slice(0, 12),
      createdAt: new Date(now), expiresAt: new Date(now + GRANT_MAX_MS), lastUsedAt: null, refreshHash: null, refreshExpiresAt: null, revokedAt: null, revokedReason: null, codeUsed: false });
    tx.create(db.collection(CODES).doc(sha(code)), { grantId, clientId: req.client.id, redirectUri: req.redirectUri, codeChallenge: req.codeChallenge, expiresAt: new Date(now + CODE_TTL_MS),
      usedAt: null, createdAt: new Date(now) });
    tx.update(db.collection(CLIENTS).doc(req.client.id), { approvedAt: new Date(now) });
  });
  await audit(db, { event: "approved", grantId, clientId: req.client.id, clientName: req.client.name, access, actor: staff.actor }, now);
  return { redirectUrl: withParams(req.redirectUri, { code, state: req.state, iss: config.issuer }), grantId: grantId.slice(0, 8) };
}

async function deny(db, q, { staff, config, now = Date.now() }) {
  if (!staff?.owner) oauthFail("access_denied", 403, "OWNER_ONLY");
  const req = await checkAuthorizeRequest(db, q, { config });
  await audit(db, { event: "denied", clientId: req.client.id, clientName: req.client.name, actor: staff.actor }, now);
  return { redirectUrl: withParams(req.redirectUri, { error: "access_denied", state: req.state, iss: config.issuer }) };
}

// ---- Token endpoint --------------------------------------------------------------------------------------------------
function clientCredentials(req) {
  const basic = /^Basic ([A-Za-z0-9+/=]+)$/.exec(String(req.headers.authorization || ""))?.[1];
  if (basic) {
    const [id, secret] = Buffer.from(basic, "base64").toString("utf8").split(":").map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
    return { clientId: id, secret, how: "client_secret_basic" };
  }
  if (req.body?.client_secret !== undefined) return { clientId: req.body.client_id, secret: String(req.body.client_secret), how: "client_secret_post" };
  return { clientId: req.body?.client_id, secret: null, how: "none" };
}

async function authenticateClient(db, req) {
  const cred = clientCredentials(req);
  const client = await getClient(db, cred.clientId);
  if (!client) oauthFail("invalid_client", 401);
  if (client.authMethod === "none") {
    if (cred.how !== "none") oauthFail("invalid_client", 401);
  } else if (cred.how === "none" || !cred.secret || !client.secretHash || !safeEqual(sha(cred.secret), client.secretHash)) oauthFail("invalid_client", 401);
  return client;
}

async function issueTokens(db, grantId, grant, { now, config }) {
  const access = random(32);
  const refreshSecret = random(32);
  const refresh = `${grantId}.${refreshSecret}`;
  const refreshExpiresAt = Math.min(now + REFRESH_TTL_MS, toMs(grant.expiresAt));
  return { access, refresh, refreshHash: sha(refreshSecret), refreshExpiresAt, writes: (tx) => {
    tx.create(db.collection(TOKENS).doc(sha(access)), { grantId, access: grant.access, resource: config.resource, expiresAt: new Date(now + ACCESS_TTL_MS), createdAt: new Date(now) });
  }, body: { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope: SCOPE } };
}

async function revokeGrant(db, grantId, reason, now = Date.now()) {
  const ref = db.collection(GRANTS).doc(grantId);
  const snap = await ref.get();
  if (!snap.exists) return false;
  if (!snap.data().revokedAt) await ref.update({ revokedAt: new Date(now), revokedReason: reason, refreshHash: null });
  // Its access tokens end at once (checked on every request through the grant as well).
  for (;;) {
    const docs = (await db.collection(TOKENS).where("grantId", "==", grantId).limit(200).get()).docs;
    await Promise.all(docs.map((d) => d.ref.delete()));
    if (docs.length < 200) break;
  }
  return true;
}

const grantAlive = (g, config, now) => g && !g.revokedAt && toMs(g.expiresAt) > now && config.ownerKey && g.ownerKey === config.ownerKey;

async function tokenRequest(db, req, { config, now = Date.now() }) {
  const b = req.body || {};
  const client = await authenticateClient(db, req);
  if (!resourceMatches(config, b.resource)) oauthFail("invalid_target");
  if (b.grant_type === "authorization_code") {
    const code = String(b.code || "");
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(code)) oauthFail("invalid_grant");
    const verifier = String(b.code_verifier || "");
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) oauthFail("invalid_grant", 400, "code_verifier");
    const codeRef = db.collection(CODES).doc(sha(code));
    let reused = null;
    const out = await db.runTransaction(async (tx) => {
      const snap = await tx.get(codeRef);
      if (!snap.exists) oauthFail("invalid_grant");
      const c = snap.data();
      if (c.usedAt) { reused = c.grantId; return null; }
      if (toMs(c.expiresAt) <= now || c.clientId !== client.id || c.redirectUri !== String(b.redirect_uri || "")) oauthFail("invalid_grant");
      const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
      if (!safeEqual(challenge, c.codeChallenge)) oauthFail("invalid_grant", 400, "PKCE");
      const grantRef = db.collection(GRANTS).doc(c.grantId);
      const g = (await tx.get(grantRef)).data();
      if (!grantAlive(g, config, now) || g.clientId !== client.id) oauthFail("invalid_grant");
      const t = await issueTokens(db, c.grantId, g, { now, config });
      tx.update(codeRef, { usedAt: new Date(now) });
      tx.update(grantRef, { refreshHash: t.refreshHash, refreshExpiresAt: new Date(t.refreshExpiresAt), codeUsed: true });
      t.writes(tx);
      return { body: t.body, grantId: c.grantId };
    });
    if (reused) {
      // A code presented twice: the grant made with it ends (RFC 9700 §4.2.4).
      await revokeGrant(db, reused, "code_reused", now);
      await audit(db, { event: "code_reused", grantId: reused, clientId: client.id }, now);
      oauthFail("invalid_grant");
    }
    await audit(db, { event: "token_issued", grantId: out.grantId, clientId: client.id }, now);
    return out.body;
  }
  if (b.grant_type === "refresh_token") {
    const m = /^(g[A-Za-z0-9]{6,16})\.([A-Za-z0-9_-]{40,64})$/.exec(String(b.refresh_token || ""));
    if (!m) oauthFail("invalid_grant");
    const [, grantId, secret] = m;
    const grantRef = db.collection(GRANTS).doc(grantId);
    const out = await db.runTransaction(async (tx) => {
      const g = (await tx.get(grantRef)).data();
      if (!grantAlive(g, config, now) || g.clientId !== client.id) oauthFail("invalid_grant");
      if (!g.refreshHash || !safeEqual(sha(secret), g.refreshHash) || toMs(g.refreshExpiresAt) <= now) oauthFail("invalid_grant");
      const t = await issueTokens(db, grantId, g, { now, config });
      tx.update(grantRef, { refreshHash: t.refreshHash, refreshExpiresAt: new Date(t.refreshExpiresAt), lastRefreshAt: new Date(now) });
      t.writes(tx);
      return t.body;
    });
    return out;
  }
  return oauthFail("unsupported_grant_type");
}

// RFC 7009: a refresh token ends its grant; an access token ends itself. Always 200.
async function revokeRequest(db, req, { now = Date.now() }) {
  const client = await authenticateClient(db, req);
  const token = String(req.body?.token || "");
  const m = /^(g[A-Za-z0-9]{6,16})\.([A-Za-z0-9_-]{40,64})$/.exec(token);
  if (m) {
    const snap = await db.collection(GRANTS).doc(m[1]).get();
    if (snap.exists && snap.data().clientId === client.id && snap.data().refreshHash && safeEqual(sha(m[2]), snap.data().refreshHash)) {
      await revokeGrant(db, m[1], "revoked_by_client", now);
      await audit(db, { event: "revoked_by_client", grantId: m[1], clientId: client.id }, now);
    }
  } else if (/^[A-Za-z0-9_-]{40,64}$/.test(token)) {
    const ref = db.collection(TOKENS).doc(sha(token));
    const snap = await ref.get();
    if (snap.exists) {
      const g = (await db.collection(GRANTS).doc(snap.data().grantId).get()).data();
      if (g?.clientId === client.id) await ref.delete();
    }
  }
  return {};
}

// ---- Access tokens on the MCP endpoint ----------------------------------------------------------------------------------
// { grantId, access, clientName } or null.
async function verifyAccessToken(db, header, { config, now = Date.now() }) {
  const token = /^Bearer ([A-Za-z0-9_-]{40,64})$/.exec(String(header || ""))?.[1];
  if (!token) return null;
  const snap = await db.collection(TOKENS).doc(sha(token)).get();
  if (!snap.exists) return null;
  const t = snap.data();
  if (toMs(t.expiresAt) <= now || t.resource !== config.resource) return null;
  const gSnap = await db.collection(GRANTS).doc(t.grantId).get();
  const g = gSnap.exists ? gSnap.data() : null;
  if (!grantAlive(g, config, now)) return null;
  // Last use, at most once a minute.
  if (!g.lastUsedAt || now - toMs(g.lastUsedAt) > 60e3) gSnap.ref.update({ lastUsedAt: new Date(now) }).catch(() => {});
  return { grantId: t.grantId, access: g.access, clientId: g.clientId, clientName: g.clientName };
}

const challengeHeader = (config, error = null) => `Bearer resource_metadata="${config.baseUrl}/.well-known/oauth-protected-resource/mcp"${error ? `, error="${error}"` : ""}, scope="${SCOPE}"`;

// ---- Admin page: connections and their record (the CEO) ----------------------------------------------------------------
async function listGrants(db, { config, now = Date.now() }) {
  const docs = (await db.collection(GRANTS).orderBy("createdAt", "desc").limit(50).get()).docs;
  return docs.map((d) => {
    const g = d.data();
    const alive = grantAlive(g, config, now) && g.codeUsed === true;
    return { id: d.id, client: g.clientName, access: g.access, createdAt: toMs(g.createdAt), lastUsedAt: g.lastUsedAt ? toMs(g.lastUsedAt) : null,
      expiresAt: toMs(g.expiresAt), active: alive, revokedAt: g.revokedAt ? toMs(g.revokedAt) : null, revokedReason: g.revokedReason || null };
  }).filter((g) => g.active || (g.revokedAt && now - g.revokedAt < 30 * 24 * 3600e3));
}

async function auditList(db, { limit = 50 } = {}) {
  const n = Math.min(Math.max(Number(limit) || 50, 1), 200);
  return (await db.collection(AUDIT).orderBy("at", "desc").limit(n).get()).docs.map((d) => {
    const a = d.data();
    return { at: toMs(a.at), event: a.event, tool: a.tool || null, outcome: a.outcome || null, reason: a.reason || null, grantId: a.grantId ? String(a.grantId).slice(0, 8) : null,
      client: a.clientName || null, summary: a.summary || null, dryRun: a.dryRun === true };
  });
}

function addAdminRoutes(router, { getDb, clock = Date.now, log = console, env = process.env }) {
  const handle = (fn) => async (req, res) => {
    try {
      const config = mcpConfig(env, clock());
      if (!config.enabled) return res.status(404).json({ error: "MCP_DISABLED" });
      if (!req.staff?.owner) return res.status(403).json({ error: "OWNER_ONLY" });
      return res.json(await fn(req, config));
    } catch (error) {
      if (error instanceof OAuthError) return res.status(error.status).json({ error: error.error, detail: error.description || null });
      log.error("MCP admin failed:", error.message);
      return res.status(500).json({ error: "FAILED" });
    }
  };
  // The approval page: who asks, and to where the answer goes (nothing is kept until 許可する).
  router.post("/mcp/authorize/check", handle(async (req, config) => {
    const r = await checkAuthorizeRequest(getDb(), req.body?.request || {}, { config });
    return { client: r.client.name, redirectHost: new URL(r.redirectUri).host, writeEnabled: config.writeEnabled, freshForMs: FRESH_MS,
      fresh: req.staff.kind === "passkey" && clock() - req.staff.sessionCreatedAt <= FRESH_MS };
  }));
  router.post("/mcp/authorize/approve", handle((req, config) => approve(getDb(), req.body?.request || {}, { staff: req.staff, access: req.body?.access, config, now: clock() })));
  router.post("/mcp/authorize/deny", handle((req, config) => deny(getDb(), req.body?.request || {}, { staff: req.staff, config, now: clock() })));
  router.get("/mcp/grants", handle(async (_req, config) => ({ grants: await listGrants(getDb(), { config, now: clock() }), writeEnabled: config.writeEnabled, mcpUrl: config.resource })));
  router.post("/mcp/grants/revoke", handle(async (req) => {
    const id = String(req.body?.id || "");
    if (!/^g[A-Za-z0-9]{6,16}$/.test(id)) oauthFail("invalid_request", 400, "id");
    const done = await revokeGrant(getDb(), id, "revoked_by_owner", clock());
    if (done) await audit(getDb(), { event: "revoked_by_owner", grantId: id, actor: req.staff.actor }, clock());
    return { revoked: done };
  }));
  router.get("/mcp/audit", handle(async (req) => ({ entries: await auditList(getDb(), { limit: req.query.limit }) })));
}

// ---- Public routes: metadata, registration, token, revocation -------------------------------------------------------------
function createPublicRouter({ getDb, env = process.env, clock = Date.now, log = console,
  registerLimiter = createRateLimiter({ limit: 10, windowMs: 60 * 60 * 1000 }), tokenLimiter = createRateLimiter({ limit: 60, windowMs: 15 * 60 * 1000 }) } = {}) {
  const router = express.Router();
  const on = (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    req.mcpConfig = mcpConfig(env, clock());
    return req.mcpConfig.enabled ? next() : res.status(404).end();
  };
  const fail = (res, error) => {
    if (error instanceof OAuthError) {
      if (error.status === 401) res.setHeader("WWW-Authenticate", 'Basic realm="ryuge-mcp"');
      return res.status(error.status).json({ error: error.error, ...(error.description ? { error_description: error.description } : {}) });
    }
    log.error("MCP OAuth failed:", error.message);
    return res.status(500).json({ error: "server_error" });
  };
  const cors = (_req, res, next) => { res.setHeader("Access-Control-Allow-Origin", "*"); next(); };
  router.get(["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"], on, cors, (req, res) => res.json(protectedResourceMetadata(req.mcpConfig)));
  router.get(["/.well-known/oauth-authorization-server", "/.well-known/oauth-authorization-server/mcp"], on, cors, (req, res) => res.json(authorizationServerMetadata(req.mcpConfig)));
  const form = express.urlencoded({ extended: false, limit: "8kb" });
  router.post("/oauth/register", on, express.json({ limit: "8kb" }), async (req, res) => {
    if (!registerLimiter(clientKey(req).key)) return res.status(429).json({ error: "slow_down" });
    try { return res.status(201).json(await registerClient(getDb(), req.body, { config: req.mcpConfig, now: clock() })); } catch (error) { return fail(res, error); }
  });
  router.post("/oauth/token", on, form, async (req, res) => {
    if (!tokenLimiter(clientKey(req).key)) return res.status(429).json({ error: "slow_down" });
    try { return res.json(await tokenRequest(getDb(), req, { config: req.mcpConfig, now: clock() })); } catch (error) { return fail(res, error); }
  });
  router.post("/oauth/revoke", on, form, async (req, res) => {
    if (!tokenLimiter(clientKey(req).key)) return res.status(429).json({ error: "slow_down" });
    try { return res.json(await revokeRequest(getDb(), req, { now: clock() })); } catch (error) { return fail(res, error); }
  });
  return router;
}

module.exports = { CLIENTS, CODES, GRANTS, TOKENS, AUDIT, CODE_TTL_MS, ACCESS_TTL_MS, REFRESH_TTL_MS, GRANT_MAX_MS, FRESH_MS, SCOPE, OAuthError, mcpConfig,
  protectedResourceMetadata, authorizationServerMetadata, registerClient, checkAuthorizeRequest, approve, deny, tokenRequest, revokeRequest, revokeGrant,
  verifyAccessToken, challengeHeader, listGrants, auditList, audit, addAdminRoutes, createPublicRouter };
