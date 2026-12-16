"use strict";

// 発送をチャットで完結する（CEO 2026-12-05）: the shipping work the admin page does, for ChatGPT (server/mcp-tools.js) and
// RYUGE Company (its Jennifer calls the same MCP tools over the same CEO-approved connection). One module, so both say and
// do exactly the same. It adds no new way to ship: every change is the admin page's own code —
//   ship          order-fulfillment.shipOrderAndNotify / coffee-subscription-fulfillment.shipShipmentAndNotify
//                 (state checked in a transaction, once per request id, the customer's mail claimed in the same transaction)
//   add tracking  order-fulfillment.addTrackingAndNotify (an order already shipped; its own once-only mail)
//   resend        order-fulfillment.resendOrderMail (only a mail recorded as failed, once)
//   notices       order-mails.markChecked / requestResend (the new-order notices, server/order-mails.js)
//
// The CEO's clear instruction is the approval (no admin page step). What stands in its place:
//  - the connection itself: the CEO approved it with a passkey, choosing 確認と記録・変更 (mcp-oauth.js);
//  - nothing is done unless every item of the instruction is clear: the order is found exactly once (by its number, or by a
//    product that matches exactly one order that can take the action), the product named matches the order, the tracking
//    number has the method's form, is not on another order and appears in the CEO's own words; otherwise the answer is
//    NEEDS_CONFIRMATION with what to ask, and nothing is written (one unclear item stops the whole batch);
//  - instruction: the CEO's words. Company passes the CEO's own chat message (read from its database, not written by the
//    model); ChatGPT passes them as ceo_instruction. Every order number / product and tracking number must appear in them;
//  - each item runs once per (request id, order): a resend returns the first answer, a request id reused for something
//    else is refused, an order already shipped is never shipped again and its mail never sent twice.
// Answers carry order numbers, products, methods, tracking numbers and mail states only (no names, addresses or emails).

const crypto = require("node:crypto");
const of = require("./order-fulfillment");
const notice = require("./shipping-notice");

const MAX_ITEMS = 20;
const RECENT = 300;
const sha = (v) => crypto.createHash("sha256").update(String(v)).digest("hex");

class ShopShippingError extends Error {
  constructor(code, status = 400, detail = null) { super(code); this.code = code; this.status = status; this.detail = detail; }
}
const fail = (code, detail = null) => { throw new ShopShippingError(code, 400, detail); };

// ---- Words ------------------------------------------------------------------------------------------------------------
const compact = (v) => String(v ?? "").normalize("NFKC").replace(/[^0-9A-Za-z]/g, "").toUpperCase();
const words = (v) => String(v ?? "").normalize("NFKC").toLowerCase().replace(/[\s・･、,。.()（）「」『』\-‐‑–—−ー_/]/g, "");
// "R-2WTBMRN3", "r2wtbmrn3", "2WTBMRN3", "ｒ－２ｗｔｂｍｒｎ３" → 2WTBMRN3. 定期便: "SUB-BCDEF9" → SUB BCDEF9. A PaymentIntent id as is.
function orderKey(value) {
  const raw = String(value ?? "").normalize("NFKC").trim();
  if (/^pi_[A-Za-z0-9]{8,80}$/.test(raw)) return { kind: "order", id: raw };
  const c = compact(raw);
  if (/^SUB[A-Z0-9]{6}$/.test(c)) return { kind: "subscription", ref: `SUB-${c.slice(3)}` };
  if (/^R[A-Z0-9]{8}$/.test(c)) return { kind: "order", ref: `R-${c.slice(1)}` };
  if (/^[A-Z0-9]{8}$/.test(c)) return { kind: "order", ref: `R-${c}` };
  return null;
}

const MAIL_TEXT = {
  sent: "お客様にメールを送信しました",
  failed: "メールの送信に失敗しました（resend_shipping_mail で1回だけ再送できます）",
  sending: "メールを送信中か、送れたか不明です（二重送信を防ぐため自動では送りません。Gmail の送信済みを確認してください）",
  already: "このメールはすでに送信の記録があるため、送っていません",
  skipped_test: "テスト注文のためメールは送っていません",
  no_email: "お客様のメールアドレスがないため送っていません",
  not_requested: "メールは送らない指定です",
  with_shipped_mail_resend: "発送メールが未送信（失敗）のため、追跡番号のメールは送っていません。発送メールを再送すると追跡番号も載ります",
  shipped_mail_pending: "発送メールが送信中か不明のため、追跡番号のメールは送っていません",
};
const mailText = (s) => MAIL_TEXT[s] || (s ? String(s) : "メールの記録はありません");

