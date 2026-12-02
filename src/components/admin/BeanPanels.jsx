import { useCallback, useEffect, useRef, useState } from "react";
import { beanError } from "../../lib/beanAdmin";
import { beanName, errorText, jstToday, newRequestId } from "../../lib/subscriptionShippingAdmin";
import { BEAN_ERROR_TEXT, CHANNEL_TEXT, OP_TEXT, POOL_TEXT, REASON_TEXT, USAGE_TEXT, beanApi, g, when } from "../../lib/shopAdmin";

// 豆の在庫台帳 (server/bean-ops.js): 概要・生豆・焙煎記録・店舗用・オンライン販売用・在庫履歴. Changes are the CEO's only (the
// server refuses everyone else); every check (stock never negative, loss rate, double reports) is the server's.

// One request id per form until it succeeds: a double tap or a retry after a network error is applied once.
function useAction(onSignedOut, onDone) {
  const id = useRef(null);
  const [state, setState] = useState({ busy: false, message: "", ok: "", code: "" });
  const run = async (call, okText) => {
    setState({ busy: true, message: "", ok: "", code: "" });
    id.current ||= newRequestId();
    const r = await call(id.current);
    if (r.status === 200) {
      id.current = null;
      const w = r.body.warnings || [];
      const warn = w.includes("GREEN_NOT_COUNTED") ? "（生豆は未棚卸しのため、残量は記録していません）"
        : w.includes("ROAST_BEFORE_COUNT") ? "（棚卸しより前の日付のため、生豆は減らしていません）" : "";
      setState({ busy: false, message: "", ok: (r.body.applied === false ? `${okText}（すでに登録済みでした）` : okText) + warn, code: "" });
      onDone?.(r.body);
      return r.body;
    }
    if (r.status === 401) { onSignedOut(errorText(r.body.error)); return null; }
    // A refused request is final for that content: a corrected form is a new request.
    if (r.status !== 0) id.current = null;
    setState({ busy: false, message: beanError(r.body.error), ok: "", code: r.body.error || "" });
    return null;
  };
  return { state, run };
}

const Status = ({ state }) => (<>
  {state.message && <p className="subm-alert" role="alert">{state.message}</p>}
  {state.ok && <p className="subm-ok" role="status">{state.ok}</p>}
</>);
const int = (v) => (v === "" || v === null || v === undefined ? NaN : Number(v));
const BeanSelect = ({ beans, value, onChange }) => (
  <label className="subm-field"><span className="subm-label">銘柄</span>
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">選んでください</option>
      {beans.map((b) => <option key={b.beanId} value={b.beanId}>{b.name}</option>)}
    </select>
  </label>
);
const Grams = ({ label, value, onChange }) => (
  <label className="subm-field"><span className="subm-label">{label}</span>
    <input type="number" inputMode="numeric" min="0" step="1" value={value} onChange={(e) => onChange(e.target.value)} />
  </label>
);
const DateField = ({ value, onChange }) => (
  <label className="subm-field"><span className="subm-label">日付</span><input type="date" value={value} max={jstToday()} onChange={(e) => onChange(e.target.value)} /></label>
);
const Note = ({ value, onChange, label = "備考（任意）" }) => (
  <label className="subm-field adm-wide"><span className="subm-label">{label}</span><input type="text" maxLength={500} value={value} onChange={(e) => onChange(e.target.value)} /></label>
);
const ReadOnly = ({ owner }) => (!owner ? <p className="subm-note">閲覧のみです（登録・変更は CEO のアカウントで行います）。</p> : null);

