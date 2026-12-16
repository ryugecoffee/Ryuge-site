import { useRef, useState } from "react";
import { errorText, newRequestId, shippingApi } from "../lib/subscriptionShippingAdmin";

// メールを送信せずに対応完了 (server/order-completion.js, 2026-12-16): for an order already dealt with outside this page
// (shipped and received, or settled another way). No mail goes to the customer or the shop, and nothing is resent later.
// The order becomes 発送済み without a made-up method or tracking number; its notices become 確認済み; it leaves the
// 対応が必要 list and the daily 【要確認】 mail. Each order is completed once (the server keeps the history).
export default function CompleteWithoutMailButton({ order, onDone, onSignedOut }) {
  const requestId = useRef(null);
  const [state, setState] = useState({ busy: false, message: "", ok: "" });
  async function complete() {
    const note = window.prompt(
      `${order.ref} を「対応完了」にします。\n\n・お客様にも店舗にもメールは送りません（再送もしません）。\n・配送方法・追跡番号は登録しません（不明のまま）。\n・決済・売上・在庫は変わりません。\n\nメモ（任意。例：対応済み・商品受取済み）を入力して OK を押してください。`,
      "対応済み・商品受取済み");
    if (note === null) return;
    requestId.current ||= newRequestId();
    setState({ busy: true, message: "", ok: "" });
    const r = await shippingApi.orderCompleteWithoutMail({ orderId: order.orderId, requestId: requestId.current, note });
    if (r.status === 401) { onSignedOut(errorText(r.body.error)); return; }
    if (r.status !== 200) { setState({ busy: false, message: errorText(r.body.error), ok: "" }); return; }
    requestId.current = null;
    setState({ busy: false, message: "", ok: r.body.alreadyCompleted ? "すでに対応完了です（何も変えていません）。" : "対応完了にしました（メールは送信していません）。" });
    onDone?.();
  }
  return (
    <span className="ship-actions">
      <button className="subm-secondary" type="button" disabled={state.busy} onClick={complete}>メールを送信せずに対応完了</button>
      {state.message && <span className="subm-alert" role="alert">{state.message}</span>}
      {state.ok && <span className="subm-ok" role="status">{state.ok}</span>}
    </span>
  );
}
