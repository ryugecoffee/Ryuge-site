import { useCallback, useEffect, useRef, useState } from "react";
import { SALE_STATUS_TEXT, STOREFRONT_TEXT, beanName, errorText, newRequestId, shippingApi } from "../lib/subscriptionShippingAdmin";

// 商品の販売状態 (server/sale-status.js): 販売中 / 売り切れ / COMING SOON of the products under sale control, and the
// roasted bags registered after a roast. The payment server checks the staff session and applies every rule (on sale
// only with a free bag; COMING SOON and 売り切れ never purchasable); this page shows only what it answered.
export default function ProductSalesPanel({ onSignedOut }) {
  const [data, setData] = useState(null);
  const [message, setMessage] = useState("");
  const load = useCallback(() => {
    shippingApi.products().then((r) => {
      if (r.status === 200) { setData(r.body); setMessage(""); return; }
      if (r.status === 401) { onSignedOut(errorText(r.body.error)); return; }
      setMessage(errorText(r.body.error));
    });
  }, [onSignedOut]);
  useEffect(() => { load(); }, [load]);
  return (
    <section className="subm-card" aria-label="商品の販売状態">
      <h2>商品の販売状態</h2>
      <p className="subm-note">COMING SOON の商品は、写真・説明・価格を公開したまま、カートに入れられません。焙煎後に「焙煎済みの在庫を登録」してから「販売中」にしてください（在庫がないと販売中にできません）。「売り切れ」は在庫があっても販売を止めます。販売開始日は表示しません。</p>
      {message && <p className="subm-alert" role="alert">{message}</p>}
      {data?.transfers?.filter((t) => t.waiting > 0).map((t) => (
        <p key={t.id} className="subm-alert" role="status">在庫移管 {beanName(t.from)} → {beanName(t.to)}：{t.moved}袋移動済み。残り{t.waiting}袋は決済中・発送準備中の袋が戻りしだい自動で移動します（5分ごと）。</p>
      ))}
      {data && (
        <ul className="ship-list">
          {data.products.map((p) => <ProductRow key={p.sku} p={p} statuses={data.statuses} onChanged={load} onSignedOut={onSignedOut} />)}
        </ul>
      )}
    </section>
  );
}

function ProductRow({ p, statuses, onChanged, onSignedOut }) {
  const ids = useRef({});
  const idFor = (key) => (ids.current[key] ||= newRequestId());
  const [quantity, setQuantity] = useState("");
  const [state, setState] = useState({ busy: false, message: "", ok: "" });
  async function run(key, call, okText) {
    setState({ busy: true, message: "", ok: "" });
    const r = await call(idFor(key));
    if (r.status === 200) {
      // Every saved request id is dropped after a success: a later, deliberate press is always a new request (an id kept
      // from an earlier attempt could otherwise be answered "already done" and change nothing).
      ids.current = {};
      setState({ busy: false, message: "", ok: r.body.applied === false ? `${okText}（変更はありませんでした）` : okText });
      onChanged();
      return;
    }
    if (r.status === 401) { onSignedOut(errorText(r.body.error)); return; }
    setState({ busy: false, message: errorText(r.body.error), ok: "" });
  }
  const setStatus = (status) => {
    if (!window.confirm(`${beanName(p.sku)} を「${SALE_STATUS_TEXT[status]}」にします。お店の表示とご購入の可否がすぐに変わります。よろしいですか？`)) return;
    run(`status-${status}`, (requestId) => shippingApi.productStatus({ sku: p.sku, status, requestId }), `「${SALE_STATUS_TEXT[status]}」にしました。`);
  };
  const stockIn = () => {
    const n = Number(quantity);
    if (!Number.isInteger(n) || n < 1) { setState({ busy: false, message: errorText("INVALID_QUANTITY"), ok: "" }); return; }
    if (!window.confirm(`${beanName(p.sku)} の焙煎済みの袋を ${n} 袋登録します（在庫が増えます）。よろしいですか？`)) return;
    run(`stock-${n}`, (requestId) => shippingApi.productStockIn({ sku: p.sku, quantity: n, requestId }), `${n} 袋を登録しました。`);
  };
  return (
    <li className="ship-item" data-sku={p.sku}>
      <div className="ship-head">
        <strong>{beanName(p.sku)}</strong>
        <span className="ship-status">{SALE_STATUS_TEXT[p.status] || p.status}</span>
      </div>
      <dl className="subm-facts">
        <div><dt>お店の表示</dt><dd>{STOREFRONT_TEXT[p.storefront] || p.storefront}</dd></div>
        <div><dt>価格</dt><dd>¥{Number(p.price).toLocaleString("ja-JP")}</dd></div>
        <div><dt>在庫（空き）</dt><dd>{p.stock ? `${p.available} 袋（棚 ${p.stock.ready}・確保中 ${p.stock.held}・販売済み ${p.stock.sold}）` : "未登録（0袋）"}</dd></div>
      </dl>
      <div className="subm-choices">
        {statuses.map((s) => (
          <button key={s} type="button" className={`subm-choice${p.status === s ? " active" : ""}`} disabled={state.busy || p.status === s} onClick={() => setStatus(s)}>{SALE_STATUS_TEXT[s]}にする</button>
        ))}
      </div>
      <div className="ship-toolbar">
        <label className="subm-field"><span className="subm-label">焙煎済みの袋数</span>
          <input type="number" min="1" max="200" inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
        </label>
        <button className="subm-secondary" type="button" disabled={state.busy || !quantity} onClick={stockIn}>焙煎済みの在庫を登録</button>
      </div>
      {state.message && <p className="subm-alert" role="alert">{state.message}</p>}
      {state.ok && <p className="subm-ok" role="status">{state.ok}</p>}
    </li>
  );
}