// ---- 概要 ------------------------------------------------------------------------------------------------------------
export function OverviewPanel({ data, owner, reload, onSignedOut, onOpen }) {
  if (!data) return null;
  const beansWithStock = data.beans.filter((b) => b.greenG || b.storeG || b.onlineG);
  const bags = data.bags.items.filter((i) => i.kind === "beans" && (!i.featured || i.ready > 0));
  const held = bags.reduce((n, i) => n + (i.heldBy?.checkout || 0), 0);
  const subHeld = bags.reduce((n, i) => n + (i.heldBy?.subscription || 0), 0);
  return (<>
    <QuickReport owner={owner} reload={reload} onSignedOut={onSignedOut} />
    <section className="subm-card" aria-label="今日の状況">
      <h2>今日の状況</h2>
      <div className="adm-stats">
        <button type="button" className="adm-stat" onClick={() => onOpen("orders")}><span>未発送の通常注文</span><strong>{data.bags.openOrders.count}<em>件</em></strong></button>
        <button type="button" className="adm-stat" onClick={() => onOpen("online")}><span>決済中で確保</span><strong>{held}<em>袋</em></strong></button>
        <button type="button" className="adm-stat" onClick={() => onOpen("subscriptions")}><span>定期便で確保</span><strong>{subHeld}<em>袋</em></strong></button>
        <button type="button" className="adm-stat" onClick={() => onOpen("store")}><span>店舗用の焙煎豆</span><strong>{data.beans.reduce((n, b) => n + b.storeG, 0).toLocaleString("ja-JP")}<em>g</em></strong></button>
      </div>
      {!data.bags.checks.ok && <p className="subm-alert" role="alert">在庫の記録と注文・定期便の確保が一致しない商品があります（{data.bags.checks.findings.length}件）。「商品・オンライン」で確認してください。</p>}
    </section>
    <section className="subm-card" aria-label="銘柄ごとの在庫">
      <h2>銘柄ごとの在庫</h2>
      {beansWithStock.length === 0 ? <p className="subm-text">まだ豆の在庫の記録がありません。焙煎を記録すると、ここに表示されます。</p> : (
        <div className="adm-table-wrap"><table className="adm-table">
          <thead><tr><th>銘柄</th><th>生豆</th><th>店舗用</th><th>オンライン用<br /><small>袋詰め前</small></th></tr></thead>
          <tbody>{beansWithStock.map((b) => <tr key={b.beanId}><th scope="row">{b.name}</th><td>{b.greenG === null ? "未棚卸し" : g(b.greenG)}</td><td>{g(b.storeG)}</td><td>{g(b.onlineG)}</td></tr>)}</tbody>
        </table></div>
      )}
    </section>
  </>);
}

// A report written as in ChatGPT, read by the same rules, shown, then recorded with one press.
function QuickReport({ owner, reload, onSignedOut }) {
  const [text, setText] = useState("");
  const [parsed, setParsed] = useState(null);
  const [checking, setChecking] = useState(false);
  const { state, run } = useAction(onSignedOut, () => { setParsed(null); setText(""); reload(); });
  if (!owner) return null;
  async function check(e) {
    e.preventDefault();
    setChecking(true);
    const r = await beanApi.interpret(text);
    setChecking(false);
    if (r.status === 401) { onSignedOut(errorText(r.body.error)); return; }
    setParsed(r.status === 200 ? r.body : { status: "ERROR", reasons: [r.body.error] });
  }
  const p = parsed?.plan;
  const save = () => run((requestId) => (parsed.action === "roast"
    ? beanApi.roast({ ...p, note: text, requestId }) : beanApi.usage({ beanId: p.beanId, date: p.date, kind: p.kind, grams: p.grams, batch: p.batch, note: text, requestId })), "記録しました。");
  return (
    <form className="subm-card" onSubmit={check} aria-label="報告で記録">
      <h2>報告で記録</h2>
      <p className="subm-note">ChatGPT と同じ書き方で記録できます。例：「ジンマを240g焙煎して200gになった。全量店舗用」「カフェでジンマ120g使った」「ジンマ 30g 試飲」</p>
      <textarea rows={2} maxLength={300} value={text} onChange={(e) => { setText(e.target.value); setParsed(null); }} aria-label="報告" />
      <div className="subm-actions"><button className="subm-secondary" type="submit" disabled={checking || !text.trim()}>内容を確認</button></div>
      {parsed && parsed.status !== "OK" && <p className="subm-alert" role="alert">{(parsed.reasons || []).map((c) => REASON_TEXT[c] || beanError(c)).join(" ")}</p>}
      {parsed?.status === "OK" && (
        <div className="subm-callout">
          <strong>{parsed.action === "roast" ? "焙煎" : USAGE_TEXT[p.kind]}：{p.beanName}（{p.date}{p.batch ? `・${p.batch}回目` : ""}）</strong>
          {parsed.action === "roast"
            ? <p>焙煎前 {g(p.greenG)} → 焙煎後 {g(p.roastedG)}（減量 {g(parsed.figures.lossG)}・減量率 {parsed.figures.lossRatePct}%・歩留まり {parsed.figures.yieldPct}%）／店舗用 {g(p.storeG)}・オンライン用 {g(p.onlineG)}</p>
            : <p>店舗用の焙煎豆から {g(p.grams)}</p>}
          <div className="subm-actions"><button className="subm-primary" type="button" disabled={state.busy} onClick={save}>この内容で記録</button></div>
        </div>
      )}
      <Status state={state} />
    </form>
  );
}

