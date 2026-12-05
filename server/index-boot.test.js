"use strict";

// 2026-12-05: the payment server starts (server/index.js loads, every route is mounted, nothing is used before it exists).
// Runs the real entry point with throwaway credentials and no network use: it is stopped within seconds of answering,
// before any timer reaches Firestore, Stripe or the mail account. Never production credentials.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const path = require("node:path");
const { spawn } = require("node:child_process");

test("server/index.js starts and answers; /order-complete answers without a payment id and sends nothing", async () => {
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const port = 39000 + Math.floor(Math.random() * 2000);
  const env = { PATH: process.env.PATH, PORT: String(port), STRIPE_SECRET_KEY: "sk_test_boot_only", FIREBASE_PROJECT_ID: "demo-boot-test",
    FIREBASE_CLIENT_EMAIL: "boot@demo-boot-test.iam.gserviceaccount.com", FIREBASE_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }),
    EMAIL_USER: "", EMAIL_PASS: "", MCP_ENABLED: "false" };
  const child = spawn(process.execPath, [path.join(__dirname, "index.js")], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  try {
    const started = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 8000);
      child.stdout.on("data", () => { if (out.includes(`Server running on port ${port}`)) { clearTimeout(timer); resolve(true); } });
      child.on("exit", () => { clearTimeout(timer); resolve(false); });
    });
    assert.ok(started, `the server did not start:\n${out.slice(0, 2000)}`);
    const home = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(await home.text(), "Ryuge server is running");
    const done = await fetch(`http://127.0.0.1:${port}/order-complete`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items: [] }) });
    assert.deepEqual([done.status, await done.json()], [200, { ok: true }]);
    assert.doesNotMatch(out, /ReferenceError|TypeError|before initialization/);
  } finally {
    child.kill("SIGKILL");
  }
});
