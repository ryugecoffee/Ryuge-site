import { useCallback, useEffect, useRef, useState } from "react";
import { beanError } from "../../lib/beanAdmin";
import { SALE_STATUS_TEXT, errorText, jstToday, newRequestId, shippingApi } from "../../lib/subscriptionShippingAdmin";
import { OP_TEXT, USAGE_TEXT, beanApi, g, productApi, when } from "../../lib/shopAdmin";

// 管理画面の商品一覧 (2026-12-04): every product as a small card (name, price, state, bags you can sell); a tap opens its
// details and the work on it (販売・公開（販売状態・非公開・価格）・焙煎・袋詰め・生豆・店舗使用、その他：受注後焙煎・移動・在庫調整)
// in a side panel, so nothing else on the page moves. Every rule and every number is the payment server's (server/admin-products.js, bean-ops.js).

const short = (name) => String(name || "").replace(/^(閻魔|木函)[\s\u3000]+/, "");
const STATE = {
  on_sale: ["販売中", "on"], sold_out: ["売り切れ", "out"], coming_soon: ["COMING SOON", "soon"], hidden: ["非表示", "off"], unknown: ["確認中", "warn"],
};
const yen = (n) => (n === null || n === undefined ? "—" : `¥${Number(n).toLocaleString("ja-JP")}`);
const int = (v) => (v === "" || v === null || v === undefined ? NaN : Number(v));

// One request id per form until it succeeds (a double tap or a retry after a network error is applied once).
function useAction(onSignedOut, onDone) {
  const id = useRef(null);
  const [state, setState] = useState({ busy: false, message: "", ok: "" });
  const run = async (call, okText) => {
    setState({ busy: true, message: "", ok: "" });
    id.current ||= newRequestId();
    const r = await call(id.current);
    if (r.status === 200) {
      id.current = null;
      const w = r.body.warnings || [];
      const warn = w.includes("GREEN_NOT_COUNTED") ? "（生豆は未棚卸しのため減らしていません）" : w.includes("GREEN_SHORT_FOR_ORDERS") ? "（注意：受注後焙煎の袋に必要な生豆より少なくなっています）" : "";
      setState({ busy: false, message: "", ok: (r.body.applied === false ? `${okText}（登録済みでした）` : okText) + warn });
      onDone?.(r.body);
      return r.body;
    }
    if (r.status === 401) { onSignedOut(errorText(r.body.error)); return null; }
    if (r.status !== 0) id.current = null;
    const d = r.body.detail;
    const extra = r.body.error === "INSUFFICIENT_GREEN_STOCK" && d?.maxBags !== undefined ? `（あと最大 ${Math.max(0, d.maxBags)} 袋まで）` : "";
    setState({ busy: false, message: beanError(r.body.error) + extra, ok: "" });
    return null;
  };
  return { state, run };
}
const Status = ({ state }) => (<>
  {state.message && <p className="subm-alert" role="alert">{state.message}</p>}
  {state.ok && <p className="subm-ok" role="status">{state.ok}</p>}
</>);
const Num = ({ label, value, onChange, unit, min = 0, wide = false }) => (
  <label className={`pb-field${wide ? " wide" : ""}`}><span>{label}</span>
    <span className="pb-input"><input type="number" inputMode="numeric" min={min} step="1" value={value} onChange={(e) => onChange(e.target.value)} />{unit && <em>{unit}</em>}</span>
  </label>
);

