"use strict";

// 2026-12-02: passkey sign-in of the CEO (server/shop-passkey.js, server/shop-staff-auth.js), with a software authenticator
// (an ES256 key made here, signing exactly as Touch ID / Face ID would): registration only from a fresh mailed-link
// session of the owner, discoverable sign-in with user verification, 30-day sessions, single-use challenges, wrong origin,
// counter, deletion and revocation, and removal of the owner's address ending everything.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { isoCBOR } = require("@simplewebauthn/server/helpers");
const auth = require("./shop-staff-auth");
const passkey = require("./shop-passkey");

const OWNER = "ceo@example.com";
const STAFF = "staff@example.com";
// A recovery window is open in these tests (registration needs a mailed-link session); without it see the 2026-12-04 tests.
const RECOVERY_UNTIL = new Date(Date.now() + 60 * 60 * 1000).toISOString();
const ENV = { COFFEE_SUBSCRIPTION_FULFILLMENT_ENABLED: "true", SHOP_STAFF_EMAILS: `${OWNER},${STAFF}`, SHOP_OWNER_EMAIL: OWNER, SHOP_EMAIL_RECOVERY_UNTIL: RECOVERY_UNTIL };
const ORIGIN = "https://coffee.ryuge.biz";
const sha = (v) => crypto.createHash("sha256").update(String(v)).digest("hex");
const b64u = (b) => Buffer.from(b).toString("base64url");
const T0 = Date.parse("2026-12-02T01:00:00Z");

// A Firestore stand-in: docs, equality queries, transactions.
function fakeDb() {
  const store = new Map();
  const ref = (name, id) => ({
    id, key: `${name}/${id}`,
    get: async () => snap(name, id),
    create: async (v) => { if (store.has(`${name}/${id}`)) throw new Error("ALREADY_EXISTS"); store.set(`${name}/${id}`, v); },
    update: async (v) => { store.set(`${name}/${id}`, { ...store.get(`${name}/${id}`), ...v }); },
    delete: async () => { store.delete(`${name}/${id}`); },
  });
  const snap = (name, id) => ({ id, exists: store.has(`${name}/${id}`), data: () => store.get(`${name}/${id}`), ref: ref(name, id) });
  const ms = (v) => (v instanceof Date ? v.getTime() : v);
  const match = (x, op, v) => (op === "<" ? ms(x) < ms(v) : x === v);
  const query = (name, filters) => ({
    where: (f, op, v) => query(name, [...filters, [f, op, v]]),
    limit: () => query(name, filters),
    get: async () => ({ docs: [...store.keys()].filter((k) => k.startsWith(`${name}/`)).map((k) => snap(name, k.slice(name.length + 1)))
      .filter((s) => filters.every(([f, op, v]) => match(s.data()[f], op, v))) }),
  });
  return {
    store,
    collection: (name) => ({ doc: (id) => ref(name, id), where: (f, op, v) => query(name, [[f, op, v]]) }),
    hold: null, // a test can pause a transaction's read of one document (to commit two transactions in reverse order)
    async runTransaction(fn) {
      const writes = [];
      const tx = { get: async (r) => { if (this.hold) await this.hold(r.key); return r.get(); }, create: (r, v) => writes.push(() => r.create(v)), update: (r, v) => writes.push(() => r.update(v)),
        delete: (r) => writes.push(() => r.delete()), set: (r, v) => writes.push(() => store.set(r.key, v)) };
      const out = await fn(tx);
      for (const w of writes) await w();
      return out;
    },
  };
}