// What to ask the CEO, per issue (nothing was written).
const ISSUE_TEXT = {
  ORDER_NOT_FOUND: "この注文が見つかりません。注文番号（R-から始まる8文字）を確認してください。",
  AMBIGUOUS_ORDER: "当てはまる注文が複数あります。どの注文か（注文番号）を CEO に確認してください。",
  PRODUCT_MISMATCH: "この注文に、指示された商品が入っていません。注文番号か商品を確認してください。",
  PAIRING_UNCLEAR: "指示の文で、どの追跡番号がどの注文のものか読み取れません（入れ替わりの可能性）。注文ごとの番号を CEO に確認してください。",
  NOT_IN_INSTRUCTION: "注文番号（または商品名）か追跡番号が CEO の指示の文に見当たりません。推測した値は使えません。CEO に確認してください。",
  INSTRUCTION_REQUIRED: "CEO の指示の文（ceo_instruction）が必要です。",
  TRACKING_FORMAT_UNUSUAL: "追跡番号の形が配送方法と合いません（国内は数字11〜12桁、国際は英字2・数字9・JP）。番号と配送方法を確認してください。",
  TRACKING_CHECK_DIGIT: "追跡番号の検査数字が合いません（打ち間違いの可能性）。番号を確認してください。",
  TRACKING_IN_USE: "この追跡番号はすでに別の注文に登録されています。同じ荷物にまとめた場合だけ confirm_tracking: true で送ってください。",
  DUPLICATE_IN_REQUEST: "同じ追跡番号が複数の注文に指定されています。同じ荷物にまとめた場合だけ confirm_tracking: true で送ってください。",
  DUPLICATE_ORDER_IN_REQUEST: "同じ注文が2回指定されています。",
  ALREADY_SHIPPED_DIFFERENT: "この注文はすでに発送済みで、登録されている追跡番号が違います（または未登録）。追跡番号を足す・直すなら add_tracking を使ってください。",
  NOT_SHIPPABLE: "この注文は発送できません（返金済み・未決済・この仕組みより前の注文など）。",
  NOT_PREPARED: "この定期便は発送準備（豆の選択）がまだです。管理画面の発送準備が先に必要です。",
  NOT_SHIPPED: "この注文はまだ発送済みではありません。発送するなら ship_orders を使ってください。",
  TRACKING_ALREADY_SET: "この注文には別の追跡番号が登録されています。CEO が「直して」と指示した場合だけ replace: true で送ってください（お客様には訂正のメールが届きます）。",
  INVALID_SHIPPING_METHOD: "配送方法が正しくありません。",
  INVALID_TRACKING_NUMBER: "追跡番号の形が正しくありません（英数字6〜30文字）。",
  SUBSCRIPTION_METHOD: "定期便に国際エアパケットは使えません。",
  TOO_MANY: `一度に${MAX_ITEMS}件までです。分けてください。`,
  ORDER_NUMBER_REQUIRED: "対応完了は注文番号（R-から始まる8文字）で指定してください（商品名だけでは選べません）。",
  NOT_COMPLETABLE: "この注文は対応完了にできません（返金済み・未決済）。",
  MAIL_SENDING: "この注文のメールがちょうど送信中です。1分ほど待ってからもう一度お試しください（何もしていません）。",
};
const CONFIRMABLE = new Set(["TRACKING_FORMAT_UNUSUAL", "TRACKING_CHECK_DIGIT", "TRACKING_IN_USE", "DUPLICATE_IN_REQUEST"]);

// ---- The orders, as the chat names them ----------------------------------------------------------------------------------
async function loadOrders(db) {
  const names = await of.productNames();
  const snaps = await db.collection(of.ORDERS).orderBy("paidAt", "desc").limit(RECENT).get();
  return snaps.docs.map((d) => {
    const o = d.data();
    const f = o.fulfillment || {};
    return { kind: "order", id: d.id, ref: of.ref(d.id), state: of.stateOf(o), blockers: of.blockers(o), method: f.method || null,
      trackingNumber: f.trackingNumber || null, livemode: o.livemode === true, completed: Boolean(f.completedWithoutMail),
      items: (o.items || []).map((i) => ({ id: i.id, name: names[i.id] || i.id, quantity: i.quantity })) };
  });
}
async function loadDeliveries(db, now) {
  try {
    const ops = require("./factory-store-ops");
    const parcels = [...(await ops.list(db, { view: "open", kind: "subscription" }, now)).parcels, ...(await ops.list(db, { view: "shipped", kind: "subscription" }, now)).parcels];
    return parcels.map((p) => ({ kind: "subscription", id: p.id, ref: p.ref, state: p.status, label: p.label, blockers: p.blockers || [],
      items: (p.beans || []).map((name) => ({ id: name, name, quantity: 1 })), method: p.method || null, trackingNumber: p.trackingNumber || null }));
  } catch { return []; }
}
const productMatches = (row, product) => {
  const q = words(product);
  return q.length >= 2 && row.items.some((i) => words(i.name).includes(q) || words(i.id) === q);
};
const brief = (r) => ({ ref: r.ref, kind: r.kind, status: r.state, items: r.items.map((i) => `${i.name}×${i.quantity}`), ...(r.label ? { label: r.label } : {}),
  method: r.method, trackingNumber: r.trackingNumber });