// ---- 生豆在庫 ---------------------------------------------------------------------------------------------------------
export function GreenPanel({ data, owner, reload, onSignedOut }) {
  const [f, setF] = useState({ beanId: "", kind: "count", grams: "", note: "", date: jstToday() });
  const { state, run } = useAction(onSignedOut, () => { setF({ ...f, grams: "", note: "" }); reload(); });
  if (!data) return null;
  const submit = (e) => {
    e.preventDefault();
    const text = f.kind === "count" ? `${beanName(f.beanId)}の生豆を ${f.grams}g に棚卸しします` : `${f.grams}g の入荷を登録します`;
    if (!window.confirm(`${text}。よろしいですか？`)) return;
    run((requestId) => beanApi.green({ beanId: f.beanId, kind: f.kind, grams: int(f.grams), note: f.note, ...(f.kind === "count" ? { date: f.date } : {}), requestId }), "登録しました。");
  };
  return (<>
    <section className="subm-card" aria-label="生豆在庫">
      <h2>生豆在庫</h2>
      <ul className="adm-rows">{data.beans.map((b) => <li key={b.beanId}><span>{b.name}</span><strong>{b.greenG === null ? "未棚卸し" : g(b.greenG)}</strong></li>)}</ul>
      <p className="subm-note">「未棚卸し」の生豆も焙煎は記録できます（残量は推測しません）。計量したら「棚卸し」で今の重量と計量日を登録すると、以後は焙煎のたびに自動で減り、足りない焙煎は登録できなくなります。計量日より前の焙煎は、棚卸しの数に含まれているため生豆を減らしません。その日の焙煎を記録してから計量してください。</p>
    </section>
    {owner ? (
      <form className="subm-card" onSubmit={submit} aria-label="入荷・棚卸し">
        <h2>入荷・棚卸し</h2>
        <div className="subm-choices adm-two">
          {[["count", "棚卸し（今の重量）"], ["receive", "入荷（増えた分）"]].map(([k, v]) => <button key={k} type="button" className={`subm-choice${f.kind === k ? " active" : ""}`} onClick={() => setF({ ...f, kind: k })}>{v}</button>)}
        </div>
        <div className="adm-grid">
          <BeanSelect beans={data.beans} value={f.beanId} onChange={(beanId) => setF({ ...f, beanId })} />
          {f.kind === "count" && <DateField value={f.date} onChange={(date) => setF({ ...f, date })} />}
          <Grams label={f.kind === "count" ? "今の重量（g）" : "入荷した重量（g）"} value={f.grams} onChange={(grams) => setF({ ...f, grams })} />
          <Note value={f.note} onChange={(note) => setF({ ...f, note })} />
        </div>
        <button className="subm-primary" type="submit" disabled={state.busy || !f.beanId || f.grams === ""}>登録</button>
        <Status state={state} />
      </form>
    ) : <ReadOnly owner={owner} />}
  </>);
}

// ---- 焙煎記録 --------------------------------------------------------------------------------------------------------
const figures = (green, roasted) => {
  const a = int(green); const b = int(roasted);
  if (!(a > 0 && b > 0 && b < a)) return null;
  return { lossG: a - b, lossRatePct: Math.round(((a - b) * 10000) / a) / 100, yieldPct: Math.round((b * 10000) / a) / 100 };
};

