# 龍華珈琲のドメイン構成（ryuge.biz / coffee.ryuge.biz）

2026-11-30 時点。今後の正式な構成：

| ドメイン | 役割 | 状態 |
|---|---|---|
| `ryuge.biz` | 株式会社龍華 コーポレートサイト（将来） | **当面は今の EC のまま**。削除・転送・切り替えはしない |
| `coffee.ryuge.biz` | 龍華珈琲 オンラインショップ（**正式なショップURL：`https://coffee.ryuge.biz/`**） | 今の EC と**同じもの**を公開する（同じ Vercel プロジェクト・同じデプロイ）。2026-11-30 から canonical・サイトマップはこちら |

EC・決済サーバー・DB（Firestore）・在庫・Stripe・定期便は **1つだけ**です。2つ目の EC は作りません。

## 1. 今の構成（調査結果）

| 項目 | 内容 |
|---|---|
| リポジトリ | `ryugecoffee/Ryuge-site`（main が本番） |
| フロント | Vercel プロジェクト `ryuge-site`（チーム `ryugecoffees-projects`）。Vite の SPA。`api/` は Vercel Functions |
| 決済サーバー | Render `Ryuge-site`（`https://ryuge-site.onrender.com`、main）。Stripe・Firestore・メールはここだけ |
| サンドボックス | Render `ryuge-inventory-sandbox`（Stripe テストモード。プレビュー用） |
| DNS | `ryuge.biz` のゾーンは Vercel DNS（`ns1/ns2.vercel-dns.com`）。apex と `*`（ワイルドカード）が Vercel 向けの ALIAS（Vercel が自動管理） |
| `coffee.ryuge.biz` の DNS | ワイルドカードで**すでに Vercel に向いている**（Vercel のドメイン確認：`misconfigured: false`）。**DNS レコードの追加・変更は不要** |
| HTTPS | プロジェクトにドメインを追加すると Vercel が証明書を自動で発行（無料。CAA に letsencrypt.org・pki.goog・sectigo.com あり） |
| 他のサブドメイン | `gobigaku.ryuge.biz` 等は各プロジェクトに個別に割り当て済み。`coffee` を `ryuge-site` に追加しても、他の割り当てやワイルドカードは変わらない |

## 2. ソースコードの確認（ドメインに関わるところ）

| 項目 | 結果 | 対応 |
|---|---|---|
| API の呼び先 | `src/lib/paymentEnv.js` の固定 URL（本番は `ryuge-site.onrender.com`）。ホストによらない | 不要 |
| CORS | 本番サーバーは `cors()`（全オリジン許可）。`Origin: https://coffee.ryuge.biz` のプリフライトが 204 で通ることを確認 | 不要 |
| Cookie・CSRF | Cookie は使っていない。ログイン（定期便の管理・発送管理）は Bearer トークンをタブの sessionStorage に保存 | 不要（ホストごとに別のログインになるだけ） |
| CSP（`vercel.json`） | `'self'` と固定の外部ホストのみ。ホスト名に依存しない | 不要 |
| 画像 | すべて相対パス（`/images/...`）。両方のホストで表示される | 不要 |
| QR の転送（`/qr`・`/visit`） | パスの転送なので両方のホストで動く | 不要 |
| カート | ブラウザの localStorage（ホストごとに別）。ホストをまたぐとカートは引き継がれない | 仕様として許容（30分で消える一時データ） |
| canonical・og:url | `index.html` は全ページ `https://ryuge.biz/` 固定だった | **変更**：ページごとに正規 URL を設定（`src/lib/canonical.js`）。2026-11-30 以降は `https://coffee.ryuge.biz/<パス>`（`/products` は `/` と同じページなので `https://coffee.ryuge.biz/`）。どちらのホストで開いても同じ |
| サイトマップ・robots.txt | `ryuge.biz` のみ記載だった | 2026-11-30 に `coffee.ryuge.biz` へ切り替え（`/products` は `/` と同じページなので載せない） |
| 構造化データ・SNS の共有画像 | `ryuge.biz` 固定（共有画像 `stairs.jpg` は存在しなかった） | 2026-11-30 に `coffee.ryuge.biz` と既存の `hero.jpg` に変更 |

## 3. Stripe・定期便