// One target: by its number, or by a product that matches exactly one order that can take the action (eligible).
function resolve(rows, { order, product }, eligible) {
  if (order !== undefined && order !== null && order !== "") {
    const key = orderKey(order);
    if (!key) return { issue: "ORDER_NOT_FOUND" };
    const found = rows.filter((r) => r.kind === key.kind && (key.id ? r.id === key.id : r.ref === key.ref));
    if (product && found.length && !found.some((r) => productMatches(r, product))) return { issue: "PRODUCT_MISMATCH", candidates: found.slice(0, 5).map(brief) };
    if (key.kind === "subscription" && found.length > 1) {
      const open = found.filter((r) => r.state === "preparing");
      if (open.length === 1) return { row: open[0] };
    }
    if (found.length > 1) return { issue: "AMBIGUOUS_ORDER", candidates: found.map(brief) };
    if (!found.length) return { issue: "ORDER_NOT_FOUND" };
    if (product && !productMatches(found[0], product)) return { issue: "PRODUCT_MISMATCH", candidates: [brief(found[0])] };
    return { row: found[0] };
  }
  if (!product) return { issue: "ORDER_NOT_FOUND" };
  const found = rows.filter((r) => eligible(r) && productMatches(r, product));
  if (found.length === 1) return { row: found[0], byProduct: true };
  return { issue: found.length ? "AMBIGUOUS_ORDER" : "ORDER_NOT_FOUND", candidates: found.slice(0, 10).map(brief) };
}

// ---- The CEO's words ---------------------------------------------------------------------------------------------------
// Whole tokens only (a run of letters and digits, joined by dashes; digit groups also by single spaces): a number the CEO
// said must be said whole, so 12345678901 is not "in" 1234-5678-9012, and R-AAAAAAAA is not "in" a longer word.
const JOIN = "-‐‑‒–—―−ーｰ";
function tokensOf(instruction) {
  const t = String(instruction ?? "").normalize("NFKC");
  const re = new RegExp(`[A-Za-z0-9]+(?:[${JOIN}][A-Za-z0-9]+)*`, "g");
  const list = [];
  let m;
  while ((m = re.exec(t))) list.push({ text: compact(m[0]), start: m.index, end: m.index + m[0].length });
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    out.push(list[i]);
    let joined = list[i].text;
    let end = list[i].end;
    for (let j = i + 1; j < list.length && j < i + 4; j += 1) {
      if (!/^[ \u3000]{1,2}$/.test(t.slice(end, list[j].start)) || !/^\d+$/.test(joined) || !/^\d+$/.test(list[j].text)) break;
      joined += list[j].text;
      end = list[j].end;
      out.push({ text: joined, start: list[i].start, end });
    }
  }
  return out;
}
// Where the CEO's words name this order (its number, its PaymentIntent, or the product it was found by); -1: not named.
function orderAt(instruction, tokens, { row, product, byProduct }) {
  const refPart = row.kind === "subscription" ? compact(row.ref) : row.ref.slice(2);
  const names = row.kind === "subscription" ? [refPart] : [refPart, `R${refPart}`, compact(row.id)];
  const hit = tokens.find((tk) => names.includes(tk.text));
  if (hit) return hit.start;
  if (byProduct && product && words(product).length >= 2 && words(instruction).includes(words(product))) {
    const at = String(instruction).normalize("NFKC").toLowerCase().indexOf(String(product).normalize("NFKC").toLowerCase());
    return at >= 0 ? at : Number.NaN; // named, position unknown
  }
  return -1;
}
const trackingAt = (tokens, tracking) => { const hit = tokens.find((tk) => tk.text === tracking.compact); return hit ? hit.start : -1; };
function inInstruction(instruction, { row, product, byProduct, tracking }) {
  const tokens = tokensOf(instruction);
  return orderAt(instruction, tokens, { row, product, byProduct }) !== -1 && (!tracking || trackingAt(tokens, tracking) !== -1);
}
// Several orders and numbers in one instruction: each number must sit with its own order — the order named just before it
// (「R-A は 1111、R-B は 2222」) or just after it (「1111 は R-A、2222 は R-B」), the same way for all. A swap is asked back.
function pairedAsSaid(instruction, planned) {
  const tokens = tokensOf(instruction);
  const items = planned.map((p) => ({ id: p.row.id, o: orderAt(instruction, tokens, p.found), t: trackingAt(tokens, p.tracking) }))
    .filter((x) => Number.isFinite(x.o) && x.o >= 0 && x.t >= 0);
  if (items.length < 2) return new Set();
  const owner = (t, dir) => {
    const cands = items.filter((x) => (dir < 0 ? x.o < t : x.o > t)).sort((a, b) => (dir < 0 ? b.o - a.o : a.o - b.o));
    return cands[0]?.id;
  };
  const okBefore = items.every((x) => owner(x.t, -1) === x.id);
  const okAfter = items.every((x) => owner(x.t, 1) === x.id);
  return okBefore || okAfter ? new Set() : new Set(items.map((x) => x.id));
}
// confirm_tracking counts only when the CEO's words say so.
const CONFIRMED_RE = /合って|あって|正しい|それで|そのまま|大丈夫|問題ない|同じ荷物|まとめ|同梱|OK|ok|オーケー|はい/;
const confirmedBy = (item, instruction) => item.confirm_tracking === true && (instruction === null || instruction === undefined || CONFIRMED_RE.test(String(instruction)));
// Both lists: store where each order was found, then check that each number sits with its own order.
function checkPairs(plan, ctx) {
  if (!ctx.instruction) return;
  const planned = plan.filter((p) => p.row && p.tracking && p.found);
  const bad = pairedAsSaid(ctx.instruction, planned);
  for (const p of planned) if (bad.has(p.row.id)) p.out.issues.push(issueOf("PAIRING_UNCLEAR"));
}

