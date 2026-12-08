import { Fragment, useState } from "react";
import {
  useApp,
  Empty,
  Loading,
  ErrorState,
  Pager,
  SaveButton,
  VoiceButton,
  text,
  field,
  rows,
  hasMore,
} from "./shared.jsx";
import { RelatedWords, useDictionaryData } from "./RootContent.jsx";

const SENTENCE_SIZE = 10;
const FORMS = [
  ["plural_form", "pluralForm", "复数"],
  ["thirdpersonsingular", "thirdPersonSingular", "第三人称单数"],
  ["present_participle", "presentParticiple", "现在分词"],
  ["past_tense", "pastTense", "过去式"],
  ["past_participle", "pastParticiple", "过去分词"],
  ["comparative_degree", "comparativeDegree", "比较级"],
  ["superlative_degree", "superlativeDegree", "最高级"],
];

function RequestStatus({ result }) {
  if (result.loading) return <Loading />;
  if (result.error)
    return <ErrorState error={result.error} retry={result.retry} />;
  return null;
}

function MeaningContent({ data, source }) {
  const meanings = rows(data?.meanings).length
    ? rows(data.meanings)
    : rows(source.meanings);
  const fallback =
    text(field(data, "full_meaning", "fullMeaning", "trs", "meaning")) ||
    text(field(source, "full_meaning", "fullMeaning", "trs", "meaning"));
  const forms = FORMS.map(([snake, camel, label]) => ({
    label,
    value: text(field(data, snake, camel)) || text(field(source, snake, camel)),
  })).filter((form) => form.value);
  return (
    <>
      {meanings.length ? (
        meanings.map((meaning, index) => (
          <p className="inline-meaning" key={index}>
            <strong className="meaning-type">{text(meaning.type)} </strong>
            <span>
              {Array.isArray(meaning.trs)
                ? meaning.trs.map(text).join("；")
                : text(meaning.trs) || text(meaning)}
            </span>
          </p>
        ))
      ) : (
        <p className="inline-meaning">{fallback || "原服务暂无完整释义。"}</p>
      )}
      {forms.length ? (
        <dl className="word-forms">
          {forms.map((form) => (
            <Fragment key={form.label}>
              <dt>{form.label}</dt>
              <dd>{form.value}</dd>
            </Fragment>
          ))}
        </dl>
      ) : null}
    </>
  );
}

function rootEntries(data) {
  const entries = rows(data);
  return entries.length
    ? entries
    : data && text(field(data, "derived_word_root", "derivedWordRoot"))
      ? [data]
      : [];
}

