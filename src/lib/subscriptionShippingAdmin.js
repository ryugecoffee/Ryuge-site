// 珈琲の定期便 ④: the shop's shipping page (/admin/subscription-shipping), now the shop's admin page (/admin). It only calls the
// payment server (server/coffee-subscription-fulfillment.js), which checks the staff member's session on every request.
// Staff sign in by a link mailed to their listed address: that 2-hour session is kept in this tab only (sessionStorage),
// never in the URL. The CEO may sign in with a passkey (Touch ID / Face ID, server/shop-passkey.js, 2026-12-02): that
// session lasts up to 30 days and is kept in localStorage so that closing the tab does not sign out; it is still checked
// on the server on every request and ends there on sign-out, on 「ほかの端末をログアウト」 or when its passkey is deleted.
import { PAYMENT_API_BASE } from "./paymentEnv.js";
import { PRODUCT_DATA } from "../productData.js";

const SESSION_KEY = "ryuge-shipping-staff-session";
const PASSKEY_SESSION_KEY = "ryuge-admin-passkey-session";
const BASE = `${PAYMENT_API_BASE}/internal/coffee-subscription/fulfillment`;

const readStored = (storage, key) => {
  try { const v = JSON.parse(storage.getItem(key) || "null"); return v && Date.parse(v.expiresAt) > Date.now() ? v : null; } catch { return null; }
};
export const staffSession = {
  get() {
    try { return readStored(sessionStorage, SESSION_KEY) || readStored(localStorage, PASSKEY_SESSION_KEY); } catch { return null; }
  },
  set(value) {
    try {
      if (value?.kind === "passkey") { localStorage.setItem(PASSKEY_SESSION_KEY, JSON.stringify(value)); sessionStorage.removeItem(SESSION_KEY); }
      else sessionStorage.setItem(SESSION_KEY, JSON.stringify(value));
    } catch { /* private mode: kept until reload */ }
  },
  clear() { try { sessionStorage.removeItem(SESSION_KEY); localStorage.removeItem(PASSKEY_SESSION_KEY); } catch { /* nothing kept */ } },
};

export function newRequestId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `r-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 14)}`;
}

export async function request(method, path, body) {
  const token = staffSession.get()?.sessionToken;
  let res;
  try {
    res = await fetch(`${BASE}${path}`, { method, cache: "no-store",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined });
  } catch {
    return { status: 0, body: { error: "NETWORK" } };
  }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, body: data || { error: res.status === 404 ? "UNAVAILABLE" : "FAILED" } };
}

