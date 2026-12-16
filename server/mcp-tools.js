"use strict";

// ChatGPT から行う店舗の操作（MCP ツール）, CEO 2026-12-04. Each tool is a thin layer over the functions the admin page uses,
// with the same checks; nothing here writes Firestore on its own:
//   入荷・棚卸し・焙煎・店舗使用・移動・袋詰め・受注後焙煎  server/bean-stock.js
//   在庫調整（袋）                                          server/admin-products.js adjustBags
//   販売開始・販売停止                                      server/sale-status.js setStatus
//   非公開・再公開・価格変更                                server/product-settings.js change
//   商品・在庫・売上・注文の確認                            server/admin-products.js, bean-ops.js, factory-store-ops.js (no customer data)
//   発送・追跡番号・発送メールの再送・注文通知の確認済み/再送（2026-12-05）  server/shop-shipping.js（管理画面と同じ発送の処理）
// Never: refunds, payments, customer addresses or contacts, 定期便 contracts, code or deploys.
// Shipping takes the CEO's own words (ceo_instruction): the order (number or product) and every tracking number must appear in
// them, and anything unclear comes back as NEEDS_CONFIRMATION with nothing done (server/shop-shipping.js).
// Every change: the grant must allow writing (the CEO chose 確認と記録・変更 when approving) and MCP_WRITE_ENABLED is not false;
// a request id from ChatGPT (sent again: the first answer; reused for something else: refused); the actor mcp-chatgpt:<grant>
// and channel mcp-chatgpt on every record; a same-content check (the same change from the same connection within
// REPEAT_WINDOW_MS under a new request id is refused as a suspected double entry until confirm_repeat: true); dry_run.
const crypto = require("node:crypto");
const beans = require("./bean-stock");
const { BEANS, BEAN_IDS } = require("./bean-registry");
const { CATALOG } = require("./catalog");

const CHANNEL = "mcp-chatgpt";
const MAX_AGE_DAYS = 14;
const REPEATS = "mcpRecent";
const REPEAT_WINDOW_MS = 10 * 60 * 1000;
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;
const sha = (v) => crypto.createHash("sha256").update(String(v)).digest("hex");

const SKUS = Object.keys(CATALOG).filter((sku) => CATALOG[sku].featured !== true);
const CONTROLLED = Object.keys(CATALOG).filter((sku) => CATALOG[sku].saleControl);
const PACK_SKUS = [...new Set(BEAN_IDS.flatMap((id) => BEANS[id].packSkus))];
const beanList = BEAN_IDS.map((id) => `${id}（${BEANS[id].name}）`).join("、");

class ToolError extends Error { constructor(code, detail = null) { super(code); this.code = code; this.detail = detail; } }

// ---- Schemas ---------------------------------------------------------------------------------------------------------
const str = (description, extra = {}) => ({ type: "string", description, ...extra });
const int = (description, extra = {}) => ({ type: "integer", description, ...extra });
const bool = (description) => ({ type: "boolean", description });
const beanId = str(`豆の ID。${beanList}`, { enum: BEAN_IDS });
const sku = (list = SKUS, d = "商品の SKU（get_products の sku）") => str(d, { enum: list });
const date = str("日付（日本時間 YYYY-MM-DD）。今日か過去14日以内", { pattern: "^\\d{4}-\\d{2}-\\d{2}$" });
const note = str("メモ（任意、500字まで）", { maxLength: 500 });
const COMMON_WRITE = {
  request_id: str("この操作の ID。操作ごとに新しい UUID を作り、同じ操作を再送するときだけ同じ値を使う", { pattern: REQUEST_ID_RE.source }),
  dry_run: bool("true: 記録せず、確認だけ行う"),
  confirm_repeat: bool("同じ内容の操作を10分以内にもう一度行うと二重登録の疑いで止まります。CEO が「別の作業」と確認した場合だけ true"),
};
const schema = (props, required, write) => ({ type: "object", properties: { ...props, ...(write ? COMMON_WRITE : {}) },
  required: [...required, ...(write ? ["request_id"] : [])], additionalProperties: false });

