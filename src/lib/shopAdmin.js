// The shop's admin page (2026-12-02): the bean ledger (server/bean-ops.js) and the passkey settings (server/shop-passkey.js).
// Every rule is applied by the payment server; this file only calls it and words its answers.
import { request } from "./subscriptionShippingAdmin.js";

export const beanApi = {
  overview: () => request("GET", "/beans/overview"),
  roasts: () => request("GET", "/beans/roasts?limit=50"),
  ledger: (beanId) => request("GET", `/beans/ledger?limit=150${beanId ? `&beanId=${encodeURIComponent(beanId)}` : ""}`),
  roast: (body) => request("POST", "/beans/roasts", body),
  correct: (body) => request("POST", "/beans/roasts/correct", body),
  usage: (body) => request("POST", "/beans/usage", body),
  transfer: (body) => request("POST", "/beans/transfer", body),
  green: (body) => request("POST", "/beans/green", body),
  pack: (body) => request("POST", "/beans/pack", body),
  interpret: (text) => request("POST", "/beans/interpret", { text }),
  // 受注後焙煎 (2026-12-04)
  rtoOffer: (body) => request("POST", "/beans/rto/offer", body),
  rtoPack: (body) => request("POST", "/beans/rto/pack", body),
  rtoWithdraw: (body) => request("POST", "/beans/rto/withdraw", body),
};

// 管理画面の商品一覧 (server/admin-products.js) and the bag adjustment.
export const productApi = {
  list: () => request("GET", "/admin/products"),
  adjust: (body) => request("POST", "/admin/products/adjust", body),
  // 非公開・再公開・価格 (server/product-settings.js, 2026-12-04).
  settings: (body) => request("POST", "/admin/products/settings", body),
  // 閻魔 禅の深煎り: the bean, its description and the sellable bags (server/zen-roast.js, 2026-12-16).
  zen: () => request("GET", "/admin/zen-roast"),
  zenRoast: (body) => request("POST", "/admin/zen-roast/roast", body),
  zenBags: (body) => request("POST", "/admin/zen-roast/bags", body),
};

// ChatGPT との接続 (server/mcp-oauth.js): approval of a connection, the connections and their record.
export const mcpApi = {
  check: (requestParams) => request("POST", "/mcp/authorize/check", { request: requestParams }),
  approve: (requestParams, access) => request("POST", "/mcp/authorize/approve", { request: requestParams, access }),
  deny: (requestParams) => request("POST", "/mcp/authorize/deny", { request: requestParams }),
  grants: () => request("GET", "/mcp/grants"),
  revoke: (id) => request("POST", "/mcp/grants/revoke", { id }),
  audit: () => request("GET", "/mcp/audit?limit=40"),
};

export const authApi = {
  security: () => request("GET", "/auth/security"),
  loginOptions: () => request("POST", "/auth/passkey/login/options", {}),
  login: (body) => request("POST", "/auth/passkey/login", body),
  registerOptions: () => request("POST", "/auth/passkey/register/options", {}),
  register: (body) => request("POST", "/auth/passkey/register", body),
  deletePasskey: (id) => request("DELETE", `/auth/passkeys/${encodeURIComponent(id)}`),
  revoke: (scope) => request("POST", "/auth/sessions/revoke", { scope }),
};

// ---- WebAuthn (base64url ⇄ bytes)
const toBytes = (s) => Uint8Array.from(atob(String(s).replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(String(s).length / 4) * 4, "=")), (c) => c.charCodeAt(0));
const toB64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export const PASSKEY_HOST = "coffee.ryuge.biz";
export const passkeySupported = () => typeof window !== "undefined" && Boolean(window.PublicKeyCredential && navigator.credentials);
// Passkeys belong to coffee.ryuge.biz: on any other address the browser refuses them.
export const onPasskeyHost = (rpId = PASSKEY_HOST) => typeof window !== "undefined" && (window.location.hostname === rpId || window.location.hostname.endsWith(`.${rpId}`));

export async function createPasskey(options) {
  const cred = await navigator.credentials.create({ publicKey: {
    ...options, challenge: toBytes(options.challenge), user: { ...options.user, id: toBytes(options.user.id) },
    excludeCredentials: (options.excludeCredentials || []).map((c) => ({ ...c, id: toBytes(c.id) })),
  } });
  return { id: cred.id, rawId: toB64u(cred.rawId), type: cred.type, clientExtensionResults: cred.getClientExtensionResults?.() || {},
    authenticatorAttachment: cred.authenticatorAttachment || undefined,
    response: { clientDataJSON: toB64u(cred.response.clientDataJSON), attestationObject: toB64u(cred.response.attestationObject),
      transports: cred.response.getTransports?.() || [] } };
}