function checkNumber(method, value, item, others, rowId, instruction) {
  let t;
  try { t = notice.checkTracking(method, value); } catch (e) { return { error: e.code || "INVALID_TRACKING_NUMBER" }; }
  const issues = [...t.issues];
  if (others.some((o) => o.id !== rowId && o.trackingNumber && compact(o.trackingNumber) === t.compact)) issues.push("TRACKING_IN_USE");
  const open = confirmedBy(item, instruction) ? issues.filter((i) => !CONFIRMABLE.has(i)) : issues;
  return { tracking: t, issues: open };
}

async function registeredNumber(db, row) {
  if (row.kind === "order") {
    const s = await db.collection(of.ORDERS).doc(row.id).get();
    return (s.exists && s.data().fulfillment?.trackingNumber) || null;
  }
  const s = await db.collection(require("./coffee-subscription-records").SHIPMENTS).doc(row.id).get();
  return (s.exists && s.data().trackingNumber) || null;
}
const itemKey = (ctx, base, id) => `${ctx.keyPrefix}-${sha(`${base}|${id}`).slice(0, 24)}`;
async function mailState(db, key) {
  if (!key) return null;
  const s = await db.collection(notice.MAILS).doc(key).get();
  return s.exists ? s.data().status : null;
}

function needsInstruction(ctx) {
  if (ctx.requireInstruction && !String(ctx.instruction || "").trim()) fail("INSTRUCTION_REQUIRED");
}
function finish(results, dryRun) {
  const blocked = results.some((r) => r.outcome === "needs_confirmation");
  const partial = !blocked && !dryRun && results.some((r) => r.outcome === "refused");
  // In a stopped batch the clear items were not started either (sent again together once the questions are answered).
  if (blocked) for (const r of results) if (r.outcome === "ready") r.outcome = "not_started";
  return {
    status: blocked ? "NEEDS_CONFIRMATION" : dryRun ? "PREVIEW" : partial ? "PARTIAL" : "DONE",
    note: blocked ? "確認が必要な項目があるため、どの注文にも何もしていません（発送・メールなし）。questions を CEO に確認してから送り直してください。"
      : dryRun ? "まだ何もしていません。この内容で dry_run なしで送ると実行します。"
        : partial ? "一部の注文は実行できませんでした（refused）。ほかの注文は結果のとおり実行済みです。refused の理由を CEO に伝えてください。" : undefined,
    results,
    questions: results.filter((r) => r.outcome === "needs_confirmation").flatMap((r) => r.issues.map((i) => `${r.input}: ${i.message}`)),
  };
}
const issueOf = (code, extra = {}) => ({ code, message: ISSUE_TEXT[code] || code, ...extra });
const labelOf = (item) => [item.order, item.product].filter(Boolean).join(" / ") || "(指定なし)";

