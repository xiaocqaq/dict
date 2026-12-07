import { useEffect, useRef, useState } from "react";
import {
  Empty,
  ErrorState,
  Loading,
  Pager,
  WordCard,
  field,
  hasMore,
  rows,
  text,
  useApp,
} from "./shared.jsx";

const PAGE_SIZE = 20;
const KINDS = { word: "单词", root: "词根", pie: "词源" };
const METHODS = { word: "searchWord", root: "searchRoot", pie: "searchPie" };
const HINTS = [
  { query: "connect", kind: "word" },
  { query: "spect", kind: "root" },
  { query: "bio", kind: "root" },
];

function readSearch() {
  const [view, query = ""] = window.location.hash.slice(1).split("?");
  const params = new URLSearchParams(view === "search" ? query : "");
  const page = Number(params.get("page"));
  return {
    kind: Object.hasOwn(KINDS, params.get("kind"))
      ? params.get("kind")
      : "word",
    query: (params.get("q") || "").trim().slice(0, 120),
    page: Number.isSafeInteger(page) && page >= 1 && page <= 100000 ? page : 1,
  };
}

function useSearchResults(search) {
  const { call, ready } = useApp();
  const latestCall = useRef(call);
  latestCall.current = call;
  const pending = useRef(new Map());
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState({});
  const key = JSON.stringify(search);
  useEffect(() => {
    if (!ready || !search.query) return;
    let current = true;
    setResult({ key, loading: true });
    let request = pending.current.get(key);
    if (!request) {
      request = latestCall.current(METHODS[search.kind], {
        key: search.query,
        page: search.page,
        size: PAGE_SIZE,
      });
      pending.current.set(key, request);
      const forget = () => pending.current.delete(key);
      request.then(forget, forget);
    }
    request.then(
      (data) => {
        if (current) setResult({ key, data });
      },
      (error) => {
        if (current) setResult({ key, error });
      },
    );
    return () => {
      current = false;
    };
  }, [key, ready, attempt]);
  return {
    ...(result.key === key ? result : { loading: Boolean(search.query) }),
    retry: () => setAttempt((value) => value + 1),
  };
}

function RootCard({ item, kind }) {
  const { openRoot } = useApp();
  const root = text(field(item, "derived_word_root", "derivedWordRoot"));
  const pie = text(item.pie);
  return (
    <article className="word-card">
      <div className="word-main">
        <button
          type="button"
          className="word-link"
          onClick={() => openRoot(item, kind)}
          translate="no"
        >
          {(kind === "root" ? root : pie) || "查看详情"}
        </button>
        <p className="word-meaning">
          {text(
            field(
              item,
              "word_root_explain",
              "wordRootExplain",
              "chinese_meaning",
              "chineseMeaning",
              "explain",
            ),
          )}
        </p>
        {kind === "root" && pie ? <span className="tag">{pie}</span> : null}
        <span className="tag">{KINDS[kind]}</span>
      </div>
      <button
        type="button"
        className="small-link"
        onClick={() => openRoot(item, kind)}
      >
        探索 ↗
      </button>
    </article>
  );
}

function SearchResults({ search, result }) {
  const { ready, openAccount } = useApp();
  if (!search.query)
    return (
      <Empty title="从一个单词，发现更多联系">
        输入单词、词根或词源，开始探索它的来处。
      </Empty>
    );
  if (!ready || result.loading) return <Loading>正在连接词典…</Loading>;
  if (result.error)
    return (
      <>
        <ErrorState error={result.error} retry={result.retry} />
        {result.error.login ? (
          <button type="button" className="primary" onClick={openAccount}>
            登录账号
          </button>
        ) : null}
      </>
    );
  const list = rows(result.data).slice(0, PAGE_SIZE);
  if (!list.length)
    return (
      <Empty title="没有找到相关结果">
        {search.page > 1
          ? "这一页没有更多内容，试试返回上一页。"
          : "换一个单词或词根试试，也可以切换搜索类型。"}
      </Empty>
    );
  return list.map((item, index) =>
    search.kind === "word" ? (
      <WordCard key={`${text(item.id || item.word)}:${index}`} item={item} />
    ) : (
      <RootCard
        key={`${text(item.id || item.pie || field(item, "derived_word_root", "derivedWordRoot"))}:${index}`}
        item={item}
        kind={search.kind}
      />
    ),
  );
}

