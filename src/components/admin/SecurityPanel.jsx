import { useCallback, useEffect, useState } from "react";
import McpConnections from "./McpConnections";
import { errorText, staffSession } from "../../lib/subscriptionShippingAdmin";
import { BEAN_ERROR_TEXT, PASSKEY_HOST, authApi, createPasskey, deviceLabel, onPasskeyHost, passkeySupported, getPasskeyAssertion, when } from "../../lib/shopAdmin";

const authError = (code) => BEAN_ERROR_TEXT[code] || errorText(code);
const canceled = (e) => e?.name === "NotAllowedError" || e?.name === "AbortError";

// The passkey button on the sign-in screen (CEO, coffee.ryuge.biz only). The mailed link appears below it only during a recovery.
export function PasskeySignIn({ onSignedIn }) {
  const [state, setState] = useState({ busy: false, message: "" });
  if (!passkeySupported()) return <p className="subm-note">このブラウザはパスキーに対応していません。Safari または Chrome でお開きください。</p>;
  if (!onPasskeyHost()) {
    return <p className="subm-note">パスキー（Touch ID・Face ID）でのログインは <a href={`https://${PASSKEY_HOST}/admin`}>{PASSKEY_HOST}/admin</a> で使えます。</p>;
  }
  async function signIn() {
    setState({ busy: true, message: "" });
    const o = await authApi.loginOptions();
    if (o.status !== 200) { setState({ busy: false, message: authError(o.body.error) }); return; }
    let response;
    try { response = await getPasskeyAssertion(o.body.options); } catch (e) {
      setState({ busy: false, message: canceled(e) ? "" : "パスキーを使えませんでした。もう一度お試しください。" });
      return;
    }
    const r = await authApi.login({ challengeId: o.body.challengeId, response });
    if (r.status === 200) { staffSession.set(r.body); setState({ busy: false, message: "" }); onSignedIn(); return; }
    setState({ busy: false, message: authError(r.body.error) });
  }
  return (
    <section className="subm-card" aria-label="パスキーでログイン">
      <h2>パスキーでログイン（CEO）</h2>
      <p className="subm-text">Mac の Touch ID・iPhone の Face ID でログインします。ログインは最長30日間続き、タブを閉じても保たれます。</p>
      {state.message && <p className="subm-alert" role="alert">{state.message}</p>}
      <button className="subm-primary" type="button" disabled={state.busy} onClick={signIn}>{state.busy ? "確認中…" : "パスキーでログイン"}</button>
    </section>
  );
}

// 認証・設定: the passkeys and the sessions of the signed-in account.
export default function SecurityPanel({ onSignedOut }) {
  const [data, setData] = useState(null);
  const [state, setState] = useState({ busy: false, message: "", ok: "" });
  const load = useCallback(() => authApi.security().then((r) => {
    if (r.status === 200) setData(r.body);
    else if (r.status === 401) onSignedOut(errorText(r.body.error));
    else setState({ busy: false, message: authError(r.body.error), ok: "" });
  }), [onSignedOut]);
  useEffect(() => { load(); }, [load]);
  if (!data) return state.message ? <p className="subm-alert">{state.message}</p> : null;

  async function register() {
    setState({ busy: true, message: "", ok: "" });
    const o = await authApi.registerOptions();
    if (o.status !== 200) { setState({ busy: false, message: authError(o.body.error), ok: "" }); return; }
    let response;
    try { response = await createPasskey(o.body.options); } catch (e) {
      setState({ busy: false, message: canceled(e) ? "" : "この端末ではパスキーを作成できませんでした。", ok: "" });
      return;
    }
    const r = await authApi.register({ challengeId: o.body.challengeId, response, name: deviceLabel() });
    if (r.status === 200) { setState({ busy: false, message: "", ok: "この端末のパスキーを登録しました。次回から「パスキーでログイン」が使えます。" }); load(); return; }
    setState({ busy: false, message: authError(r.body.error), ok: "" });
  }
  async function remove(p) {
    if (!window.confirm(`パスキー「${p.name}」を削除します。このパスキーでのログインはすべて終了します。よろしいですか？`)) return;
    const r = await authApi.deletePasskey(p.id);
    if (r.status !== 200) { setState({ busy: false, message: authError(r.body.error), ok: "" }); return; }
    if (r.body.endedCurrent) { onSignedOut("パスキーを削除したため、ログアウトしました。"); return; }
    setState({ busy: false, message: "", ok: "削除しました。" }); load();
  }
  async function revoke() {
    if (!window.confirm("この端末以外のログインをすべて終了します。よろしいですか？")) return;
    const r = await authApi.revoke("others");
    if (r.status !== 200) { setState({ busy: false, message: authError(r.body.error), ok: "" }); return; }
    setState({ busy: false, message: "", ok: `${r.body.sessionsEnded} 件のログインを終了しました。` }); load();
  }
  return (<>
    <section className="subm-card" aria-label="このログイン">
      <h2>このログイン</h2>
      <p className="subm-text">{data.sessionKind === "passkey" ? "パスキーでログイン中（最長30日・タブを閉じても保持）" : "メールのログインリンクでログイン中（2時間・このタブのみ）"}{data.owner ? "・CEO" : "・スタッフ"}</p>
    </section>
    {data.owner && (
      <section className="subm-card" aria-label="パスキー">
        <h2>パスキー</h2>
        {data.passkeys.length === 0 ? <p className="subm-text">まだパスキーはありません。</p> : (
          <ul className="adm-rows">{data.passkeys.map((p) => (
            <li key={p.id}><span>{p.name}<br /><small>登録 {when(p.createdAt)}・最終使用 {when(p.lastUsedAt)}{p.backedUp ? "・iCloud キーチェーン等で同期" : ""}</small></span>
              <button className="subm-secondary danger" type="button" onClick={() => remove(p)}>削除</button></li>
          ))}</ul>
        )}
        {!onPasskeyHost(data.rpId) ? <p className="subm-note">パスキーの登録は <a href={`https://${data.rpId}/admin?tab=security`}>{data.rpId}</a> で行ってください。</p>
          : data.canRegister ? <button className="subm-primary" type="button" disabled={state.busy} onClick={register}>この端末のパスキーを登録</button>
            : <p className="subm-note">新しいパスキーの登録は、本人確認のため、復旧用のメールログイン（Render で一時的に有効化）でログインしてから15分以内だけ行えます。</p>}
        <p className="subm-note">端末をなくしたときは、復旧手順（docs/admin-login-recovery.md）でメールログインを一時的に有効にしてログインし、ここでそのパスキーを削除してください。</p>
      </section>
    )}
    <section className="subm-card" aria-label="ログイン中の端末">
      <h2>ログイン中の端末</h2>
      <ul className="adm-rows">{data.sessions.map((s) => (
        <li key={s.id}><span>{s.kind === "passkey" ? "パスキー" : "メールリンク"}{s.current ? "（この端末）" : ""}</span><small>開始 {when(s.createdAt)}・期限 {when(s.expiresAt)}</small></li>
      ))}</ul>
      {data.owner && <button className="subm-secondary danger" type="button" disabled={state.busy} onClick={revoke}>ほかの端末をすべてログアウト</button>}
    </section>
    {data.owner && <McpConnections onSignedOut={onSignedOut} />}
    {state.message && <p className="subm-alert" role="alert">{state.message}</p>}
    {state.ok && <p className="subm-ok" role="status">{state.ok}</p>}
  </>);
}
