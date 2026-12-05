# 発送をチャットで完結する（ChatGPT・RYUGE AI Company）（2026-12-05）

管理画面を開かずに、ChatGPT か RYUGE AI Company（Jennifer）に注文・配送方法・追跡番号を伝えるだけで、発送済みの登録とお客様への発送メールまで終わります。
ChatGPT と Company は同じ処理（`server/shop-shipping.js`、MCP ツール）を使います。発送そのものは管理画面と同じコード（`server/order-fulfillment.js`）です。

## できること
| 頼み方 | ツール | 内容 |
|---|---|---|
| 「未発送の注文は？」 | `get_orders` | 未発送・遅れ・発送済みの一覧（注文番号・商品・都道府県・配送方法・追跡番号・メールの状態） |
| 「R-XXXXXXXX をクリックポストで発送、追跡番号 1234-5678-9012」 | `ship_orders` | 発送済み＋追跡番号＋お客様への発送メール（1回だけ）。複数の注文を一度に（20件まで） |
| 「カラモの注文をレターパックライトで発送、1111-2222-3333」 | `ship_orders` | 商品名だけでも、未発送でその商品を含む注文が1件だけなら決まります |
| 「R-XXXXXXXX の追跡番号は 1234-5678-9012」 | `add_tracking` | 発送済みの注文に後から登録。お客様に「お問い合わせ番号のお知らせ」を1回 |
| 「R-XXXXXXXX の番号を直して、正しくは …」 | `add_tracking`（replace） | 訂正。お客様に「お問い合わせ番号の訂正」を1回。前の番号は記録に残ります |
| 「R-XXXXXXXX の発送メールを再送して」 | `resend_shipping_mail` | 送信に失敗したメールだけ、1回 |
| 「R-XXXXXXXX の通知は確認済みに」「お客様メールを再送して」 | `order_notice` | 注文の通知（`docs/order-notices.md`）の確認済み・再送 |

定期便は、管理画面で発送準備（豆の選択）を済ませた便を `ship_orders`（SUB-XXXXXX）で発送できます。

## 承認のしかた
CEO の明確な指示が承認です。別に管理画面で承認する必要はありません。その代わりに、次のすべてを満たすときだけ実行します。
- 接続そのもの：CEO がパスキーで許可し、「確認と記録・変更」を選んだ接続だけ（ChatGPT・Company とも同じ）。設定 → ChatGPT との接続 で、いつでも終えられます。
- **CEO の言葉に、注文番号（または商品名）と追跡番号がそのまま入っていること**。Company は CEO のメッセージそのもの（会話の記録から読む）を、ChatGPT は CEO の指示の文（`ceo_instruction`）を渡します。AI が推測した番号は使えません。
- **少しでも曖昧なら、何もしない**：注文が見つからない・複数当てはまる・商品が注文と合わない・追跡番号の形が配送方法と違う（国内は数字11〜12桁、国際は英字2＋数字9＋JP で検査数字も確認）・別の注文で使った番号、のどれか1つでもあれば、まとめて頼んだ全件を止めて `NEEDS_CONFIRMATION` と質問を返します。CEO が答えてから送り直します。

## 二重にならないしくみ
- 1件ごとに、依頼の ID（ChatGPT の request_id／Company のメッセージ）と注文の組で1回だけ動きます。同じ依頼の再送は最初の答えを返します。
- 発送済みの注文は、別の依頼でも発送し直しません。発送メールは、発送済みにするのと同じ処理の中で「1通だけ送る権利」を取るため、同時に頼まれても1通です（`shippingMails/order_{PaymentIntent}`）。
- 追跡番号のメールは番号ごとに1通（`shippingMails/order_{PaymentIntent}_t_{番号}`）。発送メールが送信失敗のままなら追跡番号のメールは送らず、発送メールの再送に番号が載ります。
- 再送は「送信失敗」のメールだけ。送信中・送れたか不明のものは送りません（Gmail の送信済みで確認してください）。

## 結果の報告
各注文の `outcome`（shipped／already_shipped／added／corrected／unchanged／needs_confirmation／not_started／refused）と、お客様へのメールの結果 `mail`（送信済み・失敗・テスト注文・メールアドレスなし など）を返します。ChatGPT・Jennifer は必ず CEO に伝えます。
氏名・住所・メールアドレスは返しません。操作の記録（`mcpAudit`）には注文番号・配送方法・件数と結果だけを残します（追跡番号と指示の文は残しません）。注文の記録には `shippedBy`／`trackingAddedBy` に接続の ID が入ります。

## RYUGE AI Company の接続（最初に1回）
Company の 設定 → 「店舗（龍華珈琲）との接続」→ coffee.ryuge.biz でパスキーで許可（「確認と記録・変更」）。ChatGPT と同じ許可画面・同じ権限です。Company の戻り先（`https://ryuge-ai-company.vercel.app/api/shop/oauth/callback`）だけが追加で受け付けられます（`server/mcp-oauth.js`）。
