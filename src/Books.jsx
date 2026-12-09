import { useCallback, useEffect, useRef, useState } from "react";
import {
  Dialog,
  Empty,
  ErrorState,
  Loading,
  Pager,
  field,
  hasMore,
  rows,
  text,
  useApp,
} from "./shared.jsx";

const PAGE_SIZE = 20;
const bookId = (item) => text(field(item, "id", "book_id", "bookId"));
const bookValue = (item, key) =>
  field(
    item,
    key,
    key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()),
  );
function payLabel(item) {
  if (item.local) return "本机词书";
  const value = bookValue(item, "pay_status");
  return value === ""
    ? "以原服务权限为准"
    : { 0: "免费词书", 1: "需购买", 2: "已购买", 3: "会员免费" }[
        Number(value)
      ] || "以原服务权限为准";
}

function useBookRequest(name, params, enabled) {
  const { call } = useApp();
  const latestCall = useRef(call);
  latestCall.current = call;
  const pending = useRef(new Map());
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({});
  const key = JSON.stringify([name, params]);
  const reload = useCallback(() => setAttempt((value) => value + 1), []);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    setState({ key, loading: true });
    let request = pending.current.get(key);
    if (!request) {
      request = latestCall.current(name, params);
      pending.current.set(key, request);
      const forget = () => pending.current.delete(key);
      request.then(forget, forget);
    }
    request.then(
      (data) => {
        if (current) setState({ key, data });
      },
      (error) => {
        if (current) setState({ key, error });
      },
    );
    return () => {
      current = false;
    };
  }, [key, enabled, attempt]);
  return { ...(enabled && state.key === key ? state : { loading: enabled }), reload };
}

function LoginPrompt() {
  const { openAccount } = useApp();
  return (
    <Empty
      title="登录，查看你的书架"
      action={
        <button type="button" className="primary" onClick={openAccount}>
          登录账号
        </button>
      }
    >
      登录后可查看你的书架；本机收藏可在“我的收藏”中查看。
    </Empty>
  );
}

function BookError({ resource }) {
  const { openAccount } = useApp();
  return (
    <>
      <ErrorState error={resource.error} retry={resource.reload} />
      {resource.error?.login ? (
        <button type="button" className="primary" onClick={openAccount}>
          登录账号
        </button>
      ) : null}
    </>
  );
}

function BookCard({ item, source, onDetails, onShelf }) {
  const { activateBook, ready, user, activeBook } = useApp();
  const selected = Boolean(activeBook && bookId(activeBook) === bookId(item));
  return (
    <article
      className={`book-card ${selected ? "is-active" : ""}`}
      data-book-id={bookId(item)}
    >
      <div className="book-cover" aria-hidden="true">
        <span className="cover-mark">词</span>
        <span className="cover-caption">WORDS</span>
      </div>
      <div className="book-info">
        <span className="book-category">
          {text(item.category) || "词汇学习"}
        </span>
        <h3 style={{ overflowWrap: "anywhere" }}>
          {text(item.name) || "未命名词书"}
        </h3>
        <p className="muted">
          {text(bookValue(item, "word_count")) || "—"} 个单词
        </p>
        <span className="tag">{payLabel(item)}</span>
        {selected ? <span className="tag">当前学习</span> : null}
      </div>
      <div className="book-actions">
        <button
          type="button"
          className="primary start-learning"
          disabled={!ready || !bookId(item)}
          onClick={() => activateBook(item)}
        >
          开始学习
        </button>
        <button
          type="button"
          className="quiet"
          disabled={!bookId(item)}
          onClick={() => onDetails(item)}
        >
          词书详情
        </button>
        {user && !user.local && bookId(item) ? (
          <button
            type="button"
            className="small-link"
            disabled={!ready}
            onClick={() => onShelf({ item, remove: source === "shelf" })}
          >
            {source === "shelf" ? "移出书架" : "加入书架"}
          </button>
        ) : null}
      </div>
    </article>
  );
}

