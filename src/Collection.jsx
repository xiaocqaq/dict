import { useEffect, useId, useState } from "react";
import { Empty, ErrorState, Loading, Pager, WordCard, useApp, useAutomaticVoice } from "./shared.jsx";
export function Saved() {
  const { saved, ready, go } = useApp();
  const [page, setPage] = useState(1);
  const current = Math.min(page, Math.max(1, Math.ceil(saved.length / 20)));
  return (
    <section id="view-saved">
      <header className="page-heading">
        <div>
          <span className="eyebrow">YOUR WORDS</span>
          <h1>
            我的收藏{" "}
            <small>{new Intl.NumberFormat("zh-CN").format(saved.length)}</small>
          </h1>
          <p>此浏览器中的独立收藏，按账号保存。</p>
        </div>
        <a
          href="#review"
          className="button primary"
          id="start-review"
          onClick={() => go("review")}
        >
          复习到期词 ↗
        </a>
      </header>
      {!ready ? (
        <Empty title="正在确认账号" />
      ) : !saved.length ? (
        <Empty
          title="还没有收藏的单词"
          action={<a href="#search">去探索单词</a>}
        >
          在单词旁点亮星标，留给下次复习。
        </Empty>
      ) : (
        <>
          <div id="saved-results" className="results">
            {saved.slice((current - 1) * 20, current * 20).map((item) => (
              <WordCard key={item.word} item={item} />
            ))}
          </div>
          <Pager
            page={current}
            hasNext={current * 20 < saved.length}
            onPage={setPage}
          />
        </>
      )}
    </section>
  );
}
export function Review({ active = false }) {
  const meaningId = useId();
  const { api, ready, user, activeBook, openAccount, go, openWord } = useApp();
  const [state, setState] = useState({ loading: false, reviewCards: [] });
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!active || !ready || !user || !activeBook?.id) return;
    let current = true;
    setState({ loading: true, reviewCards: [] });
    setIndex(0);
    setRevealed(false);
    api("./api/learning", { book_id: activeBook.id, action: "review-cards" }).then(
      (result) => { if (current) setState({ ...result, loading: false, error: null }); },
      (error) => { if (current) setState({ loading: false, error, reviewCards: [] }); },
    );
    return () => { current = false; };
  }, [active, activeBook?.id, api, ready, reload, user]);
  const item = state.reviewCards?.[index];
  useAutomaticVoice(active && ready && user && activeBook && !state.loading && !state.error && state.canReview !== false ? item?.word : "");
  async function grade(known) {
    if (!item || busy) return;
    setBusy(true);
    try {
      const result = await api("./api/learning", { book_id: activeBook.id, action: "review-answer", revision: state.revision, wordId: item.word_id, known });
      setState((previous) => ({ ...previous, ...result, loading: false, error: null }));
      setIndex((previous) => previous + 1);
      setRevealed(false);
    } catch (error) {
      setState((previous) => ({ ...previous, error, loading: false }));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section id="view-review">
      <header className="page-heading">
        <div>
          <span className="eyebrow">QUICK REVIEW</span>
          <h1>翻卡复习</h1>
          <p>复习已学习且达到间隔的单词；完成设定轮次后会从队列移出。</p>
        </div>
        <a href="#daily" className="button">
          每日学习 ↗
        </a>
      </header>
      <div id="review-content">
        {!ready ? (
          <Loading>正在确认账号…</Loading>
        ) : !user ? (
          <Empty
            title="登录后复习已学习的单词"
            action={<button type="button" className="primary" onClick={openAccount}>登录账号</button>}
          >
            复习记录按账号和当前词书保存。
          </Empty>
        ) : !activeBook ? (
          <Empty title="先选择一本词书" action={<a href="#books" onClick={() => go("books")}>选择词书</a>}>翻卡复习使用该词书中已学习的单词。</Empty>
        ) : state.loading ? (
          <Loading>正在读取到期复习…</Loading>
        ) : state.error ? (
          <ErrorState error={state.error} retry={() => setReload((value) => value + 1)} />
        ) : state.canReview === false ? (
          <Empty title="先完成当前每日学习任务" action={<a href="#daily" onClick={() => go("daily")}>继续每日学习</a>}>完成当前任务后再进入翻卡，不会覆盖正在进行的练习。</Empty>
        ) : !item ? (
          <Empty
            title={state.reviewCards?.length ? "本轮复习完成" : "目前没有到期的已学单词"}
            action={
              <button type="button" onClick={() => setReload((value) => value + 1)}>{state.reviewCards?.length ? "继续下一组" : "重新检查"}</button>
            }
          >
            {state.reviewCards?.length ? `已完成 ${state.reviewCards.length} 个到期单词；下一轮会按词书间隔再次出现。` : `当前词书：${activeBook.name}。已完成轮次的单词会暂时移出，达到下一次复习日期后自动回来。`}
          </Empty>
        ) : (
          <div className="review-wrap">
            <div className="review-progress">
              <span>
                  第 {index + 1} / {state.reviewCards.length} 张
              </span>
              <span>空格或点击翻面</span>
            </div>
            <button
              type="button"
              className="flashcard"
              aria-label={`${item.word}，${revealed ? "隐藏释义" : "翻开释义"}`}
              aria-describedby={revealed ? meaningId : undefined}
              aria-expanded={revealed}
              onClick={() => setRevealed(!revealed)}
            >
              <span className="flash-word" translate="no">
                {item.word}
              </span>
              <span id={meaningId} className="flash-meaning" hidden={!revealed}>
                {item.full_meaning || item.fullMeaning || item.trs || "暂无释义"}
              </span>
              <small hidden={revealed}>想一想，它是什么意思？</small>
            </button>
            <div className="review-actions">
              <button
                type="button"
                disabled={!revealed || busy}
                onClick={() => grade(false)}
              >
                不熟，再巩固
              </button>
              <button
                type="button"
                className="primary"
                disabled={!revealed || busy}
                onClick={() => grade(true)}
              >
                已经记住
              </button>
              <button type="button" onClick={() => openWord({ ...item, book_id: activeBook.id })}>
                查看完整词条
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