export default function ProductBoard({ owner, onSignedOut, onOpen }) {
  const [data, setData] = useState(null);
  const [message, setMessage] = useState("");
  const [selected, setSelected] = useState(() => new URLSearchParams(window.location.search).get("sku") || "");
  const [showHidden, setShowHidden] = useState(false);
  const load = useCallback(() => productApi.list().then((r) => {
    if (r.status === 200) { setData(r.body); setMessage(""); return; }
    if (r.status === 401) { onSignedOut(errorText(r.body.error)); return; }
    setMessage(beanError(r.body.error));
  }), [onSignedOut]);
  useEffect(() => { load(); }, [load]);
  const choose = (sku) => {
    setSelected(sku);
    const url = new URL(window.location.href);
    if (sku) url.searchParams.set("sku", sku); else url.searchParams.delete("sku");
    window.history.replaceState(null, "", url.pathname + url.search);
  };
  useEffect(() => {
    if (!selected) return undefined;
    const onKey = (e) => { if (e.key === "Escape") choose(""); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected]);

  if (message && !data) return <p className="subm-alert" role="alert">{message}</p>;
  if (!data) return <p className="subm-text">読み込み中…</p>;
  const listed = data.products.filter((p) => p.listed);
  const hidden = data.products.filter((p) => !p.listed);
  const product = data.products.find((p) => p.sku === selected) || null;
  const heldCheckout = listed.reduce((n, p) => n + (p.stock?.heldBy?.checkout || 0), 0);
  const heldSub = listed.reduce((n, p) => n + (p.stock?.heldBy?.subscription || 0), 0);
  return (
    <div className="pb">
      <div className="pb-summary" role="group" aria-label="今の状況">
        <button type="button" onClick={() => onOpen("orders")}>未発送 <strong>{data.openOrders.count}</strong>件</button>
        <span>決済中 <strong>{heldCheckout}</strong>袋</span>
        <button type="button" onClick={() => onOpen("subscriptions")}>定期便確保 <strong>{heldSub}</strong>袋</button>
        <span className={data.checks.ok ? "ok" : "ng"}>{data.checks.ok ? "在庫の照合 OK" : `照合で要確認 ${data.checks.findings.length}件`}</span>
        <button type="button" onClick={load}>更新</button>
      </div>
      {message && <p className="subm-alert" role="alert">{message}</p>}
      <ul className="pb-grid" aria-label="商品">
        {listed.map((p) => <Card key={p.sku} p={p} data={data} active={p.sku === selected} onOpen={() => choose(p.sku)} />)}
      </ul>
      {hidden.length > 0 && (
        <details className="pb-hidden" open={showHidden} onToggle={(e) => setShowHidden(e.currentTarget.open)}>
          <summary>非公開・非表示の商品（{hidden.length}）</summary>
          <ul className="pb-grid">{hidden.map((p) => <Card key={p.sku} p={p} data={data} active={p.sku === selected} onOpen={() => choose(p.sku)} />)}</ul>
        </details>
      )}
      {product && <Detail key={product.sku} p={product} data={data} owner={owner} onClose={() => choose("")} onChanged={load} onSignedOut={onSignedOut} />}
    </div>
  );
}

function Card({ p, data, active, onOpen }) {
  const [text, tone] = STATE[p.storefront] || [p.storefront, "warn"];
  const bean = p.beanId ? data.beans.find((b) => b.beanId === p.beanId) : null;
  const s = p.stock;
  return (
    <li>
      <button type="button" className={`pb-card${active ? " active" : ""}`} onClick={onOpen} aria-pressed={active} data-sku={p.sku}>
        <span className="pb-name">{short(p.name)}{p.featuredOf ? <em className="pb-tag">おすすめ枠</em> : null}</span>
        <span className="pb-line"><span className="pb-price">{yen(p.price)}{p.priceSet ? <em className="pb-tag">価格変更</em> : null}</span><span className={`pb-state ${p.hiddenByShop ? "off" : tone}`}>{p.hiddenByShop ? "非公開" : text}</span></span>
        <span className="pb-stock">
          {s ? <><strong>{p.lot ? Math.min(s.sellable, p.lot.sellable) : s.sellable}</strong><small>袋 販売可</small></> : <small>在庫を数えない商品</small>}
          {s?.unroasted > 0 && <em className="pb-tag rto">受注後焙煎 {s.unroasted}</em>}
        </span>
        {s && <span className="pb-sub">確保 {s.held}・販売済 {s.sold}{bean ? `・生豆 ${bean.greenG === null ? "未" : `${(bean.greenG / 1000).toFixed(bean.greenG % 1000 ? 2 : 0)}kg`}` : ""}</span>}
      </button>
    </li>
  );
}

// The work on a product: the daily ones first; the rarer ones behind 「その他の操作」 (2026-12-04, the CEO: only what is needed).
const TOOLS = [
  ["zen", "豆・説明・袋数", (p) => p.zenRoast, true],
  ["sale", "販売・公開", (p) => Boolean(p.settings) || p.controlled, true],
  ["roast", "焙煎", (p) => p.beanId, true],
  ["pack", "袋詰め", (p) => p.packable, true],
  ["green", "生豆", (p) => p.beanId, true],
  ["usage", "店舗使用", (p) => p.beanId, true],
  ["rto", "受注後焙煎", (p) => p.packable, false],
  ["move", "移動", (p) => p.beanId, false],
  ["adjust", "在庫調整", (p) => p.managed && !p.lot && !p.featuredOf && !p.stockFrom, false],
];
const WHO = { "factory-chatgpt": "ChatGPT", "mcp-chatgpt": "ChatGPT" };

function Detail({ p, data, owner, onClose, onChanged, onSignedOut }) {
  const bean = p.beanId ? data.beans.find((b) => b.beanId === p.beanId) : null;
  const tools = TOOLS.filter(([, , show]) => show(p));
  const firstTool = p.controlled && p.saleStatus !== "on_sale" && p.packable && !p.stock?.sellable ? "rto" : tools[0]?.[0] || "";
  const [tool, setTool] = useState(firstTool);
  const [more, setMore] = useState(() => tools.some(([k, , , daily]) => k === firstTool && !daily));
  const shown = tools.filter(([k, , , daily]) => daily || more || k === tool);
  const hasMore = tools.some(([, , , daily]) => !daily);
  const [history, setHistory] = useState(() => (p.beanId ? null : []));
  const loadHistory = useCallback(() => {
    if (p.beanId) beanApi.ledger(p.beanId).then((r) => setHistory(r.status === 200 ? r.body.entries.slice(0, 12) : []));
  }, [p.beanId]);
  const [historyOpen, setHistoryOpen] = useState(false);
  useEffect(() => { if (historyOpen) loadHistory(); }, [historyOpen, loadHistory]);
  const changed = () => { onChanged(); if (historyOpen) loadHistory(); };
  const s = p.stock;
  const [text, tone] = STATE[p.storefront] || [p.storefront, "warn"];
  // Bag changes made through the bean ledger are already in its history; others (調整・返金・移管) come from the stock view.
  const bags = p.beanId ? [] : (data.adjustments || []).filter((a) => a.sku === p.sku).slice(0, 8);
  return (
    <div className="pb-panel-wrap" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="pb-panel" role="dialog" aria-modal="false" aria-label={`${short(p.name)} の詳細`}>
        <header className="pb-panel-head">
          <div>
            <h2>{short(p.name)}</h2>
            <p>{yen(p.price)}{p.priceSet ? <small className="pb-was">（元 {yen(p.basePrice)}）</small> : null}・<span className={`pb-state ${tone}`}>{p.hiddenByShop ? "非公開" : text}</span>{p.contentG ? `・${p.contentG}g` : ""}</p>
          </div>
          <button type="button" className="pb-close" onClick={onClose} aria-label="閉じる">×</button>
        </header>
        {s ? (
          <dl className="pb-facts">
            <div><dt>販売できる</dt><dd><strong>{p.lot ? Math.min(s.sellable, p.lot.sellable) : s.sellable}</strong>袋</dd></div>
            <div><dt>確保中</dt><dd>{s.held}<small>{s.held ? `（決済 ${s.heldBy?.checkout || 0}・定期便 ${s.heldBy?.subscription || 0}）` : ""}</small></dd></div>
            <div><dt>販売済み</dt><dd>{s.sold}</dd></div>
            {s.unroasted > 0 && <div><dt>うち未焙煎</dt><dd>{s.unroasted}</dd></div>}
          </dl>
        ) : <p className="subm-note">在庫を数えずに販売する商品です。</p>}
        {bean && (
          <p className="pb-beans" aria-label="豆の在庫">
            生豆 <strong>{bean.greenG === null ? "未棚卸し" : g(bean.greenG)}</strong>{bean.greenReservedG > 0 ? `（受注分 ${g(bean.greenReservedG)}）` : ""}・店舗用 <strong>{g(bean.storeG)}</strong>・オンライン用 <strong>{g(bean.onlineG)}</strong>
            {bean.shared ? `（${bean.products.length}商品で共通）` : ""}
          </p>
        )}
        {p.lot && <p className="subm-note">ロット「{p.lot.id}」の在庫（{p.lot.sellable}袋）を {p.lot.skus.length} 商品で共有しています。</p>}
        {p.featuredOf && <p className="subm-note">{p.zenRoast ? "閻魔 禅の深煎り（おすすめ枠・100g 1,000円・お一人様2袋まで）。豆・説明・販売できる袋数は「豆・説明・袋数」で変えられます（商品名・価格・購入制限は固定）。" : "おすすめ枠の商品です（価格・公開は固定。移管は承認済みの手順だけ）。"}</p>}
        {owner && tools.length > 0 && (<>
          <div className="pb-tools" role="tablist" aria-label="操作">
            {shown.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tool === k} className={tool === k ? "active" : ""} onClick={() => setTool(k)}>{label}</button>)}
            {hasMore && !more && <button type="button" className="pb-more" onClick={() => setMore(true)}>その他の操作</button>}
          </div>
          <div className="pb-tool">
            {tool === "zen" && <ZenTool onDone={changed} onSignedOut={onSignedOut} />}
            {tool === "sale" && <SaleTool p={p} onDone={changed} onSignedOut={onSignedOut} />}
            {tool === "rto" && <RoastToOrderTool p={p} bean={bean} data={data} onDone={changed} onSignedOut={onSignedOut} />}
            {tool === "roast" && <RoastTool p={p} bean={bean} onDone={changed} onSignedOut={onSignedOut} />}
            {tool === "pack" && <PackTool p={p} bean={bean} onDone={changed} onSignedOut={onSignedOut} />}
            {tool === "green" && <GreenTool bean={bean} onDone={changed} onSignedOut={onSignedOut} />}
            {tool === "usage" && <UsageTool bean={bean} onDone={changed} onSignedOut={onSignedOut} />}
            {tool === "move" && <MoveTool bean={bean} onDone={changed} onSignedOut={onSignedOut} />}
            {tool === "adjust" && <AdjustTool p={p} onDone={changed} onSignedOut={onSignedOut} />}
          </div>
        </>)}
        {!owner && <p className="subm-note">閲覧のみです（変更は CEO のアカウントで行います）。</p>}
        <details className="pb-history" onToggle={(e) => setHistoryOpen(e.currentTarget.open)}>
          <summary>履歴</summary>
          {history === null ? <p className="subm-note">読み込み中…</p> : (history.length || bags.length) ? (
            <ul>
              {history.map((e) => <li key={e.id}><span>{when(e.createdAt)}</span><span>{OP_TEXT[e.kind] || OP_TEXT[e.op] || e.op}{e.bags ? ` ${e.bags}袋` : ""}{historyGrams(e)}</span><span className="pb-who">{WHO[e.channel] || "管理画面"}</span></li>)}
              {bags.map((a, i) => <li key={`a${i}`}><span>{when(a.at)}</span><span>袋 {a.action === "stock_in" ? "+" : a.action === "stock_out" || a.action === "retail_sale" ? "−" : ""}{a.quantity}（{ADJ_TEXT[a.action] || a.action}）</span><span className="pb-who">{a.by || ""}</span></li>)}
            </ul>
          ) : <p className="subm-note">記録はまだありません。</p>}
        </details>
      </aside>
    </div>
  );
}
const ADJ_TEXT = { stock_in: "入庫", stock_out: "出庫", retail_sale: "店頭販売", transfer: "移管", set_unchanged: "袋数の設定（変更なし）" };

