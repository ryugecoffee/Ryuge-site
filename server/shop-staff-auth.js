"use strict";

// Sign-in of the shop's staff for the admin page (/admin; first /admin/subscription-shipping), 2026-11-19.
// Ryuge-site has no staff accounts (single tasks use one-off tokens), and a shared token kept in a browser can be copied
// and never expires. Instead, the same pattern as the customers' page (②):
//  - only addresses listed in SHOP_STAFF_EMAILS may sign in; a link is mailed to that address (15 minutes, once; only its
//    SHA-256 is stored), the same answer whether or not the address is listed;
//  - the link gives a session (Bearer, its SHA-256 stored) of SESSION_TTL; every request checks on the server that the
//    session is alive and that its address is still listed (removing an address ends its sessions at once);
//  - signing out deletes the session on the server.
// Records hold a key of the address (SHA-256), never the address. Off unless COFFEE_SUBSCRIPTION_FULFILLMENT_ENABLED=true
// and at least one valid address is listed.
// 2026-12-02: the CEO (SHOP_OWNER_EMAIL, also listed in SHOP_STAFF_EMAILS) may also sign in with a passkey
// (server/shop-passkey.js: Touch ID / Face ID, a 30-day session kept across closed tabs). The mailed link stays the way to
// register a passkey and the recovery route. Every session says how it started (kind) and whether it is the owner's;
// the bean ledger's changes and the passkey settings are the owner's only.

const crypto = require("crypto");
const express = require("express");
const { createRateLimiter, clientKey } = require("./rate-limit");
const passkey = require("./shop-passkey");

const LOGINS = "shopStaffLogins";
const SESSIONS = "shopStaffSessions";
const LIMITS = "shopStaffLoginLimits";
const LOGIN_TTL_MS = 15 * 60 * 1000;
const SESSION_TTL_MS = 2 * 60 * 60 * 1000; // a packing session; then sign in again
const EMAIL_LIMIT = { max: 3, windowMs: 15 * 60 * 1000 };
const EMAIL_RE = /^[^\s@,]{1,100}@[^\s@,]{1,150}\.[^\s@,]+$/;

class StaffAuthError extends Error { constructor(code, status = 400) { super(code); this.code = code; this.status = status; } }
const sha = (v) => crypto.createHash("sha256").update(String(v)).digest("hex");
const newToken = () => crypto.randomBytes(32).toString("base64url");
const toMs = (v) => (v?.toMillis ? v.toMillis() : v instanceof Date ? v.getTime() : Number(v || 0));
const normalize = (email) => String(email || "").trim().toLowerCase();

function configFrom(env = process.env) {
  const staff = String(env.SHOP_STAFF_EMAILS || "").split(",").map(normalize).filter((e) => EMAIL_RE.test(e));
  return { enabled: env.COFFEE_SUBSCRIPTION_FULFILLMENT_ENABLED === "true" && staff.length > 0, staffKeys: new Set(staff.map(sha)),
    // 2026-12-04: every sign-in link opens the admin page on its own address, coffee.ryuge.biz/admin (where passkeys
    // live), whatever SITE_URL the customer mails use. ADMIN_SITE_URL only for a test or another shop host.
    adminUrl: adminUrlFrom(env) };
}
const adminUrlFrom = (env) => {
  const url = String(env.ADMIN_SITE_URL || "https://coffee.ryuge.biz").trim().replace(/\/+$/, "");
  return /^https:\/\/[a-z0-9.-]+$/.test(url) || /^http:\/\/localhost(:\d+)?$/.test(url) ? url : "https://coffee.ryuge.biz";
};

// メールでのログインは復旧用だけ (2026-12-04): the CEO signs in with a passkey. The mailed link (and with it adding a passkey)
// works only while SHOP_EMAIL_RECOVERY_UNTIL, set in Render, is a time in the next 72 hours, e.g. 2026-12-05T18:00:00+09:00;
// unset, past, too far ahead or unreadable: off. Only the CEO's address gets a link, and an email session stops working when
// the window ends. See docs/admin-login-recovery.md.
const RECOVERY_MAX_MS = 72 * 60 * 60 * 1000;
function emailRecoveryOpen(env = process.env, now = Date.now()) {
  const raw = String(env.SHOP_EMAIL_RECOVERY_UNTIL || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(raw)) return false;
  const until = Date.parse(raw);
  return Number.isFinite(until) && until > now && until - now <= RECOVERY_MAX_MS;
}

// The owner (CEO) and passkeys (2026-12-02), on top of configFrom. The owner must be one of the listed staff: removing the
// address from SHOP_STAFF_EMAILS still ends everything. Without these fields (configFrom alone) nobody is the owner and
// every passkey session is refused.
function ownerConfigFrom(env = process.env, now = Date.now()) {
  const base = configFrom(env);
  // Unset: the shop's own CEO address (the contact address on the legal notice, server/quote.js), still only if listed.
  const owner = normalize(env.SHOP_OWNER_EMAIL || require("./quote").CONTACT_EMAIL);
  const ownerKey = EMAIL_RE.test(owner) && base.staffKeys.has(sha(owner)) ? sha(owner) : null;
  // ownerEmail stays on the server (the passkey notice mail); it is never put in an answer.
  return { ...base, ownerKey, ownerEmail: ownerKey ? owner : null, passkey: passkey.passkeyConfig(env), emailRecovery: emailRecoveryOpen(env, now) };
}