// ---- Tools -----------------------------------------------------------------------------------------------------------
// write: needs a grant that may write; repeat: the same-content check applies (operations that add or remove);
// destructive: changes what customers can buy or pay.
const TOOLS = [
  { name: "get_products", title: "商品と在庫の確認",
    description: "全商品の価格・公開状態・販売状態・販売できる袋数（確保中・販売済み・未焙煎を含む）と、豆ごとの生豆・焙煎豆のグラムを返します。操作の前にまずこれで現状と SKU を確認してください。",
    input: schema({}, [], false) },
  { name: "get_sales", title: "売上の確認",
    description: "期間（日本時間、最大92日）の売上：注文数・金額・返金・送料、商品別の数量と売上、定期便、発送待ちの件数。顧客の個人情報は含みません。",
    input: schema({ from: str("開始日 YYYY-MM-DD（省略：今日）"), to: str("終了日 YYYY-MM-DD（省略：開始日と同じ）") }, [], false) },
  { name: "get_orders", title: "注文・発送の確認",
    description: "注文と定期便の発送の一覧（受付番号・状態・商品・金額・都道府県・発送方法・追跡番号）と、各注文の通知の送信状態（notice.admin：店舗への新規注文メール、notice.customer：お客様への確認メール。sent 以外は要確認）。notices にはメール送信アカウントの状態と、通知の確認が必要な注文の一覧が入ります。氏名・住所・連絡先は返しません。発送は ship_orders、追跡番号の後登録は add_tracking、発送メールの再送は resend_shipping_mail、通知の確認済み・再送は order_notice。",
    input: schema({ view: str("open（未発送）/ soon（明日までに発送）/ late（遅れ）/ shipped（発送済み）", { enum: ["open", "soon", "late", "shipped"] }),
      kind: str("all / order（通常の注文）/ subscription（定期便）", { enum: ["all", "order", "subscription"] }) }, [], false) },
  { name: "get_history", title: "記録の確認",
    description: "最近の記録。beans：豆の台帳（入荷・焙煎・使用・袋詰めなど）、roasts：焙煎記録、products：価格・公開の変更、chatgpt：ChatGPT からの操作の記録。",
    input: schema({ kind: str("beans / roasts / products / chatgpt", { enum: ["beans", "roasts", "products", "chatgpt"] }), bean_id: { ...beanId, description: "kind=beans のとき豆で絞り込み（任意）" },
      limit: int("件数（1〜50）", { minimum: 1, maximum: 50 }) }, ["kind"], false) },
  { name: "record_green_beans", title: "生豆の入荷・棚卸し", write: true, repeat: true,
    description: "生豆の入荷（receive：今ある量に足す）または棚卸し（count：今の重さに置き換える）をグラムで記録します。同じ豆・同じ重さの入荷が7日以内にあると確認を求めます（DUPLICATE_SUSPECTED → CEO に確認し、別の入荷なら confirm_duplicate: true）。",
    input: schema({ bean_id: beanId, kind: str("receive（入荷）/ count（棚卸し）", { enum: ["receive", "count"] }), grams: int("グラム（1〜30000）", { minimum: 1, maximum: 30000 }), note,
      confirm_duplicate: bool("CEO が別の入荷だと確認したときだけ true") }, ["bean_id", "kind", "grams"], true) },
  { name: "record_roast", title: "焙煎の記録", write: true, repeat: true,
    description: "焙煎を記録します。生豆の重さ・焙煎後の重さ・その配分（店舗用 store_g とオンライン用 online_g の合計＝焙煎後の重さ）。生豆の残りから引き、焙煎豆に加えます。同じ日・同じ重さの2回目の焙煎は batch に回数（2）を入れてください。",
    input: schema({ bean_id: beanId, date, green_g: int("生豆の重さ g", { minimum: 50, maximum: 30000 }), roasted_g: int("焙煎後の重さ g", { minimum: 1, maximum: 30000 }),
      store_g: int("店舗用 g", { minimum: 0, maximum: 30000 }), online_g: int("オンライン販売用 g（袋詰め前）", { minimum: 0, maximum: 30000 }), note,
      batch: int("同じ日・同じ重さの何回目か（2〜20、任意）", { minimum: 2, maximum: 20 }), confirm_duplicate: bool("CEO が別の焙煎だと確認したときだけ true") },
    ["bean_id", "date", "green_g", "roasted_g", "store_g", "online_g"], true) },
  { name: "record_store_usage", title: "店舗での使用", write: true, repeat: true,
    description: "店舗用の焙煎豆の使用を記録します（brew：抽出・販売、tasting：試飲、waste：廃棄）。オンライン用の豆や販売中の袋は減りません。",
    input: schema({ bean_id: beanId, date, kind: str("brew / tasting / waste", { enum: ["brew", "tasting", "waste"] }), grams: int("グラム", { minimum: 1, maximum: 30000 }), note,
      batch: int("同じ日・同じ量の何回目か（2〜20、任意）", { minimum: 2, maximum: 20 }), confirm_duplicate: bool("CEO が別の使用だと確認したときだけ true") },
    ["bean_id", "date", "kind", "grams"], true) },
  { name: "move_roasted_beans", title: "焙煎豆の移動（店舗用⇄オンライン用）", write: true, repeat: true,
    description: "焙煎豆を店舗用とオンライン用（袋詰め前）の間で移します。",
    input: schema({ bean_id: beanId, from: str("store / online", { enum: ["store", "online"] }), to: str("online / store", { enum: ["store", "online"] }), grams: int("グラム", { minimum: 1, maximum: 30000 }), note },
      ["bean_id", "from", "to", "grams"], true) },
  { name: "pack_bags", title: "袋詰め（販売用の在庫に追加）", write: true, repeat: true,
    description: "オンライン用の焙煎豆を袋に詰め、販売できる袋数に加えます（1袋＝100g）。実際に焙煎した豆だけが対象です。",
    input: schema({ bean_id: beanId, sku: sku(PACK_SKUS), bags: int("袋数（1〜200）", { minimum: 1, maximum: 200 }) }, ["bean_id", "sku", "bags"], true) },
  { name: "adjust_bags", title: "在庫調整（袋）", write: true, repeat: true, destructive: true,
    description: "販売用の袋数を理由つきで直します（count：棚卸しの差、damaged：破損、store_sale：店頭で販売、sample：見本、other：その他（メモ必須））。確保中（決済中・定期便）より下にはできません。受注後焙煎の袋がある商品・ロット・おすすめ枠は対象外です。",
    input: schema({ sku: sku(SKUS.filter((s) => CATALOG[s].managedStock === true)), delta: int("増減（例 -2、+3）。0以外、±200まで", { minimum: -200, maximum: 200 }),
      reason: str("count / damaged / store_sale / sample / other", { enum: ["count", "damaged", "store_sale", "sample", "other"] }), note: str("メモ（other のときは必須、300字まで）", { maxLength: 300 }) },
    ["sku", "delta", "reason"], true) },
  { name: "roast_to_order", title: "受注後焙煎", write: true, repeat: true, destructive: true,
    description: "未焙煎の豆を受注後焙煎で販売します。offer：生豆を確保して袋を販売に出す（1袋あたりの生豆 green_per_bag_g、既定125g）、pack：注文分を焙煎して袋詰めした、withdraw：販売から下げる。生豆は先に棚卸しが必要です。",
    input: schema({ action: str("offer / pack / withdraw", { enum: ["offer", "pack", "withdraw"] }), bean_id: beanId, sku: sku(PACK_SKUS), bags: int("袋数", { minimum: 1, maximum: 200 }),
      green_per_bag_g: int("offer のときの1袋あたりの生豆 g（105〜160、任意）", { minimum: 105, maximum: 160 }) }, ["action", "bean_id", "sku", "bags"], true) },
  // ---- 閻魔 禅の深煎り（2026-12-16, server/zen-roast.js）: a fixed product; the beans, description and bags change here ----
  { name: "get_zen_roast", title: "禅の深煎りの確認",
    description: "閻魔 禅の深煎り（「今、飲んでほしい珈琲」・100g 1,000円・お一人様2袋まで）の、いま使っている豆・商品名・説明・産地と、販売可能袋数（sellable）・決済中（held）・販売済み（sold）、選べる豆の一覧（beanChoices）、最近の変更を返します。",
    input: schema({}, [], false) },
  { name: "set_zen_roast", title: "禅の深煎りの豆・説明の変更", write: true,
    description: "閻魔 禅の深煎りに使う豆（bean）と商品説明を変えます。商品名・価格・購入制限・SKU・過去の注文・在庫は変わりません。豆を変えると、商品名の括弧内の銘柄・産地・精製などの情報がその豆のものになり、ストア・検索・Google の商品フィードにすぐ反映されます（日本語・英語・スペイン語）。" +
      "説明は省略するとその豆から作った定型文になります（reset_description: true で定型文に戻す）。在庫（袋数）は set_zen_bags で別に設定します。",
    input: schema({ bean: str("使う豆（get_zen_roast の beanChoices の名前。例：グアテマラ ケケスケス）", { maxLength: 60 }),
      description_ja: str("商品説明（日本語、600字まで）", { maxLength: 600 }), description_en: str("商品説明（英語、600字まで）", { maxLength: 600 }),
      description_es: str("商品説明（スペイン語、600字まで）", { maxLength: 600 }), reset_description: bool("true: 説明を豆から作る定型文に戻す"),
      reason: str("理由（任意、300字まで）", { maxLength: 300 }) }, [], true) },
  { name: "set_zen_bags", title: "禅の深煎りの販売可能袋数", write: true, destructive: true,
    description: "閻魔 禅の深煎りの販売できる袋数を、指定した最終の数にします（加算ではありません。例：8 → まだ売れていない袋が8袋になる）。いま決済中の袋もこの数に含まれ（決済が完了すればその分が売れ、やめればこの数に戻ります）、決済中の袋より少なくはできません。販売済みの記録・過去の注文は変わりません。同じ操作を再送しても二重には増えません。生豆の入荷登録はしません。",
    input: schema({ bags: int("まだ売れていない袋の最終の数（決済中を含む、0〜200）", { minimum: 0, maximum: 200 }), note: str("メモ（任意、300字まで。例：生豆1,000g・120g→100g で8袋）", { maxLength: 300 }) },
      ["bags"], true) },
  { name: "start_sale", title: "販売開始", write: true,
    description: "販売状態を管理する商品（COMING SOON のある商品）を「販売中」にします。販売できる袋（または受注後焙煎の袋）が1つ以上必要です。非公開の商品は先に unhide_product で再公開してください。",
    input: schema({ sku: sku(CONTROLLED, "販売状態を管理する商品の SKU") }, ["sku"], true) },
  { name: "stop_sale", title: "販売停止", write: true, destructive: true,
    description: "販売状態を管理する商品を「売り切れ」または「COMING SOON」にします（ページには残ります）。ほかの商品をお店から下げるときは hide_product。",
    input: schema({ sku: sku(CONTROLLED, "販売状態を管理する商品の SKU"), status: str("sold_out（売り切れ）/ coming_soon", { enum: ["sold_out", "coming_soon"] }) }, ["sku", "status"], true) },
  { name: "hide_product", title: "商品の非公開", write: true, destructive: true,
    description: "商品をお店の一覧から外し、購入できなくします。過去の注文・売上・在庫・履歴はそのまま残り、unhide_product で元に戻せます。",
    input: schema({ sku: sku(), reason: str("理由（任意、300字まで）", { maxLength: 300 }) }, ["sku"], true) },
  { name: "unhide_product", title: "商品の再公開", write: true,
    description: "hide_product で非公開にした商品を元に戻します（販売状態や在庫は非公開の前のまま）。コードで非表示にしている商品（おすすめ枠の通常品・終売品）は表示されません。",
    input: schema({ sku: sku(), reason: str("理由（任意、300字まで）", { maxLength: 300 }) }, ["sku"], true) },
  { name: "change_price", title: "価格変更", write: true, destructive: true,
    description: "商品の販売価格（税込・円）を変えます。お店の表示と決済の金額が変わり、過去の注文は変わりません。元の価格の半分〜3倍まで。100g の豆を ¥1,000 にはできません（おすすめ枠の特別価格）。おすすめ枠・プロモーション品は変更できません。reset: true で元の価格に戻します。定期便の価格は変わりません。",
    input: schema({ sku: sku(), price: int("新しい価格（円、税込）", { minimum: 100, maximum: 100000 }), reset: bool("true: 元の価格に戻す（price は送らない）"),
      reason: str("理由（任意、300字まで）", { maxLength: 300 }) }, ["sku"], true) },
  // ---- 発送（2026-12-05, server/shop-shipping.js） ----
  { name: "ship_orders", title: "発送済みにする（追跡番号・お客様への発送メール）", write: true, shipping: true,
    description: "CEO が発送を指示した注文（定期便は発送準備済みのもの）を発送済みにし、追跡番号を登録して、お客様に発送メール（追跡番号・日本郵便の追跡サービスの案内つき）を1回だけ送ります。複数の注文を一度に送れます（最大20件）。" +
      "CEO の明確な指示がこの操作の承認です。注文は注文番号（R-から始まる8文字、定期便は SUB-）で指定し、CEO が商品名だけを言ったときは product に入れます（未発送でその商品を含む注文が1件だけのときに決まります）。" +
      "ceo_instruction には CEO の指示の文をそのまま入れてください（注文番号か商品名、追跡番号がその中にある必要があります。推測した値は使えません）。" +
      "1件でも曖昧（注文が複数・見つからない・追跡番号の形が違う・別の注文で使用済み）なら、どの注文にも何もせず NEEDS_CONFIRMATION と questions を返します。CEO に確認してから送り直してください。" +
      "結果の mail がお客様へのメールの送信結果です。必ず CEO に伝えてください。すでに発送済みの注文は発送もメールも繰り返しません。",
    input: schema({
      items: { type: "array", minItems: 1, maxItems: 20, description: "発送する注文（1件ずつ）", items: { type: "object", additionalProperties: false, required: ["method"], properties: {
        order: str("注文番号（例 R-2WTBMRN3、定期便は SUB-XXXXXX）。CEO が言ったとおり", { maxLength: 40 }),
        product: str("CEO が商品で指定したときの商品名（例 カラモ）。注文番号と一緒に言われたときは照合に使います", { maxLength: 60 }),
        method: str("配送方法：letterpack_light（レターパックライト）/ letterpack_plus（レターパックプラス）/ yupack（ゆうパック）/ clickpost（クリックポスト）/ intl_air_packet（国際エアパケット）",
          { enum: Object.keys(require("./shipping-notice").METHODS) }),
        tracking_number: str("追跡番号（お問い合わせ番号）。CEO が言ったとおり（ハイフン・全角可）", { maxLength: 40 }),
        confirm_tracking: bool("追跡番号の確認（形が違う・別の注文と同じ番号）に CEO が「それで合っている」と答えたときだけ true（ceo_instruction には元の指示と CEO の確認の答えの両方をそのまま入れる）"),
      } } },
      ceo_instruction: str("CEO の指示の文（そのまま。注文番号か商品名と追跡番号を含む）", { maxLength: 2000 }),
    }, ["items", "ceo_instruction"], true) },
  { name: "add_tracking", title: "追跡番号を後から登録・訂正", write: true, shipping: true,
    description: "すでに発送済みの注文に、追跡番号を後から登録します（最大20件）。お客様には「お問い合わせ番号のお知らせ」を1回だけ送ります（notify_customer: false で送らない）。" +
      "別の番号が登録済みの注文は、CEO が訂正を指示したときだけ replace: true で直せます（お客様には訂正のメール）。発送メールが送信失敗のままの注文には追跡番号のメールは送らず、resend_shipping_mail で発送メールを再送すると番号も載ります。" +
      "ceo_instruction・曖昧なときの扱いは ship_orders と同じです。",
    input: schema({
      items: { type: "array", minItems: 1, maxItems: 20, description: "追跡番号を登録する注文", items: { type: "object", additionalProperties: false, required: ["tracking_number"], properties: {
        order: str("注文番号（R-から始まる8文字）", { maxLength: 40 }),
        product: str("CEO が商品で指定したときの商品名（発送済みで追跡番号のない注文が1件だけのときに決まります）", { maxLength: 60 }),
        tracking_number: str("追跡番号（CEO が言ったとおり）", { maxLength: 40 }),
        method: str("配送方法が登録と違うと CEO が言ったときだけ", { enum: Object.keys(require("./shipping-notice").METHODS) }),
        replace: bool("登録済みの別の番号を、CEO の訂正の指示で直すときだけ true"),
        notify_customer: bool("false: お客様にメールを送らない（CEO が送らないと言ったときだけ）"),
        confirm_tracking: bool("追跡番号の確認に CEO が「合っている」と答えたときだけ true"),
      } } },
      ceo_instruction: str("CEO の指示の文（そのまま）", { maxLength: 2000 }),
    }, ["items", "ceo_instruction"], true) },
  { name: "resend_shipping_mail", title: "発送メールの再送（送信失敗のみ）", write: true, shipping: true,
    description: "送信に失敗した発送メール（または追跡番号のメール）を1回だけ再送します。送信済み・送信中・不明のメールは再送しません（状態を返します）。ceo_instruction（注文番号を含む CEO の指示の文）が必要です。",
    input: schema({ order: str("注文番号（R-から始まる8文字）", { maxLength: 40 }),
      ceo_instruction: str("CEO の指示の文（そのまま。注文番号を含む）", { maxLength: 2000 }) }, ["order", "ceo_instruction"], true) },
  { name: "order_notice", title: "注文の通知：確認済み・再送", write: true, shipping: true,
    description: "注文の通知（admin：店舗への新規注文メール、customer：お客様への注文確認メール）を、確認済みにする（checked：Gmail の送信済みにあった・別の方法で連絡した。メールは送りません）か、再送する（resend：送信失敗・不明・以前の方式のものだけ。1回）。" +
      "get_orders の notices.needsCheck が対象です。どちらか CEO の指示に従ってください。ceo_instruction（注文番号を含む CEO の指示の文）が必要です。",
    input: schema({ order: str("注文番号（R-から始まる8文字）", { maxLength: 40 }), action: str("checked / resend", { enum: ["checked", "resend"] }),
      kind: str("admin / customer / both（省略：both）", { enum: ["admin", "customer", "both"] }),
      ceo_instruction: str("CEO の指示の文（そのまま。注文番号を含む）", { maxLength: 2000 }) }, ["order", "action", "ceo_instruction"], true) },
  // ---- メールを送信せずに対応完了（2026-12-16, server/order-completion.js） ----
  { name: "complete_orders", title: "メールを送信せずに対応完了", write: true,
    description: "すでに対応済み（発送・受け取り済み、または別の方法で対応済み）の注文を、メールを一切送らずに「対応完了」にします（最大20件）。店舗への通知・お客様へのメール・再送は発生しません。" +
      "注文は発送済みになり、未対応の一覧・発送期限の確認・毎日の【要確認】メールの対象から外れます。注文の通知（新規注文メール・確認メール）は確認済みになります（以前の方式で記録がない注文も可）。" +
      "配送方法や追跡番号が分からないときは入れないでください（架空の情報は登録しません）。決済・売上・在庫は変わりません。1つの注文は1回だけ完了します（もう一度送っても何も変わりません）。" +
      "注文は注文番号で指定し、ceo_instruction に CEO の指示の文（注文番号を含む）をそのまま入れてください。1件でも曖昧ならどの注文にも何もせず NEEDS_CONFIRMATION を返します。",
    input: schema({
      items: { type: "array", minItems: 1, maxItems: 20, description: "対応完了にする注文（1件ずつ）", items: { type: "object", additionalProperties: false, required: ["order"], properties: {
        order: str("注文番号（例 R-2EHK2W1Y）。CEO が言ったとおり", { maxLength: 40 }),
        method: str("配送方法（CEO が言ったときだけ。分からなければ入れない）", { enum: Object.keys(require("./shipping-notice").METHODS) }),
      } } },
      note: str("メモ（任意、300字まで。例：対応済み・商品受取済み）", { maxLength: 300 }),
      ceo_instruction: str("CEO の指示の文（そのまま。注文番号を含む）", { maxLength: 2000 }),
    }, ["items", "ceo_instruction"], true) },
];
const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

