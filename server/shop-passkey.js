"use strict";

// パスキー（WebAuthn: Mac の Touch ID・iPhone の Face ID）で管理画面にログイン (2026-12-02).
//
// Who: the CEO only — the address in SHOP_OWNER_EMAIL, which must also be listed in SHOP_STAFF_EMAILS. Other staff keep the
// mailed link. Removing the address from either list ends every session at once (checked on each request, as before).
// Registering: only from a session started by the mailed link less than 15 minutes ago (the existing proof of identity),
// never from a passkey session, so a stolen passkey session cannot add another passkey.
// Signing in: a discoverable passkey with user verification required (Touch ID / Face ID / device PIN). The server keeps
// a single-use challenge (5 minutes, its SHA-256 as the id); the signature counter must not go back.
// Session: 30 days at most (SESSION_TTL_MS), kept by the browser across closed tabs; stored on the server as its SHA-256.
// Signing out ends it on the server; 「ほかの端末をすべてログアウト」 and deleting a passkey end the sessions made with it.
// The mailed link stays as the recovery route (lost device), unchanged: 15 minutes, once, a 2-hour session.
// Relying party: coffee.ryuge.biz (PASSKEY_RP_ID / PASSKEY_ORIGINS override it, e.g. for a staging host).
// Records: shopPasskeys/{sha256(credential id)} (public key, counter, device label; nothing secret), shopPasskeyChallenges.

const crypto = require("node:crypto");
const { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } = require("@simplewebauthn/server");

const PASSKEYS = "shopPasskeys";
const CHALLENGES = "shopPasskeyChallenges";
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const PASSKEY_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const REAUTH_WINDOW_MS = 15 * 60 * 1000;
const MAX_PASSKEYS = 10;
const DEFAULT_RP_ID = "coffee.ryuge.biz";

const sha = (v) => crypto.createHash("sha256").update(String(v)).digest("hex");
const toMs = (v) => (v?.toMillis ? v.toMillis() : v instanceof Date ? v.getTime() : Number(v || 0));
const b64u = (bytes) => Buffer.from(bytes).toString("base64url");
const fromB64u = (s) => new Uint8Array(Buffer.from(String(s), "base64url"));

class PasskeyError extends Error { constructor(code, status = 400) { super(code); this.code = code; this.status = status; } }
const fail = (code, status = 400) => { throw new PasskeyError(code, status); };

function passkeyConfig(env = process.env) {
  const rpId = String(env.PASSKEY_RP_ID || DEFAULT_RP_ID).trim().toLowerCase();
  const origins = String(env.PASSKEY_ORIGINS || `https://${rpId}`).split(",").map((o) => o.trim().replace(/\/+$/, "")).filter((o) => /^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(o) || /^http:\/\/localhost(:\d+)?$/.test(o));
  return { rpId, origins };
}

const ownerOnly = (staff) => { if (!staff?.owner) fail("OWNER_ONLY", 403); };

async function takeChallenge(db, challengeId, purpose, now) {
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(String(challengeId || ""))) fail("PASSKEY_CHALLENGE_INVALID", 401);
  const ref = db.collection(CHALLENGES).doc(sha(challengeId));
  // Single use: read and delete together.
  const c = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    tx.delete(ref);
    return snap.data();
  });
  if (!c || c.purpose !== purpose || toMs(c.expiresAt) <= now) fail("PASSKEY_CHALLENGE_INVALID", 401);
  return c;
}
async function putChallenge(db, data, now) {
  const challengeId = crypto.randomBytes(32).toString("base64url");
  await db.collection(CHALLENGES).doc(sha(challengeId)).create({ ...data, expiresAt: new Date(now + CHALLENGE_TTL_MS), createdAt: new Date(now) });
  return challengeId;
}

const label = (v) => [...String(v || "")].filter((c) => c.charCodeAt(0) >= 32 && c !== "<" && c !== ">").join("").trim().slice(0, 40) || "パスキー";