| 項目 | 結果 |
|---|---|
| 通常の決済 | Card Element ＋ `confirmCardPayment`（PaymentIntent）。リダイレクトがないので、戻り先 URL はない。どちらのホストでも同じ |
| ウォレット決済（Apple Pay・Google Pay） | 使っていない（Payment Request／Express Checkout なし）。ドメイン登録は不要 |
| 定期便の申し込み（Stripe Checkout） | `success_url`・`cancel_url` はサーバーの `SITE_URL`（既定 `https://ryuge.biz`）。coffee.ryuge.biz から申し込んでも、完了後は ryuge.biz の管理ページに戻る（動作に問題なし） |
| 顧客ポータル | `return_url` も `SITE_URL`。同上 |
| メール内のリンク | `SITE_URL`（ryuge.biz）。変更しない |
| Webhook | Render の `/stripe-inventory-webhook` 1つ。ストアのドメインと無関係。**追加しない**（増やすと二重処理になる） |
| 二重実行の防止 | Webhook の処理は冪等（注文 ID・契約 ID 単位、`server/orders.js` ほか）。ドメインを追加しても Webhook・サーバー・DB は1つのままなので、二重には動かない |
| 既存の契約・自動決済・スキップ・解約・発送管理 | すべて Render と Stripe 側で動く。フロントのホストに依存しない |

## 4. アクセス解析・検索

| 項目 | 結果 |
|---|---|
| GA4（`G-R1FTS64TB1`） | `index.html` の判定 `/(^|\.)ryuge\.biz$/` は `coffee.ryuge.biz` も含む。同じプロパティに送られ、ホスト名で区別できる。GA の Cookie は `ryuge.biz` 単位なので、サブドメイン間で同じ訪問者として扱われる |
| Search Console | `ryuge.biz` のドメインプロパティがあれば `coffee.ryuge.biz` も含まれる。URL プレフィックスのみの場合は、移行時に `https://coffee.ryuge.biz/` を追加する（今回は不要） |
| 検索上の正規 URL | **ryuge.biz を維持**（canonical・サイトマップ） |
| Factory のサイト登録 | Factory（`ryuge-inc/ryuge-web-factory`）の登録先は `ryuge.biz` のまま。今回は変更しない。移行時に Factory 側で `coffee.ryuge.biz` に変更する |

## 5. coffee.ryuge.biz の追加手順（無料・DNS 変更なし）

1. Vercel → `ryugecoffees-projects` → プロジェクト `ryuge-site` → Settings → Domains → **Add** → `coffee.ryuge.biz`
   - 「Connect to an environment」：**Production**
   - 「Redirect to another domain」：**しない**（転送はしない）
2. 数分で「Valid Configuration」になり、証明書が発行される（DNS は既存のワイルドカードで足りる）。
3. 確認（下の「6. 公開後の確認」）。

ryuge.biz・www.ryuge.biz の設定は**触らない**。

## 6. 公開後の確認（実際の課金・お客様へのメールは行わない）

- `https://ryuge.biz/` と `https://coffee.ryuge.biz/`：200、HTTPS 有効、同じ内容。
- 両方で `/products`・`/shipping`・`/checkout`・`/subscription/manage`・`/qr` が表示される（PC とスマートフォン）。
- 両方でブラウザのコンソールにエラーがない。在庫（`/inventory/availability`）と見積り（`/quote`）が取得できる。
- ページのソース：canonical が `https://ryuge.biz/<パス>`。
- GA4 リアルタイム：`coffee.ryuge.biz` のページビューが届く。
- 決済：カード入力欄が表示され、見積りの金額が ryuge.biz と同じ。**支払いボタンは押さない**（本番は実課金になる）。決済フローそのものは、ホストに依存しない（同じサーバー・同じ Stripe）ため、プレビュー（Stripe テストモード）での確認で代える。

## 7. ロールバック

- ドメインを外す：Vercel → `ryuge-site` → Settings → Domains → `coffee.ryuge.biz` → **Remove**。ryuge.biz には影響しない（DNS はワイルドカードのまま、他のサブドメインも変わらない）。
- コードを戻す：この変更の PR を Revert。canonical が元（全ページ `https://ryuge.biz/`）に戻るだけで、決済・在庫・定期便には影響しない。
- DB・Stripe・Render には今回何も変更していないので、戻すものはない。

## 8. 将来の移行計画（コーポレートサイトへの切り替え時。今回は実行しない）

前提：coffee.ryuge.biz で一定期間、問題なく販売できていること。