function listTools() {
  return TOOLS.map((t) => ({
    name: t.name, title: t.title, description: t.description, inputSchema: t.input,
    annotations: { title: t.title, readOnlyHint: !t.write, destructiveHint: Boolean(t.destructive), idempotentHint: Boolean(t.write), openWorldHint: false },
    securitySchemes: [{ type: "oauth2", scopes: ["shop"] }],
    _meta: { securitySchemes: [{ type: "oauth2", scopes: ["shop"] }] },
  }));
}

// ---- Argument checks (the domain functions check everything again) ---------------------------------------------------
function checkArgs(tool, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new ToolError("INVALID_ARGUMENTS");
  const { properties, required } = tool.input;
  const extra = Object.keys(args).filter((k) => !Object.prototype.hasOwnProperty.call(properties, k));
  if (extra.length) throw new ToolError("INVALID_ARGUMENTS", { unknown: extra });
  const missing = required.filter((k) => args[k] === undefined || args[k] === null);
  if (missing.length) throw new ToolError("INVALID_ARGUMENTS", { missing });
  for (const [k, v] of Object.entries(args)) {
    const p = properties[k];
    if (v === undefined || v === null) continue;
    if (p.type === "integer" && (!Number.isSafeInteger(v) || (p.minimum !== undefined && v < p.minimum) || (p.maximum !== undefined && v > p.maximum))) throw new ToolError("INVALID_ARGUMENTS", { field: k });
    if (p.type === "string" && (typeof v !== "string" || (p.enum && !p.enum.includes(v)) || (p.maxLength && v.length > p.maxLength) || (p.pattern && !new RegExp(p.pattern).test(v)))) throw new ToolError("INVALID_ARGUMENTS", { field: k });
    if (p.type === "boolean" && typeof v !== "boolean") throw new ToolError("INVALID_ARGUMENTS", { field: k });
    if (p.type === "array") {
      if (!Array.isArray(v) || v.length < (p.minItems || 0) || v.length > (p.maxItems || 100)) throw new ToolError("INVALID_ARGUMENTS", { field: k });
      v.forEach((item, i) => {
        try { checkArgs({ input: { properties: p.items.properties, required: p.items.required || [] } }, item); } catch (e) {
          throw new ToolError("INVALID_ARGUMENTS", { field: `${k}[${i}]`, ...(e.detail || {}) });
        }
      });
    }
  }
}