// ---- 発送（複数可） --------------------------------------------------------------------------------------------------
// items: [{ order?, product?, method, tracking_number?, confirm_tracking? }]
async function ship(db, { items, request_id: base, dry_run: dryRun = false }, ctx) {
  needsInstruction(ctx);
  if (!Array.isArray(items) || !items.length) fail("INVALID_ARGUMENTS");
  if (items.length > MAX_ITEMS) fail("TOO_MANY");
  const now = ctx.now;
  const rows = [...(await loadOrders(db)), ...(await loadDeliveries(db, now))];
  const canShip = (r) => r.kind === "order" ? ["new", "preparing"].includes(r.state) && !r.blockers.length : r.state === "preparing";
  const plan = [];
  const seenNumbers = new Map();
  const seenTargets = new Set();
  for (const item of items) {
    const out = { input: labelOf(item), outcome: "ready", issues: [] };
    plan.push({ item, out });
    try { notice.validMethod(item.method); } catch { out.issues.push(issueOf("INVALID_SHIPPING_METHOD")); }
    const found = resolve(rows, item, canShip);
    if (found.issue) { out.issues.push(issueOf(found.issue, found.candidates ? { candidates: found.candidates } : {})); continue; }
    const row = found.row;
    Object.assign(out, { ref: row.ref, kind: row.kind, items: row.items.map((i) => `${i.name}×${i.quantity}`) });
    plan[plan.length - 1].row = row;
    plan[plan.length - 1].found = { row, product: item.product, byProduct: found.byProduct };
    if (seenTargets.has(row.id)) out.issues.push(issueOf("DUPLICATE_ORDER_IN_REQUEST"));
    seenTargets.add(row.id);
    if (row.kind === "subscription" && item.method === "intl_air_packet") out.issues.push(issueOf("SUBSCRIPTION_METHOD"));
    let tracking = null;
    if (item.tracking_number !== undefined && item.tracking_number !== null && item.tracking_number !== "") {
      const t = checkNumber(item.method, item.tracking_number, item, rows, row.id, ctx.instruction);
      if (t.error) { out.issues.push(issueOf(t.error)); continue; }
      tracking = t.tracking;
      out.issues.push(...t.issues.map((c) => issueOf(c)));
      if (seenNumbers.has(tracking.compact) && !confirmedBy(item, ctx.instruction)) out.issues.push(issueOf("DUPLICATE_IN_REQUEST"));
      seenNumbers.set(tracking.compact, row.id);
      plan[plan.length - 1].tracking = tracking;
      out.trackingNumber = tracking.number;
    }
    if (row.state === "shipped") {
      const same = tracking ? row.trackingNumber && compact(row.trackingNumber) === tracking.compact : true;
      if (same) { out.outcome = "already_shipped"; out.trackingNumber = row.trackingNumber; continue; }
      out.issues.push(issueOf("ALREADY_SHIPPED_DIFFERENT", { registered: row.trackingNumber }));
      continue;
    }
    if (!canShip(row)) out.issues.push(issueOf(row.kind === "subscription" ? "NOT_PREPARED" : "NOT_SHIPPABLE", { blockers: row.blockers }));
    if (ctx.instruction && !inInstruction(ctx.instruction, { row, product: item.product, byProduct: found.byProduct, tracking })) out.issues.push(issueOf("NOT_IN_INSTRUCTION"));
  }
  checkPairs(plan, ctx);
  for (const p of plan) if (p.out.issues.length) p.out.outcome = "needs_confirmation";
  if (plan.some((p) => p.out.outcome === "needs_confirmation") || dryRun) return finish(plan.map((p) => p.out), dryRun);

  for (const p of plan) {
    if (p.out.outcome === "already_shipped") {
      p.out.mailStatus = await mailState(db, `${p.row.kind === "order" ? "order" : "subscription"}_${p.row.id}`);
      p.out.mail = mailText(p.out.mailStatus);
      p.out.note = "すでに発送済みです（同じ追跡番号）。もう一度発送・メール送信はしていません。";
      continue;
    }
    const requestId = itemKey(ctx, base, p.row.id);
    const deps = { sendMail: ctx.sendMail, log: ctx.log, now, onMailFailed: ctx.onMailFailed };
    try {
      const r = p.row.kind === "order"
        ? await of.shipOrderAndNotify(db, { orderId: p.row.id, requestId, actor: ctx.actor, method: p.item.method, trackingNumber: p.tracking ? p.tracking.number : null }, deps)
        : await require("./coffee-subscription-fulfillment").shipShipmentAndNotify(db, { shipmentId: p.row.id, requestId, actor: ctx.actor, method: p.item.method,
          trackingNumber: p.tracking ? p.tracking.number : null }, deps);
      const key = `${p.row.kind === "order" ? "order" : "subscription"}_${p.row.id}`;
      const status = await mailState(db, key);
      // Shipped by someone else meanwhile (or before this request): report the number actually registered, not ours.
      const registered = r.applied === false || r.replay ? await registeredNumber(db, p.row) : (p.tracking ? p.tracking.number : null);
      p.out.trackingNumber = registered;
      Object.assign(p.out, { outcome: r.status === "shipped" ? (r.replay ? "shipped_before_same_request" : r.applied === false ? "already_shipped" : "shipped") : "not_shipped",
        method: p.item.method, mailStatus: status, mail: mailText(status), ...(r.review ? { review: r.review } : {}),
        trackingUrl: registered ? notice.trackingUrl(compact(registered)) : null,
        ...(r.applied === false && !r.replay && (registered ? compact(registered) : null) !== (p.tracking ? p.tracking.compact : null)
          ? { note: "この注文は直前に別の操作で発送済みになっていました。登録されている追跡番号は trackingNumber のとおりです（指示の番号は登録していません）。" } : {}) });
    } catch (error) {
      Object.assign(p.out, { outcome: "refused", issues: [issueOf(error.code || "FAILED", error.detail ? { detail: error.detail } : {})] });
      if (!error.code) ctx.log?.error?.("Chat shipping failed:", String(error?.message || "").slice(0, 120));
    }
  }
  return finish(plan.map((p) => p.out), false);
}