function RoastForm({ beans, initial, onSubmit, state, submitText }) {
  const [f, setF] = useState(initial);
  const [split, setSplit] = useState(initial.storeG === "" ? "store" : initial.onlineG === 0 || initial.onlineG === "0" ? "store" : initial.storeG === 0 ? "online" : "split");
  const fig = figures(f.greenG, f.roastedG);
  const roasted = int(f.roastedG);
  const storeG = split === "store" ? roasted : split === "online" ? 0 : int(f.storeG);
  const onlineG = split === "online" ? roasted : split === "store" ? 0 : roasted - int(f.storeG);
  const [dup, setDup] = useState(false);
  const submit = (e) => {
    e.preventDefault();
    onSubmit({ beanId: f.beanId, date: f.date, greenG: int(f.greenG), roastedG: roasted, storeG, onlineG, note: f.note, confirmDuplicate: dup });
  };
  return (
    <form onSubmit={submit} className="adm-form">
      <div className="adm-grid">
        <DateField value={f.date} onChange={(date) => setF({ ...f, date })} />
        {initial.fixedBean ? <p className="subm-text adm-wide">{beanName(initial.fixedBean)}</p> : <BeanSelect beans={beans} value={f.beanId} onChange={(beanId) => setF({ ...f, beanId })} />}
        <Grams label="焙煎前（生豆・g）" value={f.greenG} onChange={(greenG) => setF({ ...f, greenG })} />
        <Grams label="焙煎後（g）" value={f.roastedG} onChange={(roastedG) => setF({ ...f, roastedG })} />
      </div>
      <p className="subm-text adm-figures">{fig ? <>減量 <strong>{fig.lossG} g</strong>・減量率 <strong>{fig.lossRatePct}%</strong>・歩留まり <strong>{fig.yieldPct}%</strong></> : "重量を入れると減量・減量率・歩留まりを計算します。"}</p>
      <fieldset className="subm-field"><legend>振り分け</legend>
        <div className="subm-choices adm-three">
          {[["store", "全量 店舗用"], ["online", "全量 オンライン用"], ["split", "分ける"]].map(([k, v]) => <button key={k} type="button" className={`subm-choice${split === k ? " active" : ""}`} onClick={() => setSplit(k)}>{v}</button>)}
        </div>
      </fieldset>
      {split === "split" && (
        <div className="adm-grid">
          <Grams label="店舗用（g）" value={f.storeG} onChange={(v) => setF({ ...f, storeG: v })} />
          <p className="subm-text">オンライン用：{Number.isFinite(onlineG) ? g(onlineG) : "—"}</p>
        </div>
      )}
      <Note value={f.note} onChange={(note) => setF({ ...f, note })} />
      {state.code === "DUPLICATE_SUSPECTED" && <label className="subm-agree"><input type="checkbox" checked={dup} onChange={(e) => setDup(e.target.checked)} />同じ内容でも別の焙煎として登録する</label>}
      <button className="subm-primary" type="submit" disabled={state.busy || !f.date || !(f.beanId || initial.fixedBean) || !fig}>{submitText}</button>
      <Status state={state} />
    </form>
  );
}

export function RoastPanel({ data, owner, reload, onSignedOut }) {
  const [roasts, setRoasts] = useState(null);
  const loadRoasts = useCallback(() => beanApi.roasts().then((r) => { if (r.status === 200) setRoasts(r.body.roasts); else if (r.status === 401) onSignedOut(errorText(r.body.error)); }), [onSignedOut]);
  useEffect(() => { loadRoasts(); }, [loadRoasts]);
  const [formKey, setFormKey] = useState(0);
  const { state, run } = useAction(onSignedOut, () => { reload(); loadRoasts(); setFormKey((k) => k + 1); });
  if (!data) return null;
  const save = (body) => {
    if (!window.confirm(`${beanName(body.beanId)}：${body.greenG}g → ${body.roastedG}g（店舗用 ${body.storeG}g・オンライン用 ${body.onlineG}g）を登録します。生豆が減り、焙煎豆が増えます。よろしいですか？`)) return;
    run((requestId) => beanApi.roast({ ...body, requestId }), "焙煎を記録しました。");
  };
  const empty = { date: jstToday(), beanId: "", greenG: "", roastedG: "", storeG: "", onlineG: "", note: "" };
  return (<>
    {owner ? (
      <section className="subm-card" aria-label="焙煎を記録">
        <h2>焙煎を記録</h2>
        <RoastForm key={formKey} beans={data.beans} initial={empty} onSubmit={save} state={state} submitText="焙煎を登録" />
      </section>
    ) : <ReadOnly owner={owner} />}
    <section className="subm-card" aria-label="焙煎の履歴">
      <h2>焙煎の履歴</h2>
      {roasts === null ? <p className="subm-text">読み込み中…</p> : roasts.length === 0 ? <p className="subm-text">まだ焙煎の記録はありません。</p> : (
        <ul className="ship-list">{roasts.map((r) => <RoastItem key={r.roastId} r={r} owner={owner} beans={data.beans} onSignedOut={onSignedOut} onChanged={() => { reload(); loadRoasts(); }} />)}</ul>
      )}
    </section>
  </>);
}