// 閻魔 禅の深煎り: the bean it is roasted from, its description (ja / en / es; empty = made from the bean) and the sellable bags
// as a final number (not added to). server/zen-roast.js does the checks; each form is sent once per request id.
function ZenTool({ onDone, onSignedOut }) {
  const [z, setZ] = useState(null);
  const [error, setError] = useState("");
  const load = useCallback(() => productApi.zen().then((r) => {
    if (r.status === 200) { setZ(r.body); setError(""); return; }
    if (r.status === 401) { onSignedOut(errorText(r.body.error)); return; }
    setError(beanError(r.body.error));
  }), [onSignedOut]);
  useEffect(() => { load(); }, [load]);
  const done = () => { load(); onDone?.(); };
  const roast = useAction(onSignedOut, done);
  const bagsAction = useAction(onSignedOut, done);
  const [bean, setBean] = useState("");
  const [desc, setDesc] = useState(null);
  const [bags, setBags] = useState("");
  const [note, setNote] = useState("");
  if (error) return <p className="subm-alert" role="alert">{error}</p>;
  if (!z) return <p className="subm-note">読み込み中…</p>;
  const d = desc || { ja: z.descriptionSet ? z.description.ja : "", en: z.descriptionSet ? z.description.en : "", es: z.descriptionSet ? z.description.es : "" };
  const chosen = bean || z.bean;
  const n = int(bags);
  return (<>
    <p className="subm-note">いまの豆：<strong>{z.beanName}</strong>（{z.title?.ja}）・販売できる <strong>{z.bags.sellable}</strong>袋（決済中 {z.bags.held}・販売済み {z.bags.sold}）</p>
    <div className="pb-form">
      <label className="pb-field wide"><span>使う豆</span>
        <select value={chosen} onChange={(e) => setBean(e.target.value)}>{z.beanChoices.map((c) => <option key={c.bean} value={c.bean}>{c.name}</option>)}</select>
      </label>
      {["ja", "en", "es"].map((l) => (
        <label key={l} className="pb-field wide"><span>説明（{{ ja: "日本語", en: "英語", es: "スペイン語" }[l]}・空欄は豆から作る定型文）</span>
          <textarea rows={3} maxLength={600} value={d[l] || ""} placeholder={z.description?.[l] || ""} onChange={(e) => setDesc({ ...d, [l]: e.target.value })} />
        </label>
      ))}
      <button type="button" className="subm-primary" disabled={roast.state.busy} onClick={() => {
        const description = ["ja", "en", "es"].some((l) => (d[l] || "").trim()) ? { ja: d.ja || "", en: d.en || "", es: d.es || "" } : null;
        const beanName = z.beanChoices.find((c) => c.bean === chosen)?.name || chosen;
        if (!window.confirm(`禅の深煎りの豆を「${beanName}」、説明を${description ? "入力した内容" : "豆から作る定型文"}にします。ストア・検索・商品フィードにすぐ反映されます（価格・在庫は変わりません）。`)) return;
        roast.run((requestId) => productApi.zenRoast({ bean: chosen, description, requestId }), "豆・説明を変更しました。").then((r) => { if (r) { setBean(""); setDesc(null); } });
      }}>豆・説明を保存</button>
    </div>
    <Status state={roast.state} />
    <div className="pb-form">
      <Num label="販売できる袋数（最終の数・決済中を含む）" value={bags} onChange={setBags} unit="袋" />
      <label className="pb-field wide"><span>メモ</span><input type="text" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="例：生豆1,000g・120g→100g で8袋" /></label>
      <button type="button" className="subm-primary" disabled={bagsAction.state.busy || !Number.isInteger(n) || n < 0 || n > 200} onClick={() => window.confirm(`禅の深煎りの袋数を ${n} 袋にします（いまの ${z.bags.sellable} 袋に足すのではなく、まだ売れていない袋を ${n} 袋に設定します${z.bags.held ? `。いま決済中の ${z.bags.held} 袋を含むため、すぐ販売できるのは ${Math.max(0, n - z.bags.held)} 袋` : ""}）。`)
        && bagsAction.run((requestId) => productApi.zenBags({ bags: n, note, requestId }), `販売できる袋数を ${n} 袋にしました。`)}>袋数を設定</button>
    </div>
    <Status state={bagsAction.state} />
  </>);
}
function historyGrams(e) {
  const c = e.change || {};
  const parts = [["greenG", "生豆"], ["storeG", "店舗用"], ["onlineG", "オンライン用"]].filter(([k]) => c[k]).map(([k, v]) => `${v}${c[k] > 0 ? "+" : ""}${c[k]}g`);
  return parts.length ? `（${parts.join("・")}）` : "";
}

