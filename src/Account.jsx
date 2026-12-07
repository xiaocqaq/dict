import { useEffect, useRef, useState } from "react";
import { Dialog, useApp } from "./shared.jsx";
export default function Account({ onClose, onUser }) {
  const { user, api, notify } = useApp();
  const [mode, setMode] = useState("password");
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(Date.now());
  const formRef = useRef(null);
  const lock = useRef(false);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  useEffect(() => {
    if (!until) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [until]);
  const seconds = Math.max(0, Math.ceil((until - now) / 1000));
  async function submit(event) {
    event.preventDefault();
    if (lock.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const payload = {
      mode,
      phone: String(data.get("phone")).trim(),
      [mode === "password" ? "password" : "code"]: String(
        data.get(mode === "password" ? "password" : "code"),
      ),
    };
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await api("/api/login", payload);
      if (!result.user?.id) throw new Error("登录响应缺少账号，请重试。");
      if (!mounted.current) return;
      onUser(result.user);
      notify("登录成功");
      onClose();
    } catch (e) {
      if (mounted.current) {
        setError(e.message);
        form
          .querySelector(
            mode === "password" ? "#login-password" : "#login-code",
          )
          ?.focus();
      }
    } finally {
      form
        .querySelectorAll("input[type=password],input[name=code]")
        .forEach((input) => {
          input.value = "";
        });
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function sendCode() {
    const phone = formRef.current.elements.phone;
    if (!phone.reportValidity() || sending || seconds) return;
    setSending(true);
    setError("");
    try {
      await api("/api/sms", { phone: phone.value.trim() });
      if (mounted.current) {
        setUntil(Date.now() + 60000);
        setNow(Date.now());
        notify("验证码已发送，请查看短信。");
      }
    } catch (e) {
      if (mounted.current) setError(e.message);
    } finally {
      if (mounted.current) setSending(false);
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
      title={user ? user.nickname || "我的账号" : "登录原账号"}
      onClose={() => {
        if (!lock.current && !sending) onClose();
      }}
    >
      {user ? (
        <div className="account-details">
          <p>
            {user.userPhone ? `手机号 · ${user.userPhone}` : "已登录原应用账号"}
          </p>
          <span className="tag">{user.membershipStatus || "原账号"}</span>
          <p className="muted">
            词书和会员权限由原服务判断。每日任务保存在服务器，独立生词收藏保存在此浏览器。
          </p>
          <button type="button" onClick={logout} disabled={busy}>
            {busy ? "正在退出…" : "退出登录"}
          </button>
        </div>
      ) : (
        <>
          <div className="segmented" aria-label="登录方式">
            {[
              ["password", "密码登录"],
              ["code", "验证码登录"],
            ].map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={mode === value}
                className={mode === value ? "selected" : ""}
                disabled={busy}
                onClick={() => {
                  setMode(value);
                  setError("");
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <form id="login-form" ref={formRef} onSubmit={submit}>
            <label htmlFor="login-phone">手机号</label>
            <input
              id="login-phone"
              name="phone"
              type="tel"
              inputMode="tel"
              autoComplete="username"
              pattern="1[0-9]{10}"
              maxLength={11}
              required
              placeholder="例如 13800000000…"
              spellCheck={false}
            />
            {mode === "password" ? (
              <>
                <label htmlFor="login-password">密码</label>
                <input
                  id="login-password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  maxLength={128}
                  required
                />
              </>
            ) : (
              <>
                <label htmlFor="login-code">验证码</label>
                <div className="code-row">
                  <input
                    id="login-code"
                    name="code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{4,8}"
                    maxLength={8}
                    required
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    id="send-code"
                    onClick={sendCode}
                    disabled={busy || sending || seconds > 0}
                  >
                    {sending
                      ? "正在发送…"
                      : seconds
                        ? `${seconds} 秒后重发`
                        : "获取验证码"}
                  </button>
                </div>
              </>
            )}
            <p className="inline-error" id="login-error" role="alert">
              {error}
            </p>
            <button
              id="login-submit"
              className="primary"
              type="submit"
              disabled={busy}
            >
              {busy ? "正在登录…" : "登录"}
            </button>
          </form>
          <p className="muted account-help">
            使用词根单词原账号，密码与验证码不会保存到浏览器。
          </p>
        </>
      )}
      {user && error && <p role="alert">{error}</p>}
    </Dialog>
  );
}
