import { useEffect, useRef, useState } from "react";
import { Dialog, useApp } from "./shared.jsx";
export default function Account({ onClose, onUser }) {
  const { user, api, notify } = useApp();
  const [registering, setRegistering] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [users, setUsers] = useState([]);
  const [registrationOpen, setRegistrationOpen] = useState(null);
  const [adminBusy, setAdminBusy] = useState(false);
  const lock = useRef(false);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  useEffect(() => {
    if (user?.role !== "admin") return;
    let active = true;
    setAdminBusy(true);
    Promise.all([api("/api/admin/users"), api("/api/admin/settings")])
      .then(([userResult, settings]) => {
        if (!active) return;
        setUsers(Array.isArray(userResult.users) ? userResult.users : []);
        setRegistrationOpen(settings.registrationOpen === true);
      })
      .catch((e) => { if (active) setError(e.message); })
      .finally(() => { if (active) setAdminBusy(false); });
    return () => { active = false; };
  }, [user?.id, user?.role, api]);
  async function submit(event) {
    event.preventDefault();
    if (lock.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const identity = String(data.get("username")).trim();
    const payload = {
      username: identity,
      password: String(data.get("password")),
    };
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await api(registering ? "/api/register" : "/api/login", payload);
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
  async function setUserDisabled(account, disabled) {
    if (lock.current) return;
    lock.current = true;
    setAdminBusy(true); setError("");
    try {
      const result = await api(`/api/admin/users/${encodeURIComponent(account.id)}`, { disabled }, undefined, "PATCH");
      if (mounted.current) setUsers((current) => current.map((item) => item.id === account.id ? { ...item, ...result.user } : item));
    } catch (e) { if (mounted.current) setError(e.message); }
    finally { lock.current = false; if (mounted.current) setAdminBusy(false); }
  }
  async function toggleRegistration() {
    if (lock.current || registrationOpen === null) return;
    lock.current = true;
    setAdminBusy(true); setError("");
    try {
      const result = await api("/api/admin/settings", { registrationOpen: !registrationOpen }, undefined, "PUT");
      if (mounted.current) setRegistrationOpen(result.registrationOpen === true);
    } catch (e) { if (mounted.current) setError(e.message); }
    finally { lock.current = false; if (mounted.current) setAdminBusy(false); }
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
          <p>{user.username ? `用户名 · ${user.username}` : "账号已登录"}</p>
          <p className="muted">
            学习进度保存在账号中，生词收藏保存在此浏览器。
          </p>
          <button type="button" onClick={logout} disabled={busy}>
            {busy ? "正在退出…" : "退出登录"}
          </button>
          {user.role === "admin" && <section className="admin-panel" aria-label="管理员用户管理">
            <h3>用户管理</h3>
            {registrationOpen !== null && <label className="admin-setting"><input type="checkbox" checked={registrationOpen} onChange={toggleRegistration} disabled={adminBusy} />允许新用户注册</label>}
            {adminBusy && <p role="status">正在更新管理信息…</p>}
            <ul className="admin-users">{users.map((account) => <li key={account.id}>
              <span><strong>{account.username || `旧账号 · ${account.id.slice(0, 8)}`}</strong><small>{account.role === "admin" ? "管理员" : account.disabled ? "已停用" : "正常"}</small></span>
              {account.role !== "admin" && <button type="button" disabled={adminBusy} onClick={() => setUserDisabled(account, !account.disabled)}>{account.disabled ? "启用" : "停用"}</button>}
            </li>)}</ul>
          </section>}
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
            <label htmlFor="login-username">用户名</label>
            <input
              id="login-username"
              name="username"
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              pattern={registering ? "[A-Za-z0-9_]{3,32}" : undefined}
              minLength={registering ? 3 : undefined}
              maxLength={registering ? 32 : 128}
              required
              placeholder={registering ? "3–32位字母、数字或下划线" : "输入用户名；旧账号也可输入手机号"}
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
          <p className="muted account-help">新账号使用用户名和密码；旧手机号账号仍可用手机号登录。</p>
        </>
      )}
      {user && error && <p role="alert">{error}</p>}
    </Dialog>
  );
}