function RoastItem({ r, owner, beans, onSignedOut, onChanged }) {
  const [mode, setMode] = useState(null);
  const [reason, setReason] = useState("");
  const { state, run } = useAction(onSignedOut, () => { setMode(null); setReason(""); onChanged(); });
  const voided = r.status !== "active";
  const correct = (body) => {
    if (!reason.trim()) { window.alert("訂正の理由を入力してください。"); return; }
    run((requestId) => beanApi.correct({ roastId: r.roastId, date: body.date, greenG: body.greenG, roastedG: body.roastedG, storeG: body.storeG, onlineG: body.onlineG,
      note: body.note, reason, requestId }), "訂正しました（差分だけ在庫に反映）。");
  };
  const cancel = () => {
    if (!reason.trim()) { window.alert("取り消しの理由を入力してください。"); return; }
    if (!window.confirm("この焙煎記録を取り消します。生豆・焙煎豆の在庫は記録前に戻ります（ほかで使った分は戻せない場合、取り消せません）。よろしいですか？")) return;
    run((requestId) => beanApi.correct({ roastId: r.roastId, void: true, reason, requestId }), "取り消しました。");
  };
  return (
    <li className={`ship-item${voided ? " adm-voided" : ""}`}>
      <div className="ship-head"><strong>{r.date} {r.beanName}</strong><span className="ship-status">{voided ? "取り消し" : CHANNEL_TEXT[r.channel] || r.channel}</span></div>
      <dl className="subm-facts">
        <div><dt>焙煎前 → 焙煎後</dt><dd>{g(r.greenG)} → {g(r.roastedG)}</dd></div>
        <div><dt>減量・減量率・歩留まり</dt><dd>{g(r.lossG)}・{r.lossRatePct}%・{r.yieldPct}%</dd></div>
        <div><dt>振り分け</dt><dd>店舗用 {g(r.storeG)}・オンライン用 {g(r.onlineG)}</dd></div>
        {r.note && <div><dt>備考</dt><dd>{r.note}</dd></div>}
        {r.sourceText && <div><dt>報告の文</dt><dd>{r.sourceText}</dd></div>}
        {!r.greenTracked && <div><dt>生豆</dt><dd>未棚卸し時の記録</dd></div>}
      </dl>
      {(r.revisions || []).length > 0 && (
        <details className="adm-history"><summary>訂正履歴（{r.revisions.length}件）</summary>
          <ul>{r.revisions.map((v) => <li key={v.requestId}>{when(v.at)}：{v.after ? `${v.before.greenG}g→${v.before.roastedG}g を ${v.after.greenG}g→${v.after.roastedG}g（店舗 ${v.after.storeG}g・オンライン ${v.after.onlineG}g）に訂正` : "取り消し"}（理由：{v.reason}）</li>)}</ul>
        </details>
      )}
      {owner && !voided && (
        <div className="subm-actions">
          <button className="subm-secondary" type="button" onClick={() => setMode(mode === "edit" ? null : "edit")}>訂正</button>
          <button className="subm-secondary danger" type="button" onClick={() => setMode(mode === "void" ? null : "void")}>取り消し</button>
        </div>
      )}
      {mode && <Note label="理由（必須）" value={reason} onChange={setReason} />}
      {mode === "edit" && <RoastForm beans={beans} initial={{ ...r, fixedBean: r.beanId }} onSubmit={correct} state={state} submitText="訂正を保存" />}
      {mode === "void" && <><button className="subm-primary danger" type="button" disabled={state.busy} onClick={cancel}>取り消す</button><Status state={state} /></>}
    </li>
  );
}