// 販売・公開: the sale status (products under sale control), 非公開・再公開 and the price (server/product-settings.js).
function SaleTool({ p, onDone, onSignedOut }) {
  const { state, run } = useAction(onSignedOut, onDone);
  const set = p.settings;
  const [price, setPrice] = useState(String(p.price ?? ""));
  const status = (st) => {
    if (!window.confirm(`${short(p.name)} を「${SALE_STATUS_TEXT[st]}」にします。お店の表示がすぐに変わります。`)) return;
    run((requestId) => shippingApi.productStatus({ sku: p.sku, status: st, requestId }), `「${SALE_STATUS_TEXT[st]}」にしました。`);
  };
  const hide = (hidden) => {
    if (!window.confirm(hidden ? `${short(p.name)} を非公開にします。お店の一覧から外れ、購入できなくなります（注文・売上・在庫の記録はそのまま、再公開で元に戻ります）。`
      : `${short(p.name)} を再公開します。非公開の前の状態に戻ります。`)) return;
    run((requestId) => productApi.settings({ sku: p.sku, hidden, requestId }), hidden ? "非公開にしました。" : "再公開しました。");
  };
  const n = int(price);
  const changePrice = (reset) => {
    const to = reset ? p.basePrice : n;
    if (!window.confirm(`${short(p.name)} の価格を ${yen(p.price)} → ${yen(to)} にします。お店の表示と、これからの決済の金額が変わります（過去の注文は変わりません）。`)) return;
    run((requestId) => productApi.settings({ sku: p.sku, price: reset ? null : n, requestId }), reset ? "元の価格に戻しました。" : `価格を ${yen(n)} にしました。`);
  };
  return (<>
    {p.controlled && (<>
      <h3 className="pb-h">販売状態</h3>
      <div className="pb-row">
        {["on_sale", "sold_out", "coming_soon"].map((st) => (
          <button key={st} type="button" className={`subm-choice${p.saleStatus === st ? " active" : ""}`} disabled={state.busy || p.saleStatus === st} onClick={() => status(st)}>{SALE_STATUS_TEXT[st]}</button>
        ))}
      </div>
    </>)}
    {set && (<>
      <h3 className="pb-h">公開</h3>
      {set.canUnhide ? (
        <div className="pb-row"><span className="pb-state off">非公開中</span><button type="button" className="subm-primary" disabled={state.busy} onClick={() => hide(false)}>再公開する</button></div>
      ) : set.canHide ? (
        <div className="pb-row"><span className="pb-state on">公開中</span><button type="button" className="subm-secondary" disabled={state.busy} onClick={() => hide(true)}>非公開にする</button></div>
      ) : <p className="subm-note">この商品はコードで非表示にしています（おすすめ枠の通常品・終売品など）。</p>}
      <h3 className="pb-h">価格（税込）</h3>
      {set.priceFixed ? <p className="subm-note">この商品の価格は固定です（おすすめ枠・プロモーション）。</p> : (
        <div className="pb-form">
          <label className="pb-field"><span>新しい価格</span><span className="pb-input"><em>¥</em><input type="number" inputMode="numeric" min={set.priceRange.min} max={set.priceRange.max} step="10" value={price} onChange={(e) => setPrice(e.target.value)} /></span></label>
          <button type="button" className="subm-primary" disabled={state.busy || !Number.isInteger(n) || n === p.price} onClick={() => changePrice(false)}>価格を変更</button>
          {p.priceSet && <button type="button" className="subm-secondary" disabled={state.busy} onClick={() => changePrice(true)}>元の価格（{yen(p.basePrice)}）に戻す</button>}
          <p className="subm-note wide">{yen(set.priceRange.min)}〜{yen(set.priceRange.max)} の範囲で変更できます。定期便の価格は変わりません。</p>
        </div>
      )}
    </>)}
    <Status state={state} />
  </>);
}