// ---- 追跡番号を後から登録（複数可） ----------------------------------------------------------------------------------
// items: [{ order?, product?, tracking_number, method?, replace?, notify_customer?, confirm_tracking? }]
async function addTracking(db, { items, request_id: base, dry_run: dryRun = false }, ctx) {
  needsInstruction(ctx);
  if (!Array.isArray(items) || !items.length) fail("INVALID_ARGUMENTS");
  if (items.length > MAX_ITEMS) fail("TOO_MANY");
  const rows = await loadOrders(db);
  // An order completed without mail is never picked by a product name (its number must be said).
  const shippedWithout = (r) => r.state === "shipped" && !r.trackingNumber && !r.completed;
  const plan = [];
  const seenNumbers = new Set();
  const seenTargets = new Set();
  for (const item of items) {
    const out = { input: labelOf(item), outcome: "ready", issues: [] };
    plan.push({ item, out });
    const found = resolve(rows, item, shippedWithout);
    if (found.issue) { out.issues.push(issueOf(found.issue, found.candidates ? { candidates: found.candidates } : {})); continue; }
    const row = found.row;
    plan[plan.length - 1].row = row;
    plan[plan.length - 1].found = { row, product: item.product, byProduct: found.byProduct };
    Object.assign(out, { ref: row.ref, items: row.items.map((i) => `${i.name}×${i.quantity}`), registered: row.trackingNumber });
    if (seenTargets.has(row.id)) out.issues.push(issueOf("DUPLICATE_ORDER_IN_REQUEST"));
    seenTargets.add(row.id);
    if (item.method) { try { notice.validMethod(item.method); } catch { out.issues.push(issueOf("INVALID_SHIPPING_METHOD")); continue; } }
    const method = item.method || row.method;
    const t = checkNumber(method, item.tracking_number, item, rows, row.id, ctx.instruction);
    if (t.error) { out.issues.push(issueOf(t.error)); continue; }
    plan[plan.length - 1].tracking = t.tracking;
    out.trackingNumber = t.tracking.number;
    out.issues.push(...t.issues.map((c) => issueOf(c)));
    if (seenNumbers.has(t.tracking.compact) && !confirmedBy(item, ctx.instruction)) out.issues.push(issueOf("DUPLICATE_IN_REQUEST"));
    seenNumbers.add(t.tracking.compact);
    if (row.state !== "shipped") { out.issues.push(issueOf("NOT_SHIPPED")); continue; }
    const same = row.trackingNumber && compact(row.trackingNumber) === t.tracking.compact;
    if (same && (!item.method || item.method === row.method)) { out.outcome = "unchanged"; continue; }
    if (row.trackingNumber && !same && item.replace !== true) out.issues.push(issueOf("TRACKING_ALREADY_SET", { registered: row.trackingNumber }));
    if (ctx.instruction && !inInstruction(ctx.instruction, { row, product: item.product, byProduct: found.byProduct, tracking: t.tracking })) out.issues.push(issueOf("NOT_IN_INSTRUCTION"));
  }
  checkPairs(plan, ctx);
  for (const p of plan) if (p.out.issues.length) p.out.outcome = "needs_confirmation";
  if (plan.some((p) => p.out.outcome === "needs_confirmation") || dryRun) return finish(plan.map((p) => p.out), dryRun);

  for (const p of plan) {
    if (p.out.outcome === "unchanged") { p.out.note = "この追跡番号はすでに登録済みです。何もしていません。"; continue; }
    try {
      const r = await of.addTrackingAndNotify(db, { orderId: p.row.id, requestId: itemKey(ctx, base, p.row.id), actor: ctx.actor, trackingNumber: p.tracking.number,
        method: p.item.method || null, replace: p.item.replace === true, notify: p.item.notify_customer !== false },
      { sendMail: ctx.sendMail, log: ctx.log, now: ctx.now, onMailFailed: ctx.onMailFailed });
      // The mail of the number: how its send went (sent / failed / …), or why none was sent (already, not_requested, …).
      const status = r.replay && r.mailKey ? (await mailState(db, r.mailKey)) || r.mailStatus : r.mailStatus;
      Object.assign(p.out, { outcome: r.replay ? "added_before_same_request" : r.applied === false ? "unchanged" : r.previousTrackingNumber ? "corrected" : "added",
        method: r.method, previousTrackingNumber: r.previousTrackingNumber || null, mailStatus: status, mail: mailText(status),
        trackingUrl: notice.trackingUrl(p.tracking.compact) });
    } catch (error) {
      Object.assign(p.out, { outcome: "refused", issues: [issueOf(error.code || "FAILED", error.detail ? { detail: error.detail } : {})] });
      if (!error.code) ctx.log?.error?.("Chat tracking failed:", String(error?.message || "").slice(0, 120));
    }
  }
  return finish(plan.map((p) => p.out), false);
}

