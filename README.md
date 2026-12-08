# 词根单词 · 网页学习空间

从用户提供的 `com.xfs.rootwords` 3.0.4 APK 接口协议适配而来，独立网页版，非官方发布。继续使用原账号、词典与词书接口；云端学习进度只读取，网页学习进度以本机 PostgreSQL 为准，不创建另一套账号。

在线使用：**https://dict.mxiao.top**。源码：https://github.com/xiaocqaq/dict 。

## 运行

需要 Node.js 22.13 或更高版本（部署使用 Node 24）。前端使用 React 19 + Vite；生产学习数据存入 PostgreSQL（当前部署为18）。

```sh
npm ci
npm run build
npm start
```

在本机打开 **http://127.0.0.1:3210**。不要双击HTML。下载包包含已构建的 `dist/`，安装依赖后可直接启动。修改 `src/` 后需重新构建；`npm run dev` 提供开发界面，将API转发到3210端口，需另开后端。

本地未配置数据库时保留文件模式；生产必须配置 `DATABASE_URL`，连接失败直接停止，不会悄悄切回文件。

## 功能与边界

- 使用原应用手机号密码或验证码登录；短信只在点击“获取验证码”后发送。
- 搜索单词、派生词根、词源；查阅音标、释义、词形、构词和例句，播放原服务发音。
- 浏览原词书分类，加入/移出原账号书架。原服务决定内容可见性与会员权限。
- 从书架开始每日学习：下载原服务授权的加密词库，按原wordId和顺序学习；每日新词数量可设1–200，支持到期复习、错题、回想/选择/拼写/听音练习。新计划默认每天10词、回想练习，恢复时保留手机练习配置。
- 回想题揭晓后使用合并词卡：桌面等宽展示释义词形与词根/词源/构词；例句放在左侧释义下方，与右栏词根内容统一16px，同源词另列。手机纵向排列，底部居中答题按钮避开底部导航；英、美音标后分别提供小型发音按钮；相关词与例句分页、单项失败可重试，切词隔离旧请求，手机触控目标至少44px。
- 右上角提供亮色、暗色、跟随系统三种主题，以太阳、月亮、显示器图标切换；选择保存在当前浏览器，默认跟随系统，系统主题变化时自动响应。
- 每次回答通过数据库事务立即保存，同账号的不同浏览器共享词书计划与学习进度。版本校验拒绝重复或过期提交。
- 首次没有本地学习记录时尝试只读导入原云端十文件ZIP；原始ZIP留存本机。导入成功或确认云端无记录后建立本地版本，此后以PG记录为准，重新登录和云端变化不会覆盖网页进度。读取云端失败仍允许继续本地学习。
- 后台和浏览器自动上传均已关闭；旧客户端手动同步请求同样只能初始化读取，不能上传或强制替换已有本地记录。手机无法读取网页新增进度。原账号登录、会员授权及书架增删仍沿用原接口。
- 页面每30秒、重新联网或回到页面时读取本机学习状态，保留已揭晓的题目；去除同步强提醒，回答保存失败仍显示错误和重新读取入口。
- 每日任务按北京时间午夜换日，当前不读取手机的凌晨4点换日本机设置。
- “我的收藏”仅保存手动收藏的词；“翻卡复习”读取当前词书已学习且到期的单词，并沿用词书的复习间隔与轮次。

## 数据与认证

原应用token只存在Node进程内存。浏览器只有HttpOnly / SameSite=Strict会话cookie；密码不落盘，后端不记录请求体。登录最长闲置12小时，游客15分钟，重启服务需要重新登录。不要把登录接口置于明文公网HTTP。

生产通过 `DATABASE_URL` 连接独立的 `rootwords_web` 数据库。本实例使用Unix socket和系统账号peer认证，无需数据库密码。数据库保存：

- 按账号哈希和原book_id隔离的完整原生学习快照、事务版本；旧同步状态留存但不阻碍继续学习。
- 只读导入的原始ZIP及历史同步备份（保留已有数据）。
- 按book_id和文件MD5缓存的完整有序词库；读取前检查当前账号授权，授权最多缓存五分钟。
- 按账号与参数隔离的成功查词响应，缓存五分钟。

