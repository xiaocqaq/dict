# 词根单词 · 网页学习空间

从用户提供的 `com.xfs.rootwords` 3.0.4 APK 接口协议适配而来，独立网页版，非官方发布。使用本机 PostgreSQL 注册、登录和保存学习进度；词典内容仍复用原接口，本地账号使用服务器已缓存的词书，不绑定原应用账号。

在线使用：**https://dict.mxiao.top**。源码：https://github.com/xiaocqaq/dict 。

## 运行

需要 Node.js 22.13 或更高版本（部署使用 Node 24）。前端使用 React 19 + Vite；生产学习数据存入 PostgreSQL（当前部署为18）。

```sh
npm ci
npm run build
npm start
```

在本机打开 **http://127.0.0.1:3210**。不要双击HTML。下载包包含已构建的 `dist/`，安装依赖后可直接启动。修改 `src/` 后需重新构建；`npm run dev` 提供开发界面，将API转发到3210端口，需另开后端。

注册登录需要配置 `DATABASE_URL`；生产连接失败直接停止，不会悄悄切回文件。未配置数据库时只能使用公开查词功能，不能创建本地账号。

## 功能与边界

- 使用用户名和密码注册、登录本地账号；用户名为 3–32 位字母、数字或下划线，不区分大小写，不能采用手机号格式。已有本机手机号账号可以照常登录，学习进度不变。新账号从零开始，不继承原应用进度；不发送短信、不提供密码找回。
- 登录后打开「我的账号 → 修改用户名或密码」。修改需当前密码，用户名与手机号是独立字段，改名不会更改原手机号或学习进度。密码变更后其他会话需重新登录。
- 搜索单词、派生词根、词源；查阅音标、释义、词形、构词和例句，播放原服务发音。
- 登录后自动恢复账号最近学习词书；首次注册使用本机最新的非空缓存词书。没有缓存时会明确提示，不借用原账号权限。
- 词书目录展示本机已缓存词书，按原wordId和顺序学习；每日新词数量可设1–200，支持到期复习、错题、回想/选择/拼写/听音练习。新计划默认每天10词、回想练习。
- 回想题揭晓后使用合并词卡：桌面等宽展示释义词形与词根/词源/构词；例句放在左侧释义下方，右栏使用浅绿底展示构词说明，重复解析只显示一次；词根释义和标签同行，下面最多显示 3 个同源词，点击词根可查看完整列表。手机纵向排列，答题按钮在学习内容区底部居中并避开底部导航；英、美音标后分别提供小型发音按钮；相关词与例句分页、单项失败可重试，切词隔离旧请求，手机触控目标至少44px。
- 右上角提供亮色、暗色、跟随系统三种主题，以太阳、月亮、显示器图标切换；选择保存在当前浏览器，默认跟随系统，系统主题变化时自动响应。
- 每次回答通过数据库事务立即保存，同账号的不同浏览器共享词书计划与学习进度。版本校验拒绝重复或过期提交。
- 本地账号不读取或写入原应用云进度，也不修改原账号书架；已有原账号记录保留但不会按手机号继承。手机原应用无法读取本地账号的新进度。
- 回想题提供独立“显示释义”按钮；未揭晓时已预取释义，音标和发音按钮在展开前后保持同一布局。“不熟”直接判错。
- 页面每30秒、重新联网或回到页面时读取本机学习状态，保留已揭晓的题目；去除同步强提醒，回答保存失败仍显示错误和重新读取入口。
- 每日任务按北京时间午夜换日；昨天未做完的批次不会挡住今天的学习或翻卡。未答对的错题跨天保留，答对「巩固错题」后移出。
- 新词保持词书顺序。到期复习按组完成，同组中错得多的词优先；每日复习和翻卡均答对才推进轮次，答错的词最早次日重试。
- “我的收藏”仅保存手动收藏的词；“翻卡复习”读取当前词书已学习且到期的单词，并沿用词书的复习间隔与轮次。

## 数据与认证

账号保存在本机PG，密码仅保存随机盐和scrypt散列，明文密码不落盘、不发往原服务；后端不记录请求体。浏览器只有HttpOnly / SameSite=Strict会话cookie。登录最长闲置12小时，游客15分钟，重启服务需要重新登录。不要把登录接口置于明文公网HTTP。

生产通过 `DATABASE_URL` 连接独立的 `rootwords_web` 数据库。本实例使用Unix socket和系统账号peer认证，无需数据库密码。数据库保存：

- 按本地账号哈希和book_id隔离的网页学习快照、事务版本；不导入原云端进度。
- 本地账号、密码盐与散列、最近学习词书、管理员角色、账号停用状态及注册开关。保留旧手机号账号作为兼容入口。
- 按book_id和文件MD5缓存的完整有序词库；本地账号只读取已缓存词书，不绕过原服务下载授权。
- 按账号与参数隔离的成功查词响应，缓存五分钟。

数据库不保存明文密码、原账号token或OSS临时凭据。`PROGRESS_DIR` 用于启动时迁移旧文件及本地文件模式，默认 `./data/progress`，当前生产旧目录为 `/var/lib/rootwords-web`。迁移在单个事务中完成，只补入数据库缺少的记录，保留原文件且可重复运行；损坏或不匹配数据会使迁移失败。数据库及旧目录应纳入服务器备份。

## 管理员

先正常注册一个用户名账号。由服务器运维人员使用本站数据库连接运行 `node scripts/promote-admin.mjs <用户名>`，刷新网页后打开账号弹窗即可管理用户。此命令没有网页入口，不支持公开提权。

管理员可以启用或停用普通用户、开关新用户注册。停用不删除进度；被停用账号的现有会话在下次请求时失效。关闭注册不影响已有用户登录。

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
sudo install -D -m 644 scripts/promote-admin.mjs /opt/rootwords-web/scripts/promote-admin.mjs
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

本地登录不依赖原应用认证；不代发短信，也不操作个人云端进度或原账号书架。

## 文件

- `server.mjs` / `api.mjs`：同源API代理、会话、校验与原服务协议。
- `book.mjs`：授权词库下载、校验、SQLite读取和缓存。
- `learning.mjs`：每日任务与复习状态机。
- `snapshot.mjs` / `progress.mjs`：兼容快照与云同步。
- `postgres.mjs`：事务、账号锁、原始ZIP、备份与旧数据迁移。
- `sync-worker.mjs` / `dictionary.mjs`：后台调度、失败退避和只读查词缓存。
- `src/`：React组件、共享请求与响应式样式。
- `index.html` / `vite.config.js`：构建入口；`dist/`：首页和受限的哈希JS/CSS资源。哈希资源返回一年 `immutable` 缓存并在内存中保存 br/gzip 压缩版本；首页每次从磁盘读取且 `no-store`，因此只替换 `dist/` 不重启服务也会生效。
- `test/` / `browser-tests/`：自动化与浏览器回归。

后端只允许已核实的业务路由，不能代理任意URL。原服务改变协议时需更新适配。
