import Icon from "./Icon.jsx";
import { useApp } from "./shared.jsx";

export default function Welcome() {
  const { openAccount } = useApp();
  return (
    <div className="welcome">
      <div className="welcome-hero">
        <header className="welcome-copy">
          <span className="eyebrow">A LITTLE EVERY DAY</span>
          <h1 id="welcome-title">让单词，<br /><span>有根可循。</span></h1>
          <p>从词根理解一个单词，<br />把零散的词汇，连接成自己的知识。</p>
          <div className="welcome-actions">
            <button className="primary" type="button" onClick={openAccount}>登录，开始学习 <Icon name="arrow" /></button>
            <a className="button quiet" href="#search">先探索单词</a>
          </div>
          <span className="welcome-hint">无需登录，也能查词与收藏。</span>
        </header>
        <article className="root-preview" aria-labelledby="preview-word">
          <div className="preview-caption"><span>看见单词之间的联系</span><span className="tag">构词示例</span></div>
          <h2 id="preview-word" translate="no"><span>con</span>nect</h2>
          <p className="preview-meaning">v. 连接；联系</p>
          <div className="root-bridge" aria-hidden="true"><i /><i /></div>
          <div className="root-breakdown">
            <div><strong lang="en">con-</strong><span>一起，共同</span><small>前缀</small></div>
            <span className="root-plus" aria-hidden="true">+</span>
            <div><strong lang="en">nect</strong><span>连接，绑在一起</span><small>词根</small></div>
          </div>
          <p className="preview-insight">把事物连在一起，就是「连接」。</p>
          <div className="word-family"><span>继续探索</span><a href="#search?kind=word&q=connection&page=1" lang="en">connection <Icon name="arrow" /></a><a href="#search?kind=word&q=reconnect&page=1" lang="en">reconnect <Icon name="arrow" /></a></div>
        </article>
      </div>
      <div className="welcome-paths" aria-label="探索学习方式">
        <a href="#search"><span className="path-icon"><Icon name="search" /></span><div><h2>查清一个词</h2><p>释义、词源与例句，一起理解。</p></div><Icon name="arrow" /></a>
        <a href="#books"><span className="path-icon"><Icon name="books" /></span><div><h2>选一本词书</h2><p>按自己的目标，每天积累一点。</p></div><Icon name="arrow" /></a>
        <a href="#review"><span className="path-icon"><Icon name="review" /></span><div><h2>温习，记得更牢</h2><p>收藏想记住的词，随时翻卡复习。</p></div><Icon name="arrow" /></a>
      </div>
    </div>
  );
}