export async function getPasskeyAssertion(options) {
  const cred = await navigator.credentials.get({ publicKey: {
    ...options, challenge: toBytes(options.challenge), allowCredentials: (options.allowCredentials || []).map((c) => ({ ...c, id: toBytes(c.id) })),
  } });
  return { id: cred.id, rawId: toB64u(cred.rawId), type: cred.type, clientExtensionResults: cred.getClientExtensionResults?.() || {},
    authenticatorAttachment: cred.authenticatorAttachment || undefined,
    response: { clientDataJSON: toB64u(cred.response.clientDataJSON), authenticatorData: toB64u(cred.response.authenticatorData),
      signature: toB64u(cred.response.signature), userHandle: cred.response.userHandle ? toB64u(cred.response.userHandle) : null } };
}

// A short name for the device being registered (shown in 認証・設定).
export function deviceLabel() {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Macintosh/.test(ua)) return "Mac";
  if (/Android/.test(ua)) return "Android";
  if (/Windows/.test(ua)) return "Windows";
  return "この端末";
}

// ---- Words
export const USAGE_TEXT = { brew: "店舗で使用（抽出）", tasting: "試飲", waste: "廃棄" };
export const POOL_TEXT = { store: "店舗用", online: "オンライン販売用" };
export const OP_TEXT = { roast: "焙煎", roast_correct: "焙煎の訂正", roast_void: "焙煎の取り消し", brew: "店舗で使用", tasting: "試飲", waste: "廃棄",
  transfer: "在庫移動", green_receive: "生豆の入荷", green_count: "生豆の棚卸し", pack: "袋詰め（販売在庫へ）",
  rto_offer: "受注後焙煎で販売", rto_pack: "注文分を袋詰め", rto_withdraw: "受注後焙煎の枠を減らす" };
