import { useCallback, useEffect, useState } from "react";
import { NOTICE_KIND_TEXT, NOTICE_TEXT, errorText, shippingApi } from "../lib/subscriptionShippingAdmin";
import CompleteWithoutMailButton from "./CompleteWithoutMailButton";

// Order notices (server/order-mails.js, 2026-12-05): for every paid order, whether the shop's "new order" mail and the
// customer's receipt went out. Read from the order records, so it works even when the mail account is down. Failed mails
// are retried automatically; one that may have gone already (送信できたか不明) or an order from before this record
// (以前の方式) is never sent again on its own: check Gmail's 送信済み, then 再送 or 確認済み.

const jstTime = (ms) => {
  if (!ms) return "—";
  const d = new Date(ms + 9 * 3600e3);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
};
const yen = (n) => `¥${Number(n || 0).toLocaleString("ja-JP")}`;
const STAFF = ["uncertain", "gave_up", "legacy", "failed"];

function Mail({ o, kind, onChanged, onSignedOut }) {
  const m = o[kind];
  const [state, setState] = useState({ busy: false, message: "" });
  async function act(call, confirmText) {
    if (!window.confirm(confirmText)) return;
    setState({ busy: true, message: "" });
    const r = await call({ orderId: o.orderId, kind });
    if (r.status === 401) { onSignedOut(errorText(r.body.error)); return; }
    setState({ busy: false, message: r.status === 200 ? "" : errorText(r.body.error) });
    if (r.status === 200) onChanged();
  }
  const label = NOTICE_KIND_TEXT[kind];
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {NOTICE_TEXT[m.status] || m.status}
        {m.sentAt ? `（${jstTime(m.sentAt)}）` : ""}
        {m.status === "failed" && m.nextAt ? `・次の再送 ${jstTime(m.nextAt)}` : ""}
        {m.lastError && !["sent", "checked"].includes(m.status) ? `・${m.lastError}` : ""}
        {STAFF.includes(m.status) && (
          <span className="ship-actions">
            <button className="subm-secondary" type="button" disabled={state.busy}
              onClick={() => act(shippingApi.orderNoticeResend, `${o.ref} の${label}を送ります。Gmail の「送信済み」にこの注文のメールがないことを確認しましたか？（同じメールが届いている場合は「確認済み」を押してください）`)}>再送</button>
            <button className="subm-secondary" type="button" disabled={state.busy}
              onClick={() => act(shippingApi.orderNoticeChecked, `${o.ref} の${label}を「確認済み」にします（メールは送りません）。送信済みを確認したか、別の方法で連絡済みの場合に押してください。`)}>確認済み</button>
          </span>
        )}
        {state.message && <span className="subm-alert" role="alert">{state.message}</span>}
      </dd>
    </div>
  );
}

export default function OrderNoticePanel({ onSignedOut }) {
  const [data, setData] = useState(null);
  const [message, setMessage] = useState("");
  const [all, setAll] = useState(false);
  const apply = useCallback((r) => {
    if (r.status === 200) { setData(r.body); setMessage(""); return; }
    if (r.status === 401) { onSignedOut(errorText(r.body.error)); return; }
    setMessage(errorText(r.body.error));
  }, [onSignedOut]);
  const load = useCallback(() => { shippingApi.orderNotices().then(apply); }, [apply]);
  useEffect(() => {
    let alive = true;
    shippingApi.orderNotices().then((r) => { if (alive) apply(r); });
    return () => { alive = false; };
  }, [apply]);

  if (message) return <section className="subm-card" aria-label="注文の通知"><p className="subm-alert" role="alert">{message}</p></section>;
  if (!data) return null;
  const problems = data.orders.filter((o) => o.problems.length);
  const shown = all ? data.orders : problems;
  return (
    <section className="subm-card" aria-label="注文の通知">
      <p className="subm-label">注文の通知（直近60日）</p>
      {data.smtp && !data.smtp.ok && (
        <p className="subm-alert" role="alert">メール送信アカウントにログインできません（{data.smtp.error || "不明"}・{jstTime(data.smtp.since)}から）。注文はこの画面に表示されます。Render の EMAIL_PASS（Gmail アプリパスワード）を確認してください。復旧すると、送れなかったメールは自動で送られます。</p>
      )}
      {data.smtp?.ok && <p className="subm-note">メール送信アカウント：正常（{jstTime(data.smtp.checkedAt)} 確認）</p>}
      {problems.length > 0
        ? <p className="subm-alert" role="alert">確認が必要な注文が {problems.length} 件あります。</p>
        : <p className="subm-ok" role="status">直近60日の注文 {data.counts.orders} 件、すべて通知済みです。</p>}
      <div className="subm-choices ship-filter">
        <button type="button" className={`subm-choice${!all ? " active" : ""}`} onClick={() => setAll(false)}>要確認</button>
        <button type="button" className={`subm-choice${all ? " active" : ""}`} onClick={() => setAll(true)}>すべて</button>
        <button className="subm-secondary" type="button" onClick={load}>更新</button>
      </div>
      {shown.length > 0 && (
        <ul className="ship-list">
          {shown.map((o) => (
            <li key={o.orderId} className="ship-item" data-order-notice={o.ref}>
              <div className="ship-head">
                <strong>{o.ref}</strong>
                <span>{jstTime(o.paidAt)} 注文・{yen(o.amount)}</span>
                {!o.livemode && <span className="ship-flag test">テスト注文</span>}
              </div>
              <dl className="subm-facts">
                <Mail o={o} kind="admin" onChanged={load} onSignedOut={onSignedOut} />
                <Mail o={o} kind="customer" onChanged={load} onSignedOut={onSignedOut} />
              </dl>
              {o.problems.length > 0 && !o.completed && ["paid", "partially_refunded"].includes(o.paymentStatus)
                && <CompleteWithoutMailButton order={o} onDone={load} onSignedOut={onSignedOut} />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
