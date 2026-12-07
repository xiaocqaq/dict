import { useEffect, useId, useState } from "react";
import { Empty, Pager, WordCard, useApp } from "./shared.jsx";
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
            我的生词{" "}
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
          开始翻卡复习 ↗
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
export function Review() {
  const meaningId = useId();
  const { saved, updateSaved, openWord } = useApp();
  const [deck, setDeck] = useState(() => saved.slice());
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    if (!deck.length && saved.length) setDeck(saved.slice());
  }, [saved, deck.length]);
  const item = deck[index];
  function grade(known) {
    if (!item) return;
    const next = saved.map((entry) =>
      entry.word === item.word
        ? {
            ...entry,
            reviews: (Number(entry.reviews) || 0) + 1,
            lastReviewed: Date.now(),
            known,
          }
        : entry,
    );
    if (updateSaved(next)) {
      setIndex(index + 1);
      setRevealed(false);
    }
  }
  return (
    <section id="view-review">
      <header className="page-heading">
        <div>
          <span className="eyebrow">QUICK REVIEW</span>
          <h1>翻卡复习</h1>
          <p>复习此浏览器的收藏。词书计划请前往每日学习。</p>
        </div>
        <a href="#daily" className="button">
          每日学习 ↗
        </a>
      </header>
      <div id="review-content">
        {!deck.length ? (
          <Empty
            title="先收藏，再慢慢记住"
            action={<a href="#saved">查看我的生词</a>}
          />
        ) : !item ? (
          <Empty
            title="这一轮已完成"
            action={
              <button
                type="button"
                className="primary"
                onClick={() => {
                  setDeck(saved.slice());
                  setIndex(0);
                  setRevealed(false);
                }}
              >
                再复习一轮
              </button>
            }
          >
            复习了 {deck.length} 个单词，记录已保存在此浏览器。
          </Empty>
        ) : (
          <div className="review-wrap">
            <div className="review-progress">
              <span>
                第 {index + 1} / {deck.length} 张
              </span>
              <span>空格或点击翻面</span>
            </div>
            <button
              type="button"
              className="flashcard"
              aria-label={`${item.word}，${revealed ? "隐藏释义" : "翻开释义"}`}
              aria-describedby={revealed ? meaningId : undefined}
              onClick={() => setRevealed(!revealed)}
            >
              <span className="flash-word" translate="no">
                {item.word}
              </span>
              {revealed ? (
                <span id={meaningId} className="flash-meaning">
                  {item.trs || "暂无释义"}
                </span>
              ) : (
                <small>想一想，它是什么意思？</small>
              )}
            </button>
            <div className="review-actions">
              <button
                type="button"
                disabled={!revealed}
                onClick={() => grade(false)}
              >
                还需巩固
              </button>
              <button
                type="button"
                className="primary"
                disabled={!revealed}
                onClick={() => grade(true)}
              >
                已经记住 ✓
              </button>
              <button type="button" onClick={() => openWord(item)}>
                查看完整词条
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
