import { createContext, useContext, useEffect, useRef, useState } from "react";
import Icon from "./Icon.jsx";
import { text } from "./api.js";
import { playWordVoice } from "./voice.js";
export { text, field, rows, hasMore } from "./api.js";
export const AppContext = createContext(null);
export function useApp() {
  return useContext(AppContext);
}
export function Pronunciation({ word, uk, us, soundmark, fallback }) {
  let british = text(uk);
  let american = text(us);
  const combined = text(soundmark);
  if ((!british || !american) && combined) {
    const labeled = combined.match(/^英\s*([\s\S]+?)[\s·]*美\s*(.+)$/);
    const pair = combined.match(/(?:英\s*)?([^·]+?)\s*·\s*(?:美\s*)?(.+)/);
    const split = labeled || pair;
    british ||= split?.[1].trim();
    american ||= split?.[2].trim();
  }
  british ||= text(fallback?.uk);
  american ||= text(fallback?.us);
  return (
    <p className="phonetics pronunciation-pair">
      {british ? <span className="pronunciation-item">英 {british}<VoiceButton word={word} type={2} className="inline-voice-button" /></span> : null}
      {american ? <span className="pronunciation-item">美 {american}<VoiceButton word={word} type={1} className="inline-voice-button" /></span> : !british && combined ? combined : null}
      {!british && !american && (
        <>
          <VoiceButton word={word} type={2} className="inline-voice-button" />
          <VoiceButton word={word} type={1} className="inline-voice-button" />
        </>
      )}
    </p>
  );
}
export function Empty({ title, children, action }) {
  return (
    <div className="empty-state">
      <span aria-hidden="true" className="empty-icon">
        <Icon name="books" />
      </span>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}
export function Loading({ children = "正在加载…" }) {
  return (
    <p className="loading" role="status">
      {children}
    </p>
  );
}
export function ErrorState({ error, retry }) {
  return (
    <div className="error-state" role="status">
      <p>{error?.message || String(error || "加载失败，请重试。")}</p>
      {retry && (
        <button type="button" onClick={retry}>
          重试此项
        </button>
      )}
    </div>
  );
}
export function Pager({ page, hasNext, onPage }) {
  if (page === 1 && !hasNext) return null;
  return (
    <nav className="pagination" aria-label="分页">
      <button
        type="button"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
      >
        上一页
      </button>
      <span>第 {page} 页</span>
      <button
        type="button"
        disabled={!hasNext}
        onClick={() => onPage(page + 1)}
      >
        下一页
      </button>
    </nav>
  );
}
export function SaveButton({ item }) {
  const { saved, toggleSaved, ready } = useApp();
  const selected = saved.some((entry) => entry.word === item.word);
  return (
    <button
      type="button"
      className="save-button"
      aria-label={`${selected ? "取消收藏" : "收藏"} ${item.word}`}
      aria-pressed={selected}
      disabled={!ready || !item.word}
      onClick={() => toggleSaved(item)}
    >
      <Icon name="saved" />
    </button>
  );
}
export function WordCard({ item }) {
  const { openWord } = useApp();
  return (
    <article className="word-card">
      <div className="word-main">
        <button
          type="button"
          className="word-link"
          onClick={() => openWord(item)}
          translate="no"
        >
          {item.word}
        </button>
        <p className="phonetics">
          {[item.uk && `英 ${item.uk}`, item.us && `美 ${item.us}`]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <p className="word-meaning">
          {item.trs || item.full_meaning || "查看完整释义"}
        </p>
      </div>
      <SaveButton item={item} />
    </article>
  );
}
export function useAutomaticVoice(word) {
  const { call } = useApp();
  useEffect(() => {
    if (!word) return;
    const playback = new AbortController();
    // Autoplay denial or a missing recording must not interrupt learning.
    void playWordVoice(call, word, 1, playback.signal, true).catch(() => {});
    return () => playback.abort();
  }, [call, word]);
}
export function VoiceButton({ word, type = 1, children, className }) {
  const { call, notify } = useApp();
  const [busy, setBusy] = useState(false);
  const playback = useRef(null);
  useEffect(() => () => playback.current?.abort(), [word, type]);
  return (
    <button
      type="button"
      className={children ? undefined : `voice-icon-button${className ? ` ${className}` : ""}`}
      aria-label={children ? undefined : `${type === 2 ? "英音" : "美音"}发音 ${word}`}
      title={children ? undefined : `${type === 2 ? "英音" : "美音"}发音`}
      aria-busy={busy}
      disabled={busy}
      onClick={async () => {
        playback.current?.abort();
        const current = new AbortController();
        playback.current = current;
        setBusy(true);
        try {
          await playWordVoice(call, word, type, current.signal);
        } catch (e) {
          if (!current.signal.aborted) notify(e.message);
        } finally {
          if (playback.current === current) setBusy(false);
        }
      }}
    >
      {children || <Icon name="speaker" />}
    </button>
  );
}
export function Dialog({ title, onClose, children, wide = false, titleHidden = false, singleLineTitle = false, className = "" }) {
  const ref = useRef(null);
  const headingRef = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    const root = document.documentElement;
    if (!document.querySelector(".dialog[open]")) {
      root.style.setProperty("--dialog-scroll-top", `${-window.scrollY}px`);
    }
    dialog.showModal();
    return () => {
      dialog.close();
      if (document.querySelector(".dialog[open]")) return;
      const scrollY = -parseFloat(root.style.getPropertyValue("--dialog-scroll-top"));
      root.style.removeProperty("--dialog-scroll-top");
      window.scrollTo(0, scrollY);
    };
  }, []);
  useEffect(() => {
    if (titleHidden || singleLineTitle) headingRef.current?.focus({ preventScroll: true });
  }, [titleHidden, singleLineTitle, title]);
  return (
    <dialog
      ref={ref}
      className={`dialog${wide ? " dialog-wide" : ""}${className ? ` ${className}` : ""}`}
      onCancel={(event) => {
        event.preventDefault();
        onClose(event);
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      aria-labelledby="dialog-title"
    >
      <header className={`dialog-header${titleHidden ? " dialog-header-floating" : ""}`}>
        <h2
          id="dialog-title"
          className={titleHidden ? "sr-only" : singleLineTitle ? "dialog-title-single-line" : undefined}
          ref={headingRef}
          tabIndex={titleHidden || singleLineTitle ? -1 : undefined}
          title={singleLineTitle ? title : undefined}
        >{title}</h2>
        <button type="button" aria-label="关闭弹窗" onClick={onClose}>
          ×
        </button>
      </header>
      <div className="dialog-body">{children}</div>
    </dialog>
  );
}