function descriptionLink(item) {
  try {
    const url = new URL(text(bookValue(item, "desc_url")));
    return ["https:", "http:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

function BookDetails({ item, onClose }) {
  const { ready, activateBook, setBookContext, go } = useApp();
  const resource = useBookRequest("bookInfo", { id: bookId(item) }, ready && !item.local);
  const data = {
    ...item,
    ...(resource.data &&
    typeof resource.data === "object" &&
    !Array.isArray(resource.data)
      ? resource.data
      : {}),
  };
  const url = descriptionLink(data);
  return (
    <Dialog title={text(data.name) || "词书详情"} onClose={onClose}>
      {!ready || resource.loading ? (
        <Loading>正在载入词书详情…</Loading>
      ) : resource.error ? (
        <BookError resource={resource} />
      ) : (
        <>
          <p>{text(bookValue(data, "word_count")) || "—"} 个词条</p>
          <p>{payLabel(data)}</p>
          {data.purchaseExplain ? (
            <p className="notice">{text(data.purchaseExplain)}</p>
          ) : null}
          <p className="notice">
            可以开始每日学习，学习进度会保存在你的账号中。
          </p>
          <div className="detail-actions">
            <button
              type="button"
              className="primary"
              onClick={() => {
                onClose();
                activateBook({ ...data, id: bookId(item) });
              }}
            >
              开始学习
            </button>
            <a
              className="quiet"
              href="#search"
              onClick={(event) => {
                if (
                  event.button !== 0 ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                )
                  return;
                event.preventDefault();
                setBookContext({ id: bookId(item), name: text(data.name) });
                onClose();
                go("search");
              }}
            >
              在这本词书中查词
            </a>
          </div>
          {url ? (
            <a
              className="small-link"
              href={url}
              target="_blank"
              rel="noopener noreferrer"
            >
              查看原服务介绍 ↗
            </a>
          ) : null}
        </>
      )}
    </Dialog>
  );
}

function useShelfMutation(refresh) {
  const { call, user, notify, openAccount } = useApp();
  const [operation, setOperation] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const pending = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  function close(event) {
    if (pending.current) {
      event?.preventDefault();
      return;
    }
    setOperation(null);
    setError(null);
  }
  async function submit() {
    if (pending.current || !operation) return;
    if (!user) {
      openAccount();
      return;
    }
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await call(operation.remove ? "delUserBook" : "addUserBook", {
        book_id: bookId(operation.item),
      });
      if (!live.current) return;
      notify(operation.remove ? "已移出书架" : "已加入书架");
      setOperation(null);
      refresh();
    } catch (failure) {
      if (live.current) setError(failure);
    } finally {
      pending.current = false;
      if (live.current) setBusy(false);
    }
  }
  return {
    operation,
    busy,
    error,
    close,
    submit,
    open: (next) => {
      setError(null);
      setOperation(next);
    },
  };
}

function ShelfConfirmation({ mutation }) {
  const { openAccount } = useApp();
  const { operation, busy, error, close, submit } = mutation;
  if (!operation) return null;
  const label = operation.remove ? "移出书架" : "加入书架";
  return (
    <Dialog title={`确认${label}`} onClose={close}>
      <p>
        确定将“{text(operation.item.name)}”{label}？
      </p>
      {error ? (
        <>
          <ErrorState error={error} />
          {error.login ? (
            <button type="button" onClick={openAccount}>
              登录账号
            </button>
          ) : null}
        </>
      ) : null}
      <div className="detail-actions">
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={submit}
        >
          {busy ? "正在更新…" : error ? `重试${label}` : `确认${label}`}
        </button>
        <button type="button" className="quiet" disabled={busy} onClick={close}>
          取消
        </button>
      </div>
    </Dialog>
  );
}

function CategoryFilters({
  primary,
  secondary,
  primaryId,
  secondaryId,
  onPrimary,
  onSecondary,
}) {
  return (
    <div id="book-filters" className="filters">
      <label htmlFor="primary-category">
        一级分类
        <select
          id="primary-category"
          name="primaryCategory"
          autoComplete="off"
          value={primaryId}
          disabled={primary.loading || !rows(primary.data).length}
          onChange={(event) => onPrimary(event.target.value)}
        >
          <option value="" disabled>
            {primary.loading ? "正在加载…" : "请选择分类"}
          </option>
          {rows(primary.data).map((item) => (
            <option key={text(item.id)} value={text(item.id)}>
              {text(item.name)}
            </option>
          ))}
        </select>
      </label>
      <label htmlFor="secondary-category">
        二级分类
        <select
          id="secondary-category"
          name="secondaryCategory"
          autoComplete="off"
          value={secondaryId}
          disabled={secondary.loading || !rows(secondary.data).length}
          onChange={(event) => onSecondary(event.target.value)}
        >
          <option value="" disabled>
            {secondary.loading ? "正在加载…" : "请选择二级分类"}
          </option>
          {rows(secondary.data).map((item) => (
            <option key={text(item.id)} value={text(item.id)}>
              {text(item.name)}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

function BooksContent({
  source,
  primary,
  secondary,
  catalogReady,
  listing,
  list,
  onDetails,
  onShelf,
}) {
  const { ready, user } = useApp();
  if (!ready) return <Loading>正在确认账号…</Loading>;
  if (source === "shelf" && !user) return <LoginPrompt />;
  if (source === "catalog") {
    if (primary.loading || secondary.loading)
      return <Loading>正在载入分类…</Loading>;
    if (primary.error) return <BookError resource={primary} />;
    if (secondary.error) return <BookError resource={secondary} />;
    if (!rows(primary.data).length)
      return (
        <Empty title="暂无词书分类">原服务暂未提供分类，请稍后刷新。</Empty>
      );
    if (!catalogReady)
      return <Empty title="此分类暂无词书">可以选择其他一级分类。</Empty>;
  }
  if (listing.loading) return <Loading>正在载入词书…</Loading>;
  if (listing.error) return <BookError resource={listing} />;
  if (!list.length)
    return (
      <Empty title="这里还没有词书">
        {source === "shelf"
          ? user?.local ? "服务器还没有可用的缓存词书，请联系管理员。" : "原服务没有返回当前账号的词书。"
          : "试试其他分类，或稍后再来看看。"}
      </Empty>
    );
  return list.map((item, index) => (
    <BookCard
      key={`${bookId(item)}:${index}`}
      item={item}
      source={source}
      onDetails={onDetails}
      onShelf={onShelf}
    />
  ));
}

function readSource() {
  if (window.location.hash.split("?")[0] !== "#books") return null;
  const source = new URLSearchParams(window.location.hash.split("?")[1]).get(
    "source",
  );
  return ["catalog", "shelf"].includes(source) ? source : null;
}

export default function Books({ active }) {
  const { ready, user } = useApp();
  const [selectedSource, setSource] = useState(() => readSource() || "catalog");
  const source = user?.local ? "shelf" : selectedSource;
  const [selected, setSelected] = useState({
    primary: "",
    secondary: "",
    page: 1,
  });
  const [details, setDetails] = useState(null);
  const catalog = active && ready && source === "catalog";
  const primary = useBookRequest("primaryCategories", {}, catalog);
  const primaryList = rows(primary.data);
  const primaryId = primaryList.some(
    (item) => text(item.id) === selected.primary,
  )
    ? selected.primary
    : text(primaryList[0]?.id);
  const secondary = useBookRequest(
    "secondaryCategories",
    { id: primaryId },
    catalog && !primary.loading && !primary.error && Boolean(primaryId),
  );
  const secondaryList = rows(secondary.data);
  const secondaryId = secondaryList.some(
    (item) => text(item.id) === selected.secondary,
  )
    ? selected.secondary
    : text(secondaryList[0]?.id);
  const catalogReady = Boolean(
    primaryId &&
    secondaryId &&
    !primary.loading &&
    !primary.error &&
    !secondary.loading &&
    !secondary.error,
  );
  const listing = useBookRequest(
    source === "shelf" ? "myBooks" : "books",
    source === "shelf"
      ? user?.local ? {} : { type: 3, page: selected.page, size: PAGE_SIZE }
      : { category_id: secondaryId, page: selected.page, size: PAGE_SIZE },
    active && ready && (source === "shelf" ? Boolean(user) : catalogReady),
  );
  const mutation = useShelfMutation(listing.reload);
  useEffect(() => {
    if (!active) return;
    const restore = () => {
      if (window.location.hash.split("?")[0] !== "#books") return;
      const next = readSource();
      if (next && next !== source) {
        setSource(next);
        setSelected((selection) => ({ ...selection, page: 1 }));
      }
    };
    restore();
    window.addEventListener("hashchange", restore);
    return () => window.removeEventListener("hashchange", restore);
  }, [active, source]);
  function changeSource(next) {
    setSource(next);
    setSelected((previous) => ({ ...previous, page: 1 }));
    setDetails(null);
  }
  function refresh() {
    primary.reload();
    secondary.reload();
    listing.reload();
  }
  const items = rows(listing.data);
  const lastPage = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const page = user?.local ? Math.min(selected.page, lastPage) : selected.page;
  const offset = user?.local ? (page - 1) * PAGE_SIZE : 0;
  const list = items.slice(offset, offset + PAGE_SIZE);
  const showPager =
    ready &&
    (source === "shelf" ? Boolean(user) : catalogReady) &&
    !listing.loading &&
    !listing.error;
  return (
    <section id="view-books" className="view" hidden={!active}>
      <div className="eyebrow">YOUR READING SHELF</div>
      <h1>词书与书架</h1>
      <p className="lead">
        {user?.local ? "选择服务器已有的词书，学习进度自动保存到账号。" : "浏览词书目录，登录后查看你的书架。"}
      </p>
      <div className="toolbar">
        <nav className="segmented" aria-label="词书来源">
          {(user?.local ? [["shelf", "可用词书"]] : [
            ["catalog", "全部词书"],
            ["shelf", "我的书架"],
          ]).map(([value, label]) => (
            <a
              key={value}
              href={`#books?source=${value}`}
              data-book-source={value}
              className={source === value ? "selected" : ""}
              aria-current={source === value ? "page" : undefined}
              onClick={(event) => {
                if (
                  event.button !== 0 ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                )
                  return;
                changeSource(value);
              }}
            >
              {label}
            </a>
          ))}
        </nav>
        <button
          id="refresh-books"
          type="button"
          className="quiet"
          disabled={!ready}
          onClick={refresh}
        >
          刷新列表
        </button>
      </div>
      {source === "catalog" ? (
        <CategoryFilters
          primary={primary}
          secondary={secondary}
          primaryId={primaryId}
          secondaryId={secondaryId}
          onPrimary={(value) =>
            setSelected({ primary: value, secondary: "", page: 1 })
          }
          onSecondary={(value) =>
            setSelected((previous) => ({
              ...previous,
              secondary: value,
              page: 1,
            }))
          }
        />
      ) : null}
      <div
        id="book-results"
        className={`book-grid ${source === "shelf" ? "shelf-grid" : ""}`}
        style={
          source === "shelf"
            ? { gridTemplateColumns: "minmax(0, 1fr)" }
            : undefined
        }
        data-source={source}
        aria-live="polite"
        aria-busy={Boolean(
          listing.loading ||
          (source === "catalog" && (primary.loading || secondary.loading)),
        )}
      >
        <BooksContent
          source={source}
          primary={primary}
          secondary={secondary}
          catalogReady={catalogReady}
          listing={listing}
          list={list}
          onDetails={setDetails}
          onShelf={mutation.open}
        />
      </div>
      <div id="book-pages">
        {showPager ? (
          <Pager
            page={page}
            hasNext={user?.local ? page < lastPage : hasMore(listing.data, list, PAGE_SIZE) && page < 100000}
            onPage={(page) =>
              setSelected((previous) => ({ ...previous, page }))
            }
          />
        ) : null}
      </div>
      {active && details ? (
        <BookDetails
          key={bookId(details)}
          item={details}
          onClose={() => setDetails(null)}
        />
      ) : null}
      {active ? <ShelfConfirmation mutation={mutation} /> : null}
    </section>
  );
}