// ---- 発送メール（失敗したもの）の再送 ---------------------------------------------------------------------------------
// The order must be named, by its number, in the CEO's own words (as for shipping).
function namedInWords(row, ctx) {
  if (!ctx.instruction) return true;
  return orderAt(ctx.instruction, tokensOf(ctx.instruction), { row }) >= 0;
}
const notNamed = () => ({ status: "NEEDS_CONFIRMATION", issues: [issueOf("NOT_IN_INSTRUCTION")] });

async function resendShippingMail(db, { order }, ctx) {
  needsInstruction(ctx);
  const rows = await loadOrders(db);
  const found = resolve(rows, { order }, () => false);
  if (found.issue) return { status: "NEEDS_CONFIRMATION", issues: [issueOf(found.issue, found.candidates ? { candidates: found.candidates } : {})] };
  const row = found.row;
  if (!namedInWords(row, ctx)) return notNamed();
  try {
    const r = await of.resendOrderMail(db, { orderId: row.id }, { sendMail: ctx.sendMail, log: ctx.log });
    return { status: "DONE", ref: row.ref, mailKind: r.mail, mailStatus: r.mailStatus, mail: mailText(r.mailStatus) };
  } catch (error) {
    if (error.code !== "MAIL_NOT_FAILED") throw error;
    const shipped = await mailState(db, `order_${row.id}`);
    const key = (await db.collection(of.ORDERS).doc(row.id).get()).data()?.fulfillment?.trackingMailKey;
    const t = key ? await mailState(db, key) : null;
    return { status: "NOT_RESENT", ref: row.ref, reason: "MAIL_NOT_FAILED", message: "再送できるのは送信に失敗したメールだけです（二重送信を防ぐため）。今の状態をそのまま伝えてください。",
      shippedMail: { status: shipped, text: mailText(shipped) }, trackingMail: t ? { status: t, text: mailText(t) } : null };
  }
}

// ---- 注文の通知（店舗への新規注文メール・お客様への確認メール）: 確認済み / 再送 -----------------------------------------
async function orderNotice(db, { order, kind = "both", action }, ctx) {
  if (!["checked", "resend"].includes(action) || !["admin", "customer", "both"].includes(kind)) fail("INVALID_ARGUMENTS");
  if (action === "resend" && !ctx.orderMails) fail("UNAVAILABLE");
  needsInstruction(ctx);
  const om = require("./order-mails");
  const rows = await loadOrders(db);
  const found = resolve(rows, { order }, () => false);
  if (found.issue) return { status: "NEEDS_CONFIRMATION", issues: [issueOf(found.issue, found.candidates ? { candidates: found.candidates } : {})] };
  const row = found.row;
  if (!namedInWords(row, ctx)) return notNamed();
  const kinds = kind === "both" ? om.KINDS : [kind];
  const results = [];
  for (const k of kinds) {
    try {
      if (action === "checked") {
        const r = await om.markChecked(db, { orderId: row.id, kind: k, actor: ctx.actor }, ctx.now);
        results.push({ kind: k, outcome: "checked", status: r.status });
      } else {
        await om.requestResend(db, { orderId: row.id, kind: k, actor: ctx.actor }, ctx.now);
        await ctx.orderMails.processOrder(row.id);
        const snap = await db.collection(om.MAILS).doc(row.id).get();
        const status = snap.exists ? snap.data()[k]?.status || null : null;
        results.push({ kind: k, outcome: status === "sent" ? "resent" : "resend_requested", status });
      }
    } catch (error) {
      if (!(error instanceof om.OrderMailError)) throw error;
      const snap = await db.collection(om.MAILS).doc(row.id).get();
      results.push({ kind: k, outcome: "unchanged", reason: error.code, status: snap.exists ? snap.data()[k]?.status || null : null });
    }
  }
  return { status: "DONE", ref: row.ref, action, results,
    note: "unchanged は、その通知の状態では操作できなかったものです（送信済み・確認済みなど。二重送信はしません）。status が今の状態です。" };
}