// ---- 店舗用在庫 ------------------------------------------------------------------------------------------------------
export function StorePanel({ data, owner, reload, onSignedOut }) {
  const [u, setU] = useState({ date: jstToday(), beanId: "", kind: "brew", grams: "", note: "" });
  const [t, setT] = useState({ beanId: "", from: "store", to: "online", grams: "", note: "" });
  const usage = useAction(onSignedOut, () => { setU({ ...u, grams: "", note: "" }); reload(); });
  const move = useAction(onSignedOut, () => { setT({ ...t, grams: "", note: "" }); reload(); });
  const [dup, setDup] = useState(false);
  if (!data) return null;
  const submitUsage = (e) => {
    e.preventDefault();
    run1();
  };
  const run1 = () => usage.run((requestId) => beanApi.usage({ beanId: u.beanId, date: u.date, kind: u.kind, grams: int(u.grams), note: u.note, pool: "store", confirmDuplicate: dup, requestId }),
    `${USAGE_TEXT[u.kind]}を記録しました（店舗用から ${u.grams}g）。`);
  const submitMove = (e) => {
    e.preventDefault();
    if (!window.confirm(`${beanName(t.beanId)} を ${POOL_TEXT[t.from]} から ${POOL_TEXT[t.to]} へ ${t.grams}g 移します。よろしいですか？`)) return;
    move.run((requestId) => beanApi.transfer({ beanId: t.beanId, from: t.from, to: t.to, grams: int(t.grams), note: t.note, requestId }), "移動しました。");
  };
  return (<>
    <section className="subm-card" aria-label="店舗用在庫">
      <h2>店舗用の焙煎豆</h2>
      <ul className="adm-rows">{data.beans.filter((b) => b.storeG > 0).map((b) => <li key={b.beanId}><span>{b.name}</span><strong>{g(b.storeG)}</strong></li>)}</ul>
      {data.beans.every((b) => !b.storeG) && <p className="subm-text">店舗用の焙煎豆はありません。</p>}
      <p className="subm-note">店舗での使用・試飲・廃棄は店舗用だけから減ります。オンライン販売の在庫（袋）が減ることはありません。</p>
    </section>
    {owner ? (<>
      <form className="subm-card" onSubmit={submitUsage} aria-label="店舗での使用">
        <h2>使用・試飲・廃棄を記録</h2>
        <div className="subm-choices adm-three">
          {Object.entries(USAGE_TEXT).map(([k, v]) => <button key={k} type="button" className={`subm-choice${u.kind === k ? " active" : ""}`} onClick={() => setU({ ...u, kind: k })}>{v}</button>)}
        </div>
        <div className="adm-grid">
          <DateField value={u.date} onChange={(date) => setU({ ...u, date })} />
          <BeanSelect beans={data.beans} value={u.beanId} onChange={(beanId) => setU({ ...u, beanId })} />
          <Grams label="重量（g）" value={u.grams} onChange={(grams) => setU({ ...u, grams })} />
          <Note value={u.note} onChange={(note) => setU({ ...u, note })} />
        </div>
        {usage.state.code === "DUPLICATE_SUSPECTED" && <label className="subm-agree"><input type="checkbox" checked={dup} onChange={(e) => setDup(e.target.checked)} />同じ内容でも別の記録として登録する</label>}
        <button className="subm-primary" type="submit" disabled={usage.state.busy || !u.beanId || !u.grams}>記録</button>
        <Status state={usage.state} />
      </form>
      <form className="subm-card" onSubmit={submitMove} aria-label="在庫移動">
        <h2>在庫移動（店舗用 ⇄ オンライン用）</h2>
        <div className="subm-choices adm-two">
          <button type="button" className={`subm-choice${t.from === "store" ? " active" : ""}`} onClick={() => setT({ ...t, from: "store", to: "online" })}>店舗用 → オンライン用</button>
          <button type="button" className={`subm-choice${t.from === "online" ? " active" : ""}`} onClick={() => setT({ ...t, from: "online", to: "store" })}>オンライン用 → 店舗用</button>
        </div>
        <div className="adm-grid">
          <BeanSelect beans={data.beans} value={t.beanId} onChange={(beanId) => setT({ ...t, beanId })} />
          <Grams label="重量（g）" value={t.grams} onChange={(grams) => setT({ ...t, grams })} />
          <Note value={t.note} onChange={(note) => setT({ ...t, note })} />
        </div>
        <p className="subm-note">オンライン用は袋詰め前のグラム数です。販売できる袋は「商品・オンライン」の袋詰めで増やします。</p>
        <button className="subm-primary" type="submit" disabled={move.state.busy || !t.beanId || !t.grams}>移動</button>
        <Status state={move.state} />
      </form>
    </>) : <ReadOnly owner={owner} />}
  </>);
}

