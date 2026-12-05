import { useCallback, useEffect, useState } from "react";
import { PasskeySignIn } from "../components/admin/SecurityPanel";
import { authApi, getPasskeyAssertion, mcpApi } from "../lib/shopAdmin";
import { errorText, staffSession } from "../lib/subscriptionShippingAdmin";

// ChatGPT との接続を許可する (/admin/connect, 2026-12-04): the approval page of the shop's own OAuth (server/mcp-oauth.js).
// ChatGPT opens it with its request (client, redirect address, PKCE); the CEO signs in with a passkey, chooses 確認のみ or
// 確認と記録・変更, and confirms with the passkey once more right before 許可する (the server requires a passkey sign-in of the
// last 5 minutes). Nothing is kept until then; the server checks the request again and sends ChatGPT back with a one-time code.
const KEYS = ["response_type", "client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "scope", "resource"];
const FRESH_MS = 4 * 60 * 1000; // under the server's 5 minutes

const ERRORS = {
  invalid_client: "この接続の依頼は登録されていません。ChatGPT で接続をやり直してください。",
  invalid_request: "接続の依頼が正しくありません（転送先または確認コード）。ChatGPT で接続をやり直してください。",
  unsupported_response_type: "接続の依頼が正しくありません。ChatGPT で接続をやり直してください。",
  invalid_target: "接続先が龍華珈琲の店舗管理ではありません。ChatGPT で接続先の URL を確認してください。",
  access_denied: "CEO のパスキーでの確認が必要です。",
  OWNER_ONLY: "接続を許可できるのは CEO だけです。",
  MCP_DISABLED: "ChatGPT との接続は現在オフです（Render の MCP_ENABLED）。",
};
const say = (body) => ERRORS[body?.error] || errorText(body?.error);

async function passkeyNow() {
  const o = await authApi.loginOptions();
  if (o.status !== 200) return { ok: false, message: errorText(o.body.error) };
  let response;
  try { response = await getPasskeyAssertion(o.body.options); } catch { return { ok: false, message: "" }; }
  const r = await authApi.login({ challengeId: o.body.challengeId, response });
  if (r.status !== 200) return { ok: false, message: errorText(r.body.error) };
  staffSession.set(r.body);
  return { ok: true };
}

export default function AdminConnectPage() {
  const [params] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    return Object.fromEntries(KEYS.filter((k) => q.has(k)).map((k) => [k, q.get(k)]));
  });
  const [signedIn, setSignedIn] = useState(() => Boolean(staffSession.get()));
  const [signedAt, setSignedAt] = useState(0);
  const [check, setCheck] = useState(null);
  const [access, setAccess] = useState("write");
  const [state, setState] = useState({ busy: false, message: "" });

  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots"; meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
  const load = useCallback(() => mcpApi.check(params).then((r) => {
    if (r.status === 200) { setCheck(r.body); if (!r.body.writeEnabled) setAccess("read"); return; }
    if (r.status === 401) { staffSession.clear(); setSignedIn(false); return; }
    setState({ busy: false, message: say(r.body) });
  }), [params]);
  useEffect(() => { if (signedIn) load(); }, [signedIn, load]);

  async function answer(allow) {
    setState({ busy: true, message: "" });
    if (allow && Date.now() - signedAt > FRESH_MS) {
      const p = await passkeyNow();
      if (!p.ok) { setState({ busy: false, message: p.message }); return; }
      setSignedAt(Date.now());
    }
    const r = allow ? await mcpApi.approve(params, access) : await mcpApi.deny(params);
    if (r.status === 200 && typeof r.body.redirectUrl === "string" && r.body.redirectUrl.startsWith("https://")) {
      window.location.assign(r.body.redirectUrl);
      return;
    }
    if (r.status === 401) { staffSession.clear(); setSignedIn(false); }
    setState({ busy: false, message: say(r.body) });
  }

  const missing = !params.client_id || !params.redirect_uri;
  return (
    <div className="legal-page-shell">
      <main className="adm-main">
        <div className="subm adm adm-connect">
          <h1>ChatGPT との接続</h1>
          {missing ? <p className="subm-alert" role="alert">このページは ChatGPT の接続画面から開きます。ChatGPT で「龍華珈琲」のコネクタを接続してください。</p> : !signedIn ? (<>
            <p className="subm-text">ChatGPT から龍華珈琲の店舗管理に接続しようとしています。CEO のパスキーで確認してください。</p>
            <PasskeySignIn onSignedIn={() => { setSignedAt(Date.now()); setSignedIn(true); }} />
          </>) : !check ? (state.message ? <p className="subm-alert" role="alert">{state.message}</p> : <p className="subm-text">確認中…</p>) : (<>
            <p className="subm-text"><strong>{check.client}</strong>（{check.redirectHost}）が、龍華珈琲の店舗管理への接続を求めています。</p>
            <ul>
              <li>確認：商品・価格・在庫・豆のグラム・売上・注文（顧客の氏名・住所・連絡先は渡しません）</li>
              <li>記録・変更（選んだ場合）：入荷・棚卸し・焙煎・店舗使用・袋詰め・在庫調整・受注後焙煎・販売開始／停止・非公開／再公開・価格変更・発送（発送済み・追跡番号・お客様への発送メール）・注文の通知の確認済み／再送</li>
              <li>発送は CEO の指示の文に注文番号（または商品）と追跡番号があるときだけ行い、曖昧なときは何もせずに確認します</li>
              <li>できないこと：返金・決済・顧客情報（氏名・住所・連絡先）・定期便の契約・コードの変更</li>
              <li>すべての操作は記録され、管理画面の 設定 → ChatGPT との接続 でいつでも接続を終了できます。</li>
            </ul>
            <div className="pb-row" role="radiogroup" aria-label="許可する範囲">
              <button type="button" role="radio" aria-checked={access === "write"} className={`subm-choice${access === "write" ? " active" : ""}`} disabled={!check.writeEnabled} onClick={() => setAccess("write")}>
                確認と記録・変更（日々の店舗管理）
              </button>
              <button type="button" role="radio" aria-checked={access === "read"} className={`subm-choice${access === "read" ? " active" : ""}`} onClick={() => setAccess("read")}>確認のみ</button>
            </div>
            {state.message && <p className="subm-alert" role="alert">{state.message}</p>}
            <button type="button" className="subm-primary" disabled={state.busy} onClick={() => answer(true)}>{state.busy ? "確認中…" : "パスキーで確認して許可する"}</button>
            <button type="button" className="subm-secondary" disabled={state.busy} onClick={() => answer(false)}>許可しない</button>
          </>)}
        </div>
      </main>
    </div>
  );
}
