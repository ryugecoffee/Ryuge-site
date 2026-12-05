# ChatGPT から店舗を管理する（龍華珈琲専用の MCP 連携、2026-12-04）

日々の店舗管理（入荷・焙煎・店舗使用・在庫調整・販売開始／停止・非公開／再公開・価格変更・売上と注文の確認）を、ChatGPT との会話で行えます。管理画面（`https://coffee.ryuge.biz/admin`）は、確認とたまに使う操作のための補助です。

- **Factory は使いません。** ChatGPT は決済サーバー（Render の Ryuge-site）の MCP エンドポイントに直接つながります。
- **新しい有料サービスはありません。**
- **在庫や価格の変更に、PR やデプロイは要りません。** どの操作も Firestore の記録を変えるだけです。

## 1. ChatGPT に接続する（最初に1回）

ChatGPT の画面の名前は変わることがあります。2026年12月時点の手順です。

1. ChatGPT（`https://chatgpt.com`）で **プラグイン／アプリとコネクタ**（`https://chatgpt.com/plugins`）を開きます。
2. **＋** → **Add custom MCP server（カスタム MCP サーバーを追加）** を選びます。
   - 画面にこの項目がない場合：**設定 → アプリとコネクタ → 詳細設定** で **開発者モード** をオンにすると表示されます。
3. 次のように入力します。
   - 名前：`龍華珈琲`
   - 説明：`龍華珈琲の在庫・焙煎・販売・価格の管理`
   - 接続（URL）：**`https://ryuge-site.onrender.com/mcp`**
   - 認証：**OAuth**
     - クライアント ID とシークレットは空欄のままにします（自動で登録されます）。
4. 注意書きを確認し、**I understand and want to continue（理解して続行）** → **作成** を押します。
5. `coffee.ryuge.biz/admin/connect`（龍華珈琲の「ChatGPT との接続」画面）が開きます。
   - パスキー（Touch ID・Face ID）でログインします。
   - **確認と記録・変更** を選び、**パスキーで確認して許可する** を押します（もう一度 Touch ID）。
     - 確認だけに使う場合は **確認のみ** を選びます。
6. ChatGPT に戻ると、ツールの一覧（16個）が表示されます。これで完了です。
   - ChatGPT の更新後にツールが古い場合は、接続を開いて **Refresh（更新）** を押します。

使うとき：会話の入力欄の **＋**（ツール）から「龍華珈琲」を選ぶか、「龍華珈琲で〜」と頼みます。

## 2. 頼み方の例

| やりたいこと | ChatGPT への頼み方の例 |
| --- | --- |
| 今の状況 | 「龍華珈琲の在庫と販売状況を見せて」 |
| 生豆の入荷 | 「ケニアの生豆が 3kg 入荷した」 |
| 棚卸し | 「パナマの生豆を量ったら 1,850g だった。棚卸しして」 |
| 焙煎 | 「今日コロンビアを 1,000g 焙煎して 840g。店舗用 340g、残りはオンライン用」 |
| 店舗使用 | 「今日ジンマを店で 60g 抽出に使った」 |
| 袋詰め | 「コロンビアを 5 袋詰めて販売在庫に入れて」 |
| 在庫調整 | 「キンディオの袋が1つ破損したので在庫を1減らして」 |
| 受注後焙煎 | 「パナマを受注後焙煎で 15 袋、販売開始して」 |
| 販売開始・停止 | 「ケニアを販売中にして」「パナマを売り切れにして」 |
| 非公開・再公開 | 「カラモをお店から一時的に下げて」「カラモを再公開して」 |
| 価格変更 | 「カラモを 2,000 円にして」「カラモを元の価格に戻して」 |
| 売上 | 「今月の売上を商品別に」「昨日の売上は？」 |
| 注文 | 「未発送の注文は？」「発送が遅れている注文はある？」 |
| 発送 | 「R-2WTBMRN3 をクリックポストで発送した。追跡番号は 1234-5678-9012」「カラモの注文をレターパックライトで発送、1111-2222-3333」 |
| 複数の発送 | 「R-AAAAAAAA はゆうパック 1111-2222-3333、R-BBBBBBBB はクリックポスト 4444-5555-6666 で発送」 |
| 追跡番号の後登録・訂正 | 「R-2WTBMRN3 の追跡番号は 1234-5678-9012」「R-2WTBMRN3 の番号を 1234-5678-9013 に直して」 |
| メールの再送 | 「R-2WTBMRN3 の発送メールを再送して」（送信に失敗したものだけ） |
| 注文の通知 | 「R-3C7CW5FG の通知は確認済みにして」「R-3C7CW5FG のお客様メールを再送して」 |