// ---- 商品・オンライン販売在庫 ------------------------------------------------------------------------------------------
export function OnlinePanel({ data, owner, reload, onSignedOut }) {
  const [p, setP] = useState({ beanId: "", sku: "", bags: "" });
  const pack = useAction(onSignedOut, () => { setP({ ...p, bags: "" }); reload(); });
  const waste = useAction(onSignedOut, reload);
  if (!data) return null;
  const packable = data.beans.filter((b) => b.packSkus.length > 0);
  const bean = data.beans.find((b) => b.beanId === p.beanId);
  const submitPack = (e) => {
    e.preventDefault();
    const n = int(p.bags);
    const grams = n * (data.contentG[p.sku] || 100);
    if (!window.confirm(`${beanName(p.sku)} を ${n} 袋（${grams}g）袋詰めします。オンライン用の焙煎豆が ${grams}g 減り、販売できる袋が ${n} 袋増えます。よろしいですか？`)) return;
    pack.run((requestId) => beanApi.pack({ beanId: p.beanId, sku: p.sku, bags: n, requestId }), `${n} 袋を販売在庫に追加しました。`);
  };
  const items = data.bags.items.filter((i) => i.kind === "beans" && (!i.featured || i.ready > 0));
  return (<>
    <section className="subm-card" aria-label="オンライン販売の袋">
      <h2>オンライン販売の在庫（袋）</h2>
      <div className="adm-table-wrap"><table className="adm-table">
        <thead><tr><th>商品</th><th>販売可能</th><th>決済中の確保</th><th>定期便の確保</th><th>棚</th><th>販売済み</th></tr></thead>
        <tbody>{items.map((i) => <tr key={i.sku} className={i.forSale ? "" : "adm-muted"}><th scope="row">{i.name}<br /><small>{i.forSale ? "販売中" : "販売していません"}</small></th>
          <td><strong>{i.available}</strong></td><td>{i.heldBy?.checkout ?? "—"}</td><td>{i.heldBy?.subscription ?? "—"}</td><td>{i.ready}</td><td>{i.sold}</td></tr>)}</tbody>
      </table></div>
      <p className="subm-note">決済中の確保はお客様の決済が終わるまで、定期便の確保は発送準備中の間、ほかの注文に売られないよう押さえている袋です（ここからは変更しません）。</p>
      {data.bags.lots.map((l) => <p key={l.lot} className="subm-note">共有ロット {l.lot}：棚 {l.ready ?? "—"}・確保 {l.held ?? "—"}・空き {l.available} 袋（{l.skus.map(beanName).join("・")}）</p>)}
      {!data.bags.checks.ok && data.bags.checks.findings.map((f, i) => <p key={i} className="subm-alert">記録の不一致：{f.sku || f.lot}（記録 {JSON.stringify(f.ledger)} / あるべき値 {JSON.stringify(f.expected)}）</p>)}
    </section>
    <section className="subm-card" aria-label="オンライン用の焙煎豆">
      <h2>オンライン用の焙煎豆（袋詰め前）</h2>
      <ul className="adm-rows">{data.beans.filter((b) => b.onlineG > 0).map((b) => <li key={b.beanId}><span>{b.name}</span><strong>{g(b.onlineG)}</strong></li>)}</ul>
      {data.beans.every((b) => !b.onlineG) && <p className="subm-text">袋詰め前のオンライン用の焙煎豆はありません。</p>}
      {owner && (
        <form onSubmit={submitPack} className="adm-form">
          <h3>袋詰め（販売できる袋を増やす）</h3>
          <div className="adm-grid">
            <BeanSelect beans={packable} value={p.beanId} onChange={(beanId) => { const b = packable.find((x) => x.beanId === beanId); setP({ ...p, beanId, sku: b?.packSkus[0] || "" }); }} />
            {bean && bean.packSkus.length > 1 && (
              <label className="subm-field"><span className="subm-label">商品</span>
                <select value={p.sku} onChange={(e) => setP({ ...p, sku: e.target.value })}>{bean.packSkus.map((s) => <option key={s} value={s}>{beanName(s)}</option>)}</select>
              </label>
            )}
            <Grams label="袋数（100g/袋）" value={p.bags} onChange={(bags) => setP({ ...p, bags })} />
          </div>
          <p className="subm-note">ブラジル（共有ロット）・ペルー（禅の深煎り）・おすすめ枠の商品は、従来の手順（在庫移管・登録）のままです。</p>
          <button className="subm-primary" type="submit" disabled={pack.state.busy || !p.sku || !p.bags}>袋詰めを登録</button>
          <Status state={pack.state} />
        </form>
      )}
      {owner && <WasteOnline beans={data.beans} action={waste} />}
    </section>
  </>);
}