1. ~~**正規 URL を coffee.ryuge.biz に**~~ **済（2026-11-30）**：`src/lib/canonical.js` の `CANONICAL_ORIGIN`、`index.html`（canonical・og・構造化データ）、`src/lib/seo.js`、`public/sitemap.xml`、`public/robots.txt` を `https://coffee.ryuge.biz` に変更。
2. **サーバーの戻り先**：Render の `SITE_URL` を `https://coffee.ryuge.biz` に変更（定期便の Checkout 完了・キャンセル、顧客ポータル、メール内リンク、発送管理のログインリンク）。Stripe の顧客ポータル設定のリンク（プライバシー・規約）があれば同様に変更。
3. **特商法表記**：`src/pages/LegalNotice.jsx` の URL（`https://www.ryuge.biz`）を変更。
4. **Search Console**：`coffee.ryuge.biz` を確認し、新しいサイトマップを送信。ryuge.biz のプロパティで「アドレス変更」は**使わない**（ryuge.biz はコーポレートサイトとして残るため）。ページ単位の 301 で移す。
5. **旧 URL の転送（301）**：コーポレートサイトを ryuge.biz に出す時に、EC のパスだけを coffee.ryuge.biz に転送する。

   | 旧 URL（ryuge.biz） | 新 URL |
   |---|---|
   | `/products`（`#oriori` 等含む） | `https://coffee.ryuge.biz/products` |
   | `/checkout`・`/checkout/complete` | `https://coffee.ryuge.biz/checkout`… |
   | `/subscription/apply`・`/subscription/manage` | `https://coffee.ryuge.biz/subscription/...`（メールの過去リンク・ログインリンクの `#login=` はブラウザ側で保持される） |
   | `/shipping`・`/legal`・`/privacy`・`/terms`・`/refund`・`/access` | `https://coffee.ryuge.biz/<同じパス>` |
   | `/qr`・`/visit`（印刷済みの QR） | `https://coffee.ryuge.biz/products?utm_...`（**恒久的に残す**） |
   | `/admin/*` | `https://coffee.ryuge.biz/admin/*` |
   | `/` | コーポレートサイト（EC へのリンクを置く） |

   転送はコーポレートサイト側のプロジェクト（ryuge.biz を移す先）の `vercel.json` の `redirects` に書く。ryuge.biz を `ryuge-site` プロジェクトから外すのは、その転送が動くことを確認してから。
6. **GA4**：同じプロパティのまま。コーポレートサイトを別プロパティにするか、ホスト名で分けるかを決める。
7. **Factory**：サイト登録・公開確認先を coffee.ryuge.biz に変更。
8. 定期便のお客様へのお知らせ（管理ページの URL が変わる旨）は、転送があるので必須ではないが、案内文を用意する。

## 9. トップページ＝ストア（2026-11-30）

coffee.ryuge.biz を「龍華珈琲の紹介と販売」に特化するため、トップページと商品一覧を1つにしました。

| URL | 表示 |
|---|---|
| `/` | ストアのページ（上部にトップページの写真 `hero.jpg`、すぐ下に商品。下に定期便・龍華珈琲の紹介・店舗・運営会社） |
| `/products`（`#enma`・`#woodbox`・`#oriori` 含む） | 同じページ（既存のリンク・QR のため維持） |
| `/qr`・`/visit` | 変更なし（`/products?utm_...` へ転送。**恒久的に維持**） |

- 商品カード・在庫・購入制限・送料・決済・定期便・商品詳細は変更なし（`ProductsPage.jsx` の上下に要素を足しただけ）。
- 会社紹介は `src/lib/siteLinks.js` の `CORPORATE_SITE_URL`（`https://ryuge.biz/`）へのリンクのみ。コーポレートサイトが ryuge.biz に公開されるまでは、このリンクはストア自身を開く。
- 使っている写真はすべて既存の `public/images/` のもの（`server/store-page.test.js` が確認）。

## 10. 正規 URL の切り替え（2026-11-30、移行計画の 1. のみ）

正式なショップ URL は `https://coffee.ryuge.biz/`。canonical・og:url・構造化データ・サイトマップ・robots.txt を coffee.ryuge.biz に切り替えた。

- ryuge.biz は**今まで通り同じ EC を表示**し、転送もしない。canonical が coffee.ryuge.biz を指すので、検索結果は少しずつ coffee.ryuge.biz に移る（コーポレートサイトへの切り替え前に済ませておく順序）。
- `/products` は `/` と同じページなので canonical は `https://coffee.ryuge.biz/`。`/products`・`/qr`・`/visit` の URL と転送はそのまま。
- **まだ行っていない移行手順**（8. の 2〜8）：Render の `SITE_URL`（定期便の Stripe Checkout の戻り先・メール内リンク。ryuge.biz が EC を表示している間は問題ない）、特商法表記の URL、Search Console（`coffee.ryuge.biz` のサイトマップ送信）、ryuge.biz からの 301、Factory の登録先。
