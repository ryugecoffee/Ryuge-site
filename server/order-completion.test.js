"use strict";

// 2026-12-16: メールを送信せずに対応完了 (server/order-completion.js), the parts that need no Firestore. The emulator test
// (server/order-completion-emulator.test.js) covers the records, the lists, "no mail" and "once" on real transactions.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const oc = require("./order-completion");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");

test("the approved completions are exactly the three orders the CEO named (2026-12-16)", () => {
  assert.deepEqual(oc.APPROVED_COMPLETIONS.map((c) => c.ref), ["R-2EHK2W1Y", "R-3C7CW5FG", "R-08SIWGIX"]);
  for (const c of oc.APPROVED_COMPLETIONS) assert.match(c.note, /メール送信なし/);
});

test("nothing in the completion can send a mail: no sender, no mail module call, no resend", () => {
  const src = read("server", "order-completion.js").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(src, /sendMail|deliver\(|processOrder|requestResend|sendShippedMail|shipOrderAndNotify|nodemailer/);
  // The admin route and the MCP tool get no mail sender either.
  assert.match(read("server", "coffee-subscription-fulfillment.js"), /require\("\.\/order-completion"\)\.addRoutes\(router, \{ getDb, clock, log \}\);/);
  const mcp = read("server", "mcp-tools.js");
  const branch = mcp.slice(mcp.indexOf('if (name === "complete_orders") {'), mcp.indexOf("if (tool.shipping) {"));
  assert.doesNotMatch(branch, /sendMail|orderMails/);
  assert.ok(require("./mcp-tools").TOOLS.some((t) => t.name === "complete_orders" && t.write === true));
});

test("payments, sales and stock are never written by the completion", () => {
  const src = read("server", "order-completion.js");
  const writes = [...src.matchAll(/tx\.(update|create|set)\(([^,]+),/g)].map((m) => m[2].trim());
  assert.deepEqual([...new Set(writes)].sort(), ["db.collection(notice.MAILS).doc(`order_${orderId}`)", "doneRef", "mailsRef", "opRef", "orderRef"].sort());
  // The order is written only in its fulfillment.
  assert.match(src, /tx\.update\(orderRef, \{ fulfillment \}\);/);
  assert.doesNotMatch(src, /inventory|stripe|"amount|status: "refunded"/i);
});

test("after deploy the approved list runs once, before the sweep; the admin page and the notices panel offer the action", () => {
  const index = read("server", "index.js");
  assert.ok(index.indexOf("applyApprovedCompletions(db)") > 0 && index.indexOf("applyApprovedCompletions(db)") < index.indexOf("await orderMails.sweep({ findMissing: true });"));
  for (const f of ["OrderShippingPanel.jsx", "OrderNoticePanel.jsx"]) assert.match(read("src", "components", f), /<CompleteWithoutMailButton order=\{o\}/);
  assert.match(read("src", "components", "CompleteWithoutMailButton.jsx"), />メールを送信せずに対応完了</);
  // 確認済み no longer refuses an order with no notice record.
  const mails = read("server", "order-mails.js");
  const checked = mails.slice(mails.indexOf("async function markChecked"), mails.indexOf("// Approved resends (APPROVED_RESENDS)"));
  assert.match(checked, /if \(!orderSnap\.exists\) throw new OrderMailError\("UNKNOWN_ORDER", 404\);/);
  assert.match(checked, /tx\.create\(ref, \{ \.\.\.next, open: isOpen\(next\) \}\);/);
});