async function takeAllowance(db, key, now) {
  const ref = db.collection(LIMITS).doc(key);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const recent = (snap.exists ? snap.data().sentAt || [] : []).map(toMs).filter((t) => t > now - EMAIL_LIMIT.windowMs);
    if (recent.length >= EMAIL_LIMIT.max) return false;
    tx.set(ref, { sentAt: [...recent, now].map((t) => new Date(t)), updatedAt: new Date(now) });
    return true;
  });
}

async function requestLogin({ db, config, sendMail, email, linkPath, now }) {
  const address = normalize(email);
  if (!EMAIL_RE.test(address)) throw new StaffAuthError("EMAIL_REQUIRED");
  const key = sha(address);
  if (!config.staffKeys.has(key)) return { sent: false };
  // Recovery is the CEO's only (the same answer, no mail, for any other address).
  if (config.emailRecovery !== undefined && key !== config.ownerKey) return { sent: false };
  if (!(await takeAllowance(db, key, now))) return { sent: false };
  const token = newToken();
  await db.collection(LOGINS).doc(sha(token)).create({ staffKey: key, expiresAt: new Date(now + LOGIN_TTL_MS), usedAt: null, createdAt: new Date(now) });
  await sendMail({ to: address, subject: "【龍華珈琲】管理画面のログインリンク",
    // One address for everyone: coffee.ryuge.biz/admin, the passkey host, so the CEO can add a passkey right after it.
    text: ["管理画面へのログインリンクです。", "", `${config.adminUrl}${linkPath}#login=${token}`, "",
      "有効期限は15分で、1回だけ使えます。ログイン後は2時間有効です。", "お心当たりがない場合は、このメールを破棄してください。"].join("\n") });
  return { sent: true };
}

async function startSession({ db, config, token, now }) {
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(String(token || ""))) throw new StaffAuthError("LOGIN_LINK_INVALID", 401);
  const ref = db.collection(LOGINS).doc(sha(token));
  const sessionToken = newToken();
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new StaffAuthError("LOGIN_LINK_INVALID", 401);
    const login = snap.data();
    if (login.usedAt) throw new StaffAuthError("LOGIN_LINK_USED", 401);
    if (toMs(login.expiresAt) <= now) throw new StaffAuthError("LOGIN_LINK_EXPIRED", 401);
    if (!config.staffKeys.has(login.staffKey)) throw new StaffAuthError("LOGIN_LINK_INVALID", 401);
    if (config.emailRecovery !== undefined && login.staffKey !== config.ownerKey) throw new StaffAuthError("LOGIN_LINK_INVALID", 401);
    tx.update(ref, { usedAt: new Date(now) });
    tx.create(db.collection(SESSIONS).doc(sha(sessionToken)), { staffKey: login.staffKey, kind: "email", expiresAt: new Date(now + SESSION_TTL_MS), createdAt: new Date(now) });
  });
  return { sessionToken, expiresAt: new Date(now + SESSION_TTL_MS).toISOString(), kind: "email" };
}

const bearer = (header) => /^Bearer ([A-Za-z0-9_-]{40,64})$/.exec(String(header || ""))?.[1] || null;

// The signed-in staff member, checked on the server for every request.
async function authenticate({ db, config, header, now }) {
  const token = bearer(header);
  if (!token) throw new StaffAuthError("SIGN_IN_REQUIRED", 401);
  const snap = await db.collection(SESSIONS).doc(sha(token)).get();
  if (!snap.exists || toMs(snap.data().expiresAt) <= now || !config.staffKeys.has(snap.data().staffKey)) throw new StaffAuthError("SESSION_EXPIRED", 401);
  const s = snap.data();
  // An email session works only while the recovery window is open (and is the owner's only).
  if (s.kind !== "passkey" && config.emailRecovery !== undefined && (!config.emailRecovery || s.staffKey !== config.ownerKey)) throw new StaffAuthError("SESSION_EXPIRED", 401);
  // A passkey session is the owner's only: if the owner address changes, it ends.
  if (s.kind === "passkey" && s.staffKey !== config.ownerKey) throw new StaffAuthError("SESSION_EXPIRED", 401);
  // …and while its passkey exists (a sign-in racing the passkey's deletion leaves no session behind).
  if (s.kind === "passkey" && !(await db.collection(passkey.PASSKEYS).doc(String(s.passkeyId || "-")).get()).exists) throw new StaffAuthError("SESSION_EXPIRED", 401);
  return { sessionId: sha(token), staffKey: s.staffKey, actor: `shop-staff:${s.staffKey.slice(0, 12)}`, owner: Boolean(config.ownerKey) && s.staffKey === config.ownerKey,
    kind: s.kind === "passkey" ? "passkey" : "email", sessionCreatedAt: toMs(s.createdAt) };
}