ChatGPT は、記録・変更の前に内容を確認します。止まった場合は、理由（`message`）がそのまま伝えられます（例：生豆が足りない、二重登録の疑い）。止まった操作は何も記録されていません。

## 3. ChatGPT からできること・できないこと

| ツール | 内容 | 使う仕組み（管理画面と同じ） |
| --- | --- | --- |
| `get_products` | 全商品の価格・公開・販売状態・袋数、豆ごとのグラム | `server/admin-products.js` |
| `get_sales` | 期間の売上（商品別・定期便・発送待ち） | `server/factory-store-ops.js` overview |
| `get_orders` | 注文・定期便の発送一覧（都道府県まで） | `server/factory-store-ops.js` list |
| `get_history` | 豆の台帳・焙煎記録・価格と公開の変更・ChatGPT の操作記録 | 各記録 |
| `record_green_beans` | 生豆の入荷・棚卸し | `server/bean-stock.js` green |
| `record_roast` | 焙煎（減量率 8〜30%、配分の合計を確認） | recordRoast |
| `record_store_usage` | 店舗用の使用（抽出・試飲・廃棄） | recordUsage |
| `move_roasted_beans` | 店舗用⇄オンライン用 | transfer |
| `pack_bags` | 袋詰め（販売在庫に追加） | pack |
| `adjust_bags` | 袋の在庫調整（理由つき、確保中より下は不可） | `server/admin-products.js` adjustBags |
| `roast_to_order` | 受注後焙煎（販売枠に追加・注文分の袋詰め・枠を減らす） | offer/pack/withdrawRoastToOrder |
| `start_sale` / `stop_sale` | 販売中／売り切れ・COMING SOON（パナマ・ケニアなど販売状態を管理する商品） | `server/sale-status.js` setStatus |
| `hide_product` / `unhide_product` | 非公開・再公開 | `server/product-settings.js` |
| `change_price` | 価格変更・元の価格に戻す | `server/product-settings.js` |
| `ship_orders` | 発送済み・追跡番号・お客様への発送メール（複数可） | `server/shop-shipping.js` → order-fulfillment shipOrderAndNotify |
| `add_tracking` | 発送済みの注文の追跡番号の後登録・訂正（お知らせメール） | addTrackingAndNotify |
| `resend_shipping_mail` | 送信に失敗した発送メールの再送（1回） | resendOrderMail |
| `order_notice` | 注文の通知（店舗・お客様）の確認済み／再送 | `server/order-mails.js` markChecked / requestResend |

発送は CEO の明確な指示がそのまま承認です（管理画面での承認は不要）。詳しくは `docs/shipping-from-chat.md`。

**できないこと**（管理画面で行います）：
- 返金・決済
- 顧客の氏名や住所、連絡先の閲覧（送り状の住所は管理画面で）
- 定期便の発送準備（豆の選択）
- 定期便の契約
- 焙煎記録の訂正
- コードの変更

## 4. 非公開・価格のしくみ（管理画面の 商品 → 販売・公開 でも同じ操作ができます）

- **非公開**
  - お店の一覧から外れ、決済サーバーも購入を受け付けません（見積もり・決済とも）。
  - 過去の注文・売上・在庫・確保中の袋・すべての履歴はそのまま残ります。
  - **再公開** で元に戻ります。
  - おすすめ枠の通常品・終売品など、コードで非表示にしている商品は、再公開しても表示されません。
- **価格**
  - お店の表示と、これからの決済の金額が変わります。過去の注文の金額は変わりません。
  - 次の場合は変更できません。
    - 元の価格の半分〜3倍の範囲外（打ち間違い防止）
    - 100g の豆を ¥1,000 にする（おすすめ枠だけの特別価格）
    - おすすめ枠・プロモーション品
  - 元の価格（`server/catalog.js`）を変えるときだけ、コードの変更が必要です。
  - 定期便の価格（Stripe）は変わりません。
- **記録**：変更はすべて `productSettingsLog` に残ります（誰が・どこから・前後の値）。

## 5. 安全のしくみ

- **接続の許可**
  - ChatGPT に権限を与えられるのは CEO だけです。
  - 許可の直前に、パスキー（Touch ID・Face ID）で本人確認をします（5分以内のパスキーのログインが必須）。
  - 「確認のみ」か「確認と記録・変更」かを選べます。