function RootExplanation({ data, source }) {
  const { openRoot } = useApp();
  const entries = rootEntries(data);
  const explanation = text(field(data, "explaination", "explanation"));
  const structure = text(data?.structure);
  const local = [
    ["核心词义", text(source.key_meaning)],
    ["词根", text(source.rootvariant)],
    ["词源", text(source.etymology_trans)],
    ["词源原文", text(source.etymology)],
    [
      "词汇分类",
      [text(source.classification_1), text(source.classification_2)]
        .filter(Boolean)
        .join(" · "),
    ],
  ].filter(([, value]) => value);
  return (
    <>
      {local.length > 0 && (
        <dl className="root-facts">
          {local.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {explanation ? <p>{explanation}</p> : null}
      {structure ? <p>{structure}</p> : null}
      {entries.map((entry, index) => {
        const name = text(field(entry, "derived_word_root", "derivedWordRoot"));
        const pie = text(field(entry, "pie_etymology", "pieEtymology", "pie"));
        const meaning = text(
          field(entry, "meaning", "word_root_explain", "wordRootExplain"),
        );
        return (
          <div className="reference-section" key={`${name}:${index}`}>
            {name ? (
              <button
                type="button"
                className="root-chip"
                onClick={() =>
                  openRoot(
                    {
                      derived_word_root: name,
                      pie,
                      word_root_explain: meaning,
                    },
                    "root",
                  )
                }
              >
                {name}
              </button>
            ) : null}
            {pie ? (
              <button
                type="button"
                className="root-chip"
                onClick={() => openRoot({ pie }, "pie")}
              >
                {pie}
              </button>
            ) : null}
            {meaning ? <p>{meaning}</p> : null}
          </div>
        );
      })}
      {!local.length && !entries.length && !explanation && !structure ? (
        <p className="muted">原服务暂无词根与词源资料。</p>
      ) : null}
    </>
  );
}

function StructureContent({ data, source }) {
  const entries = Array.isArray(data)
    ? data
    : rows(data).length
      ? rows(data)
      : data
        ? [data]
        : [];
  const paragraphs = entries.flatMap((entry) =>
    typeof entry === "string"
      ? [entry]
      : ["structure", "derive", "explanation"]
          .map((key) => text(entry?.[key]))
          .filter(Boolean),
  );
  const fallback = ["structure", "derive", "explanation"]
    .map((key) => text(source[key]))
    .filter(Boolean);
  const content = paragraphs.length ? paragraphs : fallback;
  return content.length ? (
    content.map((paragraph, index) => <p key={index}>{paragraph}</p>)
  ) : (
    <p className="muted">原服务暂无构词解析。</p>
  );
}

function RelatedContent({ data, source, bookId }) {
  const groups = new Map();
  for (const entry of rootEntries(data)) {
    const root = text(field(entry, "derived_word_root", "derivedWordRoot"));
    const pie =
      text(field(entry, "pie_etymology", "pieEtymology", "pie")) ||
      text(source.etymology);
    if (root || pie) groups.set(JSON.stringify([root, pie]), { root, pie });
  }
  if (!groups.size && text(source.etymology))
    groups.set("fallback", { root: "", pie: text(source.etymology) });
  if (!groups.size)
    return <p className="muted">原服务暂无同源词与派生词资料。</p>;
  return [...groups].map(([key, group]) => (
    <section className="related-group" key={key}>
      <h4>{group.root || group.pie}</h4>
      <RelatedWords root={group.root} pie={group.pie} bookId={bookId} />
    </section>
  ));
}

function SentenceContent({ word, bookId, source }) {
  const [page, setPage] = useState(1);
  const result = useDictionaryData("sentences", {
    key: word,
    type: "all",
    bookId,
    page,
    pageSize: SENTENCE_SIZE,
  });
  const items = rows(result.data);
  const fallback = page === 1 ? rows(source.sentences) : [];
  const local = fallback.length
    ? fallback
    : page === 1 && text(source.sentence)
      ? [source]
      : [];
  const content = items.length ? items : local;
  return (
    <section
      className="study-full-section sentence-section"
      aria-busy={result.loading}
    >
      <h3><span className="section-number" aria-hidden="true">04</span>例句与语境</h3>
      <RequestStatus result={result} />
      <div className="sentence-list">
      {content.map((item, index) => (
        <div className="sentence" key={index}>
          <p>{typeof item === "string" ? item : text(item.sentence)}</p>
          {text(item.translation) ? (
            <p className="muted">{text(item.translation)}</p>
          ) : null}
          {item.level || item.location ? (
            <small>
              {[text(item.level), text(item.location)]
                .filter(Boolean)
                .join(" · ")}
            </small>
          ) : null}
        </div>
      ))}
      </div>
      {!result.loading && !result.error && !content.length ? (
        <p className="muted">原服务暂无本页例句。</p>
      ) : null}
      <Pager
        page={page}
        hasNext={
          !result.loading &&
          !result.error &&
          hasMore(result.data, items, SENTENCE_SIZE)
        }
        onPage={setPage}
      />
    </section>
  );
}

function WordBody({ source, word, bookId, children, headingAction, sessionMeta, studyMode }) {
  const details = useDictionaryData("wordDetails", { word, book_id: bookId });
  const roots = useDictionaryData("wordRoots", { word });
  const structure = useDictionaryData("wordStructure", { word });
  const data = details.data;
  const entry = {
    ...source,
    ...(data && typeof data === "object" ? data : {}),
    word,
  };
  const full =
    text(field(data, "full_meaning", "fullMeaning")) ||
    rows(data?.meanings)
      .map(
        (meaning) =>
          `${text(meaning.type)} ${Array.isArray(meaning.trs) ? meaning.trs.map(text).join("；") : text(meaning.trs)}`,
      )
      .join("\n");
  entry.trs =
    full || text(field(entry, "trs", "full_meaning", "fullMeaning", "meaning"));
  const phonetics =
    [
      text(entry.uk) && `英 ${text(entry.uk)}`,
      text(entry.us) && `美 ${text(entry.us)}`,
    ]
      .filter(Boolean)
      .join(" · ") || text(entry.soundmark);
  return (
    <article className={`word-content${studyMode ? " word-content-study" : ""}`}>
      <div className={studyMode ? "study-word-card" : "word-detail-card"}>
      <header
        className="word-content-header"
        data-question-heading={headingAction ? "" : undefined}
        tabIndex={headingAction ? -1 : undefined}
      >
        <div className="study-heading-main">
          <div className="study-word-line">
            {headingAction}
            <h2 className="study-word" translate="no">
              {word}
            </h2>
            <div className="study-voices" role="group" aria-label="单词发音">
              <VoiceButton word={word} type={2} />
              <VoiceButton word={word} type={1} />
            </div>
            <SaveButton item={entry} />
          </div>
          <div className="word-pronunciation study-heading-details">
            {phonetics ? <p className="phonetics">{phonetics}</p> : null}
            {sessionMeta}
          </div>
        </div>
      </header>
      {studyMode ? (
        <div className="study-detail-grid">
          <section className="study-full-section study-meanings" aria-label="释义与词形" aria-busy={details.loading}>
            <RequestStatus result={details} />
            <MeaningContent data={data} source={source} />
          </section>
          <aside className="study-reference study-roots" aria-label="词根、词源与构词">
            <section className="study-full-section study-etymology" aria-busy={roots.loading}>
              <h3 className="sr-only">词根与词源</h3>
              <RequestStatus result={roots} />
              <RootExplanation data={roots.data} source={entry} />
            </section>
            <section className="study-full-section study-construction" aria-busy={structure.loading}>
              <h3 className="sr-only">构词解析</h3>
              <RequestStatus result={structure} />
              <StructureContent data={structure.data} source={entry} />
            </section>
          </aside>
        </div>
      ) : <div className="study-detail-grid">
        <div className="study-main">
          <section
            className="study-full-section study-meanings"
            aria-busy={details.loading}
          >
            <h3><span className="section-number" aria-hidden="true">01</span>完整释义与词形</h3>
            <RequestStatus result={details} />
            <MeaningContent data={data} source={source} />
            <div className="study-answer-actions">{children}</div>
          </section>
          <section
            className="study-full-section study-etymology"
            aria-busy={roots.loading}
          >
            <h3><span className="section-number" aria-hidden="true">02</span>词根与词源详解</h3>
            <RequestStatus result={roots} />
            <RootExplanation data={roots.data} source={entry} />
          </section>
        </div>
        <aside className="study-reference" aria-label="单词解析">
          <section className="study-full-section" aria-busy={structure.loading}>
            <h3>构词解析</h3>
            <RequestStatus result={structure} />
            <StructureContent data={structure.data} source={entry} />
          </section>
          <section
            className="study-full-section related-section"
            aria-busy={roots.loading}
          >
            <h3><span className="section-number" aria-hidden="true">03</span>同源词与派生词</h3>
            <RequestStatus result={roots} />
            <RelatedContent data={roots.data} source={entry} bookId={bookId} />
          </section>
        </aside>
        <SentenceContent word={word} bookId={bookId} source={entry} />
      </div>}
      </div>
      {studyMode && <SentenceContent word={word} bookId={bookId} source={entry} />}
      {studyMode && <section className="study-related-card" aria-label="同源词与派生词">
        <h3>同源词与派生词</h3>
        <RequestStatus result={roots} />
        <RelatedContent data={roots.data} source={entry} bookId={bookId} />
      </section>}
      {studyMode && <div className="study-answer-actions">{children}</div>}
      <p className="detail-notice">
        内容来自原词典。部分内容可能需要登录或原账号的会员权限。
      </p>
    </article>
  );
}

export default function WordContent({ word, bookId = "", children, headingAction, sessionMeta, studyMode = false }) {
  const { user } = useApp();
  const source = typeof word === "string" ? { word } : word || {};
  const name = text(source.word);
  if (!name)
    return (
      <Empty title="词条数据缺失">请重新选择单词或同步当前学习任务。</Empty>
    );
  return (
    <WordBody
      key={JSON.stringify([user?.id ?? null, name, bookId])}
      source={source}
      word={name}
      bookId={bookId}
      headingAction={headingAction}
      sessionMeta={sessionMeta}
      studyMode={studyMode}
    >
      {children}
    </WordBody>
  );
}