// A software authenticator for one credential.
function authenticator(rpId = "coffee.ryuge.biz") {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const credId = crypto.randomBytes(16);
  let counter = 0;
  const rpHash = crypto.createHash("sha256").update(rpId).digest();
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  return {
    id: b64u(credId),
    register(challenge, origin = ORIGIN) {
      const cose = isoCBOR.encode(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, "base64url")], [-3, Buffer.from(jwk.y, "base64url")]]));
      const authData = Buffer.concat([rpHash, Buffer.from([0x45]), u32(0), Buffer.alloc(16), Buffer.from([0, credId.length]), credId, Buffer.from(cose)]);
      const attestationObject = isoCBOR.encode(new Map([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
      const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge, origin }));
      return { id: b64u(credId), rawId: b64u(credId), type: "public-key", clientExtensionResults: {},
        response: { clientDataJSON: b64u(clientDataJSON), attestationObject: b64u(attestationObject), transports: ["internal"] } };
    },
    login(challenge, { origin = ORIGIN, setCounter } = {}) {
      counter = setCounter ?? counter + 1;
      const authData = Buffer.concat([rpHash, Buffer.from([0x05]), u32(counter)]);
      const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin }));
      const signature = crypto.sign("sha256", Buffer.concat([authData, crypto.createHash("sha256").update(clientDataJSON).digest()]), privateKey);
      return { id: b64u(credId), rawId: b64u(credId), type: "public-key", clientExtensionResults: {},
        response: { clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(authData), signature: b64u(signature), userHandle: null } };
    },
  };
}

// A mailed-link session for an address, as startSession makes it.
async function emailSession(db, email, now, env = ENV) {
  const token = crypto.randomBytes(32).toString("base64url");
  await db.collection(auth.LOGINS).doc(sha(token)).create({ staffKey: sha(email), expiresAt: new Date(now + 60000), usedAt: null, createdAt: new Date(now) });
  const s = await auth.startSession({ db, config: auth.ownerConfigFrom(env), token, now });
  return `Bearer ${s.sessionToken}`;
}
const who = (db, header, now, env = ENV) => auth.authenticate({ db, config: auth.ownerConfigFrom(env), header, now });
const ctx = async (db, header, now, env = ENV) => ({ db, config: auth.ownerConfigFrom(env), sessions: auth.SESSIONS, staff: await who(db, header, now, env), now });

async function registerOwner(db, dev, now = T0) {
  const header = await emailSession(db, OWNER, now);
  const o = await passkey.registrationOptions(await ctx(db, header, now));
  await passkey.registerPasskey({ ...(await ctx(db, header, now)), challengeId: o.challengeId, response: dev.register(o.options.challenge), name: "MacBook" });
  return header;
}
async function signIn(db, dev, now, opts) {
  const o = await passkey.loginOptions({ db, config: auth.ownerConfigFrom(ENV), now });
  return passkey.login({ db, config: auth.ownerConfigFrom(ENV), sessions: auth.SESSIONS, challengeId: o.challengeId, response: dev.login(o.options.challenge, opts), now });
}

test("config: the owner must be a listed staff member; relying party coffee.ryuge.biz", () => {
  const c = auth.ownerConfigFrom(ENV);
  assert.equal(c.ownerKey, sha(OWNER));
  assert.deepEqual(c.passkey, { rpId: "coffee.ryuge.biz", origins: ["https://coffee.ryuge.biz"] });
  assert.equal(auth.ownerConfigFrom({ ...ENV, SHOP_OWNER_EMAIL: "other@example.com" }).ownerKey, null);
  assert.equal(auth.ownerConfigFrom({ ...ENV, SHOP_OWNER_EMAIL: "" }).ownerKey, null, "the default owner is not listed here");
  // Unset: the shop's contact address is the owner, only when it is a listed staff address.
  const shop = "ryugecoffee@gmail.com";
  assert.equal(auth.ownerConfigFrom({ ...ENV, SHOP_OWNER_EMAIL: undefined, SHOP_STAFF_EMAILS: `${shop},${STAFF}` }).ownerKey, sha(shop));
  assert.equal(auth.ownerConfigFrom({ ...ENV, SHOP_OWNER_EMAIL: undefined, SHOP_STAFF_EMAILS: STAFF }).ownerKey, null);
  // An http origin other than localhost is never accepted.
  assert.deepEqual(auth.ownerConfigFrom({ ...ENV, PASSKEY_ORIGINS: "http://evil.example,https://coffee.ryuge.biz" }).passkey.origins, ["https://coffee.ryuge.biz"]);
});