export const CHANNEL_TEXT = { "shop-admin": "管理画面", "factory-chatgpt": "ChatGPT（Factory）" };
export const REASON_TEXT = {
  UNKNOWN_BEAN: "銘柄を特定できません（登録された銘柄名で書いてください）。", AMBIGUOUS_BEAN: "銘柄が複数含まれています。", UNKNOWN_ACTION: "焙煎か、店舗での使用・試飲・廃棄かが分かりません。",
  AMBIGUOUS_ACTION: "焙煎と使用の両方が含まれています。1件ずつ報告してください。", NEEDS_WEIGHTS: "重量（焙煎は焙煎前・焙煎後の2つ、使用は1つ、g または kg の整数）が読み取れません。",
  NEEDS_ALLOCATION: "用途（全量店舗用・全量オンライン用・店舗用◯g／オンライン用◯g）を書いてください。", UNSUPPORTED: "在庫移動・袋詰め・入荷・訂正は、管理画面のフォームで行ってください。",
  INVALID_DATE: "日付が読み取れません。", NEEDS_BATCH_NUMBER: "同じ日の同じ重量の2回目以降は「2回目」のように回数を書いてください。", INVALID_TEXT: "報告の文が空か、長すぎます（300文字まで）。", ONLINE_POOL_NOT_ALLOWED: "報告ではオンライン販売用の在庫は減らせません。",
};
export const BEAN_ERROR_TEXT = {
  // 閻魔 禅の深煎り (server/zen-roast.js)
  INVALID_BEAN: "使う豆を選んでください。", INVALID_DESCRIPTION: "説明は各言語600字までです。",
  ZEN_NOT_IN_SLOT: "禅の深煎りがおすすめ枠にないため、変更できません。",
  OWNER_ONLY: "この操作は CEO だけができます。", UNKNOWN_BEAN: "銘柄を選んでください。", INVALID_DATE: "日付を正しく入力してください。", FUTURE_DATE: "未来の日付は登録できません。",
  DATE_TOO_OLD: "日付が古すぎます。", INVALID_GRAMS: "重量は1以上の整数（g）で入力してください。", INVALID_GREEN_WEIGHT: "焙煎前の重量は50g以上の整数で入力してください。",
  INVALID_ROASTED_WEIGHT: "焙煎後の重量を整数（g）で入力してください。", ROASTED_NOT_LESS_THAN_GREEN: "焙煎後は焙煎前より軽いはずです。重量を確認してください。",
  LOSS_RATE_OUT_OF_RANGE: "減量率が 8〜30% の範囲外です。重量を確認してください。", INVALID_ALLOCATION: "振り分けを整数（g）で入力してください。",
  ALLOCATION_MISMATCH: "店舗用とオンライン用の合計が、焙煎後の重量と一致しません。", INSUFFICIENT_STORE_STOCK: "店舗用の在庫が足りません。",
  INSUFFICIENT_ONLINE_STOCK: "オンライン販売用（袋詰め前）の在庫が足りません。", INSUFFICIENT_GREEN_STOCK: "生豆の在庫が足りません。棚卸しの数を確認してください。",
  DUPLICATE_SUSPECTED: "同じ内容の記録がすでにあります（二重登録の疑い）。本当に別の焙煎・使用なら「同じ内容でも登録する」にチェックするか、報告に「2回目」と書いてください。",
  GREEN_COUNT_FIRST: "この生豆はまだ棚卸しされていません。先に「棚卸し」で今の重量を登録してください。", NOT_PACKABLE: "この商品は、ここでは袋詰めできません（ロット・移管・おすすめ枠の商品は従来の手順で）。",
  INVALID_BAGS: "袋数は1〜200の整数で入力してください。", NO_STOCK_RECORD: "この商品の在庫記録がありません。", INVALID_INVENTORY_STATE: "在庫の記録が正しくないため登録できません。",
  REASON_REQUIRED: "訂正の理由を入力してください。", ROAST_VOIDED: "取り消し済みの焙煎記録です。", UNKNOWN_ROAST: "焙煎記録が見つかりません。", INVALID_NOTE: "備考は500文字までです。",
  INVALID_POOL: "移動元と移動先を選んでください。", ONLINE_POOL_NOT_ALLOWED: "オンライン販売用からは廃棄だけ記録できます。", REQUEST_ID_CONFLICT: "操作が重なりました。画面を更新してください。",
  INVALID_USAGE_KIND: "種類を選んでください。",
  GREEN_RESERVED_FOR_ORDERS: "受注後焙煎で販売中の袋のための生豆が足りなくなるため、できません（注文分を先に焙煎・袋詰めするか、販売枠を減らしてください）。",
  INVALID_GREEN_PER_BAG: "1袋あたりの生豆は105〜160gで入力してください。", GREEN_PER_BAG_LOCKED: "受注後焙煎の袋が残っている間は、1袋あたりの生豆は変えられません。",
  MORE_THAN_UNROASTED: "未焙煎の袋の数より多くは袋詰めできません。", MORE_THAN_UNSOLD: "売れていない未焙煎の袋の数より多くは減らせません。",
  NOT_COUNTED: "在庫を数えていない商品です。", ADJUST_ELSEWHERE: "この商品の在庫は、ロット・移管・おすすめ枠の手順で変更します。", INVALID_REASON: "理由を選んでください。",
  ROAST_TO_ORDER_OPEN: "受注後焙煎の袋が残っています。「受注後焙煎」から変更してください。", BELOW_HELD: "決済中・定期便で確保中の袋より少なくはできません。",
  ON_SALE_NEEDS_STOCK: "販売中にするには、先に販売できる袋（焙煎・袋詰め、または受注後焙煎の枠）を登録してください。", NOT_SALE_CONTROLLED: "この商品の販売状態は、ここでは変えられません。", COUNT_DATE_TODAY_ONLY: "棚卸しは今日の重量で登録してください。", INVALID_BATCH: "回数は1〜20で指定してください。",
  // 非公開・再公開・価格 (2026-12-04).
  UNKNOWN_PRODUCT: "商品が見つかりません。", FEATURED_SLOT_FIXED: "おすすめ枠の商品は、ここでは変えられません。", PRICE_FIXED: "おすすめ枠・プロモーションの商品は価格を変えられません。",
  INVALID_PRICE: "価格は整数（円）で入力してください。", PRICE_OUT_OF_RANGE: "元の価格から離れすぎています（半分〜3倍まで）。", SPECIAL_PRICE_RESERVED: "100g ¥1,000 はおすすめ枠だけの特別価格です。",
  NOTHING_TO_CHANGE: "変更する内容がありません。", PRODUCT_SETTINGS_UNAVAILABLE: "商品の設定を読めませんでした。少し待ってからお試しください。",
  // Passkeys.
  REAUTH_REQUIRED: "パスキーの登録は、メールのログインリンクでログインしてから15分以内に行ってください（本人確認のため）。",
  PASSKEY_NOT_VERIFIED: "パスキーを確認できませんでした。もう一度お試しください。", PASSKEY_UNKNOWN: "このパスキーは登録されていません。メールのログインリンクでログインしてください。",
  PASSKEY_CHALLENGE_INVALID: "時間が経ちすぎました。もう一度お試しください。", PASSKEY_DISABLED: "パスキーは現在使えません。メールのログインリンクでログインしてください。",
  PASSKEY_ALREADY_REGISTERED: "このパスキーはすでに登録されています。", TOO_MANY_PASSKEYS: "パスキーは10個まで登録できます。使わないものを削除してください。",
};

export const g = (n) => (n === null || n === undefined ? "—" : `${Number(n).toLocaleString("ja-JP")} g`);
export const when = (ms) => (ms ? new Date(ms).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "short", timeStyle: "short" }) : "—");
