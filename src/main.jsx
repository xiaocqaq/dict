import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { request, text } from "./api.js";
import { AppContext, Dialog, Empty, Loading } from "./shared.jsx";
import Account from "./Account.jsx";
import Search from "./Search.jsx";
import Books from "./Books.jsx";
import Daily from "./Daily.jsx";
import WordContent from "./WordContent.jsx";
import RootContent from "./RootContent.jsx";
import Icon from "./Icon.jsx";
import { Saved, Review } from "./Collection.jsx";
import { primeVoice } from "./voice.js";
import "./styles.css";
const views = {
  daily: "每日学习",
  search: "探索单词",
  books: "词书目录",
  saved: "我的收藏",
  review: "翻卡复习",
};
const THEME_KEY = "rootwords:theme:v1";
const THEMES = [
  ["light", "亮色", "sun"],
  ["dark", "暗色", "moon"],
  ["system", "跟随系统", "display"],
];
function savedTheme() {
  try {
    const theme = localStorage.getItem(THEME_KEY);
    return THEMES.some(([value]) => value === theme) ? theme : "system";
  } catch {
    return "system";
  }
}
function currentView() {
  const view = location.hash.slice(1).split("?")[0];
  return Object.hasOwn(views, view) ? view : "daily";
}
function App() {
  useEffect(() => {
    document.addEventListener("click", primeVoice, true);
    document.addEventListener("keydown", primeVoice, true);
    return () => {
      document.removeEventListener("click", primeVoice, true);
      document.removeEventListener("keydown", primeVoice, true);
    };
  }, []);
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);
  const [sessionError, setSessionError] = useState("");
  const [view, setView] = useState(currentView);
  const [notice, setNotice] = useState("");
  const [account, setAccount] = useState(false);
  const [canReturnToTask, setCanReturnToTask] = useState(false);
  const dailyBack = useRef(null);
  const setDailyBack = useCallback((callback) => {
    dailyBack.current = callback;
    setCanReturnToTask(!!callback);
  }, []);
  const [theme, setTheme] = useState(savedTheme);
  const generation = useRef(0);
  const identity = useRef(null);
  const timer = useRef(null);
  const notify = useCallback((message) => {
    setNotice(message);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setNotice(""), 5000);
  }, []);
  const onUser = useCallback((next) => {
    generation.current++;
    identity.current = next;
    setUser(next);
    setSessionError("");
    setReady(true);
  }, []);
  const api = useCallback(
    async (path, body, timeout, method) => {
      const gen = generation.current;
      try {
        const result = await request(path, body, timeout, method);
        if (gen !== generation.current) {
          const e = new Error("账号状态已改变，请重新操作");
          e.status = 409;
          throw e;
        }
        return result;
      } catch (error) {
        if (error.login && gen === generation.current) {
          if (identity.current) {
            generation.current++;
            identity.current = null;
            setUser(null);
          }
          setAccount(true);
          notify("请登录账号后继续。");
        }
        throw error;
      }
    },
    [notify],
  );
  const call = useCallback(
    async (name, params = {}) =>
      (await api("/api/call", { name, params })).data,
    [api],
  );
  const loadSession = useCallback(async () => {
    const gen = generation.current;
    setSessionError("");
    try {
      const result = await api("/api/session");
      if (gen === generation.current) onUser(result.user || null);
    } catch (error) {
      if (gen === generation.current) setSessionError(error.message);
    }
  }, [api, onUser]);
  useEffect(() => {
    loadSession();
    return () => clearTimeout(timer.current);
  }, [loadSession]);
  const go = useCallback((next) => {
    if (Object.hasOwn(views, next) && currentView() !== next)
      location.hash = next;
    setView(next);
  }, []);
  useEffect(() => {
    const update = () => {
      setView(currentView());
      window.scrollTo({ top: 0, behavior: "instant" });
    };
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  useEffect(() => {
    document.title = `${views[view]} · 词根单词`;
  }, [view]);
  useEffect(() => {
    const root = document.documentElement;
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      root.dataset.theme = theme;
      root.dataset.colorScheme = theme === "system" ? (system.matches ? "dark" : "light") : theme;
    };
    apply();
    if (theme !== "system") return;
    system.addEventListener("change", apply);
    return () => system.removeEventListener("change", apply);
  }, [theme]);
  const chooseTheme = (next) => {
    setTheme(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      notify("主题设置未能保存在此浏览器中。");
    }
  };
  return (
    <>
      <a
        href="#main"
        className="skip-link"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("main")?.focus();
        }}
      >
        跳到主要内容
      </a>
      <aside className="sidebar">
        <a href="#daily" className="brand">
          <span className="brand-mark" aria-hidden="true">
            词
          </span>
          <span>
            词根单词<small>ROOTS & WORDS</small>
          </span>
        </a>
        <span className="nav-caption">学习空间</span>
        <nav className="navigation" aria-label="主导航">
          {Object.entries(views).map(([key, label]) => (
            <a
              key={key}
              href={`#${key}`}
              data-view={key}
              className={`nav-item ${view === key ? "active" : ""}`}
              aria-current={view === key ? "page" : undefined}
            >
              <Icon name={key} />
              {label}
            </a>
          ))}
        </nav>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <span className="topbar-label">
            <span className="topbar-home">词根单词</span><span className="topbar-divider" aria-hidden="true">/</span>
            {view === "daily" && canReturnToTask ? (
              <button type="button" className="breadcrumb-back" onClick={() => dailyBack.current?.()} aria-label="返回每日学习任务">每日学习</button>
            ) : <b>{views[view]}</b>}
          </span>
          <div className="topbar-actions">
          <div className="theme-control" role="group" aria-label="外观主题">
            {THEMES.map(([value, label, icon]) => (
              <button key={value} type="button" className="theme-option" aria-label={label} title={label} aria-pressed={theme === value} onClick={() => chooseTheme(value)}>
                <Icon name={icon} />
              </button>
            ))}
          </div>
          <button
            id="account-button"
            type="button"
            className="account-button"
            onClick={() => setAccount(true)}
          >
            <span className="avatar" aria-hidden="true">
              {user?.nickname?.slice(0, 1) || <Icon name="account" />}
            </span>
            <span id="account-label">
              {user ? user.nickname || "我的账号" : "登录账号"}
            </span>
          </button>
          </div>
        </header>
        <main id="main" tabIndex={-1}>
          {sessionError ? (
            <Empty
              title="账号状态读取失败"
              action={
                <button type="button" className="primary" onClick={loadSession}>
                  重新连接
                </button>
              }
            >
              {sessionError}
            </Empty>
          ) : !ready ? (
            <Loading>正在确认账号…</Loading>
          ) : (
            <Workspace
              key={`${user?.id ?? "guest"}:${generation.current}`}
              {...{ user, ready, api, call, notify, go, view, setDailyBack }}
              openAccount={() => setAccount(true)}
            />
          )}
        </main>
      </div>
      {account && (
        <AppContext.Provider value={{ user, api, notify }}>
          <Account onClose={() => setAccount(false)} onUser={onUser} />
        </AppContext.Provider>
      )}
      {notice && (
        <div id="toast" className="toast" role="status" aria-live="polite">
          {notice}
        </div>
      )}
    </>
  );
}
function Workspace({ user, ready, api, call, notify, go, view, openAccount, setDailyBack }) {
  const savedKey = `rootwords:web:v1:${user?.id ? "user:" + user.id : "guest"}`;
  const activeKey = user?.id ? `rootwords:daily:v1:user:${user.id}` : "";
  const [saved, setSaved] = useState(() => {
    try {
      const data = JSON.parse(localStorage.getItem(savedKey) || "[]");
      return Array.isArray(data)
        ? data
            .filter(
              (v) =>
                v && typeof v.word === "string" && typeof v.trs === "string",
            )
            .slice(0, 5000)
        : [];
    } catch {
      return [];
    }
  });
  const [activeBook, setActiveBook] = useState(null);
  const [bookContext, setBookContext] = useState(null);
  const [detail, setDetail] = useState(null);
  const selectedBook = useRef(false);
  useEffect(() => {
    let current = true;
    const id = text(user?.lastBookId);
    if (!id) {
      setActiveBook(null);
      setBookContext(null);
      try { localStorage.removeItem(activeKey); } catch {}
      return () => { current = false; };
    }
    const fallback = { id, name: text(user.lastBookName) || id };
    setActiveBook(fallback);
    api("/api/local-books")
      .then((result) => {
        if (!current || selectedBook.current) return;
        const books = Array.isArray(result.books) ? result.books : [];
        const match = books.find((book) => text(book.id) === id);
        const book = { ...fallback, name: text(user.lastBookName) || text(match?.name) || id };
        setActiveBook(book);
        setBookContext(book);
        try { localStorage.setItem(activeKey, JSON.stringify(book)); } catch {}
      })
      .catch(() => { if (current && !selectedBook.current) setBookContext(fallback); });
    return () => { current = false; };
  }, [activeKey, api, user?.id, user?.lastBookId, user?.lastBookName]);
  useEffect(() => {
    const read = () => {
      try {
        const value = JSON.parse(localStorage.getItem(savedKey) || "[]");
        setSaved(Array.isArray(value) ? value.filter((v) => v && typeof v.word === "string" && typeof v.trs === "string").slice(0, 5000) : []);
      } catch {
        setSaved([]);
        notify("无法读取本机收藏，请检查浏览器存储。");
      }
    };
    read();
    const update = (event) => {
      if (event.key !== savedKey) return;
      read();
    };
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, [savedKey, notify]);
  const updateSaved = useCallback(
    (next) => {
      try {
        localStorage.setItem(savedKey, JSON.stringify(next));
        setSaved(next);
        return true;
      } catch {
        notify("保存失败：浏览器存储不可用或已满。");
        return false;
      }
    },
    [savedKey, notify],
  );
  const toggleSaved = useCallback(
    (item) => {
      const word = text(item.word);
      if (!word) return;
      const exists = saved.some((v) => v.word === word);
      const next = exists
        ? saved.filter((v) => v.word !== word)
        : [
            {
              word,
              trs: text(item.trs || item.full_meaning || item.fullMeaning),
              uk: text(item.uk),
              us: text(item.us),
              savedAt: Date.now(),
              reviews: 0,
            },
            ...saved,
          ].slice(0, 5000);
      if (updateSaved(next))
        notify(exists ? "已移除本机收藏" : "已收藏到此浏览器");
    },
    [saved, updateSaved, notify],
  );
  const activateBook = useCallback(
    (item) => {
      if (!user) {
        openAccount();
        return;
      }
      const id = text(item.id || item.book_id || item.bookId);
      if (!id) {
        notify("词书缺少编号，请重新载入。");
        return;
      }
      const book = { id, name: text(item.name) || "我的词书" };
      selectedBook.current = true;
      try {
        localStorage.setItem(activeKey, JSON.stringify(book));
      } catch {
        notify("无法保存上次词书，下次请重新选择。");
      }
      setActiveBook(book);
      setBookContext(book);
      setDetail(null);
      go("daily");
    },
    [user, openAccount, notify, activeKey, go],
  );
  const openWord = useCallback((item) => setDetail({ kind: "word", item }), []);
  const openRoot = useCallback(
    (item, kind = "root") => setDetail({ kind, item }),
    [],
  );
  const value = {
    user,
    ready,
    api,
    call,
    notify,
    go,
    openAccount,
    setDailyBack,
    saved,
    toggleSaved,
    updateSaved,
    activeBook,
    activateBook,
    bookContext,
    setBookContext,
    openWord,
    openRoot,
  };
  return (
    <AppContext.Provider value={value}>
      <div hidden={view !== "search"}>
        <Search />
      </div>
      <div hidden={view !== "books"}>
        <Books active={view === "books"} />
      </div>
      <div hidden={view !== "saved"}>
        <Saved />
      </div>
      <div hidden={view !== "review"}>
        <Review active={view === "review"} />
      </div>
      <div hidden={view !== "daily"}>
        <Daily key={activeBook?.id || "none"} active={view === "daily"} />
      </div>
      {detail && (
        <Dialog
          wide
          className={detail.kind === "word" ? "dialog-word" : undefined}
          titleHidden={detail.kind === "word"}
          singleLineTitle={detail.kind === "root"}
          title={
            text(
              detail.item.word ||
                detail.item.derived_word_root ||
                detail.item.derivedWordRoot ||
                detail.item.key ||
                detail.item.pie,
            ) || "词条详情"
          }
          onClose={() => setDetail(null)}
        >
          {detail.kind === "word" ? (
            <div className="is-studying">
              <WordContent
                key={detail.item.word}
                word={detail.item}
                bookId={detail.item.book_id || bookContext?.id || ""}
                studyMode
              />
            </div>
          ) : (
            <RootContent
              key={JSON.stringify(detail)}
              item={detail.item}
              kind={detail.kind}
              bookId={bookContext?.id || ""}
            />
          )}
        </Dialog>
      )}
    </AppContext.Provider>
  );
}
createRoot(document.getElementById("root")).render(<App />);
