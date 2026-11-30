# 商品の販売状態（販売中・売り切れ・COMING SOON）と同じ生豆の在庫移管（2026-11-30）

## 1. 販売状態（恒久機能）

`server/catalog.js` で `saleControl` を付けた商品は、店舗スタッフが管理画面から販売状態を切り替えられます。コード変更・再デプロイは不要です。

| 状態 | お店の表示 | カート・決済 |
|---|---|---|
| 販売中（`on_sale`） | 通常どおり。空き在庫0なら「売り切れ」 | 在庫の範囲で可 |
| 売り切れ（`sold_out`） | 「売り切れ」（写真・説明・価格は表示） | 不可（在庫があっても販売停止） |
| COMING SOON（`coming_soon`） | 「近日公開／Coming Soon」（写真・説明・価格は表示。販売開始日は表示しない） | 不可 |

- 管理画面：`https://coffee.ryuge.biz/admin/shipping?tab=products`（発送管理と同じスタッフログイン。`SHOP_STAFF_EMAILS` のアドレスにログインリンクが届きます）。
- 決済サーバーは見積（`/quote`）と決済（`/create-payment-intent`）のたびに状態を読み、販売中以外は `PRODUCT_NOT_AVAILABLE` で拒否します。状態が読めないときは、販売状態管理の商品は販売しません（安全側）。ほかの商品には影響しません。
- 記録：現在の状態 `productSaleStatus/{sku}`、変更履歴 `productSaleStatusLog/{リクエストID}`（変更前・変更後・担当者・その時の在庫）。同じ操作の二重送信は1回だけ反映されます。

### COMING SOON から販売開始までの手順

1. 焙煎・袋詰めをする。
2. 管理画面の「焙煎済みの袋数」に袋数を入れて「焙煎済みの在庫を登録」（`inventory/{sku}` を作成または加算。監査記録 `inventoryAdjustments/{リクエストID}`、Factory の `inventory.status` にも入荷として表示）。
3. 「販売中にする」。空き在庫が1袋もないと拒否されます（`ON_SALE_NEEDS_STOCK`）。

販売状態管理の商品は、初期在庫登録（`/internal/inventory/initial-stock`）の対象外です。定期便の豆にも使いません（`subscriptionBean: false`）。

### 新しい商品を COMING SOON で追加するとき

- `server/catalog.js`：`availableForSale: false, managedStock: true, requiresInventory: true, saleControl: { defaultStatus: "coming_soon" }`
- `src/productData.js`：`saleControl: true, comingSoon: true, requiresInventory: true`、`comingSoonNotice`
- `src/pages/ProductsPage.jsx` の `INVENTORY_MANAGED_SKUS`・`REQUIRES_INVENTORY_SKUS` に SKU を追加（テストが一致を確認します）。
- 未確認のテイスティングノートは書かない（焙煎・カッピング後に追加）。

## 2. 2026-11-30 の商品変更

| 商品 | SKU | 価格 | 状態 |
|---|---|---|---|
| 閻魔 禅の深煎り（ペルー アンデスブルー・深煎り・100g）「季節のおすすめ」 | `enma-zen-andes-blue` | 1,000円 | 販売中（在庫15袋、浅煎りから移管） |
| 閻魔 ペルー アンデスブルー（浅煎り） | `enma-andes-blue` | 1,500円 | 売り切れ（0袋。販売停止） |
| 閻魔 パナマ タラマンカス農園 ゲイシャ（ウォッシュド・SHB・浅煎り予定） | `enma-panama-talamancas-geisha` | 3,500円 | COMING SOON（在庫0。生豆2kg仕入れ済み） |
| 閻魔 ケニア キリニャガ マルキア（ウォッシュド・AA・浅煎り予定） | `enma-kenya-kirinyaga-markia` | 1,800円 | COMING SOON（在庫0。生豆2kg仕入れ済み） |

- 以前のブラジルの「禅の深煎り」（`enma-zen-dark-roast`、ロット `brazil-amarelo-bourbon`、お一人様2袋）は別商品のまま非表示・販売停止。在庫・ロット・注文は変更していません。
- 新しい禅の深煎り（ペルー）はロットなし・購入上限なし。グアテマラの「今、飲んでほしい珈琲」枠はそのまま（1番目）、禅の深煎り（ペルー）は2番目に表示します。
- 生豆の仕入れ量（各2kg）は販売在庫ではありません。販売在庫は焙煎後に登録した袋だけです。

## 3. 同じ生豆の商品間の在庫移管（`server/product-transfers.js`）

- PR に移管内容（どの商品からどの商品へ、最大何袋）を `APPROVED_PRODUCT_TRANSFERS` として書き、マージを承認とします。本番反映後、決済サーバーが起動時に1回だけ実行します。
- 移管先の `stockFrom` が移管元を指している組み合わせだけ（ロット・おすすめ枠の商品は不可）。空き在庫（ready − held）だけを1つのトランザクションで移すので、合計は変わらず二重計上になりません。
- 移管先の在庫記録がすでにあれば移しません（skipped）。空き在庫が0なら何も書かず次回の起動で再試行します。
- 監査記録 `inventoryTransfers/approved-{id}`（Factory の `inventory.status` が読む形式）。決済中の袋があって15袋に届かなかった場合は `shortBy` に不足数を記録します。
- 2026-11-30：`enma-andes-blue` → `enma-zen-andes-blue`、最大15袋。