- **接続できる相手**
  - ChatGPT の転送先（`https://chatgpt.com/…`）だけです。ほかのサイトは登録できません。
  - PKCE（S256）は必須で、許可のコードは5分・1回限りです。
    - コードが2回使われた場合、その接続は自動で終了します。
- **トークン**
  - アクセストークンの有効期間は1時間、更新トークンは30日です。更新のたびに入れ替わり、古いものは使えません。
  - 接続そのものは最長180日で終わり、その後はもう一度許可します。
  - サーバーにはハッシュ（SHA-256）だけを保存します。
- **毎回の確認**：トークンの有効期限、接続が終了していないこと、接続先、許可した CEO が今の CEO であること。
  - Render の `SHOP_OWNER_EMAIL` を変えると、すべての接続が終わります。
- **二重登録の防止**
  - 各操作には ChatGPT が付ける ID（`request_id`）があり、同じ ID の再送は最初の結果を返すだけです。
  - 同じ内容の操作を10分以内に別の ID でもう一度行うと、二重登録の疑いで止まり、CEO の確認を求めます。
  - 生豆の入荷（7日以内の同じ重さ）・焙煎・店舗使用（30分以内）は、台帳自身の重複確認もあります。
- **管理画面と同じ確認**：在庫がマイナスにならない、確保中の袋は減らせない、受注後焙煎の生豆は確保したまま、販売中にできるのは販売できる袋があるときだけ、など。
- **記録**
  - ChatGPT の操作はすべて `mcpAudit` に残ります（ツール・結果・商品・数量。メモや顧客情報は残しません）。
  - 在庫の各記録には `mcp-chatgpt:<接続>` と経路 `mcp-chatgpt` が付きます。
  - 管理画面の 設定 → **ChatGPT との接続** → 「ChatGPT からの操作の記録」で見られます。
- **顧客情報**：ChatGPT には氏名・住所・メール・電話を渡しません（注文は都道府県まで）。

## 6. 接続を終える・止める

- **1つの接続を終える**：管理画面の 設定 → ChatGPT との接続 → **接続を終了**。すぐに使えなくなります。
- **緊急停止**：Render の Ryuge-site → Environment で設定します。

| 変数 | 値 | 効果 |
| --- | --- | --- |
| `MCP_ENABLED` | `false` | ChatGPT 連携をすべて止める（MCP・OAuth とも 404） |
| `MCP_WRITE_ENABLED` | `false` | 確認だけにする（記録・変更はすべて拒否） |
| `MCP_PUBLIC_URL` | ふだんは未設定（`https://ryuge-site.onrender.com`） | 接続先のアドレスを変えるときだけ |
| `MCP_REDIRECT_URIS` | ふだんは未設定 | ChatGPT 以外の転送先を追加するときだけ（カンマ区切り） |

**ふだんは環境変数の追加は不要です。** 必要なのは、すでに設定済みの次の3つだけです。
- `COFFEE_SUBSCRIPTION_FULFILLMENT_ENABLED=true`
- `SHOP_STAFF_EMAILS`
- `SHOP_OWNER_EMAIL`

## 7. 技術メモ

- 接続先：`POST https://ryuge-site.onrender.com/mcp`
  - MCP Streamable HTTP（セッションなし・JSON 応答）。protocolVersion は 2025-11-25 / 2025-06-18 / 2025-03-26。
- OAuth 2.1 の各エンドポイント
  - メタデータ：`/.well-known/oauth-protected-resource/mcp`、`/.well-known/oauth-authorization-server`
  - 登録（RFC 7591）：`/oauth/register`
  - トークン：`/oauth/token`
  - 失効：`/oauth/revoke`
  - 許可画面：`https://coffee.ryuge.biz/admin/connect`（パスキーの RP が coffee.ryuge.biz のため）
- コード：`server/mcp-oauth.js`（OAuth）、`server/mcp-server.js`（MCP）、`server/mcp-tools.js`（ツール）、`server/product-settings.js`（非公開・価格）
- Firestore のコレクション
  - `mcpClients` `mcpCodes` `mcpGrants` `mcpTokens` `mcpAudit` `mcpRecent`
  - `productSettings` `productSettingsLog`
- テスト：`server/mcp-emulator.test.js`（Firestore エミュレーターで、登録→許可→トークン→各ツール→監査→非公開・価格を通しで確認）
- 以前の Factory 経由の `beans.record` / `beans.report`（`server/factory-refund-api.js`）は、Factory の廃止により呼ばれていません。止めるには `FACTORY_REFUND_API_ENABLED` を未設定のままにします（既定でオフ）。