test("registration: owner only, from a mailed-link session under 15 minutes old", async () => {
  const db = fakeDb();
  // 2026-12-04: a mailed link (recovery) is the CEO's only; another listed address gets no session at all.
  await assert.rejects(emailSession(db, STAFF, T0), /LOGIN_LINK_INVALID/);
  const owner = await emailSession(db, OWNER, T0);
  await assert.rejects(passkey.registrationOptions(await ctx(db, owner, T0 + 16 * 60000)), /REAUTH_REQUIRED/);
  const dev = authenticator();
  await registerOwner(db, dev);
  // A passkey session may not add another passkey.
  const s = await signIn(db, dev, T0 + 1000);
  await assert.rejects(passkey.registrationOptions(await ctx(db, `Bearer ${s.sessionToken}`, T0 + 2000)), /REAUTH_REQUIRED/);
  // The same credential cannot be registered twice (excluded, and refused if sent anyway).
  const again = await emailSession(db, OWNER, T0);
  const o = await passkey.registrationOptions(await ctx(db, again, T0));
  assert.deepEqual(o.options.excludeCredentials.map((c) => c.id), [dev.id]);
  assert.equal(o.options.authenticatorSelection.userVerification, "required");
  await assert.rejects(passkey.registerPasskey({ ...(await ctx(db, again, T0)), challengeId: o.challengeId, response: dev.register(o.options.challenge) }), /PASSKEY_ALREADY_REGISTERED/);
});

test("sign-in: a 30-day owner session, kept after the tab closes; challenges are single use; wrong origin refused", async () => {
  const db = fakeDb();
  const dev = authenticator();
  await registerOwner(db, dev);
  const s = await signIn(db, dev, T0 + 1000);
  assert.equal(s.kind, "passkey");
  assert.equal(Date.parse(s.expiresAt) - (T0 + 1000), 30 * 24 * 3600 * 1000);
  const me = await who(db, `Bearer ${s.sessionToken}`, T0 + 29 * 24 * 3600 * 1000);
  assert.deepEqual([me.owner, me.kind], [true, "passkey"]);
  await assert.rejects(who(db, `Bearer ${s.sessionToken}`, T0 + 31 * 24 * 3600 * 1000), /SESSION_EXPIRED/);
  // Replaying a used challenge.
  const o = await passkey.loginOptions({ db, config: auth.ownerConfigFrom(ENV), now: T0 });
  const response = dev.login(o.options.challenge);
  await passkey.login({ db, config: auth.ownerConfigFrom(ENV), sessions: auth.SESSIONS, challengeId: o.challengeId, response, now: T0 });
  await assert.rejects(passkey.login({ db, config: auth.ownerConfigFrom(ENV), sessions: auth.SESSIONS, challengeId: o.challengeId, response, now: T0 }), /PASSKEY_CHALLENGE_INVALID/);
  // Expired challenge, another site's origin, an unknown key, a counter going back.
  const late = await passkey.loginOptions({ db, config: auth.ownerConfigFrom(ENV), now: T0 });
  await assert.rejects(passkey.login({ db, config: auth.ownerConfigFrom(ENV), sessions: auth.SESSIONS, challengeId: late.challengeId, response: dev.login(late.options.challenge), now: T0 + 6 * 60000 }), /PASSKEY_CHALLENGE_INVALID/);
  await assert.rejects(signIn(db, dev, T0, { origin: "https://ryuge-coffee.example" }), /PASSKEY_NOT_VERIFIED/);
  await assert.rejects(signIn(db, authenticator(), T0), /PASSKEY_UNKNOWN/);
  await assert.rejects(signIn(db, dev, T0, { setCounter: 1 }), /PASSKEY_NOT_VERIFIED/);
});

