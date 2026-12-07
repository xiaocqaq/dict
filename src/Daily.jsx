import { useCallback, useEffect, useRef, useState } from "react";
import WordContent from "./WordContent.jsx";
import {
  Empty,
  ErrorState,
  Loading,
  VoiceButton,
  field,
  text,
  useApp,
} from "./shared.jsx";

const SYNC_INTERVAL = 300000;
const REQUEST_TIMEOUT = 90000;
const MODES = [
  {
    id: "new",
    label: "学习新词",
    count: "newRemaining",
    caption: "从今天的计划开始",
  },
  {
    id: "review",
    label: "到期复习",
    count: "reviewDue",
    caption: "温习，记得更牢",
  },
  {
    id: "summary",
    label: "巩固错题",
    count: "summaryCount",
    caption: "再练一次不熟的词",
  },
];
const STAGES = {
  STUDY: "new",
  EBBINGHAUS_REVIEW: "review",
  SUMMARY: "summary",
};
const TYPES = {
  RECOLLECT: "回想词义",
  SPELL: "拼写单词",
  SELECT_CHINESE: "选择释义",
  SELECT_WORD: "选择单词",
  VOICE: "听音选词",
};
const INITIAL = {
  daily: null,
  busy: false,
  conflict: false,
  focus: false,
  turn: 0,
  mode: "new",
  error: null,
  status: "等待加载",
};

function syncLabel(result) {
  const state = result.sync?.state;
  if (state === 'conflict') return '手机/云端和网页都有更新，请选择一份进度；两份已保留。';
  if (state === 'auth_required') return '后台同步已暂停，请重新登录；服务器上的学习进度已保留。';
  if (state === 'permission_required') return result.sync.message || '原服务未授权同步，请检查账号权限；学习进度已保留。';
  if (state === 'error') return `后台同步失败，服务器进度已保留并会重试${result.sync.message ? `：${result.sync.message}` : ''}`;
  if (state === 'syncing') return '已保存服务器进度 · 后台正在同步手机/云端…';
  if (result.dirty) return result.backgroundSync ? '已保存服务器进度 · 后台将在五分钟内同步' : '已保存网页进度 · 待上传手机/云端';
  if (!result.lastAck) return "网页进度已读取 · 云端尚无确认记录";
  const raw = Number(result.lastAck);
  const date = new Date(
    Number.isFinite(raw) ? (raw < 1e12 ? raw * 1000 : raw) : result.lastAck,
  );
  return `云端已确认${Number.isFinite(date.getTime()) ? ` · ${date.toLocaleString("zh-CN")}` : ""}`;
}

function validate(result) {
  if (
    !result?.learning ||
    typeof result.learning !== "object" ||
    !Number.isSafeInteger(result.revision)
  ) {
    throw new Error("学习响应不完整，请重新读取进度。");
  }
  return result;
}

function useDaily(bookId, enabled) {
  const { api } = useApp();
  const apiRef = useRef(api);
  apiRef.current = api;
  const [view, setView] = useState(INITIAL);
  const store = useRef({
    value: INITIAL,
    mounted: false,
    generation: 0,
    locked: false,
  });
  const patch = useCallback((changes) => {
    store.current.value = { ...store.current.value, ...changes };
    setView(store.current.value);
  }, []);
  const apply = useCallback(
    (result, action, params) => {
      validate(result);
      const previous = store.current.value;
      const stage = result.learning.current?.stage;
      const sameQuestion = params.passive && previous.daily?.learning?.current?.wordId === result.learning.current?.wordId && previous.daily?.learning?.current?.type === result.learning.current?.type && previous.daily?.learning?.date === result.learning.date;
      patch({
        daily: result,
        conflict: result.sync?.state === 'conflict',
        error: null,
        status: syncLabel(result),
        mode:
          STAGES[stage] ||
          (["new", "review", "summary"].includes(stage)
            ? stage
            : params.mode || previous.mode),
        focus: ["next", "answer"].includes(action)
          ? !!result.learning.current
          : previous.focus,
        turn:
          previous.turn +
          (!sameQuestion && ["state", "next", "answer"].includes(action) ? 1 : 0),
      });
    },
    [patch],
  );
  const action = useLearningAction({
    bookId,
    enabled,
    store,
    patch,
    apply,
    apiRef,
  });
  useDailyLifecycle({ enabled, store, patch, action });
  return { view, action, focus: (value) => patch({ focus: value }) };
}