// ---- Readers (compact answers, no customer data) ---------------------------------------------------------------------
async function products(db, { now, env }) {
  const r = await require("./admin-products").adminProducts(db, { now, inventoryEnabled: env.INVENTORY_ENABLED === "true" });
  return {
    asOf: r.asOf,
    products: r.products.filter((p) => p.sku && CATALOG[p.sku]).map((p) => ({ sku: p.sku, name: p.name, price: p.price, basePrice: p.basePrice, priceChanged: p.priceSet,
      hidden: p.hiddenByShop, storefront: p.storefront, saleStatus: p.saleStatus, saleControlled: p.controlled,
      bags: p.stock ? { sellable: p.stock.sellable, held: p.stock.held, sold: p.stock.sold, unroasted: p.stock.unroasted } : null,
      lot: p.lot ? { id: p.lot.id, sellable: p.lot.sellable } : null, beanId: p.beanId, canChangePrice: Boolean(p.settings && !p.settings.priceFixed),
      priceRange: p.settings?.priceRange || null })),
    beans: r.beans.map((b) => ({ beanId: b.beanId, name: b.name, greenG: b.greenG, greenCounted: b.greenG !== null, storeG: b.storeG, onlineG: b.onlineG,
      unroastedBags: b.unroastedBags, greenReservedG: b.greenReservedG, packSkus: b.packSkus })),
    notes: ["storefront: on_sale（購入可）/ sold_out / coming_soon / hidden（一覧にない）/ unknown。", "bags.sellable が販売できる袋数。held は決済中・定期便で確保中。",
      "greenG が null の生豆は棚卸し前で、残量は不明です。"],
  };
}