async function endSession({ db, header }) {
  const token = bearer(header);
  if (token) await db.collection(SESSIONS).doc(sha(token)).delete();
  return { signedOut: true };
}

// Routes /auth/login, /auth/session (POST: start, DELETE: sign out) and a guard for everything after it.
function createAuth({ getDb, sendMail, env = process.env, clock = Date.now, linkPath, log = console,
  loginLimiter = createRateLimiter({ limit: 10, windowMs: 15 * 60 * 1000 }), passkeyLimiter = createRateLimiter({ limit: 30, windowMs: 15 * 60 * 1000 }) } = {}) {
  const router = express.Router();
  const fail = (res, error) => {
    if (error instanceof StaffAuthError) return res.status(error.status).json({ error: error.code });
    log.error("Staff sign-in failed:", error.message);
    return res.status(500).json({ error: "FAILED" });
  };
  const config = () => ownerConfigFrom(env, clock());
  // Which ways to sign in are open now (the page shows the mail form only during a recovery). No account data.
  router.get("/auth/methods", (_req, res) => { const c = config(); return res.json({ passkey: Boolean(c.ownerKey), emailRecovery: c.emailRecovery && Boolean(c.ownerKey) }); });
  const recoveryOnly = (_req, res, next) => (config().emailRecovery ? next() : res.status(404).json({ error: "EMAIL_LOGIN_DISABLED" }));
  router.post("/auth/login", recoveryOnly, async (req, res) => {
    if (!loginLimiter(clientKey(req).key)) return res.status(429).json({ error: "RATE_LIMITED" });
    try {
      await requestLogin({ db: getDb(), config: config(), sendMail, email: req.body?.email, linkPath, now: clock() });
      return res.json({ ok: true }); // the same answer whether or not the address is listed or a mail was sent
    } catch (error) { return fail(res, error); }
  });
  router.post("/auth/session", recoveryOnly, async (req, res) => {
    if (!loginLimiter(clientKey(req).key)) return res.status(429).json({ error: "RATE_LIMITED" });
    try { return res.json(await startSession({ db: getDb(), config: config(), token: req.body?.token, now: clock() })); } catch (error) { return fail(res, error); }
  });
  router.delete("/auth/session", async (req, res) => {
    try { return res.json(await endSession({ db: getDb(), header: req.headers.authorization })); } catch (error) { return fail(res, error); }
  });
  const guard = async (req, res, next) => {
    try {
      req.staff = await authenticate({ db: getDb(), config: config(), header: req.headers.authorization, now: clock() });
      return next();
    } catch (error) { return fail(res, error); }
  };
  // Passkeys (server/shop-passkey.js). Sign-in: rate limited like the mailed link. Settings: signed in (guard).
  const failPasskey = (res, error) => (error instanceof passkey.PasskeyError ? res.status(error.status).json({ error: error.code }) : fail(res, error));
  const route = (fn) => async (req, res) => {
    try { return res.json(await fn(req)); } catch (error) { return failPasskey(res, error); }
  };
  // Their own limiter: passkey sign-ins never use up the mailed link's allowance (the shop shares one address).
  const limited = (req, res, next) => (passkeyLimiter(clientKey(req).key) ? next() : res.status(429).json({ error: "RATE_LIMITED" }));
  const ctx = (req) => ({ db: getDb(), config: config(), sessions: SESSIONS, staff: req.staff, now: clock() });
  router.post("/auth/passkey/login/options", limited, route((req) => passkey.loginOptions(ctx(req))));
  router.post("/auth/passkey/login", limited, route((req) => passkey.login({ ...ctx(req), challengeId: req.body?.challengeId, response: req.body?.response })));
  router.get("/auth/security", guard, route((req) => passkey.security(ctx(req))));
  router.post("/auth/passkey/register/options", guard, route((req) => passkey.registrationOptions(ctx(req))));
  router.post("/auth/passkey/register", guard, route((req) => passkey.registerPasskey({ ...ctx(req), challengeId: req.body?.challengeId, response: req.body?.response,
    name: req.body?.name, sendMail, log })));
  router.delete("/auth/passkeys/:id", guard, route((req) => passkey.deletePasskey({ ...ctx(req), id: req.params.id })));
  router.post("/auth/sessions/revoke", guard, route((req) => passkey.revokeSessions({ ...ctx(req), scope: req.body?.scope })));
  return { router, guard };
}

module.exports = { LOGINS, SESSIONS, LIMITS, LOGIN_TTL_MS, SESSION_TTL_MS, RECOVERY_MAX_MS, StaffAuthError, configFrom, ownerConfigFrom, emailRecoveryOpen, requestLogin, startSession, authenticate,
  endSession, createAuth };