// ---- Registration (signed in by the mailed link, owner, within 15 minutes) ------------------------------------------
async function registrationOptions({ db, config, staff, now }) {
  ownerOnly(staff);
  if (staff.kind !== "email" || now - staff.sessionCreatedAt > REAUTH_WINDOW_MS) fail("REAUTH_REQUIRED", 403);
  const existing = (await db.collection(PASSKEYS).where("staffKey", "==", staff.staffKey).limit(MAX_PASSKEYS + 1).get()).docs.map((d) => d.data());
  if (existing.length >= MAX_PASSKEYS) fail("TOO_MANY_PASSKEYS", 409);
  const options = await generateRegistrationOptions({
    rpName: "龍華珈琲 管理画面", rpID: config.passkey.rpId, userName: "ryuge-ceo", userDisplayName: "龍華珈琲 CEO",
    userID: new Uint8Array(Buffer.from(staff.staffKey.slice(0, 32), "hex")), attestationType: "none",
    excludeCredentials: existing.map((p) => ({ id: p.credentialId, transports: p.transports || [] })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  const challengeId = await putChallenge(db, { purpose: "register", challenge: options.challenge, staffKey: staff.staffKey, sessionId: staff.sessionId }, now);
  return { challengeId, options };
}

async function registerPasskey({ db, config, staff, challengeId, response, name, now, sendMail = null, log = console }) {
  ownerOnly(staff);
  if (staff.kind !== "email" || now - staff.sessionCreatedAt > REAUTH_WINDOW_MS) fail("REAUTH_REQUIRED", 403);
  const c = await takeChallenge(db, challengeId, "register", now);
  if (c.staffKey !== staff.staffKey || c.sessionId !== staff.sessionId) fail("PASSKEY_CHALLENGE_INVALID", 401);
  let verification;
  try {
    verification = await verifyRegistrationResponse({ response, expectedChallenge: c.challenge, expectedOrigin: config.passkey.origins,
      expectedRPID: config.passkey.rpId, requireUserVerification: true });
  } catch { fail("PASSKEY_NOT_VERIFIED", 400); }
  if (!verification?.verified || !verification.registrationInfo) fail("PASSKEY_NOT_VERIFIED", 400);
  const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
  const id = sha(credential.id);
  await db.collection(PASSKEYS).doc(id).create({ credentialId: credential.id, publicKey: b64u(credential.publicKey), counter: credential.counter,
    transports: Array.isArray(credential.transports) ? credential.transports.slice(0, 6) : [], staffKey: staff.staffKey, name: label(name),
    deviceType: credentialDeviceType || null, backedUp: credentialBackedUp === true, createdAt: new Date(now), lastUsedAt: null })
    .catch(() => fail("PASSKEY_ALREADY_REGISTERED", 409));
  // The owner is told by mail of every new passkey (someone with access to the mailbox could otherwise add one unseen).
  if (sendMail && config.ownerEmail) {
    const at = new Date(now).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });
    await sendMail({ to: config.ownerEmail, subject: "【龍華珈琲】管理画面に新しいパスキーが登録されました",
      text: [`管理画面に新しいパスキー（${label(name)}）が登録されました（${at}）。`, "",
        "お心当たりがない場合は、メールのログインリンクで管理画面にログインし、「認証・設定」でそのパスキーを削除し、",
        "「ほかの端末をすべてログアウト」を押してください。"].join("\n") })
      .catch(() => log.error("Passkey notice mail failed")); // no provider text: it may name the address
  }
  return { registered: true, passkey: { id: id.slice(0, 16), name: label(name) } };
}

// ---- Sign-in (no session yet) -------------------------------------------------------------------------------------
// Expired sign-in records are removed as sign-ins happen (a few at a time, one indexed range query): no TTL policy or
// scheduler is needed, and nothing is kept past its use.
async function sweepExpired(db, now) {
  for (const name of [CHALLENGES, "shopStaffLogins"]) {
    try {
      const old = (await db.collection(name).where("expiresAt", "<", new Date(now)).limit(20).get()).docs;
      await Promise.all(old.map((d) => d.ref.delete()));
    } catch { /* best effort: never blocks a sign-in */ }
  }
}

async function loginOptions({ db, config, now }) {
  if (!config.ownerKey) fail("PASSKEY_DISABLED", 404);
  await sweepExpired(db, now);
  const options = await generateAuthenticationOptions({ rpID: config.passkey.rpId, userVerification: "required", allowCredentials: [] });
  const challengeId = await putChallenge(db, { purpose: "login", challenge: options.challenge }, now);
  return { challengeId, options };
}

async function login({ db, config, sessions, challengeId, response, now }) {
  if (!config.ownerKey) fail("PASSKEY_DISABLED", 404);
  const c = await takeChallenge(db, challengeId, "login", now);
  if (!response || typeof response.id !== "string" || !/^[A-Za-z0-9_-]{16,1400}$/.test(response.id)) fail("PASSKEY_NOT_VERIFIED", 401);
  const ref = db.collection(PASSKEYS).doc(sha(response.id));
  const snap = await ref.get();
  if (!snap.exists) fail("PASSKEY_UNKNOWN", 401);
  const p = snap.data();
  // Only the owner, and only while the owner's address is still listed.
  if (p.staffKey !== config.ownerKey || !config.staffKeys.has(p.staffKey)) fail("PASSKEY_UNKNOWN", 401);
  let verification;
  try {
    verification = await verifyAuthenticationResponse({ response, expectedChallenge: c.challenge, expectedOrigin: config.passkey.origins,
      expectedRPID: config.passkey.rpId, requireUserVerification: true,
      credential: { id: p.credentialId, publicKey: fromB64u(p.publicKey), counter: p.counter || 0, transports: p.transports || [] } });
  } catch { fail("PASSKEY_NOT_VERIFIED", 401); }
  if (!verification?.verified) fail("PASSKEY_NOT_VERIFIED", 401);
  const sessionToken = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(now + PASSKEY_SESSION_TTL_MS);
  const newCounter = verification.authenticationInfo.newCounter;
  await db.runTransaction(async (tx) => {
    // Checked again inside the transaction: the same key of the same owner, and a counter that only goes up. Two sign-ins
    // verified against the same stored counter cannot both move it, and a lower counter never overwrites a higher one.
    const again = await tx.get(ref);
    if (!again.exists) fail("PASSKEY_UNKNOWN", 401);
    const cur = again.data();
    if (cur.staffKey !== p.staffKey || cur.staffKey !== config.ownerKey || cur.credentialId !== p.credentialId || cur.publicKey !== p.publicKey) fail("PASSKEY_UNKNOWN", 401);
    const stored = Number.isSafeInteger(cur.counter) ? cur.counter : 0;
    if (!Number.isSafeInteger(newCounter) || ((stored > 0 || newCounter > 0) && newCounter <= stored)) fail("PASSKEY_NOT_VERIFIED", 401);
    tx.update(ref, { counter: newCounter, lastUsedAt: new Date(now) });
    tx.create(db.collection(sessions).doc(sha(sessionToken)), { staffKey: p.staffKey, kind: "passkey", passkeyId: ref.id, expiresAt, createdAt: new Date(now) });
  });
  return { sessionToken, expiresAt: expiresAt.toISOString(), kind: "passkey" };
}

// ---- 認証・設定 ---------------------------------------------------------------------------------------------------
// The account's sessions, ended ones deleted on the way (mailed-link sessions of 2 hours would otherwise pile up and hide
// a live 30-day one past the query's limit).
async function liveSessions(db, sessions, staffKey, now) {
  for (;;) {
    const docs = (await db.collection(sessions).where("staffKey", "==", staffKey).limit(300).get()).docs;
    const ended = docs.filter((d) => toMs(d.data().expiresAt) <= now);
    await Promise.all(ended.map((d) => d.ref.delete()));
    if (docs.length < 300 || ended.length === 0) return docs.filter((d) => toMs(d.data().expiresAt) > now);
  }
}

async function security({ db, config, sessions, staff, now }) {
  const [keys, liveDocs] = await Promise.all([
    staff.owner ? db.collection(PASSKEYS).where("staffKey", "==", staff.staffKey).limit(MAX_PASSKEYS + 5).get() : null,
    liveSessions(db, sessions, staff.staffKey, now),
  ]);
  const live = { docs: liveDocs };
  return {
    owner: staff.owner, sessionKind: staff.kind, rpId: config.passkey.rpId, passkeyEnabled: Boolean(config.ownerKey),
    canRegister: staff.owner && staff.kind === "email" && now - staff.sessionCreatedAt <= REAUTH_WINDOW_MS,
    passkeys: keys ? keys.docs.map((d) => { const p = d.data(); return { id: d.id.slice(0, 16), name: p.name, deviceType: p.deviceType, backedUp: p.backedUp,
      createdAt: toMs(p.createdAt), lastUsedAt: p.lastUsedAt ? toMs(p.lastUsedAt) : null }; }) : [],
    sessions: live.docs.map((d) => ({ id: d.id.slice(0, 12), kind: d.data().kind || "email", createdAt: toMs(d.data().createdAt), expiresAt: toMs(d.data().expiresAt),
      current: d.id === staff.sessionId })).filter((s) => s.expiresAt > now).sort((a, b) => b.createdAt - a.createdAt),
  };
}

async function deletePasskey({ db, sessions, staff, id }) {
  ownerOnly(staff);
  if (!/^[a-f0-9]{16}$/.test(String(id || ""))) fail("PASSKEY_UNKNOWN", 404);
  const mine = (await db.collection(PASSKEYS).where("staffKey", "==", staff.staffKey).limit(MAX_PASSKEYS + 5).get()).docs.find((d) => d.id.startsWith(id));
  if (!mine) fail("PASSKEY_UNKNOWN", 404);
  const made = (await db.collection(sessions).where("passkeyId", "==", mine.id).limit(200).get()).docs;
  await Promise.all([mine.ref.delete(), ...made.map((d) => d.ref.delete())]);
  return { deleted: true, sessionsEnded: made.length, endedCurrent: made.some((d) => d.id === staff.sessionId) };
}

async function revokeSessions({ db, sessions, staff, scope, now }) {
  ownerOnly(staff);
  if (!["others", "all"].includes(scope)) fail("INVALID_SCOPE");
  // Every live session (expired ones are removed first), however many there were.
  const all = await liveSessions(db, sessions, staff.staffKey, now);
  const ended = all.filter((d) => scope === "all" || d.id !== staff.sessionId);
  await Promise.all(ended.map((d) => d.ref.delete()));
  return { sessionsEnded: ended.length, endedCurrent: scope === "all" };
}

module.exports = { PASSKEYS, CHALLENGES, PASSKEY_SESSION_TTL_MS, REAUTH_WINDOW_MS, MAX_PASSKEYS, DEFAULT_RP_ID, PasskeyError, passkeyConfig,
  registrationOptions, registerPasskey, loginOptions, login, security, deletePasskey, revokeSessions };