test("the owner's address removed or changed: passkey sign-in and its sessions end at once", async () => {
  const db = fakeDb();
  const dev = authenticator();
  await registerOwner(db, dev);
  const s = await signIn(db, dev, T0);
  const header = `Bearer ${s.sessionToken}`;
  await assert.rejects(who(db, header, T0, { ...ENV, SHOP_STAFF_EMAILS: STAFF }), /SESSION_EXPIRED/);
  await assert.rejects(who(db, header, T0, { ...ENV, SHOP_OWNER_EMAIL: STAFF }), /SESSION_EXPIRED/);
  const o = await passkey.loginOptions({ db, config: auth.ownerConfigFrom(ENV), now: T0 });
  await assert.rejects(passkey.login({ db, config: auth.ownerConfigFrom({ ...ENV, SHOP_OWNER_EMAIL: STAFF }), sessions: auth.SESSIONS, challengeId: o.challengeId,
    response: dev.login(o.options.challenge), now: T0 }), /PASSKEY_UNKNOWN/);
  await assert.rejects(passkey.loginOptions({ db, config: auth.ownerConfigFrom({ ...ENV, SHOP_OWNER_EMAIL: "" }), now: T0 }), /PASSKEY_DISABLED/);
});

test("settings: list, delete a passkey (its sessions end), sign out every other device; no one else has a session", async () => {
  const db = fakeDb();
  const dev = authenticator();
  const emailHeader = await registerOwner(db, dev);
  const a = await signIn(db, dev, T0);
  const b = await signIn(db, dev, T0 + 1);
  const view = await passkey.security(await ctx(db, `Bearer ${a.sessionToken}`, T0 + 2));
  assert.equal(view.passkeys.length, 1);
  assert.equal(view.passkeys[0].name, "MacBook");
  assert.equal(view.sessions.filter((x) => x.current).length, 1);
  assert.equal(JSON.stringify(view).includes(OWNER), false, "no address in the answer");
  await assert.rejects(emailSession(db, STAFF, T0), /LOGIN_LINK_INVALID/, "no staff session to change anything with");
  // Others: b and the mailed-link session end, a stays.
  const r = await passkey.revokeSessions({ ...(await ctx(db, `Bearer ${a.sessionToken}`, T0 + 3)), scope: "others" });
  assert.equal(r.sessionsEnded, 2);
  await assert.rejects(who(db, `Bearer ${b.sessionToken}`, T0 + 4), /SESSION_EXPIRED/);
  await assert.rejects(who(db, emailHeader, T0 + 4), /SESSION_EXPIRED/);
  const d = await passkey.deletePasskey({ ...(await ctx(db, `Bearer ${a.sessionToken}`, T0 + 5)), id: view.passkeys[0].id });
  assert.deepEqual([d.deleted, d.endedCurrent], [true, true]);
  await assert.rejects(who(db, `Bearer ${a.sessionToken}`, T0 + 6), /SESSION_EXPIRED/);
  await assert.rejects(signIn(db, dev, T0 + 7), /PASSKEY_UNKNOWN/);
  // The mailed link still works (recovery).
  const back = await emailSession(db, OWNER, T0 + 8);
  assert.equal((await who(db, back, T0 + 9)).kind, "email");
});

