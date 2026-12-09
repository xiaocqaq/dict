import { useEffect, useRef, useState } from "react";
import { Dialog, useApp } from "./shared.jsx";
export default function Account({ onClose, onUser }) {
  const { user, api, notify } = useApp();
  const [registering, setRegistering] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  async function submit(event) {
    event.preventDefault();
    if (lock.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const payload = {
      phone: String(data.get("phone")).trim(),
      password: String(data.get("password")),
    };
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await api(registering ? "/api/register" : "/api/login", registering ? payload : { mode: "password", ...payload });
      if (!result.user?.id) throw new Error("登录响应缺少账号，请重试。");
      if (!mounted.current) return;
      onUser(result.user);
      notify(registering ? "注册成功" : "登录成功");
      onClose();
    } catch (e) {
      if (mounted.current) {
        setError(e.message);
        form
          .querySelector(
            "#login-password",
          )
          ?.focus();
      }
    } finally {
      form
        .querySelectorAll("input[type=password]")
        .forEach((input) => {
          input.value = "";
        });
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function logout() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await api("/api/logout", {});
      if (mounted.current) {
        onUser(null);
        notify("已退出登录");
        onClose();
      }
    } catch (e) {
      if (mounted.current) setError(e.message);
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <Dialog
      title={user ? user.nickname || "我的账号" : registering ? "注册账号" : "登录账号"}
      onClose={() => {
        if (!lock.current) onClose();
      }}
    >
      {user ? (
        <div className="account-details">
          <p>
            {user.userPhone ? `手机号 · ${user.userPhone}` : "账号已登录"}
          </p>
          <p className="muted">
            学习进度保存在账号中，生词收藏保存在此浏览器。
          </p>
          <button type="button" onClick={logout} disabled={busy}>
            {busy ? "正在退出…" : "退出登录"}
          </button>
        </div>
      ) : (
        <>
          <div className="segmented" aria-label="账号操作">
            {[false, true].map((value) => (
              <button key={String(value)} type="button" aria-pressed={registering === value} className={registering === value ? "selected" : ""} disabled={busy} onClick={() => { setRegistering(value); setError(""); }}>
                {value ? "注册" : "登录"}
              </button>
            ))}
          </div>
          <form id="login-form" onSubmit={submit}>
            <label htmlFor="login-phone">手机号</label>
            <input
              id="login-phone"
              name="phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              pattern="1[0-9]{10}"
              maxLength={11}
              required
              placeholder="例如 13800000000…"
              spellCheck={false}
            />
            <label htmlFor="login-password">密码</label>
            <input id="login-password" name="password" type="password" autoComplete={registering ? "new-password" : "current-password"} minLength={registering ? 8 : undefined} maxLength={128} required />
            <p className="inline-error" id="login-error" role="alert">
              {error}
            </p>
            <button
              id="login-submit"
              className="primary"
              type="submit"
              disabled={busy}
            >
              {busy ? "正在提交…" : registering ? "创建账号" : "登录"}
            </button>
          </form>
          <p className="muted account-help">手机号和密码用于登录此账号。</p>
        </>
      )}
      {user && error && <p role="alert">{error}</p>}
    </Dialog>
  );
}