async function history(db, { kind, bean_id: beanIdArg, limit = 20 }) {
  const n = Math.min(Math.max(limit, 1), 50);
  if (kind === "beans") return { entries: await beans.ledger(db, { limit: n, beanId: beanIdArg || null }) };
  if (kind === "roasts") return { roasts: await beans.roasts(db, { limit: n }) };
  if (kind === "products") return { entries: await require("./product-settings").history(db, { limit: n }) };
  return { entries: await require("./mcp-oauth").auditList(db, { limit: n }) };
}

// ---- Same-content check ---------------------------------------------------------------------------------------------------
const canonical = (args) => JSON.stringify(Object.keys(args).filter((k) => !["request_id", "dry_run", "confirm_repeat", "note", "reason"].includes(k)).sort()
  .map((k) => [k, args[k]]));
async function checkRepeat(db, { tool, args, grantId, now }) {
  const ref = db.collection(REPEATS).doc(sha(`${grantId}|${tool.name}|${canonical(args)}`));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.exists ? snap.data() : null;
    const recent = d && now - (d.at?.toMillis ? d.at.toMillis() : Number(d.at)) < REPEAT_WINDOW_MS;
    if (recent && d.requestId !== args.request_id && args.confirm_repeat !== true) throw new ToolError("REPEAT_SUSPECTED", { previousAt: new Date(d.at?.toMillis ? d.at.toMillis() : d.at).toISOString() });
    return () => ref.set({ requestId: args.request_id, tool: tool.name, at: new Date(now), expiresAt: new Date(now + REPEAT_WINDOW_MS) });
  });
}