function useLearningAction({ bookId, enabled, store, patch, apply, apiRef }) {
  return useCallback(
    async (name, params = {}) => {
      const current = store.current;
      if (!enabled || !current.mounted || current.locked) return false;
      if (
        current.value.conflict &&
        (name !== "sync" || !["local", "cloud"].includes(params.resolve))
      )
        return false;
      if (name !== "state" && !current.value.daily) return false;
      current.locked = true;
      const generation = current.generation;
      const isCurrent = () =>
        store.current.mounted && store.current.generation === generation;
      const request = (body) =>
        apiRef.current(
          "./api/learning",
          { book_id: bookId, ...body },
          REQUEST_TIMEOUT,
        );
      patch({
        busy: true,
        error: null,
        status:
          name === "sync"
            ? "正在与手机/云端同步…"
            : name === "answer"
              ? "正在保存回答…"
              : "正在载入学习进度…",
      });
      try {
        const result = await request({
          action: name,
          revision: current.value.daily?.revision,
          ...(name === "sync" ? { resolve: "" } : {}),
          ...params,
        });
        if (!isCurrent()) return false;
        apply(result, name, params);
        return true;
      } catch (error) {
        if (!isCurrent()) return false;
        if (name === "sync" && error.conflict) {
          patch({
            conflict: true,
            status: `手机/云端和网页进度都有更新，请手动选择。另一份会保留备份。${error.message ? ` ${error.message}` : ""}`,
          });
        } else if (error.status === 409) {
          patch({ status: "进度已被其他页面更新，正在重新读取…" });
          try {
            const result = await request({ action: "state" });
            if (!isCurrent()) return false;
            apply(result, "state", {});
            patch({
              status: result.sync?.state === "conflict"
                ? syncLabel(result)
                : "进度已重新读取，请确认当前任务后再操作。",
            });
          } catch (refreshError) {
            if (isCurrent())
              patch({
                error: refreshError,
                status: `进度已更新，但刷新失败：${refreshError.message}`,
              });
          }
        } else {
          patch({
            error,
            status: `${name === "sync" ? "同步失败，网页进度已保留，可继续学习" : "操作未完成"}：${error.message}`,
          });
        }
        return false;
      } finally {
        if (isCurrent()) {
          current.locked = false;
          patch({ busy: false });
        }
      }
    },
    [apply, bookId, enabled, patch, store, apiRef],
  );
}