function SearchForm({
  search,
  input,
  setInput,
  inputRef,
  result,
  submit,
  changeKind,
}) {
  return (
    <div className="search-panel">
      <div className="segmented" role="group" aria-label="搜索类型">
        {Object.entries(KINDS).map(([kind, label]) => (
          <button
            key={kind}
            type="button"
            data-search-kind={kind}
            className={search.kind === kind ? "selected" : ""}
            aria-pressed={search.kind === kind}
            onClick={() => changeKind(kind)}
          >
            {label}
          </button>
        ))}
      </div>
      <form
        id="search-form"
        className="search-box"
        onSubmit={(event) => {
          event.preventDefault();
          submit(input);
        }}
      >
        <label htmlFor="search-input" className="sr-only">
          输入要查找的{KINDS[search.kind]}
        </label>
        <span aria-hidden="true">⌕</span>
        <input
          ref={inputRef}
          id="search-input"
          name="query"
          type="search"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder={`输入${KINDS[search.kind]}，发现它的来处…`}
          maxLength={120}
          autoComplete="off"
          spellCheck={false}
          required
        />
        <button
          className="primary"
          type="submit"
          disabled={
            !result.error &&
            Boolean(result.loading) &&
            input.trim() === search.query
          }
        >
          {result.loading ? "查询中…" : "查一查 ↗"}
        </button>
      </form>
      <div className="search-hints">
        <span>试着探索</span>
        {HINTS.map((hint) => (
          <button
            type="button"
            key={hint.query}
            data-query={hint.query}
            data-kind={hint.kind}
            onClick={() => submit(hint.query, hint.kind)}
          >
            {hint.query}
          </button>
        ))}
        <span className="source-hint">查询来自原词典服务</span>
      </div>
    </div>
  );
}

function writeSearch(search) {
  const params = new URLSearchParams({
    kind: search.kind,
    q: search.query,
    page: String(search.page),
  });
  window.history.replaceState(window.history.state, "", `#search?${params}`);
}

export default function Search() {
  const { bookContext, setBookContext } = useApp();
  const [search, setSearch] = useState(readSearch);
  const [input, setInput] = useState(search.query);
  const inputRef = useRef(null);
  const result = useSearchResults(search);
  useEffect(() => {
    const restore = () => {
      if (window.location.hash.split("?")[0] !== "#search") return;
      if (!window.location.hash.includes("?")) {
        writeSearch(search);
        return;
      }
      const next = readSearch();
      setSearch((previous) =>
        JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
      );
      setInput(next.query);
    };
    window.addEventListener("hashchange", restore);
    return () => window.removeEventListener("hashchange", restore);
  }, [search]);
  function submit(query, kind = search.kind, page = 1) {
    const next = { query: query.trim(), kind, page };
    if (!next.query) {
      inputRef.current?.focus();
      return;
    }
    setInput(next.query);
    if (
      next.kind === search.kind &&
      next.query === search.query &&
      next.page === search.page &&
      !result.loading
    )
      result.retry();
    setSearch(next);
    writeSearch(next);
  }
  function changeKind(kind) {
    if (input.trim()) {
      submit(input, kind);
      return;
    }
    const next = { kind, query: "", page: 1 };
    setSearch(next);
    writeSearch(next);
  }
  const list = rows(result.data).slice(0, PAGE_SIZE);
  return (
    <section id="view-search" className="view">
      <div className="eyebrow">EXPLORE THE ROOTS</div>
      <h1>探索单词</h1>
      <p className="lead">查释义、听发音，理解单词的词根与来处。</p>
      <SearchForm
        search={search}
        input={input}
        setInput={setInput}
        inputRef={inputRef}
        result={result}
        submit={submit}
        changeKind={changeKind}
      />
      <div id="book-context" className="context-note" hidden={!bookContext}>
        {bookContext ? (
          <>
            <span>词书上下文：{bookContext.name}</span>
            <button
              type="button"
              className="small-link"
              onClick={() => setBookContext(null)}
            >
              取消
            </button>
          </>
        ) : null}
      </div>
      <div className="section-heading">
        <h2 id="search-title">
          {search.query
            ? `“${search.query}” 的${KINDS[search.kind]}结果`
            : "开始一次词汇探索"}
        </h2>
        <span id="search-count" className="muted">
          {search.query && !result.loading && !result.error
            ? `本页 ${list.length} 条`
            : ""}
        </span>
      </div>
      <div
        id="search-results"
        className="results"
        aria-live="polite"
        aria-busy={Boolean(search.query && result.loading)}
        data-search-kind={search.kind}
        data-query={search.query}
      >
        <SearchResults search={search} result={result} />
      </div>
      <div id="search-pages">
        {search.query && !result.loading && !result.error ? (
          <Pager
            page={search.page}
            hasNext={
              hasMore(result.data, list, PAGE_SIZE) && search.page < 100000
            }
            onPage={(page) => submit(search.query, search.kind, page)}
          />
        ) : null}
      </div>
      <div className="learning-note">
        <span className="note-icon" aria-hidden="true">
          ✳
        </span>
        <div>
          <strong>理解一个词根，记住一组单词</strong>
          <p>查阅释义和构词，收藏真正想记住的词。再用翻卡，把理解变成记忆。</p>
        </div>
      </div>
    </section>
  );
}