// ---- Running a tool --------------------------------------------------------------------------------------------------------
async function run(db, name, args, { grant, now = Date.now(), env = process.env, writeEnabled = true, shipping = null }) {
  const tool = BY_NAME.get(name);
  if (!tool) throw new ToolError("UNKNOWN_TOOL");
  checkArgs(tool, args || {});
  const a = args || {};
  if (!tool.write) {
    if (name === "get_products") return products(db, { now, env });
    if (name === "get_sales") return require("./factory-store-ops").overview(db, { from: a.from, to: a.to }, now);
    if (name === "get_orders") return require("./factory-store-ops").list(db, { view: a.view || "open", kind: a.kind || "all" }, now);
    if (name === "get_zen_roast") return require("./zen-roast").overview(db, { now });
    return history(db, a);
  }
  if (!writeEnabled || grant.access !== "write") throw new ToolError("WRITE_NOT_ALLOWED");
  const grantKey = sha(grant.grantId).slice(0, 16);
  const actor = `mcp-chatgpt:${grantKey}`;
  // The connection's own namespace: ChatGPT's id never meets an id of the admin page or of another connection.
  const requestId = `mcp-${grantKey.slice(0, 8)}-${a.request_id}`;
  const dryRun = a.dry_run === true;
  const opts = { requestId, actor, channel: CHANNEL, now };
  // No mail sender is needed or passed: this tool sends nothing (server/order-completion.js).
  if (name === "complete_orders") {
    const ctx = { actor, now, keyPrefix: `mcp-${grantKey.slice(0, 8)}`, instruction: a.ceo_instruction ?? null, requireInstruction: true, log: shipping?.log || console };
    return require("./shop-shipping").completeOrders(db, { items: a.items, request_id: a.request_id, dry_run: dryRun, note: a.note || "" }, ctx);
  }
  if (tool.shipping) {
    // The shop's mail and notices (server/index.js); without them nothing is shipped (a customer would get no mail).
    if (!shipping?.sendMail) throw new ToolError("SHIPPING_UNAVAILABLE");
    const ss = require("./shop-shipping");
    const ctx = { actor, now, keyPrefix: `mcp-${grantKey.slice(0, 8)}`, instruction: a.ceo_instruction ?? null, requireInstruction: true,
      sendMail: shipping.sendMail, log: shipping.log || console, onMailFailed: shipping.onMailFailed || null, orderMails: shipping.orderMails || null };
    if (name === "ship_orders") return ss.ship(db, { items: a.items, request_id: a.request_id, dry_run: dryRun }, ctx);
    if (name === "add_tracking") return ss.addTracking(db, { items: a.items, request_id: a.request_id, dry_run: dryRun }, ctx);
    if (dryRun) return { status: "PREVIEW", applied: false, tool: name, input: { order: a.order, action: a.action, kind: a.kind }, note: "何もしていません。dry_run なしで送ると実行します。" };
    if (name === "resend_shipping_mail") return ss.resendShippingMail(db, { order: a.order }, ctx);
    return ss.orderNotice(db, { order: a.order, kind: a.kind || "both", action: a.action }, ctx);
  }
  if (name === "set_zen_roast" || name === "set_zen_bags") {
    const zen = require("./zen-roast");
    try {
      if (name === "set_zen_bags") return await zen.setBags(db, { bags: a.bags, requestId, actor, channel: CHANNEL, note: a.note || "" }, { now, dryRun });
      if (a.reset_description === true && [a.description_ja, a.description_en, a.description_es].some((v) => v !== undefined)) throw new ToolError("INVALID_ARGUMENTS", { field: "reset_description / description_*" });
      const description = a.reset_description === true ? null
        : [a.description_ja, a.description_en, a.description_es].some((v) => v !== undefined) ? { ja: a.description_ja, en: a.description_en, es: a.description_es } : undefined;
      return await zen.setRoast(db, { bean: a.bean, description, requestId, actor, channel: CHANNEL, reason: a.reason || "" }, { now, dryRun });
    } catch (error) {
      if (error instanceof zen.ZenRoastError) throw new ToolError(error.code, error.detail || undefined);
      throw error;
    }
  }
  if (name === "change_price" && (a.reset === true) === (a.price !== undefined)) throw new ToolError("INVALID_ARGUMENTS", { field: "price / reset" });
  if (name === "move_roasted_beans" && a.from === a.to) throw new ToolError("INVALID_ARGUMENTS", { field: "from / to" });
  const settings = require("./product-settings");
  // Changes that only set a state (sale status, 非公開, price) are safe to repeat; the others are checked for a double entry.
  const remember = tool.repeat && !dryRun ? await checkRepeat(db, { tool, args: a, grantId: grant.grantId, now }) : null;
  if (dryRun && !["hide_product", "unhide_product", "change_price", "adjust_bags"].includes(name)) {
    return { dryRun: true, applied: false, tool: name, input: a, current: (await products(db, { now, env })).beans.find((b) => b.beanId === a.bean_id) || null,
      note: "記録していません。内容を確認してから dry_run なしで実行してください（残量・重複などは実行時に確認されます）。" };
  }
  const result = await ({
    record_green_beans: () => beans.green(db, { beanId: a.bean_id, kind: a.kind, grams: a.grams, note: a.note }, { ...opts, confirmDuplicate: a.confirm_duplicate === true }),
    record_roast: () => beans.recordRoast(db, { beanId: a.bean_id, date: a.date, greenG: a.green_g, roastedG: a.roasted_g, storeG: a.store_g, onlineG: a.online_g, note: a.note, batch: a.batch },
      { ...opts, maxAgeDays: MAX_AGE_DAYS, confirmDuplicate: a.confirm_duplicate === true }),
    record_store_usage: () => beans.recordUsage(db, { beanId: a.bean_id, date: a.date, kind: a.kind, grams: a.grams, note: a.note, batch: a.batch },
      { ...opts, maxAgeDays: MAX_AGE_DAYS, confirmDuplicate: a.confirm_duplicate === true }),
    move_roasted_beans: () => beans.transfer(db, { beanId: a.bean_id, from: a.from, to: a.to, grams: a.grams, note: a.note }, opts),
    pack_bags: () => beans.pack(db, { beanId: a.bean_id, sku: a.sku, bags: a.bags }, opts),
    adjust_bags: () => require("./admin-products").adjustBags(db, { sku: a.sku, delta: a.delta, reason: a.reason, note: a.note || "", requestId, actor, channel: CHANNEL }, { now, dryRun }),
    roast_to_order: () => ({ offer: () => beans.offerRoastToOrder(db, { beanId: a.bean_id, sku: a.sku, bags: a.bags, greenPerBagG: a.green_per_bag_g }, opts),
      pack: () => beans.packRoastToOrder(db, { beanId: a.bean_id, sku: a.sku, bags: a.bags }, opts),
      withdraw: () => beans.withdrawRoastToOrder(db, { beanId: a.bean_id, sku: a.sku, bags: a.bags }, opts) })[a.action](),
    start_sale: () => require("./sale-status").setStatus(db, { sku: a.sku, status: "on_sale", requestId, actor }, { now }),
    stop_sale: () => require("./sale-status").setStatus(db, { sku: a.sku, status: a.status, requestId, actor }, { now }),
    hide_product: () => settings.change(db, { sku: a.sku, hidden: true, requestId, actor, channel: CHANNEL, reason: a.reason || "" }, { now, dryRun }),
    unhide_product: () => settings.change(db, { sku: a.sku, hidden: false, requestId, actor, channel: CHANNEL, reason: a.reason || "" }, { now, dryRun }),
    change_price: () => settings.change(db, { sku: a.sku, price: a.reset === true ? null : a.price, requestId, actor, channel: CHANNEL, reason: a.reason || "" }, { now, dryRun }),
  })[name]();
  if (remember && result?.applied !== false) await remember().catch(() => {});
  // setStatus answers its own `status` (the sale status).
  if (name === "start_sale" || name === "stop_sale") { const { status, ...rest } = result; return { ...rest, saleStatus: status }; }
  return result;
}