function WasteOnline({ beans, action }) {
  const [w, setW] = useState({ beanId: "", grams: "", note: "" });
  const submit = (e) => {
    e.preventDefault();
    if (!window.confirm(`オンライン用（袋詰め前）の ${beanName(w.beanId)} を ${w.grams}g 廃棄として記録します。よろしいですか？`)) return;
    action.run((requestId) => beanApi.usage({ beanId: w.beanId, date: jstToday(), kind: "waste", grams: int(w.grams), pool: "online", note: w.note, requestId }), "廃棄を記録しました。");
  };
  return (
    <details className="adm-history"><summary>オンライン用の焙煎豆を廃棄として記録</summary>
      <form onSubmit={submit} className="adm-form">
        <div className="adm-grid">
          <BeanSelect beans={beans.filter((b) => b.onlineG > 0)} value={w.beanId} onChange={(beanId) => setW({ ...w, beanId })} />
          <Grams label="重量（g）" value={w.grams} onChange={(grams) => setW({ ...w, grams })} />
          <Note value={w.note} onChange={(note) => setW({ ...w, note })} />
        </div>
        <button className="subm-secondary danger" type="submit" disabled={action.state.busy || !w.beanId || !w.grams}>廃棄を記録</button>
        <Status state={action.state} />
      </form>
    </details>
  );
}

// ---- 在庫履歴 --------------------------------------------------------------------------------------------------------
const change = (c = {}) => [["greenG", "生豆"], ["storeG", "店舗用"], ["onlineG", "オンライン用"]].filter(([k]) => c[k]).map(([k, v]) => `${v} ${c[k] > 0 ? "+" : ""}${c[k]}g`).join("・");
export function LedgerPanel({ data, onSignedOut }) {
  const [beanId, setBeanId] = useState("");
  const [entries, setEntries] = useState(null);
  useEffect(() => {
    let alive = true;
    beanApi.ledger(beanId).then((r) => { if (!alive) return; if (r.status === 200) setEntries(r.body.entries); else if (r.status === 401) onSignedOut(errorText(r.body.error)); });
    return () => { alive = false; };
  }, [beanId, onSignedOut]);
  if (!data) return null;
  return (
    <section className="subm-card" aria-label="在庫履歴">
      <h2>在庫履歴</h2>
      <div className="adm-grid"><BeanSelect beans={data.beans} value={beanId} onChange={setBeanId} /></div>
      {entries === null ? <p className="subm-text">読み込み中…</p> : entries.length === 0 ? <p className="subm-text">履歴はありません。</p> : (
        <ul className="adm-ledger">{entries.map((e) => (
          <li key={e.id}>
            <div className="ship-head"><strong>{OP_TEXT[e.kind] || OP_TEXT[e.op] || e.op} {data.beans.find((b) => b.beanId === e.beanId)?.name || e.beanId}</strong><span>{when(e.createdAt)}</span></div>
            <p className="subm-text">{change(e.change) || "変化なし"}{e.sku ? `／${beanName(e.sku)} +${e.bags}袋` : ""}{e.date ? `（${e.date}）` : ""}</p>
            <p className="subm-note">{CHANNEL_TEXT[e.channel] || e.channel}{e.note ? `・${e.note}` : ""}{e.sourceText && e.sourceText !== e.note ? `・「${e.sourceText}」` : ""}</p>
          </li>
        ))}</ul>
      )}
      <p className="subm-note">袋の販売・確保・発送による変化は、注文・定期便・「商品・オンライン」の画面に記録されています。</p>
    </section>
  );
}