// 受注後焙煎: the launch of a bean that is not roasted yet — bags offered against the counted green beans, then 販売中.
function RoastToOrderTool({ p, bean, data, onDone, onSignedOut }) {
  const { state, run } = useAction(onSignedOut, onDone);
  const perBagNow = bean?.greenPerBagG?.[p.sku] || data.greenPerBag.default;
  const open = p.stock?.unroasted || 0;
  const [bags, setBags] = useState("15");
  const [perBag, setPerBag] = useState(String(perBagNow));
  const canLaunch = p.controlled && p.saleStatus !== "on_sale";
  const [launchAsked, setLaunch] = useState(true);
  const launch = canLaunch && launchAsked;
  const [packBags, setPackBags] = useState("");
  const [less, setLess] = useState("");
  const counted = bean && bean.greenG !== null;
  const free = counted ? bean.greenG - bean.greenReservedG : 0;
  const maxBags = counted ? Math.max(0, Math.floor(free / int(perBag || perBagNow))) : 0;
  async function offer() {
    const n = int(bags);
    if (!Number.isInteger(n) || n < 1) return;
    if (!window.confirm(`${short(p.name)}：未焙煎のまま ${n} 袋を販売枠に入れます（生豆 ${n * int(perBag)} g を受注分として確保）${launch ? "。続けて「販売中」にします" : ""}。`)) return;
    const r = await run((requestId) => beanApi.rtoOffer({ beanId: p.beanId, sku: p.sku, bags: n, greenPerBagG: int(perBag), requestId }), `${n} 袋を受注後焙煎で販売枠に入れました。`);
    if (r && launch) await run((requestId) => shippingApi.productStatus({ sku: p.sku, status: "on_sale", requestId }), `${n} 袋を受注後焙煎で販売開始しました（販売中）。`);
  }
  return (<>
    {!counted && <p className="subm-alert" role="alert">先に「生豆」で今の生豆の重さを棚卸ししてください（入荷済みの豆を二重に入荷登録しないため）。</p>}
    <p className="subm-note">焙煎前の豆を、ご注文後に焙煎して発送する袋として販売します（焙煎済みとしては登録しません）。生豆は残り {counted ? g(free) : "—"}（受注分を除く）で、最大 {maxBags} 袋です。</p>
    <div className="pb-form">
      <Num label="販売する袋数" value={bags} onChange={setBags} unit="袋" min={1} />
      <Num label="1袋あたりの生豆" value={perBag} onChange={setPerBag} unit="g" min={105} />
      {canLaunch && <label className="pb-check"><input type="checkbox" checked={launchAsked} onChange={(e) => setLaunch(e.target.checked)} />続けて販売中にする</label>}
      <button type="button" className="subm-primary" disabled={state.busy || !counted || !(int(bags) >= 1)} onClick={offer}>{launch ? "受注後焙煎で販売開始" : "販売枠に追加"}</button>
    </div>
    {open > 0 && (
      <div className="pb-form">
        <Num label={`注文分を袋詰め（未焙煎 ${open}袋）`} value={packBags} onChange={setPackBags} unit="袋" min={1} wide />
        <button type="button" className="subm-secondary" disabled={state.busy || !(int(packBags) >= 1)} onClick={() => run((requestId) => beanApi.rtoPack({ beanId: p.beanId, sku: p.sku, bags: int(packBags), requestId }), `${int(packBags)} 袋を注文分として袋詰めしました（オンライン用から ${int(packBags) * (p.contentG || 100)} g）。`)}>焙煎済みにして袋詰め</button>
        <Num label="販売枠を減らす" value={less} onChange={setLess} unit="袋" min={1} />
        <button type="button" className="subm-secondary" disabled={state.busy || !(int(less) >= 1)} onClick={() => window.confirm(`未焙煎の販売枠を ${int(less)} 袋減らします。`) && run((requestId) => beanApi.rtoWithdraw({ beanId: p.beanId, sku: p.sku, bags: int(less), requestId }), `販売枠を ${int(less)} 袋減らしました。`)}>減らす</button>
      </div>
    )}
    <Status state={state} />
  </>);
}