test("every sign-in link opens coffee.ryuge.biz/admin, whatever SITE_URL the customer mails use (2026-12-04)", async () => {
  const sent = [];
  const env = { ...ENV, SITE_URL: "https://ryuge.biz" };
  for (const email of [OWNER, STAFF]) {
    await auth.requestLogin({ db: fakeDb(), config: auth.ownerConfigFrom(env), sendMail: async (m) => sent.push(m), email, linkPath: "/admin", now: T0 });
  }
  assert.equal(sent.length, 1, "the CEO's address only (recovery)");
  assert.match(sent[0].text, /https:\/\/coffee\.ryuge\.biz\/admin#login=/);
  assert.ok(sent.every((m) => !/https:\/\/ryuge\.biz/.test(m.text)), "never the old address");
});

test("a new passkey is announced to the owner by mail; expired sign-in records are swept as sign-ins happen", async () => {
  const db = fakeDb();
  const dev = authenticator();
  const mails = [];
  const header = await emailSession(db, OWNER, T0);
  const o = await passkey.registrationOptions(await ctx(db, header, T0));
  await passkey.registerPasskey({ ...(await ctx(db, header, T0)), challengeId: o.challengeId, response: dev.register(o.options.challenge), name: "iPhone",
    sendMail: async (m) => mails.push(m) });
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, OWNER);
  assert.match(mails[0].text, /iPhone/);
  // A mail failure never undoes the registration.
  const dev2 = authenticator();
  const header2 = await emailSession(db, OWNER, T0);
  const o2 = await passkey.registrationOptions(await ctx(db, header2, T0));
  const r = await passkey.registerPasskey({ ...(await ctx(db, header2, T0)), challengeId: o2.challengeId, response: dev2.register(o2.options.challenge),
    sendMail: async () => { throw new Error("SMTP down"); }, log: { error() {} } });
  assert.equal(r.registered, true);
  // Unused challenges older than 5 minutes are gone after a later sign-in starts.
  await passkey.loginOptions({ db, config: auth.ownerConfigFrom(ENV), now: T0 });
  await passkey.loginOptions({ db, config: auth.ownerConfigFrom(ENV), now: T0 + 10 * 60000 });
  const left = [...db.store.keys()].filter((k) => k.startsWith(`${passkey.CHALLENGES}/`));
  assert.equal(left.length, 1, "only the newest, still valid challenge remains");
  assert.equal(JSON.stringify(await passkey.security(await ctx(db, header, T0))).includes(OWNER), false);
});

test("Jennifer finding 2: two sign-ins committing in reverse counter order never move the counter back; the late one fails closed", async () => {
  const db = fakeDb();
  const dev = authenticator();
  await registerOwner(db, dev);
  await signIn(db, dev, T0); // counter 1 stored
  const config = auth.ownerConfigFrom(ENV);
  const oA = await passkey.loginOptions({ db, config, now: T0 });
  const oB = await passkey.loginOptions({ db, config, now: T0 });
  const respA = dev.login(oA.options.challenge); // counter 2
  const respB = dev.login(oB.options.challenge); // counter 3
  // A's commit (counter 2) waits until B's commit (counter 3) is done: the reverse order.
  let releaseA; const aWaits = new Promise((r) => { releaseA = r; });
  let firstPasskeyRead = true;
  db.hold = async (key) => {
    if (key.startsWith(`${passkey.PASSKEYS}/`) && firstPasskeyRead) { firstPasskeyRead = false; await aWaits; }
  };
  const a = passkey.login({ db, config, sessions: auth.SESSIONS, challengeId: oA.challengeId, response: respA, now: T0 });
  await new Promise((r) => setTimeout(r, 50));
  const b = await passkey.login({ db, config, sessions: auth.SESSIONS, challengeId: oB.challengeId, response: respB, now: T0 });
  assert.equal(b.kind, "passkey");
  releaseA();
  await assert.rejects(a, /PASSKEY_NOT_VERIFIED/);
  db.hold = null;
  const stored = [...db.store.entries()].find(([k]) => k.startsWith(`${passkey.PASSKEYS}/`))[1];
  assert.equal(stored.counter, 3, "the higher counter stays");
  const sessionsMade = [...db.store.keys()].filter((k) => k.startsWith(`${auth.SESSIONS}/`) && db.store.get(k).kind === "passkey").length;
  assert.equal(sessionsMade, 2, "only the first sign-in and B made a session");
});