数据库不保存账号token、密码或OSS临时凭据。`PROGRESS_DIR` 用于启动时迁移旧文件及本地文件模式，默认 `./data/progress`，当前生产旧目录为 `/var/lib/rootwords-web`。迁移在单个事务中完成，只补入数据库缺少的记录，保留原文件且可重复运行；损坏或不匹配数据会使迁移失败。数据库及旧目录应纳入服务器备份。

## 部署

公网使用HTTPS和反向代理：

```sh
DATABASE_URL=postgresql:///rootwords_web PUBLIC_ORIGIN=https://words.example.com HOST=127.0.0.1 PORT=3210 NODE_ENV=production npm start
```

域名为示例，需替换为实际域名。预先创建独立数据库/角色并配置连接权限。代理根路径转发到 `http://127.0.0.1:3210`，保留Host。PUBLIC_ORIGIN必须与域名一致，HTTPS下cookie加Secure。默认不信任代理IP；显式设置 `TRUST_LOOPBACK_PROXY=1` 后，仅信任本机代理提供的合法X-Real-IP。

当前安装路径 `/opt/rootwords-web`，服务 `rootwords-web.service`，启用开机启动和失败重启；PG端口54321，socket目录 `/var/run/postgresql`。`deploy/` 提供服务与OpenResty模板，迁移时调整数据库、域名和证书路径。当前复用 `*.mxiao.top` 证书，由现有服务器维护续期。模板中的Lua门禁覆盖仅作用于本站；纯Nginx需删除 `access_by_lua_block` 行。

更新已部署代码：

```sh
npm ci
npm run build
sudo install -m 644 server.mjs api.mjs book.mjs learning.mjs snapshot.mjs progress.mjs postgres.mjs dictionary.mjs sync-worker.mjs package.json package-lock.json /opt/rootwords-web/
sudo npm ci --omit=dev --prefix /opt/rootwords-web
sudo install -d /opt/rootwords-web/dist
sudo cp -a dist/. /opt/rootwords-web/dist/
sudo install -m 644 deploy/rootwords-web.service /etc/systemd/system/rootwords-web.service
sudo systemctl daemon-reload
sudo systemctl restart rootwords-web.service
sudo systemctl status rootwords-web.service
```

私下运行可通过 `ssh -L 3210:127.0.0.1:3210 用户名@服务器地址` 转发，不设置PUBLIC_ORIGIN，再在本机打开3210端口。同浏览器多标签共享登录cookie，其他标签切换账号后需刷新。

## 验证

```sh
npm run build
npm test
```

设置 `TEST_DATABASE_URL` 后，测试才会执行真实PG集成用例；使用独立测试库，账号需有创建schema权限，勿使用生产库。测试使用随机schema并清理，覆盖只读导入、两个服务共享PG续学、答案校验、回滚、账号隔离、零上传和旧数据幂等迁移。历史双向同步协议测试仅在显式关闭只读的夹具中运行，生产没有该配置入口。详见 [PG与只读云端验收](docs/postgres-sync.md)。

浏览器回归需Chromium：`npx playwright-core install chromium`，再 `npm run test:browser`，也可用CHROMIUM_PATH指定已有浏览器。夹具覆盖登录、书架、完整词条/重试/去重、答题、本地刷新续学、零同步请求、保存失败提示、收藏、翻卡、换号及键盘焦点；覆盖320/390/768/1024/1440宽度。四级免费词库真实下载解密已验证，4382词保留原ID。[React审计记录](docs/react-audit.md)保留前次迁移结果。

当前不执行手机与网页双向同步。登录认证仍需要原服务；未配置本地密码或保存密码。验收使用模拟云响应与真实独立PG，不代发真实短信或操作个人云端数据。

## 文件

- `server.mjs` / `api.mjs`：同源API代理、会话、校验与原服务协议。
- `book.mjs`：授权词库下载、校验、SQLite读取和缓存。
- `learning.mjs`：每日任务与复习状态机。
- `snapshot.mjs` / `progress.mjs`：兼容快照与云同步。
- `postgres.mjs`：事务、账号锁、原始ZIP、备份与旧数据迁移。
- `sync-worker.mjs` / `dictionary.mjs`：后台调度、失败退避和只读查词缓存。
- `src/`：React组件、共享请求与响应式样式。
- `index.html` / `vite.config.js`：构建入口；`dist/`：首页和受限的哈希JS/CSS资源。
- `test/` / `browser-tests/`：自动化与浏览器回归。

后端只允许已核实的业务路由，不能代理任意URL。原服务改变协议时需更新适配。