function RoastTool({ p, bean, onDone, onSignedOut }) {
  const { state, run } = useAction(onSignedOut, (b) => { onDone(b); });
  const forOrders = (p.stock?.unroasted || 0) > 0;
  const [f, setF] = useState({ date: jstToday(), greenG: "", roastedG: "", storeG: "", batch: "", note: "", dup: false });
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const green = int(f.greenG); const roasted = int(f.roastedG);
  const store = f.storeG === "" ? (forOrders ? 0 : roasted) : int(f.storeG);
  const online = Number.isFinite(roasted) && Number.isFinite(store) ? roasted - store : NaN;
  const loss = green > 0 && roasted > 0 ? Math.round(((green - roasted) * 1000) / green) / 10 : null;
  const submit = () => run((requestId) => beanApi.roast({ beanId: p.beanId, date: f.date, greenG: green, roastedG: roasted, storeG: store, onlineG: online,
    note: f.note, batch: f.batch ? int(f.batch) : undefined, confirmDuplicate: f.dup, requestId }), "焙煎を記録しました。");
  return (<>
    <div className="pb-form">
      <label className="pb-field"><span>日付</span><input type="date" value={f.date} max={jstToday()} onChange={(e) => set("date")(e.target.value)} /></label>
      <Num label="焙煎前" value={f.greenG} onChange={set("greenG")} unit="g" />
      <Num label="焙煎後" value={f.roastedG} onChange={set("roastedG")} unit="g" />
      <Num label="うち店舗用" value={f.storeG} onChange={set("storeG")} unit="g" />
      <p className="pb-calc">減量 {loss === null ? "—" : `${loss}%`}・オンライン用 {Number.isFinite(online) && online >= 0 ? `${online}g` : "—"}{forOrders ? "（受注分はオンライン用へ）" : ""}</p>
      <Num label="回数（同じ日の2回目など）" value={f.batch} onChange={set("batch")} unit="回目" min={1} />
      <label className="pb-field wide"><span>備考</span><input type="text" maxLength={500} value={f.note} onChange={(e) => set("note")(e.target.value)} /></label>
      <label className="pb-check"><input type="checkbox" checked={f.dup} onChange={(e) => set("dup")(e.target.checked)} />同じ内容でも登録する</label>
      <button type="button" className="subm-primary" disabled={state.busy || !(green > 0 && roasted > 0 && online >= 0)} onClick={submit}>焙煎を記録</button>
    </div>
    <p className="subm-note">{bean?.name}：生豆 {bean?.greenG === null ? "未棚卸し" : g(bean?.greenG)}</p>
    <Status state={state} />
  </>);
}