// What ChatGPT tells the CEO for the usual refusals (the code is always returned too).
const HELP = {
  INVALID_BEAN: "使う豆を指定してください（get_zen_roast の beanChoices の名前）。",
  UNKNOWN_BEAN: "その豆は選べません。get_zen_roast の beanChoices から選んでください。",
  AMBIGUOUS_BEAN: "当てはまる豆が複数あります（detail.candidates）。どの豆か CEO に確認してください。",
  INVALID_DESCRIPTION: "商品説明は各言語600字までです。",
  INVALID_BAGS: "袋数は0〜200の整数（最終の数）で指定してください。",
  NOTHING_TO_CHANGE: "変更する内容がありません。",
  ZEN_NOT_IN_SLOT: "禅の深煎りがおすすめ枠にないため、変更できません。",
  WRITE_NOT_ALLOWED: "この接続は確認のみです。記録・変更するには、管理画面の 設定 → ChatGPT との接続 で接続をやり直し、「確認と記録・変更」を選んでください。",
  REPEAT_SUSPECTED: "同じ内容の操作を10分以内にすでに行っています。二重登録の可能性があります。CEO に確認し、別の作業なら confirm_repeat: true で、同じ作業の再送なら同じ request_id で送ってください。",
  DUPLICATE_SUSPECTED: "同じ内容の記録がすでにあります。CEO に確認し、別の作業なら confirm_duplicate: true（焙煎・使用なら batch に回数）で送ってください。",
  REQUEST_ID_CONFLICT: "この request_id は別の内容で使われています。新しい操作には新しい request_id を使ってください。",
  GREEN_COUNT_FIRST: "生豆の棚卸しが先に必要です（record_green_beans kind=count）。",
  INSUFFICIENT_GREEN_STOCK: "生豆が足りません。量を確認してください。",
  INSUFFICIENT_STORE_STOCK: "店舗用の焙煎豆が足りません。",
  INSUFFICIENT_ONLINE_STOCK: "オンライン用の焙煎豆が足りません。",
  ON_SALE_NEEDS_STOCK: "販売できる袋がありません。先に袋詰め（pack_bags）か受注後焙煎（roast_to_order offer）をしてください。",
  NOT_SALE_CONTROLLED: "この商品は販売状態を切り替える商品ではありません。お店から下げる・戻すには hide_product / unhide_product を使ってください。",
  PRICE_OUT_OF_RANGE: "元の価格から離れすぎています（半分〜3倍）。大きな変更はコードでの変更が必要です。",
  PRICE_FIXED: "おすすめ枠・プロモーション品の価格は変更できません。",
  SPECIAL_PRICE_RESERVED: "100g ¥1,000 はおすすめ枠だけの特別価格です。",
  BELOW_HELD: "決済中・定期便で確保している袋より少なくはできません。",
  ROAST_TO_ORDER_OPEN: "受注後焙煎の袋がある間は、受注後焙煎（roast_to_order）で操作してください。",
  INVALID_ARGUMENTS: "入力が正しくありません。detail を見て直してください。",
  SHIPPING_UNAVAILABLE: "発送の処理が今は使えません（何もしていません）。少し待ってからもう一度お試しください。",
  INSTRUCTION_REQUIRED: "CEO の指示の文（ceo_instruction）が必要です。",
  TOO_MANY: "一度に20件までです。分けてください。",
  UNAVAILABLE: "通知の処理が今は使えません（何もしていません）。",
  MAIL_NOT_FAILED: "再送できるのは送信に失敗したメールだけです。",
  NOT_SHIPPED: "この注文はまだ発送済みではありません。",
  TRACKING_ALREADY_SET: "別の追跡番号が登録済みです。訂正なら replace: true。",
  LOSS_RATE_OUT_OF_RANGE: "焙煎のロス率が範囲外です（8〜30%）。重さを確認してください。",
  ALLOCATION_MISMATCH: "店舗用とオンライン用の合計が焙煎後の重さと一致しません。",
};

module.exports = { TOOLS, CHANNEL, REPEATS, REPEAT_WINDOW_MS, ToolError, listTools, checkArgs, run, HELP };