function useDailyLifecycle({ enabled, store, patch, action }) {
  const refresh = useCallback(() => {
    if (enabled && navigator.onLine !== false && document.visibilityState !== "hidden" && !store.current.value.conflict) return action("state", {passive: true});
    return false;
  }, [action, enabled, store]);
  const autoSync = useCallback(() => {
    if (
      store.current.value.daily &&
      !store.current.value.conflict &&
      !['auth_required', 'permission_required'].includes(store.current.value.daily?.sync?.state) &&
      navigator.onLine !== false &&
      document.visibilityState !== "hidden"
    )
      return action("sync");
    return false;
  }, [action, store]);
  useEffect(() => {
    const current = store.current;
    current.mounted = true;
    current.generation++;
    current.locked = false;
    patch(INITIAL);
    const generation = current.generation;
    if (enabled)
      void Promise.resolve()
        .then(() => {
          if (!current.mounted || current.generation !== generation)
            return false;
          return action("state");
        })
        .then((loaded) => {
          if (loaded && current.mounted && current.generation === generation)
            void autoSync();
        });
    const timer = enabled ? window.setInterval(() => {
      if (store.current.value.daily?.backgroundSync) void refresh();
      else void autoSync();
    }, SYNC_INTERVAL) : null;
    const statusTimer = enabled ? window.setInterval(() => {
      if (store.current.value.daily?.backgroundSync) void refresh();
    }, 30000) : null;
    const onVisible = () => {
      if (document.visibilityState === "visible") void autoSync();
    };
    window.addEventListener("online", autoSync);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      current.mounted = false;
      current.generation++;
      window.clearInterval(timer);
      window.clearInterval(statusTimer);
      window.removeEventListener("online", autoSync);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [action, autoSync, enabled, patch, refresh, store]);
}

function Plan({ dailyNum, disabled, action }) {
  const { notify } = useApp();
  function submit(event) {
    event.preventDefault();
    if (!event.currentTarget.reportValidity()) return;
    const value = Number(new FormData(event.currentTarget).get("dailyNum"));
    if (!Number.isSafeInteger(value) || value < 1 || value > 200) {
      notify("每日新学量须为 1–200 的整数。");
      return;
    }
    void action("plan", { dailyNum: value });
  }
  return (
    <form id="daily-plan" className="daily-plan" onSubmit={submit}>
      <label htmlFor="daily-num">每日新学量</label>
      <input
        key={dailyNum ?? "empty"}
        id="daily-num"
        name="dailyNum"
        type="number"
        inputMode="numeric"
        autoComplete="off"
        min="1"
        max="200"
        step="1"
        required
        defaultValue={dailyNum ?? 20}
        disabled={disabled}
      />
      <button type="submit" disabled={disabled}>
        保存计划
      </button>
    </form>
  );
}

function Question({
  current,
  choices,
  bookId,
  date,
  mode,
  disabled,
  answer,
  active,
}) {
  const [revealed, setRevealed] = useState(false);
  const card = useRef(null);
  const focused = useRef(false);
  useEffect(() => {
    if (!active || disabled || focused.current) return;
    const target = card.current?.querySelector(
      "input, [data-question-heading]",
    );
    target?.focus();
    if (target) focused.current = true;
  }, [active, disabled]);
  const word = current.word;
  if (!word || !text(word.word))
    return (
      <ErrorState
        error={new Error("当前词条数据缺失，请同步或重新读取进度。")}
      />
    );
  const meaning =
    text(field(word, "full_meaning", "fullMeaning", "trs", "meaning")) ||
    "暂无释义";
  const showWord = ["RECOLLECT", "SELECT_CHINESE"].includes(current.type);
  const controls = (
    <div className="daily-card-actions answer-actions">
      <button
        type="button"
        disabled={disabled}
        onClick={() => answer({ known: false })}
      >
        不熟，再巩固
      </button>
      <button
        type="button"
        className="primary"
        disabled={disabled}
        onClick={() => answer({ known: true })}
      >
        已经记住 ✓
      </button>
    </div>
  );
  function spell(event) {
    event.preventDefault();
    if (!event.currentTarget.reportValidity()) return;
    const answerText = String(
      new FormData(event.currentTarget).get("answerText") || "",
    ).trim();
    if (answerText) answer({ answerText });
  }
  return (
    <article
      ref={card}
      className={`daily-card ${revealed ? "has-reference" : "compact-study"}`}
    >
      <header
        className="study-question-heading"
        data-question-heading
        tabIndex={-1}
        aria-label={`${TYPES[current.type] || current.type}${showWord ? ` · ${word.word}` : ""}`}
      >
        <span className="tag">
          {date} · {MODES.find((item) => item.id === mode)?.label || "学习"} ·{" "}
          {TYPES[current.type] || current.type}
        </span>
        {showWord && !revealed && (
          <>
            <h2 className="study-word" translate="no">
              {word.word}
            </h2>
            <p className="phonetics">
              {text(field(word, "soundmark", "uk", "us"))}
            </p>
            <div className="study-voices">
              <VoiceButton word={word.word} type={2}>
                英音 ▷
              </VoiceButton>
              <VoiceButton word={word.word} type={1}>
                美音 ▷
              </VoiceButton>
            </div>
          </>
        )}
      </header>
      {current.type === "RECOLLECT" ? (
        revealed ? (
          <WordContent word={word} bookId={bookId}>
            {controls}
          </WordContent>
        ) : (
          <div className="study-question">
            <p className="recall-prompt">先想一想，这个单词是什么意思？</p>
            <button
              type="button"
              className="primary reveal-answer"
              disabled={disabled}
              onClick={() => setRevealed(true)}
            >
              显示释义
            </button>
          </div>
        )
      ) : (
        <div className="study-question">
          {["SPELL", "SELECT_WORD"].includes(current.type) && (
            <p className="daily-meaning">{meaning}</p>
          )}
          {current.type === "SPELL" ? (
            <form className="daily-spell" onSubmit={spell}>
              <label htmlFor="daily-answer">根据释义拼写单词</label>
              <input
                id="daily-answer"
                name="answerText"
                type="text"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={200}
                required
                disabled={disabled}
              />
              <button type="submit" className="primary" disabled={disabled}>
                提交拼写
              </button>
            </form>
          ) : ["SELECT_CHINESE", "SELECT_WORD", "VOICE"].includes(
              current.type,
            ) ? (
            <>
              {current.type === "VOICE" && (
                <VoiceButton word={word.word}>播放原声 ▷</VoiceButton>
              )}
              {choices.length ? (
                <div className="daily-choices">
                  {choices.map((choice) => (
                    <button
                      type="button"
                      key={choice.wordId}
                      disabled={disabled}
                      onClick={() => answer({ selectedWordId: choice.wordId })}
                    >
                      {text(
                        current.type === "SELECT_CHINESE"
                          ? choice.meaning
                          : choice.word,
                      )}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="notice">
                  当前练习缺少选项，无法提交答案。请同步后恢复练习；原任务会保留。
                </p>
              )}
            </>
          ) : (
            <p className="notice">
              暂不支持此练习类型，原任务已保留。请稍后同步恢复。
            </p>
          )}
        </div>
      )}
    </article>
  );
}

function Dashboard({ learning, view, action, disabled, studying }) {
  const { activeBook, go } = useApp();
  const currentMode =
    STAGES[learning?.current?.stage] || learning?.current?.stage;
  return (
    <div className="daily-dashboard" hidden={studying}>
      <header className="daily-header">
        <div>
          <span className="eyebrow">DAILY LEARNING</span>
          <h1 id="daily-book-name">{activeBook?.name || "每日学习"}</h1>
          <p className="lead">完成新词与到期复习，每次专注一个单词。</p>
        </div>
        <a
          id="daily-switch-book"
          href="#books"
          onClick={(event) => {
            event.preventDefault();
            go("books");
          }}
        >
          切换词书
        </a>
      </header>
      <div id="daily-stats" className="daily-stats">
        {learning && (
          <>
            <div className="daily-stat">
              <strong>
                {learning.todayLearned} / {learning.dailyNum}
              </strong>
              <span>今日已学</span>
            </div>
            <div className="daily-stat">
              <strong>
                {learning.learned} / {learning.total}
              </strong>
              <span>全书进度</span>
            </div>
          </>
        )}
      </div>
      <div className="daily-tasks" aria-label="学习任务">
        {MODES.map((mode) => (
          <button
            key={mode.id}
            type="button"
            data-daily-mode={mode.id}
            className={`task-tile task-${mode.id}`}
            aria-pressed={view.mode === mode.id}
            disabled={
              disabled || !!(learning?.current && currentMode !== mode.id)
            }
            onClick={() => action("next", { mode: mode.id })}
          >
            <span className="task-label">{mode.label}</span>
            <strong className="task-count">
              {learning?.[mode.count] ?? "—"}
            </strong>
            <span className="task-caption">{mode.caption}</span>
            <span className="task-arrow" aria-hidden="true">
              ↗
            </span>
          </button>
        ))}
      </div>
      <Plan dailyNum={learning?.dailyNum} disabled={disabled} action={action} />
    </div>
  );
}

function DailyBook({ active, bookId }) {
  const { ready, user, openAccount, go } = useApp();
  const { view, action, focus } = useDaily(bookId, !!(ready && user && bookId));
  const learning = view.daily?.learning;
  const current = learning?.current;
  const studying = !!(current && view.focus && !view.conflict);
  const disabled = view.busy || view.conflict || !learning;
  const shelf = (
    <a
      href="#books"
      onClick={(event) => {
        event.preventDefault();
        go("books");
      }}
    >
      去词书目录
    </a>
  );
  function answer(params) {
    void action("answer", {
      wordId: current.wordId,
      type: current.type,
      ...params,
    });
  }
  let content;
  if (!ready) content = <Loading>正在确认账号…</Loading>;
  else if (!user)
    content = (
      <Empty
        title="登录，继续每日学习"
        action={
          <button type="button" onClick={openAccount}>
            登录账号
          </button>
        }
      >
        登录原账号后读取每日学习进度。
      </Empty>
    );
  else if (!bookId)
    content = (
      <Empty title="选一本词书开始" action={shelf}>
        到词书目录打开“我的书架”，点击词书的“开始学习”。
      </Empty>
    );
  else if (!learning)
    content = view.busy ? (
      <Loading>正在载入学习进度…</Loading>
    ) : (
      <ErrorState
        error={view.error || new Error("暂时无法读取学习进度。")}
        retry={() => action("state")}
      />
    );
  else if (view.conflict)
    content = (
      <div className="daily-card">
        <p>手机/云端和网页都有更新。明确选择一份进度继续，另一份会保留备份。</p>
        <div className="daily-conflict">
          <button
            type="button"
            disabled={view.busy}
            data-daily-resolve="cloud"
            onClick={() => action("sync", { resolve: "cloud" })}
          >
            采用手机/云端进度
          </button>
          <button
            type="button"
            disabled={view.busy}
            data-daily-resolve="local"
            onClick={() => action("sync", { resolve: "local" })}
          >
            采用网页进度
          </button>
        </div>
      </div>
    );
  else if (!studying)
    content = (
      <div className="daily-ready">
        <div>
          <strong>
            {current
              ? "继续上次的练习"
              : learning.newRemaining || learning.reviewDue
                ? "准备好，开始今天的学习"
                : "今日计划已完成"}
          </strong>
          <p className="muted">
            {current
              ? "当前题目已保存。完成本批练习后，可以切换任务。"
              : "选择上方任务，每次专注一个单词；也可以巩固错题。"}
          </p>
        </div>
        {current && (
          <button
            type="button"
            className="primary"
            disabled={disabled}
            onClick={() => focus(true)}
          >
            继续学习
          </button>
        )}
      </div>
    );
  else
    content = (
      <Question
        key={`${current.wordId}:${current.type}:${view.turn}`}
        current={current}
        choices={Array.isArray(learning.choices) ? learning.choices : []}
        bookId={bookId}
        date={learning.date}
        mode={view.mode}
        disabled={disabled}
        answer={answer}
        active={active}
      />
    );
  return (
    <section
      id="view-daily"
      className={`view daily-view${studying ? " is-studying" : ""}`}
      hidden={!active}
      aria-labelledby="daily-book-name"
    >
      <div id="daily-focus-bar" className="daily-focus-bar" hidden={!studying}>
        <button
          id="daily-back"
          type="button"
          disabled={view.busy}
          onClick={() => focus(false)}
        >
          返回任务
        </button>
        <span id="daily-focus-progress">
          {learning
            ? view.mode === "review"
              ? `待复习 ${learning.reviewDue} 词`
              : view.mode === "summary"
                ? `待巩固 ${learning.summaryCount} 词`
                : `今日新学 ${learning.todayLearned} / ${learning.dailyNum}`
            : ""}
        </span>
      </div>
      <Dashboard
        learning={learning}
        view={view}
        action={action}
        disabled={disabled}
        studying={studying}
      />
      <div
        className={`sync-strip${view.error || view.conflict || ['auth_required', 'permission_required', 'error'].includes(view.daily?.sync?.state) ? ' sync-warning' : ''}`}
      >
        <p id="daily-sync-status" role="status" aria-live="polite">
          {view.status}
        </p>
        {view.daily?.sync?.state === 'auth_required' && <button type="button" onClick={openAccount}>重新登录</button>}
        <button
          id="daily-sync"
          type="button"
          disabled={disabled}
          onClick={() => action("sync")}
        >
          {view.busy ? "正在处理…" : "同步手机/云端"}
        </button>
      </div>

      <div id="daily-content" aria-busy={view.busy}>
        {content}
      </div>
    </section>
  );
}

export default function Daily({ active }) {
  const { activeBook } = useApp();
  const bookId = activeBook?.id || "";
  return <DailyBook key={bookId} active={active} bookId={bookId} />;
}