function PackTool({ p, bean, onDone, onSignedOut }) {
  const { state, run } = useAction(onSignedOut, onDone);
  const [bags, setBags] = useState("");
  const per = p.contentG || 100;
  const max = bean ? Math.floor(bean.onlineG / per) : 0;
  return (<>
    <p className="subm-note">オンライン用（袋詰め前）{g(bean?.onlineG)} から袋詰めして、販売できる袋を増やします（最大 {max} 袋）。{(p.stock?.unroasted || 0) > 0 ? "受注後焙煎の注文分は「受注後焙煎」から袋詰めしてください。" : ""}</p>
    <div className="pb-form">
      <Num label="袋数" value={bags} onChange={setBags} unit="袋" min={1} />
      <button type="button" className="subm-primary" disabled={state.busy || !(int(bags) >= 1)} onClick={() => run((requestId) => beanApi.pack({ beanId: p.beanId, sku: p.sku, bags: int(bags), requestId }), `${int(bags)} 袋を販売在庫に追加しました。`)}>袋詰めして販売在庫へ</button>
    </div>
    <Status state={state} />
  </>);
}

function GreenTool({ bean, onDone, onSignedOut }) {
  const { state, run } = useAction(onSignedOut, onDone);
  const [grams, setGrams] = useState("");
  const [dup, setDup] = useState(false);
  const counted = bean.greenG !== null;
  return (<>
    <p className="subm-note">{counted ? `今の生豆 ${g(bean.greenG)}。新しく届いた分は「入荷」、量り直した結果は「棚卸し」。` : "まだ棚卸しされていません。すでに届いている生豆は「棚卸し」で今の重さを登録します（入荷として登録すると二重になります）。"}</p>
    <div className="pb-form">
      <Num label="重さ" value={grams} onChange={setGrams} unit="g" />
      <button type="button" className="subm-primary" disabled={state.busy || !(int(grams) >= 0) || grams === ""} onClick={() => window.confirm(`${bean.name} の生豆を ${int(grams)} g と棚卸しします（今日の重さ）。`) && run((requestId) => beanApi.green({ beanId: bean.beanId, kind: "count", grams: int(grams), requestId }), "棚卸しを登録しました。")}>棚卸し（今の重さ）</button>
      {counted && <button type="button" className="subm-secondary" disabled={state.busy || !(int(grams) >= 1)} onClick={() => run((requestId) => beanApi.green({ beanId: bean.beanId, kind: "receive", grams: int(grams), confirmDuplicate: dup, requestId }), `${int(grams)} g の入荷を登録しました。`)}>入荷（追加分）</button>}
      {counted && <label className="pb-check"><input type="checkbox" checked={dup} onChange={(e) => setDup(e.target.checked)} />同じ重さの入荷が続いても登録する</label>}
    </div>
    <Status state={state} />
  </>);
}