export const shippingApi = {
  methods: () => request("GET", "/auth/methods"),
  login: (email) => request("POST", "/auth/login", { email }),
  startSession: (token) => request("POST", "/auth/session", { token }),
  signOut: () => request("DELETE", "/auth/session"),
  work: (from, to) => request("GET", `/work?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  label: (shipmentId) => request("GET", `/label/${encodeURIComponent(shipmentId)}`),
  prepare: (body) => request("POST", "/prepare", body),
  ship: (body) => request("POST", "/ship", body),
  hold: (body) => request("POST", "/hold", body),
  resume: (body) => request("POST", "/resume", body),
  resendMail: (body) => request("POST", "/resend-mail", body),
  // Store orders (server/order-fulfillment.js), behind the same staff sign-in.
  orders: (view) => request("GET", `/orders?view=${encodeURIComponent(view)}`),
  orderAddress: (orderId) => request("GET", `/orders/${encodeURIComponent(orderId)}/address`),
  orderPrepare: (body) => request("POST", "/orders/prepare", body),
  orderShip: (body) => request("POST", "/orders/ship", body),
  orderHold: (body) => request("POST", "/orders/hold", body),
  orderResume: (body) => request("POST", "/orders/resume", body),
  orderResendMail: (body) => request("POST", "/orders/resend-mail", body),
  // メールを送信せずに対応完了 (server/order-completion.js): no mail to anyone.
  orderCompleteWithoutMail: (body) => request("POST", "/orders/complete-without-mail", body),
  // Order notices (server/order-mails.js): the shop's mail and the customer's receipt for each order.
  orderNotices: () => request("GET", "/orders/notices"),
  orderNoticeResend: (body) => request("POST", "/orders/notices/resend", body),
  orderNoticeChecked: (body) => request("POST", "/orders/notices/checked", body),
  emailCancelPreview: (body) => request("POST", "/email-cancel/preview", body),
  emailCancel: (body) => request("POST", "/email-cancel", body),
  // 商品の販売状態 (server/sale-status.js), behind the same staff sign-in.
  products: () => request("GET", "/products"),
  productStatus: (body) => request("POST", "/products/status", body),
  productStockIn: (body) => request("POST", "/products/stock-in", body),
};

// 販売中 / 売り切れ / COMING SOON (server/sale-status.js STATUSES).
export const SALE_STATUS_TEXT = { on_sale: "販売中", sold_out: "売り切れ", coming_soon: "COMING SOON" };
// What the store shows now (server/sale-status.js storefrontState; the same as the store page and Factory).
export const STOREFRONT_TEXT = { on_sale: "購入できます", sold_out: "売り切れと表示", coming_soon: "COMING SOON と表示", hidden: "非表示", unknown: "確認中（販売しません）" };

// The time the customer's email arrived, entered as Japan time (<input type="datetime-local">), sent with its offset.
export const jstInputToIso = (value) => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? `${value}:00+09:00` : "");
export const monthLabel = (m) => (m ? `${Number(String(m).slice(0, 4))}年${Number(String(m).slice(5))}月` : "—");

// Product names for bean ids (the store's own titles).
const NAMES = Object.fromEntries(Object.values(PRODUCT_DATA).flat().filter((p) => p && p.id).map((p) => [p.id, p.title?.ja || p.id]));
export const beanName = (sku) => NAMES[sku] || sku;

export const STATUS_TEXT = { planned: "発送予定", preparing: "発送準備中", shipped: "発送済み", held: "保留", needs_review: "要確認（遅延入金）",
  cancelled_before_shipping: "発送取りやめ", delivered: "お届け済み" };
export const METHOD_TEXT = { letterpack_light: "レターパックライト", letterpack_plus: "レターパックプラス", yupack: "ゆうパック", clickpost: "クリックポスト",
  intl_air_packet: "国際エアパケット" };
// Ways a 珈琲の定期便 delivery may go (domestic only; レターパックライト unless the parcel is too thick).
export const SUBSCRIPTION_METHODS = ["letterpack_light", "letterpack_plus", "yupack", "clickpost"];
export const ORDER_METHODS = { domestic: ["letterpack_light", "letterpack_plus", "yupack", "clickpost"], international: ["intl_air_packet"] };
// The customer's "shipped" mail (server/shipping-notice.js): sent once per parcel.
export const MAIL_TEXT = { sent: "発送メール送信済み", sending: "発送メール送信中", failed: "発送メールを送れませんでした", skipped_test: "テスト注文のためメールなし",
  no_email: "メールアドレスがないため送信なし", already: "発送メール処理済み", not_requested: "メール送信なし（対応完了）" };
// Order notices (server/order-mails.js).
export const NOTICE_TEXT = { pending: "送信待ち", sending: "送信中", sent: "送信済み", failed: "送信失敗（自動で再送します）", gave_up: "再送を終了（要対応）",
  uncertain: "送信できたか不明（要確認）", legacy: "以前の方式・送信記録なし（要確認）", checked: "確認済み", skipped_test: "テスト注文のため送信なし",
  no_email: "メールアドレスなし", missing: "記録なし" };
export const NOTICE_KIND_TEXT = { admin: "店舗への新規注文メール", customer: "お客様への確認メール" };
export const ORDER_STATUS_TEXT = { new: "新規", preparing: "発送準備中", shipped: "発送済み", held: "保留" };
export const PAYMENT_TEXT = { paid: "決済済み", partially_refunded: "一部返金あり", refunded: "返金済み" };
export const ORDER_BLOCKER_TEXT = { EARLIER_ORDER: "この画面より前の注文です（対象外。発送は従来どおり手作業で）", REFUNDED: "返金済みのため発送できません", NOT_PAID: "決済が完了していません", UNKNOWN_ORDER: "注文が見つかりません" };
export const ORDER_WARNING_TEXT = { PARTIALLY_REFUNDED: "一部返金があります。発送する内容を確認してください" };
export const ORDER_HOLD_TEXT = { CUSTOMER_REQUEST: "お客様のご依頼", ADDRESS_CHECK: "住所の確認", PAYMENT_CHECK: "決済の確認", OUT_OF_STOCK: "在庫不足", OTHER: "その他" };
export const HOLD_TEXT = { OUT_OF_STOCK: "在庫不足", CUSTOMER_REQUEST: "お客様のご依頼", ADDRESS_CHECK: "住所の確認", PAYMENT_CHECK: "決済の確認", OTHER: "その他" };
export const BLOCKER_TEXT = {
  CANCELLED: "発送取りやめ済み", SHIPMENT_NEEDS_REVIEW: "遅延入金の要確認（CEO確認後に「予定に戻す」）", UNKNOWN_SUBSCRIPTION: "契約が見つかりません",
  DUPLICATE_SUBSCRIPTION: "二重契約の疑い（CEO確認待ち）", UNEXPECTED_FIRST_AMOUNT: "初回の金額が想定外（CEO確認待ち）", MONTH_NOT_PAID: "この月の決済が完了していません",
  MONTH_SKIPPED: "スキップされた月です", AFTER_CANCELLATION: "解約後の月です", CONTRACT_ENDED: "契約が終了しています（CEO確認待ち）",
  UNKNOWN_SHIPMENT_KIND: "発送の種類が不明です", UNKNOWN_SHIPMENT: "発送が見つかりません",
};
export const ERROR_TEXT = {
  UNAVAILABLE: "発送管理は現在オフです。",
  EMAIL_REQUIRED: "メールアドレスを正しく入力してください。",
  EMAIL_LOGIN_DISABLED: "メールでのログインは停止中です。パスキーでログインしてください（パスキーをなくした場合は復旧手順へ）。",
  SIGN_IN_REQUIRED: "ログインしてください。", SESSION_EXPIRED: "ログインの有効期限が過ぎたか、ログアウトされました。もう一度ログインしてください。",
  LOGIN_LINK_INVALID: "ログインリンクが正しくありません。もう一度メールを送信してください。",
  LOGIN_LINK_USED: "このログインリンクはすでに使われています。もう一度メールを送信してください。",
  LOGIN_LINK_EXPIRED: "ログインリンクの有効期限（15分）が過ぎました。もう一度メールを送信してください。",
  NETWORK: "通信できませんでした。もう一度お試しください（同じ操作は二重に処理されません）。",
  FAILED: "処理できませんでした。時間をおいてもう一度お試しください。",
  RATE_LIMITED: "操作が続いたため、1分ほど待ってからお試しください。",
  INVALID_BEANS: "豆を2種類選んでください。", SAME_BEANS: "同じ豆（同じ生豆の焙煎違いを含む）は組み合わせられません。",
  NOT_A_SUBSCRIPTION_BEAN: "定期便に使えない商品です。", ALREADY_PREPARING: "すでに発送準備中です。豆を変える場合は「準備をやめる」を押してください。",
  INVALID_STATE: "この発送の状態では、その操作はできません。画面を更新してください。", NOT_SHIPPABLE: "この発送は送れません。",
  INVALID_TRACKING_NUMBER: "追跡番号は英数字とハイフンで入力してください（定期便は数字とハイフン）。",
  INVALID_SHIPPING_METHOD: "配送方法を選んでください。", MAIL_NOT_FAILED: "このメールは送信に失敗していないため、再送できません。",
  INVALID_ORDER: "注文が見つかりません。", UNKNOWN_ORDER: "注文が見つかりません。", INVALID_VIEW: "表示の切り替えができませんでした。",
  INVALID_REASON: "保留の理由を選んでください。", NOT_PREPARED: "発送準備中か発送済みの発送だけ、宛名を表示できます。",
  REQUEST_ID_CONFLICT: "操作が重なりました。画面を更新してください。",
  NOT_COMPLETABLE: "この注文は対応完了にできません（返金済み・未決済）。", MAIL_SENDING: "この注文のメールがちょうど送信中です。1分ほど待ってからもう一度お試しください。",
  COMPLETION_FAILED: "対応完了にできませんでした。時間をおいてもう一度お試しください（同じ操作は二重に処理されません）。", INVALID_RANGE: "期間が正しくありません。",
  // A cancellation asked by email (server/coffee-subscription-email-cancel.js).
  NOT_VERIFIED: "契約が見つからないか、本人確認の内容が一致しません。お客様に登録したメールアドレス・郵便番号・電話番号の下4桁をご確認いただいてください。",
  INVALID_METHOD: "本人確認の方法を選んでください。",
  SENDER_CHECK_REQUIRED: "送信元の確認（From のアドレスの一致、SPF・DKIM・DMARC の PASS、DKIM のドメインと From のドメインの一致）が3つともできない場合は、「送信元を確認できない…」を選び、郵便番号と電話番号の下4桁で確認してください。", DETAILS_REQUIRED: "郵便番号（7桁）と電話番号の下4桁を入力してください。",
  INVALID_RECEIVED_AT: "メールの受信日時を入力してください（40日以内）。", PREVIEW_REQUIRED: "先に「内容を確認」を押してください。",
  CANCEL_CHANGED: "確認した後に条件が変わりました（請求の時刻を過ぎた等）。もう一度「内容を確認」を押してください。",
  REQUEST_TOO_OLD: "先月のご請求より前に届いたご依頼です。この画面では処理できません。CEOが個別に対応します。",
  // 商品の販売状態 (server/sale-status.js).
  STOCK_ARRIVES_BY_TRANSFER: "この商品の最初の在庫は移管で作られます。移管が終わってから登録してください。",
  ON_SALE_NEEDS_STOCK: "販売中にするには、先に焙煎済みの在庫（空き1袋以上）を登録してください。",
  NOT_SALE_CONTROLLED: "この画面で販売状態を切り替えられない商品です。", INVALID_STATUS: "販売状態を選んでください。",
  INVALID_QUANTITY: "袋数は1〜200の整数で入力してください。", INVALID_INVENTORY_STATE: "在庫の記録が正しくないため登録できません。CEOに確認してください。",
  MAIL_NOT_RESENDABLE: "このメールは送信待ち・送信済みのため、再送できません。画面を更新してください。", MAIL_NOT_CHECKABLE: "このメールは確認済みにできる状態ではありません。画面を更新してください。",
  NO_EMAIL: "お客様のメールアドレスがないため送れません。", TEST_ORDER: "テスト注文のため、お客様には送りません。", INVALID_KIND: "メールの種類が正しくありません。",
  REQUEST_IN_PROGRESS: "同じ解約を処理中です。少し待って画面を確認してください。", INVALID_REQUEST_ID: "画面を更新してからもう一度お試しください。",
};
export const errorText = (code) => ERROR_TEXT[code] || ERROR_TEXT.FAILED;

export const jstToday = (at = Date.now()) => new Date(at + 9 * 3600e3).toISOString().slice(0, 10);
export const addDays = (day, n) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const dayLabel = (day) => { if (!day) return "—"; const d = new Date(`${day}T00:00:00Z`); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${"日月火水木金土"[d.getUTCDay()]}）`; };
export const shipmentLabel = (d) => (d.kind === "first" ? "初回" : `${Number(String(d.month).slice(5))}月分 ${d.seq}回目`);
