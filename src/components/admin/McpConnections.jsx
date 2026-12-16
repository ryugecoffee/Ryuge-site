import { useCallback, useEffect, useState } from "react";
import { errorText } from "../../lib/subscriptionShippingAdmin";
import { mcpApi, when } from "../../lib/shopAdmin";

// 設定 → ChatGPT との接続 (server/mcp-oauth.js, 2026-12-04): the connections the CEO approved, ending one, and what ChatGPT did.
const ACCESS = { read: "確認のみ", write: "確認と記録・変更" };
const ENDED = { revoked_by_owner: "終了しました", revoked_by_client: "ChatGPT 側で解除", code_reused: "安全のため終了" };
const TOOL = { get_products: "商品と在庫の確認", get_sales: "売上の確認", get_orders: "注文の確認", get_history: "記録の確認", record_green_beans: "生豆の入荷・棚卸し",
  record_roast: "焙煎", record_store_usage: "店舗使用", move_roasted_beans: "焙煎豆の移動", pack_bags: "袋詰め", adjust_bags: "在庫調整", roast_to_order: "受注後焙煎",
  get_zen_roast: "禅の深煎りの確認", set_zen_roast: "禅の深煎りの豆・説明", set_zen_bags: "禅の深煎りの袋数",
  start_sale: "販売開始", stop_sale: "販売停止", hide_product: "非公開", unhide_product: "再公開", change_price: "価格変更" };
const EVENT = { approved: "接続を許可", denied: "接続を拒否", client_registered: "接続の申請", token_issued: "接続を開始", revoked_by_owner: "接続を終了", revoked_by_client: "ChatGPT 側で解除",
  code_reused: "不正な再使用を検知し終了" };
const OUTCOME = { ok: "", recorded: "記録", replayed_or_unchanged: "変更なし（再送）", refused: "実行せず", failed: "失敗" };

export default function McpConnections({ onSignedOut }) {
  const [data, setData] = useState(null);
  const [audit, setAudit] = useState(null);
  const [message, setMessage] = useState("");
  const load = useCallback(() => {
    mcpApi.grants().then((r) => {
      if (r.status === 200) { setData(r.body); return; }
      if (r.status === 401) { onSignedOut(errorText(r.body.error)); return; }
      setMessage(r.body.error === "MCP_DISABLED" ? "ChatGPT との接続はオフです（Render の MCP_ENABLED）。" : errorText(r.body.error));
    });
    mcpApi.audit().then((r) => setAudit(r.status === 200 ? r.body.entries : []));
  }, [onSignedOut]);
  useEffect(() => { load(); }, [load]);
  async function end(g) {
    if (!window.confirm(`「${g.client}」との接続を終了します。ChatGPT からの操作はすぐにできなくなります（もう一度つなぐには ChatGPT で接続し直します）。`)) return;
    const r = await mcpApi.revoke(g.id);
    if (r.status !== 200) { setMessage(errorText(r.body.error)); return; }
    load();
  }
  if (message && !data) return <section className="subm-card" aria-label="ChatGPT との接続"><h2>ChatGPT との接続</h2><p className="subm-note">{message}</p></section>;
  if (!data) return null;
  const active = data.grants.filter((g) => g.active);
  return (
    <section className="subm-card" aria-label="ChatGPT との接続">
      <h2>ChatGPT との接続</h2>
      <p className="subm-note">ChatGPT のコネクタの URL：<code>{data.mcpUrl}</code>（接続手順：docs/chatgpt-mcp.md）。{data.writeEnabled ? "" : "現在は確認のみ（Render の MCP_WRITE_ENABLED=false）。"}</p>
      {active.length === 0 ? <p className="subm-text">接続中の ChatGPT はありません。</p> : (
        <ul className="mcp-list">{active.map((g) => (
          <li key={g.id}><span>{g.client}・{ACCESS[g.access] || g.access}<br /><small>許可 {when(g.createdAt)}・最終使用 {when(g.lastUsedAt)}・期限 {when(g.expiresAt)}</small></span>
            <button className="subm-secondary danger" type="button" onClick={() => end(g)}>接続を終了</button></li>
        ))}</ul>
      )}
      {data.grants.filter((g) => !g.active && g.revokedAt).length > 0 && (
        <p className="subm-note">終了した接続：{data.grants.filter((g) => !g.active && g.revokedAt).map((g) => `${g.client}（${ENDED[g.revokedReason] || "終了"} ${when(g.revokedAt)}）`).join("、")}</p>
      )}
      <details>
        <summary>ChatGPT からの操作の記録</summary>
        {audit === null ? <p className="subm-note">読み込み中…</p> : audit.length === 0 ? <p className="subm-note">記録はまだありません。</p> : (
          <ul className="mcp-audit">{audit.map((a, i) => (
            <li key={i}><span>{when(a.at)}</span>
              <span>{a.event === "tool" ? TOOL[a.tool] || a.tool : EVENT[a.event] || a.event}{a.dryRun ? "（確認のみ）" : ""}{a.summary ? ` ${Object.entries(a.summary).map(([k, v]) => `${k}=${v}`).join(" ")}` : ""}</span>
              <span className="pb-who">{a.event === "tool" ? `${OUTCOME[a.outcome] ?? a.outcome}${a.reason ? `（${a.reason}）` : ""}` : a.client || ""}</span></li>
          ))}</ul>
        )}
      </details>
    </section>
  );
}