function UsageTool({ bean, onDone, onSignedOut }) {
  const { state, run } = useAction(onSignedOut, onDone);
  const [f, setF] = useState({ date: jstToday(), kind: "brew", grams: "", dup: false });
  return (<>
    <p className="subm-note">店舗用 {g(bean.storeG)} から減らします（オンライン販売の袋には影響しません）。</p>
    <div className="pb-form">
      <label className="pb-field"><span>日付</span><input type="date" value={f.date} max={jstToday()} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
      <label className="pb-field"><span>種類</span><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{Object.entries(USAGE_TEXT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <Num label="重さ" value={f.grams} onChange={(v) => setF({ ...f, grams: v })} unit="g" />
      <label className="pb-check"><input type="checkbox" checked={f.dup} onChange={(e) => setF({ ...f, dup: e.target.checked })} />同じ内容でも登録する</label>
      <button type="button" className="subm-primary" disabled={state.busy || !(int(f.grams) >= 1)} onClick={() => run((requestId) => beanApi.usage({ beanId: bean.beanId, date: f.date, kind: f.kind, grams: int(f.grams), pool: "store", confirmDuplicate: f.dup, requestId }), "記録しました。")}>記録</button>
    </div>
    <Status state={state} />
  </>);
}

function MoveTool({ bean, onDone, onSignedOut }) {
  const { state, run } = useAction(onSignedOut, onDone);
  const [from, setFrom] = useState("store");
  const [grams, setGrams] = useState("");
  const to = from === "store" ? "online" : "store";
  return (<>
    <div className="pb-form">
      <label className="pb-field"><span>移動</span><select value={from} onChange={(e) => setFrom(e.target.value)}><option value="store">店舗用 → オンライン用</option><option value="online">オンライン用 → 店舗用</option></select></label>
      <Num label="重さ" value={grams} onChange={setGrams} unit="g" />
      <button type="button" className="subm-primary" disabled={state.busy || !(int(grams) >= 1)} onClick={() => run((requestId) => beanApi.transfer({ beanId: bean.beanId, from, to, grams: int(grams), requestId }), "移動しました。")}>移動</button>
    </div>
    <Status state={state} />
  </>);
}

const ADJ_REASONS = { count: "数え直し", damaged: "破損", store_sale: "店頭で販売", sample: "サンプル", other: "その他" };
function AdjustTool({ p, onDone, onSignedOut }) {
  const { state, run } = useAction(onSignedOut, onDone);
  const [delta, setDelta] = useState("");
  const [reason, setReason] = useState("count");
  const [note, setNote] = useState("");
  const n = int(delta);
  return (<>
    <p className="subm-note">販売できる袋を増減します（−は減らす）。決済中・定期便で確保中の袋より少なくはできません。</p>
    <div className="pb-form">
      <label className="pb-field"><span>増減</span><span className="pb-input"><input type="number" inputMode="numeric" step="1" value={delta} onChange={(e) => setDelta(e.target.value)} /><em>袋</em></span></label>
      <label className="pb-field"><span>理由</span><select value={reason} onChange={(e) => setReason(e.target.value)}>{Object.entries(ADJ_REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <label className="pb-field wide"><span>メモ</span><input type="text" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <button type="button" className="subm-primary" disabled={state.busy || !Number.isInteger(n) || n === 0} onClick={() => window.confirm(`${short(p.name)} の袋を ${n > 0 ? "+" : ""}${n} します（${ADJ_REASONS[reason]}）。`) && run((requestId) => productApi.adjust({ sku: p.sku, delta: n, reason, note, requestId }), "在庫を調整しました。")}>調整</button>
    </div>
    <Status state={state} />
  </>);
}
