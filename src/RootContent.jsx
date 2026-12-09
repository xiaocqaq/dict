import { useEffect, useRef, useState } from "react";
import {
  useApp,
  Empty,
  Loading,
  ErrorState,
  Pager,
  WordCard,
  text,
  field,
  rows,
  hasMore,
} from "./shared.jsx";

const PAGE_SIZE = 20;
const CACHE_LIMIT = 100;
const requestCache = new Map();
let cacheAccount;

function dictionaryRequest({ userId, call, name, params, key }) {
  if (cacheAccount !== userId) {
    requestCache.clear();
    cacheAccount = userId;
  }
  if (requestCache.has(key)) {
    const promise = requestCache.get(key);
    requestCache.delete(key);
    requestCache.set(key, promise);
    return promise;
  }
  const promise = Promise.resolve()
    .then(() => call(name, params))
    .catch((error) => {
      if (requestCache.get(key) === promise) requestCache.delete(key);
      throw error;
    });
  requestCache.set(key, promise);
  if (requestCache.size > CACHE_LIMIT)
    requestCache.delete(requestCache.keys().next().value);
  return promise;
}

export function useDictionaryData(name, params, enabled = true) {
  const { user, ready, call } = useApp();
  const userId = user?.id ?? null;
  const key = JSON.stringify([userId, name, params]);
  const callRef = useRef(call);
  callRef.current = call;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({ key: "", loading: true });
  useEffect(() => {
    if (!ready || !enabled) return;
    let current = true;
    setState({ key, loading: true });
    const [, requestName, requestParams] = JSON.parse(key);
    dictionaryRequest({
      userId,
      call: callRef.current,
      name: requestName,
      params: requestParams,
      key,
    }).then(
      (data) => {
        if (current) setState({ key, data, loading: false });
      },
      (error) => {
        if (current) setState({ key, error, loading: false });
      },
    );
    return () => {
      current = false;
    };
  }, [key, userId, ready, enabled, attempt]);
  const visible =
    ready && enabled && state.key === key ? state : { loading: enabled };
  return { ...visible, retry: () => setAttempt((value) => value + 1) };
}

export function RelatedWords({ root = "", pie = "", bookId = "", excludeWord = "" }) {
  const identity = JSON.stringify([root, pie, bookId, excludeWord]);
  return <RootWordPage key={identity} root={root} pie={pie} bookId={bookId} excludeWord={excludeWord} />;
}

function RootWordPage({ root, pie, bookId, excludeWord }) {
  const [page, setPage] = useState(1);
  const size = excludeWord ? 4 : PAGE_SIZE;
  const result = useDictionaryData("treeWords", {
    target: bookId,
    pie_etymology: pie,
    derived_word_root: root,
    size,
    page,
    offset: (page - 1) * size,
  });
  const listed = rows(result.data);
  const items = excludeWord
    ? listed.filter((item) => item?.word && text(item.word).trim().toLowerCase() !== excludeWord.toLowerCase()).slice(0, 3)
    : listed;
  if (excludeWord && !result.loading && !result.error && !items.length) return null;
  return (
    <div className="related-words" aria-busy={result.loading}>
      {result.loading ? (
        <Loading>正在加载相关词…</Loading>
      ) : result.error ? (
        <ErrorState error={result.error} retry={result.retry} />
      ) : (
        <>
          {items.length ? (
            <div className="word-list">
              {items.map((item, index) => (
                <WordCard
                  key={`${text(item.id) || text(item.word)}:${index}`}
                  item={item}
                />
              ))}
            </div>
          ) : (
            <Empty title="暂无相关单词">原服务没有返回这一页的派生单词。</Empty>
          )}
        </>
      )}
      {!excludeWord && <Pager
        page={page}
        hasNext={
          !result.loading &&
          !result.error &&
          hasMore(result.data, items, PAGE_SIZE)
        }
        onPage={setPage}
      />}
    </div>
  );
}

function PieRoots({ pie, bookId }) {
  const { openRoot } = useApp();
  const result = useDictionaryData("treeRoots", {
    target: bookId,
    type: "all",
    pie_etymology: pie,
    classification_1: "",
    classification_2: "",
  });
  const roots = rows(result.data)
    .map((item) => ({
      name:
        typeof item === "string"
          ? item
          : text(field(item, "key", "derived_word_root", "derivedWordRoot")),
      meaning: text(
        field(
          item,
          "meaning",
          "chinese_meaning",
          "chineseMeaning",
          "word_root_explain",
          "wordRootExplain",
        ),
      ),
    }))
    .filter((item) => item.name);
  if (result.loading) return <Loading>正在加载相关词根…</Loading>;
  if (result.error)
    return <ErrorState error={result.error} retry={result.retry} />;
  if (!roots.length)
    return (
      <Empty title="暂无相关词根">原服务没有返回这个词源的相关词根。</Empty>
    );
  return (
    <div className="root-list">
      {roots.map((root, index) => (
        <article className="related-group" key={`${root.name}:${index}`}>
          <button
            type="button"
            className="root-chip"
            onClick={() =>
              openRoot(
                {
                  derived_word_root: root.name,
                  pie,
                  word_root_explain: root.meaning,
                },
                "root",
              )
            }
          >
            {root.name}
          </button>
          {root.meaning ? <p className="word-meaning">{root.meaning}</p> : null}
        </article>
      ))}
    </div>
  );
}

export default function RootContent({ item, kind = "root", bookId = "" }) {
  const root =
    typeof item === "string" && kind === "root"
      ? item
      : text(field(item, "derived_word_root", "derivedWordRoot", "key"));
  const pie =
    typeof item === "string" && kind === "pie"
      ? item
      : text(field(item, "pie", "pie_etymology", "pieEtymology"));
  const meaning = text(
    field(
      item,
      "word_root_explain",
      "wordRootExplain",
      "chinese_meaning",
      "chineseMeaning",
      "meaning",
      "explain",
    ),
  );
  const explanation = text(item?.explain);
  const title = kind === "root" ? root : pie;
  if (!title)
    return <Empty title="词条数据缺失">请关闭详情后重新选择词根或词源。</Empty>;
  return (
    <article className="root-content">
      <header className="detail-header">
        <span className="tag">{kind === "root" ? "词根" : "词源"}</span>
        <h2 translate="no">{title}</h2>
      </header>
      {meaning ? <p className="word-meaning">{meaning}</p> : null}
      {kind === "pie" && explanation && explanation !== meaning ? (
        <p className="word-meaning">{explanation}</p>
      ) : null}
      {kind === "root" ? (
        <>
          <p className="muted">词源 · {pie || "暂无"}</p>
          <section className="detail-section">
            <h3>同源词与派生词</h3>
            <RelatedWords root={root} pie={pie} bookId={bookId} />
          </section>
        </>
      ) : (
        <section className="detail-section">
          <h3>相关词根</h3>
          <PieRoots pie={pie} bookId={bookId} />
        </section>
      )}
    </article>
  );
}