// ---- メールを送信せずに対応完了（2026-12-16, server/order-completion.js） ---------------------------------------------
// items: [{ order, method? }]. Each order by its number, in the CEO's words. No mail to anyone; no method or tracking number is
// made up (method only when the CEO said it). One unclear item stops the whole batch, as for shipping.
async function completeOrders(db, { items, request_id: base, dry_run: dryRun = false, note = "" }, ctx) {
  needsInstruction(ctx);
  if (!Array.isArray(items) || !items.length) fail("INVALID_ARGUMENTS");
  if (items.length > MAX_ITEMS) fail("TOO_MANY");
  const oc = require("./order-completion");
  const rows = await loadOrders(db);
  const plan = [];
  const seen = new Set();
  for (const item of items) {
    const out = { input: labelOf(item), outcome: "ready", issues: [] };
    plan.push({ item, out });
    if (!item.order) { out.issues.push(issueOf("ORDER_NUMBER_REQUIRED")); continue; }
    if (item.method) { try { notice.validMethod(item.method); } catch { out.issues.push(issueOf("INVALID_SHIPPING_METHOD")); } }
    const found = resolve(rows.filter((r) => r.kind === "order"), { order: item.order }, () => false);
    if (found.issue) { out.issues.push(issueOf(found.issue, found.candidates ? { candidates: found.candidates } : {})); continue; }
    const row = found.row;
    plan[plan.length - 1].row = row;
    Object.assign(out, { ref: row.ref, items: row.items.map((i) => `${i.name}×${i.quantity}`), status: row.state });
    if (seen.has(row.id)) out.issues.push(issueOf("DUPLICATE_ORDER_IN_REQUEST"));
    seen.add(row.id);
    if (row.blockers.includes("REFUNDED") || row.blockers.includes("NOT_PAID")) out.issues.push(issueOf("NOT_COMPLETABLE", { blockers: row.blockers }));
    if (!namedInWords(row, ctx)) out.issues.push(issueOf("NOT_IN_INSTRUCTION"));
    const done = await db.collection(oc.COMPLETIONS).doc(row.id).get();
    if (done.exists && !out.issues.length) out.outcome = "already_completed";
  }
  for (const p of plan) if (p.out.issues.length) p.out.outcome = "needs_confirmation";
  if (plan.some((p) => p.out.outcome === "needs_confirmation") || dryRun) {
    const r = finish(plan.map((p) => p.out), dryRun);
    if (dryRun && r.status === "PREVIEW") r.note = "まだ何もしていません。dry_run なしで送ると、メールを一切送らずに対応完了にします（店舗・お客様とも送信なし）。";
    return r;
  }
  for (const p of plan) {
    if (p.out.outcome === "already_completed") { Object.assign(p.out, { mailsSent: 0, note: "すでに対応完了です（何も変えていません）。" }); continue; }
    try {
      const r = await oc.completeWithoutMail(db, { orderId: p.row.id, requestId: itemKey(ctx, base, p.row.id), actor: ctx.actor, note, method: p.item.method || null,
        source: "mcp" }, { now: ctx.now });
      Object.assign(p.out, { outcome: r.alreadyCompleted ? "already_completed" : r.replay ? "completed_before_same_request" : "completed",
        notices: r.notices || null, shippedMail: r.shippedMail || null, method: r.method || null, trackingNumber: r.trackingNumber || null, mailsSent: 0 });
    } catch (error) {
      Object.assign(p.out, { outcome: "refused", issues: [issueOf(error.code || "FAILED", error.detail ? { detail: error.detail } : {})] });
      if (!error.code) ctx.log?.error?.("Chat completion failed:", String(error?.message || "").slice(0, 120));
    }
  }
  const r = finish(plan.map((p) => p.out), false);
  r.mail = "メールは送信していません（店舗への通知・お客様へのメール・再送とも）。";
  return r;
}

module.exports = { MAX_ITEMS, ISSUE_TEXT, MAIL_TEXT, CONFIRMABLE, ShopShippingError, orderKey, compact, words, resolve, inInstruction, pairedAsSaid, confirmedBy, loadOrders,
  ship, addTracking, resendShippingMail, orderNotice, completeOrders };
